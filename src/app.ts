import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Fastify from 'fastify'
import { z } from 'zod'
import { simulator } from './adapters/simulator.ts'
import type { Adapters } from './adapters/types.ts'
import { Problem, money, symbol } from './portfolio.ts'
import { brokerActions } from './broker-actions.ts'
import { createStore, type Store } from './store.ts'

type Options = {
  database?: string
  adapters?: Adapters
  pollMs?: number
}

export function createApp({ database = ':memory:', adapters, pollMs = 0 }: Options = {}) {
  mkdirSync(dirname(database), { recursive: true })
  const db = new DatabaseSync(database)
  const ports = adapters ? { ...adapters, quotes: undefined } : simulator(db)
  const store = createStore(db, ports.mode)
  return brokerApi(ports, store, pollMs, () => db.close())
}

export function brokerApi(
  ports: Adapters & { quotes?: ReturnType<typeof simulator>['quotes'] },
  store: Store,
  pollMs = 0,
  close?: () => void,
) {
  const app = Fastify({ bodyLimit: 131072 })
  const actions = brokerActions(ports, store)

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

  app.get('/health', () => actions.health())
  app.get('/portfolio', async () => actions.portfolio())
  app.put('/portfolio', async (req) => actions.configure(req.body))
  app.get('/account', () => actions.account())
  app.get('/summary', () => actions.summary())
  if (ports.quotes) {
    const market = ports.quotes
    app.get('/prices', async () => market.prices)
    app.put('/prices/:symbol', async (req) => {
      const ticker = z.object({ symbol }).parse(req.params).symbol
      const { price } = z
        .strictObject({ price: money.refine((v) => Number(v) > 0 && Number(v) <= 1000000) })
        .parse(req.body)
      return actions.exclusive(async () => market.set(ticker, price))
    })
  }
  app.post('/preview', async (req) => actions.preview(req.body))
  app.post('/deposits', async (req, reply) => {
    const run = await actions.deposit(req.body, req.headers['idempotency-key'])
    reply.header('Location', '/runs/' + run.id)
    return reply.code(run.status === 'pending' ? 202 : 200).send(run)
  })
  app.get('/runs', async (req) => actions.history(req.query))
  app.get<{ Params: { id: string } }>('/runs/:id', async (req) => actions.receipt(req.params.id))
  app.post<{ Params: { id: string } }>('/runs/:id/reconcile', async (req) =>
    actions.reconcile(req.params.id),
  )

  let polling: Promise<void> | undefined
  const timer = pollMs
    ? setInterval(() => {
        polling ??= actions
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
    close?.()
  })
  return app
}
