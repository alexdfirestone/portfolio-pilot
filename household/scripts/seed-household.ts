import { migrate } from '../src/schema.ts'
// A fresh, explicitly local database only. No requests to Plaid.
import { Client } from 'pg'
import { randomBytes, randomUUID } from 'node:crypto'
import { household } from '../src/household/store.ts'
import { budget } from '../src/household/ledger.ts'
import { seal } from '../src/household/encryption.ts'

const url = new URL(process.env.DATABASE_URL_UNPOOLED ?? 'about:blank')
if (
  process.env.VERCEL ||
  process.env.PLAID_ENV !== 'sandbox' ||
  url.protocol !== 'postgresql:' ||
  url.hostname !== '127.0.0.1' ||
  !/^household_demo_[a-z0-9]+$/.test(url.pathname.slice(1))
)
  throw Error('Use a dedicated local household_demo_* database and PLAID_ENV=sandbox.')
const db = new Client({ connectionString: url.href })
await db.connect()
const key = randomBytes(32)
const today = new Date().toISOString().slice(0, 10)
try {
  await migrate(db)
  await household(db, {
    client: 'demo',
    secret: 'demo',
    key,
    origin: 'http://localhost:3154',
    environment: 'sandbox',
  })
  await db.query('BEGIN')
  if ((await db.query('SELECT 1 FROM household_links LIMIT 1')).rowCount)
    throw Error('Demo already populated')
  const categories = [
    'FOOD_AND_DRINK',
    'GENERAL_MERCHANDISE',
    'TRANSPORTATION',
    'ENTERTAINMENT',
    'PERSONAL_CARE',
    'RENT_AND_UTILITIES',
  ]
  const stores = ['Olive Market', 'Bookshop', 'City Rail', 'Cinema', 'Barbershop', 'Power Company']
  for (const [i, [institution, name, type, value]] of (
    [
      ['River Bank', 'Joint checking', 'depository', 7214.66],
      ['Cedar Bank', 'Everyday card', 'credit', 863.5],
      ['River Bank', 'High-yield savings', 'depository', 24660.33],
      ['Summit', 'Individual brokerage', 'investment', 128428],
      ['Grove', 'Retirement', 'investment', 77441],
      ['Grove', 'Rewards card', 'credit', 134.11],
    ] as const
  ).entries()) {
    const id = randomUUID(),
      account_id = 'demo-' + i
    const account = {
      account_id,
      name,
      type,
      mask: '100' + i,
      balances: { current: value, iso_currency_code: 'USD' },
      holdings:
        type === 'investment'
          ? [
              { name: 'Index fund', security_id: 'IDX', quantity: 100, value: value - 2000 },
              { name: 'Cash', security_id: 'CASH', quantity: 2000, value: 2000 },
            ]
          : undefined,
    }
    await db.query(
      `INSERT INTO household_links(id,environment,item,member,product,institution,token,accounts,status,synced)
    VALUES($1,'sandbox',$2,$3,$4,$5,$6,$7,'ready',now())`,
      [
        id,
        account_id,
        i % 2 ? 'partner' : 'owner',
        type === 'investment' ? 'investments' : 'transactions',
        institution,
        seal('demo', key, 'sandbox' + id),
        JSON.stringify([account]),
      ],
    )
    await db.query(
      `INSERT INTO household_daily(link,day,accounts,observed)
    SELECT $1,$2::date-n,jsonb_set($3::jsonb,'{0,balances,current}',to_jsonb(round($4::numeric*(1-n*0.0003),2))),$2::date-n
    FROM generate_series(0,364) n`,
      [id, today, JSON.stringify([account]), value],
    )
    if (type === 'investment') continue
    const transactions = Array.from({ length: 730 }, (_, n) => {
      const date = new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10)
      const j = (n + i) % stores.length
      const pay = i === 0 && n % 14 === 0,
        transfer = i === 2
      return {
        date,
        account_id,
        transaction_id: account_id + '-' + n,
        name: pay ? 'Payroll' : transfer ? 'Savings transfer' : stores[j],
        amount: pay ? -3400 : transfer ? -35 : (1345 + ((n * 1297 + i * 471) % 6800)) / 100,
        pending: false,
        iso_currency_code: 'USD',
        personal_finance_category: {
          primary: pay ? 'INCOME' : transfer ? 'TRANSFER_IN' : categories[j],
        },
      }
    })
    await db.query(
      `INSERT INTO household_transactions SELECT $1,t->>'transaction_id',t->>'account_id',(t->>'date')::date,t FROM jsonb_array_elements($2::jsonb)t`,
      [id, JSON.stringify(transactions)],
    )
  }
  await db.query('COMMIT')
  await budget(db, 'sandbox', { month: today.slice(0, 7), limit: '5200' })
  console.log('Local sandbox · 6 accounts · 2,920 transactions · 365 days of balances')
} finally {
  await db.end()
}
