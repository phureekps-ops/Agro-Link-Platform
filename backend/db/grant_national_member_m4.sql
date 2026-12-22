-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 4 — อบรมและเปิดใช้บริการ — 2026-12
--   การอบรมไม่เป็นเงื่อนไขของบริการใด: สมาชิกที่ใช้งานเองได้ เปิดบริการและทำธุรกรรมได้ทันทีหลังผ่านการตรวจสอบที่จำเป็น
--     (ไม่มีส่วนใดของระบบตรวจผลอบรมก่อนให้ใช้บริการ)
--
--   1. training         รอบอบรมของพันธมิตรจังหวัดหรือส่วนกลาง (region_code ว่าง = ทั่วประเทศ เฉพาะส่วนกลาง)
--        code           ลิงก์/QR ลงทะเบียน แจกได้ทั่วไป · checkin_token  QR เช็กชื่อหน้างาน ใช้ได้เฉพาะช่วงเวลาอบรม
--   2. training_entry   การลงทะเบียน เช็กชื่อ และผลอบรม (1 แถวต่อสมาชิกต่อรอบ)
--   3. training_need    สมาชิกบอกว่าอยากอบรม (want) หรือใช้งานเองได้ (self)
--   4. contact.kind เพิ่ม 'training' — เข้าอบรมแล้วบันทึกลงประวัติการติดตามของช่วง 3
--   5. academy_status() ความคืบหน้า NextGen77 Academy ของทีมพันธมิตร (อ่านอย่างเดียว ไม่แก้ตารางของ Academy)
-- รันหลัง grant_national_member_m3.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.follow_up') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m3.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. รอบอบรม
CREATE TABLE IF NOT EXISTS membership.training (
  training_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Z2-9]{8}$'),
  checkin_token  text NOT NULL UNIQUE CHECK (checkin_token ~ '^[A-Za-z0-9_-]{20,40}$'),
  office         text NOT NULL,
  agent_org_id   uuid REFERENCES identity.organization(org_id),
  region_code    text CHECK (region_code IS NULL OR region_code ~ '^TH-[0-9]{2}$'),
  title          text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 150),
  detail         text CHECK (detail IS NULL OR char_length(detail) <= 1000),
  topics         text[] NOT NULL DEFAULT '{}',
  mode           text NOT NULL CHECK (mode IN ('onsite', 'online')),
  venue          text CHECK (venue IS NULL OR char_length(venue) BETWEEN 3 AND 300),
  online_url     text CHECK (online_url IS NULL OR (char_length(online_url) <= 500 AND online_url ~ '^https://[^\s]+$')),
  trainer        text CHECK (trainer IS NULL OR char_length(trainer) <= 120),
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL,
  capacity       integer CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 5000),
  cancelled_at   timestamptz,
  cancel_reason  text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) BETWEEN 2 AND 300),
  created_by     text NOT NULL,
  created_by_name text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT training_time CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '7 days'),
  CONSTRAINT training_office CHECK ((office = 'hq' AND agent_org_id IS NULL) OR (office = agent_org_id::text AND region_code IS NOT NULL)),
  CONSTRAINT training_place CHECK (mode = 'online' OR venue IS NOT NULL),
  CONSTRAINT training_cancelled CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS training_office_time ON membership.training (office, starts_at DESC);
CREATE INDEX IF NOT EXISTS training_region_time ON membership.training (region_code, ends_at) WHERE cancelled_at IS NULL;

-- ---------------------------------------------------------------- 2. ลงทะเบียน เช็กชื่อ ผลอบรม
CREATE TABLE IF NOT EXISTS membership.training_entry (
  training_id    uuid NOT NULL REFERENCES membership.training(training_id),
  member_id      uuid NOT NULL REFERENCES membership.member(member_id),
  source         text NOT NULL CHECK (source IN ('self', 'staff', 'checkin')),   -- checkin = มาหน้างานโดยไม่ได้ลงทะเบียน
  registered_at  timestamptz NOT NULL DEFAULT now(),
  registered_by  text NOT NULL,
  cancelled_at   timestamptz,
  attended_at    timestamptz,
  attended_by    text,
  attended_via   text CHECK (attended_via IN ('qr', 'staff')),
  result         text CHECK (result IN ('passed', 'needs_help')),
  result_note    text CHECK (result_note IS NULL OR char_length(result_note) <= 500),
  result_by      text,
  result_at      timestamptz,
  PRIMARY KEY (training_id, member_id),
  CONSTRAINT entry_attended CHECK ((attended_at IS NULL) = (attended_via IS NULL) AND (attended_at IS NULL OR cancelled_at IS NULL)),
  CONSTRAINT entry_result CHECK (result IS NULL OR attended_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS training_entry_member ON membership.training_entry (member_id, attended_at DESC NULLS LAST);

-- ---------------------------------------------------------------- 3. สมาชิกต้องการอบรมหรือไม่ (ไม่ตอบก็ใช้งานได้ตามปกติ)
CREATE TABLE IF NOT EXISTS membership.training_need (
  member_id   uuid PRIMARY KEY REFERENCES membership.member(member_id),
  need        text NOT NULL CHECK (need IN ('want', 'self')),
  set_by      text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 4. ประวัติการติดตาม
ALTER TABLE membership.contact DROP CONSTRAINT IF EXISTS contact_kind_check;
ALTER TABLE membership.contact ADD CONSTRAINT contact_kind_check CHECK (kind IN ('call', 'visit', 'line', 'meeting', 'note', 'assign', 'introduced', 'closed', 'reopened', 'phone_viewed', 'training'));

-- ---------------------------------------------------------------- 5. NextGen77 Academy ของทีมพันธมิตร (ตารางสร้างโดย backend เมื่อเปิดห้องเรียนครั้งแรก)
CREATE OR REPLACE FUNCTION membership.academy_status(p_org uuid) RETURNS TABLE (subject_id uuid, done integer, passed boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF to_regclass('public.nextgen77_learning') IS NULL THEN RETURN; END IF;
  RETURN QUERY EXECUTE
    'SELECT l.owner_id, l.done, l.certificate IS NOT NULL FROM public.nextgen77_learning l
      WHERE (l.kind = ''organization'' AND l.owner_id = $1) OR (l.kind = ''organization_member'' AND l.owner_id IN (SELECT m.member_id FROM identity.organization_member m WHERE m.org_id = $1))' USING p_org;
END $$;
REVOKE ALL ON FUNCTION membership.academy_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION membership.academy_status(uuid) TO agrolink_app;

GRANT SELECT, INSERT, UPDATE ON membership.training, membership.training_entry, membership.training_need TO agrolink_app;
GRANT DELETE ON membership.training_need TO agrolink_app;

SELECT 'พร้อมใช้: อบรมและเปิดใช้บริการ' AS result, (SELECT count(*) FROM membership.training) AS trainings, (SELECT count(*) FROM membership.training_entry) AS entries;
