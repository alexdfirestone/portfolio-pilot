// Pre-provision the private membership list without sending invitation emails.
const { CLERK_SECRET_KEY, HOUSEHOLD_OWNER_EMAIL, HOUSEHOLD_PARTNER_EMAIL, HOUSEHOLD_ORIGIN } =
  process.env
if (!CLERK_SECRET_KEY?.startsWith('sk_live_') || !HOUSEHOLD_OWNER_EMAIL || !HOUSEHOLD_ORIGIN)
  throw new Error('Configure production Clerk and Household membership first.')

async function clerk(path: string, method = 'GET', body?: object) {
  const response = await fetch('https://api.clerk.com/v1/' + path, {
    method,
    headers: { Authorization: 'Bearer ' + CLERK_SECRET_KEY, 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const data = await response.json()
  if (!response.ok)
    throw new Error('Clerk ' + method + ' failed ' + response.status + ' ' + data.errors?.[0]?.code)
  return data
}
const domains = await clerk('domains')
const primary = domains.data.find((d: { is_satellite: boolean }) => !d.is_satellite)
const host = new URL(HOUSEHOLD_ORIGIN).hostname
if (primary?.name !== host) throw new Error('Clerk domain does not match Household.')
// Verify that browsers can reach the dedicated production authentication domain.
try {
  const response = await fetch('https://clerk.' + host + '/v1/environment', {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  })
  if (response.ok) {
    const data = await response.json()
    const settings = data.user_settings
    console.log(
      'Clerk frontend reachable',
      response.status,
      'signup mode',
      settings?.sign_up?.mode,
      'TOTP',
      settings?.attributes?.authenticator_app?.enabled,
      'email codes',
      settings?.attributes?.email_address?.first_factors?.includes('email_code'),
    )
  } else console.warn('Clerk frontend status', response.status)
} catch {
  console.warn('Clerk frontend pending DNS or certificate')
}
for (const address of [HOUSEHOLD_OWNER_EMAIL, HOUSEHOLD_PARTNER_EMAIL]) {
  if (!address) continue
  const existing = await clerk('users?email_address=' + encodeURIComponent(address))
  if (existing.length === 0)
    await clerk('users', 'POST', {
      email_address: [address],
      email_address_identification_status: ['reserved'],
      skip_password_requirement: true,
    })
  console.log('Household member provisioned')
}
export {}
