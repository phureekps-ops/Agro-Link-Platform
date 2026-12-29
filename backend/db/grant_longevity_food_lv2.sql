-- AgroLink Longevity ช่วง 1 ส่วนที่ 2: หมวดอาหารเพิ่ม ส่วนประกอบและสารก่อภูมิแพ้ ข้อจำกัดอาหารของผู้รับ และรถคันเดียวส่งหลายบ้าน (DEPLOY 159)
-- รันหลัง grant_longevity_family_lv1.sql · รันซ้ำได้ · ไม่ลบข้อมูล
-- หมวดใหม่เริ่มแบบปิดเหมือนหมวดอื่น (market.switch) ส่วนกลางเปิดเองทีละพื้นที่
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('family.recipient') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_longevity_family_lv1.sql ก่อน'; END IF;
  IF to_regclass('logistics.local_job') IS NULL OR to_regclass('logistics.work_stop') IS NULL THEN RAISE EXCEPTION 'ต้องรันไฟล์เรียกรถในพื้นที่ (ut2) ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- หมวดอาหารเพิ่ม
-- food_info: none ไม่ใช่อาหาร · optional กรอกหรือไม่ก็ได้ (ไม่กรอก = ผู้ซื้อเห็นว่าร้านยังไม่ได้แจ้ง) · required ต้องแจ้งส่วนประกอบก่อนเปิดขาย
ALTER TABLE market.category ADD COLUMN IF NOT EXISTS food_info text NOT NULL DEFAULT 'none';
ALTER TABLE market.category DROP CONSTRAINT IF EXISTS category_food_info;
ALTER TABLE market.category ADD CONSTRAINT category_food_info CHECK (food_info IN ('none', 'optional', 'required'));
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by, food_info) VALUES
  ('food_rice',  'fresh', 'ข้าวและธัญพืช', 'ข้าวสาร ข้าวกล้อง ข้าวเหนียว ถั่ว และธัญพืช บรรจุถุงหรือชั่งกิโลกรัม', 'rice_produce', 25, 'system', 'optional'),
  ('food_egg',   'fresh', 'ไข่', 'ไข่ไก่ ไข่เป็ด ไข่นกกระทา ขายเป็นแผงหรือแพ็ก', 'other', 26, 'system', 'optional'),
  ('food_dairy', 'fresh', 'นมและผลิตภัณฑ์นม', 'นมพาสเจอร์ไรส์ นมยูเอชที โยเกิร์ต เนย ชีส', 'other', 27, 'system', 'required'),
  ('fresh_fish', 'fresh', 'ปลาน้ำจืด', 'ปลานิล ปลาทับทิม ปลาดุก ปลาช่อน และปลาน้ำจืดอื่น สดหรือแช่แข็ง', 'seafood', 28, 'system', 'optional'),
  ('food_ready', 'fresh', 'อาหารปรุงสำเร็จ', 'อาหารพร้อมกินหรืออุ่นกิน ปรุงและบรรจุโดยร้าน', 'other', 29, 'system', 'required')
ON CONFLICT (category_code) DO NOTHING;
UPDATE market.category SET food_info = 'optional' WHERE food_info = 'none' AND category_code IN ('fresh_seafood', 'fresh_chicken', 'fresh_pork', 'fresh_fruit', 'fresh_vegetable');
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, v.units, true, v.expiry, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('food_rice', ARRAY['ถุง', 'กระสอบ', 'กก.'], false, '[{"key":"kind","label":"ชนิด","type":"text","required":true,"max":80,"help":"เช่น ข้าวหอมมะลิ ข้าวกล้อง ถั่วเขียว"},{"key":"form","label":"รูปแบบ","type":"select","options":["ข้าวขาว","ข้าวกล้อง","ข้าวเหนียว","ถั่วและธัญพืชอื่น"],"required":true},{"key":"crop_year","label":"ปีการผลิต","type":"text","max":20},{"key":"origin","label":"แหล่งปลูก","type":"text","max":80},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.1,"max":2000}]'),
    ('food_egg', ARRAY['แผง', 'แพ็ก', 'ฟอง'], true, '[{"key":"kind","label":"ชนิด","type":"select","options":["ไข่ไก่","ไข่เป็ด","ไข่นกกระทา","ไข่เค็ม","อื่น ๆ"],"required":true},{"key":"size","label":"เบอร์หรือขนาด","type":"text","max":40,"help":"เช่น เบอร์ 2"},{"key":"count","label":"จำนวนฟองต่อหน่วยขาย","type":"number","unit":"ฟอง","required":true,"min":1,"max":500},{"key":"farm","label":"ฟาร์ม","type":"text","max":80}]'),
    ('food_dairy', ARRAY['ขวด', 'กล่อง', 'ถุง', 'แพ็ก'], true, '[{"key":"kind","label":"ชนิด","type":"text","required":true,"max":80,"help":"เช่น นมพาสเจอร์ไรส์รสจืด"},{"key":"heat","label":"การผ่านความร้อน","type":"select","options":["พาสเจอร์ไรส์","สเตอริไลส์","ยูเอชที","อื่น ๆ"],"required":true},{"key":"volume","label":"ปริมาณสุทธิต่อหน่วยขาย","type":"text","required":true,"max":40,"help":"เช่น 830 มล."},{"key":"fda_no","label":"เลขสารบบอาหาร (อย.)","type":"text","max":40}]'),
    ('fresh_fish', ARRAY['กก.', 'ตัว', 'กล่อง'], true, '[{"key":"kind","label":"ชนิดปลา","type":"text","required":true,"max":80,"help":"เช่น ปลานิล"},{"key":"state","label":"สภาพ","type":"select","options":["เป็น","สด","แช่แข็ง"],"required":true},{"key":"cut","label":"การตัดแต่ง","type":"select","options":["ทั้งตัว","ขอดเกล็ดควักไส้","แล่เนื้อ","หั่นชิ้น"],"required":true},{"key":"size","label":"ขนาด","type":"text","max":60,"help":"เช่น ตัวละ 700-900 กรัม"},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.1,"max":2000}]'),
    ('food_ready', ARRAY['ชุด', 'กล่อง', 'ถุง', 'กก.'], true, '[{"key":"kind","label":"ประเภทอาหาร","type":"text","required":true,"max":80,"help":"เช่น แกงจืด ต้มจับฉ่าย ข้าวต้ม"},{"key":"serve","label":"วิธีกิน","type":"select","options":["กินได้ทันที","อุ่นก่อนกิน"],"required":true},{"key":"texture","label":"ความนุ่ม","type":"select","options":["ปกติ","นุ่ม เคี้ยวง่าย","บดละเอียด"]},{"key":"spicy","label":"รสเผ็ด","type":"select","options":["ไม่เผ็ด","เผ็ดน้อย","เผ็ด"],"required":true},{"key":"serving","label":"กินได้กี่คน","type":"number","unit":"คน","min":1,"max":50},{"key":"net_g","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กรัม","required":true,"min":1,"max":50000}]')
  ) v(code, units, expiry, fields)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- ส่วนประกอบของสินค้า (ร้านเป็นผู้แจ้ง)
-- รหัสใน contains / may_contain ตรวจโดย lib/foodInfo.js · ไม่มีแถว = ร้านยังไม่ได้แจ้ง ระบบไม่เดาว่าไม่มี
CREATE TABLE IF NOT EXISTS market.product_food (
  product_id   uuid PRIMARY KEY REFERENCES market.product(product_id),
  ingredients  text NOT NULL CHECK (char_length(ingredients) BETWEEN 2 AND 1000),
  contains     text[] NOT NULL DEFAULT '{}',
  may_contain  text[] NOT NULL DEFAULT '{}',
  storage      text CHECK (char_length(storage) <= 300),
  updated_by   text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_food_once CHECK (NOT contains && may_contain)
);

-- ---------------------------------------------------------------- อาหารที่ผู้รับแพ้หรือไม่กิน (ข้อมูลอ่อนไหว)
-- เก็บเมื่อผู้รับยินยอมแล้วเท่านั้น · ร้านและ CEO ไม่เห็น · ลบได้ทุกเมื่อ และลบทันทีเมื่อผู้รับหยุดรับ เปลี่ยนเบอร์ หรือถูกลบ
CREATE TABLE IF NOT EXISTS family.diet (
  recipient_id uuid PRIMARY KEY REFERENCES family.recipient(recipient_id),
  tags         text[] NOT NULL CHECK (cardinality(tags) BETWEEN 1 AND 30),
  agreed_how   text NOT NULL CHECK (agreed_how IN ('code', 'link', 'self')),
  agreed_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE family.recipient ADD COLUMN IF NOT EXISTS diet_hash text;           -- รหัสยืนยันผูกกับรายการที่ขอ ตัวรายการยังไม่ถูกเก็บจนกว่าผู้รับบอกรหัส
ALTER TABLE family.recipient ADD COLUMN IF NOT EXISTS diet_until timestamptz;
ALTER TABLE family.recipient ADD COLUMN IF NOT EXISTS diet_tries smallint NOT NULL DEFAULT 0;
ALTER TABLE market.plan ADD COLUMN IF NOT EXISTS diet_ok text[] NOT NULL DEFAULT '{}';   -- คำเตือนที่ผู้ซื้อรับทราบแล้วของแผนนี้

-- ---------------------------------------------------------------- รถคันเดียวส่งหลายบ้าน (งานเรียกรถในพื้นที่ของร้าน)
CREATE TABLE IF NOT EXISTS market.truck_sale (
  job_id       uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  stop_id      uuid NOT NULL REFERENCES logistics.work_stop(stop_id),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'arrived', 'returned', 'problem', 'cancelled')),
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  why          text CHECK (char_length(why) <= 300),
  created_by   text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, sale_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS truck_sale_once ON market.truck_sale (sale_id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS truck_sale_open ON market.truck_sale (job_id) WHERE status IN ('waiting', 'sent');

GRANT SELECT, INSERT, UPDATE ON market.product_food, market.truck_sale TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON family.diet TO agrolink_app;

SELECT 'พร้อมใช้: Longevity ช่วง 1 ส่วนที่ 2' AS result, (SELECT count(*) FROM market.category WHERE category_code IN ('food_rice', 'food_egg', 'food_dairy', 'fresh_fish', 'food_ready')) AS new_categories,
  (SELECT count(*) FROM market.switch WHERE category_code IN ('food_rice', 'food_egg', 'food_dairy', 'fresh_fish', 'food_ready') AND enabled) AS new_switches_on;
