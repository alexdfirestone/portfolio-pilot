import { useState } from 'react'
import { ArrowLeft, ChevronRight, Pause, Play, Plus, Trash2 } from 'lucide-react'
import { type Scenario, type Row, pathKey, scenarioSchema, compile } from '../../../src/scenario'
import { z } from 'zod'

type Item = { name: string; weight: number; value?: string; children?: Item[]; paused?: boolean }
function tree(scenario: Scenario, parent: string[] = []): Item[] {
  return scenario.rows
    .filter((r) => pathKey(r.path.slice(0, -1)) === pathKey(parent))
    .map((r) => ({
      name: r.path.at(-1)!,
      weight: r.weight,
      value: r.value,
      paused: scenario.paused.includes(r.path.at(-1)!),
      children: r.value === undefined ? tree(scenario, r.path) : undefined,
    }))
}

export default function ScenarioEditor({
  initial,
  save,
  busy,
}: {
  initial: Scenario
  save: (s: Scenario) => void
  busy: boolean
}) {
  const [draft, set] = useState(
    () => ({ name: initial.name, weight: 100, children: tree(initial) }) as Item,
  )
  const [rules, configure] = useState(initial)
  const [path, go] = useState<number[]>([])
  const [error, fail] = useState('')
  const [remove, confirm] = useState<number>()
  function current(root: Item) {
    return path.reduce((g, i) => g.children![i], root)
  }
  function edit(fn: (g: Item) => void) {
    const copy = structuredClone(draft)
    fn(current(copy))
    set(copy)
    fail('')
    confirm(undefined)
  }
  function navigate(next: number[]) {
    go(next)
    fail('')
    confirm(undefined)
  }
  const group = current(draft)
  const items = group.children!
  const total = items.reduce((n, r) => n + Math.round(r.weight * 100), 0) / 100
  const rest = Math.max(0, Number((100 - total).toFixed(2)))
  function submit() {
    if (path.length) return navigate(path.slice(0, -1))
    const rows: Row[] = [],
      paused: string[] = []
    function flatten(items: Item[], parent: string[]) {
      for (const item of items) {
        const path = [...parent, item.name.trim()]
        rows.push({ path, weight: item.weight, value: item.value })
        if (item.children) flatten(item.children, path)
        else if (item.paused) paused.push(item.name.trim())
      }
    }
    flatten(items, [])
    try {
      const parsed = scenarioSchema.parse({ ...rules, name: draft.name, rows, paused })
      compile(parsed)
      save(parsed)
    } catch (e) {
      fail(e instanceof z.ZodError ? e.issues[0].message : (e as Error).message)
    }
  }
  return (
    <>
      <h2>{path.length ? 'Edit group' : 'Edit scenario'}</h2>
      <div className="group">
        {path.length > 0 && (
          <button aria-label="Parent group" onClick={() => navigate(path.slice(0, -1))}>
            <ArrowLeft size={18} />
          </button>
        )}
        <input
          aria-label={path.length ? 'Group name' : 'Scenario name'}
          value={group.name}
          placeholder="Name"
          onChange={(e) => edit((g) => (g.name = e.target.value))}
        />
        <b className={total === 100 ? '' : 'error'}>{total}%</b>
      </div>
      <div className="editLabels">
        <span>Slice</span>
        <span>Value ($)</span>
        <span>Target</span>
      </div>
      {items.map((item, i) => {
        const change = (fields: Partial<Item>) => edit((g) => Object.assign(g.children![i], fields))
        return (
          <div className="editRow" key={i}>
            {item.children ? (
              <button className="groupLink" onClick={() => navigate([...path, i])}>
                {item.name || 'Group'}
                <ChevronRight size={14} />
              </button>
            ) : (
              <>
                <input
                  aria-label={'Ticker ' + (i + 1)}
                  placeholder="Ticker"
                  value={item.name}
                  onChange={(e) => change({ name: e.target.value.toUpperCase() })}
                />
                <input
                  aria-label={'Value ' + (i + 1)}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={item.value}
                  onChange={(e) => change({ value: e.target.value })}
                />
              </>
            )}
            <label>
              <input
                type="number"
                aria-label={'Target ' + (i + 1)}
                min="0"
                max="100"
                step=".01"
                inputMode="decimal"
                placeholder="0"
                value={item.weight || ''}
                onChange={(e) => change({ weight: Number(e.target.value) })}
              />
              %
            </label>
            {item.children ? (
              <span />
            ) : (
              <button
                aria-label={(item.paused ? 'Resume ' : 'Pause ') + item.name}
                title={item.paused ? 'Resume buying' : 'Pause buying'}
                aria-pressed={item.paused}
                onClick={() => change({ paused: !item.paused })}
              >
                {item.paused ? <Play size={15} /> : <Pause size={15} />}
              </button>
            )}
            <button
              aria-label={'Remove ' + item.name}
              onClick={() => confirm(i === remove ? undefined : i)}
            >
              <Trash2 size={15} />
            </button>
            {remove === i && (
              <div className="removeRow">
                Remove {item.name}
                {item.children ? ' and its contents' : ''}?{' '}
                <button onClick={() => confirm(undefined)}>Cancel</button>
                <button className="error" onClick={() => edit((g) => g.children!.splice(i, 1))}>
                  Remove
                </button>
              </div>
            )}
          </div>
        )
      })}
      <div className="add">
        <button
          onClick={() => edit((g) => g.children!.push({ name: '', weight: rest, value: '0.00' }))}
        >
          <Plus size={15} />
          Asset
        </button>
        <button
          onClick={() => {
            edit((g) => g.children!.push({ name: '', weight: rest, children: [] }))
            navigate([...path, items.length])
          }}
        >
          <Plus size={15} />
          Group
        </button>
        {items.length > 0 && (
          <button
            onClick={() =>
              edit((g) =>
                g.children!.forEach(
                  (item, i) =>
                    (item.weight =
                      (Math.floor(10000 / items.length) + (i < 10000 % items.length ? 1 : 0)) /
                      100),
                ),
              )
            }
          >
            Equalize
          </button>
        )}
      </div>
      {!path.length && (
        <details>
          <summary>Cash & buying rules</summary>
          {(['cash', 'reserve', 'minimumOrder'] as const).map((k, i) => (
            <label key={k} className="rule">
              {['Cash on hand', 'Cash reserve', 'Order minimum'][i]} ($)
              <input
                inputMode="decimal"
                value={rules[k]}
                onChange={(e) => configure({ ...rules, [k]: e.target.value })}
              />
            </label>
          ))}
        </details>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button
        className="primary wide"
        disabled={
          busy ||
          !group.name.trim() ||
          total !== 100 ||
          items.some((a) => !a.name.trim() || a.weight <= 0)
        }
        onClick={submit}
      >
        {path.length ? 'Done' : 'Save scenario'}
      </button>
    </>
  )
}
