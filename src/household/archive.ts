import { createHash, randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import { z } from 'zod'
import { Problem } from '../portfolio.ts'
import { ensureTables } from '../postgres.ts'
import { open, seal } from './encryption.ts'
import type { Member } from './plaid.ts'

export type Archive = { id: string; created: string; member: Member; parts: number; rows: number }

const part = z.object({ id: z.uuid(), index: z.int().min(0).max(63) })
const start = z.object({
  parts: z.int().min(1).max(64),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  rows: z.int().positive(),
})

// An export is a snapshot, never a second feed into Plaid's account totals.
export async function archive(db: Client, member: Member, action: string, body: unknown) {
  const secret = process.env.PLAID_TOKEN_KEY
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new Problem(503, 'Archive key missing')
  const key = Buffer.from(secret, 'hex')
  await ensureTables(
    db,
    'pilot_archives',
    `
    CREATE TABLE IF NOT EXISTS pilot_archives (
      id uuid PRIMARY KEY, member text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
      parts integer NOT NULL, rows integer NOT NULL, digest text NOT NULL, complete boolean NOT NULL DEFAULT false
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pilot_export_digest ON pilot_archives(digest) WHERE complete;
    CREATE TABLE IF NOT EXISTS pilot_archive_parts (
      archive uuid REFERENCES pilot_archives(id) ON DELETE CASCADE,
      ordinal integer NOT NULL, payload bytea NOT NULL, PRIMARY KEY(archive,ordinal)
    );
  `,
  )
  if (action === 'list') {
    return (
      await db.query(
        'SELECT id,created,member,parts,rows FROM pilot_archives WHERE complete ORDER BY created DESC',
      )
    ).rows
  }
  if (action === 'start') {
    const { parts, rows, digest } = start.parse(body)
    await db.query(
      "DELETE FROM pilot_archives WHERE NOT complete AND created < now()-interval '1 day'",
    )
    const existing = await db.query('SELECT id FROM pilot_archives WHERE complete AND digest=$1', [
      digest,
    ])
    if (existing.rowCount) return { id: existing.rows[0].id, existing: true }
    const id = randomUUID()
    await db.query(
      'INSERT INTO pilot_archives(id,member,parts,rows,digest) VALUES($1,$2,$3,$4,$5)',
      [id, member, parts, rows, digest],
    )
    return { id, existing: false }
  }
  if (action === 'read') {
    const { id, index } = part.parse(body)
    const result = await db.query(
      `SELECT payload FROM pilot_archive_parts p JOIN pilot_archives a ON a.id=p.archive
      WHERE a.complete AND a.id=$1 AND p.ordinal=$2`,
      [id, index],
    )
    if (!result.rowCount) throw new Problem(404, 'Export unavailable')
    return { data: open(result.rows[0].payload, key, 'archive/' + id + '/' + index) }
  }
  if (action === 'write') {
    const { id, index, data } = part.extend({ data: z.base64().min(1).max(1400000) }).parse(body)
    const result = await db.query(
      `INSERT INTO pilot_archive_parts(archive,ordinal,payload)
      SELECT id,$2,$3 FROM pilot_archives WHERE id=$1 AND member=$4 AND NOT complete AND parts>$2
      ON CONFLICT DO NOTHING`,
      [id, index, seal(data, key, 'archive/' + id + '/' + index), member],
    )
    if (!result.rowCount) throw new Problem(409, 'Invalid or duplicate part')
    return { ok: true }
  }
  if (action === 'finish') {
    const { id } = z.object({ id: z.uuid() }).parse(body)
    const meta = (
      await db.query(
        'SELECT parts,digest FROM pilot_archives WHERE id=$1 AND member=$2 AND NOT complete',
        [id, member],
      )
    ).rows[0]
    if (!meta) throw new Problem(404, 'Upload unavailable')
    const hash = createHash('sha256')
    for (let i = 0; i < meta.parts; i++) {
      const result = await db.query(
        'SELECT payload FROM pilot_archive_parts WHERE archive=$1 AND ordinal=$2',
        [id, i],
      )
      if (!result.rowCount) throw new Problem(409, 'Incomplete export')
      hash.update(open(result.rows[0].payload, key, 'archive/' + id + '/' + i), 'base64')
    }
    if (hash.digest('hex') !== meta.digest) throw new Problem(400, 'Export verification failed')
    await db.query('UPDATE pilot_archives SET complete=true WHERE id=$1', [id])
    return { ok: true }
  }
  throw new Problem(404, 'Unknown archive operation')
}
