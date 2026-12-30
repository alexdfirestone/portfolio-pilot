import { ensureTables } from './postgres.ts'
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto'
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import type { Client } from 'pg'
import { z } from 'zod'
import { Problem } from './portfolio.ts'

const digest = (s: string) => createHash('sha256').update(s).digest()
export function matches(value: string | undefined, secret: string | undefined) {
  return (
    !!secret && secret.length >= 32 && !!value && timingSafeEqual(digest(value), digest(secret))
  )
}

export async function passkeys(db: Client, origin: string) {
  const rpID = new URL(origin).hostname
  await ensureTables(
    db,
    'pilot_sessions',
    `
 CREATE TABLE IF NOT EXISTS pilot_owner (
   id text PRIMARY KEY, singleton boolean UNIQUE NOT NULL DEFAULT true CHECK(singleton),
   public_key bytea NOT NULL, counter bigint NOT NULL
 );
 CREATE TABLE IF NOT EXISTS pilot_challenges (
   id uuid PRIMARY KEY, challenge text NOT NULL, registration boolean NOT NULL,
   expires timestamptz DEFAULT now()+interval '5 minutes'
 );
 CREATE TABLE IF NOT EXISTS pilot_sessions (
   hash bytea PRIMARY KEY, expires timestamptz DEFAULT now()+interval '12 hours'
 );`,
  )
  await ensureTables(
    db,
    'pilot_partner',
    `
    CREATE TABLE IF NOT EXISTS pilot_partner (LIKE pilot_owner INCLUDING ALL);
    CREATE TABLE IF NOT EXISTS pilot_invite (
      singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
      hash bytea NOT NULL, expires timestamptz NOT NULL
    );
    ALTER TABLE pilot_challenges ADD COLUMN IF NOT EXISTS invitation bytea;
    ALTER TABLE pilot_sessions ADD COLUMN IF NOT EXISTS partner boolean NOT NULL DEFAULT false;
  `,
  )
  async function members() {
    return (
      await db.query(`SELECT id,public_key,counter,false AS partner FROM pilot_owner
      UNION ALL SELECT id,public_key,counter,true FROM pilot_partner`)
    ).rows
  }
  async function invite() {
    if ((await members()).length !== 1) throw new Problem(409, 'Household already full')
    const code = randomBytes(24).toString('base64url')
    await db.query(
      `INSERT INTO pilot_invite(hash,expires) VALUES ($1,now()+interval '15 minutes')
      ON CONFLICT (singleton) DO UPDATE SET hash=excluded.hash,expires=excluded.expires`,
      [digest(code)],
    )
    return { code }
  }
  async function options(code?: string) {
    const users = await members()
    const invitation = users.length && code ? digest(code) : null
    if (
      invitation &&
      !(await db.query('SELECT 1 FROM pilot_invite WHERE hash=$1 AND expires>now()', [invitation]))
        .rowCount
    )
      throw new Problem(403, 'Invalid or expired invitation')
    if (!users.length && !matches(code, process.env.PILOT_SETUP_CODE))
      throw new Problem(403, 'Enter the private setup code')
    const login = users.length > 0 && !invitation
    const options = login
      ? await generateAuthenticationOptions({
          rpID,
          userVerification: 'required',
          allowCredentials: users.map(({ id }) => ({ id })),
        })
      : await generateRegistrationOptions({
          rpID,
          rpName: 'Portfolio Pilot',
          userName: invitation ? 'Partner' : 'Owner',
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        })
    const id = randomUUID()
    await db.query(
      'DELETE FROM pilot_challenges WHERE expires<=now(); DELETE FROM pilot_sessions WHERE expires<=now()',
    )
    await db.query(
      'INSERT INTO pilot_challenges (id,challenge,registration,invitation) VALUES ($1,$2,$3,$4)',
      [id, options.challenge, !login, invitation],
    )
    return { id, options, register: !login }
  }
  async function verify(input: unknown) {
    const { id, response } = z
      .object({ id: z.uuid(), response: z.object({ id: z.string() }).passthrough() })
      .parse(input)
    const row = (
      await db.query('DELETE FROM pilot_challenges WHERE id=$1 AND expires>now() RETURNING *', [id])
    ).rows[0]
    const denied = new Problem(401, 'Passkey verification failed. Try again.')
    if (!row) throw denied
    const required = {
      expectedOrigin: origin,
      expectedRPID: rpID,
      expectedChallenge: row.challenge,
      requireUserVerification: true,
    }
    let partner = !!row.invitation
    if (row.registration) {
      const result = await verifyRegistrationResponse({
        ...required,
        response: response as unknown as Parameters<
          typeof verifyRegistrationResponse
        >[0]['response'],
      }).catch(() => null)
      if (!result?.verified || !result.registrationInfo) throw denied
      const credential = result.registrationInfo.credential
      const values = [credential.id, Buffer.from(credential.publicKey), credential.counter]
      const insert = partner
        ? await db.query(
            `WITH accepted AS (DELETE FROM pilot_invite WHERE hash=$4 AND expires>now() RETURNING *)
         INSERT INTO pilot_partner(id,public_key,counter) SELECT $1,$2,$3 FROM accepted
         WHERE NOT EXISTS (SELECT 1 FROM pilot_owner WHERE id=$1) ON CONFLICT DO NOTHING`,
            [...values, row.invitation],
          )
        : await db.query(
            'INSERT INTO pilot_owner(id,public_key,counter) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
            values,
          )
      if (!insert.rowCount) throw denied
    } else {
      const user = (await members()).find((u) => u.id === response.id)
      if (!user) throw denied
      partner = user.partner
      const result = await verifyAuthenticationResponse({
        ...required,
        response: response as unknown as Parameters<
          typeof verifyAuthenticationResponse
        >[0]['response'],
        credential: {
          id: user.id,
          publicKey: new Uint8Array(user.public_key),
          counter: Number(user.counter),
        },
      }).catch(() => null)
      if (!result?.verified) throw denied
      const change = await db.query(
        `UPDATE ${partner ? 'pilot_partner' : 'pilot_owner'} SET counter=$1 WHERE id=$2 AND counter=$3`,
        [result.authenticationInfo.newCounter, user.id, user.counter],
      )
      if (!change.rowCount) throw denied
    }
    const session = randomBytes(32).toString('base64url')
    await db.query('INSERT INTO pilot_sessions(hash,partner) VALUES($1,$2)', [
      digest(session),
      partner,
    ])
    return session
  }
  return {
    options,
    verify,
    invite,
    registered: async () => (await members()).length > 0,
    role: async (token: string) => {
      if (!token) return null
      const session = (
        await db.query('SELECT partner FROM pilot_sessions WHERE hash=$1 AND expires>now()', [
          digest(token),
        ])
      ).rows[0]
      return session ? (session.partner ? 'partner' : 'owner') : null
    },
    logout: async (token: string) => {
      await db.query('DELETE FROM pilot_sessions WHERE hash=$1', [digest(token)])
    },
  }
}
