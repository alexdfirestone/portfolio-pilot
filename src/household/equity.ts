import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ensureTables } from '../postgres.ts'
import { Problem, money } from '../portfolio.ts'
import { seal, open } from './encryption.ts'
import type { Member } from './plaid.ts'

// Private company valuations are estimates. Keep them separate from all liquid totals.
const input = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['Shares', 'RSUs', 'Options', 'Other']),
  value: money,
  day: z.iso
    .date()
    .refine((day) => day <= new Date().toISOString().slice(0, 10), 'Choose today or earlier.'),
})
export type Equity = z.infer<typeof input> & { id: string; member: Member }
export async function equity(db: Client, member: Member, body: unknown) {
  const request = z
    .discriminatedUnion('action', [
      z.object({ action: z.literal('list') }),
      input.extend({ action: z.literal('save'), id: z.uuid().optional() }),
      z.object({ action: z.literal('remove'), id: z.uuid() }),
    ])
    .parse(body)
  const secret = process.env.PLAID_TOKEN_KEY
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret))
    throw new Problem(503, 'Set the household encryption key.')
  const key = Buffer.from(secret, 'hex')
  await ensureTables(
    db,
    'household_equity',
    `CREATE TABLE IF NOT EXISTS household_equity(
    id uuid PRIMARY KEY,member text NOT NULL, payload bytea NOT NULL,created timestamptz DEFAULT now()
  )`,
  )
  if (request.action === 'save') {
    const id = request.id ?? randomUUID()
    const payload = seal(JSON.stringify(input.parse(request)), key, 'equity:' + member + id)
    const result = request.id
      ? await db.query('UPDATE household_equity SET payload=$3 WHERE id=$1 AND member=$2', [
          id,
          member,
          payload,
        ])
      : await db.query('INSERT INTO household_equity(id,member,payload) VALUES($1,$2,$3)', [
          id,
          member,
          payload,
        ])
    if (!result.rowCount) throw new Problem(404, 'Entry unavailable.')
  }
  if (request.action === 'remove') {
    const result = await db.query('DELETE FROM household_equity WHERE id=$1 AND member=$2', [
      request.id,
      member,
    ])
    if (!result.rowCount) throw new Problem(404, 'Entry unavailable.')
  }
  const { rows } = await db.query<{ id: string; member: Member; payload: Buffer }>(
    'SELECT id,member,payload FROM household_equity ORDER BY created DESC',
  )
  return rows.map(({ id, member, payload }): Equity => ({
    id,
    member,
    ...input.parse(JSON.parse(open(payload, key, 'equity:' + member + id))),
  }))
}
