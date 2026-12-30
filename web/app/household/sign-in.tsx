'use client'
import { SignIn, SignOutButton, useAuth } from '@clerk/nextjs'
import { useEffect, type ReactNode } from 'react'

export default function ClerkAccess({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId } = useAuth()
  useEffect(() => {
    const expired = () => location.reload()
    window.addEventListener('pilot-expired', expired)
    return () => window.removeEventListener('pilot-expired', expired)
  }, [])
  if (!isLoaded) return null
  if (!isSignedIn)
    return (
      <main className="access">
        <div className="brand">Household</div>
        <SignIn routing="hash" withSignUp={false} fallbackRedirectUrl="/household" />
      </main>
    )
  return (
    <div key={userId}>
      {children}
      <footer className="wrap exit">
        <SignOutButton redirectUrl="/household">
          <button>Sign out</button>
        </SignOutButton>
      </footer>
    </div>
  )
}
