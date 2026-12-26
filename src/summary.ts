import { Decimal } from 'decimal.js'
import type { Account } from './adapters/types.ts'
import { allocate } from './allocation.ts'
import { cents, usd, type Portfolio } from './portfolio.ts'

// Snapshot of the currently targeted securities. A change of target never implies a sale.
export function summarize(portfolio: Portfolio, account: Account) {
  const { assets, excluded } = allocate(portfolio, account.positions, 0, cents(account.cash))
  const positions = new Map(account.positions.map((p) => [p.symbol, p]))
  const invested = assets.reduce((total, a) => total + cents(a.current), 0)
  const holdings = assets.map((a) => {
    const position = positions.get(a.symbol)
    const cost = cents(position?.costBasis ?? '0')
    const actual = invested
      ? new Decimal(a.current).mul(10000).div(invested).toDecimalPlaces(4)
      : new Decimal(0)
    return {
      symbol: a.symbol,
      quantity: position?.quantity ?? '0',
      current: a.current,
      costBasis: usd(cost),
      unrealized: usd(cents(a.current) - cost),
      targetWeight: a.weight,
      actualWeight: actual.toNumber(),
      driftPoints: actual.minus(a.weight).toNumber(),
    }
  })
  const basis = holdings.reduce((total, h) => total + cents(h.costBasis), 0)
  return {
    name: portfolio.name,
    openOrders: account.openOrders,
    cash: account.cash,
    invested: usd(invested),
    accountValue: usd(
      account.positions.reduce((total, p) => total + cents(p.marketValue), cents(account.cash)),
    ),
    costBasis: usd(basis),
    unrealized: usd(invested - basis),
    holdings,
    excluded,
  }
}
