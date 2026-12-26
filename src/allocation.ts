import { Decimal } from 'decimal.js'
import { cents, usd, type Portfolio, type Slice } from './portfolio.ts'
import type { Position } from './adapters/types.ts'

type Branch = {
  name: string
  weight: Decimal
  children: Branch[]
  current: Decimal
  eligible: boolean
}

function sum(values: Decimal[]) {
  return values.reduce((total, value) => total.plus(value), new Decimal(0))
}

// Distribute whole cents by largest remainder. Ties follow portfolio order.
function split(budget: number, gaps: Decimal[]) {
  const total = sum(gaps)
  if (total.isZero()) return gaps.map(() => 0)
  budget = Math.min(budget, total.ceil().toNumber())
  const quotas = gaps.map((g) => g.mul(budget).div(total))
  const amounts = quotas.map((q) => q.floor().toNumber())
  const remaining = budget - amounts.reduce((a, b) => a + b, 0)
  const ranked = quotas.map((q, i) => ({ i, remainder: q.minus(amounts[i]) }))
  ranked.sort((a, b) => b.remainder.cmp(a.remainder))
  for (const { i } of ranked.slice(0, remaining)) amounts[i]++
  return amounts
}

export function allocate(
  portfolio: Portfolio,
  positions: Pick<Position, 'symbol' | 'marketValue'>[],
  deposit: number,
  cashAfter: number,
) {
  const budget = Math.min(deposit, Math.max(0, cashAfter - cents(portfolio.reserve)))
  const weights = new Map<string, Decimal>()
  const values = new Map(positions.map((p) => [p.symbol, cents(p.marketValue)]))

  function build(slice: Slice, parentWeight: Decimal): Branch {
    const weight = parentWeight.mul(slice.weight).div(100)
    const children = 'children' in slice ? slice.children.map((s) => build(s, weight)) : []
    if ('symbol' in slice) weights.set(slice.symbol, weight.plus(weights.get(slice.symbol) ?? 0))
    return {
      name: 'symbol' in slice ? slice.symbol : slice.name,
      weight,
      children,
      current: new Decimal(0),
      eligible: false,
    }
  }
  const root = build({ ...portfolio, weight: 100 }, new Decimal(1))

  // Attribute a shared ticker's single holding to its groups pro rata by target.
  function measure(node: Branch) {
    if (node.children.length) {
      node.children.forEach(measure)
      node.current = sum(node.children.map((c) => c.current))
      node.eligible = node.children.some((c) => c.eligible)
    } else {
      node.current = node.weight.div(weights.get(node.name)!).mul(values.get(node.name) ?? 0)
      node.eligible = !portfolio.paused.includes(node.name)
    }
  }
  measure(root)
  const total = root.current.plus(budget)
  const purchases = new Map<string, number>()
  const breakdown: { path: string[]; current: string; target: string; allocated: string }[] = []
  function distribute(node: Branch, amount: number, path: string[]) {
    const target = total.mul(node.weight)
    breakdown.push({
      path,
      current: usd(node.current.round().toNumber()),
      target: usd(target.round().toNumber()),
      allocated: usd(amount),
    })
    if (!node.children.length) {
      purchases.set(node.name, (purchases.get(node.name) ?? 0) + amount)
      return
    }
    const gaps = node.children.map((child) =>
      child.eligible
        ? Decimal.max(0, total.mul(child.weight).minus(child.current))
        : new Decimal(0),
    )
    const amounts = split(amount, gaps)
    node.children.forEach((child, i) => distribute(child, amounts[i], [...path, child.name]))
  }
  distribute(root, budget, [root.name])

  const assets = Array.from(weights, ([symbol, weight]) => {
    const current = values.get(symbol) ?? 0
    const proposed = purchases.get(symbol) ?? 0
    const reason = portfolio.paused.includes(symbol)
      ? 'paused'
      : !proposed
        ? 'no allocation'
        : proposed < cents(portfolio.minimumOrder)
          ? 'below minimum'
          : null
    const buy = reason ? 0 : proposed
    return {
      symbol,
      weight: weight.mul(100).toNumber(),
      current: usd(current),
      target: total.mul(weight).div(100).toFixed(2),
      buy: usd(buy),
      projected: usd(current + buy),
      reason,
    }
  })
  const invested = assets.reduce((n, a) => n + cents(a.buy), 0)
  return {
    deposit: usd(deposit),
    reserved: usd(deposit - budget),
    planned: usd(invested),
    unallocated: usd(deposit - invested),
    assets,
    breakdown,
    excluded: positions.filter((p) => !weights.has(p.symbol)).map((p) => p.symbol),
  }
}
