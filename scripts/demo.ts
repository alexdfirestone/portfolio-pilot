import assert from 'node:assert/strict'
import { createApp } from '../src/app.ts'
import type { Run } from '../src/run.ts'

// Always isolated, even if the server is configured for Alpaca.
const app = createApp()
try {
  const response = await app.inject({
    method: 'POST',
    url: '/deposits',
    headers: { 'idempotency-key': 'demo-1000' },
    payload: { amount: '1000.00' },
  })
  assert.equal(response.statusCode, 200, response.body)
  const run = response.json<Run>()
  console.log('Simulated deposit $' + run.plan.deposit)
  console.table(run.plan.assets)
  const details = await app.inject('/runs/' + run.id)
  console.table(details.json().events)
  console.table(run.orders.map(({ symbol, amount, fill }) => ({ symbol, amount, ...fill })))
  console.log(run.status, run.reconciliation)
  assert.equal(run.status, 'completed')
  assert.equal(run.reconciliation?.spent, '1000.00')
  assert.equal(run.after?.cash, '0.00')
} finally {
  await app.close()
}
