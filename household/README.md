# Household

A private Next.js app for balances, investments, activity and budgets. Vercel builds `household/` from this repository as a standalone Node 24 project. The paper trading app, passkeys, broker credentials, MCP and database remain separate.

## Deployment

Use a dedicated Neon project in the US, a production Clerk instance for the custom domain and the following production-only environment variables. Leave previews without production keys. Deployments run an idempotent schema migration and provision named Clerk members without sending invitations.

| Variable                                                | Purpose                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `HOUSEHOLD_ORIGIN`                                      | Canonical HTTPS origin with no trailing slash                                                                       |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk production integration                                                                                        |
| `HOUSEHOLD_OWNER_EMAIL`                                 | Only this verified primary email may access owner data                                                              |
| `HOUSEHOLD_PARTNER_EMAIL`                               | Optional second address. Setting it and redeploying shares all household records with that member                   |
| `DATABASE_URL_UNPOOLED`                                 | Direct PostgreSQL connection for per-Item session locks                                                             |
| `CRON_SECRET`                                           | Independent random server-only value, at least 32 characters                                                        |
| `PLAID_TOKEN_KEY`                                       | Stable 32-byte encryption key encoded as 64 hex characters                                                          |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`          | Use the Sandbox secret and `sandbox` during review. Set matching credentials with `production` only after approval. |

There is no sign-up page. Use Clerk restricted mode to prevent registration through other Clerk surfaces. The API always checks membership independently. Linking and repairing institutions require a second factor. When Clerk has not verified one, the first connection prompts for a Household passkey. Further Link sessions require the same passkey. The check is bound to the Clerk user, session and domain, expires after 30 minutes and cannot log anyone in on its own. Never reuse a member role for a different person without reviewing existing data. Use the root page for the budget and `/accounts` for private equity and CSV archives even before Plaid is active.

## Plaid Sandbox

Register the app’s `/accounts` redirect in Plaid. The hosted app uses the same Clerk membership and a separate `household_sandbox` database on the Household PostgreSQL server when `PLAID_ENV=sandbox`. The first build creates that database using the direct connection. Test budgets, CSVs, equity and passkey registrations stay there. Use only fictional information. Previews do not run migrations.

To load the sample, set `HOUSEHOLD_SEED_SANDBOX=1` for one production build and then remove the variable. The importer requires Sandbox credentials and checks the database name before creating test Items. It uses [Plaid custom users](https://plaid.com/docs/sandbox/user-custom/), skips existing institution labels, and runs the app’s normal exchange and sync. Re-running the importer will restore disconnected sample institutions. The six labels represent separate Items at First Platypus Bank. Payment details mirror one card and start excluded. The employee stock plan and two manual grants also start outside net worth. Transactions have synthetic history. Daily snapshots begin on first sync.

To test interactive Link separately, open Accounts → Connect, verify your passkey, choose First Platypus Bank and enter `user_good` / `pass_good`. This adds Plaid’s default test accounts. Use Manage → Disconnect to remove the extra Item.

Before going live, disconnect Sandbox Items, remove the seed flag, replace the Sandbox secret, set `PLAID_ENV=production` and redeploy. The app will use the original database. Sandbox records do not carry over. A new passkey enrollment may be required.

## Local verification

From this directory run `npm ci`, then `HOUSEHOLD_TEST_DATABASE_URL=... npm run check` against a disposable local PostgreSQL database. Tests use temporary schemas. Run `npm run build` for the production bundle. For a development instance supply a fresh encryption key, development Clerk keys, member email and `HOUSEHOLD_ORIGIN=http://localhost:3002`. With a separate direct database URL exported, run `npm run migrate` then `npm run dev`.

## Data stored today

| Record                  | Keys and behavior                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connection              | `household_links` maps an environment and Plaid Item to the member who consented. Each Item has one requested product, encrypted token, cursor, status, history readiness and last successful sync.                                                                                                                                                                            |
| Accounts and balances   | Current account metadata, type, subtype, mask, currency, balance, available amount and limit live under the connection. Cached balances reflect the institution's last successful update. Credit and loan balances reduce net worth. Null and non-USD balances stay out of USD totals.                                                                                         |
| Transactions            | `household_transactions` uses the connection and transaction ID. Preserve Plaid's amount sign, pending state, posted and authorization dates, pending reference, merchant identifiers and category. Corrections replace the existing row. Removals leave the active set.                                                                                                       |
| Securities and holdings | Positions carry the Plaid security ID, available identifiers, quantity, cost basis, institution price, price date, currency and reported value. A holding explains an account balance. Adding it again would double count the account.                                                                                                                                         |
| Investment activity     | Opt in separately when linking a brokerage. Calling [investment transactions](https://plaid.com/docs/account/billing/) adds the activity subscription to holdings. The app requests up to two years before linking, keeps older rows, upserts activity and preserves cancellation references. Reconcile claims against statements. Activity never counts as everyday spending. |
| Snapshots               | `household_daily` keeps the last successful account and position observations per connection per UTC day. As-of views use each remaining connection's last observation on or before that date and today's exclusion choices. Missing days can mean stale data. Disconnect removes the associated snapshots and transactions.                                                   |
| Liabilities             | Optional Liabilities connections include payment amounts and due dates where available. Transactions is enough for ordinary card spending.                                                                                                                                                                                                                                     |
| Budget                  | `household_budgets` stores a shared USD limit per month and environment. Spending includes posted USD transactions outside income, transfers and loan payments. Refunds offset the category. Real classifications can be imperfect.                                                                                                                                            |
| Private equity          | `household_equity` stores dated, encrypted manual values outside net worth. Add a new row to preserve each valuation. Editing replaces a single valuation. Both members can view, only the author can change it.                                                                                                                                                               |
| Origin                  | The encrypted export is a separate searchable archive, visible to both members. It does not fill missing Plaid rows or affect spending.                                                                                                                                                                                                                                        |

The application encrypts access tokens, equity entries and CSV payloads with AES-256-GCM. Normalized transaction and balance fields are queryable in PostgreSQL. Confirm provider encryption, backups, database access and retention before production. Keep the token key stable and backed up privately.

## Connection runbook

1. Add the exact HTTPS origin plus `/accounts` as an allowed Plaid redirect. Check the exact login portal in [institution coverage](https://plaid.com/docs/institutions/). Recheck production availability and product eligibility through [institution search](https://plaid.com/docs/api/institutions/) or Link. Complete [OAuth registration](https://plaid.com/docs/link/oauth/) and any plan-specific requests. Fidelity requires a manual access request for Pay As You Go.
2. Start with one checking login and one card. Select all desired accounts under the same login when offered. Each adult links their own accounts. Link joint accounts once. Persistent IDs help with some depository duplicates. A mask alone cannot prove identity. Net worth exclusion does not exclude spending or stop billing.
3. Request [730 days at first Link](https://plaid.com/docs/api/link/). Run [Transactions Sync](https://plaid.com/docs/api/products/transactions/) immediately. Page from the saved cursor and write the entire change set with its final cursor in one transaction. A failed batch leaves its original cursor for retry. A successful first call can be empty while history loads. [Pending and posted records](https://plaid.com/docs/transactions/transactions-data/) may have different IDs.
4. Compare earliest available date, statement totals, purchases, refunds, card payments, joint account duplicates and available balances with the source. Check [investment holdings](https://plaid.com/docs/investments/) against a statement, especially plan funds and employer awards. Verify positions as well as balances. Keep employer equity excluded when awards overlap another source.
5. Repair expired consent using [Link update mode](https://plaid.com/docs/link/update-mode/). Disconnect calls [Item removal](https://plaid.com/docs/api/items/) and purges connection data. Export anything needed independently before removal.

## Sync

New HTTPS links register `/api/plaid/webhook`. The server [verifies Plaid signatures](https://plaid.com/docs/api/webhooks/webhook-verification/), timestamp and body digest before queuing a refresh for a known Item. Acknowledged work survives a failed function. Manual sync and four daily scheduled runs use the same lock and cursor. Each successful sync consumes only the revision it processed. The app checks institution ID, product, account name, type and mask before exchange. Review ambiguous matches manually.

## Next work before relying on analysis

- Separate the household account identity from provider IDs, model individual versus joint ownership. Preserve user edits separately from provider corrections.
- Normalize earlier statement or Origin rows only after mapping accounts and signs. Track source file, original row and coverage period. Review overlapping ranges and ambiguous matches before counting them. Treat bank-to-wallet transfers and credit card payments as internal flows. A closed account's prior activity may require an export.

## Isolated local sample

Set `DATABASE_URL_UNPOOLED` to a new PostgreSQL database named `household_demo_<suffix>` on `127.0.0.1`, set `PLAID_ENV=sandbox` and run `node scripts/seed-household.ts`. Set local placeholder values for the client ID and secret and a new random token key, then run the hosted app locally with a setup code and localhost origin. The fixture uses synthetic balances, positions, budget and transactions. Its connections cannot be synced. Never point it at personal data.
