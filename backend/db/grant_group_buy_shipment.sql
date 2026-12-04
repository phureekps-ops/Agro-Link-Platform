-- ============================================================
-- Collective Procurement ระยะ 1 (ส่วน C) — 2026-12
--   1. ทะเบียนรถของผู้ขนส่ง (logistics.carrier_vehicle เดิม) เพิ่ม: ขนาดรถ (กระบะ/6 ล้อ/10 ล้อ/พ่วง) ใช้เทียบกับ
--      "รถใหญ่สุด" ของจุดรับของ · น้ำหนักรวมตามทะเบียน (GVW) · จังหวัดของทะเบียน · วันหมดอายุประกัน
--   2. ทะเบียนคนขับ (logistics.carrier_driver): ชื่อ เบอร์โทร เลขใบขับขี่ ประเภท วันหมดอายุ
--   3. แผนเที่ยวรถ (procurement.shipment_trip + shipment_stop) ภายใต้งานขนส่งที่ผู้ขายเรียกใช้ (transport_booking):
--      รถ + คนขับ + เวลาออก + จุดส่ง (ใบส่งสินค้า ปริมาณ เวลาถึงโดยประมาณ) · ตรวจกับเงื่อนไขจุดรับของ
--      (ขนาดรถ/น้ำหนักรวม = ห้าม · วัน-เวลารับของ = เตือน) · สถานะเที่ยว planned → loading → in_transit → completed
--      สถานะจุดส่ง pending → arrived → delivered | failed  (ผู้ซื้อยืนยันรับของด้วย GRN ตามเดิม)
--      เก็บสำเนารถ/คนขับ ณ วันวางแผน (vehicle_snapshot/driver_snapshot) ไว้พิมพ์เอกสาร
--   4. ผู้ขายส่งเอง/รถเที่ยวเปล่า: บันทึกทะเบียนรถ คนขับ เบอร์โทร เวลาถึงโดยประมาณ ลงใบส่งสินค้า
-- รันหลัง grant_collective_master_data.sql · รันซ้ำได้
-- ============================================================

-- 1. ทะเบียนรถ
ALTER TABLE logistics.carrier_vehicle
  ADD COLUMN IF NOT EXISTS wheel_class          text,
  ADD COLUMN IF NOT EXISTS gvw_tons             numeric(6,2),
  ADD COLUMN IF NOT EXISTS plate_province       text,
  ADD COLUMN IF NOT EXISTS insurance_expires_on date;
DO $$ BEGIN
  ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_wheel_class_check
    CHECK (wheel_class IS NULL OR wheel_class IN ('pickup', '6w', '10w', 'trailer'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_gvw_check CHECK (gvw_tons IS NULL OR gvw_tons > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_plate_province_check
    CHECK (plate_province IS NULL OR char_length(plate_province) <= 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. ทะเบียนคนขับ
CREATE TABLE IF NOT EXISTS logistics.carrier_driver (
  driver_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  full_name          text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 120),
  phone              text NOT NULL CHECK (phone ~ '^\+?[0-9]{9,12}$'),
  license_no         text NOT NULL CHECK (char_length(license_no) BETWEEN 4 AND 30),
  license_class      text CHECK (license_class IS NULL OR char_length(license_class) <= 20),
  license_expires_on date NOT NULL,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS carrier_driver_org_idx ON logistics.carrier_driver (org_id, status);

-- 3. แผนเที่ยวรถ
CREATE TABLE IF NOT EXISTS procurement.shipment_trip (
  trip_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_no              text NOT NULL UNIQUE,
  booking_id           uuid NOT NULL REFERENCES procurement.transport_booking(booking_id),
  group_buy_id         uuid NOT NULL REFERENCES procurement.group_buy(group_buy_id),
  carrier_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id   uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id            uuid NOT NULL REFERENCES logistics.carrier_driver(driver_id),
  vehicle_snapshot     jsonb NOT NULL,
  driver_snapshot      jsonb NOT NULL,
  planned_departure_at timestamptz NOT NULL,
  status               text NOT NULL DEFAULT 'planned'
                       CHECK (status IN ('planned', 'loading', 'in_transit', 'completed', 'cancelled')),
  warnings             jsonb NOT NULL DEFAULT '[]',
  departed_at          timestamptz,
  completed_at         timestamptz,
  cancelled_at         timestamptz,
  cancel_reason        text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_trip_booking_idx ON procurement.shipment_trip (booking_id, status);
CREATE INDEX IF NOT EXISTS shipment_trip_carrier_idx ON procurement.shipment_trip (carrier_org_id, status);

CREATE TABLE IF NOT EXISTS procurement.shipment_stop (
  stop_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id            uuid NOT NULL REFERENCES procurement.shipment_trip(trip_id),
  delivery_note_id   uuid NOT NULL REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  seq                smallint NOT NULL CHECK (seq >= 1),
  quantity           numeric(14,2) NOT NULL CHECK (quantity > 0),
  planned_arrival_at timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'arrived', 'delivered', 'failed', 'cancelled')),
  arrived_at         timestamptz,
  delivered_at       timestamptz,
  delivered_qty      numeric(14,2) CHECK (delivered_qty IS NULL OR delivered_qty >= 0),
  received_by        text CHECK (received_by IS NULL OR char_length(received_by) <= 120),
  note               text CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT shipment_stop_trip_note UNIQUE (trip_id, delivery_note_id)
);
CREATE INDEX IF NOT EXISTS shipment_stop_note_idx ON procurement.shipment_stop (delivery_note_id);

-- 4. ผู้ขายส่งเอง/รถเที่ยวเปล่า
ALTER TABLE procurement.group_buy_delivery_note
  ADD COLUMN IF NOT EXISTS dispatch_vehicle_plate text CHECK (dispatch_vehicle_plate IS NULL OR char_length(dispatch_vehicle_plate) <= 40),
  ADD COLUMN IF NOT EXISTS dispatch_driver_name   text CHECK (dispatch_driver_name IS NULL OR char_length(dispatch_driver_name) <= 120),
  ADD COLUMN IF NOT EXISTS dispatch_driver_phone  text CHECK (dispatch_driver_phone IS NULL OR dispatch_driver_phone ~ '^\+?[0-9]{9,12}$'),
  ADD COLUMN IF NOT EXISTS dispatch_eta           timestamptz;

GRANT SELECT, INSERT, UPDATE ON logistics.carrier_driver TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.shipment_trip TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.shipment_stop TO agrolink_app;
