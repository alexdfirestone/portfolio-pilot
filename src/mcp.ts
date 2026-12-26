import { remotePilot } from './remote.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { money, symbol } from './portfolio.ts'
import {
  compare,
  compile,
  simulate,
  pathSchema,
  scenarioSchema,
  rowSchema,
  under,
  pathKey,
} from './scenario.ts'
import { revision, scenarioId, scenarios } from './scenario-store.ts'

type Options = { folder?: string; apiPort?: number; paperOrders?: boolean; editTargets?: boolean }

export function createPilotMcp({
  folder,
  apiPort = 3000,
  paperOrders = false,
  editTargets = false,
}: Options = {}) {
  const server = new McpServer({ name: 'portfolio-pilot', version: '1.0.0' })
  const remote = process.env.PILOT_REMOTE_ORIGIN
    ? remotePilot(process.env.PILOT_REMOTE_ORIGIN, process.env.PILOT_AGENT_TOKEN ?? '')
    : undefined
  const db = remote ?? scenarios(folder)
  const scenario = { id: scenarioId }
  const version = { ...scenario, revision }
  const amount = money.describe('USD decimal string, for example 2500.00')
  const plan = { ...scenario, amount }
  const run = { id: z.uuid() }
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: S,
    mode: 'read' | 'write' | 'order',
    fn: (input: z.output<z.ZodObject<S>>) => unknown,
  ) {
    const inputSchema = z.strictObject(schema)
    server.registerTool(
      name,
      {
        description,
        inputSchema: schema as z.ZodRawShape,
        annotations: {
          readOnlyHint: mode === 'read',
          destructiveHint: mode !== 'read',
          openWorldHint: name.startsWith('broker_'),
        },
      },
      async (input: unknown) => {
        try {
          const result = await fn(inputSchema.parse(input))
          return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
        } catch (e) {
          return {
            isError: true,
            content: [
              { type: 'text' as const, text: e instanceof Error ? e.message : 'Operation failed' },
            ],
          }
        }
      },
    )
  }
  tool('list_scenarios', 'List private simulation snapshots and revisions.', {}, 'read', () =>
    db.list(),
  )
  tool('get_scenario', 'Get all groups, weights, balances and rules.', scenario, 'read', ({ id }) =>
    db.get(id),
  )
  tool(
    'create_scenario',
    'Create a simulation. Each group needs its own row. Siblings sum to 100. Include value on every ticker only. Use each ticker once.',
    scenarioSchema.shape,
    'write',
    (s) => db.create(s),
  )
  tool(
    'copy_scenario',
    'Duplicate a scenario under a new name.',
    { ...scenario, name: z.string() },
    'write',
    async ({ id, name }) => db.create({ ...(await db.get(id)).scenario, name }),
  )
  tool(
    'replace_scenario',
    'Replace all rows and rules atomically using the latest revision.',
    { ...version, scenario: scenarioSchema },
    'write',
    (s) => db.update(s),
  )
  tool(
    'delete_scenario',
    'Delete one local scenario and all its rows.',
    version,
    'write',
    ({ id, revision }) => db.delete(id, revision),
  )
  tool(
    'edit_slices',
    'Batch add (row only), delete (path only), or replace/move (path and row) groups and holdings in sequence. Group changes include descendants. Final sibling weights must total 100%.',
    {
      ...version,
      changes: z
        .array(z.strictObject({ path: pathSchema.optional(), row: rowSchema.optional() }))
        .min(1),
    },
    'write',
    async ({ id, revision, changes }) => {
      const { scenario } = await db.get(id)
      for (const { path, row } of changes) {
        if (!path) {
          if (!row) throw Error('Provide path or row')
          scenario.rows.push(row)
          continue
        }
        const prior = scenario.rows.find((r) => pathKey(r.path) === pathKey(path))
        if (!prior) throw Error('Unknown path ' + path.join('/'))
        if (!row) scenario.rows = scenario.rows.filter((r) => !under(r.path, path))
        else {
          if ((row.value === undefined) !== (prior.value === undefined))
            throw Error('Replace with the same slice type')
          for (const child of scenario.rows.filter((r) => under(r.path, path)))
            child.path = [...row.path, ...child.path.slice(path.length)]
          Object.assign(prior, row)
        }
      }
      return db.update({ id, revision, scenario })
    },
  )
  tool(
    'simulate_deposit',
    'Preview group and holding buys, skips, before and after drift. No account changes.',
    plan,
    'read',
    async ({ id, amount }) => simulate((await db.get(id)).scenario, amount),
  )
  tool(
    'compare_buys',
    'Compare projected buys to actual buys in USD for the same snapshot and deposit. Omitted tickers mean zero.',
    { ...plan, buys: z.record(symbol, money) },
    'read',
    async ({ id, amount, buys }) => compare(simulate((await db.get(id)).scenario, amount), buys),
  )

  async function api(path: string, body?: object, key?: string) {
    if (remote) return remote.call(path, body ? 'POST' : 'GET', body)
    const headers = new Headers()
    if (body) headers.set('content-type', 'application/json')
    if (key) headers.set('idempotency-key', key)
    const res = await fetch('http://127.0.0.1:' + apiPort + '/' + path, {
      method: body ? (path === 'portfolio' ? 'PUT' : 'POST') : 'GET',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    })
    const data = await res.json()
    if (!res.ok) throw Error(data.error ?? 'Broker service unavailable')
    return data
  }
  tool(
    'broker_status',
    'Identify the active backend, pending orders and reconciliation issues.',
    {},
    'read',
    () => api('health'),
  )
  tool('broker_account', 'Read broker cash, positions and trading restrictions.', {}, 'read', () =>
    api('account'),
  )
  tool(
    'broker_summary',
    'Read cash and positions with drift against the active strategy.',
    {},
    'read',
    () => api('summary'),
  )
  tool('broker_portfolio', 'Read active targets and buying rules.', {}, 'read', () =>
    api('portfolio'),
  )
  tool(
    'broker_preview',
    'Preview buys using the active backend, separate from saved scenarios. Never submits.',
    { amount },
    'read',
    ({ amount }) => api('preview', { amount }),
  )
  tool('broker_history', 'List the latest investment runs.', {}, 'read', () => api('runs'))
  tool(
    'broker_run',
    'Read an investment run with fills, events and discrepancies.',
    run,
    'read',
    ({ id }) => api('runs/' + id),
  )
  if (!remote)
    tool(
      'broker_reconcile',
      'Refresh a run against existing orders. Never resubmits.',
      run,
      'write',
      ({ id }) => api('runs/' + id + '/reconcile', {}),
    )
  if (!remote && editTargets)
    tool(
      'broker_apply_targets',
      'Replace the active strategy with a reviewed scenario revision. Copies targets and buying rules only. Never changes balances or submits orders. Requires explicit approval.',
      { ...version, approved: z.literal(true), mode: z.enum(['simulator', 'alpaca-paper']) },
      'write',
      async ({ id, revision, mode }) => {
        const health = await api('health')
        if (health.mode !== mode || health.liveTrading !== false) throw Error('Wrong broker mode')
        if (health.pending || health.review) throw Error('Reconcile the existing run first')
        const stored = await db.get(id)
        if (stored.revision !== revision) throw Error('Scenario changed. Review it again.')
        return api('portfolio', compile(stored.scenario).portfolio)
      },
    )
  if (!remote && paperOrders)
    tool(
      'broker_submit_paper',
      'Submit only after explicit user approval of this exact broker_preview. Existing Alpaca paper cash only. Retry with the same unique key.',
      {
        amount,
        quote: z.string().regex(/^[a-f0-9]{64}$/),
        key: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
        approved: z.literal(true),
      },
      'order',
      async ({ amount, quote, key }) => {
        const health = await api('health')
        if (health.mode !== 'alpaca-paper' || health.liveTrading !== false)
          throw Error('Requires Alpaca paper mode')
        return api('deposits', { amount, quote }, key)
      },
    )
  return { server, db }
}
