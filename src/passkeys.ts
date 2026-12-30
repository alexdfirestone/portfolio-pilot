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
   hash bytea PRIMARY KEY, partner boolean NOT NULL DEFAULT false, expires timestamptz DEFAULT now()+interval '12 hours'
 );`,
  )
  async function owner() {
    return (await db.query('SELECT * FROM pilot_owner')).rows[0]
  }
  async function options(code?: string) {
    const user = await owner()
    if (!user && !matches(code, process.env.PILOT_SETUP_CODE))
      throw new Problem(403, 'Enter the private setup code')
    const options = user
      ? await generateAuthenticationOptions({
          rpID,
          userVerification: 'required',
          allowCredentials: [{ id: user.id }],
        })
      : await generateRegistrationOptions({
          rpID,
          rpName: 'Portfolio Pilot',
          userName: 'Owner',
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        })
    const id = randomUUID()
    await db.query(
      'DELETE FROM pilot_challenges WHERE expires<=now(); DELETE FROM pilot_sessions WHERE expires<=now()',
    )
    await db.query('INSERT INTO pilot_challenges (id,challenge,registration) VALUES ($1,$2,$3)', [
      id,
      options.challenge,
      !user,
    ])
    return { id, options, register: !user }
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
    if (row.registration) {
      const result = await verifyRegistrationResponse({
        ...required,
        response: response as unknown as Parameters<
          typeof verifyRegistrationResponse
        >[0]['response'],
      }).catch(() => null)
      if (!result?.verified || !result.registrationInfo) throw denied
      const credential = result.registrationInfo.credential
      const insert = await db.query(
        'INSERT INTO pilot_owner(id,public_key,counter) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [credential.id, Buffer.from(credential.publicKey), credential.counter],
      )
      if (!insert.rowCount) throw denied
    } else {
      const user = await owner()
      if (!user || response.id !== user.id) throw denied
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
        'UPDATE pilot_owner SET counter=$1 WHERE id=$2 AND counter=$3',
        [result.authenticationInfo.newCounter, user.id, user.counter],
      )
      if (!change.rowCount) throw denied
    }
    const session = randomBytes(32).toString('base64url')
    await db.query('INSERT INTO pilot_sessions(hash) VALUES($1)', [digest(session)])
    return session
  }
  return {
    options,
    verify,
    registered: async () => !!(await owner()),
    signedIn: async (token: string) =>
      !!token &&
      !!(
        await db.query(
          "SELECT 1 FROM pilot_sessions s WHERE hash=$1 AND expires>now() AND COALESCE((to_jsonb(s)->>'partner')::boolean,false)=false",
          [digest(token)],
        )
      ).rowCount,
    logout: async (token: string) => {
      await db.query('DELETE FROM pilot_sessions WHERE hash=$1', [digest(token)])
    },
  }
}
