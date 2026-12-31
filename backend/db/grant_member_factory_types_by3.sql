-- AgroLink — ประเภทสมาชิก M30 โรงงานแปรรูปผักผลไม้ และเผื่อรหัสถึง M39 (lib/memberCatalog.js · DEPLOY 173)
-- รันหลัง grant_national_member_m2.sql · รวมงานของ by1 และ by2 ไว้แล้ว · รันซ้ำได้ · ไม่แก้หรือลบข้อมูลสมาชิกเดิม
-- รันแล้วอย่ารัน grant_market_stay_mk8.sql, grant_member_buying_yard_by1.sql หรือ grant_member_carrier_types_by2.sql ซ้ำ
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('membership.member_business') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m2.sql ก่อน'; END IF;
END $$;
ALTER TABLE membership.member_business DROP CONSTRAINT IF EXISTS member_business_code_check;
ALTER TABLE membership.member_business ADD CONSTRAINT member_business_code_check CHECK (code ~ '^M(0[1-9]|[12][0-9]|3[0-9])$');
COMMIT;
SELECT 'พร้อมใช้: เลือกประเภทโรงงานแปรรูปผักผลไม้ตอนสมัคร' AS result, (SELECT count(*) FROM membership.member_business) AS businesses;
