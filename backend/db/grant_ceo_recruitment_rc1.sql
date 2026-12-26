-- คัดเลือก CEO จังหวัด ช่วง 1: รอบรับสมัคร ใบสมัคร เอกสาร สัมภาษณ์ และมติ (SDS CEO Recruitment & Appointment v1.0)
-- รันหลัง grant_provincial_multi_ceo_mc1.sql · รันซ้ำได้ · ไม่แก้สัญญา เขต หรือส่วนแบ่งเดิม
-- เริ่มที่ปิด: ยังไม่มีรอบรับสมัคร และเปิดรอบไม่ได้จนกว่าเจ้าของระบบจะตั้งระยะเก็บเอกสาร
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('provincial.multi_ceo') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_multi_ceo_mc1.sql ก่อน'; END IF;
  IF to_regclass('storage.file_object') IS NULL OR to_regclass('logistics.work_notice') IS NULL THEN RAISE EXCEPTION 'ต้องรันระบบเก็บไฟล์และระบบแจ้งเตือนงานก่อน'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS provincial.ceo_setting (
  id           smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  keep_days    integer CHECK (keep_days BETWEEN 30 AND 3650),                    -- เก็บเอกสารของใบสมัครที่ปิดแล้วกี่วัน · ว่าง = ยังไม่อนุมัติ เปิดรับไม่ได้
  contact      text CHECK (contact IS NULL OR char_length(contact) <= 300),       -- ช่องทางติดต่อส่วนกลางที่ผู้สมัครเห็น
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO provincial.ceo_setting (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS provincial.ceo_round (
  round_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  provinces   text[] NOT NULL DEFAULT '{}',                                       -- province_code · ว่าง = ทุกจังหวัด
  closes_on   date,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  note        text CHECK (note IS NULL OR char_length(note) <= 500),              -- ข้อความถึงผู้สมัคร
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE IF NOT EXISTS provincial.ceo_app_seq;
CREATE TABLE IF NOT EXISTS provincial.ceo_application (
  app_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref            text NOT NULL UNIQUE DEFAULT 'CA-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('provincial.ceo_app_seq')::text, 5, '0'),
  round_id       uuid NOT NULL REFERENCES provincial.ceo_round(round_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  subject_type   text NOT NULL CHECK (subject_type IN ('farmer', 'organization', 'organization_member')),
  subject_id     uuid NOT NULL,
  applicant_name text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('person', 'juristic')),
  certificate    uuid NOT NULL,                                                   -- ใบประกาศ Academy ของบัญชีเดียวกัน
  previous_id    uuid REFERENCES provincial.ceo_application(app_id),
  -- contract_pending signed appointed ใช้ในช่วงสัญญาและแต่งตั้ง
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'in_review', 'needs_info', 'interview', 'decision_pending', 'approved', 'waitlisted', 'rejected', 'withdrawn', 'contract_pending', 'signed', 'appointed')),
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,                              -- ฉบับที่กำลังแก้ · ฉบับที่ยื่นแล้วอยู่ใน ceo_app_revision
  ask            jsonb,                                                           -- { sections, message, due } ส่วนที่ขอให้แก้
  hold_reason    text CHECK (hold_reason IS NULL OR char_length(hold_reason) <= 500),
  revision       integer NOT NULL DEFAULT 0,                                      -- ฉบับล่าสุดที่ยื่น
  version        integer NOT NULL DEFAULT 1,                                      -- เพิ่มทุกครั้งที่เขียน กันเขียนทับกัน
  reviewer_id    text,
  reviewer_name  text,
  submitted_at   timestamptz,
  status_since   timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('draft', 'withdrawn') OR (revision > 0 AND submitted_at IS NOT NULL))
);
-- หนึ่งจังหวัดหนึ่งใบต่อผู้สมัคร ระหว่างที่ยังไม่ปิด
CREATE UNIQUE INDEX IF NOT EXISTS ceo_application_open ON provincial.ceo_application (subject_type, subject_id, province_code) WHERE status NOT IN ('rejected', 'withdrawn', 'appointed');
CREATE INDEX IF NOT EXISTS ceo_application_list ON provincial.ceo_application (province_code, status, submitted_at);

CREATE TABLE IF NOT EXISTS provincial.ceo_app_revision (
  app_id          uuid NOT NULL REFERENCES provincial.ceo_application(app_id),
  revision        integer NOT NULL,
  data            jsonb NOT NULL,
  notice_version  text NOT NULL,                                                  -- ประกาศการใช้ข้อมูลรุ่นที่รับทราบ
  submitted_by    text NOT NULL,
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, revision)
);
CREATE TABLE IF NOT EXISTS provincial.ceo_app_file (
  doc_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id       uuid NOT NULL REFERENCES provincial.ceo_application(app_id),
  kind         text NOT NULL CHECK (kind IN ('id_doc', 'company_cert', 'signer_doc', 'proof')),
  file_id      uuid NOT NULL REFERENCES storage.file_object(file_id),
  state        text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'ok', 'returned', 'replaced', 'removed')),
  reason       text CHECK (reason IS NULL OR char_length(reason) <= 500),          -- ผู้สมัครเห็น
  reviewed_by  text,
  reviewed_at  timestamptz,
  purged_at    timestamptz,                                                       -- ลบตัวไฟล์แล้วตามระยะเก็บ
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'returned' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ceo_app_file_app ON provincial.ceo_app_file (app_id, created_at);
CREATE TABLE IF NOT EXISTS provincial.ceo_app_event (
  event_id    bigserial PRIMARY KEY,
  app_id      uuid NOT NULL REFERENCES provincial.ceo_application(app_id),
  action      text NOT NULL,
  from_status text,
  to_status   text,
  message     text CHECK (message IS NULL OR char_length(message) <= 1000),        -- ผู้สมัครเห็น
  internal    text CHECK (internal IS NULL OR char_length(internal) <= 2000),      -- เฉพาะส่วนกลาง
  actor       text NOT NULL,
  by_hq       boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS ceo_app_event_app ON provincial.ceo_app_event (app_id, event_id);
CREATE TABLE IF NOT EXISTS provincial.ceo_app_meeting (
  meeting_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id       uuid NOT NULL REFERENCES provincial.ceo_application(app_id),
  slots        timestamptz[] NOT NULL CHECK (cardinality(slots) BETWEEN 1 AND 5),  -- เวลาที่เสนอให้เลือก
  minutes      smallint NOT NULL CHECK (minutes BETWEEN 15 AND 240),
  place        text NOT NULL CHECK (char_length(place) BETWEEN 3 AND 300),         -- สถานที่ หรือลิงก์ประชุม
  starts_at    timestamptz,                                                       -- เวลาที่ผู้สมัครเลือก
  status       text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'confirmed', 'change_asked', 'done', 'missed', 'cancelled')),
  change_note  text CHECK (change_note IS NULL OR char_length(change_note) <= 500),
  result       jsonb,                                                             -- { team, network, plan, notes, proposal } เฉพาะส่วนกลาง
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('confirmed', 'done') OR starts_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS ceo_app_meeting_live ON provincial.ceo_app_meeting (app_id) WHERE status IN ('offered', 'confirmed', 'change_asked');
CREATE TABLE IF NOT EXISTS provincial.ceo_app_decision (
  decision_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id       uuid NOT NULL REFERENCES provincial.ceo_application(app_id),
  outcome      text NOT NULL CHECK (outcome IN ('approved', 'waitlisted', 'rejected')),
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 2000),       -- เฉพาะส่วนกลาง
  scope        jsonb,                                                             -- { label, markets, districts, businesses } ขอบเขตที่อนุมัติ
  revision     integer NOT NULL,                                                  -- พิจารณาจากฉบับที่เท่าไร
  actor        text NOT NULL,
  decided_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (outcome <> 'approved' OR scope IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ceo_app_decision_app ON provincial.ceo_app_decision (app_id, decided_at);

-- ฉบับที่ยื่น มติ และประวัติ แก้หรือลบไม่ได้
CREATE OR REPLACE FUNCTION provincial.trg_ceo_app_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ฉบับที่ยื่น มติ และประวัติใบสมัครแก้ไม่ได้' USING ERRCODE = 'check_violation'; END $$;
DROP TRIGGER IF EXISTS ceo_revision_frozen ON provincial.ceo_app_revision; CREATE TRIGGER ceo_revision_frozen BEFORE UPDATE OR DELETE ON provincial.ceo_app_revision FOR EACH ROW EXECUTE FUNCTION provincial.trg_ceo_app_frozen();
DROP TRIGGER IF EXISTS ceo_decision_frozen ON provincial.ceo_app_decision; CREATE TRIGGER ceo_decision_frozen BEFORE UPDATE OR DELETE ON provincial.ceo_app_decision FOR EACH ROW EXECUTE FUNCTION provincial.trg_ceo_app_frozen();
DROP TRIGGER IF EXISTS ceo_event_frozen ON provincial.ceo_app_event; CREATE TRIGGER ceo_event_frozen BEFORE UPDATE OR DELETE ON provincial.ceo_app_event FOR EACH ROW EXECUTE FUNCTION provincial.trg_ceo_app_frozen();
REVOKE ALL ON FUNCTION provincial.trg_ceo_app_frozen() FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON provincial.ceo_round, provincial.ceo_application, provincial.ceo_app_file, provincial.ceo_app_meeting TO agrolink_app;
GRANT SELECT, UPDATE ON provincial.ceo_setting TO agrolink_app;
GRANT SELECT, INSERT ON provincial.ceo_app_revision, provincial.ceo_app_event, provincial.ceo_app_decision TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.ceo_app_seq, provincial.ceo_app_event_event_id_seq TO agrolink_app;

SELECT 'พร้อมใช้: คัดเลือก CEO จังหวัด ช่วง 1' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'provincial' AND (tablename LIKE 'ceo_app%' OR tablename IN ('ceo_round', 'ceo_setting'))) AS ceo_tables,
       (SELECT count(*) FROM provincial.ceo_round WHERE status = 'open') AS open_rounds, (SELECT count(*) FROM provincial.ceo_application) AS applications;
