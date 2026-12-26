import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { z } from 'zod'
import { example, Problem, money } from './portfolio.ts'
import { compile, scenarioSchema, type Saved, type Row } from './scenario.ts'

export const scenarioId = z.uuid()
export const revision = z.number().int().positive()
export const writeSchema = z.strictObject({ id: scenarioId, revision, scenario: scenarioSchema })

export function scenarioFolder() {
  return (
    process.env.PILOT_SCENARIOS_DIR ||
    resolve(process.cwd(), basename(process.cwd()) === 'web' ? '../data' : 'data')
  )
}
function seed(folder: string) {
  const filename = resolve(folder, 'snapshot.json')
  const rows: Row[] = []
  if (existsSync(filename)) {
    const groups = z
      .array(
        z.object({
          name: z.string(),
          weight: z.number(),
          holdings: z.array(z.tuple([z.string(), z.number(), money])),
        }),
      )
      .parse(JSON.parse(readFileSync(filename, 'utf8')))
    for (const group of groups) {
      rows.push({ path: [group.name], weight: group.weight })
      for (const [ticker, weight, value] of group.holdings)
        rows.push({ path: [group.name, ticker], weight, value })
    }
    return scenarioSchema.parse({ name: 'My portfolio', rows })
  }
  function add(items: typeof example.children, parent: string[]) {
    for (const s of items) {
      if ('symbol' in s) rows.push({ path: [...parent, s.symbol], weight: s.weight, value: '0.00' })
      else {
        const path = [...parent, s.name]
        rows.push({ path, weight: s.weight })
        add(s.children, path)
      }
    }
  }
  add(example.children, [])
  return scenarioSchema.parse({ name: example.name, rows })
}

export function scenarios(folder = scenarioFolder()) {
  mkdirSync(folder, { recursive: true })
  const db = new DatabaseSync(resolve(folder, 'scenarios.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS scenarios (id TEXT PRIMARY KEY, revision INTEGER, body TEXT);`)
  function get(id: string): Saved {
    const row = db.prepare('SELECT * FROM scenarios WHERE id=?').get(id)
    if (!row) throw new Problem(404, 'Scenario not found')
    return { id, revision: Number(row.revision), scenario: JSON.parse(String(row.body)) }
  }
  function create(input: unknown) {
    const scenario = scenarioSchema.parse(input)
    compile(scenario)
    const id = randomUUID()
    db.prepare('INSERT INTO scenarios VALUES (?,1,?)').run(id, JSON.stringify(scenario))
    return { id, revision: 1, scenario }
  }
  function checked(changes: number | bigint) {
    if (!Number(changes)) throw new Problem(409, 'Scenario changed. Reload before editing.')
  }
  // Bootstrap once, including when the user later removes the last scenario.
  try {
    db.exec('BEGIN IMMEDIATE')
    if (!db.prepare('PRAGMA user_version').get()?.user_version) {
      create(seed(folder))
      db.exec('PRAGMA user_version=1')
    }
    db.exec('COMMIT')
  } catch (error) {
    db.close()
    throw error
  }
  return {
    close: () => db.close(),
    list: () =>
      db
        .prepare(
          "SELECT id,revision,json_extract(body,'$.name') AS name FROM scenarios ORDER BY rowid",
        )
        .all(),
    get,
    create,
    update(input: Saved) {
      const { id, revision, scenario } = writeSchema.parse(input)
      compile(scenario)
      checked(
        db
          .prepare('UPDATE scenarios SET body=?,revision=revision+1 WHERE id=? AND revision=?')
          .run(JSON.stringify(scenario), id, revision).changes,
      )
      return { id, revision: revision + 1, scenario }
    },
    delete(id: string, revision: number) {
      checked(
        db.prepare('DELETE FROM scenarios WHERE id=? AND revision=?').run(id, revision).changes,
      )
      return { id, deleted: true }
    },
  }
}
