import { Problem } from '../portfolio.ts'
import type { Member } from './plaid.ts'

export function usesClerk() {
  return process.env.HOUSEHOLD_AUTH === 'clerk'
}

export function householdMember(userId: string | null): Member {
  const { CLERK_OWNER_ID: owner, CLERK_PARTNER_ID: partner } = process.env
  if (!owner || !partner || owner === partner)
    throw new Problem(503, 'Configure two distinct household members.')
  if (!userId) throw new Problem(401, 'Sign in to Household.')
  if (userId === owner) return 'owner'
  if (userId === partner) return 'partner'
  throw new Problem(403, 'This account is not a household member.')
}
