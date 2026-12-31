-- ห้องเย็นและร้านสมาชิก รอบ 1 (Smart Cold Storage LINE Commerce SDS v1.0 · CS01 CS02 CS04): ร้านส่วนตัว/ผสม/สาธารณะ · ลิงก์เชิญ · อนุมัติลูกค้า · กลุ่มราคาของร้าน
-- รันหลัง grant_market_smart_stall_ss2.sql และ grant_market_importer_im1.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้สินค้า ราคา หรือคำสั่งซื้อเดิม · ร้านที่ไม่ได้ขอเปิด = เหมือนเดิมทุกอย่าง
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.sale_pickup') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss2.sql ก่อน'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shop_profile_kind_check' AND pg_get_constraintdef(oid) LIKE '%importer%') THEN RAISE EXCEPTION 'ต้องรัน grant_market_importer_im1.sql ก่อน'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'category' AND column_name = 'food_info') THEN RAISE EXCEPTION 'ต้องรัน grant_longevity_food_lv2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. สวิตช์ และกิจการแบบห้องเย็น
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS store_open boolean NOT NULL DEFAULT false;
ALTER TABLE market.shop_profile DROP CONSTRAINT IF EXISTS shop_profile_kind_check;
ALTER TABLE market.shop_profile ADD CONSTRAINT shop_profile_kind_check CHECK (kind IN ('stall', 'plant', 'importer', 'cold'));   -- cold = ห้องเย็น ค้าส่งอาหารแช่แข็ง

INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by, food_info) VALUES
  ('food_frozen', 'fresh', 'อาหารแช่แข็งและแปรรูป', 'ลูกชิ้น อาหารทะเล เนื้อสัตว์ ผัก และอาหารแปรรูปแช่แข็ง ขายเป็นแพ็กหรือลัง', 'frozen', 30, 'system', 'optional')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT 'food_frozen', 1, '[{"key":"kind","label":"ชนิดสินค้า","type":"text","required":true,"max":80,"help":"เช่น กุ้งขาวแช่แข็ง ลูกชิ้นปลา"},{"key":"group","label":"ประเภท","type":"select","options":["อาหารทะเล","เนื้อสัตว์","ผักและผลไม้","ลูกชิ้นและแปรรูป","อื่น ๆ"],"required":true},{"key":"brand","label":"ยี่ห้อ","type":"text","max":60},{"key":"size","label":"ขนาด","type":"text","max":60,"help":"เช่น 31/40 ตัวต่อปอนด์"},{"key":"grade","label":"เกรด","type":"text","max":40},{"key":"country","label":"ประเทศต้นทาง","type":"text","max":60},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.05,"max":2000},{"key":"packs","label":"จำนวนแพ็กต่อลัง","type":"number","min":1,"max":1000}]'::jsonb,
       ARRAY['ลัง', 'แพ็ก', 'กล่อง', 'ถุง', 'กก.'], true, true, 'published', 'รุ่นตั้งต้น', 'system', now()
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = 'food_frozen');

-- ---------------------------------------------------------------- 2. ร้านสมาชิก: รูปแบบมีผลเมื่อส่วนกลางเปิดร้านแล้ว
CREATE TABLE IF NOT EXISTS market.store (
  org_id       uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  slug         text NOT NULL UNIQUE CHECK (slug ~ '^[A-HJ-NP-Z2-9]{8}$'),
  mode         text NOT NULL CHECK (mode IN ('private', 'public', 'hybrid')),      -- ส่วนตัว · สาธารณะ · ผสม
  intro        text CHECK (char_length(intro) BETWEEN 1 AND 300),
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'open', 'returned', 'blocked')),
  reason       text CHECK (char_length(reason) BETWEEN 3 AND 300),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('returned', 'blocked') OR reason IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS market.store_group (
  group_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES market.store(org_id),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS store_group_name ON market.store_group (org_id, lower(name)) WHERE active;
CREATE TABLE IF NOT EXISTS market.store_invite (
  invite_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES market.store(org_id),
  token_hash text NOT NULL UNIQUE,                                  -- เก็บเฉพาะค่าแฮช ลิงก์เต็มแสดงครั้งเดียว
  label      text CHECK (char_length(label) <= 80),
  group_id   uuid REFERENCES market.store_group(group_id),          -- กลุ่มที่เสนอให้ร้านเลือกตอนอนุมัติ
  max_uses   integer NOT NULL CHECK (max_uses BETWEEN 1 AND 5000),
  uses       integer NOT NULL DEFAULT 0 CHECK (uses >= 0),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (uses <= max_uses)
);
CREATE INDEX IF NOT EXISTS store_invite_org ON market.store_invite (org_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.store_member (
  member_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES market.store(org_id),
  buyer_type    text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id      uuid NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
  group_id      uuid REFERENCES market.store_group(group_id),
  customer_code text CHECK (char_length(customer_code) <= 40),      -- รหัสลูกค้าเดิมที่ผู้ซื้อแจ้งหรือร้านแก้
  note          text CHECK (char_length(note) <= 300),
  want          text CHECK (want ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'),-- สินค้าที่เปิดค้างไว้ก่อนขอสิทธิ์
  invite_id     uuid REFERENCES market.store_invite(invite_id),
  source        text CHECK (source IN ('store_existing', 'store_direct', 'platform_new', 'disputed')),   -- ที่มาต่อคู่ร้าน–ผู้ซื้อ บันทึกครั้งแรกแล้วร้านแก้เองไม่ได้
  source_note   text CHECK (char_length(source_note) <= 200),
  reason        text CHECK (char_length(reason) <= 300),
  version       integer NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    text,
  decided_at    timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, buyer_type, buyer_id),
  CHECK (status <> 'approved' OR source IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS store_member_who ON market.store_member (buyer_type, buyer_id);
CREATE INDEX IF NOT EXISTS store_member_wait ON market.store_member (org_id, status, requested_at);

-- ---------------------------------------------------------------- 3. ใครเห็นสินค้าไหน
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS shelf text NOT NULL DEFAULT 'all' CHECK (shelf IN ('all', 'members'));   -- ใช้กับร้านแบบผสม
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS shelf_groups uuid[];                                                    -- ว่าง = สมาชิกทุกกลุ่ม
-- กลุ่มราคาของร้านใช้ชุดราคาเดิม รหัสกลุ่ม m:<group_id>
ALTER TABLE market.price_set DROP CONSTRAINT IF EXISTS price_set_group_code_check;
ALTER TABLE market.price_set ADD CONSTRAINT price_set_group_code_check CHECK (group_code IS NULL OR group_code IN ('farmer', 'cooperative', 'community_enterprise') OR group_code ~ '^m:[0-9a-f-]{36}$');

/* ผู้ซื้อรายนี้เห็นสินค้าและราคานี้ได้หรือไม่ · ร้านที่ไม่ได้เปิดเป็นร้านสมาชิก = เห็นตามเดิม */
CREATE OR REPLACE FUNCTION market.may_see(p_product uuid, p_type text, p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE((SELECT COALESCE(s.mode = 'public' OR s.status IN ('waiting', 'returned')
       OR p_type = 'platform' OR (p_type = 'organization' AND p_id = p.org_id)
       OR (s.mode = 'hybrid' AND p.shelf = 'all')
       OR EXISTS (SELECT 1 FROM market.store_member m WHERE m.org_id = p.org_id AND m.buyer_type = p_type AND m.buyer_id = p_id AND m.status = 'approved' AND (p.shelf_groups IS NULL OR m.group_id = ANY (p.shelf_groups))), false)
     FROM market.product p JOIN market.store s ON s.org_id = p.org_id WHERE p.product_id = p_product), true)
$fn$;
/* ราคาของร้านสมาชิกอ่านได้เฉพาะผู้มีสิทธิ์ ไม่ว่าเรียกจากหน้าไหน · ไม่มีราคา = ไม่ขึ้นในรายการขาย จึงซ่อนทั้งรายการและราคา */
ALTER TABLE market.price_set ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS price_seen ON market.price_set;
CREATE POLICY price_seen ON market.price_set FOR SELECT USING (market.may_see(product_id, NULLIF(current_setting('app.subject_type', true), ''), NULLIF(current_setting('app.subject_id', true), '')::uuid));
DROP POLICY IF EXISTS price_new ON market.price_set;
CREATE POLICY price_new ON market.price_set FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS price_edit ON market.price_set;
CREATE POLICY price_edit ON market.price_set FOR UPDATE USING (true) WITH CHECK (true);
COMMIT;

GRANT SELECT, INSERT, UPDATE ON market.store, market.store_group, market.store_invite TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.store_member TO agrolink_app;
SELECT 'พร้อมใช้: ห้องเย็นและร้านสมาชิก รอบ 1' AS result, (SELECT store_open FROM market.setting WHERE id = 1) AS store_open;
