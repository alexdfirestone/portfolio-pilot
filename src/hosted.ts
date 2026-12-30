import { equity } from './household/equity.ts'
import { usesClerk, householdMember } from './household/access.ts'
import { budget } from './household/ledger.ts'
import { archive } from './household/archive.ts'
import { settings } from './household/plaid.ts'
import { household } from './household/store.ts'
import { Client } from 'pg'
import { z } from 'zod'
import { passkeys, matches } from './passkeys.ts'
import { postgres } from './postgres.ts'
import { Problem } from './portfolio.ts'
import { alpacaPaper } from './adapters/alpaca.ts'
import { brokerActions } from './broker-actions.ts'
import { scenarioId, revision } from './scenario-store.ts'
import type { Adapters } from './adapters/types.ts'

export function hosted() {
  return !!(process.env.VERCEL || process.env.PILOT_HOSTED === 'true')
}

function json(data: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ 'cache-control': 'private, no-store' })
  if (cookie !== undefined)
    headers.set(
      'Set-Cookie',
      '__Host-pilot=' +
        cookie +
        '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' +
        (cookie ? 43200 : 0),
    )
  return Response.json(data, { status, headers })
}
function broker() {
  const { APCA_API_KEY_ID: key, APCA_API_SECRET_KEY: secret } = process.env
  if (!key || !secret) throw new Problem(503, 'Alpaca paper credentials missing')
  return alpacaPaper(key, secret)
}
function database() {
  const { DATABASE_URL_UNPOOLED, POSTGRES_URL_NON_POOLING, DATABASE_URL } = process.env
  const connectionString = DATABASE_URL_UNPOOLED || POSTGRES_URL_NON_POOLING || DATABASE_URL
  if (!connectionString || new URL(connectionString).hostname.includes('-pooler.'))
    throw new Problem(503, 'Configure a direct PostgreSQL connection.')
  return new Client({ connectionString, connectionTimeoutMillis: 10000, statement_timeout: 15000 })
}

export async function hostedRequest(
  request: Request,
  adapters?: Adapters,
  clerkIdentity?: () => Promise<string | null>,
) {
  const { method, headers } = request
  const url = new URL(request.url)
  const path = url.pathname.slice('/api/'.length)
  const bearer = headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1]
  const cron = method === 'GET' && (path === 'cron' || path === 'household/cron')
  const agent = matches(bearer, process.env.PILOT_AGENT_TOKEN)
  const origin = process.env.PILOT_WEB_ORIGIN
  if (
    !origin ||
    !(
      origin.startsWith('https://') ||
      (!process.env.VERCEL && origin.startsWith('http://localhost:'))
    )
  )
    return json({ error: 'Configure the production origin.' }, 503)
  if (cron) {
    if (!matches(bearer, process.env.CRON_SECRET)) return json({ error: 'Unauthorized' }, 401)
  } else if (agent) {
    if (
      path.startsWith('auth/') ||
      path.startsWith('household') ||
      (path !== 'scenarios' && !(method === 'GET' || (method === 'POST' && path === 'preview')))
    )
      return json({ error: 'Agent access is limited to planning.' }, 403)
  } else if (
    headers.get('host') !== new URL(origin).host ||
    headers.get('x-pilot') !== '1' ||
    ((method !== 'GET' || headers.has('origin')) && headers.get('origin') !== origin)
  ) {
    return json({ error: 'Dashboard access denied' }, 403)
  }
  if (method !== 'GET' && headers.get('content-type')?.split(';')[0] !== 'application/json')
    return json({ error: 'Expected JSON' }, 415)
  let db: Client | undefined
  try {
    const text = method === 'GET' ? '' : await request.text()
    if (text.length > (path === 'household/archive/write' ? 1410000 : 131072))
      throw new Problem(413, 'Payload too large')
    const body = text ? JSON.parse(text) : {}
    db = database()
    db.on('error', () => console.error('PostgreSQL connection interrupted'))
    await db.connect()
    if (!cron && !agent) {
      const auth = await passkeys(db, origin)
      const session = headers.get('cookie')?.match(/(?:^|;\s*)__Host-pilot=([\w-]+)/)?.[1] ?? ''
      const clerk = usesClerk() && (path === 'household' || path.startsWith('household/'))
      const role = clerk
        ? householdMember((await clerkIdentity?.()) ?? null)
        : await auth.role(session)
      if (path === 'auth/status' && method === 'GET')
        return json({ registered: await auth.registered(), signedIn: !!role, role })
      if (method === 'POST') {
        if (path === 'auth/options')
          return json(await auth.options(z.string().optional().parse(body.code)))
        if (path === 'auth/verify') return json({ signedIn: true }, 200, await auth.verify(body))
        if (path === 'auth/logout') {
          await auth.logout(session)
          return json({ signedIn: false }, 200, '')
        }
      }
      if (!role) throw new Problem(401, 'Sign in with your passkey.')
      if (path === 'household' && method === 'GET') {
        const config = settings(origin)
        const joined = !!(await db.query('SELECT 1 FROM pilot_partner')).rowCount
        const summary = config
          ? await (await household(db, config)).overview(role)
          : { member: role, environment: null }
        return json({ ...summary, joined: clerk || joined })
      }
      if (path.startsWith('household/') && method === 'POST') {
        if (path === 'household/equity') return json(await equity(db, role, body))
        if (path.startsWith('household/archive/')) {
          return json(await archive(db, role, path.slice('household/archive/'.length), body))
        }
        if (!clerk && path === 'household/invite' && role === 'owner')
          return json(await auth.invite())
        const config = settings(origin)
        if (path === 'household/budget')
          return json(
            await budget(
              db,
              config?.environment ??
                (process.env.PLAID_ENV === 'sandbox' ? 'sandbox' : 'production'),
              body,
            ),
          )
        if (!config) throw new Problem(503, 'Plaid is not configured.')
        return json(
          await (await household(db, config)).action(role, path.slice('household/'.length), body),
        )
      }
      if (role !== 'owner') throw new Problem(403, 'Owner access required.')
    }
    if (cron && path === 'household/cron') {
      const config = settings(origin)
      if (!config) return json({ enabled: false })
      return json(await (await household(db, config)).refresh())
    }
    const { store, scenarios } = await postgres(db)
    if (path === 'scenarios') {
      const id = url.searchParams.get('id')
      if (method === 'GET')
        return json(id ? await scenarios.get(scenarioId.parse(id)) : await scenarios.list())
      if (method === 'POST') return json(await scenarios.create(body))
      if (method === 'PUT') return json(await scenarios.update(body))
      if (method === 'DELETE')
        return json(
          await scenarios.delete(scenarioId.parse(body.id), revision.parse(body.revision)),
        )
    }
    if (cron && !(await store.pending())) return json({ pending: false })
    const actions = brokerActions(adapters ?? broker(), store)
    if (cron) {
      await actions.poll()
      return json({ pending: !!(await store.pending()) })
    }
    switch (method + ' ' + path) {
      case 'GET health':
        return json(await actions.health())
      case 'GET portfolio':
        return json(await actions.portfolio())
      case 'PUT portfolio':
        return json(await actions.configure(body))
      case 'GET account':
        return json(await actions.account())
      case 'GET summary':
        return json(await actions.summary())
      case 'GET runs':
        return json(await actions.history(Object.fromEntries(url.searchParams)))
      case 'POST preview':
        return json(await actions.preview(body))
      case 'POST deposits': {
        if (process.env.PILOT_PAPER_ORDERS !== 'true')
          throw new Problem(403, 'Paper transfers are disabled.')
        z.string()
          .regex(/^[a-f0-9]{64}$/)
          .parse(body?.quote)
        const run = await actions.deposit(body, headers.get('idempotency-key'))
        return json(run, run.status === 'pending' ? 202 : 200)
      }
    }
    const run = path.match(/^runs\/([a-f0-9-]{36})(\/reconcile)?$/)
    if (run && method === 'GET' && !run[2]) return json(await actions.receipt(run[1]))
    if (run && method === 'POST' && run[2]) return json(await actions.reconcile(run[1]))
    throw new Problem(404, 'Unknown route')
  } catch (e) {
    if (e instanceof Problem) return json({ error: e.message }, e.status)
    if (e instanceof z.ZodError) return json({ error: 'Invalid request', issues: e.issues }, 400)
    if (e instanceof SyntaxError) return json({ error: 'Invalid request' }, 400)
    console.error('Hosted request failed', e instanceof Error ? e.name : 'Unknown')
    return json({ error: 'Request failed. Check Activity before retrying.' }, 500)
  } finally {
    await db?.end().catch(() => {})
  }
}
