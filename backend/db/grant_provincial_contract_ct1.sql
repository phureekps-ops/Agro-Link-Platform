-- ============================================================
-- AgroLink สัญญาแต่งตั้งตัวแทนจังหวัด — 2026-12
--   1. contract_form   ข้อความสัญญา ข้อมูลบริษัท และตัวเลขในสัญญา เป็นรุ่น · ใช้ได้เมื่อส่วนกลางบันทึกว่าทนายตรวจแล้ว
--                      รุ่นที่ใช้แล้วแก้ไม่ได้ (แก้ = รุ่นใหม่) สัญญาที่ออกไปแล้วยังอ้างรุ่นเดิม
--   2. contract        1 แถวต่อผู้ผ่านการคัดเลือก 1 จังหวัด · มีแถว = ผู้นั้นเปิดหน้าสัญญาได้ ไม่มีแถว = ไม่เห็นข้อความสัญญา
--                      offered เปิดให้อ่าน กรอก พิมพ์ เซ็น → submitted ส่งฉบับเซ็นแล้ว → signed ส่วนกลางยืนยัน → มอบเขต
--                      declined ผู้ได้รับคัดเลือกไม่รับ · cancelled ส่วนกลางยกเลิก
--   3. contract_file   ไฟล์สแกนหรือรูปถ่ายฉบับเซ็น · contract_event ประวัติ
-- เขตที่มอบไปแล้วไม่ถูกแก้ · หลังรันไฟล์นี้ การมอบเขตใหม่ต้องมีสัญญาที่ลงนามครบก่อน
-- รันหลัง grant_national_member_m5.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('provincial.territory') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_agent_p1.sql ก่อน'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'registry' AND table_name = 'province' AND column_name = 'abbr') THEN
    RAISE EXCEPTION 'ต้องรัน grant_national_member_m5.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ข้อความสัญญา
CREATE TABLE IF NOT EXISTS provincial.contract_form (
  form_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_no         integer NOT NULL UNIQUE,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'retired')),
  body               text NOT NULL CHECK (char_length(body) BETWEEN 200 AND 80000),
  vals               jsonb NOT NULL DEFAULT '{}'::jsonb,
  lawyer_name        text CHECK (lawyer_name IS NULL OR char_length(lawyer_name) BETWEEN 2 AND 120),
  lawyer_checked_on  date,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  approved_by        text,
  approved_at        timestamptz,
  CONSTRAINT contract_form_checked CHECK (status = 'draft' OR (lawyer_name IS NOT NULL AND lawyer_checked_on IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS contract_form_one_draft ON provincial.contract_form ((1)) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS contract_form_one_ready ON provincial.contract_form ((1)) WHERE status = 'ready';

CREATE OR REPLACE FUNCTION provincial.trg_contract_form_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.body, NEW.vals, NEW.version_no, NEW.lawyer_name, NEW.lawyer_checked_on) IS DISTINCT FROM (OLD.body, OLD.vals, OLD.version_no, OLD.lawyer_name, OLD.lawyer_checked_on) THEN
    RAISE EXCEPTION 'ข้อความสัญญารุ่นที่ยืนยันแล้วแก้ไม่ได้' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS contract_form_guard ON provincial.contract_form;
CREATE TRIGGER contract_form_guard BEFORE UPDATE ON provincial.contract_form FOR EACH ROW EXECUTE FUNCTION provincial.trg_contract_form_guard();

-- ---------------------------------------------------------------- 2. สัญญาของผู้ผ่านการคัดเลือก
CREATE TABLE IF NOT EXISTS provincial.contract (
  contract_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_no     text NOT NULL UNIQUE CHECK (char_length(contract_no) <= 60),
  province_code   text NOT NULL REFERENCES registry.province(province_code),
  agent_org_id    uuid NOT NULL REFERENCES identity.organization(org_id),
  form_id         uuid NOT NULL REFERENCES provincial.contract_form(form_id),
  status          text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'submitted', 'signed', 'declined', 'cancelled')),
  starts_on       date NOT NULL,
  ends_on         date NOT NULL,
  target_members  integer NOT NULL CHECK (target_members BETWEEN 0 AND 1000000),
  target_gmv      numeric(14,2) NOT NULL CHECK (target_gmv >= 0),
  respond_by      date NOT NULL,
  party           jsonb NOT NULL DEFAULT '{}'::jsonb,
  doc_code        text,
  signed_text     text,
  signed_on       date,
  status_note     text CHECK (status_note IS NULL OR char_length(status_note) <= 500),
  territory_id    uuid REFERENCES provincial.territory(territory_id),
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  submitted_at    timestamptz,
  confirmed_by    text,
  confirmed_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_dates CHECK (ends_on > starts_on),
  CONSTRAINT contract_signed CHECK (status <> 'signed' OR (signed_on IS NOT NULL AND confirmed_at IS NOT NULL)),
  CONSTRAINT contract_territory CHECK (territory_id IS NULL OR status = 'signed')
);
-- 1 จังหวัดเสนอสัญญาได้ทีละราย (รวมที่ลงนามแล้วรอมอบเขต)
CREATE UNIQUE INDEX IF NOT EXISTS contract_one_open ON provincial.contract (province_code) WHERE status IN ('offered', 'submitted') OR (status = 'signed' AND territory_id IS NULL);
CREATE INDEX IF NOT EXISTS contract_agent ON provincial.contract (agent_org_id, created_at);

-- ลงนามแล้ว: แก้ได้เฉพาะการผูกเขต และการยกเลิกก่อนมอบเขต
CREATE OR REPLACE FUNCTION provincial.trg_contract_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('declined', 'cancelled') OR (OLD.status = 'signed' AND (OLD.territory_id IS NOT NULL OR NEW.status NOT IN ('signed', 'cancelled'))) THEN
    RAISE EXCEPTION 'สัญญานี้ปิดแล้ว แก้ไม่ได้' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'signed' AND (to_jsonb(NEW) - ARRAY['territory_id', 'status', 'status_note', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['territory_id', 'status', 'status_note', 'updated_at']) THEN
    RAISE EXCEPTION 'สัญญาที่ลงนามแล้วแก้ข้อความไม่ได้' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS contract_guard ON provincial.contract;
CREATE TRIGGER contract_guard BEFORE UPDATE ON provincial.contract FOR EACH ROW EXECUTE FUNCTION provincial.trg_contract_guard();

-- ---------------------------------------------------------------- 3. ไฟล์ฉบับเซ็นและประวัติ
CREATE TABLE IF NOT EXISTS provincial.contract_file (
  contract_id  uuid NOT NULL REFERENCES provincial.contract(contract_id),
  file_id      uuid NOT NULL REFERENCES storage.file_object(file_id),
  position     integer NOT NULL,
  removed_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contract_id, file_id)
);
CREATE TABLE IF NOT EXISTS provincial.contract_event (
  event_id     bigserial PRIMARY KEY,
  contract_id  uuid NOT NULL REFERENCES provincial.contract(contract_id),
  kind         text NOT NULL,
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  actor        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS contract_event_c ON provincial.contract_event (contract_id, event_id);

GRANT SELECT, INSERT, UPDATE ON provincial.contract_form, provincial.contract, provincial.contract_file TO agrolink_app;
GRANT SELECT, INSERT ON provincial.contract_event TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.contract_event_event_id_seq TO agrolink_app;
REVOKE ALL ON FUNCTION provincial.trg_contract_form_guard(), provincial.trg_contract_guard() FROM PUBLIC;

SELECT 'พร้อมใช้: สัญญาแต่งตั้งตัวแทนจังหวัด' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'provincial' AND tablename LIKE 'contract%') AS contract_tables,
       (SELECT count(*) FROM provincial.contract) AS contracts, (SELECT count(*) FROM provincial.territory WHERE status <> 'ended') AS territories_kept;
