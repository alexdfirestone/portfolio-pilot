import { z } from 'zod'
import type { Adapters } from './adapters/types.ts'
import { contribution, portfolioSchema } from './portfolio.ts'
import { scenarioSchema } from './scenario.ts'
import { createService } from './service.ts'
import type { Store } from './store.ts'

const keySchema = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/, 'Supply an Idempotency-Key header')
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
})
const transfer = contribution.extend({ snapshot: scenarioSchema.optional() })
const deposit = transfer.extend({ quote: z.string().length(64).optional() })
const runId = z.uuid()

// Both HTTP servers use the same validation and account operations.
export function brokerActions(ports: Adapters, store: Store) {
  const service = createService(store, ports)
  return {
    poll: service.poll,
    exclusive: service.exclusive,
    account: service.account,
    summary: service.summary,
    async health() {
      return {
        mode: ports.mode,
        funding: ports.funding.kind,
        liveTrading: false,
        pending: (await store.pending())?.id ?? null,
        review: (await store.review())?.id ?? null,
      }
    },
    portfolio: () => store.portfolio(),
    configure: (body: unknown) => service.configure(portfolioSchema.parse(body)),
    preview(body: unknown) {
      const { amount, snapshot } = transfer.parse(body)
      return service.preview(amount, snapshot)
    },
    deposit(body: unknown, header: unknown) {
      const key = keySchema.parse(header)
      const { amount, quote, snapshot } = deposit.parse(body)
      return service.deposit(amount, key, quote, snapshot)
    },
    history(query: unknown) {
      const { limit, offset } = page.parse(query)
      return store.history(limit, offset)
    },
    async receipt(value: string) {
      const id = runId.parse(value)
      return { ...(await store.get(id)), events: await store.events(id) }
    },
    reconcile: (id: string) => service.reconcile(runId.parse(id)),
  }
}
