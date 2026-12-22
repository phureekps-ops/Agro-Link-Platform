-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 3 — ส่งต่อและติดตาม — 2026-12
--   ข้อตัดสินใจ (22 ธ.ค. 2569): จังหวัดหลักของสมาชิกเป็นผู้ดูแล · จังหวัดที่ยังไม่มีพันธมิตรเข้าคิวส่วนกลาง
--     · พันธมิตรเห็นชื่อ อำเภอ เบอร์ของบุคคลเฉพาะรายที่ยินยอม (ถอนแล้วมีผลทันที)
--
--   หน่วยงาน (office) = 'hq' (ส่วนกลาง) หรือ org_id ของพันธมิตรจังหวัด
--     แต่ละหน่วยงานมีแถวติดตามและบันทึกของตนเอง — เปลี่ยนพันธมิตรหรือย้ายจังหวัด หน่วยงานใหม่เริ่มจาก "ยังไม่ติดต่อ" และไม่เห็นบันทึกของหน่วยงานเดิม
--
--   1. follow_up       สถานะการติดตามต่อหน่วยงาน (ผู้รับผิดชอบ นัดถัดไป แนะนำแล้ว ปิดการติดตาม)
--   2. contact         บันทึกการติดต่อ (โทร เยี่ยม LINE นัดพบ บันทึก) และการเปิดดูเบอร์ — เพิ่มอย่างเดียว
--   3. office_notice   ตำแหน่งล่าสุดที่ส่งอีเมลแจ้งสมาชิกใหม่
--   4. contact_phone() เบอร์ของสมาชิก (ใช้ผ่าน backend ที่ตรวจสิทธิ์และความยินยอมแล้ว)
-- รันหลัง grant_national_member_m2.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.registration') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m2.sql ก่อน'; END IF;
  IF to_regclass('provincial.lead') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_agent_p3.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. การติดตามต่อหน่วยงาน
CREATE TABLE IF NOT EXISTS membership.follow_up (
  member_id        uuid NOT NULL REFERENCES membership.member(member_id),
  office           text NOT NULL,
  agent_org_id     uuid REFERENCES identity.organization(org_id),
  owner_staff_id   uuid REFERENCES identity.organization_member(member_id),   -- พนักงานพันธมิตรที่รับผิดชอบ
  owner_admin      text CHECK (owner_admin IS NULL OR char_length(owner_admin) <= 80),       -- ผู้ดูแลระบบที่รับเรื่อง (คิวส่วนกลาง)
  owner_admin_name text CHECK (owner_admin_name IS NULL OR char_length(owner_admin_name) <= 200),
  next_action      text CHECK (next_action IS NULL OR char_length(next_action) <= 200),
  next_action_at   timestamptz,
  first_contact_at timestamptz,
  last_contact_at  timestamptz,
  introduced_at    timestamptz,                                               -- แนะนำบริการแล้ว
  closed_at        timestamptz,
  closed_reason    text CHECK (closed_reason IS NULL OR char_length(closed_reason) BETWEEN 2 AND 300),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, office),
  CONSTRAINT follow_up_office CHECK ((office = 'hq' AND agent_org_id IS NULL AND owner_staff_id IS NULL) OR (office = agent_org_id::text AND owner_admin IS NULL)),
  CONSTRAINT follow_up_closed CHECK ((closed_at IS NULL) = (closed_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS follow_up_staff ON membership.follow_up (owner_staff_id) WHERE owner_staff_id IS NOT NULL;

-- ---------------------------------------------------------------- 2. บันทึกการติดต่อ
CREATE TABLE IF NOT EXISTS membership.contact (
  contact_id   bigserial PRIMARY KEY,
  member_id    uuid NOT NULL REFERENCES membership.member(member_id),
  office       text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('call', 'visit', 'line', 'meeting', 'note', 'assign', 'introduced', 'closed', 'reopened', 'phone_viewed')),
  note         text CHECK (note IS NULL OR char_length(note) <= 1000),
  happened_at  timestamptz NOT NULL DEFAULT now(),
  actor        text NOT NULL,
  actor_name   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contact_member ON membership.contact (member_id, office, happened_at DESC);

-- ---------------------------------------------------------------- 3. อีเมลแจ้งสมาชิกใหม่ (จำนวนเท่านั้น ไม่มีข้อมูลส่วนบุคคล)
CREATE TABLE IF NOT EXISTS membership.office_notice (
  office       text PRIMARY KEY,
  seen_until   timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz,
  last_try_at  timestamptz,
  last_error   text
);

-- สมาชิกที่สมัครหลังเปิดระบบสมาชิก (บัญชีเดิมก่อนหน้านั้นไม่เข้าคิวติดตาม)
CREATE INDEX IF NOT EXISTS member_new_region ON membership.member (region_code, created_at) WHERE status = 'active' AND source <> 'legacy';

-- ---------------------------------------------------------------- 4. เบอร์โทรของสมาชิก
CREATE OR REPLACE FUNCTION membership.contact_phone(p_member uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(m.phone,
    (SELECT f.phone FROM membership.member_account a JOIN identity.farmer f ON f.farmer_id = a.subject_id
      WHERE a.member_id = m.member_id AND a.subject_type = 'farmer' AND a.relation = 'self' AND a.ended_at IS NULL LIMIT 1),
    (SELECT li.value FROM membership.member_account a JOIN authn.login_identity li ON li.subject_type = a.subject_type AND li.subject_id = a.subject_id
      WHERE a.member_id = m.member_id AND a.relation = 'self' AND a.ended_at IS NULL AND li.kind = 'phone' AND li.revoked_at IS NULL ORDER BY li.verified_at DESC LIMIT 1))
    FROM membership.member m WHERE m.member_id = p_member
$$;
REVOKE ALL ON FUNCTION membership.contact_phone(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION membership.contact_phone(uuid) TO agrolink_app;

GRANT SELECT, INSERT, UPDATE ON membership.follow_up, membership.office_notice TO agrolink_app;
GRANT SELECT, INSERT ON membership.contact TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE membership.contact_contact_id_seq TO agrolink_app;

SELECT 'พร้อมใช้: ส่งต่อและติดตามสมาชิกใหม่' AS result,
       (SELECT count(*) FROM membership.member WHERE status = 'active' AND source <> 'legacy') AS new_members,
       (SELECT count(*) FROM provincial.territory WHERE status IN ('pilot', 'active')) AS partner_provinces;
