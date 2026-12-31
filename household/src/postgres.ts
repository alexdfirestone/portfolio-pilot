import { Client } from 'pg'
import { Problem } from './money.ts'

function databaseUrl() {
  const url = process.env.DATABASE_URL_UNPOOLED
  if (!url || new URL(url).hostname.includes('-pooler.'))
    throw new Problem(503, 'Household storage unavailable.')
  return new URL(url)
}

async function connect<T>(url: URL, work: (db: Client) => Promise<T>) {
  const db = new Client({
    connectionString: url.href,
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

// Hosted test data, including manual entries and archives, never falls back to the live database.
function hostedSandbox() {
  return process.env.VERCEL_ENV === 'production' && process.env.PLAID_ENV === 'sandbox'
}

export async function prepareDatabase() {
  if (!hostedSandbox()) return
  await connect(databaseUrl(), async (db) => {
    await db.query('SELECT pg_advisory_lock(774202)')
    const exists = await db.query("SELECT 1 FROM pg_database WHERE datname='household_sandbox'")
    if (!exists.rowCount) await db.query('CREATE DATABASE household_sandbox')
  })
}

export async function withDatabase<T>(work: (db: Client) => Promise<T>) {
  const url = databaseUrl()
  if (hostedSandbox()) url.pathname = '/household_sandbox'
  return connect(url, work)
}
