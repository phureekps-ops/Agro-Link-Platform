-- คัดเลือก CEO จังหวัด ช่วง 2: เชื่อมสัญญา คำสั่งแต่งตั้ง วันมีผล พักหรือยุติสิทธิ์ และทบทวนแผน 30/60/90 วัน (SDS CEO Recruitment & Appointment v1.0)
-- รันหลัง grant_ceo_recruitment_rc1.sql · รันซ้ำได้ · ไม่แก้สัญญา เขต สมาชิก หรือส่วนแบ่งเดิม
-- ผลงานต่ำกว่าเป้าไม่มีผลต่อสิทธิ์เอง · พัก คืน และยุติสิทธิ์ทำโดยเจ้าของระบบเท่านั้น
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('provincial.ceo_application') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_ceo_recruitment_rc1.sql ก่อน'; END IF;
  IF to_regclass('provincial.contract') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_contract_ct1.sql ก่อน'; END IF;
END $$;

CREATE SEQUENCE IF NOT EXISTS provincial.ceo_order_seq;
-- หนึ่งใบสมัคร = หนึ่งการแต่งตั้ง · สิทธิ์จริงอยู่ที่ provincial.territory (เขต) แถวนี้เก็บคำสั่งและที่มา
CREATE TABLE IF NOT EXISTS provincial.ceo_appointment (
  appointment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id         uuid NOT NULL UNIQUE REFERENCES provincial.ceo_application(app_id),
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),           -- บัญชี CEO จังหวัดที่ใช้ทำสัญญา
  contract_id    uuid UNIQUE REFERENCES provincial.contract(contract_id),           -- ว่าง = สัญญาเดิมถูกยกเลิก รอออกใหม่
  scope          jsonb NOT NULL,                                                   -- ขอบเขตจากมติที่ใช้ออกสัญญา
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'ended')),
  order_no       text UNIQUE,
  starts_on      date,                                                            -- วันมีผลตามคำสั่ง
  signer_name    text CHECK (signer_name IS NULL OR char_length(signer_name) BETWEEN 2 AND 120),
  signer_title   text CHECK (signer_title IS NULL OR char_length(signer_title) <= 120),
  issued_by      text,
  issued_at      timestamptz,
  territory_id   uuid UNIQUE REFERENCES provincial.territory(territory_id),
  activated_at   timestamptz,
  tries          integer NOT NULL DEFAULT 0,                                       -- เปิดสิทธิ์ไม่สำเร็จกี่ครั้ง
  last_error     text,
  next_change    jsonb,                                                           -- { to, on, reason, by } พักหรือยุติสิทธิ์ที่ตั้งวันล่วงหน้า
  version        integer NOT NULL DEFAULT 1,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((order_no IS NULL) = (issued_at IS NULL) AND (order_no IS NULL OR (starts_on IS NOT NULL AND signer_name IS NOT NULL))),
  CHECK (status = 'pending' OR (order_no IS NOT NULL AND contract_id IS NOT NULL AND territory_id IS NOT NULL AND activated_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ceo_appointment_due ON provincial.ceo_appointment (starts_on) WHERE status = 'pending' AND order_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS ceo_appointment_agent ON provincial.ceo_appointment (agent_org_id);

-- ทบทวนแผน: สร้างครบ 3 ช่วงตอนเปิดสิทธิ์ นับวันที่เปิดสิทธิ์จริงเป็นวันที่ 1 ตามเวลาไทย
CREATE TABLE IF NOT EXISTS provincial.ceo_plan_review (
  review_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES provincial.ceo_appointment(appointment_id),
  milestone      smallint NOT NULL CHECK (milestone IN (30, 60, 90)),
  due_on         date NOT NULL,                                                   -- วันสุดท้ายของช่วง
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'open', 'proposed', 'done', 'skipped')),
  actuals        jsonb,                                                           -- ผลที่ใช้ตัดสิน ณ วันที่บันทึก
  evidence       jsonb,                                                           -- รหัสบัญชีหรือรถที่นับ เฉพาะส่วนกลาง
  result         text CHECK (result IN ('continue', 'adjust', 'rights_review')),
  note           text CHECK (note IS NULL OR char_length(note) <= 2000),           -- เฉพาะส่วนกลาง
  next_step      text CHECK (next_step IS NULL OR char_length(next_step) <= 1000), -- CEO เห็น
  reviewed_by    text,
  reviewed_at    timestamptz,
  approved_by    text,
  approved_at    timestamptz,
  UNIQUE (appointment_id, milestone),
  CHECK (status NOT IN ('proposed', 'done') OR (result IS NOT NULL AND actuals IS NOT NULL AND next_step IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK (status <> 'done' OR approved_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ceo_plan_review_due ON provincial.ceo_plan_review (due_on) WHERE status IN ('waiting', 'open', 'proposed');

-- เขตที่มาจากคำสั่งแต่งตั้ง: พัก คืน หรือสิ้นสุดจากเมนูใดก็ตาม สถานะการแต่งตั้งต้องตรงกันเสมอ
CREATE OR REPLACE FUNCTION provincial.trg_ceo_appointment_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, provincial AS $$
DECLARE s text := CASE WHEN NEW.status IN ('pilot', 'active') THEN 'active' ELSE NEW.status END; a uuid;
BEGIN
  UPDATE provincial.ceo_appointment SET status = s, next_change = CASE WHEN s = 'ended' THEN NULL ELSE next_change END, version = version + 1, updated_at = now() WHERE territory_id = NEW.territory_id AND status <> s RETURNING appointment_id INTO a;
  IF a IS NOT NULL AND s = 'ended' THEN UPDATE provincial.ceo_plan_review SET status = 'skipped' WHERE appointment_id = a AND status IN ('waiting', 'open'); END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION provincial.trg_ceo_appointment_sync() FROM PUBLIC;
DROP TRIGGER IF EXISTS ceo_appointment_sync ON provincial.territory;
CREATE TRIGGER ceo_appointment_sync AFTER UPDATE OF status ON provincial.territory FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION provincial.trg_ceo_appointment_sync();

-- ผลทบทวนที่ยืนยันแล้วแก้ไม่ได้
CREATE OR REPLACE FUNCTION provincial.trg_ceo_review_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ผลทบทวนที่ยืนยันแล้วแก้ไม่ได้' USING ERRCODE = 'check_violation'; END $$;
REVOKE ALL ON FUNCTION provincial.trg_ceo_review_frozen() FROM PUBLIC;
DROP TRIGGER IF EXISTS ceo_review_frozen ON provincial.ceo_plan_review;
CREATE TRIGGER ceo_review_frozen BEFORE UPDATE OR DELETE ON provincial.ceo_plan_review FOR EACH ROW WHEN (OLD.status = 'done') EXECUTE FUNCTION provincial.trg_ceo_review_frozen();

GRANT SELECT, INSERT, UPDATE ON provincial.ceo_appointment, provincial.ceo_plan_review TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.ceo_order_seq TO agrolink_app;

SELECT 'พร้อมใช้: คัดเลือก CEO จังหวัด ช่วง 2' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'provincial' AND tablename IN ('ceo_appointment', 'ceo_plan_review')) AS new_tables,
       (SELECT count(*) FROM provincial.ceo_appointment) AS appointments, (SELECT count(*) FROM provincial.ceo_plan_review) AS reviews;
