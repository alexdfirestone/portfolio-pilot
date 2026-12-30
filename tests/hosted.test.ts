import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { hostedRequest } from '../src/hosted.ts'
import { postgres } from '../src/postgres.ts'
import type { Adapters } from '../src/adapters/types.ts'

const origin = 'https://pilot.example.com'
const token = randomUUID()
const session = randomUUID()
const secret = randomUUID()
const setup = randomUUID()
Object.assign(process.env, {
  PILOT_WEB_ORIGIN: origin,
  PILOT_AGENT_TOKEN: token,
  CRON_SECRET: secret,
  PILOT_SETUP_CODE: setup,
  PILOT_PAPER_ORDERS: 'true',
})

function call(
  path: string,
  body?: object,
  access = 'owner',
  adapters?: Adapters,
  clerkId?: string,
) {
  const headers = new Headers({
    'content-type': 'application/json',
    host: new URL(origin).host,
    origin,
    'x-pilot': '1',
    'idempotency-key': 'integration',
  })
  if (access === 'owner') headers.set('cookie', '__Host-pilot=' + session)
  else if (access) headers.set('authorization', 'Bearer ' + access)
  return hostedRequest(
    new Request(origin + '/api/' + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    }),
    adapters,
    async () => clerkId ?? null,
  )
}

test('cron and planning credentials grant no paper submission rights', async () => {
  assert.equal((await call('cron', undefined, '')).status, 401)
  assert.equal((await call('cron', undefined, token)).status, 401)
  assert.equal((await call('deposits', { amount: '100' }, token)).status, 403)
  assert.equal((await call('auth/options', {}, token)).status, 403)
  assert.equal((await call('household', undefined, token)).status, 403)
  assert.equal((await call('household/cron', undefined, '')).status, 401)
})

const connectionString = process.env.PILOT_TEST_DATABASE_URL
test(
  'serverless paper transfer survives cold starts, overlapping workers and replay',
  { skip: !connectionString },
  async (t) => {
    const root = new Client({ connectionString })
    await root.connect()
    const schema = 'pilot_test_' + randomUUID().replaceAll('-', '')
    await root.query('CREATE SCHEMA ' + schema)
    const url = new URL(connectionString!)
    url.searchParams.set('options', '-c search_path=' + schema)
    process.env.DATABASE_URL_UNPOOLED = url.href
    const db = new Client({ connectionString: url.href })
    await db.connect()
    t.after(async () => {
      await db.end()
      await root.query('DROP SCHEMA ' + schema + ' CASCADE')
      await root.end()
    })
    assert.equal((await call('scenarios', undefined, '')).status, 401)
    assert.equal((await call('auth/options', { code: 'wrong' }, '')).status, 403)
    const opts = await (await call('auth/options', { code: setup }, '')).json()
    assert.equal(opts.options.rp.id, 'pilot.example.com')
    assert.equal(
      (await call('auth/verify', { id: opts.id, response: { id: 'fake' } }, '')).status,
      401,
    )
    assert.equal((await db.query('SELECT * FROM pilot_challenges')).rowCount, 0)
    await db.query('INSERT INTO pilot_sessions(hash) VALUES ($1)', [
      createHash('sha256').update(session).digest(),
    ])
    await db.query("INSERT INTO pilot_owner(id,public_key,counter) VALUES ('test',$1,0)", [
      Buffer.from('key'),
    ])
    Object.assign(process.env, {
      HOUSEHOLD_AUTH: 'clerk',
      CLERK_OWNER_ID: 'user_1',
      CLERK_PARTNER_ID: 'user_2',
    })
    assert.equal((await call('household')).status, 401)
    assert.equal((await call('household', undefined, 'owner', undefined, 'user_3')).status, 403)
    assert.equal(
      (await call('household/budget', { month: '2026-01', limit: '2000' }, '', undefined, 'user_1'))
        .status,
      200,
    )
    assert.deepEqual(
      await (await call('household/budget', { month: '2026-01' }, '', undefined, 'user_2')).json(),
      { limit: '2000.00' },
    )
    assert.equal((await call('portfolio', undefined, '', undefined, 'user_1')).status, 401)
    assert.equal((await call('household', undefined, token, undefined, 'user_2')).status, 403)
    delete process.env.HOUSEHOLD_AUTH
    const invitation = await (await call('household/invite', {})).json()
    assert.equal((await (await call('auth/options', invitation, '')).json()).register, true)
    await call('household/invite', {})
    assert.equal((await call('auth/options', invitation, '')).status, 403)
    await db.query('UPDATE pilot_sessions SET partner=true')
    assert.equal((await (await call('household')).json()).member, 'partner')
    assert.equal((await call('scenarios')).status, 403)
    assert.equal((await call('deposits', {})).status, 403)
    assert.equal((await call('summary')).status, 403)
    await db.query('UPDATE pilot_sessions SET partner=false')
    const snapshot = {
      name: 'Mirror',
      rows: [
        { path: ['ABC'], weight: 50, value: '1000' },
        { path: ['XYZ'], weight: 50, value: '200' },
      ],
    }
    const saved = await (await call('scenarios', snapshot, token)).json()
    assert.equal((await (await call('scenarios?id=' + saved.id)).json()).scenario.name, 'Mirror')
    let orders = 0,
      filled = false
    const paper: Adapters = {
      mode: 'alpaca-paper',
      funding: { kind: 'existing-paper-cash', cashAfter: (cash) => cash, record() {} },
      market: { async checkFractional() {} },
      broker: {
        async account() {
          return {
            id: 'my-account',
            cash: filled ? '900' : '1000',
            blocked: false,
            openOrders: false,
            positions: filled
              ? [{ symbol: 'XYZ', marketValue: '100', costBasis: '100', quantity: '0.5' }]
              : [],
          }
        },
        async submit(order) {
          assert.equal(order.symbol, 'XYZ')
          orders++
          return { status: 'open', brokerId: 'id', quantity: '0', averagePrice: null }
        },
        async lookup() {
          filled = true
          return { status: 'filled', brokerId: 'id', quantity: '0.5', averagePrice: '200' }
        },
      },
    }
    const api = (path: string, body?: object, access = 'owner') => call(path, body, access, paper)
    const status = await (await api('health', undefined, token)).json()
    assert.equal(status.mode, 'alpaca-paper')
    assert.equal(status.liveTrading, false)
    const summary = await (await api('summary')).json()
    assert.equal(summary.openOrders, false)
    assert.equal(summary.name, (await (await api('portfolio')).json()).name)
    assert.deepEqual(await (await api('runs?limit=1')).json(), [])
    assert.equal((await api('runs?limit=101')).status, 400)
    assert.equal((await api('prices')).status, 404)
    const input = { amount: '100', snapshot }
    assert.equal((await api('deposits', input)).status, 400)
    const { quote } = await (await api('preview', input)).json()
    assert.ok(quote)
    const transfer = { ...input, quote }
    const { store } = await postgres(db)
    const unlock = await store.lock!()
    assert.equal((await api('deposits', transfer)).status, 409)
    await unlock()
    assert.equal(orders, 0)
    process.env.PILOT_PAPER_ORDERS = 'false'
    assert.equal((await api('deposits', transfer)).status, 403)
    process.env.PILOT_PAPER_ORDERS = 'true'
    assert.equal((await api('deposits', { ...transfer, quote: '0'.repeat(64) })).status, 409)
    const response = await api('deposits', transfer)
    assert.equal(response.status, 202)
    const run = await response.json()
    assert.equal((await api('runs/' + run.id + '/reconcile', {}, token)).status, 403)
    assert.equal((await api('runs/' + run.id + '/reconcile')).status, 404)
    assert.equal(run.status, 'pending')
    assert.equal((await api('cron', undefined, secret)).status, 200)
    const replay = await (await api('deposits', transfer)).json()
    assert.equal(replay.status, 'completed')
    assert.equal(replay.id, run.id)
    assert.equal(replay.reconciliation.spent, '100.00')
    assert.equal(orders, 1)
    const receipt = await (await api('runs/' + run.id)).json()
    assert.equal(receipt.orders[0].fill.quantity, '0.5')
    assert.equal(receipt.snapshot.name, 'Mirror')
    assert.equal(receipt.events.length, 5)
    assert.equal((await api('auth/logout', {})).status, 200)
    assert.equal((await api('health')).status, 401)
  },
)
