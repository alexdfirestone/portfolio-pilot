'use client'
import { useEffect, useState } from 'react'
import type { Equity } from '../../../src/household/equity'
import { request, money } from '../api'
type Draft = Omit<Equity, 'member' | 'id'> & { id?: string }
export function PrivateEquity({ member }: { member: Equity['member'] }) {
  const [items, set] = useState<Equity[]>([])
  const [draft, edit] = useState<Draft>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(true)
  const [remove, confirm] = useState(false)
  const today = new Date().toISOString().slice(0, 10)
  async function run(body: object) {
    fail('')
    wait(true)
    try {
      set(await request<Equity[]>('household/equity', body))
      edit(undefined)
      confirm(false)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void run({ action: 'list' })
  }, [])
  return (
    <section className="institution">
      <div className="spread">
        <h2>Private equity</h2>
        {!draft && (
          <button
            className="manage"
            disabled={busy}
            onClick={() => edit({ name: '', kind: 'Shares', value: '', day: today })}
          >
            Add valuation
          </button>
        )}
      </div>
      <p>Manual · Excluded from net worth</p>
      {draft && (
        <form
          className="equityForm"
          onSubmit={(e) => {
            e.preventDefault()
            void run(remove ? { action: 'remove', id: draft.id } : { ...draft, action: 'save' })
          }}
        >
          {!remove ? (
            <div className="filters">
              <input
                aria-label="Company"
                placeholder="Company"
                required
                maxLength={80}
                value={draft.name}
                onChange={(e) => edit({ ...draft, name: e.target.value })}
              />
              <select
                aria-label="Equity type"
                value={draft.kind}
                onChange={(e) => edit({ ...draft, kind: e.target.value as Equity['kind'] })}
              >
                {['Shares', 'RSUs', 'Options', 'Other'].map((kind) => (
                  <option key={kind}>{kind}</option>
                ))}
              </select>
              <input
                aria-label="Valuation in USD"
                placeholder="Value in USD"
                type="number"
                min="0"
                max="999999999.99"
                step=".01"
                required
                value={draft.value}
                onChange={(e) => edit({ ...draft, value: e.target.value })}
              />
              <input
                aria-label="Valuation date"
                type="date"
                max={today}
                required
                value={draft.day}
                onChange={(e) => edit({ ...draft, day: e.target.value })}
              />
            </div>
          ) : (
            <p>Remove this valuation from the household?</p>
          )}
          <div className="actions">
            <button className="primary" disabled={busy}>
              {remove ? 'Confirm removal' : 'Save'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                edit(undefined)
                confirm(false)
              }}
            >
              Cancel
            </button>
            {draft.id && !remove && (
              <button type="button" disabled={busy} onClick={() => confirm(true)}>
                Remove
              </button>
            )}
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {items.map((item) => (
        <div key={item.id} className="line">
          <span>
            {item.name}
            <small>
              {item.kind} · {item.day}
            </small>
          </span>
          <b>{money(item.value)}</b>
          {item.member === member && !draft && (
            <button className="manage" onClick={() => edit(item)}>
              Edit
            </button>
          )}
        </div>
      ))}
    </section>
  )
}
