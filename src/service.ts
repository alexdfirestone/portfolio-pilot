import { compile, type Scenario } from './scenario.ts'
import { isDeepStrictEqual } from 'node:util'
import { summarize } from './summary.ts'
import { createHash, randomUUID } from 'node:crypto'
import { Declined, type Adapters, type Fill } from './adapters/types.ts'
import { allocate } from './allocation.ts'
import { cents, usd, Problem, type Portfolio } from './portfolio.ts'
import { finish, settled, type Order, type Run } from './run.ts'
import type { Store } from './store.ts'

export function createService(store: Store, { broker, market, funding }: Adapters) {
  // One writer per personal account. Reads can inspect durable progress during a batch.
  let busy = false
  async function exclusive<T>(operation: () => Promise<T>) {
    if (busy) throw new Problem(409, 'Another deposit or reconciliation is in progress')
    busy = true
    try {
      const unlock = await store.lock?.()
      try {
        return await operation()
      } finally {
        await unlock?.()
      }
    } finally {
      busy = false
    }
  }
  async function account() {
    const current = await broker.account()
    await store.bindAccount(current.id)
    return current
  }

  async function prepare(amount: number, snapshot?: Scenario) {
    if (await store.pending())
      throw new Problem(409, 'Reconcile the pending run before investing again')
    if (await store.review())
      throw new Problem(409, 'Reconcile the account discrepancy before investing again')
    const source = snapshot ? compile(snapshot) : undefined
    const portfolio = source?.portfolio ?? (await store.portfolio())
    const before = await account()
    if (before.blocked || before.openOrders)
      throw new Problem(409, 'Account blocked or has open orders')
    const available = funding.cashAfter(cents(before.cash), amount)
    const plan = allocate(
      portfolio,
      source?.positions ?? before.positions,
      amount,
      snapshot ? Math.min(available, amount + cents(snapshot.cash)) : available,
    )
    const buys = plan.assets.filter((a) => cents(a.buy) > 0)
    for (const buy of buys) await market.checkFractional(buy.symbol)
    const quote = createHash('sha256')
      .update(
        JSON.stringify([
          funding.kind,
          before.id,
          snapshot,
          portfolio,
          amount,
          buys.map((a) => [a.symbol, a.buy]),
        ]),
      )
      .digest('hex')
    return {
      portfolio,
      snapshot,
      before,
      cashAfterFunding: usd(available),
      plan,
      quote,
      funding: funding.kind,
    }
  }

  async function update(run: Run, order: Order, action: 'submit' | 'lookup') {
    // After this checkpoint even a lost POST response must only trigger a lookup.
    if (action === 'submit') {
      order.status = 'sending'
      await store.save(run, 'Submitting ' + order.symbol + ' $' + order.amount)
    }
    const prior = { ...order }
    try {
      const fill: Fill | null =
        action === 'submit' ? await broker.submit(order) : await broker.lookup(order)
      if (!fill) throw new Error('No broker record')
      order.fill = fill
      order.status = fill.status
      delete order.error
    } catch (error) {
      if (error instanceof Declined) {
        order.status = 'declined'
        order.error = error.message
      } else {
        order.status = 'unknown'
        order.error =
          error instanceof Problem ? error.message : 'Order unconfirmed. Reconcile by client ID.'
      }
    }
    if (!isDeepStrictEqual(order, prior))
      await store.save(run, order.symbol + ' ' + order.status + ' ' + (order.fill?.quantity ?? ''))
  }

  async function reconcileRun(run: Run) {
    if (run.status !== 'pending' && run.status !== 'review') return run
    for (const order of run.orders) {
      // A restart may leave orders that never reached the sending checkpoint.
      // Do not submit stale buys on boot.
      if (order.status === 'queued') {
        order.status = 'skipped'
        await store.save(run, 'Skipped unsent ' + order.symbol + ' after restart')
      } else if (!settled(order)) await update(run, order, 'lookup')
    }
    if (run.orders.every(settled)) {
      finish(run, await account())
      await store.save(run, 'Reconciled: ' + run.status)
    }
    return run
  }

  async function deposit(amount: number, key: string, quote?: string, snapshot?: Scenario) {
    const existing = await store.byKey(key)
    if (existing) {
      if (existing.plan.deposit !== usd(amount) || (quote && quote !== existing.quote))
        throw new Problem(409, 'Deposit key already used for a different amount')
      return existing
    }
    const preview = await prepare(amount, snapshot)
    if (quote && quote !== preview.quote)
      throw new Problem(409, 'Allocation changed. Go back and review again.')
    const now = new Date().toISOString()
    const run: Run = {
      ...preview,
      id: randomUUID(),
      key,
      createdAt: now,
      updatedAt: now,
      status: 'pending',
      orders: preview.plan.assets
        .filter((a) => cents(a.buy) > 0)
        .map((a) => ({
          clientId: randomUUID(),
          symbol: a.symbol,
          amount: a.buy,
          status: 'queued',
        })),
    }
    await store.begin(run, funding)
    for (const order of run.orders) await update(run, order, 'submit')
    if (run.orders.every(settled)) return reconcileRun(run)
    return run
  }

  return {
    account,
    summary: async () => summarize(await store.portfolio(), await account()),
    exclusive,
    configure: (portfolio: Portfolio) =>
      exclusive(async () => {
        await store.configure(portfolio)
        return portfolio
      }),
    preview: (amount: number, snapshot?: Scenario) => exclusive(() => prepare(amount, snapshot)),
    deposit: (amount: number, key: string, quote?: string, snapshot?: Scenario) =>
      exclusive(() => deposit(amount, key, quote, snapshot)),
    reconcile: (id: string) => exclusive(async () => reconcileRun(await store.get(id))),
    compare: (id: string, buys: Record<string, string>) =>
      exclusive(async () => {
        const run = await store.get(id)
        run.m1 = buys
        await store.save(run, 'Recorded M1 purchases')
        return run
      }),
    async poll() {
      if (busy) return
      if (!(await store.pending()) || busy) return
      await exclusive(async () => {
        const run = await store.pending()
        if (run) await reconcileRun(run)
      })
    },
  }
}
