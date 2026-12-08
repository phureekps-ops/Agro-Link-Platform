-- ============================================================
-- ระบบจัดซื้อวัตถุดิบอาหารสัตว์ ระยะ F1 (Foundation) — 2026-12 : ต่อยอดระบบรวบรวมข้าว (ไม่สร้าง Procurement Engine ซ้ำ)
--   1. บทบาท FeedSupplier "ผู้ขายวัตถุดิบอาหารสัตว์" (บทบาทรวม) + ประเภทย่อยในโปรไฟล์ผู้ขาย
--      (ผู้นำเข้า / ผู้ค้าส่ง / โรงงานแปรรูป / กลุ่มเกษตรกร / ผู้รวบรวม / ผู้ค้า / อื่น ๆ)
--   2. ทะเบียนสินค้า (commodity): ข้าว + วัตถุดิบอาหารสัตว์ 10 ชนิด — แอดมินเพิ่ม/ปิดได้เองโดยไม่แก้โค้ด
--      แต่ละสินค้าผูกแม่แบบคุณภาพ (product_spec หมวดใหม่ feed_material) — ค่า min/max เว้นว่างให้ผู้ซื้อกำหนดตามโรงงาน
--   3. หน่วยและการแปลงหน่วย (commodity_unit): ทุกธุรกรรมเก็บหน่วยต้นฉบับ + ค่าที่แปลงเป็นตัน
--   4. ข้อมูลโรงงานของผู้ซื้อ (buyer_factory): ต่อจากจุดรับสินค้าเดิม — ประเภทโรงงาน กำลังผลิต ความจุคลัง
--   5. สินค้าพร้อมขาย/กำลังผลิตของผู้ขาย (supply_listing)
--   6. พยากรณ์ความต้องการรายเดือน (demand_forecast) — ความลับของผู้ซื้อ แยกจากความต้องการซื้อจริงชัดเจน
-- รันหลัง grant_rice_procurement_phase3.sql · รันซ้ำได้
-- ============================================================

-- 1. บทบาทใหม่ (แนวเดียวกับ RiceCollector ใน grant_rice_procurement.sql)
DO $$
DECLARE d text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'organization_org_type_check' AND conrelid = 'identity.organization'::regclass;
  IF d IS NOT NULL AND position('FeedSupplier' IN d) = 0 THEN
    EXECUTE 'ALTER TABLE identity.organization DROP CONSTRAINT organization_org_type_check';
    EXECUTE 'ALTER TABLE identity.organization ADD CONSTRAINT organization_org_type_check '
      || replace(d, 'ARRAY[', 'ARRAY[''FeedSupplier''::text, ');
  END IF;
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'organization_role_role_type_check' AND conrelid = 'identity.organization_role'::regclass;
  IF d IS NOT NULL AND position('FeedSupplier' IN d) = 0 THEN
    EXECUTE 'ALTER TABLE identity.organization_role DROP CONSTRAINT organization_role_role_type_check';
    EXECUTE 'ALTER TABLE identity.organization_role ADD CONSTRAINT organization_role_role_type_check '
      || replace(d, 'ARRAY[', 'ARRAY[''FeedSupplier''::text, ');
  END IF;
END $$;
-- ผู้ขายวัตถุดิบอาหารสัตว์เสนอขายในความต้องการซื้อได้ (ผู้ซื้อเลือกเปิดรับเอง)
ALTER TABLE procurement.sourcing_round DROP CONSTRAINT IF EXISTS sourcing_round_supplier_types_check;
ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_supplier_types_check
  CHECK (cardinality(supplier_types) >= 1 AND supplier_types <@ ARRAY['Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier']::text[]);
ALTER TABLE procurement.sourcing_offer DROP CONSTRAINT IF EXISTS sourcing_offer_supplier_type_check;
ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_supplier_type_check
  CHECK (supplier_type IN ('Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier'));

CREATE TABLE IF NOT EXISTS procurement.supplier_profile (
  org_id       uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  subtypes     text[] NOT NULL DEFAULT '{}'
               CHECK (subtypes <@ ARRAY['importer', 'wholesaler', 'processor', 'farmer_group', 'collector', 'trader', 'other']::text[]),
  description  text CHECK (description IS NULL OR char_length(description) <= 1000),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- 2. แม่แบบคุณภาพหมวดใหม่ "วัตถุดิบอาหารสัตว์"
ALTER TABLE procurement.product_spec DROP CONSTRAINT IF EXISTS product_spec_category_check;
ALTER TABLE procurement.product_spec ADD CONSTRAINT product_spec_category_check
  CHECK (category IN ('input_product', 'produce', 'processed_good', 'machinery_service', 'feed_material', 'other'));

CREATE TABLE IF NOT EXISTS procurement.commodity (
  commodity_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  name_th          text NOT NULL CHECK (char_length(name_th) BETWEEN 2 AND 120),
  name_en          text CHECK (name_en IS NULL OR char_length(name_en) <= 120),
  domain           text NOT NULL DEFAULT 'feed' CHECK (domain IN ('rice', 'feed', 'other')),
  category         text NOT NULL CHECK (category IN ('grain', 'energy', 'protein', 'protein_energy', 'by_product', 'fat', 'mineral', 'other')),
  forms            text[] NOT NULL DEFAULT '{}',
  grades           text[] NOT NULL DEFAULT '{}',
  default_unit     text NOT NULL DEFAULT 'ton',
  standard_packaging text CHECK (standard_packaging IS NULL OR char_length(standard_packaging) <= 200),
  storage_requirements text CHECK (storage_requirements IS NULL OR char_length(storage_requirements) <= 500),
  shelf_life_days  integer CHECK (shelf_life_days IS NULL OR shelf_life_days > 0),
  spec_id          uuid REFERENCES procurement.product_spec(spec_id),
  active           boolean NOT NULL DEFAULT true,
  sort_order       integer NOT NULL DEFAULT 100,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- 3. หน่วย: commodity_id ว่าง = ใช้ได้ทุกสินค้า · ใส่ = เฉพาะสินค้านั้น (เช่น กระสอบ 50 กก. หรือ ลิตรของน้ำมันตามความหนาแน่น)
CREATE TABLE IF NOT EXISTS procurement.commodity_unit (
  unit_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  commodity_id   uuid REFERENCES procurement.commodity(commodity_id),
  unit_code      text NOT NULL CHECK (unit_code ~ '^[a-z0-9_]{1,20}$'),
  name_th        text NOT NULL CHECK (char_length(name_th) BETWEEN 1 AND 60),
  tons_per_unit  numeric(18,9) NOT NULL CHECK (tons_per_unit > 0),
  active         boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS commodity_unit_once
  ON procurement.commodity_unit (COALESCE(commodity_id, '00000000-0000-0000-0000-000000000000'::uuid), unit_code);

-- แม่แบบคุณภาพเริ่มต้น (ชื่อค่าที่ตรวจ + หน่วย + วิธีทดสอบ — ค่าเกณฑ์ให้ผู้ซื้อ/แอดมินกำหนดเอง)
INSERT INTO procurement.product_spec (spec_code, version, name, category, unit, description, parameters, status, activated_at)
SELECT v.code, 1, v.name, 'feed_material', 'ตัน',
       'แม่แบบเริ่มต้น — ค่าต่ำสุด/สูงสุดเว้นว่าง ให้ผู้ซื้อกำหนดตามข้อกำหนดของโรงงานและมาตรฐานกฎหมาย', v.params::jsonb, 'active', now()
  FROM (VALUES
    ('FEED-CORN-Q', 'ข้าวโพดเลี้ยงสัตว์', '[{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"FM","name":"สิ่งเจือปน","unit":"%","min":null,"max":null,"required":true},{"key":"BROKEN","name":"เมล็ดแตก","unit":"%","min":null,"max":null,"required":true},{"key":"AFLA","name":"อะฟลาท็อกซิน","unit":"ppb","min":null,"max":null,"required":true},{"key":"TW","name":"น้ำหนักต่อปริมาตร (Test Weight)","unit":"kg/hl","min":null,"max":null,"required":false}]'),
    ('FEED-SBM-Q', 'กากถั่วเหลือง', '[{"key":"PROTEIN","name":"โปรตีน","unit":"%","min":null,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"FAT","name":"ไขมัน","unit":"%","min":null,"max":null,"required":false},{"key":"FIBER","name":"เยื่อใย","unit":"%","min":null,"max":null,"required":true},{"key":"ASH","name":"เถ้า","unit":"%","min":null,"max":null,"required":false},{"key":"UREASE","name":"Urease Activity","unit":"ΔpH","min":null,"max":null,"required":true},{"key":"SALMONELLA","name":"Salmonella (0 = ไม่พบ)","unit":"พบ/25g","min":null,"max":null,"required":false}]'),
    ('FEED-RICEBRAN-Q', 'รำข้าว', '[{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"PROTEIN","name":"โปรตีน","unit":"%","min":null,"max":null,"required":true},{"key":"FAT","name":"ไขมัน","unit":"%","min":null,"max":null,"required":true},{"key":"FIBER","name":"เยื่อใย","unit":"%","min":null,"max":null,"required":true},{"key":"AV","name":"Acid Value","unit":"mg KOH/g","min":null,"max":null,"required":false},{"key":"FFA","name":"กรดไขมันอิสระ","unit":"%","min":null,"max":null,"required":false}]'),
    ('FEED-BROKEN-Q', 'ข้าวหัก', '[{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"FM","name":"สิ่งเจือปน","unit":"%","min":null,"max":null,"required":true},{"key":"AFLA","name":"อะฟลาท็อกซิน","unit":"ppb","min":null,"max":null,"required":false}]'),
    ('FEED-RICEPOL-Q', 'ปลายข้าว', '[{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"FM","name":"สิ่งเจือปน","unit":"%","min":null,"max":null,"required":true},{"key":"AFLA","name":"อะฟลาท็อกซิน","unit":"ppb","min":null,"max":null,"required":false}]'),
    ('FEED-FISHMEAL-Q', 'ปลาป่น', '[{"key":"PROTEIN","name":"โปรตีน","unit":"%","min":null,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"FAT","name":"ไขมัน","unit":"%","min":null,"max":null,"required":false},{"key":"ASH","name":"เถ้า","unit":"%","min":null,"max":null,"required":false},{"key":"SALT","name":"เกลือ","unit":"%","min":null,"max":null,"required":true},{"key":"TVBN","name":"TVB-N","unit":"mg/100g","min":null,"max":null,"required":false}]'),
    ('FEED-TAPIOCA-Q', 'มันสำปะหลังเส้น', '[{"key":"STARCH","name":"แป้ง","unit":"%","min":null,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"FIBER","name":"เยื่อใย","unit":"%","min":null,"max":null,"required":false},{"key":"SAND","name":"ทราย/ซิลิกา","unit":"%","min":null,"max":null,"required":true}]'),
    ('FEED-DDGS-Q', 'DDGS', '[{"key":"PROTEIN","name":"โปรตีน","unit":"%","min":null,"max":null,"required":true},{"key":"FAT","name":"ไขมัน","unit":"%","min":null,"max":null,"required":true},{"key":"FIBER","name":"เยื่อใย","unit":"%","min":null,"max":null,"required":false},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"AFLA","name":"อะฟลาท็อกซิน","unit":"ppb","min":null,"max":null,"required":true}]'),
    ('FEED-WHEAT-Q', 'ข้าวสาลีอาหารสัตว์', '[{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"PROTEIN","name":"โปรตีน","unit":"%","min":null,"max":null,"required":true},{"key":"TW","name":"น้ำหนักต่อปริมาตร (Test Weight)","unit":"kg/hl","min":null,"max":null,"required":false},{"key":"FM","name":"สิ่งเจือปน","unit":"%","min":null,"max":null,"required":true}]'),
    ('FEED-OIL-Q', 'น้ำมันและไขมัน', '[{"key":"FFA","name":"กรดไขมันอิสระ","unit":"%","min":null,"max":null,"required":true},{"key":"MIU","name":"ความชื้น สิ่งเจือปน สารที่ไม่สะพอนิฟาย","unit":"%","min":null,"max":null,"required":true},{"key":"PV","name":"Peroxide Value","unit":"meq/kg","min":null,"max":null,"required":false}]')
  ) AS v(code, name, params)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.product_spec s WHERE s.spec_code = v.code);

INSERT INTO procurement.commodity (code, name_th, name_en, domain, category, forms, default_unit, standard_packaging, storage_requirements, sort_order, spec_id)
SELECT v.code, v.th, v.en, v.domain, v.cat, v.forms::text[], 'ton', v.pack, v.storage, v.sort,
       (SELECT s.spec_id FROM procurement.product_spec s WHERE s.spec_code = v.code || '-Q' AND s.version = 1)
  FROM (VALUES
    ('RICE', 'ข้าว', 'Rice', 'rice', 'grain', '{paddy,milled}', 'กระสอบ 50 กก. / เทกอง', 'แห้ง อากาศถ่ายเท ป้องกันมอด', 10),
    ('FEED-CORN', 'ข้าวโพดเลี้ยงสัตว์', 'Feed corn', 'feed', 'energy', '{}', 'เทกอง / กระสอบ', 'ความชื้นต่ำ ป้องกันเชื้อราและอะฟลาท็อกซิน', 20),
    ('FEED-SBM', 'กากถั่วเหลือง', 'Soybean meal', 'feed', 'protein', '{}', 'กระสอบ 50 กก. / เทกอง', 'แห้ง ป้องกันความชื้น', 30),
    ('FEED-RICEBRAN', 'รำข้าว', 'Rice bran', 'feed', 'by_product', '{}', 'กระสอบ', 'อายุสั้น หืนง่าย ควรใช้เร็ว', 40),
    ('FEED-BROKEN', 'ข้าวหัก', 'Broken rice', 'feed', 'energy', '{}', 'กระสอบ 50 กก.', 'แห้ง ป้องกันมอด', 50),
    ('FEED-RICEPOL', 'ปลายข้าว', 'Rice polish / small brokens', 'feed', 'energy', '{}', 'กระสอบ 50 กก.', 'แห้ง ป้องกันมอด', 60),
    ('FEED-FISHMEAL', 'ปลาป่น', 'Fish meal', 'feed', 'protein', '{}', 'กระสอบ 50 กก.', 'แห้ง เย็น ป้องกันการหืน', 70),
    ('FEED-TAPIOCA', 'มันสำปะหลังเส้น', 'Tapioca chips', 'feed', 'energy', '{}', 'เทกอง', 'แห้ง ป้องกันความชื้นและเชื้อรา', 80),
    ('FEED-DDGS', 'DDGS', 'Distillers dried grains with solubles', 'feed', 'protein_energy', '{}', 'เทกอง / ถุงจัมโบ้', 'แห้ง ป้องกันเชื้อรา', 90),
    ('FEED-WHEAT', 'ข้าวสาลีอาหารสัตว์', 'Feed wheat', 'feed', 'energy', '{}', 'เทกอง', 'ความชื้นต่ำ', 100),
    ('FEED-OIL', 'น้ำมันและไขมัน', 'Oils and fats', 'feed', 'fat', '{}', 'ถัง / รถแท็งก์', 'ปิดสนิท ป้องกันแสงและการหืน', 110)
  ) AS v(code, th, en, domain, cat, forms, pack, storage, sort)
ON CONFLICT (code) DO NOTHING;

INSERT INTO procurement.commodity_unit (commodity_id, unit_code, name_th, tons_per_unit)
SELECT NULL, v.code, v.th, v.f FROM (VALUES ('ton', 'ตัน', 1::numeric), ('kg', 'กิโลกรัม', 0.001::numeric)) AS v(code, th, f)
ON CONFLICT DO NOTHING;
INSERT INTO procurement.commodity_unit (commodity_id, unit_code, name_th, tons_per_unit)
SELECT c.commodity_id, 'bag50', 'กระสอบ 50 กก.', 0.05 FROM procurement.commodity c
 WHERE c.code IN ('RICE', 'FEED-SBM', 'FEED-RICEBRAN', 'FEED-BROKEN', 'FEED-RICEPOL', 'FEED-FISHMEAL')
ON CONFLICT DO NOTHING;
-- น้ำมัน: ค่าเริ่มต้นความหนาแน่นประมาณ 0.92 กก./ลิตร — แอดมินแก้ได้ตามชนิดน้ำมัน
INSERT INTO procurement.commodity_unit (commodity_id, unit_code, name_th, tons_per_unit)
SELECT c.commodity_id, v.code, v.th, v.f FROM procurement.commodity c,
       (VALUES ('liter', 'ลิตร', 0.00092::numeric), ('m3', 'ลูกบาศก์เมตร', 0.92::numeric)) AS v(code, th, f)
 WHERE c.code = 'FEED-OIL'
ON CONFLICT DO NOTHING;

-- 4. โรงงานของผู้ซื้อ (ต่อจากจุดรับสินค้า receiving_point เดิม: ที่อยู่ พิกัด เวลารับ รับเข้าต่อวัน ผู้ติดต่อ)
CREATE TABLE IF NOT EXISTS procurement.buyer_factory (
  point_id                 uuid PRIMARY KEY REFERENCES procurement.receiving_point(point_id),
  factory_type             text NOT NULL CHECK (factory_type IN ('feed_mill', 'integrated_livestock', 'farm_feed', 'rice_packing', 'processing_plant', 'export_warehouse', 'other')),
  production_capacity_tpm  numeric(14,2) CHECK (production_capacity_tpm IS NULL OR production_capacity_tpm > 0),
  monthly_production_t     numeric(14,2) CHECK (monthly_production_t IS NULL OR monthly_production_t >= 0),
  storage_capacity_t       numeric(14,2) CHECK (storage_capacity_t IS NULL OR storage_capacity_t > 0),
  procurement_contact      text CHECK (procurement_contact IS NULL OR char_length(procurement_contact) <= 200),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- 5. สินค้าพร้อมขาย / กำลังผลิตของผู้ขาย (ประกาศให้ผู้ซื้อที่ผ่าน KYB ค้นหาได้)
CREATE TABLE IF NOT EXISTS procurement.supply_listing (
  listing_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES identity.organization(org_id),
  commodity_id      uuid NOT NULL REFERENCES procurement.commodity(commodity_id),
  grade             text CHECK (grade IS NULL OR char_length(grade) <= 80),
  unit_code         text NOT NULL,
  available_qty     numeric(16,3) NOT NULL CHECK (available_qty >= 0),
  expected_qty      numeric(16,3) CHECK (expected_qty IS NULL OR expected_qty >= 0),
  moq_qty           numeric(16,3) CHECK (moq_qty IS NULL OR moq_qty >= 0),
  available_tons    numeric(14,3) NOT NULL CHECK (available_tons >= 0),
  expected_tons     numeric(14,3),
  moq_tons          numeric(14,3),
  quality_certificate text CHECK (quality_certificate IS NULL OR char_length(quality_certificate) <= 300),
  production_source text CHECK (production_source IS NULL OR char_length(production_source) <= 300),
  warehouse_location text NOT NULL CHECK (char_length(warehouse_location) BETWEEN 2 AND 300),
  province          text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 100),
  available_from    date,
  price_indication  numeric(18,2) CHECK (price_indication IS NULL OR price_indication > 0),
  price_basis       text NOT NULL DEFAULT 'ex_warehouse' CHECK (price_basis IN ('ex_warehouse', 'delivered')),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  note              text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supply_listing_search ON procurement.supply_listing (commodity_id, status, province);
CREATE INDEX IF NOT EXISTS supply_listing_org ON procurement.supply_listing (org_id, status);

-- 6. พยากรณ์ความต้องการรายเดือน (ผู้ซื้อเห็นของตน · ทีมงานเห็นภาพรวม · ผู้ขายไม่เห็น)
CREATE TABLE IF NOT EXISTS procurement.demand_forecast (
  forecast_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_org_id    uuid NOT NULL REFERENCES identity.organization(org_id),
  point_id        uuid NOT NULL REFERENCES procurement.receiving_point(point_id),
  commodity_id    uuid NOT NULL REFERENCES procurement.commodity(commodity_id),
  grade           text CHECK (grade IS NULL OR char_length(grade) <= 80),
  forecast_month  date NOT NULL CHECK (extract(day FROM forecast_month) = 1),
  unit_code       text NOT NULL,
  est_qty         numeric(16,3) NOT NULL CHECK (est_qty > 0),
  min_qty         numeric(16,3) CHECK (min_qty IS NULL OR min_qty > 0),
  max_qty         numeric(16,3) CHECK (max_qty IS NULL OR max_qty > 0),
  est_tons        numeric(14,3) NOT NULL CHECK (est_tons > 0),
  min_tons        numeric(14,3),
  max_tons        numeric(14,3),
  target_price    numeric(18,2) CHECK (target_price IS NULL OR target_price > 0),
  required_by     date,
  spec_id         uuid REFERENCES procurement.product_spec(spec_id),
  quality_note    text CHECK (quality_note IS NULL OR char_length(quality_note) <= 1000),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'published', 'closed')),
  revision        integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  published_round_id uuid REFERENCES procurement.sourcing_round(round_id),
  approved_at     timestamptz,
  closed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT demand_forecast_range CHECK ((min_qty IS NULL OR min_qty <= est_qty) AND (max_qty IS NULL OR max_qty >= est_qty))
);
-- โรงงาน/สินค้า/เกรด/เดือน เดียวกัน มีพยากรณ์ที่ยังไม่ปิดได้ 1 รายการ (แก้ไขแทนการสร้างซ้ำ)
CREATE UNIQUE INDEX IF NOT EXISTS demand_forecast_once ON procurement.demand_forecast (point_id, commodity_id, COALESCE(grade, ''), forecast_month)
  WHERE status <> 'closed';
CREATE INDEX IF NOT EXISTS demand_forecast_buyer ON procurement.demand_forecast (buyer_org_id, forecast_month);
CREATE INDEX IF NOT EXISTS demand_forecast_month ON procurement.demand_forecast (forecast_month, commodity_id);

GRANT SELECT, INSERT, UPDATE ON procurement.supplier_profile TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.commodity TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.commodity_unit TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.buyer_factory TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.supply_listing TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.demand_forecast TO agrolink_app;
