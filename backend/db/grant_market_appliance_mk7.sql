-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 7 (MK7) — เครื่องใช้ไฟฟ้า — 2026-12
--   1. หมวดเครื่องใช้ไฟฟ้า 5 หมวด (ปิดไว้ก่อน) · หมวดที่ต้องบันทึกเลขเครื่องต่อเครื่อง
--   2. สินค้า: รุ่น บริการติดตั้ง และเงื่อนไขประกัน · คำสั่งซื้อเก็บสำเนา ณ ตอนสั่ง
--   3. market.unit           เลขเครื่อง ไม่ซ้ำตามผู้ผลิต + รุ่น + เลข · market.delivery_unit เครื่องในแต่ละเที่ยว
--   4. market.warranty       ประกันแยกตัวเครื่องกับงานติดตั้ง
--   5. market.tech / market.job   ทีมช่างและงานช่าง ฐานข้อมูลปฏิเสธเวลาช่างซ้อนกันเอง (EXCLUDE)
--      ค่าติดตั้งและค่าใช้จ่ายเพิ่มของงานช่างเข้ายอดชำระเมื่อผู้ซื้อตรวจรับงานแล้วเท่านั้น
--   6. market.claim          แจ้งเคลม ซ่อม เปลี่ยนเครื่อง หรือคืนเงิน
-- รันหลัง grant_market_build_mk6.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.rfq_award') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_build_mk6.sql ก่อน'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------- 1. หมวด
ALTER TABLE market.category ADD COLUMN IF NOT EXISTS serials boolean NOT NULL DEFAULT false;   -- ต้องบันทึกเลขเครื่องทุกเครื่องก่อนส่ง
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, serials, created_by) VALUES
  ('aircon', 'appliance', 'เครื่องปรับอากาศ', 'แอร์ติดผนัง แขวนเพดาน และเคลื่อนที่', 'other', 40, true, 'system'),
  ('fridge', 'appliance', 'ตู้เย็นและตู้แช่', 'ตู้เย็น ตู้แช่เย็น ตู้แช่แข็ง', 'other', 41, true, 'system'),
  ('washer', 'appliance', 'เครื่องซักผ้าและเครื่องอบ', 'เครื่องซักผ้า เครื่องอบผ้า', 'other', 42, true, 'system'),
  ('pump_motor', 'appliance', 'ปั๊มน้ำและมอเตอร์', 'ปั๊มน้ำบ้าน ปั๊มบาดาล ปั๊มหอยโข่ง มอเตอร์', 'other', 43, true, 'system'),
  ('home_electric', 'appliance', 'ทีวี พัดลม และเครื่องใช้ในบ้าน', 'ทีวี พัดลม เครื่องทำน้ำอุ่น หม้อหุงข้าว และอื่น ๆ', 'other', 44, true, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, ARRAY['เครื่อง', 'ชุด'], false, false, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('aircon', '[{"key":"kind","label":"ชนิด","type":"select","options":["ติดผนัง","แขวนเพดาน","สี่ทิศทาง","ตั้งพื้น","เคลื่อนที่","อื่น ๆ"],"required":true},{"key":"btu","label":"ความเย็น","type":"number","unit":"BTU","required":true,"min":5000,"max":200000},{"key":"energy","label":"ฉลากประหยัดไฟ","type":"text","max":40,"help":"เช่น เบอร์ 5 สามดาว"},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]'),
    ('fridge', '[{"key":"kind","label":"ชนิด","type":"select","options":["ตู้เย็น","ตู้แช่เย็น","ตู้แช่แข็ง","อื่น ๆ"],"required":true},{"key":"size","label":"ความจุ","type":"text","required":true,"max":40,"help":"เช่น 7.2 คิว หรือ 200 ลิตร"},{"key":"energy","label":"ฉลากประหยัดไฟ","type":"text","max":40},{"key":"dims","label":"ขนาดเครื่อง","type":"text","max":60,"help":"กว้าง x ลึก x สูง (ซม.)"},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]'),
    ('washer', '[{"key":"kind","label":"ชนิด","type":"select","options":["ฝาบน","ฝาหน้า","สองถัง","เครื่องอบผ้า","อื่น ๆ"],"required":true},{"key":"load_kg","label":"ความจุ","type":"number","unit":"กก.","required":true,"min":1,"max":200},{"key":"energy","label":"ฉลากประหยัดไฟ","type":"text","max":40},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]'),
    ('pump_motor', '[{"key":"kind","label":"ชนิด","type":"select","options":["ปั๊มอัตโนมัติ","ปั๊มหอยโข่ง","ปั๊มบาดาล","ปั๊มจุ่ม","มอเตอร์","อื่น ๆ"],"required":true},{"key":"power_w","label":"กำลัง","type":"number","unit":"วัตต์","required":true,"min":10,"max":200000},{"key":"volt","label":"แรงดันไฟ","type":"select","options":["220 โวลต์","380 โวลต์","โซลาร์"]},{"key":"pipe","label":"ขนาดท่อ","type":"text","max":40},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]'),
    ('home_electric', '[{"key":"kind","label":"ชนิด","type":"select","options":["ทีวี","พัดลม","เครื่องทำน้ำอุ่น","หม้อหุงข้าว","ไมโครเวฟ","อื่น ๆ"],"required":true},{"key":"power_w","label":"กำลัง","type":"number","unit":"วัตต์","min":1,"max":50000},{"key":"size","label":"ขนาด","type":"text","max":60},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]')
  ) v(code, fields)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. สินค้าและคำสั่งซื้อ
-- service  = { fee, minutes, skill, incl, months }   ไม่มี = ร้านไม่รับติดตั้ง · fee ต่อเครื่อง · months = ประกันงานติดตั้ง
-- warranty = { by: maker|seller, name, months, start: received|installed, swap: keep|new, terms }
ALTER TABLE market.product
  ADD COLUMN IF NOT EXISTS model    text CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 80),
  ADD COLUMN IF NOT EXISTS service  jsonb,
  ADD COLUMN IF NOT EXISTS warranty jsonb;
ALTER TABLE market.quote_line ADD COLUMN IF NOT EXISTS service jsonb;           -- มีค่า = ผู้ซื้อเลือกให้ร้านติดตั้ง ราคาตามตอนเสนอ
ALTER TABLE market.sale_line
  ADD COLUMN IF NOT EXISTS serials  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS brand    text,
  ADD COLUMN IF NOT EXISTS model    text,
  ADD COLUMN IF NOT EXISTS service  jsonb,                     -- มีค่า = ผู้ซื้อเลือกให้ร้านติดตั้ง
  ADD COLUMN IF NOT EXISTS warranty jsonb;
ALTER TABLE market.sale_line DROP CONSTRAINT IF EXISTS sale_line_whole;
ALTER TABLE market.sale_line ADD CONSTRAINT sale_line_whole CHECK (NOT serials OR (qty = trunc(qty) AND brand IS NOT NULL AND model IS NOT NULL));
ALTER TABLE market.sale_file DROP CONSTRAINT IF EXISTS sale_file_purpose_check;
ALTER TABLE market.sale_file ADD CONSTRAINT sale_file_purpose_check CHECK (purpose IN ('payment', 'delivery', 'receive', 'change', 'weigh', 'extra', 'claim'));

-- ---------------------------------------------------------------- 3. เลขเครื่อง
CREATE TABLE IF NOT EXISTS market.unit (
  unit_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  product_id   uuid NOT NULL REFERENCES market.product(product_id),
  brand        text NOT NULL,
  model        text NOT NULL,
  serial_no    text NOT NULL CHECK (char_length(serial_no) BETWEEN 4 AND 60),
  maker_key    text NOT NULL,                                  -- ตัดช่องว่างและเครื่องหมาย ตัวพิมพ์ใหญ่ ใช้เทียบเลขซ้ำ
  model_key    text NOT NULL,
  serial_key   text NOT NULL CHECK (char_length(serial_key) >= 4),
  -- ready เตรียมส่ง · sent กำลังส่ง · owned ผู้ซื้อรับแล้ว · back รอร้านรับคืน · checking รอตรวจสภาพ · stock ตรวจแล้วขายต่อได้ · lost หาย · scrap ขายต่อไม่ได้
  status       text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'sent', 'owned', 'back', 'checking', 'stock', 'lost', 'scrap')),
  sale_id      uuid REFERENCES market.sale(sale_id),
  line_id      uuid REFERENCES market.sale_line(line_id),
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  lot_id       uuid REFERENCES market.lot(lot_id),
  owned_on     date,
  back_from    text CHECK (back_from IN ('reject', 'return', 'claim')),    -- เหตุที่กลับมา ใช้คืนยอดเข้าล็อตให้ถูกช่อง
  replaces     uuid REFERENCES market.unit(unit_id),
  check_note   text CHECK (check_note IS NULL OR char_length(check_note) <= 300),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unit_serial_once UNIQUE (maker_key, model_key, serial_key),
  CONSTRAINT unit_in_sale CHECK (status NOT IN ('ready', 'sent', 'owned', 'back') OR (sale_id IS NOT NULL AND line_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS unit_line ON market.unit (line_id);
CREATE INDEX IF NOT EXISTS unit_org ON market.unit (org_id, status);
CREATE INDEX IF NOT EXISTS unit_serial ON market.unit (serial_key);
CREATE UNIQUE INDEX IF NOT EXISTS unit_replaces_once ON market.unit (replaces) WHERE replaces IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.delivery_unit (
  delivery_id  uuid NOT NULL REFERENCES market.delivery(delivery_id),
  unit_id      uuid NOT NULL REFERENCES market.unit(unit_id),
  line_id      uuid NOT NULL REFERENCES market.sale_line(line_id),
  serial_no    text NOT NULL,                                  -- เลขตามใบส่ง ณ ตอนส่ง
  result       text CHECK (result IN ('accepted', 'rejected', 'missing')),
  PRIMARY KEY (delivery_id, unit_id)
);

-- ---------------------------------------------------------------- 4. ประกัน
CREATE TABLE IF NOT EXISTS market.warranty (
  warranty_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id      uuid NOT NULL REFERENCES market.unit(unit_id),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  coverage     text NOT NULL CHECK (coverage IN ('unit', 'install')),
  provider     text NOT NULL,
  months       smallint NOT NULL CHECK (months BETWEEN 1 AND 240),
  terms        text,
  starts_on    date,                                           -- ว่าง = เริ่มนับเมื่อติดตั้งเสร็จ
  ends_on      date,
  void_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT warranty_dates CHECK ((starts_on IS NULL) = (ends_on IS NULL) AND (ends_on IS NULL OR ends_on >= starts_on))
);
CREATE UNIQUE INDEX IF NOT EXISTS warranty_now ON market.warranty (unit_id, coverage) WHERE void_at IS NULL;
CREATE INDEX IF NOT EXISTS warranty_sale ON market.warranty (sale_id);

-- ---------------------------------------------------------------- 5. ช่างและงานช่าง
CREATE TABLE IF NOT EXISTS market.tech (
  tech_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  phone       text NOT NULL CHECK (phone ~ '^\+?[0-9]{9,12}$'),
  skills      text[] NOT NULL CHECK (cardinality(skills) > 0),
  provinces   text[] NOT NULL CHECK (cardinality(provinces) > 0),
  travel_min  smallint NOT NULL DEFAULT 30 CHECK (travel_min BETWEEN 0 AND 240),   -- เผื่อเดินทางไปงานถัดไป
  work_days   smallint[] NOT NULL DEFAULT '{1,2,3,4,5,6}' CHECK (cardinality(work_days) > 0),   -- 0 = อาทิตย์
  work_from   time NOT NULL DEFAULT '08:30',
  work_to     time NOT NULL DEFAULT '17:30',
  active      boolean NOT NULL DEFAULT true,
  link_hash   text UNIQUE,                                     -- ลิงก์งานของช่าง ออกใหม่ = ลิงก์เดิมใช้ไม่ได้
  link_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tech_hours CHECK (work_from < work_to)
);
CREATE INDEX IF NOT EXISTS tech_org ON market.tech (org_id) WHERE active;
CREATE TABLE IF NOT EXISTS market.tech_off (tech_id uuid NOT NULL REFERENCES market.tech(tech_id), day date NOT NULL, PRIMARY KEY (tech_id, day));

CREATE TABLE IF NOT EXISTS market.claim (
  claim_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no     text NOT NULL UNIQUE,
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  unit_id      uuid NOT NULL REFERENCES market.unit(unit_id),
  coverage     text NOT NULL CHECK (coverage IN ('unit', 'install')),
  problem      text NOT NULL CHECK (char_length(problem) BETWEEN 5 AND 1000),
  want         text CHECK (want IN ('repair', 'replace', 'refund')),
  -- open แจ้งแล้ว · review ร้านกำลังตรวจ · approved อนุมัติ กำลังดำเนินการ · fixed ทำแล้วรอผู้ซื้อยืนยัน · rejected ไม่รับเคลม · escalated ทีมงานพิจารณา · closed · withdrawn
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'review', 'approved', 'fixed', 'rejected', 'escalated', 'closed', 'withdrawn')),
  remedy       text CHECK (remedy IN ('visit', 'shop', 'replace', 'refund')),
  answer       text CHECK (answer IS NULL OR char_length(answer) <= 500),
  decided_by   text,                                           -- seller · team:<ชื่อ>
  result       text CHECK (result IS NULL OR char_length(result) <= 500),
  new_unit_id  uuid REFERENCES market.unit(unit_id),
  swap         text CHECK (swap IN ('keep', 'new')),           -- ประกันเครื่องใหม่: นับต่อจากเดิม หรือเริ่มใหม่
  change_id    uuid REFERENCES market.sale_change(change_id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  closed_at    timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT claim_remedy CHECK (status NOT IN ('approved', 'fixed', 'closed') OR remedy IS NOT NULL)
);
CREATE SEQUENCE IF NOT EXISTS market.claim_seq;
ALTER TABLE market.claim ALTER COLUMN claim_no SET DEFAULT 'CL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.claim_seq')::text, 5, '0');
CREATE UNIQUE INDEX IF NOT EXISTS claim_one ON market.claim (unit_id) WHERE status IN ('open', 'review', 'approved', 'fixed', 'escalated');
CREATE INDEX IF NOT EXISTS claim_sale ON market.claim (sale_id);

CREATE SEQUENCE IF NOT EXISTS market.job_seq;
CREATE TABLE IF NOT EXISTS market.job (
  job_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_no       text NOT NULL UNIQUE DEFAULT 'SV-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.job_seq')::text, 5, '0'),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  line_id      uuid NOT NULL REFERENCES market.sale_line(line_id),
  claim_id     uuid REFERENCES market.claim(claim_id),
  kind         text NOT NULL CHECK (kind IN ('install', 'repair')),
  skill        text NOT NULL,
  qty          smallint NOT NULL CHECK (qty > 0),
  minutes      smallint NOT NULL CHECK (minutes BETWEEN 15 AND 720),
  fee          numeric(18,2) NOT NULL CHECK (fee >= 0),
  incl         text,
  -- waiting รอนัด · booked นัดแล้ว · working กำลังทำ · hold พัก · review รอผู้ซื้อตรวจรับ · rework ต้องแก้งาน รอนัดใหม่ · accepted ตรวจรับแล้ว · cancelled
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'booked', 'working', 'hold', 'review', 'rework', 'accepted', 'cancelled')),
  tech_id      uuid REFERENCES market.tech(tech_id),
  starts_at    timestamptz,
  ends_at      timestamptz,
  busy         tstzrange,                                      -- เวลางาน + เผื่อเดินทาง
  started_at   timestamptz,
  hold_why     text CHECK (hold_why IN ('extra', 'declined', 'stopped')),
  hold_note    text CHECK (hold_note IS NULL OR char_length(hold_note) <= 300),
  test_note    text CHECK (test_note IS NULL OR char_length(test_note) <= 500),
  unit_ids     uuid[] NOT NULL DEFAULT '{}',
  submitted_at timestamptz,
  reworks      smallint NOT NULL DEFAULT 0,
  rework_note  text CHECK (rework_note IS NULL OR char_length(rework_note) <= 500),
  accepted_at  timestamptz,
  accepted_by  text CHECK (accepted_by IN ('buyer', 'seller')),
  closed_note  text CHECK (closed_note IS NULL OR char_length(closed_note) <= 300),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_time CHECK (status NOT IN ('booked', 'working', 'hold') OR (tech_id IS NOT NULL AND busy IS NOT NULL AND ends_at > starts_at)),
  CONSTRAINT job_hold CHECK ((status = 'hold') = (hold_why IS NOT NULL)),
  CONSTRAINT job_accepted CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CONSTRAINT job_claim CHECK ((kind = 'repair') = (claim_id IS NOT NULL)),
  CONSTRAINT job_no_overlap EXCLUDE USING gist (tech_id WITH =, busy WITH &&) WHERE (status IN ('booked', 'working', 'hold'))
);
CREATE INDEX IF NOT EXISTS job_sale ON market.job (sale_id);
CREATE INDEX IF NOT EXISTS job_org ON market.job (org_id, status, starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS job_claim_once ON market.job (claim_id) WHERE claim_id IS NOT NULL AND status <> 'cancelled';
ALTER TABLE market.sale_extra ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES market.job(job_id);   -- ค่าใช้จ่ายเพิ่มของงานช่าง เข้ายอดเมื่อตรวจรับงาน
CREATE INDEX IF NOT EXISTS sale_extra_job ON market.sale_extra (job_id) WHERE job_id IS NOT NULL;
ALTER TABLE market.sale_charge ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES market.job(job_id);
CREATE UNIQUE INDEX IF NOT EXISTS sale_charge_job_once ON market.sale_charge (job_id) WHERE job_id IS NOT NULL AND kind = 'install';

-- รูปก่อนและหลังทำงาน เก็บใน logistics.work_file (แก้และลบไม่ได้)
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return', 'border_from', 'border_to', 'border_release', 'border_permit', 'extra', 'claim', 'payment', 'market_job_before', 'market_job_after'));

GRANT SELECT, INSERT, UPDATE, DELETE ON market.unit, market.tech_off TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON market.delivery_unit, market.warranty, market.tech, market.job, market.claim TO agrolink_app;
GRANT USAGE ON SEQUENCE market.job_seq, market.claim_seq TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 7 (เครื่องใช้ไฟฟ้า)' AS result, (SELECT count(*) FROM market.category WHERE group_code = 'appliance') AS new_categories, (SELECT count(*) FROM market.unit) AS units,
  (SELECT count(*) FROM market.job) AS jobs, (SELECT count(*) FROM market.switch s JOIN market.category k USING (category_code) WHERE k.group_code = 'appliance' AND s.enabled) AS new_switches_on;
