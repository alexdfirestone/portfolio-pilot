import { Problem } from '../money.ts'
import type { Member } from './plaid.ts'

export type Identity = {
  userId: string
  sessionId: string
  email: string
  verified: boolean
  secondFactor: boolean
}
export function householdMember(identity: Identity | null): Member {
  if (!identity) throw new Problem(401, 'Sign in to Household.')
  const owner = process.env.HOUSEHOLD_OWNER_EMAIL?.trim().toLowerCase()
  const partner = process.env.HOUSEHOLD_PARTNER_EMAIL?.trim().toLowerCase()
  if (!owner || owner === partner) throw new Problem(503, 'Household access is not configured.')
  const email = identity.email.trim().toLowerCase()
  if (identity.verified && email) {
    if (email === owner) return 'owner'
    if (email === partner) return 'partner'
  }
  throw new Problem(403, 'This account is not a household member.')
}
