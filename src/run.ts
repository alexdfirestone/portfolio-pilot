import type { Scenario } from './scenario.ts'
import { Decimal } from 'decimal.js'
import type { Account, Buy, Fill } from './adapters/types.ts'
import type { allocate } from './allocation.ts'
import { cents, usd, type Portfolio } from './portfolio.ts'

export type Order = Buy & {
  status: 'queued' | 'sending' | 'unknown' | 'skipped' | 'declined' | Fill['status']
  fill?: Fill
  error?: string
}

export type Run = {
  id: string
  key: string
  createdAt: string
  updatedAt: string
  status: 'pending' | 'completed' | 'partial' | 'failed' | 'held' | 'review'
  quote?: string
  snapshot?: Scenario
  m1?: Record<string, string>
  portfolio: Portfolio
  plan: ReturnType<typeof allocate>
  before: Account
  cashAfterFunding: string
  orders: Order[]
  after?: Account
  reconciliation?: ReturnType<typeof compare>
}

export function settled(order: Order) {
  return ['filled', 'expired', 'rejected', 'canceled', 'skipped', 'declined'].includes(order.status)
}

export function compare(run: Run, after: Account) {
  const problems: string[] = []
  let spent = 0
  for (const order of run.orders) {
    const fill = order.fill
    if (!fill) continue
    const quantity = new Decimal(fill.quantity)
    if ((quantity.gt(0) && !fill.averagePrice) || (quantity.lte(0) && fill.status === 'filled')) {
      problems.push('Missing fill details for ' + order.symbol)
      continue
    }
    const cost = cents(quantity.mul(fill.averagePrice ?? 0).toFixed())
    spent += cost
    if (
      cost > cents(order.amount) ||
      (fill.status === 'filled' && Math.abs(cost - cents(order.amount)) > 1)
    )
      problems.push('Unexpected fill value for ' + order.symbol)
    const prior = run.before.positions.find((p) => p.symbol === order.symbol)?.quantity ?? 0
    const actual = after.positions.find((p) => p.symbol === order.symbol)?.quantity ?? 0
    if (!quantity.plus(prior).equals(actual)) problems.push('Position mismatch for ' + order.symbol)
  }
  const expectedCash = usd(cents(run.cashAfterFunding) - spent)
  if (cents(after.cash) !== cents(expectedCash))
    problems.push('Account cash differs from expected cash')
  return {
    spent: usd(spent),
    remaining: usd(cents(run.plan.deposit) - spent),
    expectedCash,
    problems,
  }
}

export function finish(run: Run, after: Account) {
  run.after = after
  run.reconciliation = compare(run, after)
  if (run.reconciliation.problems.length) run.status = 'review'
  else if (!run.orders.length) run.status = 'held'
  else if (run.orders.every((order) => order.status === 'filled')) run.status = 'completed'
  else run.status = cents(run.reconciliation.spent) > 0 ? 'partial' : 'failed'
}
