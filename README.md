# Portfolio Pilot

A personal, buy-only TypeScript API for investing a dollar budget across nested groups of US stocks and ETFs. Both supported modes use simulated money. An optional read-only Plaid integration tracks household finances separately. There is no live trading endpoint, money movement, sell path or background deposit monitor.

## Paper trading on Vercel

Deploy the Git repository as one Next.js project with **Root Directory** set to `web`, access to source files outside that directory enabled, Node.js 24, and production branch `main`. The Next.js functions run the TypeScript broker API in process. No separate server is required. The production configuration uses PostgreSQL, an owner passkey, and a bearer-protected reconciliation schedule. Local SQLite and saved scenarios stay on the local machine.

Connect a dedicated Neon PostgreSQL database to Production. The server needs the **direct** TLS connection from `DATABASE_URL_UNPOOLED` or `POSTGRES_URL_NON_POOLING` for session advisory locks. Never point a preview deployment at the production database. Tables are initialized automatically. Keep all secrets server-side and out of source control.

| Production variable | Purpose |
| --- | --- |
| `PILOT_WEB_ORIGIN` | Exact canonical HTTPS origin with no trailing slash. Register the passkey on this domain. |
| `PILOT_SETUP_CODE` | Random first-use code. A single owner can enroll. Remove after successful registration and sign-in. |
| `CRON_SECRET` | Independent random token sent by Vercel Cron. |
| `APCA_API_KEY_ID`, `APCA_API_SECRET_KEY` | Dedicated paper account credentials. The host is fixed to Alpaca paper. |
| `PILOT_PAPER_ORDERS` | Only `true` allows new paper transfers. Preview and reconciliation work when disabled. |
| `PILOT_AGENT_TOKEN` | Optional independent planning token. Grants access to snapshots, scenario editing, account data and previews. No order submission or strategy changes. |

Generate each random value separately using `openssl rand -hex 32`. Redeploy after changing variables. The app stores hashed session identifiers for 12 hours. Secure the enrolled passkey with a trusted synced password manager. There is no self-service credential reset.

1. Create your passkey, sign out, and verify sign-in. Open **Simulate → Import** to add a snapshot in scenario format (name, rows and optional buying rules).
2. Select **Transfer**, choose account holdings or a saved snapshot, and enter an amount. Update snapshot balances manually. A fill only changes account holdings.
3. **Review** checks fractional eligibility and available cash. **Place paper orders** submits day market buys. Open orders in the same account block new transfers.
4. **Activity** shows each transfer, fractional fills, and reconciliation status.

Cron checks pending transfers every minute on weekdays from 13:00 through 21:59 UTC, covering regular US trading hours in both seasons. This schedule requires Vercel Pro. While the overview is open it also requests reconciliation every 30 seconds for pending runs. Reconciliation only looks up existing orders. If a function is interrupted, check Activity before retrying. Unsent orders are skipped, ambiguous submissions stay pending for investigation, and a mismatch blocks further transfers until reconciled. Other trades and cash activity in the same account can cause discrepancies.

To use the stdio MCP server with Vercel, set `PILOT_REMOTE_ORIGIN` to the production origin and `PILOT_AGENT_TOKEN` to the same planning token in the local MCP process. The hosted API enforces planning-only access even when local order flags are set.

For integration tests use a separate disposable PostgreSQL database with `PILOT_TEST_DATABASE_URL` set and run `npm run check`. The tests use an isolated schema and simulated fills. They require no brokerage credentials.

## Household accounts on Vercel

Open **Household** at `/household` and manage links under **Accounts**. See the [Household guide](docs/household.md) for Clerk, the data model, sample data and sync limits. The hosted app supports one owner and one partner. Both see all linked balances, transactions and holdings. Each manages their own connections. The owner alone can use the investment features. The agent token cannot read household data. The app never combines paper cash or simulated portfolios with household net worth.

1. In the [Plaid Dashboard](https://dashboard.plaid.com/), apply for Pay as you go and check the [pricing and billing terms](https://plaid.com/docs/account/billing/). Request the products you need. Complete Link setup, data transparency and institution-specific OAuth requirements. Register the exact redirect URI formed by appending `/accounts` to `PILOT_WEB_ORIGIN`.
2. Configure these server-only variables in Vercel Production and redeploy. Use a dedicated sandbox environment with test credentials for initial validation. Each environment has its own links. Changing environments does **not** disconnect or stop billing for earlier links.

| Variable | Value |
| --- | --- |
| `PLAID_ENV` | `sandbox` for testing or `production` for real US institutions |
| `PLAID_CLIENT_ID` | Plaid client ID |
| `PLAID_SECRET` | Matching environment secret, marked Sensitive |
| `PLAID_TOKEN_KEY` | Independent random 32-byte key encoded as 64 hexadecimal characters, marked Sensitive. Generate once. Replacing it makes existing tokens unreadable. |

3. In passkey mode, in **Accounts**, select **Invite** to create a private, single-use link valid for 15 minutes. Share it securely with your partner. Creating another invitation invalidates the previous one. Each person signs in with their own passkey. There is no self-service member replacement.
4. Choose **Connect**. Each new connection requests one product. Banks and cards use Transactions, brokerages use Investments, and payment details use Liabilities. A new production link can start a paid subscription. Link joint accounts once. Persistent account IDs help identify duplicates when available. Tap a balance to manually exclude it from net worth. This does not affect billing or sharing. Only USD balances with known amounts count.
5. Check the first balances against the institution. Initial transaction history may take time. **Manage → Sync** pulls the latest available data. **Reconnect** repairs the existing connection. **Disconnect** calls Plaid item removal and deletes cached data for the connection. Confirm removal in Plaid before changing secrets or retiring the deployment.

New bank and credit card connections request 730 days of Transactions history. The institution may return less. Plaid fixes this window on first activation, so reconnecting an existing Item does not extend it.

The household cron runs four times daily. It reads cached balances and syncs incremental transactions, holdings or loan details. No paid on-demand refresh endpoints are used. Tokens are encrypted with AES-256-GCM. Selected financial records are stored in PostgreSQL, so secure database access and backups accordingly.

### Origin transaction history

Use **Accounts → Origin archive → Import CSV** for an all-accounts export from Origin. Select all dates when exporting. The preview runs in your browser with a UTF-8 CSV up to 64 MiB. Check the rows and select **Save to household** to share the entire file with both passkey holders. Household storage requires PostgreSQL and `PLAID_TOKEN_KEY` and works before activating Plaid.

The server encrypts the file in chunks and verifies its digest before publishing it to the household. Identical exports appear once. Search covers every column of an open export. **Download** restores the original bytes, including any formulas or notes in the original file. Keep a separate private backup. Losing the encryption key prevents recovery.

The archive and Plaid are independent. Overlapping exports remain separate snapshots. Archive rows never enter the live feed, net worth calculation, paper account, or MCP. Never commit a real financial export to Git.

## Try a $1,000 deposit

Use Node.js 24 or newer. From the repository root run

```sh
npm ci
npm run check
npm run demo
```

The demo runs the Fastify deposit route against a new in-memory SQLite database. It ignores brokerage settings, requires no keys, prints the plan, events and fractional fills, and exits unsuccessfully if reconciliation fails. The example weights are test data.

| Demo group | Security | Effective target | First buy |
| --- | --- | ---: | ---: |
| Core | VOO | 45% | $450 |
| Core | VXUS | 15% | $150 |
| Growth | QQQ | 20% | $200 |
| Growth / Technology | MSFT | 12% | $120 |
| Growth / Technology | NVDA | 8% | $80 |

## Open the Next.js dashboard

Use Node 24.5 or newer. Run `npm start` in one terminal and `npm run web` in another. Open http://127.0.0.1:3001 in your local browser. The web server forwards only dashboard routes to the loopback API on port 3000. Set `PILOT_API_PORT` in the web process if you changed the server's `PORT`. For a production build, run `npm run build` and then `npm run web:start` in place of the web development command.

1. Check the badge. **Simulator** uses local fixtures. **Alpaca paper** submits to a real paper account.
2. Choose **Edit targets** to navigate groups, add assets and set buying rules. Finish each group, then save the top level. Each group must total 100%.
3. Choose **Transfer**, review the proposed dollar orders and confirm. The dashboard sends a fingerprint of the account, rules, budget and proposed buys. A changed plan requires another review.
4. Use **Activity** to check fills and reconciliation. Pending runs refresh automatically. If a submission was interrupted, check Activity before creating a new investment.

To use Alpaca, stop the simulator API and run `npm run paper` with the paper credentials described below. Refresh the dashboard. The API uses the Node environment proxy when configured. Never put API keys in web files or NEXT_PUBLIC variables.

## Local dashboard behind a private proxy

Keep Fastify on loopback. Only forward the dashboard. An SSH tunnel to its loopback port works without changing the defaults. For an owner-only HTTPS preview, use a gateway that authenticates the owner, preserves the request Host and Origin, and blocks direct access to the application port. Set `PILOT_WEB_ORIGIN` on the web process to the **exact** HTTPS origin without a trailing slash. Host and Origin validation alone does not authenticate anyone.

Build with `npm run check && npm run build`. For a preview on a private network behind that gateway, launch the dashboard with `node_modules/.bin/next start web -H 0.0.0.0 -p 3001`. Keep brokerage secrets on the API process only. Never expose the MCP server or the SQLite directory as public services.

Before unattended paper operation, use a persistent private data directory, one API worker per account, a process supervisor, and encrypted backups made using SQLite's backup API. Test recovery by restoring into an isolated directory with no broker credentials. After an interruption, review existing activity and reconcile open orders before creating another investment. The web process can restart independently of the API.

## Simulate a portfolio

Run `npm run web` and open [Simulate](http://127.0.0.1:3001/simulate). This page works independently of the broker API. Enter a deposit to see projected purchases. Expand a group to inspect each holding and select a row for its allocation or skip reason. Weights are percentages of the parent group. Target gap measures half the sum of absolute differences between each holding's portfolio weight and effective target, excluding cash.

* Select the scenario name to switch, duplicate, create or delete a scenario. Duplicate your starting snapshot before experimenting.
* **Edit** changes the name, groups, holdings, weights and balances. Add or remove assets, pause buys, or split weights equally. Finish each group and save at the top level. Each group needs 100% total weight. Each ticker has a single balance and can appear once in a scenario.
* **Buying rules** sets existing cash, reserve and order minimum. Only the new deposit can be invested. An order below the minimum stays in cash.

The dashboard and MCP server share `data/scenarios.sqlite`. Set `PILOT_SCENARIOS_DIR` to the same absolute directory for both to change that location. Keep the directory private. On first use only, the server loads `snapshot.json` there if present, otherwise it creates a zero-balance example. A sample file with two holdings looks like this.

```json
[
  {"name":"Core","weight":100,"holdings":[["VOO",75,"750.00"],["VXUS",25,"250.00"]]}
]
```

## Connect an MCP client

With dependencies installed, register a local stdio server from the repository root. For Codex CLI use

```sh
codex mcp add portfolio-pilot -- node "$PWD/scripts/mcp.ts"
```

For other clients, use `node` as the command and the absolute path to `scripts/mcp.ts` as its only argument. The server needs no API keys. An agent with access can read personal balances and change or delete saved scenarios. Connect only trusted clients.

| Tools | Use |
| --- | --- |
| `list_scenarios`, `get_scenario`, `copy_scenario` | Find an ID, inspect the current revision and make a working copy. |
| `create_scenario`, `replace_scenario`, `edit_slices`, `delete_scenario` | Manage scenarios and batch edits. Send the current revision on update or delete. Reload after conflicts. |
| `simulate_deposit`, `compare_buys` | Pass an ID and an amount such as `"2500.00"`. For comparison also pass `buys` keyed by ticker with USD string values. |
| `broker_status`, `broker_account`, `broker_portfolio`, `broker_summary`, `broker_preview` | Inspect the active backend and preview using its own holdings. |
| `broker_history`, `broker_run`, `broker_reconcile` | Inspect runs or refresh an existing run without resubmitting. |

Each scenario row has a path and percentage weight. A group might be `{"path":["Core"],"weight":100}`. A holding adds its balance, for example `{"path":["Core","VOO"],"weight":100,"value":"750.00"}`. Each `edit_slices` change uses a new `row` to add, an existing `path` to delete, or both to replace or move. Group changes include descendants. Only the final tree must balance.

Broker tools use the local Fastify API on port 3000 or `PILOT_API_PORT`. Two independent MCP process settings expose additional tools. Leave both unset during simulation.

* `PILOT_ENABLE_TARGET_EDITS=true` enables `broker_apply_targets` to replace active targets and rules from a reviewed scenario revision, without copying balances. It requires the expected broker mode and `approved: true`.
* `PILOT_ENABLE_PAPER_ORDERS=true` enables `broker_submit_paper` for Alpaca paper only. It requires a broker preview quote, amount, idempotency key and `approved: true`. Reuse the same key on retries.

An agent can supply the approval field itself. Use client-side confirmation for sensitive tools. Neither flag enables live trading.

## Test the persistent API

Run `npm start` for the server or `npm run dev` for watch mode. The server listens on loopback, defaults to port 3000, and reads an optional local `.env`. It is for a single user on a trusted machine. It has no user authentication. Keep it private and run one process per database and brokerage account.

The examples below assume a fresh simulator database. In a second terminal check that health reports **simulator** before sending the deposit.

```sh
base=http://127.0.0.1:3000
curl -fsS "$base/health"
curl -fsS "$base/portfolio"
curl -fsS "$base/preview" --json '{"amount":"1000.00"}'
curl -fsS "$base/deposits" -H 'Idempotency-Key: milestone-001' --json '{"amount":"1000.00"}'
curl -fsS "$base/runs"
curl -fsS "$base/summary"
```

Use the same key when retrying the same deposit. Reusing it for another amount returns 409. Each new key represents a new budget. An active request can return 409 to a concurrent caller. Retry with the original key once the first request finishes.

Now double the price of VOO and preview another $100.

```sh
curl -fsS "$base/prices/VOO" -X PUT --json '{"price":"1046.90"}'
curl -fsS "$base/summary"
curl -fsS "$base/preview" --json '{"amount":"100.00"}'
```

The original fills remain unchanged. The $450 unrealized gain makes Core overweight. The preview sends $50 to QQQ, $30 to MSFT and $20 to NVDA. To start a separate scenario, set `DATABASE_PATH` to a new file or use `DATABASE_PATH=:memory: npm start` for temporary storage.

## Set your rules

Replace the entire strategy with `PUT /portfolio`. Saving a strategy never trades. Each set of siblings must total 100%, with positive weights to two decimal places. A ticker can appear in different groups. In the simulator, add missing quotes first with `PUT /prices/:symbol`.

```sh
curl -fsS "$base/portfolio" -X PUT --json '{
  "name": "My portfolio",
  "reserve": "25.00",
  "minimumOrder": "1.00",
  "paused": [],
  "children": [
    {"name":"Core","weight":80,"children":[
      {"symbol":"VTI","weight":75},
      {"symbol":"VXUS","weight":25}
    ]},
    {"symbol":"BND","weight":20}
  ]
}'
```

* Supply dollar inputs as decimal strings. Planning uses integer cents and Decimal.js. The budget cannot exceed the new contribution or the cash above the account reserve.
* The engine values only targeted positions. Other holdings appear in `excluded` and remain untouched. It assigns shared holdings to their groups in proportion to effective target weights.
* Each group divides its budget among eligible children in proportion to their positive shortfalls against the post-investment target. Larger fractional remainders receive leftover cents first, with ties resolved in portfolio order. An overweight group gets no new cash even if a child is underweight.
* The plan combines repeated tickers before applying the minimum order. Paused holdings still count toward current weights. Small or unallocatable amounts stay in cash. The next contribution does not sweep previously unused cash.
* The plan's `breakdown` shows allocations before minimums. The `assets` list shows the final buys. `unallocated` includes `reserved`. Previewing never credits funds or submits orders. A deposit recalculates against the latest holdings and rules.

## API reference

| Method and route | Behavior |
| --- | --- |
| GET /health | Mode, funding mechanism, pending and review run IDs. Does not query Alpaca. |
| GET /account | Broker cash, positions and account restrictions. |
| GET /summary | Targeted holdings, cost basis, unrealized gains and drift in percentage points. Cash is separate. |
| GET, PUT /portfolio | Read or replace the single active portfolio. |
| GET /prices, PUT /prices/:symbol | Simulator quotes only. Modifications persist locally. |
| POST /preview | Validate and calculate a plan for an amount. |
| POST /deposits | Apply a budget and immediately submit paper buys. Requires Idempotency-Key. |
| GET /runs?limit=20&offset=0 | History, newest first. |
| GET /runs/:id | Frozen plan and rules, account snapshots, orders, fills, events and reconciliation. |
| POST /runs/:id/reconcile | Recheck broker state with a JSON body of `{}`. Never resubmits orders. |

## Alpaca paper setup

1. Create a separate [Alpaca paper account](https://docs.alpaca.markets/docs/paper-trading) with available USD paper cash. Use only long US stocks and ETFs. Avoid other trading activity in that account during a run.
2. Set `BROKER=alpaca-paper`, `APCA_API_KEY_ID` and `APCA_API_SECRET_KEY` using private environment settings or an ignored local `.env`. Use paper keys only. Restart the server.
3. Check `GET /health`, then `GET /account` to verify authentication. Set your portfolio and use `POST /preview` before sending any budget. The example portfolio is the initial default for both modes.
4. `POST /deposits` earmarks existing paper cash and submits [fractional day market buys](https://docs.alpaca.markets/docs/fractional-trading) to the fixed host `paper-api.alpaca.markets`. It cannot add cash to Alpaca. It checks cash instead of margin buying power, rejects existing open orders, and checks tradability and fractional eligibility before sending the batch. Orders outside regular hours may wait for the next session.

The server keeps independent databases at `data/simulator.sqlite` and `data/alpaca-paper.sqlite` by default. Each binds to one account. Paper keys stay outside SQLite. Real ACH initiation and automatic funding are outside this milestone.

## Reconciliation and recovery

A 202 response means the run is pending. Poll the URL in the Location header. A 200 response can include a partial, rejected or held outcome, so inspect the run status.

The service journals the deposit and planned orders together. It records a unique client ID before each submission. Every 15 seconds the worker looks up outstanding orders by that ID, including after restart. An interrupted batch skips orders that never reached the sending checkpoint. Unknown submissions remain pending until confirmed. If the broker never received a request, inspect its client ID with Alpaca before taking further action. There is no automatic retry of an ambiguous buy.

A completed run has matching filled quantities and cash. Held means there were no qualifying buys. Partial and failed runs retain unspent cash. A mismatch sets the run to review and blocks further deposits. Inspect the discrepancies and use the reconcile route once positions and balances have updated. Runs are independent orders, so an individual rejection does not undo other fills.

## Development

* `src/allocation.ts` contains the pure group allocation calculation.
* `src/adapters/` contains brokerage, funding and market data contracts plus the two implementations.
* `src/service.ts`, `src/run.ts` and `src/store.ts` coordinate order submission, reconciliation and persistence.
* `src/app.ts` defines the HTTP API. `src/server.ts` selects a paper mode and starts the worker.
* `npm run build` emits the API under `dist/` and the Next.js build under `web/.next/`. `npm test` uses Node's test runner with isolated SQLite databases and mocked Alpaca responses. No test depends on credentials or market hours.
