CREATE TABLE IF NOT EXISTS provincial.urgent_sale (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seller uuid NOT NULL REFERENCES membership.member(member_id),
 title text NOT NULL, spec text NOT NULL, price numeric(14,2) NOT NULL CHECK(price>0),
 qty numeric(14,2) NOT NULL CHECK(qty>0), unit text NOT NULL,
 province text NOT NULL REFERENCES registry.province(province_code), pickup text NOT NULL,
 photo bytea NOT NULL CHECK(octet_length(photo) BETWEEN 100 AND 800000),
 state text NOT NULL DEFAULT 'review' CHECK(state IN ('review','approved','checking','live','rejected','closed','sold')),
 created_at timestamptz NOT NULL DEFAULT now(), reviewed_by text, note text,
 transfer_ref text, bank_ref text UNIQUE, verified_by text, paid_at timestamptz, expires_at timestamptz,
 seller_org uuid, buyer_org uuid, buyer uuid, closed_at timestamptz,
 CHECK ((state IN ('live','closed','sold')) = (paid_at IS NOT NULL)),
 CHECK (paid_at IS NULL OR (expires_at IS NOT NULL AND bank_ref IS NOT NULL AND verified_by IS NOT NULL)),
 CHECK (state <> 'sold' OR (buyer IS NOT NULL AND buyer <> seller))
);
CREATE INDEX IF NOT EXISTS urgent_sale_public ON provincial.urgent_sale(expires_at) WHERE state='live';
CREATE INDEX IF NOT EXISTS urgent_sale_owner ON provincial.urgent_sale(seller);
CREATE TABLE IF NOT EXISTS provincial.urgent_offer (
 sale uuid NOT NULL REFERENCES provincial.urgent_sale(id), buyer uuid NOT NULL REFERENCES membership.member(member_id),
 contact text NOT NULL, terms text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(sale,buyer)
);
-- One paid ad = one ledger record. Expiry releases the reserve without a cron or a second debit.
CREATE OR REPLACE VIEW provincial.urgent_ledger AS
 SELECT id,paid_at,seller_org,buyer_org,100 AS fee,
 CASE WHEN seller_org IS NULL THEN 0 ELSE 20 END AS seller_amount,
 CASE WHEN state='sold' AND buyer_org IS NOT NULL THEN 35 ELSE 0 END AS buyer_amount,
 CASE WHEN state IN ('closed','live') AND expires_at>now() THEN 35 ELSE 0 END AS held,
 5 AS reward,5 AS marketing,
 35 + CASE WHEN seller_org IS NULL THEN 20 ELSE 0 END +
 CASE WHEN (state='sold' AND buyer_org IS NOT NULL) OR (state IN ('closed','live') AND expires_at>now()) THEN 0 ELSE 35 END AS hq
 FROM provincial.urgent_sale WHERE paid_at IS NOT NULL;
GRANT SELECT,INSERT,UPDATE ON provincial.urgent_sale, provincial.urgent_offer TO agrolink_app;
GRANT SELECT ON provincial.urgent_ledger TO agrolink_app;
