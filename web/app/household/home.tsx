import { notFound } from 'next/navigation'
import { ClerkProvider } from '@clerk/nextjs'
import { usesClerk } from '../../../src/household/access'
import Access from '../access'
import Landscape from '../landscape'
import Accounts from '../accounts/accounts'
import ClerkAccess from './sign-in'
import '../accounts/accounts.css'
import './household.css'

export const metadata = { title: 'Household', description: 'Private finances' }
export function Household({ accounts = false }: { accounts?: boolean }) {
  if (!process.env.VERCEL && process.env.PILOT_HOSTED !== 'true') notFound()
  const body = (
    <Accounts accounts={accounts}>
      <Landscape />
    </Accounts>
  )
  return usesClerk() ? (
    <ClerkProvider>
      <ClerkAccess>{body}</ClerkAccess>
    </ClerkProvider>
  ) : (
    <Access household>{body}</Access>
  )
}
