-- ตลาดสดอำเภอและสินค้าเพื่อสุขภาพ รอบ 1 (District Fresh Market & Healthy Local Products SDS v1.0)
-- หลักฐานรับรองของสินค้า ที่มาของสินค้าพื้นเมือง หมวดน้ำผึ้ง สมุนไพร อาหารพื้นบ้าน และสวิตช์เปิดทีละอำเภอ
-- รันหลัง grant_market_smart_stall_ss5.sql · รันซ้ำได้ · เพิ่มอย่างเดียว
--   ทุกอย่างเริ่มที่ปิด: ไม่มีอำเภอใดเปิด หมวดใหม่ยังไม่เปิดขายจนกว่าส่วนกลางเปิดสวิตช์หมวด
--   ตรารับรองขึ้นเมื่อส่วนกลางตรวจแล้วเท่านั้น หมดอายุแล้วหายเอง (คิดตอนอ่าน ไม่ต้องรอรอบงาน)
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.coupon') IS NULL OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'stall_page' AND column_name = 'on_map') THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss5.sql ก่อน'; END IF;
  IF to_regclass('market.product_food') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_longevity_food_lv2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. หมวดสินค้าใหม่ (ปิดอยู่ เปิดที่ แอดมิน › ตลาดและประมูล)
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by, food_info) VALUES
  ('food_honey', 'fresh', 'น้ำผึ้ง', 'น้ำผึ้งและผลิตภัณฑ์จากผึ้งที่กินได้', 'other', 31, 'system', 'required'),
  ('food_herb', 'fresh', 'สมุนไพรและเครื่องเทศ', 'สมุนไพรสดหรือแห้งที่ใช้เป็นอาหาร ชาสมุนไพร และเครื่องเทศ ไม่รวมยา', 'other', 32, 'system', 'required'),
  ('food_local', 'fresh', 'อาหารพื้นบ้านและของฝาก', 'อาหารแห้ง ขนม และของกินประจำถิ่น เช่น OTOP', 'other', 33, 'system', 'required')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, v.units, true, true, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('food_honey', '[{"key":"kind","label":"ชนิดน้ำผึ้ง","type":"text","required":true,"max":80,"help":"เช่น น้ำผึ้งดอกลำไย"},{"key":"net","label":"ปริมาณสุทธิต่อหน่วย","type":"text","required":true,"max":40,"help":"เช่น 500 กรัม"},{"key":"fda_no","label":"เลข อย. บนฉลาก","type":"text","max":40},{"key":"keep","label":"อายุเก็บรักษา","type":"text","max":60}]', ARRAY['ขวด', 'กก.', 'ลัง']),
    ('food_herb', '[{"key":"kind","label":"ชนิดสมุนไพร","type":"text","required":true,"max":80,"help":"เช่น ขมิ้นชันแห้ง ใบเตยสด"},{"key":"form","label":"ลักษณะ","type":"select","options":["สด","แห้ง","ผง","ชาชง"],"required":true},{"key":"net","label":"ปริมาณสุทธิต่อหน่วย","type":"text","max":40},{"key":"fda_no","label":"เลข อย. บนฉลาก","type":"text","max":40}]', ARRAY['กก.', 'ถุง', 'กล่อง', 'กำ']),
    ('food_local', '[{"key":"kind","label":"ชนิดสินค้า","type":"text","required":true,"max":80,"help":"เช่น หมูยอ ขนมนางเล็ด"},{"key":"net","label":"ปริมาณสุทธิต่อหน่วย","type":"text","max":40},{"key":"fda_no","label":"เลข อย. บนฉลาก","type":"text","max":40},{"key":"keep","label":"วิธีและอายุเก็บรักษา","type":"text","max":120}]', ARRAY['ถุง', 'แพ็ก', 'กล่อง', 'ชิ้น', 'กก.'])
  ) v(code, fields, units)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. หลักฐานของสินค้า
CREATE TABLE IF NOT EXISTS market.proof (
  proof_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  kind         text NOT NULL CONSTRAINT proof_kind CHECK (kind IN ('organic', 'gap', 'residue', 'happy_egg', 'food_permit')),
  issuer       text NOT NULL CHECK (char_length(issuer) BETWEEN 2 AND 200),          -- ผู้ออกใบรับรอง หรือห้องปฏิบัติการ
  doc_no       text CHECK (char_length(doc_no) BETWEEN 2 AND 80),
  scope        text NOT NULL CHECK (char_length(scope) BETWEEN 2 AND 500),           -- ขอบข่ายที่รับรอง ผลตรวจ หรือวิธีเลี้ยง
  tested_on    date,                                                                  -- วันที่ตรวจ (ผลตรวจสารตกค้าง)
  valid_until  date,
  lot_id       uuid REFERENCES market.lot(lot_id),                                    -- ผลตรวจใช้ได้กับรุ่นที่ตรวจเท่านั้น
  status       text NOT NULL DEFAULT 'pending' CONSTRAINT proof_status CHECK (status IN ('pending', 'verified', 'rejected', 'revoked', 'withdrawn')),
  review_note  text CHECK (char_length(review_note) <= 500),
  reviewed_by  text,
  reviewed_at  timestamptz,
  warned       smallint,                                                              -- เตือนก่อนหมดอายุไปแล้วที่กี่วัน (0 = แจ้งว่าหมดแล้ว)
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT proof_lot CHECK ((kind = 'residue') = (lot_id IS NOT NULL) AND (kind = 'residue') = (tested_on IS NOT NULL)),
  CONSTRAINT proof_until CHECK (kind = 'residue' OR valid_until IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS proof_org ON market.proof (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS proof_wait ON market.proof (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS proof_until_idx ON market.proof (valid_until) WHERE status = 'verified';
CREATE TABLE IF NOT EXISTS market.proof_product (
  proof_id   uuid NOT NULL REFERENCES market.proof(proof_id),
  product_id uuid NOT NULL REFERENCES market.product(product_id),
  PRIMARY KEY (proof_id, product_id)
);
CREATE INDEX IF NOT EXISTS proof_product_of ON market.proof_product (product_id);
CREATE TABLE IF NOT EXISTS market.proof_file (
  proof_id uuid NOT NULL REFERENCES market.proof(proof_id),
  file_id  uuid NOT NULL REFERENCES storage.file_object(file_id),
  PRIMARY KEY (proof_id, file_id)
);

-- ---------------------------------------------------------------- 3. ที่มาของสินค้า (ร้านแจ้งเอง ไม่ใช่ตรารับรอง)
CREATE TABLE IF NOT EXISTS market.product_origin (
  product_id  uuid PRIMARY KEY REFERENCES market.product(product_id),
  maker       text NOT NULL CHECK (char_length(maker) BETWEEN 2 AND 120),             -- ชื่อฟาร์ม กลุ่ม หรือผู้ผลิต
  subdistrict text CHECK (char_length(subdistrict) <= 80),
  district    text NOT NULL CHECK (district ~ '^TH-[0-9]{2}-[0-9]{2}$'),
  local       boolean NOT NULL DEFAULT false,                                         -- สินค้าพื้นเมืองหรือของดีประจำถิ่น
  story       text CHECK (char_length(story) <= 300),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 4. สวิตช์: เปิดทั้งระบบ และเปิดทีละอำเภอ
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS healthy_open boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS market.healthy_area (
  district   text PRIMARY KEY CHECK (district ~ '^TH-[0-9]{2}-[0-9]{2}$'),
  open       boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON market.proof, market.product_origin, market.healthy_area TO agrolink_app;
GRANT SELECT, INSERT ON market.proof_product, market.proof_file TO agrolink_app;
GRANT DELETE ON market.product_origin TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ตลาดสดอำเภอและสินค้าเพื่อสุขภาพ รอบ 1' AS result, (SELECT count(*) FROM market.category WHERE category_code IN ('food_honey', 'food_herb', 'food_local')) AS new_categories,
  (SELECT healthy_open FROM market.setting WHERE id = 1) AS open_now;
