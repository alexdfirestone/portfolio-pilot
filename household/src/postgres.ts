import { Client } from 'pg'
import { Problem } from './money.ts'

export async function withDatabase<T>(work: (db: Client) => Promise<T>) {
  const connectionString = process.env.DATABASE_URL_UNPOOLED
  if (!connectionString || new URL(connectionString).hostname.includes('-pooler.'))
    throw new Problem(503, 'Household storage unavailable.')
  const db = new Client({
    connectionString,
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
  })
  db.on('error', () => console.error('Database connection interrupted'))
  try {
    await db.connect()
    return await work(db)
  } finally {
    await db.end().catch(() => {})
  }
}
