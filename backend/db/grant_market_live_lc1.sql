-- After grant_market_store_cs1.sql. No jobs, no checkout changes.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS market.live_show (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES market.store(org_id),
 title text NOT NULL CHECK (length(title) BETWEEN 3 AND 100),
 channel text NOT NULL CHECK(channel IN ('Facebook','YouTube')),
 url text NOT NULL CHECK(length(url)<=500),
 starts timestamptz NOT NULL, ends timestamptz NOT NULL,
 CHECK(ends>starts AND ends<=starts+interval '12 hours'),
 items text[] NOT NULL CHECK(cardinality(items) BETWEEN 1 AND 20),
 cancelled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS live_show_active ON market.live_show(ends,starts) WHERE NOT cancelled;
CREATE INDEX IF NOT EXISTS live_show_owner ON market.live_show(org_id,created_at DESC);
GRANT SELECT,INSERT,UPDATE(cancelled) ON market.live_show TO agrolink_app;
COMMIT;
