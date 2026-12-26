import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createApp } from '../src/app.ts'
import { alpacaPaper } from '../src/adapters/alpaca.ts'

async function fixture(t: TestContext, database = ':memory:') {
  const calls: string[] = []
  const state = {
    cash: '1000.00',
    held: '0',
    open: false,
    eligible: true,
    blocked: false,
    postStatus: 200,
    status: 'new',
    filled: '0',
    price: null as string | null,
    lost: false,
  }
  let body: Record<string, string> = {}
  const request: typeof fetch = async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://paper-api.alpaca.markets')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options.headers).get('APCA-API-KEY-ID'), 'paper-key')
    const route = options.method + ' ' + url.pathname
    calls.push(route)
    switch (route) {
      case 'GET /v2/account':
        return Response.json({
          id: 'paper-id',
          cash: state.cash,
          buying_power: '9000',
          status: 'ACTIVE',
          trading_blocked: state.blocked,
          account_blocked: false,
          currency: 'USD',
        })
      case 'GET /v2/positions':
        return Response.json(
          state.held === '0'
            ? []
            : [
                {
                  symbol: 'VOO',
                  qty: state.held,
                  cost_basis: String(Number(state.held) * 400),
                  market_value: String(Number(state.held) * 400),
                  side: 'long',
                  asset_class: 'us_equity',
                },
              ],
        )
      case 'GET /v2/orders':
        return Response.json(state.open ? [{}] : [])
      case 'GET /v2/assets/VOO':
        return Response.json({
          fractionable: state.eligible,
          tradable: true,
          class: 'us_equity',
          status: 'active',
        })
      case 'POST /v2/orders':
        body = JSON.parse(String(options.body))
        if (state.lost) throw Error('connection lost after submission')
        break
      case 'GET /v2/orders:by_client_order_id':
        assert.equal(url.searchParams.get('client_order_id'), body.client_order_id)
        break
      default:
        throw Error('unexpected endpoint ' + route)
    }
    return Response.json(
      {
        ...body,
        id: 'broker-1',
        status: state.status,
        filled_qty: state.filled,
        filled_avg_price: state.price,
      },
      { status: state.postStatus },
    )
  }
  const adapters = alpacaPaper('paper-key', 'paper-secret', request)
  let app = createApp({ adapters, database })
  t.after(() => app.close())
  await app.inject({
    method: 'PUT',
    url: '/portfolio',
    payload: { name: 'P', children: [{ symbol: 'VOO', weight: 100 }] },
  })
  const deposit = (key = 'abc') =>
    app.inject({
      method: 'POST',
      url: '/deposits',
      headers: { 'idempotency-key': key },
      payload: { amount: '100' },
    })
  const reconcile = (id: string) =>
    app.inject({ method: 'POST', url: '/runs/' + id + '/reconcile', payload: {} })
  async function restart() {
    await app.close()
    app = createApp({ adapters, database, pollMs: 10 })
    return app
  }
  return { state, deposit, reconcile, calls, body: () => body, restart }
}

test('paper uses notional market buys and reconciles cumulative partial fills once', async (t) => {
  const { state, deposit, reconcile, body, calls } = await fixture(t)
  const res = await deposit()
  assert.equal(res.statusCode, 202, res.body)
  const { id, orders } = res.json()
  assert.deepEqual(body(), {
    client_order_id: orders[0].clientId,
    symbol: 'VOO',
    notional: '100.00',
    side: 'buy',
    type: 'market',
    time_in_force: 'day',
  })
  assert.equal((await deposit('new')).statusCode, 409)
  Object.assign(state, { status: 'partially_filled', filled: '0.1', price: '400' })
  assert.equal((await reconcile(id)).json().orders[0].status, 'partially_filled')
  Object.assign(state, { status: 'filled', filled: '0.25', cash: '900', held: '0.25' })
  const result = (await reconcile(id)).json()
  assert.equal(result.status, 'completed')
  assert.equal(result.reconciliation.spent, '100.00')
  assert.equal((await deposit()).json().id, id)
  assert.equal(calls.filter((c) => c.startsWith('POST')).length, 1)
})
test('an ambiguous submission is looked up by client ID and never resent', async (t) => {
  const { state, deposit, reconcile, calls } = await fixture(t)
  state.lost = true
  const run = (await deposit()).json()
  assert.equal(run.orders[0].status, 'unknown')
  Object.assign(state, {
    status: 'filled',
    filled: '0.25',
    price: '400',
    cash: '900',
    held: '0.25',
  })
  assert.equal((await reconcile(run.id)).json().status, 'completed')
  assert.equal(calls.filter((c) => c.startsWith('POST')).length, 1)
})
test('insufficient cash, blocked account, existing orders and ineligible assets prevent submission', async (t) => {
  const { state, deposit, calls } = await fixture(t)
  state.cash = '99.99'
  assert.equal((await deposit()).statusCode, 409)
  state.cash = '100'
  state.open = true
  assert.equal((await deposit()).statusCode, 409)
  state.open = false
  state.blocked = true
  assert.equal((await deposit()).statusCode, 409)
  state.blocked = false
  state.eligible = false
  assert.equal((await deposit()).statusCode, 422)
  assert.equal(calls.filter((c) => c.startsWith('POST')).length, 0)
})
test('partial cancellation reports unspent cash', async (t) => {
  const { state, deposit, reconcile } = await fixture(t)
  const run = (await deposit()).json()
  Object.assign(state, {
    status: 'canceled',
    filled: '0.1',
    price: '400',
    cash: '960',
    held: '0.1',
  })
  const result = (await reconcile(run.id)).json()
  assert.equal(result.status, 'partial')
  assert.equal(result.reconciliation.remaining, '60.00')
})
test('definitive rejection leaves all budget unspent', async (t) => {
  const { state, deposit } = await fixture(t)
  state.postStatus = 422
  const run = (await deposit()).json()
  assert.equal(run.status, 'failed')
  assert.equal(run.reconciliation.spent, '0.00')
})
test('fill confirmation alone cannot certify positions and balances', async (t) => {
  const { state, deposit, reconcile } = await fixture(t)
  const run = (await deposit()).json()
  Object.assign(state, { status: 'filled', filled: '0.25', price: '400' })
  const mismatch = (await reconcile(run.id)).json()
  assert.equal(mismatch.status, 'review')
  assert.equal(mismatch.reconciliation.problems.length, 2)
  assert.equal((await deposit('blocked')).statusCode, 409)
  Object.assign(state, { cash: '900', held: '0.25' })
  assert.equal((await reconcile(run.id)).json().status, 'completed')
})

test('the background worker resumes pending orders after restart without submitting again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-poll-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const { state, deposit, calls, restart } = await fixture(t, join(dir, 'poll.sqlite'))
  const run = (await deposit()).json()
  assert.equal(run.status, 'pending')
  Object.assign(state, {
    status: 'filled',
    filled: '0.25',
    price: '400',
    cash: '900',
    held: '0.25',
  })
  const app = await restart()
  for (let i = 0; i < 100; i++) {
    if (!(await app.inject('/health')).json().pending) break
    await sleep(10)
  }
  assert.equal((await app.inject('/runs/' + run.id)).json().status, 'completed')
  assert.equal(calls.filter((c) => c.startsWith('POST')).length, 1)
})
