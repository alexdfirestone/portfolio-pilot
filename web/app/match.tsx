import { useState } from 'react'
import { Decimal } from 'decimal.js'
import { money, request, type Run } from './api'
import { money as valid, cents, usd } from '../../src/portfolio'

export default function Match({ run, saved }: { run: Run; saved: (r: Run) => void }) {
  const [buys, change] = useState<Record<string, string>>(run.m1 ?? {})
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const entries = Object.entries(buys).filter(([, v]) => v)
  const validInput = entries.length > 0 && entries.every(([, v]) => valid.safeParse(v).success)
  const values = Object.fromEntries(entries)
  const dirty = JSON.stringify(values) !== JSON.stringify(run.m1)
  const rows = run.plan.assets.map((a) => {
    const fill = run.orders.find((o) => o.symbol === a.symbol)?.fill
    const filled = fill?.averagePrice
      ? new Decimal(fill.quantity).mul(fill.averagePrice).toFixed(2)
      : undefined
    const delta = validInput ? cents(a.buy) - cents(buys[a.symbol] || '0') : undefined
    return { ...a, delta, filled }
  })
  async function save() {
    wait(true)
    try {
      saved(await request<Run>('runs/' + run.id + '/m1', { buys: values }))
      fail('')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <details className="match">
      <summary>Compare M1{run.m1 && !dirty ? ' · Saved' : ''}</summary>
      <p>Enter M1 buys in dollars. Blank means zero.</p>
      <div className="line">
        <span>Ticker</span>
        <span>Planned</span>
        <span>Filled</span>
        <span>M1 ($)</span>
      </div>
      {rows.map((r) => (
        <div className="line" key={r.symbol}>
          <span>
            {r.symbol}
            {!!r.delta && (
              <small>
                {r.delta > 0 ? '+' : ''}
                {money(usd(r.delta))}
              </small>
            )}
          </span>
          <span>{money(r.buy)}</span>
          <span>{r.filled ? money(r.filled) : '—'}</span>
          <input
            aria-label={r.symbol + ' M1 purchase'}
            inputMode="decimal"
            value={buys[r.symbol] ?? ''}
            onChange={(e) => change({ ...buys, [r.symbol]: e.target.value })}
          />
        </div>
      ))}
      {validInput && <p>{rows.filter((r) => r.delta).length} differences · Plan minus M1</p>}
      {error && <p className="error">{error}</p>}
      <button className="secondary wide" disabled={busy || !validInput || !dirty} onClick={save}>
        Save comparison
      </button>
    </details>
  )
}
