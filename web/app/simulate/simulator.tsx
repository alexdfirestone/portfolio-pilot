'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
  Scale,
  FlaskConical,
} from 'lucide-react'
import {
  compare,
  simulate,
  pathKey,
  under,
  type Scenario,
  type Saved,
  type Projection,
} from '../../../src/scenario'
import { money as amountSchema, cents, usd } from '../../../src/portfolio'
import { money, percent, palette } from '../api'
import ScenarioEditor from './editor'

type Panel = 'manage' | 'edit' | 'new' | 'copy' | 'delete' | 'compare'
type Option = { id: string; name: string; revision: number }
async function api<T>(method = 'GET', body?: unknown, id?: string): Promise<T> {
  const response = await fetch('/api/scenarios' + (id ? '?id=' + encodeURIComponent(id) : ''), {
    method,
    headers: { 'x-pilot': '1', 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
  })
  if (response.status === 401) window.dispatchEvent(new Event('pilot-expired'))
  if (!response.ok) throw Error((await response.json()).error || 'Could not load scenario')
  return response.json()
}

function Comparison({ plan }: { plan: Projection }) {
  const [amounts, set] = useState<Record<string, string>>({})
  const valid = Object.values(amounts).every((v) => !v || amountSchema.safeParse(v).success)
  const inputs = Object.fromEntries(
    Object.entries(amounts).filter(([, a]) => a && amountSchema.safeParse(a).success),
  )
  const rows = compare(plan, inputs)
  const entered = Object.keys(inputs).length > 0 && valid
  const total = Object.values(inputs).reduce((sum, v) => sum + cents(v), 0)
  return (
    <>
      <h2>Compare with M1</h2>
      <p>Enter M1 buys for the same {money(plan.deposit)} deposit. Blank means $0.</p>
      <div className="compareRow">
        <b>Ticker</b>
        <b>Pilot</b>
        <b>M1 ($)</b>
        <b>Pilot − M1</b>
      </div>
      {rows.map((r) => (
        <div key={r.ticker} className="compareRow">
          <b>{r.ticker}</b>
          <span>{money(r.pilot)}</span>
          <input
            aria-label={r.ticker + ' M1 buy'}
            placeholder="0"
            inputMode="decimal"
            value={amounts[r.ticker] ?? ''}
            onChange={(e) => set({ ...amounts, [r.ticker]: e.target.value })}
          />
          <span>{entered ? money(r.difference) : '—'}</span>
        </div>
      ))}
      {!valid && <p className="error">Use positive dollar amounts with up to two decimals.</p>}
      {entered && (
        <div className="line">
          M1 total {money(usd(total))}
          <b>{rows.filter((r) => cents(r.difference) !== 0).length} differences</b>
        </div>
      )}
    </>
  )
}

function Breakdown({ plan }: { plan: Projection }) {
  const [expanded, expand] = useState<string[]>([])
  const [all, showAll] = useState(true)
  const [detail, explain] = useState('')
  function level(parent: string[], color?: string): ReactNode {
    return plan.rows
      .filter((r) => r.path.length === parent.length + 1 && under(r.path, parent))
      .map((r, i) => {
        const key = pathKey(r.path)
        const group = r.value === undefined,
          active = expanded.includes(key)
        const tint = color ?? palette[i % palette.length]
        const label = r.path.at(-1)
        if (!all && r.buy === '0.00') return null
        return (
          <div key={key}>
            <button
              className={'simRow ' + (group ? 'simGroup' : '')}
              aria-expanded={group ? active : detail === key}
              onClick={() =>
                group
                  ? expand(active ? expanded.filter((k) => k !== key) : [...expanded, key])
                  : explain(detail === key ? '' : key)
              }
            >
              <span className="sliceName">
                {(group ? active : detail === key) ? (
                  <ChevronDown size={16} />
                ) : (
                  <ChevronRight size={16} />
                )}
                {group && <i style={{ background: tint }} />}
                <b>{label}</b>
              </span>
              <span className="desktopCell">{money(r.current)}</span>
              <span className="newBuy">{Number(r.buy) ? '+' + money(r.buy) : '—'}</span>
              <span>{money(r.projected)}</span>
              <span className="desktopCell">
                {percent(r.actualWeight)} <ArrowRight size={13} />{' '}
                <b>{percent(r.projectedWeight)}</b>
              </span>
              <span className="desktopCell">{percent(r.weight)}</span>
            </button>
            {((!group && detail === key) || (group && active)) && (
              <div className="explanation">
                <span>{r.reason}</span>
                <span>
                  Current {money(r.current)} · {percent(r.actualWeight)} →{' '}
                  {percent(r.projectedWeight)} · Target {percent(r.weight)}
                </span>
              </div>
            )}
            {group && active && <div className="subRows">{level(r.path, tint)}</div>}
          </div>
        )
      })
  }
  return (
    <section className="simBreakdown">
      <div className="spread">
        <h2>Allocation</h2>
        <div className="switch">
          <button aria-pressed={all} onClick={() => showAll(true)}>
            All
          </button>
          <button aria-pressed={!all} onClick={() => showAll(false)}>
            Buys only
          </button>
        </div>
      </div>
      <div className="simRow simLabels">
        <span>Slice</span>
        <span className="desktopCell">Current</span>
        <span>Buy</span>
        <span>Projected</span>
        <span className="desktopCell">Weight · before / after</span>
        <span className="desktopCell">Target</span>
      </div>
      {level([])}
      {!all && Number(plan.invested) === 0 && <p>No eligible purchases</p>}
      <p className="fine">Weights are relative to each group. Select a slice for details.</p>
    </section>
  )
}

export default function Simulator({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Option[]>([])
  const [saved, set] = useState<Saved>()
  const [amount, change] = useState('2500')
  const [panel, open] = useState<Panel | null>(null)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const scenario = saved?.scenario
  const valid = amountSchema.safeParse(amount).success
  const plan = scenario && valid ? simulate(scenario, amount) : null
  const blank: Scenario = {
    name: 'New scenario',
    rows: [],
    reserve: '0.00',
    minimumOrder: '1.00',
    paused: [],
    cash: '0.00',
  }
  function show(value: Panel | null) {
    open(value)
    fail('')
  }
  async function load(id?: string) {
    const options = await api<Option[]>()
    setList(options)
    const selected = options.find((o) => o.id === id) ?? options[0]
    set(selected ? await api<Saved>('GET', undefined, selected.id) : undefined)
  }
  async function perform(action: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await action()
      open(null)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void perform(() => load())
  }, [])
  useEffect(() => {
    const d = dialog.current!
    if (panel) {
      d.showModal()
      d.scrollTop = 0
    } else d.close()
  }, [panel])
  function save(value: Scenario) {
    void perform(async () => {
      const update = panel === 'edit'
      const result = await api<Saved>(
        update ? 'PUT' : 'POST',
        update ? { ...saved, scenario: value } : value,
      )
      await load(result.id)
    })
  }
  const buys = plan?.rows.filter((r) => r.value !== undefined && Number(r.buy) > 0).length
  return (
    <>
      <header>
        <div className="wrap">
          <a className="brand" href="/">
            <img src="/icon.svg" alt="" width="35" height="35" />
            Portfolio Pilot
          </a>
          <nav>
            <a href="/">Overview</a>
            <a href="/simulate" aria-current="page">
              Simulate
            </a>
            <a href="/#activity">Activity</a>
          </nav>
          <span className="sandbox">
            <FlaskConical size={15} /> No orders
          </span>
        </div>
      </header>
      <main className="wrap sim">
        <input
          type="file"
          aria-label="Scenario JSON"
          hidden
          ref={file}
          accept=".json,application/json"
          onChange={(e) => {
            const selected = e.target.files?.[0]
            e.target.value = ''
            if (!selected) return
            void perform(async () => {
              const value = JSON.parse(await selected.text())
              const result = await api<Saved>('POST', value)
              await load(result.id)
            })
          }}
        />
        {error && !panel && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {saved && scenario ? (
          <>
            <section className="hero">
              {children}
              <div className="heroContent">
                <button className="scenarioName" onClick={() => show('manage')}>
                  {scenario.name}
                  <ChevronDown size={16} />
                </button>
                <h1>{money(plan?.current ?? simulate(scenario, '0').current)}</h1>
                <div className="cash">
                  Invested · {scenario.rows.filter((r) => r.value !== undefined).length} holdings
                </div>
                <div className="actions">
                  <button className="primary" onClick={() => show('edit')}>
                    <SlidersHorizontal size={16} />
                    Edit scenario
                  </button>
                  <button className="secondary" disabled={!plan} onClick={() => show('compare')}>
                    <Scale size={16} />
                    Compare M1
                  </button>
                </div>
              </div>
            </section>
            <section className="simMetrics">
              <label>
                Deposit ($)
                <input
                  aria-label="Deposit"
                  inputMode="decimal"
                  value={amount}
                  aria-invalid={!valid}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <div>
                Projected holdings<strong>{plan ? money(plan.projected) : '—'}</strong>
              </div>
              <div>
                Target gap
                <strong>
                  {plan ? (
                    <>
                      {plan.beforeGap === null ? '—' : percent(plan.beforeGap)}{' '}
                      <ArrowRight size={16} />{' '}
                      {plan.afterGap === null ? '—' : percent(plan.afterGap)}
                    </>
                  ) : (
                    '—'
                  )}
                </strong>
              </div>
              <div>
                Invested · {buys ?? 0} buys<strong>{plan ? money(plan.invested) : '—'}</strong>
              </div>
            </section>
            {!valid && <p className="error">Enter a USD amount with up to two decimal places.</p>}
            {plan && (
              <>
                {Number(plan.remaining) > 0 && (
                  <p className="notice">{money(plan.remaining)} of this deposit stays in cash.</p>
                )}
                <Breakdown key={saved.id + saved.revision} plan={plan} />
                <details className="fine">
                  <summary>How is the gap calculated?</summary>Half the total absolute difference
                  between each holding’s portfolio weight and its target. Zero means all targets
                  match. Cash is excluded.
                </details>
              </>
            )}
          </>
        ) : busy ? (
          <p>Loading scenarios…</p>
        ) : (
          <div className="actions">
            <button className="primary" onClick={() => show('new')}>
              <Plus size={16} />
              New scenario
            </button>
            <button className="secondary" onClick={() => file.current?.click()}>
              Import JSON
            </button>
          </div>
        )}
      </main>
      <dialog
        ref={dialog}
        className="scenarioDialog"
        aria-label="Scenario tools"
        onCancel={() => show(null)}
        onClick={(e) => {
          if (e.target === dialog.current) show(null)
        }}
      >
        <div className="sheet">
          <button className="close" aria-label="Close" onClick={() => show(null)}>
            <X size={18} />
          </button>
          {panel === 'manage' && (
            <>
              <h2>Scenarios</h2>
              {list.map((o) => (
                <button
                  key={o.id}
                  className="line selectScenario"
                  onClick={() => void perform(() => load(o.id))}
                >
                  {o.name}
                  {saved?.id === o.id && <Check size={18} />}
                </button>
              ))}
              <div className="add">
                <button onClick={() => show('new')}>
                  <Plus size={16} />
                  New
                </button>
                <button onClick={() => file.current?.click()}>Import JSON</button>
                <button onClick={() => show('copy')}>
                  <Copy size={16} />
                  Duplicate
                </button>
                <button className="error" onClick={() => show('delete')}>
                  <Trash2 size={16} />
                  Delete
                </button>
              </div>
            </>
          )}
          {panel === 'delete' && saved && (
            <>
              <h2>Delete {saved.scenario.name}?</h2>
              <p>Removes this scenario and all its holdings.</p>
              <button
                className="primary wide"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await api('DELETE', { id: saved.id, revision: saved.revision })
                    await load()
                  })
                }
              >
                Delete scenario
              </button>
            </>
          )}
          {panel === 'compare' && plan && <Comparison plan={plan} />}
          {(panel === 'new' || panel === 'copy' || panel === 'edit') && (
            <ScenarioEditor
              initial={
                panel === 'new' || !scenario
                  ? blank
                  : panel === 'copy'
                    ? { ...scenario, name: scenario.name + ' copy' }
                    : scenario
              }
              save={save}
              busy={busy}
            />
          )}
          {panel && error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      </dialog>
    </>
  )
}
