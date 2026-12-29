-- Additive installation, independent of the Forwarder RFQ switches.
CREATE TABLE IF NOT EXISTS multimodal.carrier_profile (
 org_id uuid NOT NULL REFERENCES identity.organization(org_id),
 mode text NOT NULL CHECK(mode IN ('rail','ocean','air')),
 reference text NOT NULL CHECK(length(reference) BETWEEN 3 AND 140),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','suspended')),
 reviewed_by text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,mode)
);
CREATE TABLE IF NOT EXISTS multimodal.carrier_trip (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL, mode text NOT NULL,
 origin_country text NOT NULL, dest_country text NOT NULL, code text NOT NULL, origin text NOT NULL, destination text NOT NULL,
 departure timestamptz NOT NULL, arrival timestamptz NOT NULL,
 unit text NOT NULL CHECK(unit IN ('kg','ton','wagon','20ft','40ft')),
 price numeric(14,2) NOT NULL CHECK(price>0),
 capacity integer NOT NULL CHECK(capacity>0), closed boolean NOT NULL DEFAULT false,
 FOREIGN KEY(org_id,mode) REFERENCES multimodal.carrier_profile(org_id,mode),
 UNIQUE(org_id,mode,code,departure), CHECK(arrival>departure)
);
CREATE INDEX IF NOT EXISTS carrier_trip_search ON multimodal.carrier_trip(mode,departure);
CREATE TABLE IF NOT EXISTS multimodal.carrier_request (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 trip_id uuid NOT NULL REFERENCES multimodal.carrier_trip(id),
 agent uuid REFERENCES identity.organization(org_id), submitted_at timestamptz,
 customer uuid NOT NULL REFERENCES identity.organization(org_id),
 qty integer NOT NULL CHECK(qty>0), cargo text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('delegated','pending','confirmed','declined','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS carrier_one_request ON multimodal.carrier_request(trip_id,customer) WHERE state IN ('delegated','pending','confirmed');
GRANT SELECT, INSERT, UPDATE ON multimodal.carrier_profile,multimodal.carrier_trip,multimodal.carrier_request TO agrolink_app;
