import { auth, currentUser } from '@clerk/nextjs/server'
import type { Identity } from './household/access'

export function configured() {
  return !!(
    process.env.HOUSEHOLD_ORIGIN &&
    process.env.CLERK_SECRET_KEY &&
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  )
}
export async function identity(): Promise<Identity | null> {
  const session = await auth()
  if (!session.userId || session.actor) return null
  const user = await currentUser()
  if (!user || user.id !== session.userId) return null
  const email = user.primaryEmailAddress
  return {
    userId: user.id,
    sessionId: session.sessionId,
    email: email?.emailAddress ?? '',
    verified: email?.verification?.status === 'verified',
    secondFactor: (session.factorVerificationAge?.[1] ?? -1) >= 0,
  }
}
