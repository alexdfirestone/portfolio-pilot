import { useState } from 'react'
import { ArrowLeft, ChevronRight, Plus, Trash2 } from 'lucide-react'
import type { Slice } from '../../src/portfolio'
import { request, type Portfolio } from './api'

export default function Editor({ initial, done }: { initial: Portfolio; done: () => void }) {
  const [portfolio, set] = useState(initial)
  const [path, go] = useState<number[]>([])
  const [error, fail] = useState('')
  const [saving, wait] = useState(false)
  type Group = { name: string; children: Slice[] }
  function current(root: Portfolio) {
    return path.reduce<Group>((g, i) => g.children[i] as Group, root)
  }
  function edit(change: (group: Group) => void) {
    const updated = structuredClone(portfolio)
    change(current(updated))
    set(updated)
    fail('')
  }
  const group = current(portfolio)
  const total = group.children.reduce((sum, s) => sum + Math.round(s.weight * 100), 0) / 100
  const remainder = Math.max(0, Number((100 - total).toFixed(2)))
  async function save() {
    wait(true)
    try {
      await request('portfolio', portfolio)
      done()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <h2>Edit targets</h2>
      <div className="group">
        {!!path.length && (
          <button aria-label="Parent group" onClick={() => go(path.slice(0, -1))}>
            <ArrowLeft size={18} />
          </button>
        )}
        <input
          aria-label="Group name"
          value={group.name}
          placeholder="Group name"
          onChange={(e) => edit((g) => (g.name = e.target.value))}
        />
        <b className={total === 100 ? '' : 'error'}>{total}%</b>
      </div>
      {group.children.map((item, i) => (
        <div className="slice" key={i}>
          {'symbol' in item ? (
            <input
              aria-label={'Ticker ' + (i + 1)}
              placeholder="Ticker"
              value={item.symbol}
              onChange={(e) =>
                edit(
                  (g) =>
                    (g.children[i] = { symbol: e.target.value.toUpperCase(), weight: item.weight }),
                )
              }
            />
          ) : (
            <button className="groupLink" onClick={() => go([...path, i])}>
              {item.name || 'Group'}
              <ChevronRight size={15} />
            </button>
          )}
          <label>
            <input
              aria-label={'Weight ' + (i + 1)}
              type="number"
              inputMode="decimal"
              min="0"
              max="100"
              step="0.01"
              value={item.weight || ''}
              placeholder="0"
              onChange={(e) => edit((g) => (g.children[i].weight = Number(e.target.value)))}
            />
            %
          </label>
          <button
            aria-label={'Remove ' + (i + 1)}
            onClick={() => edit((g) => g.children.splice(i, 1))}
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <div className="add">
        <button onClick={() => edit((g) => g.children.push({ symbol: '', weight: remainder }))}>
          <Plus size={15} />
          Asset
        </button>
        <button
          onClick={() => {
            edit((g) => g.children.push({ name: '', weight: remainder, children: [] }))
            go([...path, group.children.length])
          }}
        >
          <Plus size={15} />
          Group
        </button>
      </div>
      {!path.length && (
        <details>
          <summary>Buying rules</summary>
          <label className="rule">
            Cash reserve ($)
            <input
              inputMode="decimal"
              value={portfolio.reserve}
              onChange={(e) => set({ ...portfolio, reserve: e.target.value })}
            />
          </label>
          <label className="rule">
            Min. order ($)
            <input
              inputMode="decimal"
              value={portfolio.minimumOrder}
              onChange={(e) => set({ ...portfolio, minimumOrder: e.target.value })}
            />
          </label>
          <label className="rule">
            Paused tickers
            <input
              placeholder="VOO, NVDA"
              value={portfolio.paused.join(',')}
              onChange={(e) =>
                set({
                  ...portfolio,
                  paused: e.target.value ? e.target.value.toUpperCase().split(',') : [],
                })
              }
            />
          </label>
        </details>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button
        className="primary wide"
        disabled={
          saving ||
          !group.name.trim() ||
          total !== 100 ||
          group.children.some((a) => a.weight <= 0 || ('symbol' in a ? !a.symbol : !a.name))
        }
        onClick={() => (path.length ? go(path.slice(0, -1)) : void save())}
      >
        {path.length ? 'Done' : saving ? 'Saving…' : 'Save targets'}
      </button>
    </>
  )
}
