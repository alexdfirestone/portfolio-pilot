'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Plus, X, UserPlus, RefreshCw, Landmark, LockKeyhole } from 'lucide-react'
import type { Overview } from '../../../src/household/store'
import type { Transaction, Product } from '../../../src/household/plaid'
import { request, money } from '../api'
import dynamic from 'next/dynamic'
import { link } from './link'

const HistoryArchive = dynamic(() => import('./history'))

type Data = ({ environment: null; member: 'owner' | 'partner' } | Overview) & { joined: boolean }
type Connection = Overview['links'][number]
type Row = Connection['accounts'][number]
type Panel = 'connect' | 'invite' | { connection: Connection; account?: Row; remove?: boolean }
const products: Record<Product, string> = {
  transactions: 'Bank & credit cards',
  investments: 'Investments',
  liabilities: 'Loans & payment details',
}
const display = (value: number | null, currency: string | null) =>
  value === null
    ? '—'
    : currency === 'USD'
      ? money(value)
      : value.toLocaleString('en-US') + ' ' + (currency ?? '')
function History({ id, account }: { id: string; account: string }) {
  const [rows, set] = useState<Transaction[]>([])
  const [error, fail] = useState('')
  const [more, next] = useState(false)
  async function load(offset: number) {
    next(false)
    try {
      const page = await request<Transaction[]>('household/transactions', { id, account, offset })
      set((list) => (offset ? [...list, ...page] : page))
      next(page.length === 50)
    } catch (e) {
      fail((e as Error).message)
    }
  }
  useEffect(() => {
    void load(0)
  }, [id, account])
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {rows.map((tx) => (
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
      ))}
      {more && (
        <button className="secondary wide" onClick={() => void load(rows.length)}>
          More
        </button>
      )}
    </>
  )
}

export default function Accounts({ children }: { children: ReactNode }) {
  const [data, set] = useState<Data>()
  const [panel, show] = useState<Panel | null>(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [invite, share] = useState('')
  const [product, pick] = useState<Product>('transactions')
  const dialog = useRef<HTMLDialogElement>(null)
  const init = useRef(false)
  const summary = data?.environment ? data : null
  const owner = data?.member === 'owner'
  const connection = panel && typeof panel === 'object' ? panel.connection : null
  const account = panel && typeof panel === 'object' ? panel.account : null
  const removing = panel && typeof panel === 'object' && panel.remove
  const close = () => {
    show(null)
    fail('')
    share('')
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
      await link(summary.member, { product, id })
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
      <header>
        <div className="wrap">
          <a className="brand" href={owner ? '/' : '/accounts'}>
            <img src="/icon.svg" alt="" />
            Portfolio Pilot
          </a>
          {owner && (
            <nav>
              <a href="/">Overview</a>
              <a href="/simulate">Simulate</a>
              <a href="/#activity">Activity</a>
              <a href="/accounts" aria-current="page">
                Accounts
              </a>
            </nav>
          )}
          <span className="houseTag">
            <LockKeyhole size={14} />
            {summary?.environment === 'sandbox' ? 'Sandbox' : 'Read only'}
          </span>
        </div>
      </header>
      <main className="wrap household">
        <section className="hero">
          {children}
          <div className="heroContent">
            <div className="valueLabel">Household net worth</div>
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
              <button
                className="primary"
                disabled={busy || !summary}
                onClick={() => show('connect')}
              >
                <Plus size={17} />
                Connect
              </button>
              {owner && !data.joined && (
                <button className="secondary" disabled={busy} onClick={() => show('invite')}>
                  <UserPlus size={16} />
                  Invite
                </button>
              )}
            </div>
          </div>
        </section>
        {!panel && alert}
        {!panel && busy && <p className="houseStatus">Loading…</p>}
        {data && !summary && <p className="houseStatus">Plaid isn’t configured.</p>}
        {summary?.links.map((c) => (
          <section key={c.id} className="institution">
            <div className="spread">
              <h2>
                <Landmark size={19} />
                {c.institution}
              </h2>
              {c.mine && (
                <button className="manage" disabled={busy} onClick={() => show({ connection: c })}>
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
        {data && <HistoryArchive member={data.member} />}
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
            {panel === 'invite' && (
              <>
                <h2>Invite partner</h2>
                <p>Both members can see all linked accounts and transactions.</p>
                {invite ? (
                  <>
                    <input
                      className="invite"
                      aria-label="Invitation link"
                      value={invite}
                      readOnly
                      onFocus={(e) => e.target.select()}
                    />
                    <p>One use · 15 minutes</p>
                  </>
                ) : (
                  <button
                    className="primary wide"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const { code } = await request<{ code: string }>('household/invite', {})
                        share(location.origin + '/accounts#join=' + code)
                      })
                    }
                  >
                    Create private link
                  </button>
                )}
              </>
            )}
            {panel === 'connect' && (
              <>
                <h2>Connect with Plaid</h2>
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
                <p>Shared with your household. Link joint accounts once.</p>
                {summary?.environment === 'production' && (
                  <p>Paid Plaid subscription · {product}</p>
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
                    <b>{display(h.value, account.currency)}</b>
                  </div>
                ))}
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
