-- ============================================================
-- Rice Procurement SDS — R7 ธุรกรรมตัวอย่าง (DEMO) ข้าวหอมมะลิ 5,000 ตัน ในระบบจริง — 2026-12
-- ต่อจาก grant_rice_roles_r4.sql (R5 รายงาน และ R6 ภาษาอังกฤษ ไม่มี SQL)
--   1. demo_organization: องค์กรตัวอย่างตาม SDS Part 11 (ผู้ซื้อ · โรงสี A/B/C · สหกรณ์ A/B · ผู้ตรวจคุณภาพ · ขนส่ง · สถาบันการเงิน)
--      ชื่อขึ้นต้น [DEMO] · ไม่มีจังหวัดของบัญชี (ไม่เข้าแดชบอร์ด/ส่วนแบ่งตัวแทนจังหวัด) · ทีมงานสร้างจากหน้าแอดมินเท่านั้น
--   2. procurement.is_demo_org(org) — ใช้กันข้อมูลตัวอย่างออกจาก KPI/รายงานรวมของทีมงาน ราคาตลาด รายชื่อผู้ตรวจ/ผู้ขายที่เชิญได้
--      และค่าธรรมเนียม (ค่าธรรมเนียมของรายการตัวอย่างบันทึกเป็น "ยกเว้น" — คำนวณให้ดูแต่ไม่เรียกเก็บ)
--   3. demo_run: การเดินธุรกรรมตัวอย่างทีละขั้นผ่าน API จริงของระบบ (ไม่แก้ฐานข้อมูลตรง) พร้อมบันทึกผลแต่ละขั้น
-- รันหลัง grant_rice_roles_r4.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS procurement.demo_organization (
  org_id      uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  demo_key    text NOT NULL UNIQUE CHECK (demo_key ~ '^[a-z_]{2,30}$'),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION procurement.is_demo_org(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, procurement AS $$
  SELECT p_org IS NOT NULL AND EXISTS (SELECT 1 FROM procurement.demo_organization d WHERE d.org_id = p_org)
$$;

CREATE SEQUENCE IF NOT EXISTS procurement.demo_run_seq;
CREATE TABLE IF NOT EXISTS procurement.demo_run (
  run_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_no      text NOT NULL UNIQUE,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  step        integer NOT NULL DEFAULT 0 CHECK (step >= 0),
  state       jsonb NOT NULL DEFAULT '{}'::jsonb,
  log         jsonb NOT NULL DEFAULT '[]'::jsonb,
  error       text CHECK (error IS NULL OR char_length(error) <= 2000),
  busy_until  timestamptz,
  started_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON procurement.demo_organization TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.is_demo_org(uuid) TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.demo_run_seq TO agrolink_app;
GRANT SELECT, INSERT ON procurement.demo_run TO agrolink_app;
GRANT UPDATE (status, step, state, log, error, busy_until, updated_at) ON procurement.demo_run TO agrolink_app;
