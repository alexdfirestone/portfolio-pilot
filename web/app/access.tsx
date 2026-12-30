'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { Fingerprint } from 'lucide-react'
import { request } from './api'

type Status = { registered: boolean; signedIn: boolean; role?: string }
type Options = { id: string } & (
  | { register: true; options: Parameters<typeof startRegistration>[0]['optionsJSON'] }
  | { register: false; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }
)

export default function Access({
  children,
  household = false,
}: {
  children: ReactNode
  household?: boolean
}) {
  const [status, set] = useState<Status>()
  const [invite, join] = useState(false)
  const [code, change] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    if (location.hash.startsWith('#join=')) {
      change(location.hash.slice(6))
      join(true)
      history.replaceState(null, '', location.pathname)
    }
    request<Status>('auth/status')
      .then((s) => {
        if (s.role === 'partner' && !household) location.replace('/household')
        else set(s)
      })
      .catch((e) => fail(e.message))
    const expired = () => set({ registered: true, signedIn: false })
    window.addEventListener('pilot-expired', expired)
    return () => window.removeEventListener('pilot-expired', expired)
  }, [])
  async function signIn() {
    wait(true)
    fail('')
    try {
      const challenge = await request<Options>('auth/options', { code })
      const response = challenge.register
        ? await startRegistration({ optionsJSON: challenge.options })
        : await startAuthentication({ optionsJSON: challenge.options })
      await request('auth/verify', { id: challenge.id, response })
      change('')
      const status = await request<Status>('auth/status')
      if (status.role === 'partner' && !household) location.replace('/household')
      else set(status)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  if (status?.signedIn)
    return (
      <>
        {children}
        <footer className="wrap exit">
          <button
            onClick={async () => {
              await request('auth/logout', {})
              location.reload()
            }}
          >
            Sign out
          </button>
        </footer>
      </>
    )
  return (
    <main className="access">
      <div className="brand">
        <img src="/icon.svg" alt="" />
        {household ? 'Household' : 'Portfolio Pilot'}
      </div>
      {status && (
        <>
          {!status.registered && (
            <input
              type="password"
              autoComplete="off"
              aria-label="Setup code"
              placeholder="Setup code"
              value={code}
              onChange={(e) => change(e.target.value)}
            />
          )}
          <button className="primary" disabled={busy} onClick={signIn}>
            <Fingerprint size={18} />
            {invite
              ? 'Join household with passkey'
              : status.registered
                ? 'Sign in with passkey'
                : 'Create passkey'}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </main>
  )
}
