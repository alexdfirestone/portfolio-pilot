import { z } from 'zod'
import { createApp } from './app.ts'
import { alpacaPaper } from './adapters/alpaca.ts'

const env = z
  .object({
    BROKER: z.enum(['simulator', 'alpaca-paper']).default('simulator'),
    DATABASE_PATH: z.string().min(1).optional(),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  })
  .parse(
    process.argv.includes('--paper') ? { ...process.env, BROKER: 'alpaca-paper' } : process.env,
  )

function paper() {
  const { APCA_API_KEY_ID, APCA_API_SECRET_KEY } = process.env
  if (!APCA_API_KEY_ID || !APCA_API_SECRET_KEY)
    throw new Error('Set both Alpaca paper credentials before using alpaca-paper')
  return alpacaPaper(APCA_API_KEY_ID, APCA_API_SECRET_KEY)
}

const app = createApp({
  database: env.DATABASE_PATH ?? 'data/' + env.BROKER + '.sqlite',
  adapters: env.BROKER === 'alpaca-paper' ? paper() : undefined,
  pollMs: 15000,
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close())
await app.listen({ host: '127.0.0.1', port: env.PORT })
console.log('Portfolio Pilot • ' + env.BROKER + ' • port ' + env.PORT)
