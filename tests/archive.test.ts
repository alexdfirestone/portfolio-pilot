import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { hostedRequest } from '../src/hosted.ts'
import { passkeys } from '../src/passkeys.ts'

const connectionString = process.env.PILOT_TEST_DATABASE_URL
test(
  'Origin CSV stays private until complete, survives a round trip and deduplicates exact exports',
  { skip: !connectionString },
  async (t) => {
    const db = new Client({ connectionString })
    await db.connect()
    const schema = 'archive_' + randomUUID().replaceAll('-', '')
    await db.query('CREATE SCHEMA ' + schema)
    await db.query('SET search_path TO ' + schema)
    t.after(async () => {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE')
      await db.end()
    })
    const url = new URL(connectionString!)
    url.searchParams.set('options', '-c search_path=' + schema)
    const origin = 'https://pilot.example.com'
    const owner = randomUUID(),
      partner = randomUUID()
    Object.assign(process.env, {
      PILOT_WEB_ORIGIN: origin,
      DATABASE_URL_UNPOOLED: url.href,
      PLAID_TOKEN_KEY: randomBytes(32).toString('hex'),
      PILOT_AGENT_TOKEN: randomUUID(),
    })
    await passkeys(db, origin)
    for (const session of [owner, partner])
      await db.query('INSERT INTO pilot_sessions(hash,partner) VALUES ($1,$2)', [
        createHash('sha256').update(session).digest(),
        session === partner,
      ])
    function call(path: string, data: object = {}, token: string = owner) {
      return hostedRequest(
        new Request(origin + '/api/household/archive/' + path, {
          method: 'POST',
          headers: {
            host: new URL(origin).host,
            origin,
            'content-type': 'application/json',
            'x-pilot': '1',
            cookie: '__Host-pilot=' + token,
            authorization: 'Bearer ' + token,
          },
          body: JSON.stringify(data),
        }),
      )
    }
    assert.equal((await call('list', {}, '')).status, 401)
    assert.equal((await call('list', {}, process.env.PILOT_AGENT_TOKEN)).status, 403)
    const csv = Buffer.from('Date,Name,Amount\r\n2026-01-02,"Café, lunch",-20.02\r\n'.repeat(25000))
    const meta = { digest: createHash('sha256').update(csv).digest('hex'), parts: 2, rows: 49999 }
    const { id } = await (await call('start', meta)).json()
    assert.ok(id)
    const first = { id, index: 0, data: csv.subarray(0, 1048576).toString('base64') }
    assert.equal((await call('write', first, partner)).status, 409)
    assert.equal((await call('write', first)).status, 200)
    assert.equal((await call('finish', { id })).status, 409)
    assert.equal((await call('read', { id, index: 0 })).status, 404)
    assert.deepEqual(await (await call('list')).json(), [])
    assert.equal(
      (await call('write', { id, index: 1, data: csv.subarray(1048576).toString('base64') }))
        .status,
      200,
    )
    assert.equal((await call('finish', { id }, partner)).status, 404)
    assert.equal((await call('finish', { id })).status, 200)
    assert.equal((await (await call('list', {}, partner)).json()).length, 1)
    const parts = []
    for (const index of [0, 1]) {
      const { data } = await (await call('read', { id, index }, partner)).json()
      parts.push(Buffer.from(data, 'base64'))
    }
    assert.deepEqual(Buffer.concat(parts), csv)
    assert.deepEqual(await (await call('start', meta, partner)).json(), { id, existing: true })
    assert.equal(
      (
        await db.query('SELECT payload FROM pilot_archive_parts WHERE ordinal=0')
      ).rows[0].payload.includes(first.data.slice(0, 100)),
      false,
    )
    const bad = await (await call('start', { parts: 1, rows: 1, digest: '0'.repeat(64) })).json()
    await call('write', { id: bad.id, index: 0, data: Buffer.from('corrupt').toString('base64') })
    assert.equal((await call('finish', { id: bad.id })).status, 400)
    assert.equal((await (await call('list')).json()).length, 1)
  },
)
