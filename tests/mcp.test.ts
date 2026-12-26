import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createApp } from '../src/app.ts'

test('stdio agent can manage a scenario and compare buys without submitting orders', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'pilot-mcp-'))
  const app = createApp()
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const client = new Client({ name: 'pilot-test', version: '1.0' })
  t.after(async () => {
    await client.close()
    await app.close()
    rmSync(folder, { recursive: true, force: true })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['scripts/mcp.ts'],
      env: { PILOT_SCENARIOS_DIR: folder, PILOT_API_PORT: new URL(url).port },
    }),
  )
  const names = (await client.listTools()).tools.map((t) => t.name)
  assert.ok(!names.includes('broker_submit_paper'))
  assert.ok(!names.includes('broker_apply_targets'))
  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = await client.callTool({ name, arguments: args })
    const message = (r.content as { text: string }[])[0].text
    assert.ok(!r.isError, message)
    return JSON.parse(message)
  }
  assert.equal((await call('list_scenarios')).length, 1)
  const { id, revision } = await call('create_scenario', {
    name: 'Base',
    rows: [
      { path: ['Group'], weight: 100 },
      { path: ['Group', 'ABC'], weight: 100, value: '0' },
    ],
  })
  const copy = await call('copy_scenario', { id, name: 'Backup' })
  const edited = await call('edit_slices', {
    id,
    revision,
    changes: [
      { path: ['Group'], row: { path: ['Core'], weight: 100 } },
      { path: ['Core', 'ABC'], row: { path: ['Core', 'ABC'], weight: 60, value: '0' } },
      { row: { path: ['Core', 'XYZ'], weight: 40, value: '0' } },
    ],
  })
  assert.equal(edited.revision, 2)
  await assert.rejects(call('delete_scenario', { id, revision }), /changed/)
  assert.equal((await call('get_scenario', { id: copy.id })).scenario.rows.length, 2)
  const input = { id, amount: '100.00' }
  const preview = await call('simulate_deposit', input)
  assert.deepEqual(
    preview.rows.map((r: { buy: string }) => r.buy),
    ['100.00', '60.00', '40.00'],
  )
  const diff = await call('compare_buys', { ...input, buys: { ABC: '61', XYZ: '39' } })
  assert.equal(diff[0].difference, '-1.00')
  const updated = await call('edit_slices', {
    id,
    revision: 2,
    changes: [{ path: ['Core'] }, { row: { path: ['DEF'], weight: 100, value: '25.00' } }],
  })
  assert.equal(updated.scenario.rows.length, 1)
  await call('replace_scenario', {
    ...updated,
    scenario: { ...updated.scenario, name: 'Replaced' },
  })
  await call('delete_scenario', { id, revision: 4 })
  assert.equal((await call('list_scenarios')).length, 2)
  assert.equal((await call('broker_status')).liveTrading, false)
  await call('broker_preview', { amount: '100' })
  assert.deepEqual(await call('broker_history'), [])
})

test('opt-in strategy updates require the reviewed scenario and broker mode, and cannot copy balances', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'pilot-config-'))
  const app = createApp()
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const client = new Client({ name: 'test', version: '1.0' })
  t.after(async () => {
    await client.close()
    await app.close()
    rmSync(folder, { recursive: true, force: true })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['scripts/mcp.ts'],
      env: {
        PILOT_SCENARIOS_DIR: folder,
        PILOT_API_PORT: new URL(url).port,
        PILOT_ENABLE_TARGET_EDITS: 'true',
        PILOT_ENABLE_PAPER_ORDERS: 'true',
      },
    }),
  )
  const res = await client.callTool({
    name: 'create_scenario',
    arguments: { name: 'Test', rows: [{ path: ['VOO'], weight: 100, value: '999.99' }] },
  })
  const { id, revision } = JSON.parse((res.content as { text: string }[])[0].text)
  const apply = (mode: string, rev: number) =>
    client.callTool({
      name: 'broker_apply_targets',
      arguments: { id, revision: rev, mode, approved: true },
    })
  assert.ok((await apply('alpaca-paper', revision)).isError)
  assert.ok((await apply('simulator', revision + 1)).isError)
  assert.ok(!(await apply('simulator', revision)).isError)
  const portfolio = (await app.inject('/portfolio')).json()
  assert.deepEqual(portfolio.children, [{ symbol: 'VOO', weight: 100 }])
  const submit = await client.callTool({
    name: 'broker_submit_paper',
    arguments: { amount: '100', key: 'test', quote: '0'.repeat(64), approved: true },
  })
  assert.ok(submit.isError)
  assert.deepEqual((await app.inject('/runs')).json(), [])
})
