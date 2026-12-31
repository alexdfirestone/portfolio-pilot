'use client'
import { PrivateEquity } from '../household/equity'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Plus, X, RefreshCw, Landmark, LockKeyhole } from 'lucide-react'
import type { Overview } from '../../src/household/store'
import type { Transaction, Investment, Product } from '../../src/household/plaid'
import { request, money } from '../api'
import dynamic from 'next/dynamic'
import { BudgetView, Transactions, Positions, display } from '../household/views'
import { link } from './link'

const HistoryArchive = dynamic(() => import('./history'))

type Data = { environment: null; member: 'owner' | 'partner' } | Overview
type Connection = Overview['links'][number]
type Row = Connection['accounts'][number]
type Panel = 'connect' | { connection: Connection; account?: Row; remove?: boolean }
const products: Record<Product, string> = {
  transactions: 'Bank & credit cards',
  investments: 'Investments',
  liabilities: 'Loans & payment details',
}
function History({
  id,
  account,
  activity = false,
}: {
  id: string
  account: string
  activity?: boolean
}) {
  const [rows, set] = useState<(Transaction | Investment)[]>([])
  const [error, fail] = useState('')
  const [more, next] = useState(false)
  async function load(offset: number) {
    next(false)
    try {
      const page = await request<(Transaction | Investment)[]>(
        activity ? 'household/activity' : 'household/transactions',
        { id, account, offset },
      )
      set((list) => (offset ? [...list, ...page] : page))
      next(page.length === 50)
    } catch (e) {
      fail((e as Error).message)
    }
  }
  useEffect(() => {
    void load(0)
  }, [id, account, activity])
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {activity && <h2>Activity</h2>}
      {rows.map((tx) =>
        'investment_transaction_id' in tx ? (
          <div className="line" key={tx.investment_transaction_id}>
            <span>
              {tx.symbol || tx.name}
              <small>
                {tx.date} · {tx.cancel_transaction_id ? 'Cancellation' : tx.subtype || tx.type}
              </small>
            </span>
            <b>{display(-tx.amount, tx.iso_currency_code)}</b>
          </div>
        ) : (
          <div className="line" key={tx.transaction_id}>
            <span>
              {tx.merchant_name || tx.name}
              <small>
                {tx.date} ·{' '}
                {tx.pending
                  ? 'Pending'
                  : tx.personal_finance_category?.primary.toLowerCase().replaceAll('_', ' ') ||
                    'Other'}
              </small>
            </span>
            <b>{display(-tx.amount, tx.iso_currency_code)}</b>
          </div>
        ),
      )}
      {more && (
        <button className="secondary wide" onClick={() => void load(rows.length)}>
          More
        </button>
      )}
    </>
  )
}

export default function Accounts({
  children,
  accounts,
}: {
  children: ReactNode
  accounts: boolean
}) {
  const [route, navigate] = useState(accounts ? 'accounts' : 'overview')
  useEffect(() => {
    if (accounts) return
    const update = () => {
      navigate(location.hash.slice(1) || 'overview')
      window.scrollTo(0, 0)
    }
    update()
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [accounts])
  const section = route.split('/')[0]
  const records = section === 'transactions' || section === 'holdings'

  const [data, set] = useState<Data>()
  const [panel, show] = useState<Panel | null>(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [includeActivity, include] = useState(false)
  const [excludeNew, exclude] = useState(false)
  const [product, pick] = useState<Product>('transactions')
  const dialog = useRef<HTMLDialogElement>(null)
  const init = useRef(false)
  const summary = data?.environment ? data : null
  const connection = panel && typeof panel === 'object' ? panel.connection : null
  const account = panel && typeof panel === 'object' ? panel.account : null
  const removing = panel && typeof panel === 'object' && panel.remove
  const close = () => {
    show(null)
    fail('')
  }
  async function run(job: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await job()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function load() {
    const result = await request<Data>('household')
    set(result)
    return result
  }
  useEffect(() => {
    if (init.current) return
    init.current = true
    void run(async () => {
      const result = await load()
      if (result.environment && new URLSearchParams(location.search).has('oauth_state_id')) {
        await link(result.member)
        await load()
      }
    })
  }, [])
  useEffect(() => {
    if (panel) dialog.current?.showModal()
    else dialog.current?.close()
  }, [panel])
  function connect(product: Product, id?: string) {
    if (!summary) return
    close()
    void run(async () => {
      await link(summary.member, {
        product,
        id,
        excludeNew,
        includeActivity: product === 'investments' && includeActivity,
      })
      exclude(false)
      await load()
    })
  }
  function update(action: string) {
    if (!connection) return
    void run(async () => {
      await request('household/' + action, {
        id: connection.id,
        account: account?.id,
        excluded: !account?.excluded,
      })
      close()
      await load()
    })
  }
  const alert = error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
  return (
    <>
      <header className="homeNav">
        <div className="wrap">
          <a className="brand" href="/household">
            <img src="/icon.svg" alt="" />
            Household
          </a>
          <nav aria-label="Household">
            {['overview', 'transactions', 'holdings', 'accounts'].map((item) => (
              <a
                key={item}
                aria-current={section === item ? 'page' : undefined}
                href={
                  item === 'accounts'
                    ? '/accounts'
                    : '/household' + (item === 'overview' ? '' : '#' + item)
                }
              >
                {item[0].toUpperCase() + item.slice(1)}
              </a>
            ))}
          </nav>
          <span className="houseTag">
            <LockKeyhole size={14} />
            {summary?.environment === 'sandbox' ? 'Sandbox' : 'Read only'}
          </span>
        </div>
      </header>
      <main className="wrap household">
        {!records && (
          <section className="hero">
            {children}
            <div className="heroContent">
              <div className="valueLabel">Net worth</div>
              <h1>
                {summary?.links.some((l) => l.accounts.some((a) => a.counted))
                  ? money(summary.net)
                  : '—'}
              </h1>
              {summary && summary.links.length > 0 && (
                <div className="cash">
                  Assets <b>{money(summary.assets)}</b> Debt <b>{money(summary.debt)}</b>
                </div>
              )}
              <div className="actions">
                {summary && (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => {
                      exclude(false)
                      include(false)
                      show('connect')
                    }}
                  >
                    <Plus size={17} />
                    Connect
                  </button>
                )}
              </div>
            </div>
          </section>
        )}
        {!panel && alert}
        {!panel && busy && <p className="houseStatus">Loading…</p>}
        {data && !summary && <p className="houseStatus">Bank connections pending.</p>}
        {data && !records && !accounts && <BudgetView active={!!summary} />}
        {summary && section === 'transactions' && (
          <Transactions data={summary} route={route} key={route} />
        )}
        {summary && section === 'holdings' && <Positions data={summary} />}
        {accounts &&
          summary?.links.map((c) => (
            <section key={c.id} className="institution">
              <div className="spread">
                <h2>
                  <Landmark size={19} />
                  {c.institution}
                </h2>
                {c.mine && (
                  <button
                    className="manage"
                    disabled={busy}
                    onClick={() => show({ connection: c })}
                  >
                    Manage
                  </button>
                )}
              </div>
              <p>
                {c.mine ? 'You' : 'Partner'} ·{' '}
                {c.status === 'ready' && c.synced
                  ? 'Synced ' +
                    new Date(c.synced).toLocaleString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })
                  : c.status === 'reconnect'
                    ? 'Reconnect required'
                    : c.status === 'retry'
                      ? 'Sync delayed'
                      : 'Connecting'}
              </p>
              {c.historyStatus && c.product === 'transactions' && (
                <p>
                  {c.historyStatus === 'HISTORICAL_UPDATE_COMPLETE'
                    ? 'Available history synced'
                    : 'History still syncing'}
                </p>
              )}
              {c.accounts.map((a) => (
                <button
                  className="line accountRow"
                  key={a.id}
                  onClick={() => show({ connection: c, account: a })}
                >
                  <span>
                    {a.name}
                    <small>
                      {a.mask && '•• ' + a.mask}
                      {!a.counted && (a.duplicate ? ' · Duplicate' : ' · Excluded')}
                    </small>
                  </span>
                  <b>{display(a.current, a.currency)}</b>
                  <ChevronRight size={16} />
                </button>
              ))}
            </section>
          ))}
        {data && accounts && <PrivateEquity member={data.member} />}
        {data && accounts && <HistoryArchive member={data.member} />}
        <dialog
          ref={dialog}
          onCancel={close}
          onClick={(e) => {
            if (e.target === dialog.current) close()
          }}
          aria-label="Household details"
        >
          <div className="sheet">
            <button className="close" aria-label="Close" onClick={close}>
              <X size={18} />
            </button>
            {panel === 'connect' && (
              <>
                <h2>
                  {summary?.environment === 'sandbox' ? 'Plaid Sandbox' : 'Connect with Plaid'}
                </h2>
                <label className="basis">
                  Account type
                  <select value={product} onChange={(e) => pick(e.target.value as Product)}>
                    {Object.entries(products).map(([value, name]) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                {product === 'investments' && (
                  <label className="countLink">
                    <input
                      type="checkbox"
                      checked={includeActivity}
                      onChange={(e) => include(e.target.checked)}
                    />
                    Include investment activity{' '}
                    {summary?.environment === 'production' && '(+$0.35/month)'}
                  </label>
                )}
                <label className="countLink">
                  <input
                    type="checkbox"
                    checked={excludeNew}
                    onChange={(e) => exclude(e.target.checked)}
                  />
                  Exclude new accounts from net worth
                </label>
                {summary?.environment === 'sandbox' ? (
                  <p>
                    Test accounts only. Try First Platypus Bank with <b>user_good</b> /{' '}
                    <b>pass_good</b>.
                  </p>
                ) : (
                  <p>Shared with your household. Link joint accounts once.</p>
                )}
                {summary?.environment === 'production' && (
                  <p>
                    {
                      {
                        transactions: '$0.30',
                        investments: includeActivity ? '$0.53' : '$0.18',
                        liabilities: '$0.20',
                      }[product]
                    }{' '}
                    per connection / month
                  </p>
                )}
                <button className="primary wide" onClick={() => connect(product)}>
                  Continue
                </button>
              </>
            )}
            {connection && <h2>{account?.name || connection.institution}</h2>}
            {connection && account && (
              <>
                <div className="line">
                  Balance<b>{display(account.current, account.currency)}</b>
                </div>
                {account.available != null && (
                  <div className="line">
                    Available<b>{display(account.available, account.currency)}</b>
                  </div>
                )}
                {account.limit != null && (
                  <div className="line">
                    Limit<b>{display(account.limit, account.currency)}</b>
                  </div>
                )}
                {account.due && (
                  <div className="line">
                    Due<b>{account.due}</b>
                  </div>
                )}
                {account.payment != null && (
                  <div className="line">
                    Payment<b>{display(account.payment, account.currency)}</b>
                  </div>
                )}
                {connection.mine && !account.duplicate && account.currency === 'USD' && (
                  <button
                    className="secondary wide"
                    disabled={busy}
                    onClick={() => update('exclude')}
                  >
                    {account.excluded ? 'Include in' : 'Exclude from'} net worth
                  </button>
                )}
                {account.holdings?.map((h, i) => (
                  <div key={i} className="line">
                    <span>
                      {h.name}
                      <small>{h.quantity} units</small>
                    </span>
                    <b>{display(h.value, h.iso_currency_code ?? account.currency)}</b>
                  </div>
                ))}
                {connection.activityStatus && (
                  <>
                    {connection.activityStatus !== 'synced' && (
                      <p>
                        {connection.activityStatus === 'retry'
                          ? 'Activity delayed'
                          : 'Loading activity…'}
                      </p>
                    )}
                    <History activity key={account.id} id={connection.id} account={account.id} />
                  </>
                )}
                {connection.product === 'transactions' && (
                  <History key={account.id} id={connection.id} account={account.id} />
                )}
              </>
            )}
            {connection &&
              !account &&
              (removing ? (
                <>
                  <p>Stop syncing and remove this connection’s data for both members?</p>
                  <button
                    className="primary wide"
                    disabled={busy}
                    onClick={() => update('disconnect')}
                  >
                    Confirm disconnect
                  </button>
                </>
              ) : (
                <>
                  <button className="primary wide" disabled={busy} onClick={() => update('sync')}>
                    <RefreshCw size={15} />
                    Sync
                  </button>
                  <button
                    className="secondary wide"
                    disabled={busy}
                    onClick={() => connect(connection.product, connection.id)}
                  >
                    Reconnect
                  </button>
                  <button
                    className="wide danger"
                    disabled={busy}
                    onClick={() => show({ connection, remove: true })}
                  >
                    Disconnect
                  </button>
                </>
              ))}
            {panel && alert}
          </div>
        </dialog>
      </main>
    </>
  )
}
