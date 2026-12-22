-- ============================================================
-- ระบบขนส่งรวม ช่วง 8 (LG8) — งานข้ามแดนและงานเที่ยวกลับ — 2026-12
--   1. logistics.border_point      ด่านและจุดส่งมอบฝั่งไทย (นำร่องหนองคาย แล้วจึงเชียงของ)
--   2. logistics.border_permit     สิทธิ์ข้ามแดนของรถ/คนขับ รายด่าน — ทีมงานตรวจเอกสารก่อนใช้
--   3. logistics.work_border       ข้อมูลข้ามแดนของงาน: เลขเอกสาร สถานะปล่อยสินค้า ผู้ยืนยัน เวลา · ช่วงลาวเป็นข้อมูลอ้างอิง
--   4. logistics.border_handover   ส่งมอบระหว่างรถสองฝั่ง: เทียบซีลและลายเซ็นสองฝ่าย
--   5. logistics.carrier_cost      ต้นทุนโดยประมาณของผู้ขนส่ง ใช้เปรียบเทียบงานเที่ยวกลับ
-- ระบบจัดรถเฉพาะช่วงไทย (ข้อตัดสินใจ 7) · cross_border_enabled = false จนกว่าจะตกลงสิทธิ์ข้ามแดนกับผู้รับผิดชอบ
-- งานขนส่งในประเทศทำงานตามเดิม · รันหลัง grant_logistics_heavy_lg7.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.return_task') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_heavy_lg7.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 0. ค่ากลาง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS cross_border_enabled boolean NOT NULL DEFAULT false;   -- ให้รถไทยวิ่งเข้าไปรับ/ส่งฝั่งลาว
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS cost_per_km numeric(8,2) NOT NULL DEFAULT 20;          -- ค่าประมาณ ผู้ขนส่งตั้งของตนได้
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS wait_cost_per_hour numeric(8,2) NOT NULL DEFAULT 150;
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS swap_cost numeric(8,2) NOT NULL DEFAULT 500;
ALTER TABLE logistics.transport_settings DROP CONSTRAINT IF EXISTS transport_settings_lg8_check;
ALTER TABLE logistics.transport_settings ADD CONSTRAINT transport_settings_lg8_check CHECK (cost_per_km BETWEEN 0 AND 1000 AND wait_cost_per_hour BETWEEN 0 AND 10000 AND swap_cost BETWEEN 0 AND 100000);

-- ---------------------------------------------------------------- 1. ด่าน
CREATE TABLE IF NOT EXISTS logistics.border_point (
  border_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{2,6}$'),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),          -- ฝั่งไทย
  foreign_name   text NOT NULL CHECK (char_length(foreign_name) BETWEEN 2 AND 150),  -- ฝั่งตรงข้าม
  country        text NOT NULL DEFAULT 'LA' CHECK (country ~ '^[A-Z]{2}$'),
  province       text NOT NULL,
  handover_name  text NOT NULL,                                                       -- จุดส่งมอบฝั่งไทยเริ่มต้น (ผู้เรียกรถระบุจุดจริงต่องาน)
  lat            numeric(9,6) NOT NULL,
  lng            numeric(9,6) NOT NULL,
  hours_note     text CHECK (hours_note IS NULL OR char_length(hours_note) <= 300),   -- เวลาทำการตามประกาศล่าสุด (ทีมงานกรอก)
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  updated_by     text NOT NULL DEFAULT 'system',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO logistics.border_point (code, name, foreign_name, province, handover_name, lat, lng, status) VALUES
  ('NKI', 'ด่านหนองคาย (สะพานมิตรภาพไทย-ลาว แห่งที่ 1)', 'ท่านาแล้ง นครหลวงเวียงจันทน์', 'หนองคาย', 'จุดส่งมอบด่านหนองคาย', 17.8794, 102.7150, 'active'),
  ('CKG', 'ด่านเชียงของ (สะพานมิตรภาพไทย-ลาว แห่งที่ 4)', 'ห้วยทราย แขวงบ่อแก้ว', 'เชียงราย', 'จุดส่งมอบด่านเชียงของ', 20.2119, 100.4533, 'inactive')
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------- 2. สิทธิ์ข้ามแดน
CREATE TABLE IF NOT EXISTS logistics.border_permit (
  permit_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  subject_kind  text NOT NULL CHECK (subject_kind IN ('vehicle', 'driver')),
  carrier_vehicle_id uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id     uuid REFERENCES logistics.carrier_driver(driver_id),
  border_id     uuid NOT NULL REFERENCES logistics.border_point(border_id),
  doc_ref       text NOT NULL CHECK (char_length(doc_ref) BETWEEN 2 AND 100),
  valid_from    date,
  valid_until   date NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected', 'revoked')),
  review_note   text CHECK (review_note IS NULL OR char_length(review_note) <= 300),
  verified_by   text,
  verified_at   timestamptz,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT border_permit_subject CHECK ((subject_kind = 'vehicle') = (carrier_vehicle_id IS NOT NULL) AND (subject_kind = 'driver') = (driver_id IS NOT NULL)),
  CONSTRAINT border_permit_period CHECK (valid_from IS NULL OR valid_from <= valid_until),
  CONSTRAINT border_permit_verified CHECK (status <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS border_permit_org_idx ON logistics.border_permit (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS border_permit_vehicle_idx ON logistics.border_permit (carrier_vehicle_id, border_id) WHERE status = 'verified';
CREATE INDEX IF NOT EXISTS border_permit_driver_idx ON logistics.border_permit (driver_id, border_id) WHERE status = 'verified';

-- ---------------------------------------------------------------- 3. งานข้ามแดน
CREATE TABLE IF NOT EXISTS logistics.work_border (
  job_id         uuid PRIMARY KEY REFERENCES procurement.transport_job(job_id),
  border_id      uuid NOT NULL REFERENCES logistics.border_point(border_id),
  direction      text NOT NULL CHECK (direction IN ('import', 'export')),              -- import = รับที่ด่านเข้าไทย · export = ส่งที่ด่านออกจากไทย
  scope          text NOT NULL DEFAULT 'th_only' CHECK (scope IN ('th_only', 'cross')), -- cross = รถไทยข้ามไปเอง ต้องมีสิทธิ์
  doc_ref        text CHECK (doc_ref IS NULL OR char_length(doc_ref) <= 200),           -- เลขใบขน/เอกสารผ่านแดน
  seal_no        text CHECK (seal_no IS NULL OR char_length(seal_no) <= 60),            -- ซีลตามเอกสาร
  cutoff_at      timestamptz,                                                           -- ส่งออก: ต้องถึงด่านภายใน
  release_status text NOT NULL DEFAULT 'pending' CHECK (release_status IN ('pending', 'held', 'released')),
  expected_at    timestamptz,                                                           -- เวลาปล่อยโดยประมาณ
  hold_reason    text CHECK (hold_reason IS NULL OR char_length(hold_reason) <= 300),
  released_at    timestamptz,
  released_by_name text CHECK (released_by_name IS NULL OR char_length(released_by_name) <= 120),
  release_ref    text CHECK (release_ref IS NULL OR char_length(release_ref) <= 100),
  released_actor text,
  foreign_leg    jsonb,                                                                 -- อ้างอิงช่วงลาว: { carrier_name, plate, driver_name, phone, container_no, from }
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_border_cutoff CHECK (direction <> 'export' OR cutoff_at IS NOT NULL),
  CONSTRAINT work_border_released CHECK (release_status <> 'released' OR (released_at IS NOT NULL AND released_by_name IS NOT NULL AND release_ref IS NOT NULL AND released_actor IS NOT NULL)),
  CONSTRAINT work_border_held CHECK (release_status <> 'held' OR hold_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS work_border_point_idx ON logistics.work_border (border_id, release_status);
CREATE TABLE IF NOT EXISTS logistics.border_log (
  log_id     bigserial PRIMARY KEY,
  job_id     uuid REFERENCES procurement.transport_job(job_id),
  permit_id  uuid REFERENCES logistics.border_permit(permit_id),
  border_id  uuid REFERENCES logistics.border_point(border_id),
  action     text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}',
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS border_log_job_idx ON logistics.border_log (job_id, log_id);

/** สินค้านำเข้าที่ยังไม่ปล่อย เริ่มขนไม่ได้ แม้โค้ดผิดพลาด */
CREATE OR REPLACE FUNCTION logistics.trg_border_release() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status = 'picked_up' AND OLD.status IS DISTINCT FROM 'picked_up' AND EXISTS (SELECT 1 FROM logistics.work_border WHERE job_id = NEW.job_id AND direction = 'import' AND release_status <> 'released') THEN
    RAISE EXCEPTION 'งาน % ยังไม่ได้รับอนุญาตปล่อยสินค้าจากด่าน', NEW.job_no USING ERRCODE = 'check_violation', CONSTRAINT = 'border_not_released';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS border_release ON procurement.transport_job;
CREATE TRIGGER border_release BEFORE UPDATE OF status ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_border_release();

-- ---------------------------------------------------------------- 4. ส่งมอบระหว่างรถสองฝั่ง
CREATE TABLE IF NOT EXISTS logistics.border_handover (
  handover_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid NOT NULL UNIQUE REFERENCES procurement.transport_job(job_id),
  direction     text NOT NULL,
  seal_doc      text,                                      -- ซีลตามเอกสาร
  seal_seen     text,                                      -- ซีลที่เห็นจริง
  from_name     text NOT NULL CHECK (char_length(from_name) BETWEEN 2 AND 120),
  from_plate    text CHECK (from_plate IS NULL OR char_length(from_plate) <= 40),
  to_name       text NOT NULL CHECK (char_length(to_name) BETWEEN 2 AND 120),
  to_plate      text CHECK (to_plate IS NULL OR char_length(to_plate) <= 40),
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  handed_at     timestamptz NOT NULL,
  actor         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return', 'border_from', 'border_to', 'border_release', 'border_permit'));

-- ---------------------------------------------------------------- 5. ต้นทุนของผู้ขนส่ง
CREATE TABLE IF NOT EXISTS logistics.carrier_cost (
  org_id             uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  cost_per_km        numeric(8,2) NOT NULL CHECK (cost_per_km BETWEEN 0 AND 1000),
  wait_cost_per_hour numeric(8,2) NOT NULL CHECK (wait_cost_per_hour BETWEEN 0 AND 10000),
  swap_cost          numeric(8,2) NOT NULL CHECK (swap_cost BETWEEN 0 AND 100000),
  updated_by         text NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.border_point, logistics.border_permit, logistics.work_border, logistics.carrier_cost TO agrolink_app;
GRANT SELECT, INSERT ON logistics.border_handover, logistics.border_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.border_log_log_id_seq TO agrolink_app;
REVOKE ALL ON FUNCTION logistics.trg_border_release() FROM PUBLIC;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: งานข้ามแดนและงานเที่ยวกลับ · ด่านที่เปิดใช้ %', (SELECT string_agg(name, ', ' ORDER BY code) FROM logistics.border_point WHERE status = 'active'); END $$;
