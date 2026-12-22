-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ข้อ 103 — ลิงก์และ QR ของส่วนกลาง — 2026-12
--   ลิงก์ชวนสมัครเดิมต้องมีพันธมิตรเป็นเจ้าของ · จังหวัดที่ส่วนกลางดูแลเองจึงสร้างลิงก์นับผลไม่ได้
--   agent_org_id ว่าง = ลิงก์ของส่วนกลาง (ไม่ผูกกับเขตของพันธมิตร ใช้ได้จนกว่าจะปิด) · ลิงก์เดิมทุกลิงก์ไม่เปลี่ยน
-- รันหลัง grant_national_member_m5.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.v_invitee') IS NULL THEN RAISE EXCEPTION 'run grant_national_member_m5.sql first / ต้องรัน grant_national_member_m5.sql ก่อน'; END IF;
END $$;
ALTER TABLE provincial.invite ALTER COLUMN agent_org_id DROP NOT NULL;
ALTER TABLE provincial.referral ALTER COLUMN agent_org_id DROP NOT NULL;
-- ลิงก์หลักของหน้าเว็บจังหวัดและลิงก์ของพนักงานต้องเป็นของพันธมิตรเสมอ
ALTER TABLE provincial.invite DROP CONSTRAINT IF EXISTS invite_office;
ALTER TABLE provincial.invite ADD CONSTRAINT invite_office CHECK (agent_org_id IS NOT NULL OR (NOT is_default AND member_id IS NULL AND kind IS NOT NULL));
CREATE INDEX IF NOT EXISTS invite_hq ON provincial.invite (province_code, created_at DESC) WHERE agent_org_id IS NULL;

SELECT 'พร้อมใช้: ลิงก์และ QR ของส่วนกลาง' AS result, count(*) FILTER (WHERE agent_org_id IS NOT NULL) AS partner_links, count(*) FILTER (WHERE agent_org_id IS NULL) AS hq_links FROM provincial.invite;
