import type { Saved, Scenario } from '../../src/scenario'
import { useRef, useState, useEffect } from 'react'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { money, request, type Snapshot, type Run } from './api'

type Preview = Pick<Run, 'plan'> & { quote: string; funding: string }
export default function Invest({ data, done }: { data: Snapshot; done: (id: string) => void }) {
  const [amount, setAmount] = useState('1000')
  const [options, setOptions] = useState<{ id: string; name: string }[]>([])
  const [source, select] = useState<string>()
  const paper = data.health.mode === 'alpaca-paper'
  const [snapshot, setSnapshot] = useState<Scenario>()
  useEffect(() => {
    request<typeof options>('scenarios')
      .then((choices) => {
        setOptions(choices)
        const previous = localStorage.getItem('pilot-transfer-source')
        const preferred = choices.find((c) => c.id === previous)
        const m1 = choices.filter((c) => c.name === 'M1 snapshot')
        select(preferred?.id ?? (paper && previous !== '' && m1.length === 1 ? m1[0].id : ''))
      })
      .catch((e) => fail(e.message))
  }, [paper])
  const [review, setReview] = useState<Preview>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const key = useRef('')
  async function submit() {
    if (source === undefined) return
    setBusy(true)
    fail('')
    try {
      if (!review) {
        const snapshot = source
          ? (await request<Saved>('scenarios?id=' + source)).scenario
          : undefined
        const preview = await request<Preview>('preview', { amount, snapshot })
        setSnapshot(snapshot)
        if ((preview.funding === 'existing-paper-cash') !== paper)
          throw Error('Account changed. Refresh the page first.')
        localStorage.setItem('pilot-transfer-source', source)
        key.current = crypto.randomUUID()
        setReview(preview)
      } else {
        const run = await request<Run>(
          'deposits',
          { amount, quote: review.quote, snapshot },
          key.current,
        )
        done(run.id)
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h2>{review ? 'Review transfer' : 'Mock transfer'}</h2>
      {review ? (
        <>
          <div className="amount">{money(review.plan.deposit)}</div>
          <p>Based on {snapshot?.name ?? data.portfolio.name}</p>
          {review.plan.assets
            .filter((a) => Number(a.buy) > 0)
            .map((a) => (
              <div className="line" key={a.symbol}>
                {a.symbol}
                <b>{money(a.buy)}</b>
              </div>
            ))}
          {Number(review.plan.unallocated) > 0 && (
            <div className="line">
              Keep in cash<b>{money(review.plan.unallocated)}</b>
            </div>
          )}
          <p>{paper ? 'Alpaca paper · Day market orders' : 'Simulator · No real money'}</p>
        </>
      ) : (
        <>
          <p>
            {paper
              ? money(data.summary.cash) + ' in paper cash · No bank transfer'
              : 'Simulated deposit'}
          </p>
          {options.length > 0 && (
            <label className="basis">
              Allocate using
              <select value={source} onChange={(e) => select(e.target.value)}>
                <option value="">Account · {data.portfolio.name}</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              {source && (
                <span>
                  Update snapshot values before each transfer. Fills change the account only.
                </span>
              )}
            </label>
          )}
          <label className="amount field">
            $
            <input
              aria-label="Investment amount"
              required
              value={amount}
              inputMode="decimal"
              pattern="[0-9]+([.][0-9]{1,2})?"
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <div className="presets">
            {[100, 500, 1000, 2500].map((n) => (
              <button
                type="button"
                key={n}
                onClick={() => setAmount(String(n))}
                aria-pressed={Number(amount) === n}
              >
                {'$' + n.toLocaleString('en-US')}
              </button>
            ))}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        {review && (
          <button
            aria-label="Back"
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              setReview(undefined)
              fail('')
            }}
          >
            <ArrowLeft size={18} />
          </button>
        )}
        <button
          type="submit"
          className="primary"
          disabled={
            source === undefined ||
            busy ||
            !Number(amount) ||
            !!(paper && review && !Number(review.plan.planned))
          }
        >
          {busy
            ? 'Working…'
            : !review
              ? 'Review'
              : paper
                ? 'Confirm paper orders'
                : 'Confirm simulation'}
          <ArrowRight size={17} />
        </button>
      </div>
    </form>
  )
}
