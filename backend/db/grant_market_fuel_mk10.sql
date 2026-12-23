-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 10 (MK10) — เชื้อเพลิง — 2026-12
--   1. หมวดเชื้อเพลิง 3 หมวด: น้ำมัน · ก๊าซสำหรับรถ · ก๊าซหุงต้มแบบถัง (ปิดไว้ก่อน)
--   2. market.fuel_type     ชนิดเชื้อเพลิง เปิดขายทีละชนิด (เริ่มปิดทุกชนิด) พร้อมอายุราคาสูงสุดและจำนวนสูงสุดต่อคำสั่งซื้อ
--   3. market.fuel_permit   เอกสารสิทธิ์ขายรายสาขาและรายชนิด ทีมงานตรวจ · ไม่มีหรือหมดอายุ = ขายและจ่ายไม่ได้
--   4. ราคามีวันหมดอายุเสมอ · คำสั่งซื้อใช้ราคาได้ถึง fuel_until เลยแล้วต้องยืนยันราคาใหม่ · หลักฐานการจ่ายใช้ได้ครั้งเดียวต่อสาขา
--   5. รับที่จุดบริการเท่านั้น: ฐานข้อมูลปฏิเสธคำสั่งซื้อเชื้อเพลิงที่ให้จัดส่ง จึงเข้าคิวรถทั่วไปไม่ได้
--   6. ถังก๊าซใช้บัญชีถังเดิม (ช่วง 5) แต่แยกชนิดถังน้ำกับถังก๊าซ
-- รันหลัง grant_market_rental_mk9.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.car_slot') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_rental_mk9.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หมวด
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by) VALUES
  ('fuel_oil', 'fuel', 'น้ำมันเชื้อเพลิง', 'ดีเซล แก๊สโซฮอล์ และเบนซิน รับที่จุดบริการ', 'other', 70, 'system'),
  ('fuel_vehicle_gas', 'fuel', 'ก๊าซสำหรับรถ', 'NGV และ LPG สำหรับรถ เติมที่จุดบริการ', 'other', 71, 'system'),
  ('fuel_lpg', 'fuel', 'ก๊าซหุงต้มแบบถัง', 'ก๊าซหุงต้มบรรจุถัง รับที่ร้าน', 'other', 72, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, v.units, false, false, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('fuel_oil', '[{"key":"service_kind","label":"รูปแบบจุดบริการ","type":"select","options":["สถานีบริการ","จุดจ่ายของสหกรณ์หรือกลุ่ม"],"required":true},{"key":"pickup_rule","label":"เงื่อนไขการรับ","type":"text","max":300,"required":true,"help":"เช่น เติมเข้ารถหรือเครื่องจักรที่หัวจ่ายเท่านั้น"}]', ARRAY['ลิตร']),
    ('fuel_vehicle_gas', '[{"key":"pickup_rule","label":"เงื่อนไขการรับ","type":"text","max":300,"required":true,"help":"เช่น เติมได้เฉพาะรถที่ติดตั้งและตรวจถังแล้ว"}]', ARRAY['ลิตร', 'กก.']),
    ('fuel_lpg', '[{"key":"deal","label":"รูปแบบการขาย","type":"select","options":["แลกถังหรือวางเงินประกันถัง","ขายพร้อมถัง"],"required":true},{"key":"cylinder_owner","label":"เจ้าของถัง","type":"text","max":120,"required":true},{"key":"pickup_rule","label":"เงื่อนไขการรับ","type":"text","max":300,"required":true,"help":"เช่น นำถังเปล่ายี่ห้อเดียวกันมาแลก ตั้งถังตรงระหว่างขนย้าย"}]', ARRAY['ถัง'])
  ) v(code, fields, units)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. ชนิดเชื้อเพลิง
CREATE TABLE IF NOT EXISTS market.fuel_type (
  type_code     text PRIMARY KEY CHECK (type_code ~ '^[a-z][a-z0-9_]{1,39}$'),
  category_code text NOT NULL REFERENCES market.category(category_code),
  name_th       text NOT NULL CHECK (char_length(name_th) BETWEEN 2 AND 80),
  unit          text NOT NULL CHECK (unit IN ('ลิตร', 'กก.', 'ถัง')),
  cylinder      boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT false,                       -- ทีมงานเปิดทีละชนิด
  price_hours   smallint NOT NULL DEFAULT 72 CHECK (price_hours BETWEEN 1 AND 2160),   -- ราคาหนึ่งชุดใช้ได้นานสุดกี่ชั่วโมง
  max_qty       numeric(18,3) CHECK (max_qty IS NULL OR max_qty > 0), -- จำนวนสูงสุดต่อคำสั่งซื้อ ว่าง = ตามที่ร้านกำหนด
  sort_order    smallint NOT NULL DEFAULT 100,
  updated_by    text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type_code, category_code)
);
INSERT INTO market.fuel_type (type_code, category_code, name_th, unit, cylinder, price_hours, sort_order) VALUES
  ('diesel', 'fuel_oil', 'ดีเซล', 'ลิตร', false, 72, 1), ('diesel_b20', 'fuel_oil', 'ดีเซล B20', 'ลิตร', false, 72, 2),
  ('gasohol_95', 'fuel_oil', 'แก๊สโซฮอล์ 95', 'ลิตร', false, 72, 3), ('gasohol_91', 'fuel_oil', 'แก๊สโซฮอล์ 91', 'ลิตร', false, 72, 4),
  ('gasohol_e20', 'fuel_oil', 'แก๊สโซฮอล์ E20', 'ลิตร', false, 72, 5), ('gasohol_e85', 'fuel_oil', 'แก๊สโซฮอล์ E85', 'ลิตร', false, 72, 6), ('gasoline', 'fuel_oil', 'เบนซิน', 'ลิตร', false, 72, 7),
  ('ngv', 'fuel_vehicle_gas', 'NGV สำหรับรถ', 'กก.', false, 72, 20), ('lpg_vehicle', 'fuel_vehicle_gas', 'LPG สำหรับรถ', 'ลิตร', false, 72, 21),
  ('lpg_cooking', 'fuel_lpg', 'ก๊าซหุงต้ม', 'ถัง', true, 720, 30)
ON CONFLICT (type_code) DO NOTHING;

-- ---------------------------------------------------------------- 3. เอกสารสิทธิ์ขายรายสาขา
CREATE TABLE IF NOT EXISTS market.fuel_permit (
  permit_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id    uuid NOT NULL REFERENCES market.branch(branch_id),
  type_codes   text[] NOT NULL CHECK (cardinality(type_codes) BETWEEN 1 AND 20),   -- ชนิดที่ขอ · อนุมัติแล้ว = ชนิดที่ทีมงานให้
  doc_kind     text NOT NULL CHECK (doc_kind IN ('license', 'notice', 'dealer', 'other')),
  doc_no       text NOT NULL CHECK (char_length(doc_no) BETWEEN 2 AND 80),
  issuer       text NOT NULL CHECK (char_length(issuer) BETWEEN 2 AND 150),
  scope        text CHECK (scope IS NULL OR char_length(scope) <= 500),
  valid_until  date,                                                   -- ว่าง = เอกสารไม่มีวันหมดอายุ
  file_id      uuid NOT NULL REFERENCES storage.file_object(file_id),
  status       text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'approved', 'rejected', 'suspended', 'withdrawn')),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  decided_note text CHECK (decided_note IS NULL OR char_length(decided_note) <= 500),
  warned       smallint,                                               -- เตือนใกล้หมดอายุแล้วที่กี่วัน
  CONSTRAINT fuel_permit_decided CHECK (status IN ('asked', 'withdrawn') OR decided_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS fuel_permit_branch ON market.fuel_permit (branch_id, status);
CREATE INDEX IF NOT EXISTS fuel_permit_ask ON market.fuel_permit (created_at) WHERE status = 'asked';
/** สาขานี้มีเอกสารที่ยังใช้ได้สำหรับชนิดนี้หรือไม่ */
CREATE OR REPLACE FUNCTION market.fuel_permitted(p_type text, p_branch uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM market.fuel_permit f WHERE f.branch_id = p_branch AND f.status = 'approved' AND p_type = ANY(f.type_codes) AND (f.valid_until IS NULL OR f.valid_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date))
$$;

-- ---------------------------------------------------------------- 4. สินค้า ราคา และคำสั่งซื้อ
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS fuel_type text REFERENCES market.fuel_type(type_code);
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS net_kg numeric(10,2) CHECK (net_kg IS NULL OR net_kg > 0);       -- น้ำหนักก๊าซสุทธิต่อถัง
ALTER TABLE market.product DROP CONSTRAINT IF EXISTS product_fuel_category;
ALTER TABLE market.product ADD CONSTRAINT product_fuel_category FOREIGN KEY (fuel_type, category_code) REFERENCES market.fuel_type (type_code, category_code);
ALTER TABLE market.quote_line ADD COLUMN IF NOT EXISTS price_until timestamptz;
ALTER TABLE market.sale
  ADD COLUMN IF NOT EXISTS fuel       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fuel_until timestamptz,                     -- ราคาที่ตกลงใช้รับของได้ถึงเวลานี้
  ADD COLUMN IF NOT EXISTS fuel_ask   jsonb;                           -- { until, lines: { line_id: ราคาใหม่ }, total } รอผู้ซื้อยืนยัน
ALTER TABLE market.sale DROP CONSTRAINT IF EXISTS sale_fuel;
ALTER TABLE market.sale ADD CONSTRAINT sale_fuel CHECK (CASE WHEN fuel THEN mode = 'pickup' AND fuel_until IS NOT NULL AND tail_id IS NULL AND plan_id IS NULL AND rfq_id IS NULL ELSE fuel_until IS NULL AND fuel_ask IS NULL END);
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS fuel_type text REFERENCES market.fuel_type(type_code);
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS net_kg numeric(10,2);
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS proof_ref text CHECK (proof_ref IS NULL OR char_length(proof_ref) BETWEEN 3 AND 80);   -- เลขใบเสร็จหรือเลขหัวจ่าย
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS proof_branch uuid REFERENCES market.branch(branch_id);
CREATE UNIQUE INDEX IF NOT EXISTS delivery_proof_once ON market.delivery (proof_branch, lower(proof_ref)) WHERE proof_ref IS NOT NULL;

-- ---------------------------------------------------------------- 5. ถังก๊าซแยกจากถังน้ำ
ALTER TABLE market.tank_type ADD COLUMN IF NOT EXISTS use text NOT NULL DEFAULT 'water' CHECK (use IN ('water', 'gas'));

GRANT SELECT, UPDATE ON market.fuel_type TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON market.fuel_permit TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.fuel_permitted(text, uuid) TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 10 (เชื้อเพลิง)' AS result, (SELECT count(*) FROM market.category WHERE group_code = 'fuel') AS new_categories, (SELECT count(*) FROM market.fuel_type WHERE active) AS types_on,
  (SELECT count(*) FROM market.fuel_permit) AS permits, (SELECT count(*) FROM market.switch s JOIN market.category k USING (category_code) WHERE k.group_code = 'fuel' AND s.enabled) AS new_switches_on;
