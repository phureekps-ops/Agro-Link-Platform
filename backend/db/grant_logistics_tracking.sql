-- AgroLink -- โลจิสติกส์: ติดตามตำแหน่งรถ (GPS) และบันทึกอุณหภูมิระหว่างขนส่ง (cold chain)
--
--   ตำแหน่ง  : มือถือคนขับ (พอร์ทัลผู้ขนส่ง แชร์ตำแหน่งระหว่างงาน InTransit) หรือกล่อง GPS ติดรถ (API + X-Device-Key)
--   อุณหภูมิ : เซนเซอร์ (API + X-Device-Key) · คนขับ/สหกรณ์กรอกค่าที่อ่านได้ · อัปโหลดไฟล์ CSV จาก data logger หลังส่งเสร็จ
--   เกณฑ์    : สหกรณ์ตั้งช่วงอุณหภูมิที่ต้องรักษาไว้ต่อเที่ยว (temp_min_c / temp_max_c)
--              ค่าที่วัดได้นอกเกณฑ์ระหว่างเดินทาง → ระบบเปิดข้อยกเว้นประเภท 'Temperature' ให้อัตโนมัติ (เปิดค้างได้ทีละ 1 เรื่อง)
--   ข้อมูลตำแหน่งและอุณหภูมิเป็นหลักฐาน: เพิ่มได้อย่างเดียว ไม่มีสิทธิ์ UPDATE/DELETE สำหรับ agrolink_app
--   อุปกรณ์หนึ่งตัวผูกกับเที่ยวที่ยังไม่ปิดได้ทีละเที่ยว · เก็บเฉพาะ sha256 ของรหัสอุปกรณ์
--
-- รันหลัง grant_cooperative_logistics.sql และ grant_logistics_portal.sql · รันซ้ำได้
-- ============================================================================
SET client_min_messages = warning;

-- 1. เกณฑ์อุณหภูมิต่อเที่ยว
ALTER TABLE logistics.shipment
  ADD COLUMN IF NOT EXISTS temp_min_c numeric(5,2),
  ADD COLUMN IF NOT EXISTS temp_max_c numeric(5,2),
  ADD COLUMN IF NOT EXISTS cold_chain_set_by text,
  ADD COLUMN IF NOT EXISTS cold_chain_set_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shipment_temp_range_check') THEN
    ALTER TABLE logistics.shipment ADD CONSTRAINT shipment_temp_range_check CHECK (
      (temp_min_c IS NULL OR temp_min_c BETWEEN -40 AND 60) AND (temp_max_c IS NULL OR temp_max_c BETWEEN -40 AND 60)
      AND (temp_min_c IS NULL OR temp_max_c IS NULL OR temp_min_c < temp_max_c));
  END IF;
END $$;

-- 2. ข้อยกเว้นประเภทอุณหภูมิ
ALTER TABLE logistics.shipment_exception DROP CONSTRAINT IF EXISTS shipment_exception_type_check;
ALTER TABLE logistics.shipment_exception ADD CONSTRAINT shipment_exception_type_check
  CHECK (exception_type IN ('Damage', 'Shortage', 'Delay', 'Rejected', 'Temperature', 'Other'));

-- 3. อุปกรณ์ติดตาม (เจ้าของเป็นสหกรณ์หรือบริษัทขนส่งก็ได้)
CREATE TABLE IF NOT EXISTS logistics.tracking_device (
  device_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  owner_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  device_kind    text NOT NULL CHECK (device_kind IN ('gps', 'temperature', 'gps_temperature')),
  serial_no      text CHECK (serial_no IS NULL OR length(serial_no) <= 80),
  api_key_hash   text NOT NULL UNIQUE,
  active         boolean NOT NULL DEFAULT true,
  last_seen_at   timestamptz,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tracking_device_owner ON logistics.tracking_device (owner_org_id);

CREATE TABLE IF NOT EXISTS logistics.shipment_device (
  shipment_id   uuid NOT NULL REFERENCES logistics.shipment(shipment_id),
  device_id     uuid NOT NULL REFERENCES logistics.tracking_device(device_id),
  attached_by   text NOT NULL,
  attached_at   timestamptz NOT NULL DEFAULT now(),
  detached_at   timestamptz,
  PRIMARY KEY (shipment_id, device_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_shipment_device_open ON logistics.shipment_device (device_id) WHERE detached_at IS NULL;

-- 4. ไฟล์ data logger ที่อัปโหลด (ไฟล์เดิมซ้ำในเที่ยวเดียวกันไม่ได้)
CREATE TABLE IF NOT EXISTS logistics.temperature_upload (
  upload_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  shipment_id    uuid NOT NULL REFERENCES logistics.shipment(shipment_id),
  file_name      text CHECK (file_name IS NULL OR length(file_name) <= 200),
  file_sha256    text NOT NULL,
  row_count      int NOT NULL,
  accepted_count int NOT NULL,
  skipped_count  int NOT NULL,
  uploaded_by    text NOT NULL,
  uploaded_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, file_sha256)
);

-- 5. ตำแหน่งรถ
CREATE TABLE IF NOT EXISTS logistics.position (
  position_id   bigserial PRIMARY KEY,
  shipment_id   uuid NOT NULL REFERENCES logistics.shipment(shipment_id),
  recorded_at   timestamptz NOT NULL,
  lat           numeric(9,6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng           numeric(9,6) NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m    numeric(8,1) CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  speed_kmh     numeric(6,1) CHECK (speed_kmh IS NULL OR speed_kmh BETWEEN 0 AND 300),
  source        text NOT NULL CHECK (source IN ('driver_app', 'device')),
  device_id     uuid REFERENCES logistics.tracking_device(device_id),
  recorded_by   text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (source <> 'device' OR device_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_position_shipment_time ON logistics.position (shipment_id, recorded_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_position_device_time ON logistics.position (device_id, recorded_at) WHERE device_id IS NOT NULL;

-- 6. อุณหภูมิ
CREATE TABLE IF NOT EXISTS logistics.temperature_reading (
  reading_id    bigserial PRIMARY KEY,
  shipment_id   uuid NOT NULL REFERENCES logistics.shipment(shipment_id),
  recorded_at   timestamptz NOT NULL,
  temp_c        numeric(5,2) NOT NULL CHECK (temp_c BETWEEN -60 AND 80),
  source        text NOT NULL CHECK (source IN ('device', 'manual', 'file')),
  device_id     uuid REFERENCES logistics.tracking_device(device_id),
  upload_id     uuid REFERENCES logistics.temperature_upload(upload_id),
  recorded_by   text,
  note          text CHECK (note IS NULL OR length(note) <= 300),
  received_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (source <> 'device' OR device_id IS NOT NULL),
  CHECK (source <> 'file' OR upload_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_temperature_shipment_time ON logistics.temperature_reading (shipment_id, recorded_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_temperature_device_time ON logistics.temperature_reading (device_id, recorded_at) WHERE device_id IS NOT NULL;

-- 7. สิทธิ์: ตำแหน่ง อุณหภูมิ และไฟล์ เพิ่มได้อย่างเดียว
GRANT SELECT, INSERT, UPDATE ON logistics.tracking_device, logistics.shipment_device TO agrolink_app;
GRANT SELECT, INSERT ON logistics.position, logistics.temperature_reading, logistics.temperature_upload TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.position_position_id_seq, logistics.temperature_reading_reading_id_seq TO agrolink_app;
GRANT UPDATE (temp_min_c, temp_max_c, cold_chain_set_by, cold_chain_set_at) ON logistics.shipment TO agrolink_app;
