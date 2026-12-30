-- AgroLink -- สมัครและเข้าสู่ระบบด้วย Google (DEPLOY 170)
--
--   authn.login_identity.kind เพิ่ม 'google' (เก็บเลขประจำบัญชี Google ไม่เก็บอีเมลเต็ม: label = อีเมลแบบปิดบางส่วน)
--   LINE และเบอร์มือถือใช้ได้เหมือนเดิม ไม่แก้ข้อมูลเดิม
--
-- ต้องรันหลัง grant_auth_login.sql และ grant_national_member_m2.sql · รันซ้ำได้
-- ============================================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('authn.login_identity') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_auth_login.sql ก่อน'; END IF;
  IF to_regclass('membership.registration') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m2.sql ก่อน'; END IF;
END $$;

BEGIN;
ALTER TABLE authn.login_identity DROP CONSTRAINT IF EXISTS login_identity_kind_check;
ALTER TABLE authn.login_identity ADD CONSTRAINT login_identity_kind_check CHECK (kind IN ('phone', 'line', 'google'));
ALTER TABLE authn.login_identity DROP CONSTRAINT IF EXISTS login_identity_check;
ALTER TABLE authn.login_identity ADD CONSTRAINT login_identity_check CHECK (
  (kind = 'phone' AND value ~ '^\+[1-9][0-9]{7,14}$') OR (kind = 'line' AND value ~ '^U[0-9a-f]{32}$') OR (kind = 'google' AND value ~ '^[A-Za-z0-9_-]{6,255}$'));
COMMIT;

SELECT 'พร้อมใช้: สมัครและเข้าสู่ระบบด้วย Google' AS result, (SELECT count(*) FROM authn.login_identity WHERE revoked_at IS NULL) AS identities;
