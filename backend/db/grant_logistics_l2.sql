-- ============================================================
-- ระบบขนส่งกลาง L2 — ติดตามรถรายเที่ยว (GPS) · ลิงก์คนขับ · ถึงปลายทางอัตโนมัติ (geofence) · จองคิวเข้าโรงงาน (dock scheduling) — 2026-12
-- ต่อจาก L1 (procurement.transport_trip) · ใช้ทะเบียนอุปกรณ์ GPS เดิมของผู้ขนส่ง (logistics.tracking_device) และพิกัดจุดรับสินค้าเดิม (receiving_point.lat/lng)
--   1. ตำแหน่งรถรายเที่ยว: มือถือคนขับผ่านลิงก์เฉพาะเที่ยว (ไม่ต้องมีบัญชี · เก็บเฉพาะ sha256 ของรหัส · หมดอายุเมื่อเที่ยวจบ)
--      หรือกล่อง GPS ที่ผู้ขนส่งผูกกับเที่ยว (ส่งผ่าน /logistics-iot/readings เดิม) — ข้อมูลตำแหน่งเพิ่มได้อย่างเดียว
--   2. ถึงปลายทางอัตโนมัติเมื่อรถเข้าในรัศมีจุดรับสินค้า (ค่าเริ่มต้น 500 ม.) · ETA จากตำแหน่งล่าสุด · เตือนสัญญาณหาย/ไม่ทันคิว
--   3. ผู้ซื้อตั้งค่าคิวลงสินค้าต่อจุดรับ (ช่วงละกี่นาที · รับกี่คันต่อช่วง · ต้องจองก่อนออกเดินทางหรือไม่)
--      ผู้ขนส่ง/ผู้จ่ายค่าขนส่งจองช่วงเวลาให้แต่ละเที่ยว → ผู้ซื้อบันทึกรถเข้า (check-in) · ลงเสร็จ · ไม่มาตามนัด
-- รันหลัง grant_logistics_l1.sql · รันซ้ำได้
-- ============================================================

-- 1. ค่าตั้งคิวลงสินค้าต่อจุดรับ (ไม่มีแถว = ค่าเริ่มต้น)
SET client_min_messages = warning;

CREATE TABLE IF NOT EXISTS procurement.dock_config (
  point_id          uuid PRIMARY KEY REFERENCES procurement.receiving_point(point_id),
  slot_minutes      integer NOT NULL DEFAULT 60 CHECK (slot_minutes IN (15, 30, 45, 60, 90, 120, 180, 240)),
  trucks_per_slot   integer NOT NULL DEFAULT 2 CHECK (trucks_per_slot BETWEEN 1 AND 30),
  lead_hours        integer NOT NULL DEFAULT 2 CHECK (lead_hours BETWEEN 0 AND 72),
  booking_required  boolean NOT NULL DEFAULT false,
  geofence_m        integer NOT NULL DEFAULT 500 CHECK (geofence_m BETWEEN 100 AND 5000),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- 2. การจองคิว
CREATE TABLE IF NOT EXISTS procurement.dock_booking (
  booking_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  point_id       uuid NOT NULL REFERENCES procurement.receiving_point(point_id),
  trip_id        uuid NOT NULL REFERENCES procurement.transport_trip(trip_id),
  slot_start     timestamptz NOT NULL,
  slot_end       timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'checked_in', 'completed', 'no_show', 'cancelled')),
  booked_by_org  uuid NOT NULL REFERENCES identity.organization(org_id),
  checked_in_at  timestamptz,
  completed_at   timestamptz,
  gate_note      text CHECK (gate_note IS NULL OR char_length(gate_note) <= 300),
  cancel_reason  text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
  cancelled_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dock_booking_slot CHECK (slot_end > slot_start),
  CONSTRAINT dock_booking_checked CHECK (status NOT IN ('checked_in', 'completed') OR checked_in_at IS NOT NULL),
  CONSTRAINT dock_booking_completed CHECK (status <> 'completed' OR completed_at IS NOT NULL)
);
-- เที่ยวหนึ่งมีคิวที่ใช้งานได้ครั้งละ 1 (ไม่มาตามนัด/ยกเลิก แล้วจองใหม่ได้)
CREATE UNIQUE INDEX IF NOT EXISTS dock_booking_trip_once ON procurement.dock_booking (trip_id) WHERE status IN ('booked', 'checked_in', 'completed');
CREATE INDEX IF NOT EXISTS dock_booking_point_slot ON procurement.dock_booking (point_id, slot_start) WHERE status IN ('booked', 'checked_in', 'completed');

-- 3. ตำแหน่งรถรายเที่ยว (เพิ่มได้อย่างเดียว)
CREATE TABLE IF NOT EXISTS procurement.trip_position (
  position_id  bigserial PRIMARY KEY,
  trip_id      uuid NOT NULL REFERENCES procurement.transport_trip(trip_id),
  recorded_at  timestamptz NOT NULL,
  lat          numeric(9,6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          numeric(9,6) NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m   numeric(8,1) CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  speed_kmh    numeric(6,1) CHECK (speed_kmh IS NULL OR speed_kmh BETWEEN 0 AND 300),
  source       text NOT NULL CHECK (source IN ('driver_link', 'carrier_app', 'device')),
  device_id    uuid REFERENCES logistics.tracking_device(device_id),
  received_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (source <> 'device' OR device_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS trip_position_trip_time ON procurement.trip_position (trip_id, recorded_at);
CREATE UNIQUE INDEX IF NOT EXISTS trip_position_once ON procurement.trip_position (trip_id, recorded_at, source);

-- 4. กล่อง GPS ที่ผูกกับเที่ยว (อุปกรณ์หนึ่งผูกกับเที่ยวที่ยังไม่จบได้ทีละเที่ยว)
CREATE TABLE IF NOT EXISTS procurement.trip_device (
  trip_id      uuid NOT NULL REFERENCES procurement.transport_trip(trip_id),
  device_id    uuid NOT NULL REFERENCES logistics.tracking_device(device_id),
  attached_at  timestamptz NOT NULL DEFAULT now(),
  detached_at  timestamptz,
  PRIMARY KEY (trip_id, device_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS trip_device_open ON procurement.trip_device (device_id) WHERE detached_at IS NULL;

-- 5. เที่ยวรถ: ลิงก์คนขับ + ที่มาของการถึงปลายทาง
ALTER TABLE procurement.transport_trip
  ADD COLUMN IF NOT EXISTS driver_token_hash text,
  ADD COLUMN IF NOT EXISTS driver_token_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS arrival_source text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_trip_arrival_source') THEN
    ALTER TABLE procurement.transport_trip ADD CONSTRAINT transport_trip_arrival_source
      CHECK (arrival_source IS NULL OR arrival_source IN ('carrier', 'driver', 'geofence', 'dock'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS transport_trip_driver_token ON procurement.transport_trip (driver_token_hash) WHERE driver_token_hash IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON procurement.dock_config TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.dock_booking TO agrolink_app;
GRANT SELECT, INSERT ON procurement.trip_position TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.trip_position_position_id_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.trip_device TO agrolink_app;
