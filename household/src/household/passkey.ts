import { createHash, randomUUID } from 'node:crypto'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { Client } from 'pg'
import { z } from 'zod'
import { Problem } from '../money.ts'
import type { Identity } from './access.ts'

// The passkey can only step up an existing, allowlisted Clerk session.
export function passkey(db: Client, origin: string, identity: Identity) {
  const rpID = new URL(origin).hostname
  const user = identity.userId
  const session = createHash('sha256').update(identity.sessionId).digest()
  const denied = new Problem(403, 'Verify with your passkey and try again.')
  async function credential() {
    const { rows } = await db.query('SELECT * FROM household_passkeys WHERE clerk_user=$1', [user])
    return rows[0]
  }
  async function options() {
    const key = await credential()
    const options = key
      ? await generateAuthenticationOptions({
          rpID,
          userVerification: 'required',
          allowCredentials: [{ id: key.id }],
        })
      : await generateRegistrationOptions({
          rpID,
          rpName: 'Household',
          userName: identity.email,
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        })
    await db.query('DELETE FROM household_challenges WHERE expires<=now()')
    const id = randomUUID()
    await db.query(
      'INSERT INTO household_challenges(id,clerk_user,session_hash,challenge,registration) VALUES($1,$2,$3,$4,$5)',
      [id, user, session, options.challenge, !key],
    )
    return { id, options, register: !key }
  }
  async function verify(input: unknown) {
    const { id, response } = z
      .object({ id: z.uuid(), response: z.object({ id: z.string() }).passthrough() })
      .parse(input)
    const {
      rows: [row],
    } = await db.query(
      'DELETE FROM household_challenges WHERE id=$1 AND clerk_user=$2 AND session_hash=$3 AND expires>now() RETURNING *',
      [id, user, session],
    )
    if (!row) throw denied
    const required = {
      expectedOrigin: origin,
      expectedRPID: rpID,
      expectedChallenge: row.challenge,
      requireUserVerification: true,
    }
    if (row.registration) {
      const registration = await verifyRegistrationResponse({
        ...required,
        response: response as unknown as Parameters<
          typeof verifyRegistrationResponse
        >[0]['response'],
      }).catch(() => null)
      if (!registration?.verified || !registration.registrationInfo) throw denied
      const key = registration.registrationInfo.credential
      const result = await db.query(
        'INSERT INTO household_passkeys(clerk_user,id,public_key,counter) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [user, key.id, Buffer.from(key.publicKey), key.counter],
      )
      if (!result.rowCount) throw denied
    } else {
      const key = await credential()
      if (!key || response.id !== key.id) throw denied
      const auth = await verifyAuthenticationResponse({
        ...required,
        response: response as unknown as Parameters<
          typeof verifyAuthenticationResponse
        >[0]['response'],
        credential: {
          id: key.id,
          publicKey: new Uint8Array(key.public_key),
          counter: Number(key.counter),
        },
      }).catch(() => null)
      if (!auth?.verified) throw denied
      const result = await db.query(
        'UPDATE household_passkeys SET counter=$3 WHERE clerk_user=$1 AND counter=$2',
        [user, key.counter, auth.authenticationInfo.newCounter],
      )
      if (!result.rowCount) throw denied
    }
    await db.query(
      "UPDATE household_passkeys SET session_hash=$2,verified_until=now()+interval '30 minutes' WHERE clerk_user=$1",
      [user, session],
    )
    return { verified: true }
  }
  async function requireVerification() {
    if (identity.secondFactor) return
    if (
      !(
        await db.query(
          'SELECT 1 FROM household_passkeys WHERE clerk_user=$1 AND session_hash=$2 AND verified_until>now()',
          [user, session],
        )
      ).rowCount
    )
      throw denied
  }
  return { options, verify, requireVerification }
}
