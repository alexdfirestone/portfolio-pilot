import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import type { Run } from '../src/run.ts'

function fixture(t: TestContext) {
  const app = createApp()
  t.after(() => app.close())
  return app
}
const deposit = (key = 'test', amount = '1000.00') => ({
  method: 'POST' as const,
  url: '/deposits',
  headers: { 'idempotency-key': key },
  payload: { amount },
})

test('preview is read-only and simulation matches projection, history and fills', async (t) => {
  const app = fixture(t)
  const preview = await app.inject({ method: 'POST', url: '/preview', payload: { amount: '1000' } })
  assert.equal(preview.statusCode, 200)
  assert.equal((await app.inject('/account')).json().cash, '0.00')
  assert.deepEqual((await app.inject('/runs')).json(), [])
  const res = await app.inject(deposit())
  const run = res.json<Run>()
  assert.equal(res.statusCode, 200)
  assert.deepEqual(run.plan, preview.json().plan)
  assert.equal(run.status, 'completed')
  assert.equal(run.after?.cash, '0.00')
  assert.equal(run.orders.length, 5)
  assert.ok(run.orders.every((o) => o.fill?.quantity.includes('.')))
  assert.deepEqual(
    run.after?.positions.map((p) => p.marketValue),
    run.plan.assets.map((a) => a.buy),
  )
  const details = await app.inject(res.headers.location as string)
  assert.equal(details.json().events.length, 12)
  assert.equal((await app.inject('/runs')).json()[0].spent, '1000.00')
  assert.equal((await app.inject(deposit('next'))).json().status, 'completed')
})
test('replays survive server restart without double crediting or submitting', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'pilot-'))
  t.after(() => rmSync(folder, { recursive: true }))
  const database = join(folder, 'test.sqlite')
  const first = createApp({ database })
  const config = { name: 'One', reserve: '50.00', children: [{ symbol: 'MSFT', weight: 100 }] }
  assert.equal(
    (await first.inject({ method: 'PUT', url: '/portfolio', payload: config })).statusCode,
    200,
  )
  const initial = await first.inject(deposit())
  await first.close()
  const second = createApp({ database })
  try {
    const replay = await second.inject(deposit())
    assert.deepEqual(replay.json(), initial.json())
    assert.equal((await second.inject('/account')).json().cash, '50.00')
    assert.equal((await second.inject('/portfolio')).json().name, 'One')
    assert.equal((await second.inject(deposit('test', '5'))).statusCode, 409)
    assert.equal((await second.inject('/runs')).json().length, 1)
  } finally {
    await second.close()
  }
})
test('concurrent replays cannot start two batches', async (t) => {
  const app = fixture(t)
  const responses = await Promise.all(Array.from({ length: 6 }, () => app.inject(deposit())))
  assert.ok(responses.every((r) => [200, 409].includes(r.statusCode)))
  assert.equal((await app.inject('/runs')).json().length, 1)
})
test('bad requests create no credit, including unsupported simulated assets', async (t) => {
  const app = fixture(t)
  for (const amount of ['-1', '0', '1.001', '1e9', 'NaN']) {
    assert.equal((await app.inject(deposit('bad', amount))).statusCode, 400)
  }
  assert.equal((await app.inject({ ...deposit(), headers: {} })).statusCode, 400)
  assert.equal(
    (await app.inject({ ...deposit(), headers: { origin: 'https://bad.example' } })).statusCode,
    403,
  )
  await app.inject({
    method: 'PUT',
    url: '/portfolio',
    payload: { name: 'Test', children: [{ symbol: 'FAKE', weight: 100 }] },
  })
  assert.equal((await app.inject(deposit())).statusCode, 422)
  assert.equal((await app.inject('/account')).json().cash, '0.00')
  assert.deepEqual((await app.inject('/runs')).json(), [])
})
test('sub-minimum budget is recorded as uninvested cash', async (t) => {
  const app = fixture(t)
  const run = (await app.inject(deposit('small', '0.99'))).json()
  assert.equal(run.status, 'held')
  assert.equal(run.after.cash, '0.99')
  assert.equal(run.orders.length, 0)
})

test('repricing a holding changes group drift and the next cash allocation', async (t) => {
  const app = fixture(t)
  await app.inject(deposit())
  const quote = await app.inject({
    method: 'PUT',
    url: '/prices/VOO',
    payload: { price: '1046.90' },
  })
  assert.equal(quote.statusCode, 200)
  const summary = (await app.inject('/summary')).json()
  assert.equal(summary.invested, '1450.00')
  assert.equal(summary.unrealized, '450.00')
  assert.ok(summary.holdings[0].driftPoints > 0)
  const next = (await app.inject(deposit('next', '100.00'))).json<Run>()
  assert.deepEqual(
    next.orders.map((o) => [o.symbol, o.amount]),
    [
      ['QQQ', '50.00'],
      ['MSFT', '30.00'],
      ['NVDA', '20.00'],
    ],
  )
  assert.equal(next.status, 'completed')
  assert.equal(next.after?.cash, '0.00')
})
test('invalid portfolio updates leave the last portfolio intact', async (t) => {
  const app = fixture(t)
  const before = (await app.inject('/portfolio')).json()
  for (const patch of [
    { minimumOrder: 'bad' },
    { reserve: '-5.00' },
    { unknown: 1 },
    { children: [] },
  ]) {
    const res = await app.inject({
      method: 'PUT',
      url: '/portfolio',
      payload: { ...before, ...patch },
    })
    assert.equal(res.statusCode, 400)
  }
  assert.deepEqual((await app.inject('/portfolio')).json(), before)
})

test('review becomes stale after a change to the allocation and cannot trigger a deposit', async (t) => {
  const app = fixture(t)
  const preview = await app.inject({
    method: 'POST',
    url: '/preview',
    payload: { amount: '1000.00' },
  })
  const { quote, portfolio } = preview.json()
  assert.equal(quote.length, 64)
  const confirmation = { ...deposit(), payload: { amount: '1000.00', quote } }
  await app.inject({ method: 'PUT', url: '/portfolio', payload: { ...portfolio, paused: ['VOO'] } })
  assert.equal((await app.inject(confirmation)).statusCode, 409)
  assert.equal((await app.inject('/account')).json().cash, '0.00')
  await app.inject({ method: 'PUT', url: '/portfolio', payload: portfolio })
  assert.equal((await app.inject(confirmation)).json().status, 'completed')
  assert.equal((await app.inject(confirmation)).json().status, 'completed')
  assert.equal((await app.inject('/runs')).json().length, 1)
})
