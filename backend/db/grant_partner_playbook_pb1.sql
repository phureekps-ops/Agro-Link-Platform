-- ============================================================
-- AgroLink พันธมิตรจังหวัด — คู่มือ 90 วัน และข้อสอบคู่มือ — 2026-12
--   1. provincial.playbook_plan    วันเริ่มแผน 90 วันของแต่ละจังหวัด (พันธมิตรตั้งเอง)
--   2. provincial.playbook_check   เช็กลิสต์ที่ทำแล้ว 1 แถวต่อพันธมิตร ต่อจังหวัด ต่อข้อ (ใครติ๊ก เมื่อไร)
--   3. provincial.playbook_exam    ผลสอบคู่มือ 1 แถวต่อคน (คะแนนสูงสุด จำนวนครั้ง วันที่ผ่าน) แยกจากข้อสอบ 12 ข้อของ Academy
-- เนื้อหาคู่มือ ข้อสอบ และเฉลยอยู่ใน backend/src/lib/partnerPlaybook.js ไม่อยู่ในฐานข้อมูล
-- ผลสอบและเช็กลิสต์ไม่เป็นเงื่อนไขของบริการใด และไม่ใช้คิดส่วนแบ่ง
-- รันหลัง grant_provincial_agent_p3.sql · รันซ้ำได้ · ไม่แตะตารางเดิม
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('provincial.lead') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_agent_p3.sql ก่อน'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS provincial.playbook_plan (
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  started_on     date NOT NULL,
  set_by         text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_org_id, province_code)
);

CREATE TABLE IF NOT EXISTS provincial.playbook_check (
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  item_key       text NOT NULL CHECK (item_key ~ '^[a-z0-9_]{2,40}$'),
  done_at        timestamptz NOT NULL DEFAULT now(),
  done_by        text NOT NULL,
  done_by_name   text,
  PRIMARY KEY (agent_org_id, province_code, item_key)
);

CREATE TABLE IF NOT EXISTS provincial.playbook_exam (
  subject_type   text NOT NULL CHECK (subject_type IN ('organization', 'organization_member')),
  subject_id     uuid NOT NULL,
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  learner        text NOT NULL,
  attempts       integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  best_score     integer NOT NULL CHECK (best_score >= 0),
  last_score     integer NOT NULL CHECK (last_score >= 0),
  total          integer NOT NULL CHECK (total > 0),
  passed_at      timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_type, subject_id),
  CONSTRAINT playbook_exam_score CHECK (best_score <= total AND last_score <= best_score)
);
CREATE INDEX IF NOT EXISTS playbook_exam_org ON provincial.playbook_exam (agent_org_id);

GRANT SELECT, INSERT, UPDATE ON provincial.playbook_plan, provincial.playbook_exam TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provincial.playbook_check TO agrolink_app;

SELECT 'พร้อมใช้: คู่มือ 90 วันของพันธมิตรจังหวัด' AS result,
       (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'provincial' AND table_name LIKE 'playbook_%') AS playbook_tables;
