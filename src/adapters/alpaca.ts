import { Declined } from './types.ts'
import { z } from 'zod'
import { Decimal } from 'decimal.js'
import { Problem } from '../portfolio.ts'
import type { Adapters, Buy, Fill } from './types.ts'

const decimal = z.string().regex(/^-?\d+(\.\d+)?$/)
const accountSchema = z.object({
  id: z.string(),
  cash: decimal,
  status: z.string(),
  account_blocked: z.boolean(),
  trading_blocked: z.boolean(),
  currency: z.literal('USD'),
})
const positionsSchema = z.array(
  z.object({
    symbol: z.string(),
    qty: decimal,
    market_value: decimal,
    cost_basis: decimal,
    side: z.literal('long'),
    asset_class: z.literal('us_equity'),
  }),
)
const assetSchema = z.object({
  fractionable: z.boolean(),
  tradable: z.boolean(),
  status: z.string(),
  class: z.string(),
})
const orderSchema = z.object({
  id: z.string(),
  client_order_id: z.string(),
  symbol: z.string(),
  side: z.literal('buy'),
  notional: decimal,
  status: z.string(),
  filled_qty: decimal,
  filled_avg_price: decimal.nullable(),
})

function parseOrder(data: unknown, buy: Buy): Fill {
  const order = orderSchema.parse(data)
  if (
    order.client_order_id !== buy.clientId ||
    order.symbol !== buy.symbol ||
    !new Decimal(order.notional).equals(buy.amount)
  ) {
    throw new Problem(502, 'Paper order does not match the request')
  }
  const { status } = order
  const fill = {
    brokerId: order.id,
    quantity: order.filled_qty,
    averagePrice: order.filled_avg_price,
  }
  switch (status) {
    case 'filled':
    case 'partially_filled':
    case 'rejected':
    case 'canceled':
    case 'expired':
      return { ...fill, status }
    default:
      return { ...fill, status: 'open' }
  }
}

export function alpacaPaper(key: string, secret: string, request = fetch): Adapters {
  async function call(path: string, body?: object) {
    const response = await request('https://paper-api.alpaca.markets/v2' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        'APCA-API-KEY-ID': key,
        'APCA-API-SECRET-KEY': secret,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (body && [400, 401, 403, 422].includes(response.status))
      throw new Declined('Alpaca declined order (HTTP ' + response.status + ')')
    if (!response.ok) throw new Problem(502, 'Alpaca paper API returned HTTP ' + response.status)
    return response.json()
  }
  async function read<T>(path: string, schema: z.ZodType<T>) {
    const result = schema.safeParse(await call(path))
    if (!result.success)
      throw new Problem(
        502,
        'Unsupported Alpaca response for ' +
          path +
          '. Use a USD paper account holding only long US equities.',
      )
    return result.data
  }

  return {
    mode: 'alpaca-paper',
    funding: {
      kind: 'existing-paper-cash',
      cashAfter(cash, amount) {
        if (amount > cash) throw new Problem(409, 'Insufficient paper cash. Margin is disabled.')
        return cash
      },
      record() {
        /* Paper cash is already on deposit at Alpaca. */
      },
    },
    market: {
      async checkFractional(symbol) {
        const asset = await read('/assets/' + encodeURIComponent(symbol), assetSchema)
        if (
          !asset.tradable ||
          !asset.fractionable ||
          asset.status !== 'active' ||
          asset.class !== 'us_equity'
        )
          throw new Problem(422, symbol + ' is not eligible for fractional buys')
      },
    },
    broker: {
      async account() {
        const [account, positions, orders] = await Promise.all([
          read('/account', accountSchema),
          read('/positions', positionsSchema),
          read('/orders?status=open&limit=1', z.array(z.unknown())),
        ])
        return {
          id: account.id,
          cash: account.cash,
          openOrders: orders.length > 0,
          blocked:
            account.status !== 'ACTIVE' || account.trading_blocked || account.account_blocked,
          positions: positions.map((p) => ({
            symbol: p.symbol,
            quantity: p.qty,
            marketValue: p.market_value,
            costBasis: p.cost_basis,
          })),
        }
      },
      async submit(buy) {
        const order = await call('/orders', {
          symbol: buy.symbol,
          notional: buy.amount,
          side: 'buy',
          type: 'market',
          time_in_force: 'day',
          client_order_id: buy.clientId,
        })
        return parseOrder(order, buy)
      },
      async lookup(buy) {
        const order = await call(
          '/orders:by_client_order_id?client_order_id=' + encodeURIComponent(buy.clientId),
        )
        return parseOrder(order, buy)
      },
    },
  }
}
