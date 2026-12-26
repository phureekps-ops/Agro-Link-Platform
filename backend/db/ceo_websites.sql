-- Independent editorial lifecycle for each territory. The province landing page stays intact.
CREATE TABLE IF NOT EXISTS provincial.ceo_page (
  territory_id uuid PRIMARY KEY REFERENCES provincial.territory(territory_id),
  draft jsonb NOT NULL DEFAULT '{}'::jsonb,
  published jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','published','rejected')),
  edited_by text, submitted_at timestamptz, reviewed_by text, reviewed_at timestamptz,
  review_note text CHECK (char_length(review_note) <= 500),
  published_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON provincial.ceo_page TO agrolink_app;
