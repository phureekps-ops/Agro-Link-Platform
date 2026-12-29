-- AgroLink — ประเภทสมาชิก M20 "ลานรับซื้อพืชผล" ในหน้าสมัครสมาชิกด้วย OTP (lib/memberCatalog.js)
-- รันหลัง grant_market_stay_mk8.sql · รันซ้ำได้ · ไม่แก้หรือลบข้อมูลสมาชิกเดิม
-- รันไฟล์นี้แล้วอย่ารัน grant_market_stay_mk8.sql ซ้ำ (จะกลับไปรับแค่ M01–M19)
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('membership.member_business') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m2.sql ก่อน'; END IF;
END $$;
ALTER TABLE membership.member_business DROP CONSTRAINT IF EXISTS member_business_code_check;
ALTER TABLE membership.member_business ADD CONSTRAINT member_business_code_check CHECK (code ~ '^M(0[1-9]|1[0-9]|20)$');
COMMIT;
SELECT position('20' IN pg_get_constraintdef(oid)) > 0 AS yard_ready FROM pg_constraint WHERE conrelid = 'membership.member_business'::regclass AND conname = 'member_business_code_check';
