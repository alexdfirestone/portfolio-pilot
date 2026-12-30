import type { Client } from 'pg'

export async function migrate(db: Client) {
  // All schema changes commit together, even across overlapping deployments.
  await db.query(`
    BEGIN;
    SELECT pg_advisory_xact_lock(774201);

    CREATE TABLE IF NOT EXISTS household_links (
      id uuid PRIMARY KEY, environment text NOT NULL, item text NOT NULL, member text NOT NULL,
      product text NOT NULL, institution text NOT NULL, token bytea NOT NULL, cursor text,
      accounts jsonb NOT NULL DEFAULT '[]', excluded text[] NOT NULL DEFAULT '{}',
      created timestamptz NOT NULL DEFAULT now(), synced timestamptz, status text NOT NULL DEFAULT 'loading',
      UNIQUE(environment,item)
    );
    CREATE TABLE IF NOT EXISTS household_transactions (
      link uuid REFERENCES household_links(id) ON DELETE CASCADE,
      id text NOT NULL, account text NOT NULL, date date NOT NULL, entry jsonb NOT NULL,
      PRIMARY KEY(link,id)
    );
    CREATE INDEX IF NOT EXISTS household_recent ON household_transactions(link,account,date DESC);

    ALTER TABLE household_links ADD COLUMN IF NOT EXISTS institution_id text, ADD COLUMN IF NOT EXISTS history_status text,
      ADD COLUMN IF NOT EXISTS exclude_new boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS household_daily (
      link uuid REFERENCES household_links(id) ON DELETE CASCADE,
      day date NOT NULL, accounts jsonb NOT NULL, observed timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (link, day)
    );
    CREATE INDEX IF NOT EXISTS household_tx_date ON household_transactions(link,date DESC,id);

    CREATE TABLE IF NOT EXISTS household_budgets (
      environment text NOT NULL, month text NOT NULL, amount bigint NOT NULL,
      PRIMARY KEY(environment,month)
    );
CREATE TABLE IF NOT EXISTS household_equity(
    id uuid PRIMARY KEY,member text NOT NULL, payload bytea NOT NULL,created timestamptz DEFAULT now()
  );

    CREATE TABLE IF NOT EXISTS household_archives (
      id uuid PRIMARY KEY, member text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
      parts integer NOT NULL, rows integer NOT NULL, digest text NOT NULL, complete boolean NOT NULL DEFAULT false
    );
    CREATE UNIQUE INDEX IF NOT EXISTS household_export_digest ON household_archives(digest) WHERE complete;
    CREATE TABLE IF NOT EXISTS household_archive_parts (
      archive uuid REFERENCES household_archives(id) ON DELETE CASCADE,
      ordinal integer NOT NULL, payload bytea NOT NULL, PRIMARY KEY(archive,ordinal)
    );
    CREATE TABLE IF NOT EXISTS household_inbox (
      link uuid PRIMARY KEY REFERENCES household_links(id) ON DELETE CASCADE,
      revision uuid NOT NULL, received timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE household_links ADD COLUMN IF NOT EXISTS activity_status text;
    CREATE TABLE IF NOT EXISTS household_investments (
      link uuid REFERENCES household_links(id) ON DELETE CASCADE,
      id text NOT NULL, account text NOT NULL, date date NOT NULL, entry jsonb NOT NULL,
      PRIMARY KEY(link,id)
    );
    CREATE INDEX IF NOT EXISTS household_investment_dates ON household_investments(link,account,date DESC,id);
    CREATE TABLE IF NOT EXISTS household_passkeys(
      clerk_user text PRIMARY KEY, id text UNIQUE NOT NULL, public_key bytea NOT NULL, counter bigint NOT NULL,
      session_hash bytea, verified_until timestamptz
    );
    CREATE TABLE IF NOT EXISTS household_challenges(
      id uuid PRIMARY KEY, clerk_user text NOT NULL, session_hash bytea NOT NULL,
      registration boolean NOT NULL, challenge text NOT NULL, expires timestamptz NOT NULL DEFAULT now()+interval '5 minutes'
    );
    COMMIT;
  `)
}
