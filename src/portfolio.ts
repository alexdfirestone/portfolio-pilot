import { Decimal } from 'decimal.js'
import { z } from 'zod'

export class Problem extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// Use integer cents internally and decimal strings at the HTTP and broker boundaries.
export const usd = (cents: number) => new Decimal(cents).div(100).toFixed(2)
export const cents = (amount: string) => new Decimal(amount).mul(100).round().toNumber()
export const money = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/, 'Use USD with at most two decimal places')
export const contribution = z.strictObject({
  amount: money.transform(cents).pipe(z.number().positive()),
})
export const symbol = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9.-]{0,14}$/)
const name = z.string().trim().min(1).max(80)
const weight = z.number().positive().max(100).multipleOf(0.01)

export type Slice = { weight: number } & ({ symbol: string } | { name: string; children: Slice[] })
const children: z.ZodType<Slice[]> = z.lazy(() =>
  z
    .array(
      z.union([z.strictObject({ symbol, weight }), z.strictObject({ name, weight, children })]),
    )
    .min(1)
    .max(100)
    .superRefine((items, ctx) => {
      const sum = items.reduce((n, item) => n + Math.round(item.weight * 100), 0)
      if (sum !== 10000)
        ctx.addIssue({ code: 'custom', message: 'Sibling weights must total 100%' })
      const keys = items.map((s) => ('symbol' in s ? s.symbol : s.name))
      if (new Set(keys).size !== keys.length)
        ctx.addIssue({ code: 'custom', message: 'Use unique names and symbols within a group' })
    }),
)
export const portfolioSchema = z.strictObject({
  name,
  children,
  reserve: money.default('0.00'),
  minimumOrder: money.refine((m) => Number(m) >= 1, 'Minimum order is $1').default('1.00'),
  paused: z.array(symbol).default([]),
})
export type Portfolio = z.infer<typeof portfolioSchema>

export const example = portfolioSchema.parse({
  name: 'Demo portfolio',
  children: [
    {
      name: 'Core',
      weight: 60,
      children: [
        { symbol: 'VOO', weight: 75 },
        { symbol: 'VXUS', weight: 25 },
      ],
    },
    {
      name: 'Growth',
      weight: 40,
      children: [
        { symbol: 'QQQ', weight: 50 },
        {
          name: 'Technology',
          weight: 50,
          children: [
            { symbol: 'MSFT', weight: 60 },
            { symbol: 'NVDA', weight: 40 },
          ],
        },
      ],
    },
  ],
})
