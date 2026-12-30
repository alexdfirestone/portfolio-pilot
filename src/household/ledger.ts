import type { Client } from 'pg'
import { z } from 'zod'
import { cents, money, usd } from '../portfolio.ts'
import { ensureTables } from '../postgres.ts'
import type { Settings, Transaction } from './plaid.ts'

type Environment = Settings['environment']
const month = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/)
const filters = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  query: z.string().trim().max(150).default(''),
  account: z.string().optional(),
  category: z.string().optional(),
  offset: z.int().nonnegative().default(0),
})
export async function prepareLedger(db: Client) {
  await ensureTables(
    db,
    'household_daily',
    `
    ALTER TABLE pilot_links ADD COLUMN IF NOT EXISTS history_status text,
      ADD COLUMN IF NOT EXISTS exclude_new boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS household_daily (
      link uuid REFERENCES pilot_links(id) ON DELETE CASCADE,
      day date NOT NULL, accounts jsonb NOT NULL, observed timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (link, day)
    );
    CREATE INDEX IF NOT EXISTS household_tx_date ON pilot_transactions(link,date DESC,id);
  `,
  )
}

export async function budget(db: Client, env: Environment, input: unknown) {
  const data = z.object({ month, limit: money.nullable().optional() }).parse(input)
  await ensureTables(
    db,
    'household_budgets',
    `
    CREATE TABLE IF NOT EXISTS household_budgets (
      environment text NOT NULL, month text NOT NULL, amount bigint NOT NULL,
      PRIMARY KEY(environment,month)
    )
  `,
  )
  const key = [env, data.month]
  if (data.limit === null)
    await db.query('DELETE FROM household_budgets WHERE environment=$1 AND month=$2', key)
  else if (data.limit !== undefined)
    await db.query(
      'INSERT INTO household_budgets VALUES ($1,$2,$3) ON CONFLICT (environment,month) DO UPDATE SET amount=excluded.amount',
      [...key, cents(data.limit)],
    )
  const { rows } = await db.query(
    'SELECT amount FROM household_budgets WHERE environment=$1 AND month=$2',
    key,
  )
  return { limit: rows.length ? usd(Number(rows[0].amount)) : null }
}

// Deduplicate joint accounts within the spending feed independently of net worth.
// A credit card can also appear on a separate Liabilities connection.
const source = `WITH accounts AS (
  SELECT l.id, l.institution, a->>'name' AS name, a->>'account_id' AS account,
    row_number() OVER (PARTITION BY coalesce(a->>'persistent_account_id', l.id::text || ':' || (a->>'account_id'))
      ORDER BY l.created,l.id) AS copy
  FROM pilot_links l CROSS JOIN LATERAL jsonb_array_elements(l.accounts) a
  WHERE l.environment=$1 AND l.product='transactions'
), feed AS (
  SELECT t.link,t.id,t.date,t.entry,a.name,a.institution,t.link::text || ':' || t.account AS account,
    coalesce(t.entry #>> '{personal_finance_category,primary}', 'OTHER') AS category
  FROM pilot_transactions t JOIN accounts a ON a.id=t.link AND a.account=t.account AND a.copy=1
)`

export async function feed(db: Client, env: Environment, input: unknown) {
  const f = filters.parse(input)
  const { rows } = await db.query<{
    entry: Transaction
    name: string
    institution: string
    account: string
    category: string
    total: number
  }>(
    source +
      ` SELECT entry,name,institution,account,category,count(*) OVER ()::int AS total
    FROM feed WHERE ($2::date IS NULL OR date >= $2) AND ($3::date IS NULL OR date <= $3)
      AND ($4::text IS NULL OR account=$4) AND ($5::text IS NULL OR category=$5)
      AND strpos(lower(concat_ws(' ',entry->>'merchant_name',entry->>'name',name,institution,replace(category,'_',' '))),lower($6))>0
    ORDER BY date DESC,link,id LIMIT 50 OFFSET $7`,
    [env, f.from, f.to, f.account, f.category, f.query, f.offset],
  )
  return { total: rows[0]?.total ?? 0, rows }
}
export type Feed = Awaited<ReturnType<typeof feed>>

export async function spending(db: Client, env: Environment, input: unknown) {
  const data = z.object({ month }).parse(input)
  // Plaid uses positive amounts for debits. Refunds offset their original category.
  const { rows } = await db.query<{ category: string; amount: string }>(
    source +
      `
    SELECT category,sum((entry->>'amount')::numeric)::text AS amount FROM feed
    WHERE date >= $2::date AND date < $2::date + interval '1 month'
      AND entry->>'pending'='false' AND entry->>'iso_currency_code'='USD'
      AND category NOT IN ('TRANSFER_IN','TRANSFER_OUT','LOAN_PAYMENTS')
    GROUP BY category ORDER BY sum((entry->>'amount')::numeric) DESC`,
    [env, data.month + '-01'],
  )
  const categories = rows.filter((r) => r.category !== 'INCOME')
  const spent = categories.reduce((sum, r) => sum + cents(r.amount), 0)
  const income = -cents(rows.find((r) => r.category === 'INCOME')?.amount ?? '0')
  return { spent: usd(spent), income: usd(income), net: usd(income - spent), categories }
}
export type Spending = Awaited<ReturnType<typeof spending>>
