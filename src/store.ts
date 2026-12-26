import type { DatabaseSync } from 'node:sqlite'
import { cents, example, Problem, type Portfolio } from './portfolio.ts'
import type { Run } from './run.ts'
import type { Funding } from './adapters/types.ts'

export function createStore(db: DatabaseSync, mode: string) {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, requestKey TEXT UNIQUE NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_run ON runs(status) WHERE status='pending';
    CREATE TABLE IF NOT EXISTS events (
      runId TEXT NOT NULL REFERENCES runs(id), time TEXT NOT NULL, description TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS run_events ON events(runId);
  `)
  function bind(name: string, value: string) {
    db.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run(name, value)
    const stored = db.prepare('SELECT value FROM settings WHERE name=?').get(name)
    if (stored?.value !== value)
      throw new Problem(409, 'Use a separate database for each broker and account')
  }
  bind('mode', mode)

  function write(run: Run, description: string, funding?: Funding) {
    run.updatedAt = new Date().toISOString()
    db.exec('BEGIN IMMEDIATE')
    try {
      if (funding) {
        db.prepare('INSERT INTO runs VALUES (?,?,?,?)').run(
          run.id,
          run.key,
          run.status,
          JSON.stringify(run),
        )
        funding.record(run.id, cents(run.plan.deposit))
      } else {
        db.prepare('UPDATE runs SET status=?,body=? WHERE id=?').run(
          run.status,
          JSON.stringify(run),
          run.id,
        )
      }
      db.prepare('INSERT INTO events VALUES (?,?,?)').run(run.id, run.updatedAt, description)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function find(column: 'id' | 'requestKey' | 'status', value: string): Run | undefined {
    const row = db.prepare('SELECT body FROM runs WHERE ' + column + '=?').get(value)
    if (row) return JSON.parse(String(row.body))
  }
  return {
    bindAccount: (id: string) => bind('account', id),
    portfolio(): Portfolio {
      const row = db.prepare("SELECT value FROM settings WHERE name='portfolio'").get()
      return row ? JSON.parse(String(row.value)) : example
    },
    configure(portfolio: Portfolio) {
      db.prepare("INSERT OR REPLACE INTO settings VALUES ('portfolio',?)").run(
        JSON.stringify(portfolio),
      )
    },
    begin: (run: Run, funding: Funding) =>
      write(run, 'Allocated ' + run.plan.deposit + ' via ' + funding.kind, funding),
    save: (run: Run, description: string) => write(run, description),
    pending: () => find('status', 'pending'),
    review: () => find('status', 'review'),
    byKey: (key: string) => find('requestKey', key),
    get(id: string) {
      const run = find('id', id)
      if (!run) throw new Problem(404, 'Unknown run')
      return run
    },
    history(limit: number, offset: number) {
      const rows = db
        .prepare(
          `SELECT id,status,
              json_extract(body,'$.createdAt') AS createdAt,
              json_extract(body,'$.plan.deposit') AS amount,
              json_extract(body,'$.plan.planned') AS planned,
              json_extract(body,'$.reconciliation.spent') AS spent
            FROM runs ORDER BY rowid DESC LIMIT ? OFFSET ?`,
        )
        .all(limit, offset)
      return rows
    },
    events: (id: string) =>
      db.prepare('SELECT time,description FROM events WHERE runId=? ORDER BY rowid').all(id),
  }
}
type LocalStore = ReturnType<typeof createStore>
export type Store = {
  [K in keyof LocalStore]: (
    ...args: Parameters<LocalStore[K]>
  ) => ReturnType<LocalStore[K]> | Promise<ReturnType<LocalStore[K]>>
} & { lock?: () => Promise<() => Promise<void>> }
