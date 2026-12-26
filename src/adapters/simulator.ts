import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Decimal } from 'decimal.js'
import { cents, usd, Problem } from '../portfolio.ts'
import type { Adapters, Buy, Fill } from './types.ts'

// Initial quotes are fixtures. Testers can move prices without changing prior fills.
export const demoPrices: Record<string, string> = {
  VOO: '523.45',
  VXUS: '62.91',
  QQQ: '498.37',
  MSFT: '419.26',
  NVDA: '137.52',
  AAPL: '220.12',
  AMZN: '201.20',
  GOOGL: '182.25',
  VTI: '290.73',
  BND: '72.25',
  SCHD: '28.21',
  SPY: '590.13',
  TSLA: '339.21',
  AMD: '155.20',
  META: '550.10',
}

function simulatedMarket(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS quotes (symbol TEXT PRIMARY KEY, price TEXT NOT NULL)')
  const prices = { ...demoPrices }
  for (const row of db.prepare('SELECT * FROM quotes').iterate())
    prices[String(row.symbol)] = String(row.price)
  return {
    prices,
    set(symbol: string, price: string) {
      db.prepare('INSERT OR REPLACE INTO quotes VALUES (?,?)').run(symbol, price)
      prices[symbol] = price
      return { symbol, price }
    },
  }
}

export function simulator(
  db: DatabaseSync,
): Adapters & { quotes: ReturnType<typeof simulatedMarket> } {
  const quotes = simulatedMarket(db)
  const { prices } = quotes
  db.exec(`
    CREATE TABLE IF NOT EXISTS deposits (runId TEXT PRIMARY KEY, amount INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS fills (
      clientId TEXT PRIMARY KEY, brokerId TEXT UNIQUE NOT NULL, symbol TEXT NOT NULL,
      quantity TEXT NOT NULL, price TEXT NOT NULL, cost INTEGER NOT NULL
    );
  `)
  function lookup({ clientId }: Buy): Fill | null {
    const fill = db
      .prepare('SELECT brokerId, quantity, price as averagePrice FROM fills WHERE clientId=?')
      .get(clientId)
    return fill
      ? {
          status: 'filled',
          brokerId: String(fill.brokerId),
          quantity: String(fill.quantity),
          averagePrice: String(fill.averagePrice),
        }
      : null
  }
  return {
    mode: 'simulator',
    quotes,
    funding: {
      kind: 'simulated-deposit',
      cashAfter: (cash, amount) => cash + amount,
      record(id, amount) {
        db.prepare('INSERT INTO deposits VALUES(?,?)').run(id, amount)
      },
    },
    market: {
      async checkFractional(symbol) {
        if (!Object.hasOwn(prices, symbol))
          throw new Problem(422, 'No simulated price for ' + symbol)
      },
    },
    broker: {
      async account() {
        const balance = db
          .prepare(
            'SELECT (SELECT total(amount) FROM deposits)-(SELECT total(cost) FROM fills) AS cash',
          )
          .get()!
        const holdings = new Map<string, { quantity: Decimal; cost: number }>()
        for (const row of db.prepare('SELECT symbol,quantity,cost FROM fills').iterate()) {
          const symbol = String(row.symbol)
          const prior = holdings.get(symbol)
          holdings.set(symbol, {
            quantity: new Decimal(String(row.quantity)).plus(prior?.quantity ?? 0),
            cost: (prior?.cost ?? 0) + Number(row.cost),
          })
        }
        const positions = Array.from(holdings, ([symbol, { quantity, cost }]) => ({
          symbol,
          quantity: quantity.toFixed(),
          costBasis: usd(cost),
          marketValue: quantity.mul(prices[symbol]).toFixed(2),
        }))
        return {
          id: 'local',
          cash: usd(Number(balance.cash)),
          positions,
          openOrders: false,
          blocked: false,
        }
      },
      async submit(buy) {
        const price = prices[buy.symbol]
        const quantity = new Decimal(buy.amount).div(price).toFixed(9, Decimal.ROUND_DOWN)
        db.prepare('INSERT INTO fills VALUES (?,?,?,?,?,?) ON CONFLICT(clientId) DO NOTHING').run(
          buy.clientId,
          randomUUID(),
          buy.symbol,
          quantity,
          price,
          cents(buy.amount),
        )
        return lookup(buy)!
      },
      async lookup(buy) {
        return lookup(buy)
      },
    },
  }
}
