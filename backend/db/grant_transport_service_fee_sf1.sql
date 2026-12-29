-- ค่าธรรมเนียมขนส่งตามบริการ: ให้แอดมินแก้อัตราเองได้ (เดิมเขียนตายตัวในโปรแกรม 5% / 8% / 10%)
-- รันหลัง grant_truck_tier_tq1.sql และ grant_transport_local_ut2.sql · รันซ้ำได้ · อัตราเริ่มต้นเท่าที่ใช้อยู่ตอนนี้ งานเดิมที่ล็อกอัตราไว้แล้วไม่เปลี่ยน
-- รันซ้ำหลังแอดมินแก้อัตราแล้ว อัตราที่แก้ไว้ยังอยู่
SET client_min_messages = warning;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'procurement' AND table_name = 'transport_fee_rule' AND column_name = 'truck_tier') THEN RAISE EXCEPTION 'ต้องรัน grant_truck_tier_tq1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. อัตราตามบริการ (แก้ = ปิดแถวเดิมแล้วเพิ่มแถวใหม่ เก็บประวัติ)
CREATE TABLE IF NOT EXISTS procurement.transport_service_fee (
  fee_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_key  text NOT NULL CHECK (service_key IN ('return_trip', 'large_truck', 'farm_cage', 'pickup', 'small_vehicle')),
  fee_percent  numeric(5,2) NOT NULL CHECK (fee_percent >= 0 AND fee_percent <= 20),
  active       boolean NOT NULL DEFAULT true,
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  closed_by    text,
  closed_at    timestamptz,
  CHECK (active = (closed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS transport_service_fee_one_active ON procurement.transport_service_fee (service_key) WHERE active;
INSERT INTO procurement.transport_service_fee (service_key, fee_percent, note, created_by)
SELECT v.k, v.p, 'อัตราเริ่มต้นเท่าที่ใช้อยู่เดิม', 'migration'
  FROM (VALUES ('return_trip', 5), ('large_truck', 5), ('farm_cage', 5), ('pickup', 8), ('small_vehicle', 10)) AS v(k, p)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.transport_service_fee x WHERE x.service_key = v.k AND x.active);

-- ---------------------------------------------------------------- 2. อัตราเฉพาะ (รายผู้ขนส่ง / ประเภทงาน / รถประจำ-รถทั่วไป) ที่ให้ใช้ก่อนอัตราตามบริการ
-- แถวที่มีอยู่เดิม = ไม่ใช้ก่อน (ผลเท่าทุกวันนี้) · แอดมินติ๊กเลือกเองทีละแถว · อัตราทั่วไป (ทุกงาน ทุกราย ทุกคัน) เลือกไม่ได้
ALTER TABLE procurement.transport_fee_rule ADD COLUMN IF NOT EXISTS before_service boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.transport_fee_rule DROP CONSTRAINT IF EXISTS transport_fee_rule_before_service_check;
ALTER TABLE procurement.transport_fee_rule ADD CONSTRAINT transport_fee_rule_before_service_check CHECK (NOT before_service OR job_type <> 'all' OR carrier_org_id IS NOT NULL OR truck_tier <> 'all');

GRANT SELECT, INSERT, UPDATE ON procurement.transport_service_fee TO agrolink_app;

SELECT 'พร้อมใช้: ค่าธรรมเนียมขนส่งตามบริการ แก้ได้ที่แอดมิน' AS result,
       (SELECT string_agg(service_key || ' ' || fee_percent::float8 || '%', ' · ' ORDER BY service_key) FROM procurement.transport_service_fee WHERE active) AS rates,
       (SELECT count(*) FROM procurement.transport_fee_rule WHERE active AND before_service) AS special_first;
