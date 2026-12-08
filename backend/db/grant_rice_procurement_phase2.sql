-- ============================================================
-- ระบบรวบรวมข้าว ระยะ 2 (Operation) — 2026-12 : ต่อจาก grant_rice_procurement.sql
--   1. ใบชั่งน้ำหนัก (rice_weigh_ticket) ต้นทาง/ปลายทางของแต่ละเที่ยวส่งมอบ: น้ำหนักสุทธิ = น้ำหนักรวม − น้ำหนักรถเปล่า
--      ต้นทาง-ปลายทางต่างกันเกินเกณฑ์ (weight_tolerance_percent ของความต้องการ ค่าเริ่มต้น 0.5%) = ติดธง ส่งทีมงานตรวจ
--      ระบบไม่ปรับยอดเอง · เก็บแหล่งที่มาของข้อมูลทุกครั้ง (กรอกเอง / Excel / API / Serial gateway)
--   2. e-POD: ผู้ซื้อยืนยันรับพร้อมชื่อผู้รับ เวลา และภาพหลักฐาน · ผู้ขายแนบภาพสินค้าตอนขึ้นรถ
--   3. ผลตรวจคุณภาพ 2 ระดับ (rice_quality_test): ข้าวเปลือก / ข้าวสาร — ผู้ตรวจ เครื่องมือ วันเวลา ภาพ ผลแล็บภายนอก
--      ผู้ตรวจ: ผู้ขาย (ตรวจเอง) · ผู้ซื้อ (ตรวจรับปลายทาง) · ทีมงาน/ผู้ตรวจที่ AgroLink มอบหมาย (มีผลกับสถานะคุณภาพของล็อต)
--   4. รวมล็อต / ผสมล็อต / สีข้าวเปลือกเป็นข้าวสาร (rice_lot_source): ล็อตใหม่จำล็อตต้นทางทุกล็อต + ปริมาณที่ใช้
--      + อัตราสูญเสีย · ต่างชนิด/พันธุ์ต้องบันทึกเป็นการผสม (blend) · ล็อตใหม่ต้องตรวจคุณภาพใหม่
--   5. จุดรวบรวมข้าว (rice_collection_center): ความจุ สต็อกปัจจุบัน พื้นที่ว่าง เครื่องชั่ง/อบ/ปรับปรุงคุณภาพ เวลารับ Cross-docking
--   6. ไฟล์หลักฐาน (rice_attachment): ไฟล์ที่อัปโหลดผ่าน /storage/upload แล้วผูกกับรอบ/ล็อต — คู่สัญญาในรอบเปิดดูได้
-- รันหลัง grant_rice_procurement.sql · รันซ้ำได้
-- ============================================================

-- 5. จุดรวบรวมข้าว (สร้างก่อน เพราะล็อตอ้างถึง)
CREATE TABLE IF NOT EXISTS procurement.rice_collection_center (
  center_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES identity.organization(org_id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  kind             text NOT NULL CHECK (kind IN ('coop_point', 'mill', 'warehouse', 'silo', 'milled_store', 'provincial_hub', 'export_staging')),
  address          text NOT NULL CHECK (char_length(address) BETWEEN 5 AND 500),
  province         text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 100),
  capacity_tons    numeric(14,2) NOT NULL CHECK (capacity_tons > 0),
  unload_tons_per_day numeric(12,2) CHECK (unload_tons_per_day IS NULL OR unload_tons_per_day > 0),
  receiving_days   smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6]::smallint[],
  open_time        time NOT NULL DEFAULT '08:00',
  close_time       time NOT NULL DEFAULT '17:00',
  has_weighbridge  boolean NOT NULL DEFAULT false,
  has_dryer        boolean NOT NULL DEFAULT false,
  has_cleaner      boolean NOT NULL DEFAULT false,
  cross_docking    boolean NOT NULL DEFAULT false,
  active           boolean NOT NULL DEFAULT true,
  note             text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_center_hours CHECK (open_time < close_time)
);
CREATE INDEX IF NOT EXISTS rice_center_org_idx ON procurement.rice_collection_center (org_id, active);
ALTER TABLE procurement.rice_lot ADD COLUMN IF NOT EXISTS center_id uuid REFERENCES procurement.rice_collection_center(center_id);
ALTER TABLE procurement.rice_lot ADD COLUMN IF NOT EXISTS origin_kind text NOT NULL DEFAULT 'declared';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rice_lot_origin_kind_check') THEN
    ALTER TABLE procurement.rice_lot ADD CONSTRAINT rice_lot_origin_kind_check CHECK (origin_kind IN ('declared', 'merge', 'blend', 'mill', 'clean'));
  END IF;
END $$;
-- รายการเคลื่อนไหวเพิ่มชนิด 'consume' (ใช้เป็นวัตถุดิบของล็อตใหม่)
ALTER TABLE procurement.rice_lot_movement DROP CONSTRAINT IF EXISTS rice_lot_movement_kind_check;
ALTER TABLE procurement.rice_lot_movement ADD CONSTRAINT rice_lot_movement_kind_check
  CHECK (kind IN ('open', 'adjust', 'block', 'unblock', 'reserve', 'release', 'ship', 'verify', 'close', 'consume', 'quality'));

-- 4. ล็อตต้นทางของล็อตที่รวม/ผสม/สี
CREATE TABLE IF NOT EXISTS procurement.rice_lot_source (
  child_lot_id  uuid NOT NULL REFERENCES procurement.rice_lot(lot_id),
  parent_lot_id uuid NOT NULL REFERENCES procurement.rice_lot(lot_id),
  qty_used      numeric(14,2) NOT NULL CHECK (qty_used > 0),
  PRIMARY KEY (child_lot_id, parent_lot_id),
  CONSTRAINT rice_lot_source_not_self CHECK (child_lot_id <> parent_lot_id)
);
CREATE TABLE IF NOT EXISTS procurement.rice_lot_process (
  child_lot_id  uuid PRIMARY KEY REFERENCES procurement.rice_lot(lot_id),
  process       text NOT NULL CHECK (process IN ('merge', 'blend', 'mill', 'clean')),
  input_qty     numeric(14,2) NOT NULL CHECK (input_qty > 0),
  output_qty    numeric(14,2) NOT NULL CHECK (output_qty > 0),
  loss_percent  numeric(6,2) NOT NULL,
  processed_at  timestamptz NOT NULL,
  place         text NOT NULL CHECK (char_length(place) BETWEEN 2 AND 300),
  responsible   text NOT NULL CHECK (char_length(responsible) BETWEEN 2 AND 200),
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT rice_lot_process_output CHECK (output_qty <= input_qty)
);

-- 6. ไฟล์หลักฐานที่ผูกกับรอบ/ล็อต
CREATE TABLE IF NOT EXISTS procurement.rice_attachment (
  file_id      uuid PRIMARY KEY REFERENCES storage.file_object(file_id),
  round_id     uuid REFERENCES procurement.sourcing_round(round_id),
  lot_id       uuid REFERENCES procurement.rice_lot(lot_id),
  kind         text NOT NULL CHECK (kind IN ('weigh_photo', 'loading_photo', 'pod_photo', 'quality_photo', 'lab_report')),
  attached_by  uuid NOT NULL,
  attached_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_attachment_target CHECK (round_id IS NOT NULL OR lot_id IS NOT NULL)
);

-- 1. ใบชั่ง + 2. e-POD
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS weight_tolerance_percent numeric(5,2) NOT NULL DEFAULT 0.5;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_weight_tolerance_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_weight_tolerance_check CHECK (weight_tolerance_percent >= 0 AND weight_tolerance_percent <= 10);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS procurement.rice_weigh_ticket (
  ticket_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id    uuid NOT NULL REFERENCES procurement.sourcing_delivery(delivery_id),
  side           text NOT NULL CHECK (side IN ('origin', 'destination')),
  ticket_no      text NOT NULL CHECK (char_length(ticket_no) BETWEEN 1 AND 100),
  weighbridge    text CHECK (weighbridge IS NULL OR char_length(weighbridge) <= 200),
  gross_kg       numeric(12,1) NOT NULL CHECK (gross_kg > 0),
  tare_kg        numeric(12,1) NOT NULL CHECK (tare_kg > 0),
  net_kg         numeric(12,1) GENERATED ALWAYS AS (gross_kg - tare_kg) STORED,
  weighed_at     timestamptz NOT NULL,
  data_source    text NOT NULL DEFAULT 'manual' CHECK (data_source IN ('manual', 'excel', 'api', 'serial')),
  recorded_by    uuid NOT NULL,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_weigh_ticket_net CHECK (gross_kg > tare_kg),
  CONSTRAINT rice_weigh_ticket_one_per_side UNIQUE (delivery_id, side)
);
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS weight_flag boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS weight_diff_percent numeric(7,3);
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS weight_review_note text;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS weight_reviewed_at timestamptz;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS received_by text;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS received_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_delivery_review_note_check') THEN
    ALTER TABLE procurement.sourcing_delivery ADD CONSTRAINT sourcing_delivery_review_note_check CHECK (weight_review_note IS NULL OR char_length(weight_review_note) <= 500);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_delivery_received_by_check') THEN
    ALTER TABLE procurement.sourcing_delivery ADD CONSTRAINT sourcing_delivery_received_by_check CHECK (received_by IS NULL OR char_length(received_by) <= 200);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS procurement.rice_delivery_file (
  delivery_id uuid NOT NULL REFERENCES procurement.sourcing_delivery(delivery_id),
  file_id     uuid NOT NULL REFERENCES procurement.rice_attachment(file_id),
  PRIMARY KEY (delivery_id, file_id)
);

-- 3. ผลตรวจคุณภาพ 2 ระดับ
CREATE TABLE IF NOT EXISTS procurement.rice_quality_test (
  test_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id         uuid REFERENCES procurement.rice_lot(lot_id),
  delivery_id    uuid REFERENCES procurement.sourcing_delivery(delivery_id),
  level          text NOT NULL CHECK (level IN ('paddy', 'milled')),
  parameters     jsonb NOT NULL,
  result         text NOT NULL CHECK (result IN ('pass', 'fail')),
  inspector_role text NOT NULL CHECK (inspector_role IN ('supplier', 'buyer', 'platform')),
  inspector_org_id uuid REFERENCES identity.organization(org_id),
  inspector_name text NOT NULL CHECK (char_length(inspector_name) BETWEEN 2 AND 200),
  instrument     text CHECK (instrument IS NULL OR char_length(instrument) <= 200),
  lab_name       text CHECK (lab_name IS NULL OR char_length(lab_name) <= 200),
  tested_at      timestamptz NOT NULL,
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_quality_test_target CHECK ((lot_id IS NOT NULL) <> (delivery_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS rice_quality_test_lot_idx ON procurement.rice_quality_test (lot_id, tested_at);
CREATE INDEX IF NOT EXISTS rice_quality_test_delivery_idx ON procurement.rice_quality_test (delivery_id);
CREATE TABLE IF NOT EXISTS procurement.rice_quality_file (
  test_id uuid NOT NULL REFERENCES procurement.rice_quality_test(test_id),
  file_id uuid NOT NULL REFERENCES procurement.rice_attachment(file_id),
  PRIMARY KEY (test_id, file_id)
);

GRANT SELECT, INSERT, UPDATE ON procurement.rice_collection_center TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_lot_source TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_lot_process TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_attachment TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_weigh_ticket TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_delivery_file TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_quality_test TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_quality_file TO agrolink_app;
GRANT SELECT ON storage.file_object TO agrolink_app;
