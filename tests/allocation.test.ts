import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allocate } from '../src/allocation.ts'
import { cents, example, portfolioSchema, usd } from '../src/portfolio.ts'

const position = (symbol: string, marketValue: string) => ({
  symbol,
  marketValue,
  quantity: '1',
  costBasis: marketValue,
})

test('nested group targets drive the $1000 example', () => {
  const plan = allocate(example, [], 100000, 100000)
  assert.deepEqual(
    plan.assets.map((a) => [a.symbol, a.buy]),
    [
      ['VOO', '450.00'],
      ['VXUS', '150.00'],
      ['QQQ', '200.00'],
      ['MSFT', '120.00'],
      ['NVDA', '80.00'],
    ],
  )
  assert.equal(plan.unallocated, '0.00')
})
test('underweight child of an overweight group receives nothing', () => {
  const plan = allocate(
    example,
    [position('VOO', '900.00'), position('SPY', '1300.00')],
    10000,
    10000,
  )
  assert.deepEqual(
    plan.assets.map((a) => a.buy),
    ['0.00', '0.00', '50.00', '30.00', '20.00'],
  )
  assert.deepEqual(plan.excluded, ['SPY'])
})
test('shared symbols are attributed pro rata and combined before minimums', () => {
  const portfolio = portfolioSchema.parse({
    name: 'Shared',
    children: [
      { name: 'A', weight: 25, children: [{ symbol: 'VOO', weight: 100 }] },
      { name: 'B', weight: 75, children: [{ symbol: 'VOO', weight: 100 }] },
    ],
  })
  const plan = allocate(portfolio, [position('VOO', '40.00')], 110, 110)
  assert.deepEqual(
    plan.breakdown.filter((b) => b.path.length <= 2).map((b) => b.current),
    ['40.00', '10.00', '30.00'],
  )
  assert.equal(plan.assets.length, 1)
  assert.equal(plan.assets[0].buy, '1.10')
})
test('ties are deterministic, small orders are held and reserves use existing cash', () => {
  const portfolio = portfolioSchema.parse({
    name: 'Two',
    reserve: '10.00',
    children: [
      { symbol: 'A', weight: 50 },
      { symbol: 'B', weight: 50 },
    ],
  })
  const plan = allocate(portfolio, [], 500, 1199)
  assert.equal(plan.reserved, '3.01')
  assert.deepEqual(
    plan.assets.map((a) => a.buy),
    ['1.00', '0.00'],
  )
  assert.equal(plan.unallocated, '4.00')
  assert.equal(plan.assets[1].reason, 'below minimum')
  assert.equal(allocate(portfolio, [], 500, 1500).planned, '5.00')
})
test('pausing leaves spare cash rather than overbuying other positions', () => {
  const plan = allocate({ ...example, paused: ['VOO', 'QQQ'] }, [], 100000, 100000)
  assert.equal(plan.unallocated, '650.00')
})
test('all sibling totals must equal 100 and repeated siblings are invalid', () => {
  for (const children of [
    [{ name: 'Group', weight: 100, children: [{ symbol: 'A', weight: 99 }] }],
    [
      { symbol: 'Voo', weight: 50 },
      { symbol: 'VOO', weight: 50 },
    ],
    [
      { symbol: 'A', weight: -1 },
      { symbol: 'B', weight: 101 },
    ],
    [],
  ])
    assert.equal(portfolioSchema.safeParse({ name: 'P', children }).success, false)
})
test('hundreds of deposits conserve cents under changing holdings and group weights', () => {
  for (let amount = 1; amount < 90000; amount += 173) {
    const plan = allocate(
      example,
      [position('MSFT', usd(amount % 417)), position('VXUS', usd(amount * 2))],
      amount,
      amount,
    )
    assert.equal(
      plan.assets.reduce((n, a) => n + cents(a.buy), 0) + cents(plan.unallocated),
      amount,
    )
    assert.ok(cents(plan.unallocated) >= 0)
    assert.ok(plan.assets.every((a) => cents(a.buy) === 0 || cents(a.buy) >= 100))
  }
})

test('a cent awarded to a nested group reaches its security', () => {
  const p = portfolioSchema.parse({
    name: 'Fraction',
    children: [
      { name: 'A', weight: 33.34, children: [{ symbol: 'VOO', weight: 100 }] },
      { symbol: 'MSFT', weight: 33.33 },
      { symbol: 'NVDA', weight: 33.33 },
    ],
  })
  const plan = allocate(p, [], 1000, 1000)
  assert.deepEqual(
    plan.assets.map((a) => a.buy),
    ['3.34', '3.33', '3.33'],
  )
})
