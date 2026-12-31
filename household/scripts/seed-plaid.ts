import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { withDatabase } from '../src/postgres.ts'
import { settings } from '../src/household/plaid.ts'
import { household } from '../src/household/store.ts'
import { equity } from '../src/household/equity.ts'
import { budget, feed } from '../src/household/ledger.ts'
import { samples } from './sandbox-data.ts'

const config = settings(process.env.HOUSEHOLD_ORIGIN ?? '')
if (config?.environment !== 'sandbox') throw Error('Plaid Sandbox credentials required.')
const today = new Date().toISOString().slice(0, 10)

await withDatabase(async (db) => {
  const result = await db.query('SELECT current_database() AS name')
  if (result.rows[0].name !== 'household_sandbox') throw Error('Use household_sandbox only.')
  await db.query('SELECT pg_advisory_lock(774203)')
  const store = await household(db, config)
  const existing = (await store.overview('owner')).links
  for (const sample of samples(today)) {
    const { institution, product, excludeNew } = sample
    const previous = existing.find((link) => link.institution === institution)
    if (previous) continue
    // Plaid's non-OAuth test institution supports all three products. Labels are fictional.
    const institutionId = 'ins_109508'
    const response = await fetch('https://sandbox.plaid.com/sandbox/public_token/create', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        'Content-Type': 'application/json',
        'PLAID-CLIENT-ID': config.client,
        'PLAID-SECRET': config.secret,
      },
      body: JSON.stringify({
        institution_id: institutionId,
        initial_products: [product],
        options: {
          override_username: 'user_custom',
          override_password: JSON.stringify({ override_accounts: sample.accounts }),
          ...(config.origin.startsWith('https://')
            ? { webhook: config.origin + '/api/plaid/webhook' }
            : {}),
          ...(product === 'transactions' ? { transactions: { days_requested: 730 } } : {}),
        },
      }),
    })
    if (!response.ok) throw Error('Sandbox sample unavailable: ' + response.status)
    const { public_token } = z.object({ public_token: z.string() }).parse(await response.json())
    await store.action('owner', 'exchange', {
      institution,
      institutionId,
      product,
      excludeNew,
      publicToken: public_token,
      includeActivity: product === 'investments',
    })
  }
  // Initial transaction history can arrive in stages, before this deployment accepts webhooks.
  for (let attempt = 0; attempt < 4; attempt++) {
    const pending = (await store.overview('owner')).links.filter(
      (link) =>
        link.status !== 'ready' ||
        (link.product === 'transactions' && link.historyStatus !== 'HISTORICAL_UPDATE_COMPLETE') ||
        (link.activityStatus && link.activityStatus !== 'synced'),
    )
    if (!pending.length) break
    await delay(1500)
    for (const { id } of pending) await store.action('owner', 'sync', { id })
  }

  if (!(await equity(db, 'owner', { action: 'list' })).length) {
    await equity(db, 'owner', {
      action: 'save',
      name: 'Pine Labs',
      kind: 'Shares',
      value: '67000',
      day: today,
    })
    await equity(db, 'owner', {
      action: 'save',
      name: 'Cove Cloud',
      kind: 'RSUs',
      value: '40000',
      day: today,
    })
  }
  const month = today.slice(0, 7)
  if (!(await budget(db, 'sandbox', { month })).limit)
    await budget(db, 'sandbox', { month, limit: '5200' })
  const { links, net } = await store.overview('owner')
  const accounts = links.flatMap((l) => l.accounts)
  const activity = await db.query('SELECT count(*) FROM household_investments')
  console.log(
    'Sandbox results',
    JSON.stringify({
      connections: links.length,
      accounts: accounts.length,
      counted: accounts.filter((a) => a.counted).length,
      net,
      holdings: accounts.flatMap((a) => a.holdings ?? []).length,
      activity: activity.rows[0].count,
      transactions: (await feed(db, 'sandbox', {})).total,
      history: links.filter((l) => l.product === 'transactions').map((l) => l.historyStatus),
      ready: links.every((l) => l.status === 'ready'),
    }),
  )
})
