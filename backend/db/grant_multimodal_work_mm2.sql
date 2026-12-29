-- ขนส่งหลายรูปแบบ ช่วง 2: ยืนยันระวาง ช่วงขนส่ง เรียกรถจากระบบเดิม ตู้สินค้า พิธีการ และเอกสาร (Global Multimodal Logistics SDS v1.0 · AT04 AT06)
-- รันหลัง grant_multimodal_quote_mm1.sql · รันซ้ำได้ · เพิ่มเฉพาะใน schema multimodal ไม่แก้ตารางงานรถเดิม (ช่วงถนนชี้ไปที่งานรถเดิม)
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('multimodal.shipment') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_multimodal_quote_mm1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. การจองระวาง: ยืนยันได้เมื่อมีเลขจากผู้ให้บริการ · เลขเดียวกันของผู้ให้บริการรายเดียวกันใช้ได้งานเดียว
CREATE TABLE IF NOT EXISTS multimodal.booking (
  booking_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id   uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  quote_id      uuid NOT NULL REFERENCES multimodal.quote(quote_id),
  version_no    integer NOT NULL,
  status        text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'replaced', 'cancelled')),
  carrier_name  text NOT NULL CHECK (char_length(carrier_name) BETWEEN 2 AND 120),
  booking_ref   text NOT NULL CHECK (booking_ref ~ '^[A-Z0-9][A-Z0-9/-]{2,39}$'),
  vessel        text CHECK (vessel IS NULL OR char_length(vessel) <= 120),        -- ชื่อเรือ เที่ยวเรือ ขบวนรถ หรือเที่ยวบิน
  etd           timestamptz NOT NULL,
  eta           timestamptz NOT NULL,
  cutoff_doc    timestamptz,                                                     -- ปิดรับเอกสาร
  cutoff_vgm    timestamptz,
  cutoff_gate   timestamptz,                                                     -- ปิดรับตู้หรือสินค้าเข้าท่า
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  reason        text CHECK (reason IS NULL OR char_length(reason) <= 300),        -- เหตุผลที่แก้จากฉบับก่อน
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, version_no),
  CHECK (etd < eta)
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_one_live ON multimodal.booking (shipment_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX IF NOT EXISTS booking_ref_once ON multimodal.booking (lower(carrier_name), booking_ref) WHERE status = 'confirmed';

-- ---------------------------------------------------------------- 2. ช่วงขนส่ง · รถของช่วงถนนอยู่ในระบบงานรถเดิม
CREATE TABLE IF NOT EXISTS multimodal.leg (
  leg_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id    uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  seq            smallint NOT NULL,
  mode           text NOT NULL CHECK (mode IN ('road', 'rail', 'ocean', 'air')),
  origin         jsonb NOT NULL,                                                 -- { place, unlocode }
  destination    jsonb NOT NULL,
  responsible    text NOT NULL CHECK (responsible IN ('forwarder', 'requester')),
  carrier_name   text CHECK (carrier_name IS NULL OR char_length(carrier_name) <= 120),
  planned_start  timestamptz NOT NULL,
  planned_end    timestamptz NOT NULL,
  actual_start   timestamptz,
  actual_end     timestamptz,
  status         text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'HANDED_OVER', 'FAILED')),
  receiver       text CHECK (receiver IS NULL OR char_length(receiver) <= 120),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  live           boolean NOT NULL DEFAULT true,                                  -- false = ถูกแทนด้วยเส้นทางใหม่ที่อนุมัติแล้ว
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (planned_start < planned_end),
  CHECK (status <> 'HANDED_OVER' OR (actual_end IS NOT NULL AND receiver IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS leg_order ON multimodal.leg (shipment_id, seq) WHERE live;

-- ---------------------------------------------------------------- 3. ตู้ของงาน
CREATE TABLE IF NOT EXISTS multimodal.container (
  container_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id   uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  iso_number    text NOT NULL CHECK (iso_number ~ '^[A-Z]{3}[UJZ][0-9]{7}$'),
  size_type     text NOT NULL,
  seal_no       text CHECK (seal_no IS NULL OR char_length(seal_no) <= 60),
  vgm_kg        numeric(10, 1) CHECK (vgm_kg > 0 AND vgm_kg <= 60000),
  vgm_method    text CHECK (vgm_method IN ('weighed', 'calculated')),            -- ชั่งทั้งตู้ / ชั่งสินค้ารวมน้ำหนักตู้
  owner_name    text CHECK (owner_name IS NULL OR char_length(owner_name) <= 120),
  empty_from    text CHECK (empty_from IS NULL OR char_length(empty_from) <= 200),
  return_to     text CHECK (return_to IS NULL OR char_length(return_to) <= 200),
  -- เวลาจริง: รับตู้เปล่า → เข้าท่าต้นทาง → ขึ้นเรือ/รถไฟ → ลงที่ปลายทาง → ออกจากท่า → คืนตู้เปล่า
  empty_out_at  timestamptz,
  port_in_at    timestamptz,
  loaded_at     timestamptz,
  discharged_at timestamptz,
  port_out_at   timestamptz,
  empty_back_at timestamptz,
  receipt_no    text CHECK (receipt_no IS NULL OR char_length(receipt_no) <= 80),
  due           jsonb NOT NULL DEFAULT '{}'::jsonb,                              -- วันครบกำหนดที่ผู้ให้บริการแจ้ง (แทนค่าที่ระบบคำนวณ)
  alerted       text[] NOT NULL DEFAULT '{}',
  live          boolean NOT NULL DEFAULT true,
  version       integer NOT NULL DEFAULT 1,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((vgm_kg IS NULL) = (vgm_method IS NULL)),
  CHECK (empty_back_at IS NULL OR receipt_no IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS container_once ON multimodal.container (shipment_id, iso_number) WHERE live;
-- ตู้ใบเดียวอยู่ได้งานเดียวจนกว่าจะคืน
CREATE UNIQUE INDEX IF NOT EXISTS container_in_use ON multimodal.container (iso_number) WHERE live AND empty_back_at IS NULL;

CREATE TABLE IF NOT EXISTS multimodal.leg_truck (
  leg_id        uuid NOT NULL REFERENCES multimodal.leg(leg_id),
  job_id        uuid NOT NULL UNIQUE REFERENCES procurement.transport_job(job_id),
  container_id  uuid REFERENCES multimodal.container(container_id),
  weight_kg     numeric(14, 3) NOT NULL CHECK (weight_kg > 0),
  called_by     text NOT NULL CHECK (called_by IN ('forwarder', 'requester')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (leg_id, job_id)
);

-- ---------------------------------------------------------------- 4. เปลี่ยนเส้นทาง ราคา หรือยกเลิก: อีกฝ่ายต้องอนุมัติก่อน
CREATE TABLE IF NOT EXISTS multimodal.change (
  change_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  kind         text NOT NULL CHECK (kind IN ('route', 'price', 'cancel')),
  asked_by     text NOT NULL CHECK (asked_by IN ('forwarder', 'requester')),
  detail       jsonb NOT NULL,
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  answer       text CHECK (answer IS NULL OR char_length(answer) <= 300),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS change_one_pending ON multimodal.change (shipment_id, kind) WHERE status = 'pending';

-- ---------------------------------------------------------------- 5. ช่องเพิ่มของงานและเอกสาร
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS customs_export jsonb;    -- { status, ref, at } บันทึกโดย Forwarder ไม่ใช่การยื่นพิธีการ
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS customs_import jsonb;
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS received_at timestamptz;  -- ผู้ว่าจ้างยืนยันว่าได้รับของ
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS received_note text;
ALTER TABLE multimodal.shipment_file ADD COLUMN IF NOT EXISTS leg_id uuid REFERENCES multimodal.leg(leg_id);
ALTER TABLE multimodal.shipment_file DROP CONSTRAINT IF EXISTS shipment_file_kind_check;
ALTER TABLE multimodal.shipment_file ADD CONSTRAINT shipment_file_kind_check CHECK (kind IN ('invoice', 'packing_list', 'product_spec', 'certificate', 'photo', 'other', 'booking_confirmation', 'bill_of_lading', 'delivery_order', 'customs_doc', 'vgm_doc', 'handover', 'container_return'));

GRANT SELECT, INSERT, UPDATE ON multimodal.booking, multimodal.leg, multimodal.container, multimodal.leg_truck, multimodal.change TO agrolink_app;

SELECT 'พร้อมใช้: ขนส่งหลายรูปแบบ ช่วง 2' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'multimodal' AND tablename IN ('booking', 'leg', 'container', 'leg_truck', 'change')) AS new_tables,
       (SELECT count(*) FROM multimodal.booking) AS bookings, (SELECT count(*) FROM multimodal.leg) AS legs;
