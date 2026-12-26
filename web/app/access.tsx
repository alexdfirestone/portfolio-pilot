'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { Fingerprint } from 'lucide-react'
import { request } from './api'

type Status = { registered: boolean; signedIn: boolean }
type Options = { id: string } & (
  | { register: true; options: Parameters<typeof startRegistration>[0]['optionsJSON'] }
  | { register: false; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }
)

export default function Access({ children }: { children: ReactNode }) {
  const [status, set] = useState<Status>()
  const [code, change] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    request<Status>('auth/status')
      .then(set)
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
      set({ registered: true, signedIn: true })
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
        Portfolio Pilot
      </div>
      {status && (
        <>
          {!status.registered && (
            <input
              type="password"
              autoComplete="off"
              aria-label="Setup code"
              placeholder="Private setup code"
              value={code}
              onChange={(e) => change(e.target.value)}
            />
          )}
          <button className="primary" disabled={busy} onClick={signIn}>
            <Fingerprint size={18} />
            {status.registered ? 'Sign in with passkey' : 'Create passkey'}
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
