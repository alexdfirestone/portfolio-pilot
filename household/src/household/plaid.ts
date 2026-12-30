import { createHash } from 'node:crypto'
import { z } from 'zod'
import { Problem } from '../money.ts'

export const products = z.enum(['transactions', 'investments', 'liabilities'])
export type Product = z.infer<typeof products>
export type Member = 'owner' | 'partner'
export type Settings = {
  environment: 'sandbox' | 'production'
  client: string
  secret: string
  key: Buffer
  origin: string
}

export function settings(origin: string): Settings | null {
  const {
    PLAID_ENV: environment,
    PLAID_CLIENT_ID: client,
    PLAID_SECRET: secret,
    PLAID_TOKEN_KEY: key,
  } = process.env
  if (!client || !secret || !key || !/^[a-f0-9]{64}$/i.test(key)) return null
  if (environment !== 'sandbox' && environment !== 'production') return null
  if (
    environment === 'production' &&
    (!origin.startsWith('https://') ||
      (process.env.VERCEL && process.env.VERCEL_ENV !== 'production'))
  )
    return null
  return { environment, client, secret, key: Buffer.from(key, 'hex'), origin }
}

const account = z.object({
  account_id: z.string(),
  name: z.string(),
  mask: z.string().nullish(),
  subtype: z.string().nullish(),
  type: z.string(),
  persistent_account_id: z.string().nullish(),
  balances: z.object({
    available: z.number().nullish(),
    limit: z.number().nullish(),
    current: z.number().nullable(),
    iso_currency_code: z.string().nullable(),
  }),
})
const transaction = z.object({
  transaction_id: z.string(),
  pending_transaction_id: z.string().nullish(),
  authorized_date: z.iso.date().nullish(),
  merchant_entity_id: z.string().nullish(),
  payment_channel: z.string().nullish(),
  account_id: z.string(),
  date: z.iso.date(),
  amount: z.number(),
  name: z.string(),
  merchant_name: z.string().nullish(),
  pending: z.boolean(),
  personal_finance_category: z
    .object({
      primary: z.string(),
      detailed: z.string().optional(),
      confidence_level: z.string().nullish(),
    })
    .nullish(),
  iso_currency_code: z.string().nullable(),
})
const page = z.object({
  added: z.array(transaction),
  modified: z.array(transaction),
  removed: z.array(z.object({ transaction_id: z.string() })),
  next_cursor: z.string(),
  transactions_update_status: z.string().nullish(),
  has_more: z.boolean(),
})
const accounts = z.object({ accounts: z.array(account) })
const holdings = accounts.extend({
  holdings: z.array(
    z.object({
      account_id: z.string(),
      security_id: z.string(),
      quantity: z.number(),
      cost_basis: z.number().nullish(),
      institution_price: z.number().nullish(),
      institution_price_as_of: z.string().nullish(),
      iso_currency_code: z.string().nullish(),
      institution_value: z.number().nullable(),
    }),
  ),
  securities: z.array(
    z.object({
      security_id: z.string(),
      ticker_symbol: z.string().nullable(),
      type: z.string().nullish(),
      cusip: z.string().nullish(),
      isin: z.string().nullish(),
      name: z.string().nullable(),
    }),
  ),
})
const investment = z.object({
  investment_transaction_id: z.string(),
  account_id: z.string(),
  security_id: z.string().nullish(),
  cancel_transaction_id: z.string().nullish(),
  name: z.string(),
  date: z.iso.date(),
  type: z.string(),
  subtype: z.string().nullish(),
  amount: z.number(),
  quantity: z.number().nullish(),
  price: z.number().nullish(),
  fees: z.number().nullish(),
  iso_currency_code: z.string().nullable(),
})
export type Investment = z.infer<typeof investment> & { symbol?: string | null }
const activityPage = z.object({
  investment_transactions: z.array(investment),
  total_investment_transactions: z.int().nonnegative(),
  securities: z.array(z.object({ security_id: z.string(), ticker_symbol: z.string().nullish() })),
})
const liability = z.object({
  account_id: z.string().nullable(),
  next_payment_due_date: z.string().nullish(),
  minimum_payment_amount: z.number().nullish(),
  next_monthly_payment: z.number().nullish(),
})
const loans = accounts.extend({ liabilities: z.record(z.string(), z.array(liability).nullable()) })

type Holding = z.infer<typeof holdings>['holdings'][number] & {
  name: string
  security?: z.infer<typeof holdings>['securities'][number]
}
export type Account = z.infer<typeof account> & {
  due?: string | null
  payment?: number | null
  holdings?: (Holding & { value: number | null })[]
}
export type Transaction = z.infer<typeof transaction>
export class PlaidError extends Problem {
  readonly code: string
  constructor(code: string) {
    super(
      502,
      code === 'ITEM_LOGIN_REQUIRED'
        ? 'Reconnect this institution.'
        : 'Plaid unavailable. Try again later.',
    )
    this.code = code
  }
}

export function plaid(config: Settings, request = fetch) {
  async function call<T>(path: string, body: object, schema: z.ZodType<T>): Promise<T> {
    const res = await request('https://' + config.environment + '.plaid.com/' + path, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers: {
        'Content-Type': 'application/json',
        'PLAID-CLIENT-ID': config.client,
        'PLAID-SECRET': config.secret,
        'Plaid-Version': '2020-09-14',
      },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok) throw new PlaidError(data?.error_code)
    const parsed = schema.safeParse(data)
    if (!parsed.success) throw new PlaidError('INVALID_RESPONSE')
    return parsed.data
  }
  return {
    async link(member: Member, product: Product, access_token?: string) {
      const client_user_id = createHash('sha256')
        .update(config.origin + '/' + member)
        .digest('hex')
      return call(
        'link/token/create',
        {
          client_name: 'Portfolio Pilot Household',
          language: 'en',
          country_codes: ['US'],
          user: { client_user_id },
          ...(config.origin.startsWith('https://')
            ? {
                redirect_uri: config.origin + '/accounts',
                ...(!access_token ? { webhook: config.origin + '/api/plaid/webhook' } : {}),
              }
            : {}),
          ...(access_token ? { access_token } : { products: [product] }),
          // Plaid fixes this window the first time Transactions is enabled.
          ...(!access_token && product === 'transactions'
            ? { transactions: { days_requested: 730 } }
            : {}),
        },
        z.object({ link_token: z.string() }),
      )
    },
    verificationKey: (key_id: string) =>
      call(
        'webhook_verification_key/get',
        { key_id },
        z.object({
          key: z.object({
            alg: z.literal('ES256'),
            crv: z.literal('P-256'),
            kty: z.literal('EC'),
            kid: z.string(),
            x: z.string(),
            y: z.string(),
            expired_at: z.number().nullable(),
          }),
        }),
      ),
    exchange: (public_token: string) =>
      call(
        'item/public_token/exchange',
        { public_token },
        z.object({ access_token: z.string(), item_id: z.string() }),
      ),
    remove: (access_token: string) => call('item/remove', { access_token }, z.object({})),
    changes: (access_token: string, cursor?: string) =>
      call('transactions/sync', { access_token, cursor, count: 500 }, page),
    async activity(access_token: string, start_date: string): Promise<Investment[]> {
      const entries = new Map<string, Investment>()
      const end_date = new Date().toISOString().slice(0, 10)
      let offset = 0
      while (true) {
        const page = await call(
          'investments/transactions/get',
          { access_token, start_date, end_date, options: { count: 500, offset } },
          activityPage,
        )
        const symbols = new Map(page.securities.map((s) => [s.security_id, s.ticker_symbol]))
        for (const tx of page.investment_transactions) {
          entries.set(tx.investment_transaction_id, {
            ...tx,
            symbol: tx.security_id ? symbols.get(tx.security_id) : null,
          })
        }
        offset += page.investment_transactions.length
        if (offset >= page.total_investment_transactions) break
        if (!page.investment_transactions.length) throw new PlaidError('INCOMPLETE_HISTORY')
      }
      return [...entries.values()]
    },
    async balances(access_token: string, product: Product): Promise<Account[]> {
      if (product === 'investments') {
        const data = await call('investments/holdings/get', { access_token }, holdings)
        const symbols = new Map(data.securities.map((s) => [s.security_id, s]))
        return data.accounts.map((a) => ({
          ...a,
          holdings: data.holdings
            .filter((h) => h.account_id === a.account_id)
            .map((h) => ({
              ...h,
              security: symbols.get(h.security_id),
              name:
                symbols.get(h.security_id)?.ticker_symbol ||
                symbols.get(h.security_id)?.name ||
                'Holding',
              value: h.institution_value,
            })),
        }))
      }
      if (product === 'liabilities') {
        const data = await call('liabilities/get', { access_token }, loans)
        const debts = Object.values(data.liabilities).flat()
        return data.accounts.map((a) => {
          const debt = debts.find((d) => d?.account_id === a.account_id)
          return {
            ...a,
            due: debt?.next_payment_due_date,
            payment: debt?.minimum_payment_amount ?? debt?.next_monthly_payment,
          }
        })
      }
      return (await call('accounts/get', { access_token }, accounts)).accounts
    },
  }
}
