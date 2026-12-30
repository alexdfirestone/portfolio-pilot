import { feed, spending } from './ledger.ts'
import type { PlaidEvent } from './webhook.ts'
import { randomUUID } from 'node:crypto'
import { seal, open } from './encryption.ts'
import type { Client } from 'pg'
import { z } from 'zod'
import { Problem, cents, usd } from '../money.ts'
import {
  plaid,
  products,
  PlaidError,
  type Member,
  type Settings,
  type Product,
  type Account,
  type Transaction,
  type Investment,
} from './plaid.ts'

type Link = {
  id: string
  member: Member
  product: Product
  institution: string
  token: Buffer
  revision: string | null
  activity_status: string | null
  created: Date
  cursor: string | null
  accounts: Account[]
  excluded: string[]
  synced: Date | null
  history_status: string | null
  exclude_new: boolean
  status: 'loading' | 'ready' | 'retry' | 'reconnect'
}

export async function household(db: Client, config: Settings, request = fetch) {
  const provider = plaid(config, request)
  const env = config.environment

  async function connection<T>(
    id: string,
    member: Member | null,
    work: (link: Link, token: string) => Promise<T>,
  ) {
    // Each request has its own PostgreSQL session. Lock only this connection across network calls.
    if (
      !(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,1)) AS locked', [id]))
        .rows[0].locked
    )
      throw new Problem(409, 'Sync in progress')
    try {
      const row = (
        await db.query<Link>(
          'SELECT l.*,i.revision FROM household_links l LEFT JOIN household_inbox i ON i.link=l.id WHERE l.id=$1 AND l.environment=$2',
          [id, env],
        )
      ).rows[0]
      if (!row || (member && row.member !== member))
        throw new Problem(404, 'Connection unavailable')
      return await work(row, open(row.token, config.key, env + row.id))
    } finally {
      await db.query('SELECT pg_advisory_unlock(hashtextextended($1,1))', [id])
    }
  }

  async function sync(id: string, member: Member | null) {
    return connection(id, member, async (link, token) => {
      try {
        const balances = await provider.balances(token, link.product)
        const excluded = new Set(link.excluded)
        if (link.exclude_new) {
          const known = new Set(link.accounts.map((a) => a.account_id))
          for (const a of balances) if (!known.has(a.account_id)) excluded.add(a.account_id)
        }
        const changes = new Map<string, Transaction | null>()
        let historyStatus = link.history_status
        let cursor = link.cursor ?? undefined
        if (link.product === 'transactions') {
          // A pagination mutation or timeout leaves the old cursor intact for the next sync.
          while (true) {
            const page = await provider.changes(token, cursor)
            for (const tx of [...page.added, ...page.modified]) changes.set(tx.transaction_id, tx)
            for (const tx of page.removed) changes.set(tx.transaction_id, null)
            historyStatus = page.transactions_update_status ?? historyStatus
            cursor = page.next_cursor
            if (!page.has_more) break
          }
        }
        // Calling this endpoint starts a second subscription. Only explicit opt-in enables it.
        let activity: Investment[] = []
        let activityStatus = link.activity_status
        if (link.product === 'investments' && link.activity_status) {
          const start = new Date(link.created)
          start.setUTCFullYear(start.getUTCFullYear() - 2)
          try {
            activity = await provider.activity(token, start.toISOString().slice(0, 10))
            activityStatus = 'synced'
          } catch (error) {
            activityStatus =
              error instanceof PlaidError && error.code === 'PRODUCT_NOT_READY'
                ? 'loading'
                : 'retry'
          }
        }
        await db.query('BEGIN')
        try {
          const upserts: Transaction[] = [],
            removed: string[] = []
          for (const [key, tx] of changes) tx ? upserts.push(tx) : removed.push(key)
          if (removed.length)
            await db.query(
              'DELETE FROM household_transactions WHERE link=$1 AND id=ANY($2::text[])',
              [id, removed],
            )
          if (upserts.length)
            await db.query(
              `INSERT INTO household_transactions(link,id,account,date,entry)
            SELECT $1,x->>'transaction_id',x->>'account_id',(x->>'date')::date,x FROM jsonb_array_elements($2::jsonb) x
            ON CONFLICT(link,id) DO UPDATE SET entry=excluded.entry,date=excluded.date,account=excluded.account`,
              [id, JSON.stringify(upserts)],
            )
          if (activity.length)
            await db.query(
              `INSERT INTO household_investments(link,id,account,date,entry)
             SELECT $1,x->>'investment_transaction_id',x->>'account_id',(x->>'date')::date,x FROM jsonb_array_elements($2::jsonb) x
             ON CONFLICT(link,id) DO UPDATE SET entry=excluded.entry,date=excluded.date,account=excluded.account`,
              [id, JSON.stringify(activity)],
            )
          await db.query(
            `UPDATE household_links SET activity_status=$6,accounts=$2,cursor=$3,synced=now(),history_status=$4,excluded=$5,status='ready' WHERE id=$1`,
            [id, JSON.stringify(balances), cursor, historyStatus, [...excluded], activityStatus],
          )
          await db.query(
            `INSERT INTO household_daily(link,day,accounts)
             VALUES($1,(now() AT TIME ZONE 'UTC')::date,$2)
             ON CONFLICT(link,day) DO UPDATE SET accounts=excluded.accounts,observed=now()`,
            [id, JSON.stringify(balances)],
          )
          // A new delivery during pagination has a different revision and must stay queued.
          if (link.revision)
            await db.query('DELETE FROM household_inbox WHERE link=$1 AND revision=$2', [
              id,
              link.revision,
            ])
          await db.query('COMMIT')
        } catch (e) {
          await db.query('ROLLBACK')
          throw e
        }
        return true
      } catch (e) {
        const status =
          e instanceof PlaidError && e.code === 'ITEM_LOGIN_REQUIRED' ? 'reconnect' : 'retry'
        await db.query('UPDATE household_links SET status=$2 WHERE id=$1', [id, status])
        return false
      }
    })
  }

  async function overview(member: Member, day?: string) {
    const { rows } = await db.query<Link>(
      day
        ? `SELECT l.id,l.member,l.product,l.institution,d.accounts,l.excluded,'ready' AS status,d.observed AS synced
        FROM household_links l JOIN LATERAL (
          SELECT accounts,observed FROM household_daily WHERE link=l.id AND day <= $2 ORDER BY day DESC LIMIT 1
        ) d ON true WHERE l.environment=$1 ORDER BY l.created,l.id`
        : `SELECT id,member,product,institution,accounts,excluded,status,synced,activity_status,history_status
      FROM household_links WHERE environment=$1 ORDER BY created,id`,
      day ? [env, day] : [env],
    )
    const linked = new Set<string>()
    let assets = 0,
      debt = 0
    const links = rows.map((row) => ({
      id: row.id,
      mine: member === row.member,
      product: row.product,
      institution: row.institution,
      status: row.status,
      historyStatus: row.history_status,
      activityStatus: row.activity_status,
      synced: row.synced?.toISOString() ?? null,
      accounts: row.accounts.map((a) => {
        const { current, iso_currency_code: currency } = a.balances
        const excluded = row.excluded.includes(a.account_id)
        const duplicate = !!a.persistent_account_id && linked.has(a.persistent_account_id)
        const counted = !excluded && !duplicate && current !== null && currency === 'USD'
        if (counted) {
          if (a.persistent_account_id) linked.add(a.persistent_account_id)
          if (a.type === 'credit' || a.type === 'loan') debt += cents(String(current))
          else assets += cents(String(current))
        }
        return {
          id: a.account_id,
          name: a.name,
          mask: a.mask,
          type: a.type,
          subtype: a.subtype,
          available: a.balances.available,
          limit: a.balances.limit,
          current,
          currency,
          counted,
          excluded,
          duplicate,
          holdings: a.holdings,
          due: a.due,
          payment: a.payment,
        }
      }),
    }))
    return {
      environment: env,
      member,
      links,
      assets: usd(assets),
      debt: usd(debt),
      net: usd(assets - debt),
    }
  }

  async function action(member: Member, path: string, body: unknown) {
    if (path === 'feed') return feed(db, env, body)
    if (path === 'spending') return spending(db, env, body)
    if (path === 'snapshot')
      return overview(member, z.object({ day: z.iso.date() }).parse(body).day)
    if (path === 'link') {
      const { product } = z.object({ product: products }).parse(body)
      return provider.link(member, product)
    }
    if (path === 'exchange') {
      const {
        product,
        institution,
        publicToken,
        excludeNew,
        institutionId,
        selected,
        includeActivity,
      } = z
        .object({
          product: products,
          institution: z.string().trim().min(1).max(300),
          institutionId: z.string().max(200).nullish(),
          selected: z
            .array(
              z.object({
                name: z.string(),
                mask: z.string().nullish(),
                type: z.string(),
                subtype: z.string().nullish(),
              }),
            )
            .default([]),
          publicToken: z.string().min(1),
          includeActivity: z.boolean().default(false),
          excludeNew: z.boolean().default(false),
        })
        .parse(body)
      // Match across both members before exchanging a potentially billable Item.
      if (institutionId && selected.length) {
        const existing = await db.query<{ accounts: Account[] }>(
          'SELECT accounts FROM household_links WHERE environment=$1 AND institution_id=$2 AND product=$3',
          [env, institutionId, product],
        )
        const accounts = existing.rows.flatMap((row) => row.accounts)
        const match = selected.some(
          (a) =>
            a.mask &&
            accounts.some(
              (b) =>
                a.mask === b.mask &&
                a.name === b.name &&
                a.type === b.type &&
                a.subtype === b.subtype,
            ),
        )
        if (match)
          throw new Problem(
            409,
            'An account appears linked. Reconnect it or select only new accounts.',
          )
      }
      const id = randomUUID()
      const { access_token, item_id } = await provider.exchange(publicToken)
      // Persist the token before fetching optional data. A sync failure never requires a new paid link.
      const saved = await db.query(
        `INSERT INTO household_links(id,environment,item,member,product,institution,token,exclude_new,institution_id,activity_status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(environment,item) DO NOTHING`,
        [
          id,
          env,
          item_id,
          member,
          product,
          institution,
          seal(access_token, config.key, env + id),
          excludeNew,
          institutionId,
          product === 'investments' && includeActivity ? 'loading' : null,
        ],
      )
      if (!saved.rowCount) throw new Problem(409, 'Already connected')
      await sync(id, member)
      return { id }
    }
    const { id } = z.object({ id: z.uuid() }).parse(body)
    if (path === 'transactions' || path === 'activity') {
      const { account, offset } = z
        .object({ account: z.string(), offset: z.number().int().min(0).default(0) })
        .parse(body)
      const table = path === 'activity' ? 'household_investments' : 'household_transactions'
      const { rows } = await db.query<{ entry: Transaction | Investment }>(
        `SELECT t.entry FROM ${table} t
        JOIN household_links l ON t.link=l.id WHERE l.environment=$1 AND t.link=$2 AND t.account=$3
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(l.accounts) a WHERE a->>'account_id'=t.account)
        ORDER BY t.date DESC,t.id LIMIT 50 OFFSET $4`,
        [env, id, account, offset],
      )
      return rows.map(({ entry }) => entry)
    }
    if (path === 'sync') return { ok: await sync(id, member) }
    return connection(id, member, async (link, token) => {
      if (path === 'repair') return provider.link(member, link.product, token)
      if (path === 'exclude') {
        const { account, excluded } = z
          .object({ account: z.string(), excluded: z.boolean() })
          .parse(body)
        if (!link.accounts.some((a) => a.account_id === account))
          throw new Problem(404, 'Unknown account')
        const list = new Set(link.excluded)
        if (excluded) list.add(account)
        else list.delete(account)
        await db.query('UPDATE household_links SET excluded=$2 WHERE id=$1', [id, [...list]])
        return { ok: true }
      }
      if (path === 'disconnect') {
        try {
          await provider.remove(token)
        } catch (e) {
          if (!(e instanceof PlaidError && e.code === 'ITEM_NOT_FOUND')) throw e
        }
        await db.query('DELETE FROM household_links WHERE id=$1', [id])
        return { ok: true }
      }
      throw new Problem(404, 'Unknown operation')
    })
  }
  async function enqueue(event: PlaidEvent): Promise<string | undefined> {
    if (!event.item_id) return
    const kind = event.webhook_type + ':' + event.webhook_code
    const product = new Map([
      ['TRANSACTIONS:SYNC_UPDATES_AVAILABLE', 'transactions'],
      ['HOLDINGS:DEFAULT_UPDATE', 'investments'],
      ['INVESTMENTS_TRANSACTIONS:DEFAULT_UPDATE', 'investments'],
      ['INVESTMENTS_TRANSACTIONS:HISTORICAL_UPDATE', 'investments'],
      ['LIABILITIES:DEFAULT_UPDATE', 'liabilities'],
    ]).get(kind)
    if (
      !product &&
      ![
        'ITEM:ERROR',
        'ITEM:LOGIN_REPAIRED',
        'ITEM:NEW_ACCOUNTS_AVAILABLE',
        'ITEM:USER_ACCOUNT_REVOKED',
        'ITEM:USER_PERMISSION_REVOKED',
      ].includes(kind)
    )
      return
    const result = await db.query(
      `INSERT INTO household_inbox(link,revision)
      SELECT id,$3 FROM household_links WHERE environment=$1 AND item=$2 AND ($4::text IS NULL OR product=$4)
      ON CONFLICT(link) DO UPDATE SET revision=excluded.revision,received=now()
      RETURNING link`,
      [env, event.item_id, randomUUID(), product],
    )
    return result.rows[0]?.link
  }
  async function refresh(queuedId?: string) {
    const { rows } = await db.query(
      `SELECT l.id FROM household_links l LEFT JOIN household_inbox i ON i.link=l.id
      WHERE l.environment=$1 AND (i.link=$2 OR ($2::uuid IS NULL AND
        (i.link IS NOT NULL OR (l.status<>'reconnect' AND (l.synced IS NULL OR l.synced < now()-interval '5 hours')))))
      ORDER BY i.received NULLS LAST,l.synced NULLS FIRST,l.created`,
      [env, queuedId],
    )
    const until = Date.now() + 220000
    let synced = 0
    for (const { id } of rows) {
      if (Date.now() > until) break
      try {
        if (await sync(id, null)) synced++
      } catch (e) {
        if (!(e instanceof Problem && [404, 409].includes(e.status))) throw e
      }
    }
    return { synced, total: rows.length }
  }
  return { overview, action, refresh, enqueue }
}
export type Overview = Awaited<ReturnType<Awaited<ReturnType<typeof household>>['overview']>>
