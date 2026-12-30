# Household

Open `/household` for the shared budget, income, spending, transactions and dated positions. Use `/accounts` for Plaid Link, connection management, private valuations and encrypted CSV archives. Both pages share the same PostgreSQL data and access rules. No Plaid data is used for trading or exposed to the agent token.

## Two members

By default the existing private passkeys protect both pages. To give Household its own identity provider, create a Clerk application, restrict sign-ups to invitations, enable MFA, add exactly two users and set the following on the deployment. Redeploy after setting the public key. Keep preview keys and databases separate.

| Variable | Purpose |
| --- | --- |
| `HOUSEHOLD_AUTH` | Set to `clerk` for the household routes only |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk's public key for this app |
| `CLERK_SECRET_KEY` | Server-only secret for the same Clerk instance |
| `CLERK_OWNER_ID`, `CLERK_PARTNER_ID` | Two distinct Clerk user IDs from the dashboard |

A signed Clerk session must match one of those IDs before the server returns household data. Keep the owner and partner assignments stable. Changing either ID grants that person the mapped member's existing access, including shared history. Paper investing still requires the owner's original passkey. Test both members, a signed-out browser and an unrelated Clerk user against the deployed household API before linking real institutions.

## Data stored today

| Record | Keys and behavior |
| --- | --- |
| Connection | `pilot_links` maps an environment and Plaid Item to the member who consented. Each Item has one requested product, encrypted token, cursor, status, history readiness and last successful sync. |
| Accounts and balances | Current account metadata, type, subtype, mask, currency, balance, available amount and limit live under the connection. Cached balances reflect the institution's last successful update. Credit and loan balances reduce net worth. Null and non-USD balances stay out of USD totals. |
| Transactions | `pilot_transactions` uses the connection and transaction ID. Preserve Plaid's amount sign, pending state, posted and authorization dates, pending reference, merchant identifiers and category. Corrections replace the existing row. Removals leave the active set. |
| Securities and holdings | Positions carry the Plaid security ID, available identifiers, quantity, cost basis, institution price, price date, currency and reported value. A holding explains an account balance. Adding it again would double count the account. |
| Snapshots | `household_daily` keeps the last successful account and position observations per connection per UTC day. As-of views use each remaining connection's last observation on or before that date and today's exclusion choices. Missing days can mean stale data. Disconnect removes the associated snapshots and transactions. |
| Liabilities | Optional Liabilities connections include payment amounts and due dates where available. Transactions is enough for ordinary card spending. |
| Budget | `household_budgets` stores a shared USD limit per month and environment. Spending includes posted USD transactions outside income, transfers and loan payments. Refunds offset the category. Real classifications can be imperfect. |
| Private equity | `household_equity` stores dated, encrypted manual values outside net worth. Add a new row to preserve each valuation. Editing replaces a single valuation. Both members can view, only the author can change it. |
| Origin | The encrypted export is a separate searchable archive, visible to both members. It does not fill missing Plaid rows or affect spending. |

The application encrypts access tokens, equity entries and CSV payloads with AES-256-GCM. Normalized transaction and balance fields are queryable in PostgreSQL. Confirm provider encryption, backups, database access and retention before production. Keep the token key stable and backed up privately.

## Connection runbook

1. Check the exact login portal in [institution coverage](https://plaid.com/docs/institutions/). Recheck production availability and product eligibility through [institution search](https://plaid.com/docs/api/institutions/) or Link. Complete [OAuth registration](https://plaid.com/docs/link/oauth/) and any plan-specific requests. Fidelity requires a manual access request for Pay As You Go.
2. Start with one checking login and one card. Select all desired accounts under the same login when offered. Each adult links their own accounts. Link joint accounts once. Persistent IDs help with some depository duplicates. A mask alone cannot prove identity. Net worth exclusion does not exclude spending or stop billing.
3. Request [730 days at first Link](https://plaid.com/docs/api/link/). Run [Transactions Sync](https://plaid.com/docs/api/products/transactions/) immediately. Page from the saved cursor and write the entire change set with its final cursor in one transaction. A failed batch leaves its original cursor for retry. A successful first call can be empty while history loads. [Pending and posted records](https://plaid.com/docs/transactions/transactions-data/) may have different IDs.
4. Compare earliest available date, statement totals, purchases, refunds, card payments, joint account duplicates and available balances with the source. Check [investment holdings](https://plaid.com/docs/investments/) against a statement, especially plan funds and employer awards. Verify positions as well as balances. Keep employer equity excluded when awards overlap another source.
5. Repair expired consent using [Link update mode](https://plaid.com/docs/link/update-mode/). Disconnect calls [Item removal](https://plaid.com/docs/api/items/) and purges connection data. Export anything needed independently before removal.

## Next work before relying on analysis

- Add a durable inbox for [verified webhooks](https://plaid.com/docs/api/webhooks/webhook-verification/). Verify signature, freshness and raw-body digest. Acknowledge after recording work, coalesce duplicate deliveries per Item, and consume [SYNC_UPDATES_AVAILABLE](https://plaid.com/docs/transactions/webhooks/) with the existing cursor. Keep scheduled sync as recovery. Today the app uses manual sync and four scheduled runs daily.
- Separate the household account identity from provider IDs, review plausible duplicates before token exchange and model individual versus joint ownership. Preserve user edits separately from provider corrections.
- Add a separate investment activity ledger only after opting into [the additional subscription](https://plaid.com/docs/account/billing/). Fetch up to 24 months using date ranges and offset pagination, handle staged history, cancellations and updates, and reconcile buys, sales, fees and dividends against holdings. A holdings snapshot cannot reconstruct trade history.
- Normalize earlier statement or Origin rows only after mapping accounts and signs. Track source file, original row and coverage period. Review overlapping ranges and ambiguous matches before counting them. Treat bank-to-wallet transfers and credit card payments as internal flows. A closed account's prior activity may require an export.

## Isolated local sample

Set `DATABASE_URL_UNPOOLED` to a new PostgreSQL database named `household_demo_<suffix>` on `127.0.0.1`, set `PLAID_ENV=sandbox` and run `node scripts/seed-household.ts`. Set local placeholder values for the client ID and secret and a new random token key, then run the hosted app locally with a setup code and localhost origin. The fixture uses synthetic balances, positions, budget and transactions. Its connections cannot be synced. Never point it at personal data.
