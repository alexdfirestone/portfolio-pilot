'use client'
import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Search, ArrowUpRight } from 'lucide-react'
import type { Overview } from '../../../src/household/store'
import type { Feed, Spending } from '../../../src/household/ledger'
import { money, request, palette } from '../api'

const label = (name: string) =>
  name
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase())
const day = (d: Date) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
const dateLabel = (date: string) =>
  new Date(date + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
const currentMonth = () => day(new Date()).slice(0, 7)
const empty: Spending = { income: '0', spent: '0', net: '0', categories: [] }
export const display = (value: number | null, currency: string | null) =>
  value === null
    ? '—'
    : currency === 'USD'
      ? money(value)
      : value.toLocaleString('en-US') + ' ' + (currency ?? '')
type Budget = { limit: string | null }
function BudgetForm({
  limit,
  month,
  change,
}: {
  limit: string | null
  month: string
  change: (b: Budget) => void
}) {
  const [editing, edit] = useState(false)
  const [amount, set] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  async function save(value: string | null) {
    wait(true)
    try {
      change(await request<Budget>('household/budget', { month, limit: value }))
      edit(false)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  if (!editing)
    return (
      <button
        className="manage"
        onClick={() => {
          set(limit ?? '')
          edit(true)
        }}
      >
        {limit === null ? 'Set budget' : 'Edit budget'}
      </button>
    )
  return (
    <form
      className="limitForm"
      onSubmit={(e) => {
        e.preventDefault()
        void save(amount)
      }}
    >
      <input
        aria-label="Monthly budget"
        type="number"
        min="0"
        max="999999999.99"
        step="0.01"
        required
        autoFocus
        inputMode="decimal"
        placeholder="$0"
        value={amount}
        onChange={(e) => set(e.target.value)}
      />
      <button disabled={busy} className="manage">
        Save
      </button>
      {limit !== null && (
        <button disabled={busy} type="button" onClick={() => void save(null)}>
          Remove
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => edit(false)}>
        Cancel
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}
function Month({ month, active }: { month: string; active: boolean }) {
  const [info, set] = useState<Spending>()
  const [budget, change] = useState<Budget>()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true
    Promise.all([
      active ? request<Spending>('household/spending', { month }) : empty,
      request<Budget>('household/budget', { month }),
    ])
      .then(([spending, result]) => {
        if (live) {
          set(spending)
          change(result)
        }
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [month, active])
  if (error) return <p role="alert">{error}</p>
  if (!info || !budget) return <p className="houseStatus">Loading…</p>
  const remaining = Number(budget.limit) - Number(info.spent)
  const rows = info.categories.filter((c) => Number(c.amount) !== 0)
  const max = Math.max(1, ...rows.map((r) => Number(r.amount)))
  return (
    <div className="monthly">
      <section className="flow">
        <div className="spread">
          <h2>Spending</h2>
          <BudgetForm limit={budget.limit} change={change} month={month} />
        </div>
        <strong>{money(info.spent)}</strong>
        {budget.limit !== null && (
          <>
            <div className="meter">
              <i
                style={{
                  width:
                    Math.max(
                      0,
                      Math.min(100, (Number(info.spent) / (Number(budget.limit) || 0.01)) * 100),
                    ) + '%',
                  background: remaining < 0 ? '#bb694c' : undefined,
                }}
              />
            </div>
            <p>
              {money(Math.abs(remaining))} {remaining < 0 ? 'over' : 'left'} of{' '}
              {money(budget.limit)}
            </p>
          </>
        )}
        <div className="line">
          Income<b>{money(info.income)}</b>
        </div>
        <div className="line">
          Income less spending<b>{money(info.net)}</b>
        </div>
        <p>Posted USD · Excludes transfers and loan payments</p>
      </section>
      <section>
        <div className="spread">
          <h2>Categories</h2>
          <a className="manage" href={'/household#transactions/' + month}>
            View month <ArrowUpRight size={15} />
          </a>
        </div>
        {!rows.length && <p className="houseStatus">No posted spending</p>}
        {rows.map((row, i) => (
          <a
            className="category"
            href={'/household#transactions/' + month + '/' + encodeURIComponent(row.category)}
            key={row.category}
          >
            <span>{label(row.category)}</span>
            <span className="meter">
              <i
                style={{
                  width: Math.max(0, (Number(row.amount) / max) * 100) + '%',
                  background: palette[i % palette.length],
                }}
              />
            </span>
            <b>{money(row.amount)}</b>
          </a>
        ))}
      </section>
    </div>
  )
}
export function BudgetView({ active }: { active: boolean }) {
  const [month, set] = useState(currentMonth)
  const date = new Date(month + '-01T12:00:00')
  function shift(step: number) {
    date.setMonth(date.getMonth() + step)
    set(day(date).slice(0, 7))
  }
  return (
    <section className="budget">
      <div className="period">
        <button aria-label="Previous month" onClick={() => shift(-1)}>
          <ChevronLeft size={17} />
        </button>
        <b>{date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</b>
        <button aria-label="Next month" disabled={month >= currentMonth()} onClick={() => shift(1)}>
          <ChevronRight size={17} />
        </button>
      </div>
      <Month key={month} month={month} active={active} />
    </section>
  )
}

export function Transactions({ data, route }: { data: Overview; route: string }) {
  const [, month, group] = route.split('/')
  const start = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month + '-01' : ''
  const end = new Date(start + 'T12:00:00')
  if (start) end.setMonth(end.getMonth() + 1, 0)
  const [filters, set] = useState({
    query: '',
    from: start,
    to: start ? day(end) : '',
    account: '',
    category: group && /^[A-Z_]+$/.test(group) ? group : '',
    offset: 0,
  })
  function update(patch: Partial<typeof filters>) {
    set({ ...filters, offset: 0, ...patch })
  }
  const [page, show] = useState<Feed>()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      const body = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== ''))
      request<Feed>('household/feed', body)
        .then((result) => {
          if (live) show(result)
        })
        .catch((e) => {
          if (live) fail(e.message)
        })
    }, 180)
    fail('')
    show(undefined)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [filters])
  return (
    <section className="records">
      <div className="spread">
        <h2>Transactions</h2>
        {filters.category && (
          <button className="manage" onClick={() => update({ category: '' })}>
            {label(filters.category)} ×
          </button>
        )}
      </div>
      <div className="filters">
        <label className="find">
          <Search size={16} />
          <input
            type="search"
            aria-label="Search transactions"
            placeholder="Search"
            maxLength={150}
            value={filters.query}
            onChange={(e) => update({ query: e.target.value })}
          />
        </label>
        <select
          aria-label="Account"
          value={filters.account}
          onChange={(e) => update({ account: e.target.value })}
        >
          <option value="">All accounts</option>
          {data.links
            .filter((l) => l.product === 'transactions')
            .flatMap((l) =>
              l.accounts.map((a) => (
                <option key={l.id + a.id} value={l.id + ':' + a.id}>
                  {l.institution} · {a.name} {a.mask}
                </option>
              )),
            )}
        </select>
        <label>
          From
          <input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onChange={(e) => update({ from: e.target.value })}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(e) => update({ to: e.target.value })}
          />
        </label>
      </div>
      {(filters.from || filters.to || filters.account || filters.query || filters.category) && (
        <button
          className="manage"
          onClick={() => update({ query: '', account: '', from: '', to: '', category: '' })}
        >
          Clear filters
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {!page && !error && <p className="houseStatus">Loading…</p>}
      {page?.total === 0 && <p className="houseStatus">No matching transactions</p>}
      {page?.rows.map(({ account, name, institution, category, entry: t }) => (
        <div className="line record" key={account + t.transaction_id}>
          <span>
            {t.merchant_name || t.name}
            <small>
              {dateLabel(t.date)} · {institution} · {name}
            </small>
          </span>
          <button className="tag" onClick={() => update({ category })}>
            {label(category)}
          </button>
          <b className={t.amount < 0 ? 'positive' : ''}>
            {display(-t.amount, t.iso_currency_code)}
            {t.pending && <small>Pending</small>}
          </b>
        </div>
      ))}
      {page && page.total > 0 && (
        <div className="spread pages">
          <button
            className="manage"
            disabled={!filters.offset}
            onClick={() => update({ offset: filters.offset - 50 })}
          >
            Previous
          </button>
          <small>
            {filters.offset + 1}–{filters.offset + page.rows.length} of{' '}
            {page.total.toLocaleString()}
          </small>
          <button
            className="manage"
            disabled={filters.offset + 50 >= page.total}
            onClick={() => update({ offset: filters.offset + 50 })}
          >
            Next
          </button>
        </div>
      )}
    </section>
  )
}

export function Positions({ data }: { data: Overview }) {
  const [asOf, set] = useState('')
  const [history, show] = useState<Overview>()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true
    fail('')
    show(undefined)
    if (asOf)
      request<Overview>('household/snapshot', { day: asOf })
        .then((d) => {
          if (live) show(d)
        })
        .catch((e) => {
          if (live) fail(e.message)
        })
    return () => {
      live = false
    }
  }, [asOf])
  const view = asOf ? history : data
  const accounts =
    view?.links.flatMap((l) =>
      l.accounts.map((a) => ({ ...a, institution: l.institution, link: l.id, synced: l.synced })),
    ) ?? []
  const holdings = accounts
    .flatMap((a) => a.holdings?.map((h) => ({ ...h, account: a })) ?? [])
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
  return (
    <section className="records">
      <div className="spread asOf">
        <h2>Holdings & balances</h2>
        <label>
          As of
          <input
            type="date"
            max={new Date().toISOString().slice(0, 10)}
            value={asOf}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        {asOf && (
          <button className="manage" onClick={() => set('')}>
            Latest
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!view && !error && <p className="houseStatus">Loading…</p>}
      {view && !accounts.length && (
        <p className="houseStatus">No balances recorded{asOf ? ' by this date' : ''}.</p>
      )}
      {accounts.length > 0 && (
        <>
          <p className="houseStatus">
            Net worth · {money(view!.net)}{' '}
            {asOf ? '· Last known values through this date (UTC)' : ''}
          </p>
          <div className="monthly">
            <section>
              <h2>Balances</h2>
              {accounts.map((a) => (
                <div className="line" key={a.link + a.id}>
                  <span>
                    {a.name}
                    <small>
                      {a.institution} {a.mask} · {a.synced?.slice(0, 10)}
                      {!a.counted ? ' · Excluded' : ''}
                    </small>
                  </span>
                  <b>{display(a.current, a.currency)}</b>
                </div>
              ))}
            </section>
            <section>
              <h2>Holdings</h2>
              {!holdings.length && <p className="houseStatus">No positions recorded</p>}
              {holdings.map((h, i) => (
                <div className="line" key={i}>
                  <span>
                    {h.name}
                    <small>
                      {h.quantity} units · {h.account.name} {h.account.mask}
                    </small>
                  </span>
                  <b>{display(h.value, h.iso_currency_code ?? h.account.currency)}</b>
                </div>
              ))}
            </section>
          </div>
        </>
      )}
    </section>
  )
}
