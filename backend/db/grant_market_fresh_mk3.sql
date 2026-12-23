-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 3 (MK3) — อาหารสด: มหาชัยและโรงเชือด — 2026-12
--   1. หมวดอาหารสด 3 หมวด (ปิดไว้ก่อน) และช่วงอุณหภูมิของสินค้า
--   2. market.qc_profile / qc_result       เกณฑ์ตรวจเป็นรุ่น ผลตรวจแก้ย้อนหลังไม่ได้ · ไม่ผ่าน = กักล็อต ขายและส่งไม่ได้ทันที
--   3. market.lot_process / lot_link       แบ่งบรรจุและแปรรูป: ล็อตต้นทาง → ล็อตใหม่ พร้อมยอดสูญเสีย
--   4. market.ship_group / ship_round / ship_load / ship_sale / ship_item   รอบรับของ รวมกล่องหลายร้านขึ้นรถ แยกใบจัดของรายคัน
--   5. market.recall / recall_lot / recall_item   เรียกคืนสินค้า ตามล็อตถึงผู้ซื้อทุกราย
-- รถ การรับงาน รถสำรอง ค่าปรับ และหลักฐานส่งของ ใช้ระบบขนส่งเดิม (งานเรียกรถหลายจุดรับ-ส่ง)
-- รันหลัง grant_market_order_mk2.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.sale') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_order_mk2.sql ก่อน'; END IF;
  IF to_regclass('logistics.work_stop_lot') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_hub_lg6.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หมวดและสินค้า
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS temp_min_c numeric(5,1);
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS temp_max_c numeric(5,1);
ALTER TABLE market.product DROP CONSTRAINT IF EXISTS product_temp;
ALTER TABLE market.product ADD CONSTRAINT product_temp CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR (temp_min_c <= temp_max_c AND temp_min_c >= -40 AND temp_max_c <= 40)));
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by) VALUES
  ('fresh_seafood', 'fresh', 'อาหารทะเล', 'กุ้ง หมึก ปลา ปู หอย สดหรือแช่แข็ง ขายเป็นกล่องหรือกิโลกรัม', 'seafood', 20, 'system'),
  ('fresh_chicken', 'fresh', 'ไก่สด', 'ไก่ทั้งตัวและชิ้นส่วนจากโรงเชือด', 'chicken', 21, 'system'),
  ('fresh_pork', 'fresh', 'หมูสด', 'หมูซีกและชิ้นส่วนจากโรงเชือด', 'pork', 22, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, ARRAY['กล่อง', 'ลัง', 'กก.'], true, true, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('fresh_seafood', '[{"key":"kind","label":"ชนิด","type":"text","required":true,"max":80,"help":"เช่น กุ้งขาวแวนนาไม"},{"key":"state","label":"สภาพ","type":"select","options":["สด","แช่แข็ง","ต้มสุก"],"required":true},{"key":"size","label":"ขนาด","type":"text","max":60,"help":"เช่น 50-60 ตัวต่อกิโลกรัม"},{"key":"grade","label":"เกรด","type":"text","max":40},{"key":"source","label":"ที่มา","type":"select","options":["จับจากทะเล","เลี้ยง"]},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.1,"max":2000}]'),
    ('fresh_chicken', '[{"key":"part","label":"ชิ้นส่วน","type":"select","options":["ทั้งตัว","อก","น่อง","สะโพก","ปีก","เครื่องใน","อื่น ๆ"],"required":true},{"key":"state","label":"สภาพ","type":"select","options":["สด","แช่แข็ง"],"required":true},{"key":"size","label":"ขนาด","type":"text","max":60},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.1,"max":2000}]'),
    ('fresh_pork', '[{"key":"part","label":"ชิ้นส่วน","type":"select","options":["ซีก","สามชั้น","สันนอก","สันใน","สะโพก","หัวไหล่","ซี่โครง","เครื่องใน","อื่น ๆ"],"required":true},{"key":"state","label":"สภาพ","type":"select","options":["สด","แช่แข็ง"],"required":true},{"key":"size","label":"ขนาด","type":"text","max":60},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.1,"max":2000}]')
  ) v(code, fields)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. ตรวจคุณภาพและการกัก
-- ผู้กัก: staff ร้านกักเอง · qc ผลตรวจไม่ผ่านหรือรอตรวจ (ปล่อยได้เมื่อตรวจผ่าน หรือทีมงานอนุมัติแบบมีเงื่อนไข) · recall เรียกคืน (ปล่อยเมื่อปิดเรื่อง)
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS hold_by text;
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS qr_token text;
UPDATE market.lot SET hold_by = 'staff' WHERE status = 'hold' AND hold_by IS NULL;
UPDATE market.lot SET qr_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') WHERE qr_token IS NULL;
ALTER TABLE market.lot ALTER COLUMN qr_token SET DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
ALTER TABLE market.lot ALTER COLUMN qr_token SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lot_qr ON market.lot (qr_token);
ALTER TABLE market.lot DROP CONSTRAINT IF EXISTS lot_hold_by;
ALTER TABLE market.lot ADD CONSTRAINT lot_hold_by CHECK (hold_by IS NULL OR hold_by IN ('staff', 'qc', 'recall', 'tail'));
ALTER TABLE market.stock_move DROP CONSTRAINT IF EXISTS stock_move_kind_check;
ALTER TABLE market.stock_move ADD CONSTRAINT stock_move_kind_check CHECK (kind IN ('receive', 'adjust', 'damage', 'hold', 'release', 'reserve', 'unreserve', 'sale', 'return', 'process_out', 'process_in', 'tail_in', 'tail_count'));

CREATE TABLE IF NOT EXISTS market.qc_profile (
  profile_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  revision       integer NOT NULL CHECK (revision > 0),
  -- [{ key, label, type: yesno | number | temp, unit, min, max, required, critical }] · temp เทียบกับช่วงอุณหภูมิของสินค้า · critical ไม่ผ่าน = ตก
  checks         jsonb NOT NULL CHECK (jsonb_typeof(checks) = 'array'),
  before_sale    boolean NOT NULL DEFAULT false,                -- ล็อตใหม่ต้องตรวจผ่านก่อนขาย
  active         boolean NOT NULL DEFAULT true,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_code, revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS qc_profile_active ON market.qc_profile (category_code) WHERE active;
CREATE TABLE IF NOT EXISTS market.qc_result (
  result_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id       uuid NOT NULL REFERENCES market.lot(lot_id),
  checkpoint   text NOT NULL CHECK (checkpoint IN ('receive', 'pack', 'load', 'return', 'recheck')),
  profile_id   uuid REFERENCES market.qc_profile(profile_id),
  measured     jsonb NOT NULL DEFAULT '{}',                     -- { key: ค่า }
  failed       text[] NOT NULL DEFAULT '{}',                    -- ชื่อข้อที่ไม่ผ่าน
  result       text NOT NULL CHECK (result IN ('pass', 'hold', 'fail', 'conditional')),
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  file_ids     uuid[] NOT NULL DEFAULT '{}',
  actor        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qc_conditional CHECK (result <> 'conditional' OR (actor LIKE 'team:%' AND note IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS qc_result_lot ON market.qc_result (lot_id, created_at DESC);
DROP TRIGGER IF EXISTS qc_result_frozen ON market.qc_result;
CREATE TRIGGER qc_result_frozen BEFORE UPDATE OR DELETE ON market.qc_result FOR EACH ROW EXECUTE FUNCTION market.append_only();
INSERT INTO market.qc_profile (category_code, revision, checks, before_sale, note, created_by)
SELECT k.category_code, 1, '[
  {"key":"pack_ok","label":"บรรจุภัณฑ์สมบูรณ์ ไม่แตก ไม่รั่ว","type":"yesno","required":true,"critical":false},
  {"key":"smell_ok","label":"กลิ่นและสีปกติ","type":"yesno","required":true,"critical":true},
  {"key":"temp_c","label":"อุณหภูมิสินค้า","type":"temp","unit":"°C","required":true,"critical":false}
]'::jsonb, false, 'รุ่นตั้งต้น — ให้ผู้เชี่ยวชาญของหมวดกำหนดเกณฑ์จริงก่อนเปิดขาย', 'system'
  FROM market.category k WHERE k.category_code IN ('fresh_seafood', 'fresh_chicken', 'fresh_pork') AND NOT EXISTS (SELECT 1 FROM market.qc_profile p WHERE p.category_code = k.category_code);

-- ---------------------------------------------------------------- 3. แบ่งบรรจุและแปรรูป
CREATE TABLE IF NOT EXISTS market.lot_process (
  process_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id      uuid NOT NULL REFERENCES market.lot(lot_id),      -- ล็อตต้นทาง
  qty_in      numeric(18,3) NOT NULL CHECK (qty_in > 0),
  kg_in       numeric(18,3) CHECK (kg_in > 0),
  kg_out      numeric(18,3) CHECK (kg_out >= 0),
  kg_loss     numeric(18,3) CHECK (kg_loss >= 0),
  note        text CHECK (note IS NULL OR char_length(note) <= 300),
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT process_balance CHECK (kg_in IS NULL OR kg_out IS NULL OR kg_in = kg_out + kg_loss)
);
CREATE TABLE IF NOT EXISTS market.lot_link (
  process_id  uuid NOT NULL REFERENCES market.lot_process(process_id),
  parent_id   uuid NOT NULL REFERENCES market.lot(lot_id),
  child_id    uuid NOT NULL REFERENCES market.lot(lot_id),
  qty_out     numeric(18,3) NOT NULL CHECK (qty_out > 0),
  PRIMARY KEY (process_id, child_id),
  CONSTRAINT lot_link_self CHECK (parent_id <> child_id)
);
CREATE INDEX IF NOT EXISTS lot_link_parent ON market.lot_link (parent_id);
CREATE INDEX IF NOT EXISTS lot_link_child ON market.lot_link (child_id);
-- ลูกหลานทั้งหมดของล็อต (รวมตัวเอง) และต้นทางทั้งหมด
CREATE OR REPLACE FUNCTION market.lot_down(p_lot uuid) RETURNS TABLE (lot_id uuid) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE t(id) AS (SELECT p_lot UNION SELECT l.child_id FROM market.lot_link l JOIN t ON l.parent_id = t.id) SELECT id FROM t
$$;
CREATE OR REPLACE FUNCTION market.lot_up(p_lot uuid) RETURNS TABLE (lot_id uuid) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE t(id) AS (SELECT p_lot UNION SELECT l.parent_id FROM market.lot_link l JOIN t ON l.child_id = t.id) SELECT id FROM t
$$;

-- ---------------------------------------------------------------- 4. รอบรับของและรถ
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS risk_hours smallint NOT NULL DEFAULT 3 CHECK (risk_hours BETWEEN 1 AND 24);       -- เตือนเมื่อใกล้เวลาแล้วรถยังไม่พร้อม
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS late_minutes smallint NOT NULL DEFAULT 30 CHECK (late_minutes BETWEEN 5 AND 240); -- เลยเวลานัดเกินนี้ถือว่าช้า
CREATE TABLE IF NOT EXISTS market.ship_group (
  group_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  join_code     text NOT NULL UNIQUE CHECK (join_code ~ '^[A-Z0-9]{8}$'),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ship_group_owner ON market.ship_group (owner_org_id);
CREATE TABLE IF NOT EXISTS market.ship_group_member (
  group_id    uuid NOT NULL REFERENCES market.ship_group(group_id),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  status      text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'active', 'removed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  PRIMARY KEY (group_id, org_id)
);
CREATE INDEX IF NOT EXISTS ship_group_member_org ON market.ship_group_member (org_id, status);
CREATE SEQUENCE IF NOT EXISTS market.round_seq;
CREATE TABLE IF NOT EXISTS market.ship_round (
  round_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_no      text NOT NULL UNIQUE DEFAULT 'RS-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.round_seq')::text, 5, '0'),
  owner_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id     uuid NOT NULL REFERENCES market.branch(branch_id),      -- สาขาของเจ้าของรอบ
  group_id      uuid REFERENCES market.ship_group(group_id),            -- ว่าง = เฉพาะของร้านตัวเอง
  name          text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  cutoff_at     timestamptz NOT NULL,
  window_from   timestamptz NOT NULL,
  window_to     timestamptz NOT NULL,
  docks         smallint NOT NULL DEFAULT 1 CHECK (docks BETWEEN 1 AND 50),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'done', 'cancelled')),
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT round_times CHECK (cutoff_at <= window_to AND window_from < window_to AND window_to <= window_from + interval '24 hours')
);
CREATE INDEX IF NOT EXISTS ship_round_owner ON market.ship_round (owner_org_id, window_from DESC);
CREATE INDEX IF NOT EXISTS ship_round_group ON market.ship_round (group_id, window_from DESC) WHERE group_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.ship_load (
  load_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id       uuid NOT NULL REFERENCES market.ship_round(round_id),
  seq            smallint NOT NULL CHECK (seq > 0),
  vehicle_class  text NOT NULL CHECK (vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer')),
  slot_from      timestamptz NOT NULL,
  slot_to        timestamptz NOT NULL,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  -- plan จัดของ · called เรียกรถแล้ว · loaded ของออกจากต้นทางครบ · done ส่งครบ · cancelled
  status         text NOT NULL DEFAULT 'plan' CHECK (status IN ('plan', 'called', 'loaded', 'done', 'cancelled')),
  job_id         uuid,                                                  -- procurement.transport_job · ว่างเมื่อใช้รถของร้านเอง
  own_truck      jsonb,
  risk           text,
  risk_told      text,                                                  -- เตือนเรื่องนี้แล้ว ไม่เตือนซ้ำ
  sync_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, seq),
  CONSTRAINT load_slot CHECK (slot_from < slot_to)
);
CREATE UNIQUE INDEX IF NOT EXISTS ship_load_job ON market.ship_load (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ship_load_live ON market.ship_load (status) WHERE status IN ('plan', 'called', 'loaded');
CREATE TABLE IF NOT EXISTS market.ship_sale (
  round_id     uuid NOT NULL REFERENCES market.ship_round(round_id),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  load_id      uuid REFERENCES market.ship_load(load_id),
  active       boolean NOT NULL DEFAULT true,                   -- false = ออกจากต้นทางแล้ว
  ready_at     timestamptz,
  ready_by     text,
  boxes        integer CHECK (boxes IS NULL OR boxes BETWEEN 1 AND 100000),
  kg           numeric(18,3) CHECK (kg IS NULL OR kg > 0),      -- น้ำหนักที่ชั่งจริงตอนแพ็ก
  packed       jsonb,                                           -- { line_id: จำนวนที่แพ็กได้ } ว่าง = ครบ
  added_by     text NOT NULL,
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, sale_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ship_sale_once ON market.ship_sale (sale_id) WHERE active;
CREATE INDEX IF NOT EXISTS ship_sale_load ON market.ship_sale (load_id);
CREATE TABLE IF NOT EXISTS market.ship_item (
  item_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  load_id      uuid NOT NULL REFERENCES market.ship_load(load_id),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  line_id      uuid NOT NULL REFERENCES market.sale_line(line_id),
  lot_id       uuid NOT NULL REFERENCES market.lot(lot_id),
  qty          numeric(18,3) NOT NULL CHECK (qty > 0),
  kg           numeric(18,3) NOT NULL CHECK (kg > 0),
  work_lot_id  uuid,                                            -- logistics.work_lot
  qty_loaded   numeric(18,3),
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  UNIQUE (load_id, line_id, lot_id)
);
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS load_id uuid REFERENCES market.ship_load(load_id);
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS track_token text;
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS driver_count jsonb;      -- { line_id: { accepted, rejected, missing } } ที่คนขับนับตอนส่ง — ผู้ซื้อตรวจและยืนยันเอง
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS came_back boolean NOT NULL DEFAULT false;   -- ส่งไม่ได้ ของตีกลับ

-- ---------------------------------------------------------------- 5. เรียกคืนสินค้า
CREATE SEQUENCE IF NOT EXISTS market.recall_seq;
CREATE TABLE IF NOT EXISTS market.recall (
  recall_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recall_no    text NOT NULL UNIQUE DEFAULT 'RC-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.recall_seq')::text, 4, '0'),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  lot_id       uuid NOT NULL REFERENCES market.lot(lot_id),
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  advice       text NOT NULL CHECK (char_length(advice) BETWEEN 5 AND 500),   -- ให้ผู้ซื้อทำอะไรกับของ
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'asked', 'closed')),   -- asked = ร้านขอปิด รอทีมงาน
  opened_by    text NOT NULL,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  asked_note   text,
  closed_by    text,
  closed_at    timestamptz,
  close_note   text,
  released     boolean,
  CONSTRAINT recall_closed CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS recall_org ON market.recall (org_id, opened_at DESC);
CREATE TABLE IF NOT EXISTS market.recall_lot (
  recall_id  uuid NOT NULL REFERENCES market.recall(recall_id),
  lot_id     uuid NOT NULL REFERENCES market.lot(lot_id),
  PRIMARY KEY (recall_id, lot_id)
);
CREATE INDEX IF NOT EXISTS recall_lot_lot ON market.recall_lot (lot_id);
CREATE TABLE IF NOT EXISTS market.recall_item (
  recall_id    uuid NOT NULL REFERENCES market.recall(recall_id),
  line_id      uuid NOT NULL REFERENCES market.sale_line(line_id),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  qty          numeric(18,3) NOT NULL CHECK (qty > 0),          -- จำนวนจากล็อตที่เรียกคืนที่ส่งถึงมือหรือกำลังส่ง
  told_at      timestamptz NOT NULL DEFAULT now(),
  ack_at       timestamptz,
  left_qty     numeric(18,3) CHECK (left_qty >= 0),             -- ผู้ซื้อแจ้งว่ายังเหลือเท่าไร
  ack_note     text CHECK (ack_note IS NULL OR char_length(ack_note) <= 300),
  follow_note  text CHECK (follow_note IS NULL OR char_length(follow_note) <= 300),   -- ร้านหรือทีมงานตามเองแล้วได้ผลอย่างไร
  PRIMARY KEY (recall_id, line_id),
  CONSTRAINT recall_left CHECK (left_qty IS NULL OR left_qty <= qty)
);
CREATE INDEX IF NOT EXISTS recall_item_sale ON market.recall_item (sale_id);

-- ---------------------------------------------------------------- 6. บทบาทผู้ตรวจ และสิทธิ์
INSERT INTO identity.role (role_code, description) VALUES
  ('market.qc', 'ผู้ตรวจคุณภาพ — บันทึกผลตรวจและกักล็อตของสาขาที่ดูแล')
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

GRANT SELECT, INSERT, UPDATE ON market.qc_profile, market.ship_group, market.ship_group_member, market.ship_round, market.ship_load, market.ship_sale, market.recall, market.recall_item TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.ship_item TO agrolink_app;
GRANT DELETE ON market.ship_sale TO agrolink_app;
GRANT SELECT, INSERT ON market.qc_result, market.lot_process, market.lot_link, market.recall_lot TO agrolink_app;
GRANT USAGE ON SEQUENCE market.round_seq, market.recall_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.lot_down(uuid), market.lot_up(uuid) TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 3 (อาหารสด)' AS result, (SELECT count(*) FROM market.category WHERE group_code = 'fresh') AS fresh_categories, (SELECT count(*) FROM market.ship_round) AS rounds,
  (SELECT count(*) FROM market.recall) AS recalls, (SELECT count(*) FROM market.switch s JOIN market.category k USING (category_code) WHERE k.group_code = 'fresh' AND s.enabled) AS fresh_switches_on;
