// Fictional accounts only. Plaid accepts up to ten accounts and ~55 KB per custom user.
import type { Product } from '../src/household/plaid.ts'

type Sample = {
  institution: string
  product: Product
  accounts: {
    [field: string]: unknown
    type: string
    starting_balance: number
    transactions?: { date_posted: string }[]
    holdings?: { quantity: number; institution_price: number }[]
  }[]
  excludeNew?: boolean
}

export function samples(today: string): Sample[] {
  const date = (days: number) =>
    new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10)
  const months = Array.from({ length: 24 }, (_, i) => i * 30)
  const entry = (days: number, description: string, amount: number) => ({
    date_transacted: date(days),
    date_posted: date(days),
    description,
    amount,
  })

  function cash(
    name: string,
    mask: string,
    balance: number,
    transactions: ReturnType<typeof entry>[],
    subtype = 'checking',
  ) {
    return {
      type: 'depository',
      subtype,
      meta: { name, mask },
      currency: 'USD',
      starting_balance: balance,
      transactions,
    }
  }
  function card(name: string, mask: string, balance: number, store: string, monthly: number) {
    return {
      type: 'credit',
      subtype: 'credit card',
      currency: 'USD',
      meta: { name, mask, limit: 15000 },
      starting_balance: balance,
      transactions: months.flatMap((n, i) => [
        entry(n + 7, store, monthly + i),
        entry(n, 'Credit card autopay', -(monthly + i)),
      ]),
    }
  }

  const retirement = { VTI: 60, VXUS: 30, BND: 10 }
  function portfolio(
    name: string,
    mask: string,
    subtype: string,
    balance: number,
    weights: Record<string, number> = retirement,
  ) {
    const holdings = Object.entries(weights).map(([ticker_symbol, weight], i) => {
      const value = Math.round(balance * weight) / 100
      const price = [100, 50, 25][i % 3]
      return {
        security: { ticker_symbol, currency: 'USD' },
        currency: 'USD',
        institution_price: price,
        institution_price_as_of: today,
        cost_basis: Math.round(value * 0.85 * 100) / 100,
        quantity: value / price,
      }
    })
    return {
      type: 'investment',
      subtype,
      meta: { name, mask },
      currency: 'USD',
      starting_balance: balance,
      holdings,
      investment_transactions: holdings.map((h, i) => ({
        date: date(20 + 31 * i),
        name: 'Buy ' + h.security.ticker_symbol,
        type: 'buy',
        price: h.institution_price * 0.85,
        quantity: h.quantity,
        fees: 0,
        currency: 'USD',
        security: h.security,
      })),
    }
  }

  return [
    {
      institution: 'River Bank',
      product: 'transactions',
      accounts: [
        cash(
          'Joint checking',
          '1001',
          1000,
          months.flatMap((n) => [
            entry(n + 20, 'Payroll direct deposit', -5500),
            entry(n + 15, 'Rent payment', 3000),
            entry(n + 12, 'Transfer to savings', 1000),
            entry(n + 8, 'Credit card payment', 1300),
            entry(n, 'PG&E', 200),
          ]),
        ),
        cash(
          'High-yield savings',
          '1002',
          33500,
          months.map((n) => entry(n + 12, 'Transfer from checking', -1000)),
          'savings',
        ),
        cash(
          'Digital wallet',
          '1003',
          0,
          months.flatMap((n) => [entry(n + 4, 'Venmo', -40), entry(n + 1, 'Venmo transfer', 40)]),
        ),
      ],
    },
    {
      institution: 'Cedar Cards',
      product: 'transactions',
      accounts: [
        card('Cash back • A', '2001', 680, 'Whole Foods Market', 320),
        card('Gold rewards', '2002', 380, 'Starbucks', 45),
        card('Cash back • B', '2003', 140, 'Target', 210),
        card('Airline rewards', '2004', 0, 'United Airlines', 550),
      ],
    },
    {
      institution: 'Cedar payments',
      product: 'liabilities',
      excludeNew: true,
      accounts: [
        {
          ...card('Cash back • A', '2001', 680, 'Whole Foods Market', 320),
          liability: {
            type: 'credit',
            minimum_payment_amount: 35,
            last_payment_amount: 320,
            last_statement_balance: 680,
            purchase_apr: 19,
          },
        },
      ],
    },
    {
      institution: 'Summit Investments',
      product: 'investments',
      accounts: [
        portfolio('Joint brokerage', '3001', 'brokerage', 178000, {
          VOO: 20,
          VXUS: 14,
          VUG: 10,
          VTV: 10,
          VBK: 8,
          IJH: 8,
          VBR: 8,
          VOT: 6,
          VOE: 6,
          IWM: 3.5,
          VWO: 3.5,
          IBIT: 1,
          VEA: 1,
          NET: 0.1,
          DDOG: 0.1,
          NVDA: 0.2,
          MSFT: 0.2,
          AMD: 0.1,
          GOOG: 0.1,
          CRWV: 0.1,
          NBIS: 0.1,
        }),
        portfolio('Managed brokerage', '3002', 'brokerage', 81000, { VTI: 70, VXUS: 30 }),
        portfolio('Individual brokerage', '3003', 'brokerage', 12500, { NVDA: 60, NET: 40 }),
      ],
    },
    {
      institution: 'Grove Retirement',
      product: 'investments',
      accounts: [
        portfolio('Rollover IRA', '4001', 'ira', 53000),
        portfolio('Health plan 403(b)', '4002', '403B', 33500),
        portfolio('Former employer 401(k)', '4003', '401k', 20500),
        portfolio('Roth IRA', '4004', 'roth', 16000),
        portfolio('Workplace 401(k)', '4005', '401k', 4500),
        portfolio('Inactive plan', '4006', 'retirement', 0, {}),
      ],
    },
    {
      institution: 'Employee stock plan',
      product: 'investments',
      excludeNew: true,
      accounts: [portfolio('Company shares', '5001', 'brokerage', 2000000, { ACME: 100 })],
    },
  ]
}
