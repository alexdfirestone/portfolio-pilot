import { z } from 'zod'
import { allocate } from './allocation.ts'
import { cents, usd, money, portfolioSchema, symbol, type Slice } from './portfolio.ts'

const name = z.string().trim().min(1).max(80)
export const pathSchema = z.array(name).min(1).max(12)
export const rowSchema = z.strictObject({
  path: pathSchema.describe('Group names followed by the group name or ticker being edited'),
  weight: z.number().positive().max(100).describe('Percent of parent'),
  value: money.optional().describe('Current USD for a holding. Omit for a group.'),
})
export const scenarioSchema = z.strictObject({
  name,
  rows: z.array(rowSchema).min(1).max(500),
  paused: z.array(symbol).default([]),
  reserve: money.default('0.00'),
  minimumOrder: money.default('1.00'),
  cash: money.default('0.00'),
})
export type Scenario = z.infer<typeof scenarioSchema>
export type Row = Scenario['rows'][number]
export type Saved = { id: string; revision: number; scenario: Scenario }
export const pathKey = (path: string[]) => JSON.stringify(path)
export function under(path: string[], ancestor: string[]) {
  return ancestor.every((part, i) => path[i] === part)
}

export function compile(scenario: Scenario) {
  const { rows, name, paused, reserve, minimumOrder } = scenario
  const positions: { symbol: string; marketValue: string }[] = []
  const seen = new Set<string>()
  const tickers = new Set<string>()
  const groups = new Map<string, Slice[]>([['[]', []]])
  for (const { path, weight, value } of rows.toSorted((a, b) => a.path.length - b.path.length)) {
    const key = pathKey(path)
    const label = path.at(-1)!
    const parent = groups.get(pathKey(path.slice(0, -1)))
    if (!parent) throw Error('Missing parent group for ' + path.join(' / '))
    if (seen.has(key)) throw Error('Duplicate slice: ' + path.join(' / '))
    seen.add(key)
    if (value === undefined) {
      const children: Slice[] = []
      groups.set(key, children)
      parent.push({ name: label, weight, children })
    } else {
      if (!symbol.safeParse(label).success || label !== label.toUpperCase())
        throw Error('Use an uppercase ticker for ' + label)
      if (tickers.has(label)) throw Error('Use one balance per ticker: ' + label)
      tickers.add(label)
      positions.push({ symbol: label, marketValue: value })
      parent.push({ symbol: label, weight })
    }
  }
  for (const [key, children] of groups) {
    if (children.reduce((sum, s) => sum + Math.round(s.weight * 100), 0) !== 10000)
      throw Error((JSON.parse(key).join(' / ') || name) + ' weights must total 100%')
  }
  const portfolio = portfolioSchema.parse({
    name,
    children: groups.get('[]'),
    paused,
    reserve,
    minimumOrder,
  })
  return { portfolio, positions }
}

export function simulate(scenario: Scenario, amount: string) {
  const { portfolio, positions } = compile(scenario)
  const deposit = cents(money.parse(amount))
  const plan = allocate(portfolio, positions, deposit, deposit + cents(scenario.cash))
  const total = cents(plan.breakdown[0].current)
  const projected = total + cents(plan.planned)
  const assets = new Map(plan.assets.map((a) => [a.symbol, a]))
  const breakdown = new Map(plan.breakdown.map((b) => [pathKey(b.path.slice(1)), b]))
  const buys = new Map<string, number>()
  for (const { path, value } of scenario.rows) {
    if (value === undefined) continue
    const amount = cents(assets.get(path.at(-1)!)!.buy)
    for (let i = 1; i <= path.length; i++) {
      const key = pathKey(path.slice(0, i))
      buys.set(key, (buys.get(key) ?? 0) + amount)
    }
  }
  const rows = scenario.rows.map((row) => {
    const { path } = row
    const line = breakdown.get(pathKey(path))!
    const parent = breakdown.get(pathKey(path.slice(0, -1)))!
    const asset = row.value === undefined ? undefined : assets.get(path.at(-1)!)!
    const buy = buys.get(pathKey(path))!
    const current = cents(line.current)
    let reason = 'Below target'
    if (!deposit) reason = 'No contribution'
    else if (plan.reserved === plan.deposit) reason = 'Cash reserve'
    else if (asset?.reason === 'paused') reason = 'Paused'
    else if (asset?.reason === 'below minimum') reason = 'Below order minimum'
    else if (!buy) {
      if (parent.allocated === '0.00') reason = 'Parent group received no funds'
      else if (current >= cents(line.target)) reason = 'At or above target'
      else if (!asset) reason = 'No eligible purchases in this group'
      else reason = 'No allocation after rounding'
    }
    return {
      ...row,
      current: line.current,
      buy: usd(buy),
      projected: usd(current + buy),
      target: line.target,
      reason,
    }
  })
  const slices = new Map(rows.map((r) => [pathKey(r.path), r]))
  const result = rows.map((r) => {
    const parent = slices.get(pathKey(r.path.slice(0, -1)))
    const before = parent ? cents(parent.current) : total
    const after = parent ? cents(parent.projected) : projected
    return {
      ...r,
      actualWeight: before ? (100 * cents(r.current)) / before : 0,
      projectedWeight: after ? (100 * cents(r.projected)) / after : 0,
    }
  })
  // Half the sum of absolute deviations avoids double-counting each misplaced dollar.
  const gap = (field: 'current' | 'projected', base: number) =>
    base
      ? plan.assets.reduce(
          (sum, a) => sum + Math.abs((100 * cents(a[field])) / base - a.weight),
          0,
        ) / 2
      : null
  return {
    current: usd(total),
    projected: usd(projected),
    deposit: plan.deposit,
    invested: plan.planned,
    remaining: plan.unallocated,
    beforeGap: gap('current', total),
    afterGap: gap('projected', projected),
    rows: result,
  }
}
export type Projection = ReturnType<typeof simulate>

export function compare(plan: Projection, actual: Record<string, string>) {
  const tickers = new Map(
    plan.rows.filter((r) => r.value !== undefined).map((r) => [r.path.at(-1)!, r.buy]),
  )
  return Array.from(new Set([...tickers.keys(), ...Object.keys(actual)]), (ticker) => {
    const pilot = tickers.get(ticker) ?? '0.00'
    const executed = actual[ticker] ?? '0.00'
    return { ticker, pilot, executed, difference: usd(cents(pilot) - cents(executed)) }
  })
}
