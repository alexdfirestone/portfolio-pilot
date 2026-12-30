import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { plaid, settings, type Settings } from '../src/household/plaid.ts'
import { household } from '../src/household/store.ts'

const config: Settings = {
  environment: 'sandbox',
  origin: 'https://pilot.example.com',
  client: 'test',
  secret: 'sandbox-secret',
  key: randomBytes(32),
}
test('Plaid requires an explicit environment and a valid encryption key', () => {
  process.env.PLAID_CLIENT_ID = 'test'
  process.env.PLAID_SECRET = 'test'
  process.env.PLAID_ENV = 'production'
  process.env.PLAID_TOKEN_KEY = 'bad'
  assert.equal(settings(config.origin), null)
  process.env.PLAID_TOKEN_KEY = config.key.toString('hex')
  assert.equal(settings('http://localhost:3100'), null)
  process.env.PLAID_ENV = 'typo'
  assert.equal(settings(config.origin), null)
})
test('one product per Link, distinct users, no additional subscription for repairs', async () => {
  const calls: Record<string, any>[] = []
  const client = plaid(config, async (url, init) => {
    assert.equal(url, 'https://sandbox.plaid.com/link/token/create')
    assert.equal(new Headers(init?.headers).get('PLAID-SECRET'), config.secret)
    calls.push(JSON.parse(String(init?.body)))
    return Response.json({ link_token: 'test' })
  })
  await client.link('owner', 'transactions')
  await client.link('partner', 'investments')
  await client.link('owner', 'transactions', 'existing-token')
  assert.equal(calls[0].client_name, 'Portfolio Pilot Household')
  assert.deepEqual(calls[0].products, ['transactions'])
  assert.deepEqual(calls[0].transactions, { days_requested: 730 })
  assert.equal(calls[1].transactions, undefined)
  assert.equal(calls[2].transactions, undefined)
  assert.equal(calls[0].redirect_uri, config.origin + '/accounts')
  assert.notEqual(calls[0].user.client_user_id, calls[1].user.client_user_id)
  assert.equal(calls[2].products, undefined)
  assert.equal(calls[2].access_token, 'existing-token')
})

const bank = {
  account_id: 'A',
  name: 'Checking',
  type: 'depository',
  persistent_account_id: 'same',
  balances: { current: 2000.02, iso_currency_code: 'USD' },
}
const credit = {
  account_id: 'C',
  name: 'Credit',
  type: 'credit',
  balances: { current: 20.11, iso_currency_code: 'USD' },
}
const tx = {
  transaction_id: 'T',
  name: 'Lunch',
  account_id: 'A',
  amount: 10,
  pending: false,
  date: '2026-03-01',
  iso_currency_code: 'USD',
}
test('holdings and liability details use read-only endpoints', async () => {
  const client = plaid(config, async (url) => {
    if (String(url).endsWith('/investments/holdings/get'))
      return Response.json({
        accounts: [bank],
        holdings: [{ account_id: 'A', security_id: 'B', quantity: 1.5, institution_value: 750 }],
        securities: [{ security_id: 'B', ticker_symbol: 'VOO', name: 'Vanguard' }],
      })
    assert.ok(String(url).endsWith('/liabilities/get'))
    return Response.json({
      accounts: [credit],
      liabilities: {
        credit: [
          { account_id: 'C', minimum_payment_amount: 10, next_payment_due_date: '2026-03-02' },
        ],
        mortgage: null,
      },
    })
  })
  assert.equal((await client.balances('a', 'investments'))[0].holdings?.[0].name, 'VOO')
  assert.equal((await client.balances('a', 'liabilities'))[0].payment, 10)
})

const connectionString = process.env.PILOT_TEST_DATABASE_URL
test(
  'household sync is durable, isolated, and handles duplicate accounts and paginated changes',
  { skip: !connectionString },
  async (t) => {
    const db = new Client({ connectionString })
    await db.connect()
    const schema = 'test_' + randomUUID().replaceAll('-', '')
    await db.query('CREATE SCHEMA ' + schema)
    await db.query('SET search_path TO ' + schema)
    t.after(async () => {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
      await db.end()
    })
    let fail = true,
      disconnect = false
    const mock: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname
      const body = JSON.parse(String(init?.body))
      if (path === '/item/public_token/exchange')
        return Response.json({
          item_id: body.public_token,
          access_token: 'access-' + body.public_token,
        })
      if (path === '/item/remove') {
        disconnect = true
        return Response.json({})
      }
      if (path === '/accounts/get')
        return Response.json({
          accounts: body.access_token === 'access-first' ? [bank, credit] : [bank],
        })
      assert.equal(path, '/transactions/sync')
      const page = { added: [], modified: [], removed: [], has_more: false, next_cursor: 'end' }
      if (!body.cursor)
        return Response.json({
          ...page,
          added: [tx, { ...tx, transaction_id: 'X' }],
          has_more: true,
          next_cursor: 'next',
        })
      if (body.cursor === 'next') {
        if (fail)
          return Response.json(
            { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' },
            { status: 400 },
          )
        return Response.json({
          ...page,
          modified: [{ ...tx, amount: 11 }],
          removed: [{ transaction_id: 'X' }],
        })
      }
      return Response.json({ ...page, removed: [{ transaction_id: 'T' }] })
    }
    const store = await household(db, config, mock)
    await store.action('owner', 'exchange', {
      product: 'transactions',
      institution: 'Checking',
      publicToken: 'first',
    })
    const initial = await store.overview('owner')
    assert.equal(initial.links[0].status, 'retry')
    const { id } = initial.links[0]
    const saved = (await db.query('SELECT token,cursor FROM pilot_links')).rows[0]
    assert.equal(saved.cursor, null)
    assert.ok(!saved.token.includes('access-first'))
    assert.equal((await db.query('SELECT * FROM pilot_transactions')).rowCount, 0)
    await assert.rejects(store.action('partner', 'disconnect', { id }))
    assert.equal(disconnect, false)
    fail = false
    await store.refresh()
    await store.action('partner', 'exchange', {
      product: 'transactions',
      institution: 'Joint',
      publicToken: 'second',
    })
    const view = await store.overview('partner')
    assert.equal(view.net, '1979.91')
    assert.equal(view.links[1].accounts[0].duplicate, true)
    assert.equal(view.links[0].mine, false)
    assert.ok(!JSON.stringify(view).includes('access-first'))
    const recent = await store.action('partner', 'transactions', { account: 'A', id })
    assert.deepEqual(recent, [{ ...tx, amount: 11 }])
    await store.action('owner', 'exclude', { id, account: 'C', excluded: true })
    assert.equal((await store.overview('owner')).net, '2000.02')
    await store.action('owner', 'sync', { id })
    assert.deepEqual(await store.action('owner', 'transactions', { id, account: 'A' }), [])
    const other = await household(db, { ...config, environment: 'production' }, mock)
    assert.deepEqual((await other.overview('owner')).links, [])
    await store.action('owner', 'disconnect', { id })
    assert.equal(disconnect, true)
    assert.equal((await store.overview('partner')).links.length, 1)
    assert.equal(
      (await db.query('SELECT * FROM pilot_transactions WHERE link=$1', [id])).rowCount,
      0,
    )
  },
)
