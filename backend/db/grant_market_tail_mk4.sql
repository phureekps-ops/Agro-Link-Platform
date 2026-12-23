-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 4 (MK4) — อาหารสด: เปิดท้ายตู้ — 2026-12
--   1. หมวดผลไม้และผัก (ปิดไว้ก่อน)
--   2. market.tail / tail_line     รอบขายหน้าตู้: ประกาศของในตู้ล่วงหน้า → จองก่อนตู้ถึง → เช็กอิน (เริ่มนับชั่วโมงขาย) → เปิดตู้นับจริง → ปิดรอบ → คืนตู้
--   3. market.tail_temp / tail_file   อุณหภูมิ (แก้ย้อนหลังไม่ได้) และรูปหลักฐานรายขั้น
--   4. market.lot.tail_id          ของในตู้แยกจากสต๊อกปกติ ขายได้เฉพาะในรอบของตู้ · hold_by = 'tail' = ยังไม่เปิดตู้
--   5. market.sale.tail_id + ask   คำสั่งซื้อจากตู้: รอผู้ซื้อยืนยันวันใหม่ (eta) หรือยอดหลังเปิดตู้ (count)
-- ลานจอด ช่องไฟ ซีล ผู้ครอบครอง และภาระคืนตู้ ใช้ระบบขนส่งเดิม (grant_logistics_heavy_lg7.sql)
-- รันหลัง grant_market_fresh_mk3.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.ship_round') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_fresh_mk3.sql ก่อน'; END IF;
  IF to_regclass('logistics.custody') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_heavy_lg7.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หมวด
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by) VALUES
  ('fresh_fruit', 'fresh', 'ผลไม้', 'ผลไม้ในประเทศและนำเข้า ขายเป็นลังหรือกิโลกรัม', 'vegetable_fruit', 23, 'system'),
  ('fresh_vegetable', 'fresh', 'ผัก', 'ผักในประเทศและนำเข้า ขายเป็นลังหรือกิโลกรัม', 'vegetable_fruit', 24, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, format('[{"key":"kind","label":"ชนิด","type":"text","required":true,"max":80,"help":"%s"},{"key":"origin","label":"แหล่งที่มา","type":"select","options":["ในประเทศ","นำเข้า"],"required":true},{"key":"country","label":"ประเทศต้นทาง","type":"text","max":60},{"key":"grade","label":"เกรด","type":"text","max":40},{"key":"size","label":"ขนาด","type":"text","max":60},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.1,"max":2000}]', v.help)::jsonb,
       ARRAY['ลัง', 'กล่อง', 'กก.'], true, true, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES ('fresh_fruit', 'เช่น ส้มแมนดาริน'), ('fresh_vegetable', 'เช่น แครอท')) v(code, help)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. รอบขายหน้าตู้
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS tail_answer_hours smallint NOT NULL DEFAULT 12 CHECK (tail_answer_hours BETWEEN 1 AND 72);   -- ผู้ซื้อยืนยันยอดหลังเปิดตู้ภายใน
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS tail_eta_hours smallint NOT NULL DEFAULT 12 CHECK (tail_eta_hours BETWEEN 1 AND 168);       -- เวลาถึงเปลี่ยนเกินนี้ ผู้จองต้องยืนยันใหม่
CREATE SEQUENCE IF NOT EXISTS market.tail_seq;
CREATE TABLE IF NOT EXISTS market.tail (
  tail_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tail_no        text NOT NULL UNIQUE DEFAULT 'TC-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.tail_seq')::text, 4, '0'),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id      uuid NOT NULL REFERENCES market.branch(branch_id),
  title          text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
  container_no   text NOT NULL CHECK (char_length(container_no) BETWEEN 2 AND 30),
  seal_no        text CHECK (seal_no IS NULL OR char_length(seal_no) <= 60),
  origin         text NOT NULL CHECK (char_length(origin) BETWEEN 2 AND 200),
  job_id         uuid REFERENCES procurement.transport_job(job_id),              -- งานรถหัวลากที่นำตู้นี้มา (ว่าง = จัดรถนอกระบบ)
  place          jsonb NOT NULL,                                                 -- { name, address, province, province_code, lat, lng, contact_name, contact_phone }
  temp_min_c     numeric(5,1),
  temp_max_c     numeric(5,1),
  sell_hours     smallint NOT NULL CHECK (sell_hours BETWEEN 1 AND 240),
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  -- draft ร่าง · open ประกาศแล้วรับจอง · arrived ตู้ถึงแล้วรอเปิด · selling เปิดตู้นับแล้ว ขายหน้าตู้ · closed กระทบยอดครบ · cancelled
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'arrived', 'selling', 'closed', 'cancelled')),
  eta            timestamptz NOT NULL,
  eta_changes    smallint NOT NULL DEFAULT 0,
  published_at   timestamptz,
  arrived_at     timestamptz,                                                    -- เริ่มนับชั่วโมงขาย
  plug           text CHECK (plug IS NULL OR char_length(plug) <= 40),
  opened_at      timestamptz,
  seal_found     text CHECK (seal_found IS NULL OR char_length(seal_found) <= 60),
  seal_ok        boolean,
  open_note      text CHECK (open_note IS NULL OR char_length(open_note) <= 500),
  deadline_at    timestamptz,
  extends        smallint NOT NULL DEFAULT 0 CHECK (extends BETWEEN 0 AND 3),
  paused_at      timestamptz,                                                    -- หยุดขายและหยุดปล่อยของชั่วคราว (ไฟดับ อุณหภูมิหลุดช่วง)
  paused_reason  text CHECK (paused_reason IS NULL OR char_length(paused_reason) <= 300),
  alerted        smallint[] NOT NULL DEFAULT '{}',
  closed_at      timestamptz,
  cancel_reason  text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
  return_needed  boolean NOT NULL DEFAULT true,
  return_place   text CHECK (return_place IS NULL OR char_length(return_place) <= 200),
  return_due     date,
  returned_at    timestamptz,
  return_receipt text CHECK (return_receipt IS NULL OR char_length(return_receipt) BETWEEN 2 AND 80),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tail_temp_range CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR (temp_min_c <= temp_max_c AND temp_min_c >= -40 AND temp_max_c <= 40))),
  CONSTRAINT tail_clock CHECK ((status IN ('arrived', 'selling')) <= (arrived_at IS NOT NULL AND deadline_at IS NOT NULL)),
  CONSTRAINT tail_opened CHECK ((status = 'selling') <= (opened_at IS NOT NULL)),
  CONSTRAINT tail_closed CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  CONSTRAINT tail_returned CHECK (returned_at IS NULL OR return_receipt IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS tail_org ON market.tail (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tail_live ON market.tail (eta) WHERE status IN ('open', 'arrived', 'selling');
CREATE UNIQUE INDEX IF NOT EXISTS tail_job ON market.tail (job_id) WHERE job_id IS NOT NULL AND status <> 'cancelled';
CREATE TABLE IF NOT EXISTS market.tail_line (
  tail_line_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tail_id       uuid NOT NULL REFERENCES market.tail(tail_id),
  product_id    uuid NOT NULL REFERENCES market.product(product_id),
  lot_id        uuid REFERENCES market.lot(lot_id),                              -- สร้างตอนประกาศ
  lot_no        text NOT NULL CHECK (char_length(lot_no) BETWEEN 1 AND 60),
  declared_qty  numeric(18,3) NOT NULL CHECK (declared_qty > 0),
  unit_price    numeric(18,2) NOT NULL CHECK (unit_price > 0),
  min_qty       numeric(18,3) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  actual_qty    numeric(18,3) CHECK (actual_qty >= 0),                           -- นับจริงหลังเปิดตู้
  damaged_qty   numeric(18,3) CHECK (damaged_qty >= 0),
  counted_at    timestamptz,
  counted_by    text,
  left_qty      numeric(18,3),                                                   -- เหลือตอนปิดรอบ
  left_to       text CHECK (left_to IS NULL OR left_to IN ('stock', 'waste')),
  left_note     text CHECK (left_note IS NULL OR char_length(left_note) <= 300),
  UNIQUE (tail_id, product_id),
  CONSTRAINT tail_line_count CHECK ((actual_qty IS NULL) = (damaged_qty IS NULL) AND (actual_qty IS NULL) = (counted_at IS NULL) AND (actual_qty IS NULL OR damaged_qty <= actual_qty))
);

-- ---------------------------------------------------------------- 3. อุณหภูมิและหลักฐาน
CREATE TABLE IF NOT EXISTS market.tail_temp (
  temp_id     bigserial PRIMARY KEY,
  tail_id     uuid NOT NULL REFERENCES market.tail(tail_id),
  temp_c      numeric(5,1) NOT NULL CHECK (temp_c BETWEEN -60 AND 80),
  ok          boolean,                                                           -- ว่าง = ไม่ได้กำหนดช่วง
  note        text CHECK (note IS NULL OR char_length(note) <= 300),
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tail_temp_tail ON market.tail_temp (tail_id, temp_id DESC);
DROP TRIGGER IF EXISTS tail_temp_frozen ON market.tail_temp;
CREATE TRIGGER tail_temp_frozen BEFORE UPDATE OR DELETE ON market.tail_temp FOR EACH ROW EXECUTE FUNCTION market.append_only();
CREATE TABLE IF NOT EXISTS market.tail_file (
  tail_id     uuid NOT NULL REFERENCES market.tail(tail_id),
  file_id     uuid NOT NULL REFERENCES storage.file_object(file_id),
  step        text NOT NULL CHECK (step IN ('open', 'recount', 'return')),       -- ผู้ซื้อเห็นเฉพาะรูปเปิดตู้และนับใหม่
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tail_id, file_id)
);

-- ---------------------------------------------------------------- 4. ล็อตในตู้
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS tail_id uuid REFERENCES market.tail(tail_id);
CREATE INDEX IF NOT EXISTS lot_tail ON market.lot (tail_id) WHERE tail_id IS NOT NULL;
ALTER TABLE market.lot DROP CONSTRAINT IF EXISTS lot_hold_by;
ALTER TABLE market.lot ADD CONSTRAINT lot_hold_by CHECK (hold_by IS NULL OR hold_by IN ('staff', 'qc', 'recall', 'tail'));
ALTER TABLE market.stock_move DROP CONSTRAINT IF EXISTS stock_move_kind_check;
ALTER TABLE market.stock_move ADD CONSTRAINT stock_move_kind_check CHECK (kind IN ('receive', 'adjust', 'damage', 'hold', 'release', 'reserve', 'unreserve', 'sale', 'return', 'process_out', 'process_in', 'tail_in', 'tail_count'));
/** สต๊อกปกติของสาขา — ไม่รวมของที่ยังอยู่ในรอบขายหน้าตู้ */
CREATE OR REPLACE FUNCTION market.available(p_product uuid, p_branch uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(on_hand - reserved), 0) FROM market.lot
   WHERE product_id = p_product AND branch_id = p_branch AND status = 'ok' AND tail_id IS NULL AND (expires_on IS NULL OR expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date)
$$;

-- ---------------------------------------------------------------- 5. คำสั่งซื้อจากตู้
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS tail_id uuid REFERENCES market.tail(tail_id);
ALTER TABLE market.quote_line ALTER COLUMN price_set_id DROP NOT NULL;           -- ราคาหน้าตู้อยู่ที่ tail_line
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS tail_id uuid REFERENCES market.tail(tail_id);
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS ask text CHECK (ask IS NULL OR ask IN ('eta', 'count'));   -- รอผู้ซื้อตอบ
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS ask_until timestamptz;
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS eta_ok timestamptz;             -- เวลาถึงที่ผู้ซื้อตกลงไว้
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS count_ok_at timestamptz;        -- ผู้ซื้อยืนยันยอดหลังเปิดตู้แล้ว (ว่าง = ยังจ่ายเงินและรับของไม่ได้)
CREATE INDEX IF NOT EXISTS sale_tail ON market.sale (tail_id, status) WHERE tail_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sale_ask ON market.sale (ask_until) WHERE ask_until IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON market.tail TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.tail_line TO agrolink_app;
GRANT SELECT, INSERT ON market.tail_temp, market.tail_file TO agrolink_app;
GRANT USAGE ON SEQUENCE market.tail_seq, market.tail_temp_temp_id_seq TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 4 (เปิดท้ายตู้)' AS result, (SELECT count(*) FROM market.category WHERE category_code IN ('fresh_fruit', 'fresh_vegetable')) AS new_categories, (SELECT count(*) FROM market.tail) AS containers,
  (SELECT count(*) FROM market.switch WHERE category_code IN ('fresh_fruit', 'fresh_vegetable') AND enabled) AS new_switches_on;
