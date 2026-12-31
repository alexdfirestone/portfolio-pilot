import assert from 'node:assert/strict'
import { test } from 'node:test'
import { samples } from '../scripts/sandbox-data.ts'
import { withDatabase } from '../src/postgres.ts'

test('custom users fit Plaid limits and keep card details and stock grants outside net worth', () => {
  const items = samples('2026-01-01')
  assert.equal(new Set(items.map((i) => i.institution)).size, items.length)
  let net = 0
  let transactions = 0
  let positions = 0
  for (const item of items) {
    assert.ok(item.accounts.length <= 10)
    assert.ok(Buffer.byteLength(JSON.stringify({ override_accounts: item.accounts })) < 55000)
    for (const account of item.accounts) {
      const { type, starting_balance, transactions: history, holdings } = account
      if (!item.excludeNew) net += type === 'credit' ? -starting_balance : starting_balance
      if (item.product === 'transactions') transactions += history!.length
      if (holdings) {
        positions += holdings.length
        const sum = holdings.reduce(
          (total, h) => total + Math.round(h.quantity * h.institution_price * 100),
          0,
        )
        assert.equal(sum, starting_balance * 100)
      }
    }
  }
  assert.equal(net, 432300)
  assert.equal(transactions, 384)
  assert.equal(positions, 41)
})

test('hosted sandbox fails closed without its dedicated database', async (t) => {
  const url = process.env.HOUSEHOLD_TEST_DATABASE_URL
  if (!url) {
    t.skip()
    return
  }
  Object.assign(process.env, {
    DATABASE_URL_UNPOOLED: url,
    VERCEL_ENV: 'production',
    PLAID_ENV: 'production',
  })
  const name = () =>
    withDatabase(async (db) => (await db.query('SELECT current_database() AS name')).rows[0].name)
  const original = await name()
  assert.notEqual(original, 'household_sandbox')
  process.env.PLAID_ENV = 'sandbox'
  try {
    assert.equal(await name(), 'household_sandbox')
  } catch (error) {
    assert.equal((error as { code: string }).code, '3D000')
  }
  delete process.env.PLAID_ENV
  assert.equal(await name(), original)
})
