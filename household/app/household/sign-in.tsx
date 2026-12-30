'use client'
import { SignInButton, UserButton, useAuth } from '@clerk/nextjs'
import { useEffect, type ReactNode } from 'react'
import { ArrowRight, LockKeyhole } from 'lucide-react'
import Landscape from '../landscape'

export function Welcome({ children }: { children?: ReactNode }) {
  return (
    <main className="welcome">
      <div className="wrap">
        <div className="brand">
          <img src="/icon.svg" alt="" />
          Household
        </div>
        <div className="welcomeBody">
          <div>
            <span className="houseTag">
              <LockKeyhole size={14} />
              Private access
            </span>
            <h1>Household</h1>
            <p>Balances, investments and spending</p>
            {children ?? <span className="houseTag">Sign-in pending</span>}
          </div>
          <Landscape />
        </div>
      </div>
    </main>
  )
}

export default function ClerkAccess({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId } = useAuth()
  useEffect(() => {
    const expired = () => location.reload()
    window.addEventListener('household-expired', expired)
    return () => window.removeEventListener('household-expired', expired)
  }, [])
  if (!isLoaded)
    return (
      <Welcome>
        <span aria-label="Loading" />
      </Welcome>
    )
  if (!isSignedIn)
    return (
      <Welcome>
        <SignInButton
          mode="modal"
          withSignUp={false}
          appearance={{ elements: { footerAction: { display: 'none' } } }}
        >
          <button className="primary">
            Sign in <ArrowRight size={16} />
          </button>
        </SignInButton>
      </Welcome>
    )
  return (
    <div key={userId}>
      {children}
      <footer className="wrap exit">
        <UserButton />
      </footer>
    </div>
  )
}
