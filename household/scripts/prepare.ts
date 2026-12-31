// Never migrate a production database or provision users from a branch preview.
if (process.env.VERCEL_ENV === 'production') {
  await import('./migrate.ts')
  await import('./members.ts')
  if (process.env.HOUSEHOLD_SEED_SANDBOX === '1') await import('./seed-plaid.ts')
}
export {}
