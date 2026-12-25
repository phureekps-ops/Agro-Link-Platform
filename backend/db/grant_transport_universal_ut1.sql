-- ============================================================
-- AgroLink รถรายบุคคลและงานในพื้นที่ (Universal Transport SDS V2.0 ช่วง 1) — 2026-12
--   1. ประเภทรถเล็ก              มอเตอร์ไซค์ รถเก๋ง SUV/MPV ในทะเบียนรถและค่าสมาชิกรถเดิม
--   2. logistics.on_demand_setting สวิตช์และค่าตั้ง · on_demand_province เปิดรายจังหวัด · ทุกอย่างเริ่มที่ "ปิด"
--   3. logistics.hire_rule       ประเภทรถใดรับจ้างได้และต้องใช้เอกสารใด (เริ่มปิดทุกประเภท รอยืนยันข้อกฎหมาย)
--      logistics.hire_check      ผลตรวจสิทธิรับจ้างรายคัน
--   4. logistics.join_application ใบสมัครทีละขั้น บันทึกร่างได้ · อนุมัติแล้วสร้างรถ คนขับ เอกสารในทะเบียนเดิม
--   5. logistics.driver_presence เปิด/ปิดรับงาน รัศมี ตำแหน่งขณะรอรับงาน (ปิดแล้วลบพิกัด)
--   6. logistics.hire_block()    เหตุผลที่รถ+คนขับนี้ยังออนไลน์ไม่ได้ (ว่าง = พร้อม)
--   ไฟล์นี้ไม่เปลี่ยนงานขนส่ง คิว ราคา หรือเงินที่ใช้อยู่
-- รันหลัง grant_transport_membership_tm1.sql · รันซ้ำได้ ไม่ทับค่าที่ตั้งเอง
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regprocedure('procurement.vehicle_entry_due(uuid)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_transport_membership_tm1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ประเภทรถเล็ก
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_wheel_class_check;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_wheel_class_check CHECK (wheel_class IS NULL OR wheel_class IN ('motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'));
ALTER TABLE procurement.carrier_membership_rate DROP CONSTRAINT IF EXISTS carrier_membership_rate_wheel_class_check;
ALTER TABLE procurement.carrier_membership_rate ADD CONSTRAINT carrier_membership_rate_wheel_class_check CHECK (wheel_class IN ('motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'));
ALTER TABLE procurement.carrier_membership_payment_vehicle DROP CONSTRAINT IF EXISTS carrier_membership_payment_vehicle_wheel_class_check;
ALTER TABLE procurement.carrier_membership_payment_vehicle ADD CONSTRAINT carrier_membership_payment_vehicle_wheel_class_check CHECK (wheel_class IN ('motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'));
INSERT INTO procurement.carrier_membership_rate (wheel_class) VALUES ('motorcycle'), ('car'), ('suv') ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- 2. สวิตช์และค่าตั้ง
CREATE TABLE IF NOT EXISTS logistics.on_demand_setting (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  join_open            boolean NOT NULL DEFAULT false,                 -- เปิดหน้าใบสมัคร
  radius_options       smallint[] NOT NULL DEFAULT ARRAY[5, 10, 20]::smallint[] CHECK (cardinality(radius_options) BETWEEN 1 AND 6),
  stale_minutes        smallint NOT NULL DEFAULT 10 CHECK (stale_minutes BETWEEN 1 AND 120),        -- ตำแหน่งเก่ากว่านี้ = ไม่พร้อมรับงาน
  auto_offline_minutes smallint NOT NULL DEFAULT 60 CHECK (auto_offline_minutes BETWEEN 10 AND 720), -- ไม่มีตำแหน่งใหม่นานเท่านี้ = ปิดรับงานและลบพิกัด
  updated_by           text,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (auto_offline_minutes >= stale_minutes)
);
INSERT INTO logistics.on_demand_setting (id) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS logistics.on_demand_province (
  province_code text PRIMARY KEY CHECK (province_code ~ '^TH-[0-9]{2}$'),
  enabled       boolean NOT NULL DEFAULT false,
  updated_by    text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 3. สิทธิรับจ้างขนส่ง
CREATE TABLE IF NOT EXISTS logistics.hire_rule (
  wheel_class   text PRIMARY KEY CHECK (wheel_class IN ('motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer')),
  open          boolean NOT NULL DEFAULT false,                        -- ทีมงานยืนยันข้อกฎหมายและประกันภัยแล้ว
  required_docs text[] NOT NULL CHECK (cardinality(required_docs) > 0 AND required_docs <@ ARRAY['registration', 'tax', 'insurance', 'transport_permit', 'driver_license', 'photo']),
  legal_ref     text CHECK (legal_ref IS NULL OR char_length(legal_ref) <= 500),   -- หนังสือตอบหรือข้อกฎหมายที่ใช้ยืนยัน
  updated_by    text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT open OR char_length(COALESCE(legal_ref, '')) >= 5)
);
INSERT INTO logistics.hire_rule (wheel_class, required_docs)
SELECT k, CASE WHEN k IN ('motorcycle', 'car', 'suv') THEN ARRAY['registration', 'insurance', 'driver_license', 'photo'] ELSE ARRAY['registration', 'insurance', 'transport_permit', 'driver_license', 'photo'] END
  FROM unnest(ARRAY['motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer']) k ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS logistics.hire_check (
  carrier_vehicle_id uuid PRIMARY KEY REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  allowed            boolean NOT NULL,
  services           text[] NOT NULL DEFAULT '{}' CHECK (services <@ ARRAY['express', 'local', 'interprovincial', 'cold', 'heavy']),
  expires_on         date,
  note               text CHECK (note IS NULL OR char_length(note) <= 300),
  checked_by         text NOT NULL,
  checked_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT allowed OR (cardinality(services) > 0 AND expires_on IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS logistics.hire_check_log (
  log_id             bigserial PRIMARY KEY,
  carrier_vehicle_id uuid NOT NULL,
  detail             jsonb NOT NULL,
  actor              text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
-- เปลี่ยนทะเบียน จังหวัด หรือประเภทรถ = ต้องตรวจสิทธิรับจ้างใหม่
CREATE OR REPLACE FUNCTION logistics.trg_hire_recheck() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  WITH d AS (DELETE FROM logistics.hire_check WHERE carrier_vehicle_id = NEW.carrier_vehicle_id RETURNING to_jsonb(hire_check.*) AS j)
  INSERT INTO logistics.hire_check_log (carrier_vehicle_id, detail, actor) SELECT NEW.carrier_vehicle_id, jsonb_build_object('reset', 'vehicle_changed', 'was', d.j), 'system' FROM d;
  UPDATE logistics.driver_presence SET online = false, lat = NULL, lng = NULL, accuracy_m = NULL, located_at = NULL, changed_at = now() WHERE carrier_vehicle_id = NEW.carrier_vehicle_id AND online;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS hire_recheck ON logistics.carrier_vehicle;
CREATE TRIGGER hire_recheck AFTER UPDATE OF license_plate, plate_province, wheel_class ON logistics.carrier_vehicle FOR EACH ROW
  WHEN (OLD.license_plate IS DISTINCT FROM NEW.license_plate OR OLD.plate_province IS DISTINCT FROM NEW.plate_province OR OLD.wheel_class IS DISTINCT FROM NEW.wheel_class) EXECUTE FUNCTION logistics.trg_hire_recheck();

-- ---------------------------------------------------------------- 4. ใบสมัคร
CREATE TABLE IF NOT EXISTS logistics.join_application (
  org_id       uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  person_type  text NOT NULL CHECK (person_type IN ('individual', 'company')),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'needs_fix', 'approved', 'rejected')),
  data         jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(data) < 20000),
  queue_id     uuid REFERENCES logistics.truck_queue(queue_id),        -- มาจาก QR ของคิว (ไม่ให้สิทธิอัตโนมัติ เจ้าของคิวยังต้องอนุมัติ)
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  consent_at   timestamptz,
  submitted_at timestamptz,
  decided_by   text,
  decided_at   timestamptz,
  vehicle_id   uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id    uuid REFERENCES logistics.carrier_driver(driver_id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS join_application_status_idx ON logistics.join_application (status, submitted_at);
CREATE INDEX IF NOT EXISTS join_application_queue_idx ON logistics.join_application (queue_id) WHERE queue_id IS NOT NULL;

-- ---------------------------------------------------------------- 5. เปิด/ปิดรับงาน
CREATE TABLE IF NOT EXISTS logistics.driver_presence (
  carrier_vehicle_id uuid PRIMARY KEY REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid NOT NULL REFERENCES logistics.carrier_driver(driver_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  online             boolean NOT NULL DEFAULT false,
  radius_km          smallint NOT NULL CHECK (radius_km BETWEEN 1 AND 200),
  lat                double precision CHECK (lat BETWEEN 5 AND 21),
  lng                double precision CHECK (lng BETWEEN 97 AND 106),
  accuracy_m         real,
  located_at         timestamptz,
  consent_at         timestamptz NOT NULL,
  changed_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (online OR (lat IS NULL AND lng IS NULL AND located_at IS NULL))   -- ปิดรับงาน = ไม่มีพิกัดค้าง
);
CREATE UNIQUE INDEX IF NOT EXISTS driver_presence_driver_once ON logistics.driver_presence (driver_id) WHERE online;
CREATE INDEX IF NOT EXISTS driver_presence_online_idx ON logistics.driver_presence (located_at) WHERE online;

-- ---------------------------------------------------------------- 6. พร้อมรับงานไหม
CREATE OR REPLACE FUNCTION logistics.hire_block(p_vehicle uuid, p_driver uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE
      WHEN v.carrier_vehicle_id IS NULL OR v.status <> 'active' THEN 'vehicle_inactive'
      WHEN NOT COALESCE((SELECT p.enabled FROM logistics.on_demand_province p WHERE p.province_code = o.region_code), false) THEN 'province_closed'
      WHEN NOT COALESCE((SELECT r.open FROM logistics.hire_rule r WHERE r.wheel_class = v.wheel_class), false) THEN 'class_not_open'
      WHEN v.review_status <> 'verified' THEN 'vehicle_not_verified'
      WHEN h.carrier_vehicle_id IS NULL THEN 'hire_not_checked'
      WHEN NOT h.allowed THEN 'hire_not_allowed'
      WHEN h.expires_on < t.day THEN 'hire_expired'
      WHEN v.insurance_expires_on IS NULL OR v.registration_expires_on IS NULL THEN 'dates_missing'
      WHEN v.insurance_expires_on < t.day THEN 'insurance_expired'
      WHEN v.registration_expires_on < t.day THEN 'registration_expired'
      WHEN v.permit_expires_on < t.day THEN 'permit_expired'
      WHEN d.driver_id IS NULL OR d.org_id <> v.org_id OR d.status <> 'active' THEN 'driver_inactive'
      WHEN d.review_status <> 'verified' THEN 'driver_not_verified'
      WHEN d.license_expires_on IS NULL OR d.license_expires_on < t.day THEN 'driver_license_expired'
      WHEN procurement.transport_member_status(v.org_id) <> 'member' OR NOT procurement.vehicle_membership_ok(v.carrier_vehicle_id) THEN 'membership_required'
      WHEN procurement.transport_fee_blocked(v.org_id) THEN 'fee_overdue'
    END
    FROM (SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date AS day) t
    LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = p_vehicle
    LEFT JOIN identity.organization o ON o.org_id = v.org_id
    LEFT JOIN logistics.hire_check h ON h.carrier_vehicle_id = v.carrier_vehicle_id
    LEFT JOIN logistics.carrier_driver d ON d.driver_id = p_driver;
$$;

-- ---------------------------------------------------------------- 7. สิทธิ์
REVOKE ALL ON FUNCTION logistics.trg_hire_recheck() FROM PUBLIC;
GRANT SELECT, UPDATE ON logistics.on_demand_setting, logistics.hire_rule TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.on_demand_province, logistics.join_application, logistics.driver_presence TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.hire_check TO agrolink_app;
GRANT SELECT, INSERT ON logistics.hire_check_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.hire_check_log_log_id_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION logistics.hire_block(uuid, uuid) TO agrolink_app;

SELECT 'พร้อมใช้: รถรายบุคคล ช่วง 1' AS result, (SELECT join_open FROM logistics.on_demand_setting) AS join_open, (SELECT count(*) FROM logistics.on_demand_province WHERE enabled) AS provinces_open,
       (SELECT count(*) FROM logistics.hire_rule WHERE open) AS vehicle_types_open, (SELECT count(*) FROM procurement.carrier_membership_rate) AS rate_rows;
