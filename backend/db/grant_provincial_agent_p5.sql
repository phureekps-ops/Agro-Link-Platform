-- ============================================================
-- AgroLink Provincial Portal ระยะ 4 ส่วนที่ 1 — การเปลี่ยนจังหวัดของสมาชิก (ส่วนกลางอนุมัติ) + ประวัติจังหวัด — 2026-12
--   เหตุผล: ส่วนแบ่งตัวแทนและ KPI นับตามจังหวัดของผู้ทำรายการ ถ้าแก้จังหวัดตรง ๆ รายการเก่าจะย้ายไปจังหวัดใหม่ด้วย
--   1. region_history: จังหวัด/อำเภอของสมาชิก (องค์กร/เกษตรกร) ในแต่ละช่วงเวลา
--      เริ่มเก็บเมื่อมีการเปลี่ยนครั้งแรก (แถวแรก = จังหวัดเดิมตั้งแต่ต้น) — สมาชิกที่ไม่เคยเปลี่ยนใช้ค่าปัจจุบัน
--   2. region_change_request: สมาชิกขอเปลี่ยน → ส่วนกลางอนุมัติ/ไม่อนุมัติ · มีผลตั้งแต่เวลาที่อนุมัติ (ไม่ย้อนหลัง)
--      ส่วนกลางแก้ตรงได้ (เช่น เติมจังหวัดที่ขาด) — บันทึกประวัติเหมือนกัน
--   3. provincial.region_at(subject_type, subject_id, เวลา) → รหัสจังหวัด ณ เวลานั้น (ใช้ในส่วนแบ่งรายได้และ KPI)
-- รันหลัง grant_provincial_agent_p4.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS provincial.region_change_request (
  request_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type   text NOT NULL CHECK (subject_type IN ('organization', 'farmer')),
  subject_id     uuid NOT NULL,
  subject_name   text NOT NULL,
  from_region    text,
  from_district  text,
  to_region      text NOT NULL CHECK (to_region ~ '^TH-[0-9]{2}$'),
  to_district    text CHECK (to_district IS NULL OR to_district ~ '^TH-[0-9]{2}-[0-9]{2}$'),
  reason         text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  evidence_url   text CHECK (evidence_url IS NULL OR (char_length(evidence_url) <= 500 AND evidence_url ~ '^https://')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by   text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  CONSTRAINT region_change_decided CHECK ((status = 'pending') = (decided_at IS NULL))
);
-- คำขอที่รอตรวจได้ 1 รายการต่อสมาชิก
CREATE UNIQUE INDEX IF NOT EXISTS region_change_one_pending ON provincial.region_change_request (subject_type, subject_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS region_change_status ON provincial.region_change_request (status, created_at);

CREATE TABLE IF NOT EXISTS provincial.region_history (
  history_id     bigserial PRIMARY KEY,
  subject_type   text NOT NULL CHECK (subject_type IN ('organization', 'farmer')),
  subject_id     uuid NOT NULL,
  region_code    text,
  district_code  text,
  valid_from     timestamptz NOT NULL,
  valid_to       timestamptz,
  source         text NOT NULL CHECK (source IN ('initial', 'request', 'admin')),
  request_id     uuid REFERENCES provincial.region_change_request(request_id),
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT region_history_range CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS region_history_open ON provincial.region_history (subject_type, subject_id) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS region_history_subject ON provincial.region_history (subject_type, subject_id, valid_from);

-- จังหวัด (TH-xx) ของสมาชิก ณ เวลา ts: ตามประวัติถ้ามี ไม่มีประวัติ = ค่าปัจจุบัน
CREATE OR REPLACE FUNCTION provincial.region_at(p_type text, p_id uuid, p_ts timestamptz)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM provincial.region_history h WHERE h.subject_type = p_type AND h.subject_id = p_id)
    THEN (SELECT h.region_code FROM provincial.region_history h
           WHERE h.subject_type = p_type AND h.subject_id = p_id AND h.valid_from <= p_ts AND (h.valid_to IS NULL OR h.valid_to > p_ts)
           ORDER BY h.valid_from DESC LIMIT 1)
    ELSE CASE p_type
      WHEN 'organization' THEN (SELECT o.region_code FROM identity.organization o WHERE o.org_id = p_id)
      WHEN 'farmer' THEN (SELECT f.region_code FROM identity.farmer f WHERE f.farmer_id = p_id)
    END
  END
$$;

GRANT SELECT, INSERT, UPDATE ON provincial.region_change_request TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON provincial.region_history TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.region_history_history_id_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION provincial.region_at(text, uuid, timestamptz) TO agrolink_app;
-- เปลี่ยนจังหวัด/อำเภอของสมาชิกเมื่ออนุมัติ (agrolink_app แก้ region_code ได้เฉพาะผ่านเส้นทางนี้ในโค้ด)
GRANT UPDATE (region_code, district_code, updated_at) ON identity.organization TO agrolink_app;
GRANT UPDATE (region_code, district_code, updated_at) ON identity.farmer TO agrolink_app;
