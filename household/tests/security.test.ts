import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { verifyWebhook } from '../src/household/webhook.ts'
import { hostedRequest } from '../src/hosted.ts'

const origin = 'https://household.example'
test('Household requires a verified Clerk member, independent of Pilot cookies or tokens', async () => {
  process.env.HOUSEHOLD_ORIGIN = origin
  process.env.HOUSEHOLD_OWNER_EMAIL = 'owner@example.org'
  delete process.env.HOUSEHOLD_PARTNER_EMAIL
  const owner = {
    userId: 'user1',
    sessionId: 'session',
    email: 'Owner@example.org',
    verified: true,
    secondFactor: false,
  }
  const call = (who: typeof owner | null, path = '', source = origin) =>
    hostedRequest(
      new Request(origin + '/api/household' + path, {
        headers: {
          host: new URL(origin).host,
          'x-household': '1',
          origin: source,
          authorization: 'Bearer unrelated',
          cookie: '__Host-pilot=unrelated',
          'content-type': 'application/json',
        },
        method: path && path !== '/cron' ? 'POST' : 'GET',
        body: path && path !== '/cron' ? '{}' : undefined,
      }),
      async () => who,
    )
  assert.equal((await call(null)).status, 401)
  assert.equal((await call({ ...owner, verified: false })).status, 403)
  assert.equal((await call({ ...owner, email: 'other@example.org' })).status, 403)
  assert.equal((await call(owner, '', 'https://other.example')).status, 403)
  assert.equal((await call(owner, '/cron')).status, 401)
  for (const path of ['/link', '/exchange', '/repair'])
    assert.equal((await call(owner, path)).status, 503)
  assert.deepEqual(await (await call(owner)).json(), { member: 'owner', environment: null })
  process.env.HOUSEHOLD_PARTNER_EMAIL = 'other@example.org'
  assert.equal(
    (await (await call({ ...owner, email: 'other@example.org' })).json()).member,
    'partner',
  )
})

test('Plaid webhook verification binds signature, key, age, environment and exact body', async () => {
  const config = {
    origin,
    environment: 'sandbox' as const,
    client: 'test',
    secret: 'test',
    key: Buffer.alloc(32),
  }
  const { privateKey, publicKey } = await generateKeyPair('ES256')
  const key = { ...(await exportJWK(publicKey)), alg: 'ES256', kid: 'test-key', expired_at: null }
  const data = {
    webhook_type: 'TRANSACTIONS',
    webhook_code: 'SYNC_UPDATES_AVAILABLE',
    item_id: 'bank',
    environment: 'sandbox',
  }
  const body = JSON.stringify(data)
  const sign = (iat: number) =>
    new SignJWT({ request_body_sha256: createHash('sha256').update(body).digest('hex') })
      .setIssuedAt(iat)
      .setProtectedHeader({ alg: 'ES256', kid: key.kid })
      .sign(privateKey)
  const now = Math.floor(Date.now() / 1000)
  const token = await sign(now)
  const check = (
    jwt: string,
    content = body,
    overrides = {},
    environment: 'production' | 'sandbox' = 'sandbox',
  ) =>
    verifyWebhook(
      new Request(origin, {
        headers: { 'Plaid-Verification': jwt },
        method: 'POST',
        body: content,
      }),
      { ...config, environment },
      async (url, options) => {
        assert.equal(
          url,
          'https://sandbox.plaid.com/webhook_verification_key/get'.replace('sandbox', environment),
        )
        assert.deepEqual(JSON.parse(String(options?.body)), { key_id: key.kid })
        return Response.json({ key: { ...key, ...overrides } })
      },
    )
  assert.deepEqual(await check(token), data)
  await assert.rejects(check(token, body + ' '))
  await assert.rejects(check(await sign(now - 305)))
  await assert.rejects(check(token, body, { expired_at: now - 5 }))
  await assert.rejects(check(token, body, { kid: 'other' }))
  await assert.rejects(check(token, body, {}, 'production'))
  await assert.rejects(check('invalid'))
})

test(
  'a passkey step is tied to one Clerk user, session and expiry',
  { skip: !process.env.HOUSEHOLD_TEST_DATABASE_URL },
  async (t) => {
    const { Client } = await import('pg')
    const { migrate } = await import('../src/schema.ts')
    const { passkey } = await import('../src/household/passkey.ts')
    const db = new Client({ connectionString: process.env.HOUSEHOLD_TEST_DATABASE_URL })
    await db.connect()
    const schema = 'auth_' + crypto.randomUUID().replaceAll('-', '')
    await db.query('CREATE SCHEMA ' + schema)
    t.after(async () => {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
      await db.end()
    })
    await db.query('SET search_path TO ' + schema)
    await migrate(db)
    const owner = {
      email: 'owner@example.org',
      verified: true,
      userId: 'owner',
      sessionId: 'session-a',
      secondFactor: false,
    }
    const a = passkey(db, origin, owner)
    const b = passkey(db, origin, { ...owner, sessionId: 'session-b' })
    await assert.rejects(a.requireVerification(), /passkey/)
    const challenge = await a.options()
    assert.equal(challenge.register, true)
    const proof = { id: challenge.id, response: { id: 'fake' } }
    await assert.rejects(b.verify(proof), /passkey/)
    assert.equal((await db.query('SELECT 1 FROM household_challenges')).rowCount, 1)
    await assert.rejects(a.verify(proof), /passkey/)
    assert.equal((await db.query('SELECT 1 FROM household_challenges')).rowCount, 0)
    await db.query(
      "INSERT INTO household_passkeys VALUES ($1,$2,$3,0,$4,now()+interval '1 minute')",
      [
        'owner',
        'credential',
        Buffer.alloc(32),
        createHash('sha256').update(owner.sessionId).digest(),
      ],
    )
    await a.requireVerification()
    await assert.rejects(b.requireVerification(), /passkey/)
    await assert.rejects(
      passkey(db, origin, { ...owner, userId: 'partner' }).requireVerification(),
      /passkey/,
    )
    await db.query('UPDATE household_passkeys SET verified_until=now()')
    await assert.rejects(a.requireVerification(), /passkey/)
  },
)
