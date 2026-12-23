-- ============================================================
-- AgroLink Provincial Portal ระยะ 3 ส่วนที่ 1 — ทีมของตัวแทน + Pipeline ผู้มุ่งหวัง — 2026-12
--   1. ทีม: บัญชีพนักงานรายคนของตัวแทน (ใช้ identity.organization_member เดิม แบบเดียวกับเจ้าหน้าที่สหกรณ์)
--      บทบาท agent.manager (ผู้จัดการ) · agent.sales (ฝ่ายขาย/ลงพื้นที่) · agent.viewer (ดูอย่างเดียว)
--      พนักงานเข้าสู่ระบบด้วยรหัสที่ตัวแทนส่งให้ แล้วผูกเบอร์มือถือ/LINE ครั้งแรกตามระบบเข้าสู่ระบบเดิม
--   2. ลิงก์ชวนสมัครรายพนักงาน (invite.member_id) — วัดผลงานรายคน (ไม่ใช้คิดส่วนแบ่ง)
--   3. Pipeline: ผู้มุ่งหวัง (lead) ขั้น ผู้มุ่งหวัง → นัดพบ → เสนอ → ตกลง → เปิดใช้งาน (หรือไม่สำเร็จ) ตามแบบ WorkOS
--      + กิจกรรม (โทร เยี่ยม ประชุม บันทึก) และนัดครั้งถัดไป · เปิดใช้งาน = ผูกกับองค์กรที่สมัครแล้วในจังหวัด
-- รันหลัง grant_provincial_agent_p2.sql · รันซ้ำได้
-- ============================================================

INSERT INTO identity.role (role_code, description) VALUES
  ('agent.manager', 'ผู้จัดการทีมตัวแทนจังหวัด — เห็นทุกส่วนของพอร์ทัลตัวแทน จัดการทีม (ฝ่ายขาย/ดูอย่างเดียว) และ Pipeline ของทุกคน'),
  ('agent.sales', 'ฝ่ายขาย/ลงพื้นที่ของตัวแทนจังหวัด — ดูข้อมูลจังหวัด ดูแลผู้มุ่งหวังของตน และสร้างลิงก์ชวนสมัครของตน'),
  ('agent.viewer', 'ผู้ดูข้อมูลของตัวแทนจังหวัด — ดูภาพรวม สมาชิก และ Pipeline อย่างเดียว')
ON CONFLICT (role_code) DO NOTHING;

-- เปลี่ยนบทบาทพนักงานของตัวแทน (agrolink_app ไม่มีสิทธิ์แก้ subject_role โดยตรง) — เฉพาะองค์กรตัวแทน + บทบาท agent.*
CREATE OR REPLACE FUNCTION identity.set_agent_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('agent.manager', 'agent.sales', 'agent.finance', 'agent.dock', 'agent.viewer') THEN
    RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของทีมตัวแทน: %', p_role_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member m JOIN identity.organization o ON o.org_id = m.org_id
                  WHERE m.member_id = p_member_id AND o.org_type = 'ProvincialAgent') THEN
    RAISE EXCEPTION 'ไม่พบพนักงานของตัวแทน %', p_member_id;
  END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'agent.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_agent_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_agent_staff_role(uuid, text) TO agrolink_app;

ALTER TABLE provincial.invite ADD COLUMN IF NOT EXISTS member_id uuid REFERENCES identity.organization_member(member_id);
CREATE INDEX IF NOT EXISTS invite_member ON provincial.invite (member_id) WHERE member_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS provincial.lead (
  lead_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code    text NOT NULL REFERENCES registry.province(province_code),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  org_type         text,
  contact_name     text CHECK (contact_name IS NULL OR char_length(contact_name) <= 120),
  phone            text CHECK (phone IS NULL OR phone ~ '^[0-9+\- ]{6,20}$'),
  district_code    text,
  note             text CHECK (note IS NULL OR char_length(note) <= 1000),
  directory_id     uuid REFERENCES registry.coop_directory(directory_id),
  stage            text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead', 'meeting', 'proposal', 'agreement', 'activation', 'lost')),
  lost_reason      text CHECK (lost_reason IS NULL OR char_length(lost_reason) <= 300),
  owner_member_id  uuid REFERENCES identity.organization_member(member_id),
  next_action_at   timestamptz,
  next_action      text CHECK (next_action IS NULL OR char_length(next_action) <= 200),
  linked_org_id    uuid REFERENCES identity.organization(org_id),
  activated_at     timestamptz,
  created_by       text NOT NULL,
  created_by_member uuid REFERENCES identity.organization_member(member_id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lead_activation CHECK ((stage = 'activation') = (linked_org_id IS NOT NULL) AND (stage <> 'activation' OR activated_at IS NOT NULL)),
  CONSTRAINT lead_lost CHECK ((stage = 'lost') = (lost_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS lead_agent ON provincial.lead (agent_org_id, province_code, stage);
CREATE INDEX IF NOT EXISTS lead_owner ON provincial.lead (owner_member_id) WHERE owner_member_id IS NOT NULL;
-- สหกรณ์ในทะเบียนรายเดียวอยู่ใน Pipeline ที่ยังเปิดได้ 1 รายการต่อตัวแทน · องค์กรหนึ่งผูกกับ lead ที่เปิดใช้งานได้ 1 รายการต่อตัวแทน
CREATE UNIQUE INDEX IF NOT EXISTS lead_directory_open ON provincial.lead (agent_org_id, directory_id) WHERE directory_id IS NOT NULL AND stage <> 'lost';
CREATE UNIQUE INDEX IF NOT EXISTS lead_org_once ON provincial.lead (agent_org_id, linked_org_id) WHERE linked_org_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS provincial.lead_activity (
  activity_id   bigserial PRIMARY KEY,
  lead_id       uuid NOT NULL REFERENCES provincial.lead(lead_id),
  kind          text NOT NULL CHECK (kind IN ('call', 'visit', 'meeting', 'note', 'stage', 'assign')),
  note          text CHECK (note IS NULL OR char_length(note) <= 1000),
  from_stage    text,
  to_stage      text,
  happened_at   timestamptz NOT NULL DEFAULT now(),
  actor         text NOT NULL,
  member_id     uuid REFERENCES identity.organization_member(member_id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_activity_lead ON provincial.lead_activity (lead_id, happened_at);

GRANT SELECT, INSERT, UPDATE ON provincial.lead TO agrolink_app;
GRANT SELECT, INSERT ON provincial.lead_activity TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.lead_activity_activity_id_seq TO agrolink_app;
