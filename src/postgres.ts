import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { example, Problem, type Portfolio } from './portfolio.ts'
import type { Store } from './store.ts'
import type { Run } from './run.ts'
import { compile, scenarioSchema, type Saved } from './scenario.ts'
import { writeSchema } from './scenario-store.ts'

// Serialize first-use DDL across simultaneous function invocations.
export async function ensureTables(db: Client, marker: string, ddl: string) {
  if ((await db.query('SELECT to_regclass($1) AS table', [marker])).rows[0].table) return
  await db.query('BEGIN')
  try {
    await db.query('SELECT pg_advisory_xact_lock(774201)')
    await db.query(ddl)
    await db.query('COMMIT')
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  }
}

export async function postgres(db: Client) {
  await ensureTables(
    db,
    'pilot_scenarios',
    `
    CREATE TABLE IF NOT EXISTS pilot_settings (name text PRIMARY KEY, value text NOT NULL);
    CREATE TABLE IF NOT EXISTS pilot_runs (
      seq bigserial PRIMARY KEY, id uuid UNIQUE NOT NULL, request_key text UNIQUE NOT NULL,
      status text NOT NULL, body json NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pilot_pending ON pilot_runs(status) WHERE status='pending';
    CREATE TABLE IF NOT EXISTS pilot_events (
      seq bigserial PRIMARY KEY, run_id uuid REFERENCES pilot_runs(id), time text NOT NULL, description text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pilot_scenarios (
      seq bigserial PRIMARY KEY, id uuid UNIQUE NOT NULL, revision int NOT NULL, scenario json NOT NULL
    );
  `,
  )
  async function find(
    field: 'id' | 'request_key' | 'status',
    value: string,
  ): Promise<Run | undefined> {
    return (await db.query('SELECT body FROM pilot_runs WHERE ' + field + '=$1', [value])).rows[0]
      ?.body
  }
  // One statement per checkpoint. No network call to Alpaca runs inside a transaction.
  async function write(run: Run, description: string, insert = false) {
    run.updatedAt = new Date().toISOString()
    const change = insert
      ? 'INSERT INTO pilot_runs(id,status,body,request_key) VALUES($1,$2,$3,$6)'
      : 'UPDATE pilot_runs SET status=$2,body=$3 WHERE id=$1'
    const values = [run.id, run.status, JSON.stringify(run), run.updatedAt, description]
    if (insert) values.push(run.key)
    const result = await db.query(
      `WITH saved AS (${change} RETURNING id)
       INSERT INTO pilot_events(run_id,time,description) SELECT id,$4,$5 FROM saved`,
      values,
    )
    if (!result.rowCount) throw Error('Failed to checkpoint run')
  }
  const store: Store = {
    // This client owns the lock across broker calls, including during rolling deployments.
    async lock() {
      if (!(await db.query('SELECT pg_try_advisory_lock(774202) AS acquired')).rows[0].acquired)
        throw new Problem(409, 'Another worker is processing a transfer')
      return async () => {
        await db.query('SELECT pg_advisory_unlock(774202)')
      }
    },
    async bindAccount(id) {
      await db.query("INSERT INTO pilot_settings VALUES ('account',$1) ON CONFLICT DO NOTHING", [
        id,
      ])
      if (
        (await db.query("SELECT value FROM pilot_settings WHERE name='account'")).rows[0].value !==
        id
      )
        throw new Problem(409, 'Use a separate database for each paper account')
    },
    async portfolio() {
      const row = (await db.query("SELECT value FROM pilot_settings WHERE name='portfolio'"))
        .rows[0]
      return row ? (JSON.parse(row.value) as Portfolio) : example
    },
    async configure(portfolio) {
      await db.query(
        "INSERT INTO pilot_settings VALUES ('portfolio',$1) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
        [JSON.stringify(portfolio)],
      )
    },
    begin(run, funding) {
      if (funding.kind !== 'existing-paper-cash')
        throw Error('Hosted transfers require Alpaca paper')
      return write(run, 'Allocated ' + run.plan.deposit + ' via ' + funding.kind, true)
    },
    save: write,
    pending: () => find('status', 'pending'),
    review: () => find('status', 'review'),
    byKey: (key) => find('request_key', key),
    async get(id) {
      const run = await find('id', id)
      if (!run) throw new Problem(404, 'Unknown run')
      return run
    },
    async history(limit, offset) {
      return (
        await db.query(
          `SELECT id,status,body->>'createdAt' AS "createdAt",
        body->'plan'->>'deposit' AS amount,body->'plan'->>'planned' AS planned,
        body->'reconciliation'->>'spent' AS spent
        FROM pilot_runs ORDER BY seq DESC LIMIT $1 OFFSET $2`,
          [limit, offset],
        )
      ).rows
    },
    async events(id) {
      return (
        await db.query('SELECT time,description FROM pilot_events WHERE run_id=$1 ORDER BY seq', [
          id,
        ])
      ).rows
    },
  }
  function validate(input: unknown) {
    const value = scenarioSchema.parse(input)
    try {
      compile(value)
    } catch (e) {
      throw new Problem(400, (e as Error).message)
    }
    return value
  }
  function check(row: Saved | undefined) {
    if (!row) throw new Problem(409, 'Scenario changed. Reload before editing.')
    return row
  }
  const scenarios = {
    async list() {
      return (
        await db.query(
          "SELECT id,revision,scenario->>'name' AS name FROM pilot_scenarios ORDER BY seq",
        )
      ).rows
    },
    async get(id: string): Promise<Saved> {
      const row = (
        await db.query('SELECT id,revision,scenario FROM pilot_scenarios WHERE id=$1', [id])
      ).rows[0]
      if (!row) throw new Problem(404, 'Unknown scenario')
      return row
    },
    async create(input: unknown) {
      const scenario = validate(input)
      const id = randomUUID()
      await db.query('INSERT INTO pilot_scenarios(id,revision,scenario) VALUES ($1,1,$2)', [
        id,
        scenario,
      ])
      return { id, revision: 1, scenario }
    },
    async update(input: unknown) {
      const { id, revision, scenario } = writeSchema.parse(input)
      return check(
        (
          await db.query(
            'UPDATE pilot_scenarios SET revision=revision+1,scenario=$3 WHERE id=$1 AND revision=$2 RETURNING id,revision,scenario',
            [id, revision, validate(scenario)],
          )
        ).rows[0],
      )
    },
    async delete(id: string, revision: number) {
      check(
        (
          await db.query('DELETE FROM pilot_scenarios WHERE id=$1 AND revision=$2 RETURNING id', [
            id,
            revision,
          ])
        ).rows[0],
      )
      return { id, deleted: true }
    },
  }
  return { store, scenarios }
}
export type HostedData = Awaited<ReturnType<typeof postgres>>
