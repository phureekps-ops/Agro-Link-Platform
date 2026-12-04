-- ============================================================
-- Collective Procurement ระยะ 1 (ส่วน B) — 2026-12
--   1. โปรไฟล์จุดรับของ (procurement.receiving_point) ของสหกรณ์ผู้ซื้อ: วัน/เวลารับของ ข้อจำกัดรถ
--      น้ำหนักรวมสูงสุด เครื่องชั่ง ความสามารถลงของต่อวัน ผู้ติดต่อ
--      · ผู้ร่วมรอบเลือกจุดรับของตอนเข้าร่วม → เก็บสำเนา (receiving_snapshot) ไว้ที่ผู้ร่วมรอบ
--        ผู้ขาย/ผู้ขนส่งจึงเสนอราคาตามเงื่อนไขที่ประกาศจริง แม้สหกรณ์แก้โปรไฟล์ภายหลัง
--      · ใบส่งสินค้าคัดลอกสำเนาจากผู้ร่วมรอบอัตโนมัติ (trigger) เพื่อพิมพ์เงื่อนไขการรับของ
--   2. คลังสเปกกลาง (procurement.product_spec) ที่ AgroLink ดูแล: รหัสสเปก + เวอร์ชัน
--      · draft → active → retired · เวอร์ชันที่เปิดใช้แล้วแก้เนื้อหาไม่ได้ (ออกเวอร์ชันใหม่แทน)
--      · 1 รหัสสเปกมี active ได้ 1 เวอร์ชัน · รอบรวมออเดอร์อ้างอิงสเปกด้วย group_buy.spec_id
--   3. ตัวอย่างสเปกปุ๋ย 3 สูตร (46-0-0, 15-15-15, 16-20-0) สถานะ draft — ใส่เฉพาะธาตุอาหารตามเกรด
--      ต้องตรวจสอบกับมาตรฐาน/ทะเบียนปุ๋ยทางการก่อนกดเปิดใช้
-- รันหลัง grant_group_buy_approval.sql · รันซ้ำได้
-- ============================================================

-- 1. จุดรับของ -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS procurement.receiving_point (
  point_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES identity.organization(org_id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  address          text NOT NULL CHECK (char_length(address) BETWEEN 10 AND 500),
  province         text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 100),
  lat              numeric(9,6) CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lng              numeric(9,6) CHECK (lng IS NULL OR lng BETWEEN -180 AND 180),
  -- วันรับของ ISO: 1 = จันทร์ … 7 = อาทิตย์
  receiving_days   smallint[] NOT NULL DEFAULT '{1,2,3,4,5}'
                   CHECK (cardinality(receiving_days) BETWEEN 1 AND 7 AND receiving_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  open_time        time NOT NULL DEFAULT '08:00',
  close_time       time NOT NULL DEFAULT '16:00',
  max_vehicle      text NOT NULL DEFAULT 'any' CHECK (max_vehicle IN ('pickup', '6w', '10w', 'trailer', 'any')),
  max_gross_tons   numeric(6,2) CHECK (max_gross_tons IS NULL OR max_gross_tons > 0),
  has_weighbridge  boolean NOT NULL DEFAULT false,
  has_forklift     boolean NOT NULL DEFAULT false,
  unload_tons_per_day numeric(8,2) CHECK (unload_tons_per_day IS NULL OR unload_tons_per_day > 0),
  contact_name     text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_phone    text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  notes            text CHECK (notes IS NULL OR char_length(notes) <= 500),
  is_default       boolean NOT NULL DEFAULT false,
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receiving_point_hours_check CHECK (open_time < close_time)
);
CREATE INDEX IF NOT EXISTS receiving_point_org_idx ON procurement.receiving_point (org_id, active);
CREATE UNIQUE INDEX IF NOT EXISTS receiving_point_one_default
  ON procurement.receiving_point (org_id) WHERE is_default AND active;

/** สำเนาเงื่อนไขการรับของ (ไม่รวมที่อยู่/ผู้ติดต่อ ซึ่งเก็บเป็นคอลัมน์ของผู้ร่วมรอบ/ใบส่งสินค้าอยู่แล้ว) */
CREATE OR REPLACE FUNCTION procurement.receiving_point_snapshot(p_point_id uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'point_id', point_id, 'name', name, 'lat', lat, 'lng', lng,
    'receiving_days', to_jsonb(receiving_days),
    'open_time', to_char(open_time, 'HH24:MI'), 'close_time', to_char(close_time, 'HH24:MI'),
    'max_vehicle', max_vehicle, 'max_gross_tons', max_gross_tons,
    'has_weighbridge', has_weighbridge, 'has_forklift', has_forklift,
    'unload_tons_per_day', unload_tons_per_day, 'notes', notes)
  FROM procurement.receiving_point WHERE point_id = p_point_id
$$;

ALTER TABLE procurement.group_buy_participant
  ADD COLUMN IF NOT EXISTS receiving_point_id uuid REFERENCES procurement.receiving_point(point_id),
  ADD COLUMN IF NOT EXISTS receiving_snapshot jsonb;
ALTER TABLE procurement.group_buy_delivery_note
  ADD COLUMN IF NOT EXISTS receiving_snapshot jsonb;

CREATE OR REPLACE FUNCTION procurement.delivery_note_copy_receiving()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.receiving_snapshot IS NULL THEN
    SELECT receiving_snapshot INTO NEW.receiving_snapshot
      FROM procurement.group_buy_participant WHERE participant_id = NEW.participant_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS delivery_note_copy_receiving ON procurement.group_buy_delivery_note;
CREATE TRIGGER delivery_note_copy_receiving
  BEFORE INSERT ON procurement.group_buy_delivery_note
  FOR EACH ROW EXECUTE FUNCTION procurement.delivery_note_copy_receiving();

-- 2. คลังสเปกกลาง -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS procurement.product_spec (
  spec_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spec_code          text NOT NULL CHECK (spec_code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  category           text NOT NULL DEFAULT 'input_product'
                     CHECK (category IN ('input_product', 'produce', 'processed_good', 'machinery_service', 'other')),
  unit               text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 40),
  pack_size          text CHECK (pack_size IS NULL OR char_length(pack_size) <= 100),
  standard_reference text CHECK (standard_reference IS NULL OR char_length(standard_reference) <= 300),
  description        text CHECK (description IS NULL OR char_length(description) <= 2000),
  -- [{ "key": "N", "name": "ไนโตรเจนทั้งหมด", "unit": "%", "min": 46, "max": null, "required": true }]
  parameters         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(parameters) = 'array'),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  created_by_subject_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  activated_at       timestamptz,
  retired_at         timestamptz,
  CONSTRAINT product_spec_code_version UNIQUE (spec_code, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_spec_one_active ON procurement.product_spec (spec_code) WHERE status = 'active';

-- เวอร์ชันที่เปิดใช้/เลิกใช้แล้ว แก้ได้เฉพาะสถานะ (active → retired) — เนื้อหาคงที่เพื่อให้
-- รอบรวมออเดอร์/ใบส่งสินค้าที่อ้างอิงเวอร์ชันนั้นตรวจรับตามสเปกเดิมได้เสมอ
CREATE OR REPLACE FUNCTION procurement.product_spec_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.spec_code IS DISTINCT FROM OLD.spec_code OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.name IS DISTINCT FROM OLD.name OR NEW.category IS DISTINCT FROM OLD.category
    OR NEW.unit IS DISTINCT FROM OLD.unit OR NEW.pack_size IS DISTINCT FROM OLD.pack_size
    OR NEW.standard_reference IS DISTINCT FROM OLD.standard_reference
    OR NEW.description IS DISTINCT FROM OLD.description OR NEW.parameters IS DISTINCT FROM OLD.parameters) THEN
    RAISE EXCEPTION 'spec_version_immutable' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'spec_retired' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'draft' THEN
    RAISE EXCEPTION 'spec_already_active' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS product_spec_guard ON procurement.product_spec;
CREATE TRIGGER product_spec_guard BEFORE UPDATE ON procurement.product_spec
  FOR EACH ROW EXECUTE FUNCTION procurement.product_spec_guard();

ALTER TABLE procurement.group_buy
  ADD COLUMN IF NOT EXISTS spec_id uuid REFERENCES procurement.product_spec(spec_id);

-- 3. ตัวอย่างสเปกปุ๋ย (draft) --------------------------------------------------
INSERT INTO procurement.product_spec (spec_code, version, name, category, unit, pack_size, standard_reference, description, parameters)
VALUES
  ('FERT-46-0-0', 1, 'ปุ๋ยเคมี สูตร 46-0-0 (ยูเรีย)', 'input_product', 'ตัน', 'กระสอบ 50 กก.',
   'พ.ร.บ.ปุ๋ย พ.ศ. 2518 และที่แก้ไขเพิ่มเติม — ตรวจสอบเกณฑ์กับกรมวิชาการเกษตรก่อนเปิดใช้',
   'ร่างโดยระบบ: ใส่เฉพาะธาตุอาหารรับรองตามเกรด ต้องมีเลขทะเบียนปุ๋ยและผลวิเคราะห์ประกอบการส่งมอบ',
   '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":46,"max":null,"required":true},
     {"key":"REG","name":"เลขทะเบียนปุ๋ย","unit":"","min":null,"max":null,"required":true}]'),
  ('FERT-15-15-15', 1, 'ปุ๋ยเคมี สูตร 15-15-15', 'input_product', 'ตัน', 'กระสอบ 50 กก.',
   'พ.ร.บ.ปุ๋ย พ.ศ. 2518 และที่แก้ไขเพิ่มเติม — ตรวจสอบเกณฑ์กับกรมวิชาการเกษตรก่อนเปิดใช้',
   'ร่างโดยระบบ: ใส่เฉพาะธาตุอาหารรับรองตามเกรด ต้องมีเลขทะเบียนปุ๋ยและผลวิเคราะห์ประกอบการส่งมอบ',
   '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":15,"max":null,"required":true},
     {"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P2O5)","unit":"%","min":15,"max":null,"required":true},
     {"key":"K2O","name":"โพแทชที่ละลายน้ำ (K2O)","unit":"%","min":15,"max":null,"required":true},
     {"key":"REG","name":"เลขทะเบียนปุ๋ย","unit":"","min":null,"max":null,"required":true}]'),
  ('FERT-16-20-0', 1, 'ปุ๋ยเคมี สูตร 16-20-0', 'input_product', 'ตัน', 'กระสอบ 50 กก.',
   'พ.ร.บ.ปุ๋ย พ.ศ. 2518 และที่แก้ไขเพิ่มเติม — ตรวจสอบเกณฑ์กับกรมวิชาการเกษตรก่อนเปิดใช้',
   'ร่างโดยระบบ: ใส่เฉพาะธาตุอาหารรับรองตามเกรด ต้องมีเลขทะเบียนปุ๋ยและผลวิเคราะห์ประกอบการส่งมอบ',
   '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":16,"max":null,"required":true},
     {"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P2O5)","unit":"%","min":20,"max":null,"required":true},
     {"key":"REG","name":"เลขทะเบียนปุ๋ย","unit":"","min":null,"max":null,"required":true}]')
ON CONFLICT (spec_code, version) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON procurement.receiving_point TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.product_spec TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.receiving_point_snapshot(uuid) TO agrolink_app;
