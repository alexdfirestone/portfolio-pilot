import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, compile, scenarioSchema, simulate } from '../src/scenario.ts'
import { scenarios } from '../src/scenario-store.ts'

const snapshot = scenarioSchema.parse({
  name: 'Test',
  rows: [
    { path: ['Core'], weight: 80 },
    { path: ['Core', 'AAA'], weight: 50, value: '600' },
    { path: ['Core', 'BBB'], weight: 50, value: '0' },
    { path: ['Growth'], weight: 20 },
    { path: ['Growth', 'CCC'], weight: 50, value: '400' },
    { path: ['Growth', 'DDD'], weight: 50, value: '0' },
  ],
})

test('projections show group drift, skipped children, and differences including absent tickers', () => {
  const plan = simulate(snapshot, '100')
  assert.equal(plan.current, '1000.00')
  assert.equal(plan.projected, '1100.00')
  assert.deepEqual(
    plan.rows.map((r) => r.buy),
    ['100.00', '0.00', '100.00', '0.00', '0.00', '0.00'],
  )
  assert.equal(plan.rows[1].reason, 'At or above target')
  assert.equal(plan.rows[3].reason, 'At or above target')
  assert.equal(plan.rows[5].reason, 'Parent group received no funds')
  assert.equal(plan.rows[2].projectedWeight, 10000 / 700)
  assert.equal(plan.beforeGap, 50)
  assert.ok(Math.abs(plan.afterGap! - (50 - 10000 / 1100)) < 1e-9)
  assert.deepEqual(
    compare(plan, { EEE: '100' }).map((r) => r.difference),
    ['0.00', '100.00', '0.00', '0.00', '-100.00'],
  )
  assert.equal(simulate(snapshot, '0').invested, '0.00')
  assert.equal(snapshot.rows[2].value, '0')
})
test('group buys count only orders that clear the minimum, reserve and pause rules', () => {
  const paused = simulate({ ...snapshot, paused: ['BBB'] }, '100')
  assert.equal(paused.rows[2].reason, 'Paused')
  assert.equal(paused.invested, '0.00')
  const small = simulate({ ...snapshot, minimumOrder: '15', cash: '5', reserve: '95' }, '100')
  assert.equal(small.rows[2].reason, 'Below order minimum')
  assert.equal(small.rows[0].buy, '0.00')
  assert.equal(small.remaining, '100.00')
  assert.equal(small.beforeGap, small.afterGap)
  const reserve = simulate({ ...snapshot, cash: '5', reserve: '95' }, '100')
  assert.equal(reserve.invested, '10.00')
  assert.equal(reserve.remaining, '90.00')
})
test('invalid trees cannot double count balances or leave target gaps', () => {
  const bad = structuredClone(snapshot)
  bad.rows[2].path = ['Core', 'CCC']
  assert.throws(() => compile(bad), /one balance/)
  bad.rows[2].path = ['Other', 'BBB']
  assert.throws(() => compile(bad), /Missing parent/)
  assert.throws(() => compile({ ...snapshot, rows: snapshot.rows.slice(0, -1) }), /total 100/)
})
test('web and MCP connections share revisions and never resurrect deleted snapshots', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'pilot-scenarios-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  writeFileSync(
    join(folder, 'snapshot.json'),
    JSON.stringify([{ name: 'Group', weight: 100, holdings: [['XYZ', 100, '100.25']] }]),
  )
  const web = scenarios(folder),
    agent = scenarios(folder)
  const id = String(web.list()[0].id)
  const initial = agent.get(id)
  assert.equal(simulate(initial.scenario, '10').projected, '110.25')
  const updated = web.update({ ...initial, scenario: snapshot })
  assert.throws(() => agent.update(initial), /changed/)
  assert.throws(() => agent.delete(id, initial.revision), /changed/)
  assert.deepEqual(agent.get(id), updated)
  agent.delete(id, updated.revision)
  web.close()
  agent.close()
  const reopened = scenarios(folder)
  assert.deepEqual(reopened.list(), [])
  reopened.close()
})
