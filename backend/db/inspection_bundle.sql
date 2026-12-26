CREATE TABLE provincial.qc_bundle (
 job uuid PRIMARY KEY REFERENCES provincial.qc_job(id),
 items jsonb NOT NULL CHECK(jsonb_typeof(items)='array' AND jsonb_array_length(items)>=2),
 loading_at timestamptz NOT NULL, quote int CHECK(quote IN (200,300)), quoted_by uuid,
 decision text CHECK(decision IN ('accepted','declined')), decided_at timestamptz,
 findings jsonb, CHECK(decision IS NULL OR quote IS NOT NULL)
);
GRANT SELECT,INSERT,UPDATE ON provincial.qc_bundle TO agrolink_app;