-- AgroLink — ประเภทสมาชิก M21 ผู้ให้บริการรถไฟ · M22 สายการเดินเรือ · M23 สายการบิน (lib/memberCatalog.js)
-- รวมงานของ grant_member_buying_yard_by1.sql (M20 ลานรับซื้อพืชผล) ไว้แล้ว — ถ้ายังไม่ได้รัน by1 รันไฟล์นี้ไฟล์เดียวพอ
-- รันซ้ำได้ · ไม่แก้หรือลบข้อมูลสมาชิกเดิม · รันแล้วอย่ารัน grant_market_stay_mk8.sql หรือ grant_member_buying_yard_by1.sql ซ้ำ
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('membership.member_business') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m2.sql ก่อน'; END IF;
END $$;
ALTER TABLE membership.member_business DROP CONSTRAINT IF EXISTS member_business_code_check;
ALTER TABLE membership.member_business ADD CONSTRAINT member_business_code_check CHECK (code ~ '^M(0[1-9]|1[0-9]|20|2[1-9])$');
COMMIT;
SELECT position('2[1-9]' IN pg_get_constraintdef(oid)) > 0 AS carrier_ready FROM pg_constraint WHERE conrelid = 'membership.member_business'::regclass AND conname = 'member_business_code_check';
