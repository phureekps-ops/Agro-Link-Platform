-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 1 (MK1) — หมวด สวิตช์ สาขา สินค้า ล็อต สต๊อก และราคาหลายขั้น — 2026-12
--   1. market.category / category_schema   หมวดและแบบฟอร์มสินค้าแบบมีรุ่น (ร่าง → ใช้งาน → เลิกใช้) เพิ่มหมวดได้จากหน้าผู้ดูแล
--   2. market.switch                        เปิด/ปิดรายหมวด · จังหวัด · สาขา — ไม่มีแถว = ปิด (ค่าเริ่มต้นปิดทั้งหมด)
--   3. market.branch / branch_staff         สาขาของผู้ขาย และพนักงานที่เห็นเฉพาะสาขาของตน (บทบาท market.*)
--   4. market.product / product_branch      สินค้า (จำรุ่นแบบฟอร์มที่ใช้กรอก) และสาขาที่ขาย
--   5. market.lot / stock_move              ล็อตและบัญชีเคลื่อนไหวสต๊อก (แก้หรือลบย้อนหลังไม่ได้)
--   6. market.price_set / price_tier        ราคาตามจำนวน แยกราคาทั่วไป · กลุ่มผู้ซื้อ · ราคาตามสัญญา มีรุ่นและวันเริ่มใช้
-- ตลาดสินค้าเดิม (marketplace.product_listing / product_order) ไม่เปลี่ยน
-- รันหลัง grant_supplier_plans.sql และ grant_fertilizer_procurement_p2.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('saas.supplier_plan') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_supplier_plans.sql ก่อน'; END IF;
  IF to_regclass('procurement.supplier_compliance_doc') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_fertilizer_procurement_p2.sql ก่อน'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE SCHEMA IF NOT EXISTS market;
GRANT USAGE ON SCHEMA market TO agrolink_app;

-- ---------------------------------------------------------------- 1. หมวดและแบบฟอร์ม
CREATE TABLE IF NOT EXISTS market.category (
  category_code  text PRIMARY KEY CHECK (category_code ~ '^[a-z][a-z0-9_]{1,39}$'),
  group_code     text NOT NULL CHECK (group_code IN ('water', 'ice', 'fresh', 'build', 'appliance', 'stay', 'rental', 'fuel', 'general')),
  name_th        text NOT NULL CHECK (char_length(name_th) BETWEEN 2 AND 80),
  description    text CHECK (description IS NULL OR char_length(description) <= 500),
  required_docs  text[] NOT NULL DEFAULT '{}' CHECK (required_docs <@ ARRAY['sales_license', 'production_license', 'import_license']),
  cargo_type     text NOT NULL DEFAULT 'other' CHECK (cargo_type IN ('chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'other')),
  sort_order     smallint NOT NULL DEFAULT 100,
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS market.category_schema (
  schema_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  revision       integer NOT NULL CHECK (revision > 0),
  fields         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(fields) = 'array'),
  units          text[] NOT NULL CHECK (cardinality(units) BETWEEN 1 AND 20),
  track_lots     boolean NOT NULL DEFAULT false,               -- ต้องระบุเลขล็อตทุกครั้งที่รับของเข้า
  track_expiry   boolean NOT NULL DEFAULT false,               -- ต้องระบุวันหมดอายุทุกล็อต
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  retired_at     timestamptz,
  UNIQUE (category_code, revision),
  CONSTRAINT schema_expiry_needs_lot CHECK (track_lots OR NOT track_expiry)
);
CREATE UNIQUE INDEX IF NOT EXISTS category_schema_published ON market.category_schema (category_code) WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS category_schema_draft ON market.category_schema (category_code) WHERE status = 'draft';
-- รุ่นที่ประกาศใช้แล้วแก้เนื้อหาไม่ได้ และเดินหน้าอย่างเดียว
CREATE OR REPLACE FUNCTION market.schema_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'schema_frozen'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.fields IS DISTINCT FROM OLD.fields OR NEW.units IS DISTINCT FROM OLD.units OR NEW.track_lots <> OLD.track_lots OR NEW.track_expiry <> OLD.track_expiry
      OR NEW.revision <> OLD.revision OR NEW.category_code <> OLD.category_code) THEN RAISE EXCEPTION 'schema_frozen'; END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status = 'published') OR (OLD.status = 'published' AND NEW.status = 'retired')) THEN RAISE EXCEPTION 'schema_status'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS schema_guard ON market.category_schema;
CREATE TRIGGER schema_guard BEFORE UPDATE OR DELETE ON market.category_schema FOR EACH ROW EXECUTE FUNCTION market.schema_guard();

-- ---------------------------------------------------------------- 2. สาขาและพนักงาน
CREATE TABLE IF NOT EXISTS market.branch (
  branch_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_code       text NOT NULL CHECK (branch_code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  name              text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  address           text NOT NULL CHECK (char_length(address) BETWEEN 2 AND 500),
  province_code     text NOT NULL CHECK (province_code ~ '^TH-[0-9]{2}$'),
  lat               numeric(8,5) NOT NULL,
  lng               numeric(8,5) NOT NULL,
  contact_name      text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_phone     text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  service_provinces text[] NOT NULL DEFAULT '{}',              -- ว่าง = เฉพาะจังหวัดของสาขา
  open_days         smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}' CHECK (open_days <@ ARRAY[0,1,2,3,4,5,6]::smallint[] AND cardinality(open_days) > 0),
  open_from         time,
  open_to           time,
  cutoff_time       time,                                      -- สั่งหลังเวลานี้นับเป็นวันถัดไป
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, branch_code),
  UNIQUE (branch_id, org_id),
  CONSTRAINT branch_hours CHECK ((open_from IS NULL) = (open_to IS NULL))
);
CREATE TABLE IF NOT EXISTS market.branch_staff (
  member_id   uuid NOT NULL REFERENCES identity.organization_member(member_id) ON DELETE CASCADE,
  branch_id   uuid NOT NULL REFERENCES market.branch(branch_id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, branch_id)
);
INSERT INTO identity.role (role_code, description) VALUES
  ('market.manager', 'ผู้จัดการสาขา — สินค้า ล็อต สต๊อก และเสนอราคาของสาขาที่ดูแล (ราคาใช้ได้เมื่อเจ้าของร้านอนุมัติ)'),
  ('market.stock',   'พนักงานสต๊อก — รับของเข้า ปรับยอด และกักล็อตของสาขาที่ดูแล'),
  ('market.viewer',  'ผู้ดูข้อมูลของสาขาที่ดูแล — ดูอย่างเดียว')
ON CONFLICT (role_code) DO NOTHING;
CREATE OR REPLACE FUNCTION identity.set_market_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('market.manager', 'market.stock', 'market.viewer', 'market.qc', 'market.desk') THEN RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของร้านค้า: %', p_role_code; END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member WHERE member_id = p_member_id) THEN RAISE EXCEPTION 'ไม่พบพนักงาน %', p_member_id; END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'market.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_market_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_market_staff_role(uuid, text) TO agrolink_app;

-- ---------------------------------------------------------------- 3. สวิตช์
CREATE TABLE IF NOT EXISTS market.switch (
  switch_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  province_code  text CHECK (province_code IS NULL OR province_code ~ '^TH-[0-9]{2}$'),
  branch_id      uuid REFERENCES market.branch(branch_id),
  enabled        boolean NOT NULL,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT switch_scope CHECK (branch_id IS NULL OR province_code IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS switch_once ON market.switch (category_code, COALESCE(province_code, ''), COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid));
-- เจาะจงกว่าชนะ: สาขา > จังหวัด > ทั้งประเทศ · ไม่มีแถว = ปิด
CREATE OR REPLACE FUNCTION market.is_open(p_category text, p_branch uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT s.enabled FROM market.switch s JOIN market.branch b ON b.branch_id = p_branch
     WHERE s.category_code = p_category AND (s.branch_id = b.branch_id OR (s.branch_id IS NULL AND (s.province_code = b.province_code OR s.province_code IS NULL)))
     ORDER BY (s.branch_id IS NOT NULL) DESC, (s.province_code IS NOT NULL) DESC LIMIT 1), false)
$$;

-- ---------------------------------------------------------------- 4. สินค้า
CREATE TABLE IF NOT EXISTS market.product (
  product_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES identity.organization(org_id),
  category_code     text NOT NULL REFERENCES market.category(category_code),
  schema_id         uuid NOT NULL REFERENCES market.category_schema(schema_id),
  sku               text NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$'),
  name              text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  brand             text CHECK (brand IS NULL OR char_length(brand) <= 100),
  description       text CHECK (description IS NULL OR char_length(description) <= 2000),
  spec              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(spec) = 'object'),
  unit              text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 30),            -- หน่วยขาย
  base_unit         text CHECK (base_unit IS NULL OR char_length(base_unit) BETWEEN 1 AND 30),
  pack_factor       numeric(18,3) CHECK (pack_factor IS NULL OR pack_factor > 0),        -- 1 หน่วยขาย = กี่หน่วยย่อย
  weight_kg         numeric(18,3) CHECK (weight_kg IS NULL OR weight_kg > 0),            -- น้ำหนักต่อหน่วยขาย ใช้คิดรถ
  photo_url         text,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  version           integer NOT NULL DEFAULT 1,
  created_by        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, sku),
  UNIQUE (product_id, org_id),
  CONSTRAINT product_pack CHECK ((base_unit IS NULL) = (pack_factor IS NULL))
);
CREATE INDEX IF NOT EXISTS product_category ON market.product (category_code, status);
CREATE TABLE IF NOT EXISTS market.product_branch (
  product_id  uuid NOT NULL,
  branch_id   uuid NOT NULL,
  org_id      uuid NOT NULL,                                   -- บังคับให้สินค้าและสาขาเป็นของร้านเดียวกัน
  selling     boolean NOT NULL DEFAULT true,
  min_qty     numeric(18,3) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  step_qty    numeric(18,3) NOT NULL DEFAULT 1 CHECK (step_qty > 0),
  max_qty     numeric(18,3) CHECK (max_qty IS NULL OR max_qty >= min_qty),
  low_stock   numeric(18,3) CHECK (low_stock IS NULL OR low_stock >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, branch_id),
  FOREIGN KEY (product_id, org_id) REFERENCES market.product(product_id, org_id),
  FOREIGN KEY (branch_id, org_id) REFERENCES market.branch(branch_id, org_id)
);
CREATE INDEX IF NOT EXISTS product_branch_branch ON market.product_branch (branch_id);

-- ---------------------------------------------------------------- 5. ล็อตและสต๊อก
CREATE TABLE IF NOT EXISTS market.lot (
  lot_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL,
  branch_id    uuid NOT NULL,
  lot_no       text NOT NULL CHECK (char_length(lot_no) BETWEEN 1 AND 60),               -- '-' = สินค้าที่ไม่แยกล็อต
  origin       text CHECK (origin IS NULL OR char_length(origin) <= 200),
  produced_on  date,
  expires_on   date,
  on_hand      numeric(18,3) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved     numeric(18,3) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  status       text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'hold')),
  hold_reason  text CHECK (hold_reason IS NULL OR char_length(hold_reason) BETWEEN 3 AND 300),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, branch_id, lot_no),
  FOREIGN KEY (product_id, branch_id) REFERENCES market.product_branch(product_id, branch_id),
  CONSTRAINT lot_reserved CHECK (reserved <= on_hand),
  CONSTRAINT lot_dates CHECK (produced_on IS NULL OR expires_on IS NULL OR expires_on >= produced_on),
  CONSTRAINT lot_hold CHECK ((status = 'hold') = (hold_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS lot_expiry ON market.lot (branch_id, status, expires_on);
CREATE TABLE IF NOT EXISTS market.stock_move (
  move_id        bigserial PRIMARY KEY,
  lot_id         uuid NOT NULL REFERENCES market.lot(lot_id),
  kind           text NOT NULL CHECK (kind IN ('receive', 'adjust', 'damage', 'hold', 'release', 'reserve', 'unreserve', 'sale', 'return')),
  qty            numeric(18,3) NOT NULL,                        -- เปลี่ยน on_hand เท่าไร (กัก/ปล่อย/จอง = 0)
  on_hand_after  numeric(18,3) NOT NULL,
  reserved_after numeric(18,3) NOT NULL,
  reason         text CHECK (reason IS NULL OR char_length(reason) <= 300),
  ref            text,
  request_id     text,
  actor          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_move_lot ON market.stock_move (lot_id, move_id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS stock_move_once ON market.stock_move (lot_id, kind, request_id) WHERE request_id IS NOT NULL;
CREATE OR REPLACE FUNCTION market.append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'append_only: %', TG_TABLE_NAME; END $$;
DROP TRIGGER IF EXISTS stock_move_frozen ON market.stock_move;
CREATE TRIGGER stock_move_frozen BEFORE UPDATE OR DELETE ON market.stock_move FOR EACH ROW EXECUTE FUNCTION market.append_only();
-- ยอดพร้อมขาย: เฉพาะล็อตที่ไม่ถูกกักและยังไม่หมดอายุ (นับตามวันไทย วันหมดอายุยังขายได้)
-- ช่วง 4 (grant_market_tail_mk4.sql) เปลี่ยนฟังก์ชันนี้ให้ไม่นับของในตู้ — รันไฟล์นี้ซ้ำภายหลังไม่ทับ
DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'lot' AND column_name = 'tail_id') THEN
    EXECUTE $fn$
CREATE OR REPLACE FUNCTION market.available(p_product uuid, p_branch uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(on_hand - reserved), 0) FROM market.lot
   WHERE product_id = p_product AND branch_id = p_branch AND status = 'ok' AND (expires_on IS NULL OR expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date)
$$
    $fn$;
  END IF;
END $do$;

-- ---------------------------------------------------------------- 6. ราคา
CREATE TABLE IF NOT EXISTS market.price_set (
  price_set_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid NOT NULL REFERENCES market.product(product_id),
  branch_id     uuid REFERENCES market.branch(branch_id),       -- ว่าง = ทุกสาขา
  audience      text NOT NULL DEFAULT 'general' CHECK (audience IN ('general', 'group', 'contract')),
  group_code    text CHECK (group_code IS NULL OR group_code IN ('farmer', 'cooperative', 'community_enterprise')),
  buyer_org_id  uuid REFERENCES identity.organization(org_id),
  contract_ref  text CHECK (contract_ref IS NULL OR char_length(contract_ref) BETWEEN 2 AND 80),
  valid         tstzrange NOT NULL CHECK (NOT isempty(valid) AND NOT lower_inf(valid)),
  status        text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'rejected', 'cancelled', 'replaced')),
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_by    text,
  decided_at    timestamptz,
  audience_key  text NOT NULL GENERATED ALWAYS AS (audience || ':' || COALESCE(group_code, '') || ':' || COALESCE(buyer_org_id::text, '')) STORED,
  branch_key    uuid NOT NULL GENERATED ALWAYS AS (COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED,
  CONSTRAINT price_audience CHECK ((audience = 'group') = (group_code IS NOT NULL) AND (audience = 'contract') = (buyer_org_id IS NOT NULL)),
  CONSTRAINT price_no_overlap EXCLUDE USING gist (product_id WITH =, branch_key WITH =, audience_key WITH =, valid WITH &&) WHERE (status = 'active')
);
CREATE INDEX IF NOT EXISTS price_set_product ON market.price_set (product_id, status);
CREATE TABLE IF NOT EXISTS market.price_tier (
  price_set_id  uuid NOT NULL REFERENCES market.price_set(price_set_id) ON DELETE CASCADE,
  min_qty       numeric(18,3) NOT NULL CHECK (min_qty > 0),
  unit_price    numeric(18,2) NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (price_set_id, min_qty)
);

-- ---------------------------------------------------------------- 7. บันทึกการเปลี่ยนแปลง
CREATE TABLE IF NOT EXISTS market.log (
  log_id      bigserial PRIMARY KEY,
  org_id      uuid,                                            -- ว่าง = งานของส่วนกลาง
  branch_id   uuid,
  subject     text NOT NULL,                                   -- category · switch · branch · staff · product · lot · price
  subject_id  text NOT NULL,
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS log_org ON market.log (org_id, log_id DESC);
CREATE INDEX IF NOT EXISTS log_subject ON market.log (subject, subject_id, log_id DESC);
DROP TRIGGER IF EXISTS log_frozen ON market.log;
CREATE TRIGGER log_frozen BEFORE UPDATE OR DELETE ON market.log FOR EACH ROW EXECUTE FUNCTION market.append_only();

GRANT SELECT, INSERT, UPDATE ON market.category, market.category_schema, market.branch, market.switch, market.product, market.product_branch, market.lot, market.price_set TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.branch_staff TO agrolink_app;
GRANT DELETE ON market.category_schema, market.switch TO agrolink_app;
GRANT SELECT, INSERT ON market.stock_move, market.price_tier, market.log TO agrolink_app;
GRANT USAGE ON SEQUENCE market.stock_move_move_id_seq, market.log_log_id_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.is_open(text, uuid), market.available(uuid, uuid) TO agrolink_app;

-- ---------------------------------------------------------------- 8. หมวดตั้งต้นสำหรับทดลอง (ปิดอยู่)
INSERT INTO market.category (category_code, group_code, name_th, description, sort_order, created_by) VALUES
  ('packed_water', 'water', 'น้ำดื่มแพ็ก', 'น้ำดื่มบรรจุขวดขายเป็นแพ็กหรือลัง ไม่มีภาชนะหมุนเวียนและไม่มีมัดจำ', 10, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, status, note, created_by, published_at)
SELECT 'packed_water', 1, '[
  {"key":"volume_ml","label":"ปริมาตรต่อขวด","type":"number","unit":"มล.","required":true,"min":1,"max":20000},
  {"key":"bottles","label":"จำนวนขวดต่อแพ็ก","type":"number","unit":"ขวด","required":true,"min":1,"max":1000},
  {"key":"water_type","label":"ชนิดน้ำ","type":"select","options":["น้ำดื่ม","น้ำแร่"],"required":true},
  {"key":"fda_no","label":"เลขสารบบอาหาร (อย.)","type":"text","required":true,"max":30,"help":"ดูจากฉลากข้างขวด"}
]'::jsonb, ARRAY['แพ็ก', 'ลัง'], 'published', 'รุ่นตั้งต้น', 'system', now()
WHERE NOT EXISTS (SELECT 1 FROM market.category_schema WHERE category_code = 'packed_water');

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 1' AS result, (SELECT count(*) FROM market.category) AS categories,
  (SELECT count(*) FROM market.switch WHERE enabled) AS switches_on, (SELECT count(*) FROM marketplace.product_listing) AS old_listings_unchanged;
