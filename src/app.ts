import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Fastify from 'fastify'
import { z } from 'zod'
import { simulator } from './adapters/simulator.ts'
import type { Adapters } from './adapters/types.ts'
import { Problem, contribution, portfolioSchema, money, symbol } from './portfolio.ts'
import { scenarioSchema } from './scenario.ts'
import { createService } from './service.ts'
import { createStore, type Store } from './store.ts'

type Options = {
  database?: string
  adapters?: Adapters
  pollMs?: number
}

const keySchema = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/, 'Supply an Idempotency-Key header')
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().nonnegative().default(0),
})
const idPath = z.object({ id: z.uuid() })

export function createApp({ database = ':memory:', adapters, pollMs = 0 }: Options = {}) {
  mkdirSync(dirname(database), { recursive: true })
  const db = new DatabaseSync(database)
  const ports = adapters ? { ...adapters, quotes: undefined } : simulator(db)
  const store = createStore(db, ports.mode)
  const app = brokerApi(ports, store, pollMs)
  app.addHook('onClose', async () => {
    db.close()
  })
  return app
}

export function brokerApi(
  ports: Adapters & { quotes?: ReturnType<typeof simulator>['quotes'] },
  store: Store,
  pollMs = 0,
) {
  const app = Fastify({ bodyLimit: 131072 })
  const service = createService(store, ports)

  app.addHook('onRequest', async (req) => {
    if (
      !['localhost', '127.0.0.1'].includes(req.hostname) ||
      (req.headers.origin && req.headers.origin !== 'http://' + req.host)
    )
      throw new Problem(403, 'Local access only')
    if (req.method === 'POST' || req.method === 'PUT') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json')
        throw new Problem(415, 'Send application/json')
    }
  })
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof z.ZodError)
      return reply.code(400).send({ error: 'Invalid request', issues: err.issues })
    if (err instanceof Problem) return reply.code(err.status).send({ error: err.message })
    if (
      err instanceof Error &&
      'statusCode' in err &&
      typeof err.statusCode === 'number' &&
      err.statusCode < 500
    )
      return reply.code(err.statusCode).send({ error: err.message })
    console.error(
      'Request failed',
      req.method,
      req.routeOptions.url,
      err instanceof Error ? err.name : 'Unknown',
    )
    return reply
      .code(500)
      .send({ error: 'Request failed. Check run history before retrying with the same key.' })
  })

  app.get('/health', async () => ({
    mode: ports.mode,
    funding: ports.funding.kind,
    liveTrading: false,
    pending: (await store.pending())?.id ?? null,
    review: (await store.review())?.id ?? null,
  }))
  app.get('/portfolio', async () => store.portfolio())
  app.put('/portfolio', async (req) => service.configure(portfolioSchema.parse(req.body)))
  app.get('/account', async () => service.account())
  app.get('/summary', async () => service.summary())
  if (ports.quotes) {
    const market = ports.quotes
    app.get('/prices', async () => market.prices)
    app.put('/prices/:symbol', async (req) => {
      const ticker = z.object({ symbol }).parse(req.params).symbol
      const { price } = z
        .strictObject({ price: money.refine((v) => Number(v) > 0 && Number(v) <= 1000000) })
        .parse(req.body)
      return service.exclusive(async () => market.set(ticker, price))
    })
  }
  const transfer = contribution.extend({ snapshot: scenarioSchema.optional() })
  app.post('/preview', async (req) => {
    const { amount, snapshot } = transfer.parse(req.body)
    return service.preview(amount, snapshot)
  })
  app.post('/runs/:id/m1', async (req) =>
    service.compare(
      idPath.parse(req.params).id,
      z.strictObject({ buys: z.record(symbol, money) }).parse(req.body).buys,
    ),
  )
  app.post('/deposits', async (req, reply) => {
    const key = keySchema.parse(req.headers['idempotency-key'])
    const { amount, quote, snapshot } = transfer
      .extend({ quote: z.string().length(64).optional() })
      .parse(req.body)
    const run = await service.deposit(amount, key, quote, snapshot)
    reply.header('Location', '/runs/' + run.id)
    return reply.code(run.status === 'pending' ? 202 : 200).send(run)
  })
  app.get('/runs', async (req) => {
    const { limit, offset } = page.parse(req.query)
    return store.history(limit, offset)
  })
  app.get('/runs/:id', async (req) => {
    const { id } = idPath.parse(req.params)
    return { ...(await store.get(id)), events: await store.events(id) }
  })
  app.post('/runs/:id/reconcile', async (req) => service.reconcile(idPath.parse(req.params).id))

  let polling: Promise<void> | undefined
  const timer = pollMs
    ? setInterval(() => {
        polling ??= service
          .poll()
          .catch(() => console.error('Paper reconciliation delayed. Will retry.'))
          .finally(() => {
            polling = undefined
          })
      }, pollMs).unref()
    : undefined
  app.addHook('onClose', async () => {
    clearInterval(timer)
    await polling
  })
  return app
}
