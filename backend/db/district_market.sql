CREATE TABLE IF NOT EXISTS provincial.district_market (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 territory_id uuid NOT NULL REFERENCES provincial.territory(territory_id),
 owner_id uuid NOT NULL REFERENCES identity.organization(org_id),
 district text NOT NULL CHECK(district ~ '^TH-[0-9]{2}-[0-9]{2}$'),
 state text NOT NULL CHECK(state IN ('recruiting','live','paused')),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(territory_id,owner_id,district)
);
CREATE INDEX IF NOT EXISTS district_market_lookup ON provincial.district_market(district,state);
CREATE TABLE IF NOT EXISTS provincial.district_participant (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 market_id uuid NOT NULL REFERENCES provincial.district_market(id),
 org_id uuid NOT NULL REFERENCES identity.organization(org_id),
 kind text NOT NULL CHECK(kind IN ('shop','driver')),
 resource uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','approved','declined','withdrawn')),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(market_id,org_id,kind,resource)
);
CREATE INDEX IF NOT EXISTS district_participant_owner ON provincial.district_participant(org_id);
GRANT SELECT,INSERT,UPDATE ON provincial.district_market, provincial.district_participant TO agrolink_app;
