import { passkey } from './household/passkey.ts'
import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { Problem } from './money.ts'
import { withDatabase } from './postgres.ts'
import { householdMember, type Identity } from './household/access.ts'
import { archive } from './household/archive.ts'
import { equity } from './household/equity.ts'
import { budget } from './household/ledger.ts'
import { settings } from './household/plaid.ts'
import { household } from './household/store.ts'
import { verifyWebhook } from './household/webhook.ts'

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
}
const digest = (text: string) => createHash('sha256').update(text).digest()
type Schedule = (job: () => Promise<void>) => void

export async function hostedRequest(
  request: Request,
  identify: () => Promise<Identity | null>,
  schedule?: Schedule,
) {
  const { method, headers } = request
  const origin = process.env.HOUSEHOLD_ORIGIN
  const path = new URL(request.url).pathname.slice('/api/'.length)
  if (!origin) return json({ error: 'Household unavailable.' }, 503)
  const config = settings(origin)
  try {
    if (method === 'GET' && path === 'household/cron') {
      const secret = process.env.CRON_SECRET
      if (
        !secret ||
        secret.length < 32 ||
        !timingSafeEqual(digest(headers.get('authorization') ?? ''), digest('Bearer ' + secret))
      )
        throw new Problem(401, 'Unauthorized')
      if (!config) return json({ enabled: false })
      return json(await withDatabase(async (db) => (await household(db, config)).refresh()))
    }
    if (headers.get('host') !== new URL(origin).host) throw new Problem(403, 'Invalid host')
    if (method === 'POST' && path === 'plaid/webhook') {
      if (!config) return json({ enabled: false }, 503)
      const event = await verifyWebhook(request, config)
      const id = await withDatabase(async (db) => (await household(db, config)).enqueue(event))
      if (id)
        schedule?.(async () => {
          await withDatabase(async (db) => (await household(db, config)).refresh(id))
        })
      return json({ received: true })
    }
    if (path !== 'household' && !path.startsWith('household/'))
      throw new Problem(404, 'Unknown route')
    if (
      headers.get('x-household') !== '1' ||
      ((method !== 'GET' || headers.has('origin')) && headers.get('origin') !== origin)
    )
      throw new Problem(403, 'Invalid origin')
    const identity = await identify()
    if (!identity) throw new Problem(401, 'Sign in to Household.')
    const member = householdMember(identity)
    if (method === 'GET' && path === 'household') {
      if (!config) return json({ member, environment: null })
      return json(await withDatabase(async (db) => (await household(db, config)).overview(member)))
    }
    if (method !== 'POST') throw new Problem(405, 'Method not allowed')
    if (headers.get('content-type')?.split(';')[0] !== 'application/json')
      throw new Problem(415, 'Expected JSON')
    const text = await request.text()
    if (text.length > (path === 'household/archive/write' ? 1410000 : 131072))
      throw new Problem(413, 'Payload too large')
    const body = JSON.parse(text)
    const action = path.slice('household/'.length)
    const linking = ['link', 'repair', 'exchange'].includes(action)
    if (linking && !config) throw new Problem(503, 'Bank connections pending.')
    return await withDatabase(async (db) => {
      const verification = passkey(db, origin, identity)
      if (action === 'passkey/options')
        return json(identity.secondFactor ? { verified: true } : await verification.options())
      if (action === 'passkey/verify') return json(await verification.verify(body))
      if (linking) await verification.requireVerification()
      if (action === 'equity') return json(await equity(db, member, body))
      if (action.startsWith('archive/'))
        return json(await archive(db, member, action.slice('archive/'.length), body))
      if (action === 'budget')
        return json(
          await budget(db, process.env.PLAID_ENV === 'sandbox' ? 'sandbox' : 'production', body),
        )
      if (!config) throw new Problem(503, 'Bank connections pending.')
      return json(await (await household(db, config)).action(member, action, body))
    })
  } catch (e) {
    if (e instanceof Problem) return json({ error: e.message }, e.status)
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return json({ error: 'Invalid request' }, 400)
    console.error('Household request failed', e instanceof Error ? e.name : 'Unknown')
    return json({ error: 'Household unavailable. Try again.' }, 500)
  }
}
