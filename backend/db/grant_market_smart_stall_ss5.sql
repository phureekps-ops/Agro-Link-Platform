-- แผงค้าอัจฉริยะ รอบ 5 (Smart Stall SDS v1.0 · ระยะ 3 ลูกค้าประจำ): แผนที่ตลาด และแจ้งคูปองใหม่ให้ผู้ติดตามที่ยอมรับ
-- รันหลัง grant_market_smart_stall_ss4.sql · รันซ้ำได้ · เพิ่มอย่างเดียว
--   ความยินยอมแยกจากการแจ้งของเข้าใหม่และนาทีทอง ผู้ติดตามเดิมทุกคนเริ่มที่ไม่รับ
--   แผงขึ้นแผนที่ตลาดเมื่อร้านกดยอมเองเท่านั้น (คนละเรื่องกับการยอมให้ทีมพันธมิตรจังหวัดเห็น) แผงเดิมทุกแผงเริ่มที่ไม่ขึ้น
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.coupon') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss4.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE market.stall_page ADD COLUMN IF NOT EXISTS on_map boolean NOT NULL DEFAULT false;        -- ร้านยอมให้ลูกค้าเจอแผงในแผนที่ตลาด
ALTER TABLE market.stall_follow ADD COLUMN IF NOT EXISTS coupons boolean NOT NULL DEFAULT false;     -- ผู้ติดตามกดรับแจ้งคูปองเอง
ALTER TABLE market.stall_follow ADD COLUMN IF NOT EXISTS coupons_at timestamptz;                     -- เวลาที่ยอมรับล่าสุด
ALTER TABLE market.coupon ADD COLUMN IF NOT EXISTS told integer CHECK (told >= 0);                   -- แจ้งไปกี่ราย · ว่าง = ร้านไม่ได้ให้แจ้ง
COMMIT;

SELECT 'พร้อมใช้: แผงค้าอัจฉริยะ รอบ 5' AS result;
