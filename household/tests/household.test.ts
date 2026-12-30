import { migrate } from '../src/schema.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { plaid, settings, type Settings } from '../src/household/plaid.ts'
import { spending, feed, budget } from '../src/household/ledger.ts'
import { household } from '../src/household/store.ts'

const config: Settings = {
  environment: 'sandbox',
  origin: 'https://pilot.example.com',
  client: 'test',
  secret: 'sandbox-secret',
  key: randomBytes(32),
}
test('Plaid requires an explicit environment and a valid encryption key', () => {
  process.env.PLAID_CLIENT_ID = 'test'
  process.env.PLAID_SECRET = 'test'
  process.env.PLAID_ENV = 'production'
  process.env.PLAID_TOKEN_KEY = 'bad'
  assert.equal(settings(config.origin), null)
  process.env.PLAID_TOKEN_KEY = config.key.toString('hex')
  assert.equal(settings('http://localhost:3100'), null)
  process.env.PLAID_ENV = 'typo'
  assert.equal(settings(config.origin), null)
})
test('one product per Link, distinct users, no additional subscription for repairs', async () => {
  const calls: Record<string, any>[] = []
  const client = plaid(config, async (url, init) => {
    assert.equal(url, 'https://sandbox.plaid.com/link/token/create')
    assert.equal(new Headers(init?.headers).get('PLAID-SECRET'), config.secret)
    calls.push(JSON.parse(String(init?.body)))
    return Response.json({ link_token: 'test' })
  })
  await client.link('owner', 'transactions')
  await client.link('partner', 'investments')
  await client.link('owner', 'transactions', 'existing-token')
  assert.equal(calls[0].client_name, 'Portfolio Pilot Household')
  assert.deepEqual(calls[0].products, ['transactions'])
  assert.deepEqual(calls[0].transactions, { days_requested: 730 })
  assert.equal(calls[1].transactions, undefined)
  assert.equal(calls[2].transactions, undefined)
  assert.equal(calls[0].redirect_uri, config.origin + '/accounts')
  assert.equal(calls[0].webhook, config.origin + '/api/plaid/webhook')
  assert.equal(calls[2].webhook, undefined)
  assert.notEqual(calls[0].user.client_user_id, calls[1].user.client_user_id)
  assert.equal(calls[2].products, undefined)
  assert.equal(calls[2].access_token, 'existing-token')
})

const bank = {
  account_id: 'A',
  name: 'Checking',
  mask: '1234',
  type: 'depository',
  persistent_account_id: 'same',
  balances: { current: 2000.02, iso_currency_code: 'USD' },
}
const credit = {
  account_id: 'C',
  name: 'Credit',
  type: 'credit',
  balances: { current: 20.11, iso_currency_code: 'USD' },
}
const tx = {
  transaction_id: 'T',
  name: 'Lunch',
  account_id: 'A',
  amount: 10,
  pending: false,
  date: '2026-03-01',
  iso_currency_code: 'USD',
}
test('holdings and liability details use read-only endpoints', async () => {
  const client = plaid(config, async (url) => {
    if (String(url).endsWith('/investments/holdings/get'))
      return Response.json({
        accounts: [bank],
        holdings: [{ account_id: 'A', security_id: 'B', quantity: 1.5, institution_value: 750 }],
        securities: [{ security_id: 'B', ticker_symbol: 'VOO', name: 'Vanguard' }],
      })
    assert.ok(String(url).endsWith('/liabilities/get'))
    return Response.json({
      accounts: [credit],
      liabilities: {
        credit: [
          { account_id: 'C', minimum_payment_amount: 10, next_payment_due_date: '2026-03-02' },
        ],
        mortgage: null,
      },
    })
  })
  assert.equal((await client.balances('a', 'investments'))[0].holdings?.[0].name, 'VOO')
  assert.equal((await client.balances('a', 'liabilities'))[0].payment, 10)
})

const connectionString = process.env.HOUSEHOLD_TEST_DATABASE_URL
test(
  'household sync is durable, isolated, and handles duplicate accounts and paginated changes',
  { skip: !connectionString },
  async (t) => {
    const db = new Client({ connectionString })
    await db.connect()
    const schema = 'test_' + randomUUID().replaceAll('-', '')
    await db.query('CREATE SCHEMA ' + schema)
    await db.query('SET search_path TO ' + schema)
    await migrate(db)
    t.after(async () => {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
      await db.end()
    })
    let fail = true,
      disconnect = false
    const mock: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname
      const body = JSON.parse(String(init?.body))
      if (path === '/item/public_token/exchange')
        return Response.json({
          item_id: body.public_token,
          access_token: 'access-' + body.public_token,
        })
      if (path === '/item/remove') {
        disconnect = true
        return Response.json({})
      }
      if (path === '/accounts/get')
        return Response.json({
          accounts: body.access_token === 'access-first' ? [bank, credit] : [bank],
        })
      assert.equal(path, '/transactions/sync')
      const page = {
        transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE',
        added: [],
        modified: [],
        removed: [],
        has_more: false,
        next_cursor: 'end',
      }
      if (!body.cursor)
        return Response.json({
          ...page,
          added: [tx, { ...tx, transaction_id: 'X' }],
          has_more: true,
          next_cursor: 'next',
        })
      if (body.cursor === 'next') {
        if (fail)
          return Response.json(
            { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' },
            { status: 400 },
          )
        return Response.json({
          ...page,
          modified: [{ ...tx, amount: 11 }],
          removed: [{ transaction_id: 'X' }],
        })
      }
      return Response.json({ ...page, removed: [{ transaction_id: 'T' }] })
    }
    const store = await household(db, config, mock)
    await store.action('owner', 'exchange', {
      product: 'transactions',
      institution: 'Checking',
      publicToken: 'first',
      institutionId: 'ins_1',
    })
    const initial = await store.overview('owner')
    assert.equal(initial.links[0].status, 'retry')
    const { id } = initial.links[0]
    const saved = (await db.query('SELECT token,cursor FROM household_links')).rows[0]
    assert.equal(saved.cursor, null)
    assert.ok(!saved.token.includes('access-first'))
    assert.equal((await db.query('SELECT * FROM household_transactions')).rowCount, 0)
    await assert.rejects(store.action('partner', 'disconnect', { id }))
    assert.equal(disconnect, false)
    fail = false
    await store.refresh()
    await store.action('partner', 'exchange', {
      product: 'transactions',
      institution: 'Joint',
      publicToken: 'second',
    })
    await assert.rejects(
      store.action('partner', 'exchange', {
        product: 'transactions',
        institution: 'Checking',
        institutionId: 'ins_1',
        selected: [bank],
        publicToken: 'duplicate',
      }),
      /appears linked/,
    )
    const view = await store.overview('partner')
    assert.equal(view.net, '1979.91')
    assert.equal(view.links[1].accounts[0].duplicate, true)
    assert.equal(view.links[0].mine, false)
    assert.ok(!JSON.stringify(view).includes('access-first'))
    assert.equal(view.links[0].historyStatus, 'HISTORICAL_UPDATE_COMPLETE')
    assert.equal(
      ((await store.action('partner', 'snapshot', { day: '2099-12-30' })) as typeof view).net,
      view.net,
    )
    const month = '2026-03'
    assert.deepEqual(await budget(db, 'sandbox', { month, limit: '500.40' }), { limit: '500.40' })
    assert.deepEqual(await budget(db, 'production', { month }), { limit: null })
    assert.deepEqual(await budget(db, 'sandbox', { month, limit: null }), { limit: null })
    assert.equal((await feed(db, 'sandbox', { query: 'lUnCH' })).total, 1)
    assert.equal((await feed(db, 'sandbox', { from: '2026-03-02' })).total, 0)
    assert.equal((await feed(db, 'production', {})).total, 0)
    for (const [key, amount, category] of [
      ['refund', -2.99, 'OTHER'],
      ['pay', -3250, 'INCOME'],
      ['cc', 115, 'LOAN_PAYMENTS'],
      ['savings', 35, 'TRANSFER_OUT'],
      ['pending', 22, 'FOOD_AND_DRINK'],
      ['foreign', 28, 'TRAVEL'],
    ] as const) {
      await db.query(`INSERT INTO household_transactions VALUES ($1,$2,'C',$3,$4)`, [
        id,
        key,
        tx.date,
        {
          ...tx,
          transaction_id: key,
          account_id: 'C',
          personal_finance_category: { primary: category },
          amount,
          pending: key === 'pending',
          iso_currency_code: key === 'foreign' ? 'CAD' : 'USD',
        },
      ])
    }
    const totals = await spending(db, 'sandbox', { month })
    assert.equal(totals.spent, '8.01')
    assert.equal(totals.income, '3250.00')
    assert.equal(totals.net, '3241.99')
    assert.equal((await feed(db, 'sandbox', { account: id + ':C' })).total, 6)
    const recent = await store.action('partner', 'transactions', { account: 'A', id })
    assert.deepEqual(recent, [{ ...tx, amount: 11 }])
    await store.action('owner', 'exclude', { id, account: 'C', excluded: true })
    assert.equal((await store.overview('owner')).net, '2000.02')
    const event = {
      webhook_type: 'TRANSACTIONS',
      webhook_code: 'SYNC_UPDATES_AVAILABLE',
      item_id: 'first',
    }
    assert.equal(await store.enqueue({ ...event, item_id: 'other' }), undefined)
    assert.equal(await store.enqueue(event), id)
    assert.equal(await store.enqueue(event), id)
    assert.deepEqual(await store.refresh(id), { synced: 1, total: 1 })
    assert.deepEqual(await store.refresh(id), { synced: 0, total: 0 })
    assert.deepEqual(await store.action('owner', 'transactions', { id, account: 'A' }), [])
    const other = await household(db, { ...config, environment: 'production' }, mock)
    assert.deepEqual((await other.overview('owner')).links, [])
    await store.action('owner', 'disconnect', { id })
    assert.equal(disconnect, true)
    assert.equal((await db.query('SELECT 1 FROM household_daily WHERE link=$1', [id])).rowCount, 0)
    assert.equal((await store.overview('partner')).links.length, 1)
    const hidden = (await store.action('partner', 'exchange', {
      product: 'transactions',
      publicToken: 'third',
      institution: 'Hidden',
      excludeNew: true,
    })) as { id: string }
    const last = (await store.overview('partner')).links.find((l) => l.id === hidden.id)!
    assert.ok(last.accounts[0].excluded)
    assert.equal(last.accounts[0].counted, false)

    assert.equal(
      (await db.query('SELECT * FROM household_transactions WHERE link=$1', [id])).rowCount,
      0,
    )
  },
)

test(
  'private valuations remain encrypted, shared and editable only by their author',
  { skip: !connectionString },
  async (t) => {
    const { equity } = await import('../src/household/equity.ts')
    const db = new Client({ connectionString })
    await db.connect()
    const schema = 'equity_' + randomUUID().replaceAll('-', '')
    await db.query('CREATE SCHEMA ' + schema)
    await db.query('SET search_path TO ' + schema)
    await migrate(db)
    t.after(async () => {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
      await db.end()
    })
    process.env.PLAID_TOKEN_KEY = config.key.toString('hex')
    const payload = {
      action: 'save',
      name: 'Demo Industries',
      kind: 'RSUs',
      value: '35.84',
      day: '2025-01-01',
    }
    const [item] = await equity(db, 'partner', payload)
    assert.equal(item.name, payload.name)
    assert.ok(
      !(await db.query('SELECT payload FROM household_equity')).rows[0].payload.includes(item.name),
    )
    assert.deepEqual(await equity(db, 'owner', { action: 'list' }), [item])
    await assert.rejects(equity(db, 'owner', { ...payload, id: item.id }))
    await assert.rejects(equity(db, 'owner', { action: 'remove', id: item.id }))
    assert.deepEqual(await equity(db, 'partner', { action: 'remove', id: item.id }), [])
  },
)

test(
  'investment activity is opt-in, paginated, separate from spending and recoverable',
  { skip: !connectionString },
  async (t) => {
    const db = new Client({ connectionString })
    await db.connect()
    const schema = 'invest_' + randomUUID().replaceAll('-', '')
    await db.query('CREATE SCHEMA ' + schema)
    await db.query('SET search_path TO ' + schema)
    t.after(async () => {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
      await db.end()
    })
    await migrate(db)
    await migrate(db)
    const calls: number[] = []
    let loading = true
    const store = await household(db, config, async (url, init) => {
      const body = JSON.parse(String(init?.body))
      const path = new URL(String(url)).pathname
      if (path === '/item/public_token/exchange')
        return Response.json({ item_id: body.public_token, access_token: body.public_token })
      if (path === '/investments/holdings/get')
        return Response.json({
          accounts: [{ ...bank, type: 'investment' }],
          holdings: [],
          securities: [],
        })
      if (path === '/item/remove') return Response.json({})
      assert.equal(path, '/investments/transactions/get')
      assert.equal(body.access_token, 'opted-in')
      const offset = body.options.offset
      calls.push(offset)
      if (loading) return Response.json({ error_code: 'PRODUCT_NOT_READY' }, { status: 400 })
      return Response.json({
        securities: [{ security_id: 's', ticker_symbol: 'DEMO' }],
        total_investment_transactions: 2,
        investment_transactions: [
          {
            account_id: 'A',
            investment_transaction_id: 'act' + offset,
            security_id: 's',
            name: 'Demo',
            date: '2026-01-02',
            type: 'buy',
            amount: 4,
            iso_currency_code: 'USD',
            cancel_transaction_id: offset ? 'act0' : null,
          },
        ],
      })
    })
    const payload = { institution: 'Brokerage', product: 'investments' }
    await store.action('partner', 'exchange', { ...payload, publicToken: 'holdings-only' })
    assert.deepEqual(calls, [])
    const { id } = (await store.action('owner', 'exchange', {
      ...payload,
      publicToken: 'opted-in',
      includeActivity: true,
    })) as { id: string }
    const initial = (await store.overview('owner')).links.find((l) => l.id === id)!
    assert.equal(initial.activityStatus, 'loading')
    assert.equal(initial.status, 'ready')
    loading = false
    await store.enqueue({
      item_id: 'opted-in',
      webhook_type: 'INVESTMENTS_TRANSACTIONS',
      webhook_code: 'HISTORICAL_UPDATE',
    })
    assert.equal((await store.refresh()).synced, 1)
    await store.action('owner', 'sync', { id })
    assert.deepEqual(calls, [0, 0, 1, 0, 1])
    const items = (await store.action('partner', 'activity', { id, account: 'A' })) as {
      symbol: string
      cancel_transaction_id: string
    }[]
    assert.equal(items.length, 2)
    assert.equal(items[0].symbol, 'DEMO')
    assert.equal(items[1].cancel_transaction_id, 'act0')
    assert.equal((await feed(db, 'sandbox', {})).total, 0)
    await store.action('owner', 'disconnect', { id })
    assert.equal((await db.query('SELECT 1 FROM household_investments')).rowCount, 0)
  },
)
