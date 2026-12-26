'use client'
import Match from './match'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  History,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Wallet,
  X,
} from 'lucide-react'
import {
  money,
  names,
  palette,
  percent,
  request,
  type Run,
  type Summary,
  type Snapshot,
  type Health,
  type Entry,
  type Portfolio,
} from './api'
import Editor from './editor'
import Invest from './invest'

type Holding = Summary['holdings'][number]
type Panel = 'invest' | 'settings' | 'edit' | { asset: Holding } | { id: string }
const label = (mode: Health['mode']) => (mode === 'simulator' ? 'Simulator' : 'Alpaca paper')
const date = (s: string) =>
  new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function Allocation({
  summary,
  hidden,
  open,
}: {
  summary: Summary
  hidden: boolean
  open: (p: Panel) => void
}) {
  const empty = Number(summary.invested) === 0
  const [target, setTarget] = useState(empty)
  const [focus, setFocus] = useState<number | null>(null)
  const weights = summary.holdings.map((a) => (target ? a.targetWeight : a.actualWeight))
  const selected = focus === null ? null : summary.holdings[focus]
  let start = 0
  return (
    <section className="allocation">
      <div className="spread">
        <h2>Allocation</h2>
        <div className="switch">
          {['Current', 'Target'].map((item, i) => (
            <button key={item} aria-pressed={target === Boolean(i)} onClick={() => setTarget(!!i)}>
              {item}
            </button>
          ))}
        </div>
      </div>
      <div className="chart">
        <div className="ring">
          <svg
            viewBox="0 0 250 250"
            role="img"
            aria-label={target ? 'Target allocation' : 'Current allocation'}
          >
            {empty && !target && (
              <circle cx="125" cy="125" r="104" fill="none" stroke="#e9eeeb" strokeWidth="34" />
            )}
            {weights.map((weight, i) => {
              const offset = start
              start += weight
              const size = weight - Math.min(weight / 3, weight === 100 ? 0 : 0.55)
              if (!size) return null
              return (
                <circle
                  key={i}
                  cx="125"
                  cy="125"
                  r="104"
                  pathLength="100"
                  fill="none"
                  stroke={palette[i % palette.length]}
                  strokeWidth={focus === i ? 39 : 34}
                  opacity={selected && focus !== i ? 0.48 : 1}
                  transform="rotate(-90 125 125)"
                  strokeDasharray={size + ' 100'}
                  strokeDashoffset={-offset}
                  onMouseEnter={() => setFocus(i)}
                  onMouseLeave={() => setFocus(null)}
                />
              )
            })}
          </svg>
          <div>
            <strong>
              {selected
                ? selected.symbol
                : empty && !target
                  ? 0
                  : weights.filter((n) => n > 0).length}
            </strong>
            <span>
              {selected
                ? percent(weights[focus!])
                : weights.filter((n) => n > 0).length === 1
                  ? 'Asset'
                  : 'Assets'}
            </span>
          </div>
        </div>
        <div className="positions">
          <div className="columns labels">
            <span>Asset</span>
            <span>{target ? 'Target' : 'Weight'}</span>
            <span>{target ? 'Target value' : 'Value'}</span>
          </div>
          {summary.holdings.map((a, i) => (
            <button
              className="columns asset"
              key={a.symbol}
              onMouseEnter={() => setFocus(i)}
              onMouseLeave={() => setFocus(null)}
              onClick={() => open({ asset: a })}
            >
              <span className="identity">
                <i style={{ background: palette[i % palette.length] }} />
                <span>
                  <b>{a.symbol}</b>
                  <small>{names[a.symbol]}</small>
                </span>
              </span>
              <span>{percent(weights[i])}</span>
              <b>
                {hidden
                  ? '••••'
                  : money(target ? (Number(summary.invested) * a.targetWeight) / 100 : a.current)}
              </b>
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

function Activity({
  entries,
  open,
  hidden,
}: {
  entries: Entry[]
  open: (panel: Panel) => void
  hidden: boolean
}) {
  return (
    <section className="activity">
      <h2>Activity</h2>
      {!entries.length && (
        <div className="empty">
          <History />
          <p>No investments yet</p>
          <button className="primary" onClick={() => open('invest')}>
            Mock transfer
          </button>
        </div>
      )}
      {entries.map((e) => (
        <button className="line history" key={e.id} onClick={() => open({ id: e.id })}>
          <ArrowDownLeft />
          <span>
            <b>Mock transfer</b>
            <small>{date(e.createdAt)}</small>
          </span>
          <span>
            <b>{hidden ? '••••' : money(e.amount)}</b>
            <small>{e.status}</small>
          </span>
          <ChevronRight />
        </button>
      ))}
    </section>
  )
}

function Receipt({ id, refresh }: { id: string; refresh: () => void }) {
  const [run, set] = useState<Run>()
  const [error, fail] = useState('')
  const load = useCallback(
    async (recheck = false) => {
      try {
        const r = await request<Run>(
          'runs/' + id + (recheck ? '/reconcile' : ''),
          recheck ? {} : undefined,
        )
        set(r)
        fail('')
        if (r.status !== 'pending') refresh()
      } catch (e) {
        fail((e as Error).message)
      }
    },
    [id, refresh],
  )
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (run?.status !== 'pending') return
    const timer = setInterval(() => void load(), 5000)
    return () => clearInterval(timer)
  }, [run, load])
  return (
    <>
      <h2>Mock transfer</h2>
      {run && (
        <>
          <div className="amount">{money(run.plan.deposit)}</div>
          <p className="status">
            {run.status === 'completed' && <Check size={16} />}
            {run.status} · {date(run.createdAt)}
          </p>
          <p>Based on {run.snapshot?.name ?? 'account holdings'}</p>
          {run.orders.map((o) => (
            <div className="line" key={o.clientId}>
              <span>
                {o.symbol}
                <small>
                  {o.fill?.quantity ?? '0'} shares · {o.status}
                </small>
              </span>
              <b>{money(o.amount)}</b>
            </div>
          ))}
          {run.reconciliation && (
            <>
              <div className="line">
                <span>Invested</span>
                <b>{money(run.reconciliation.spent)}</b>
              </div>
              <div className="line">
                <span>Remaining</span>
                {money(run.reconciliation.remaining)}
              </div>
              {run.reconciliation.problems.map((p) => (
                <p key={p} className="error">
                  {p}
                </p>
              ))}
            </>
          )}
          <Match run={run} saved={set} />
          {['review', 'pending'].includes(run.status) && (
            <button className="primary wide" onClick={() => void load(true)}>
              Reconcile
            </button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}

export default function Dashboard({ children }: { children: ReactNode }) {
  const [data, set] = useState<Snapshot>()
  const [health, setHealth] = useState<Health>()
  const [error, fail] = useState('')
  const [hidden, hide] = useState(false)
  const [activity, view] = useState(false)
  const [panel, open] = useState<Panel | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const refresh = useCallback(async () => {
    try {
      const h = await request<Health>('health')
      setHealth(h)
      const [summary, portfolio, entries] = await Promise.all([
        request<Summary>('summary'),
        request<Portfolio>('portfolio'),
        request<Entry[]>('runs?limit=100'),
      ])
      set({ health: h, summary, portfolio, entries })
      fail('')
    } catch (e) {
      fail((e as Error).message)
    }
  }, [])
  useEffect(() => {
    if (location.hash === '#activity') view(true)
    void refresh()
  }, [refresh])
  useEffect(() => {
    if (!health?.pending) return
    const timer = setInterval(async () => {
      await request('runs/' + health.pending + '/reconcile', {}).catch(() => {})
      await refresh()
    }, 30000)
    return () => clearInterval(timer)
  }, [health, refresh])
  useEffect(() => {
    const d = dialog.current!
    if (panel) {
      d.showModal()
      d.scrollTop = 0
    } else d.close()
  }, [panel])
  const close = () => open(null)
  const cash = (n: string | number) => (hidden ? '••••' : money(n))
  const summary = data?.summary
  const mode = health?.mode
  const pending = health?.pending || health?.review
  return (
    <>
      <header>
        <div className="wrap">
          <button className="brand" onClick={() => view(false)}>
            <img src="/icon.svg" alt="" width="35" height="35" />
            Portfolio Pilot
          </button>
          <nav>
            {['Overview', 'Simulate', 'Activity'].map((name, i) =>
              i === 1 ? (
                <a key={name} href="/simulate">
                  {name}
                </a>
              ) : (
                <button
                  key={name}
                  aria-current={activity === !!i ? 'page' : undefined}
                  onClick={() => view(!!i)}
                >
                  {name}
                </button>
              ),
            )}
          </nav>
          <button className="account" onClick={() => open('settings')}>
            <i />
            {mode ? label(mode) : 'Account'}
            <ChevronDown size={15} />
          </button>
        </div>
      </header>
      <main className="wrap">
        {error && (
          <div className="notice" role="alert">
            {error}
            <button onClick={() => void refresh()}>
              <RefreshCw size={16} /> Retry
            </button>
          </div>
        )}
        {summary?.openOrders && !pending && (
          <div className="notice">
            Alpaca has open orders. New transfers will be available once they settle.{' '}
            <a href="/simulate">Simulate</a>
          </div>
        )}
        {pending && (
          <button className="notice" onClick={() => open({ id: pending })}>
            {health?.review ? 'Review investment' : 'Investment pending'}
            <ChevronRight size={17} />
          </button>
        )}
        {activity && data ? (
          <Activity entries={data.entries} hidden={hidden} open={open} />
        ) : (
          <>
            <section className="hero">
              {children}
              <div className="heroContent">
                <div className="valueLabel">
                  Portfolio value
                  <button
                    aria-label={hidden ? 'Show balances' : 'Hide balances'}
                    onClick={() => hide(!hidden)}
                  >
                    {hidden ? <EyeOff /> : <Eye />}
                  </button>
                </div>
                <h1>
                  {summary
                    ? cash(summary.accountValue ?? Number(summary.invested) + Number(summary.cash))
                    : '—'}
                </h1>
                <div className="cash">
                  <Wallet size={16} />
                  Available cash <b>{summary ? cash(summary.cash) : '—'}</b>
                </div>
                <div className="actions">
                  <button
                    className="primary"
                    disabled={!data || !!error || !!pending || summary?.openOrders}
                    onClick={() => open('invest')}
                  >
                    <Plus size={18} />
                    Mock transfer
                  </button>
                  <button
                    className="secondary"
                    disabled={!data || !!error}
                    onClick={() => open('edit')}
                  >
                    <SlidersHorizontal size={16} />
                    Edit targets
                  </button>
                </div>
              </div>
            </section>
            {!!summary?.excluded.length && (
              <p className="notice">Outside active targets · {summary.excluded.join(', ')}</p>
            )}
            {summary && <Allocation summary={summary} hidden={hidden} open={open} />}
          </>
        )}
      </main>
      <dialog
        ref={dialog}
        aria-label="Portfolio details"
        onCancel={close}
        onClick={(e) => {
          if (e.target === dialog.current) close()
        }}
      >
        <div className="sheet">
          <button className="close" aria-label="Close" onClick={close}>
            <X size={19} />
          </button>
          {panel === 'settings' && (
            <>
              <h2>Account</h2>
              <div className="line">
                <span>Broker</span>
                <b>{mode ? label(mode) : 'Unavailable'}</b>
              </div>
              <div className="line">
                Active targets<b>{data?.portfolio.name}</b>
              </div>
              <div className="line">
                Live trading<b>Disabled</b>
              </div>
              {mode === 'simulator' && (
                <p>
                  Simulated money and prices. To connect Alpaca paper, configure the server with
                  your paper keys.
                </p>
              )}
              <button
                className="secondary wide"
                onClick={() => {
                  void refresh()
                  close()
                }}
              >
                <RefreshCw size={16} />
                Refresh account
              </button>
            </>
          )}
          {panel === 'invest' && data && (
            <Invest
              data={data}
              done={(id) => {
                open({ id })
                void refresh()
              }}
            />
          )}
          {panel === 'edit' && data && (
            <Editor
              initial={data.portfolio}
              done={() => {
                close()
                void refresh()
              }}
            />
          )}
          {panel && typeof panel === 'object' && 'asset' in panel && (
            <>
              <h2>{panel.asset.symbol}</h2>
              <p>{names[panel.asset.symbol]}</p>
              {Object.entries({
                Value: cash(panel.asset.current),
                Shares: hidden ? '••••' : panel.asset.quantity,
                Weight: percent(panel.asset.actualWeight),
                Target: percent(panel.asset.targetWeight),
                'Cost basis': cash(panel.asset.costBasis),
                'Unrealized gain': cash(panel.asset.unrealized),
              }).map(([k, v]) => (
                <div key={k} className="line">
                  {k}
                  <b>{v}</b>
                </div>
              ))}
              <button className="primary wide" onClick={() => open('edit')}>
                Edit targets
                <ArrowUpRight size={16} />
              </button>
            </>
          )}
          {panel && typeof panel === 'object' && 'id' in panel && (
            <Receipt id={panel.id} refresh={refresh} />
          )}
        </div>
      </dialog>
    </>
  )
}
