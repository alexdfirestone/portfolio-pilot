import { ClerkProvider } from '@clerk/nextjs'
import { configured } from '../../src/clerk'
import Landscape from '../landscape'
import Accounts from '../accounts/accounts'
import ClerkAccess, { Welcome } from './sign-in'
import '../accounts/accounts.css'
import './household.css'

export const metadata = { title: 'Household', description: 'Private finances' }
export function Household({ accounts = false }: { accounts?: boolean }) {
  if (!configured()) return <Welcome />
  return (
    <ClerkProvider
      appearance={{
        variables: {
          colorPrimary: '#096551',
          borderRadius: '12px',
          fontFamily: 'Inter Variable, sans-serif',
        },
      }}
    >
      <ClerkAccess>
        <Accounts accounts={accounts}>
          <Landscape />
        </Accounts>
      </ClerkAccess>
    </ClerkProvider>
  )
}
