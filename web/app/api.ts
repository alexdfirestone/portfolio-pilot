import type { summarize } from '../../src/summary'
import type { Run } from '../../src/run'
import type { Portfolio } from '../../src/portfolio'
export type { Run, Portfolio }
export type Summary = ReturnType<typeof summarize>
export type Health = {
  mode: 'simulator' | 'alpaca-paper'
  pending: string | null
  review: string | null
}
export type Entry = Pick<Run, 'id' | 'createdAt' | 'status'> & {
  amount: string
  spent: string | null
}
export type Snapshot = { health: Health; portfolio: Portfolio; summary: Summary; entries: Entry[] }

export async function request<T>(path: string, body?: unknown, key?: string): Promise<T> {
  const headers = new Headers({ 'x-pilot': '1' })
  if (key) headers.set('idempotency-key', key)
  if (body) headers.set('content-type', 'application/json')
  const res = await fetch('/api/' + path, {
    method: body ? (path === 'portfolio' ? 'PUT' : 'POST') : 'GET',
    headers,
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  if (res.status === 401) window.dispatchEvent(new Event('pilot-expired'))
  const data = await res.json()
  if (!res.ok) throw Error(data.issues?.[0]?.message ?? data.error ?? 'Could not load portfolio')
  return data
}

export const money = (n: number | string) =>
  Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
export const percent = (n: number) => Number(n.toFixed(2)) + '%'
export const palette = [
  '#117867',
  '#53b49e',
  '#89b7d6',
  '#a09bd8',
  '#f2b977',
  '#de8e96',
  '#4e80b5',
  '#a4ba69',
]
export const names: Record<string, string> = {
  VOO: 'Vanguard S&P 500 ETF',
  VXUS: 'Vanguard Total International',
  QQQ: 'Invesco QQQ Trust',
  MSFT: 'Microsoft',
  NVDA: 'NVIDIA',
  AAPL: 'Apple',
  AMZN: 'Amazon',
  GOOGL: 'Alphabet',
  VTI: 'Vanguard Total Stock Market ETF',
  BND: 'Vanguard Total Bond Market ETF',
  SPY: 'SPDR S&P 500 ETF',
  TSLA: 'Tesla',
  AMD: 'Advanced Micro Devices',
  META: 'Meta Platforms',
  SCHD: 'Schwab US Dividend Equity ETF',
}
