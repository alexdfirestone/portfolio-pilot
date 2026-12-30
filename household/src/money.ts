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
