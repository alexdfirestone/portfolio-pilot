export type Position = { symbol: string; quantity: string; marketValue: string; costBasis: string }
export type Account = {
  id: string
  cash: string
  positions: Position[]
  openOrders: boolean
  blocked: boolean
}

export type Buy = { clientId: string; symbol: string; amount: string }
export type Fill = {
  brokerId: string
  status: 'open' | 'partially_filled' | 'filled' | 'canceled' | 'expired' | 'rejected'
  quantity: string
  averagePrice: string | null
}

export interface Brokerage {
  account(): Promise<Account>
  submit(buy: Buy): Promise<Fill>
  lookup(buy: Buy): Promise<Fill | null>
}

export interface Funding {
  kind: 'simulated-deposit' | 'existing-paper-cash'
  cashAfter(cash: number, amount: number): number
  // Called in the same local transaction as the new investment run.
  record(runId: string, amount: number): void
}

export interface MarketData {
  checkFractional(symbol: string): Promise<void>
}

export type Adapters = {
  mode: 'simulator' | 'alpaca-paper'
  broker: Brokerage
  funding: Funding
  market: MarketData
}
export class Declined extends Error {}
