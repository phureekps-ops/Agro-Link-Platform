-- ============================================================
-- AgroLink Transport Network ระยะ 1 ส่วนที่ 4 — ลิงก์รายเที่ยวสำหรับคนขับ + ตำแหน่งรถ (GPS) — 2026-12
--   1. ผู้ขนส่งกำหนดรถ + คนขับ → ระบบออกลิงก์รายเที่ยว (driver_token) ให้คนขับ — เปิดจากมือถือ ไม่ต้องมีบัญชี
--      เปลี่ยนคนขับ = ออกลิงก์ใหม่ (ลิงก์เดิมใช้ไม่ได้ทันที) · ผู้ขนส่งออกลิงก์ใหม่เองได้ถ้าลิงก์หลุด
--   2. คนขับกดอัปเดตสถานะเอง (รับสินค้า → ออกเดินทาง → ส่งถึง) พร้อมบันทึกอุณหภูมิ (งานรถตู้เย็น) และหมายเหตุ
--   3. แชร์ตำแหน่งจากมือถือคนขับระหว่างงาน → ผู้รับสินค้าเห็นรถบนแผนที่ (ลิงก์ติดตาม) + เวลาถึงโดยประมาณปรับตามตำแหน่งจริง
--      เก็บตำแหน่งเฉพาะช่วงงาน (ได้งาน/รับสินค้า/กำลังขนส่ง) · บันทึกไม่ถี่กว่า 1 จุดต่อ 20 วินาที · ส่งถึงแล้วหยุดรับตำแหน่ง
--      ผู้รับสินค้าเห็นตำแหน่งเฉพาะช่วงกำลังขนส่ง (PDPA)
-- รันหลัง grant_transport_network_p3.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS driver_token text;
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS driver_token_issued_at timestamptz;
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS driver_opened_at timestamptz;
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS last_lat numeric(9,6);
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS last_lng numeric(9,6);
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS last_accuracy_m numeric(8,1);
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS last_located_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS transport_job_driver_token ON procurement.transport_job (driver_token) WHERE driver_token IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_last_point
    CHECK ((last_lat IS NULL) = (last_lng IS NULL) AND (last_lat IS NULL OR (last_lat BETWEEN -90 AND 90 AND last_lng BETWEEN -180 AND 180)));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- อุณหภูมิที่คนขับบันทึกตอนอัปเดตสถานะ (งานรถตู้เย็น)
ALTER TABLE procurement.transport_job_event ADD COLUMN IF NOT EXISTS temp_c numeric(5,1);
DO $$ BEGIN
  ALTER TABLE procurement.transport_job_event ADD CONSTRAINT transport_job_event_temp CHECK (temp_c IS NULL OR temp_c BETWEEN -40 AND 60);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- เส้นทางที่รถวิ่งจริง (จุดจากมือถือคนขับ)
CREATE TABLE IF NOT EXISTS procurement.transport_job_location (
  location_id  bigserial PRIMARY KEY,
  job_id       uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  lat          numeric(9,6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          numeric(9,6) NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m   numeric(8,1) CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  speed_kmh    numeric(6,1) CHECK (speed_kmh IS NULL OR speed_kmh >= 0),
  job_status   text NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transport_job_location_job ON procurement.transport_job_location (job_id, recorded_at);

GRANT SELECT, INSERT ON procurement.transport_job_location TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.transport_job_location_location_id_seq TO agrolink_app;
