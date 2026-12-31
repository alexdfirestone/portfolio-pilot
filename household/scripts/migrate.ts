import { withDatabase, prepareDatabase } from '../src/postgres.ts'
import { migrate } from '../src/schema.ts'

await prepareDatabase()
await withDatabase(async (db) => {
  const result = await db.query("SELECT to_regclass('pilot_owner') AS pilot")
  if (result.rows[0].pilot) throw new Error('Household requires its own database.')
  await migrate(db)
  const { rows } = await db.query(
    "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name LIKE 'household_%'",
  )
  console.log('Household tables ready', rows[0].count)
})
