-- AgroLink -- กิจการแบบ "ผู้นำเข้า ขายท้ายตู้" ในพอร์ทัลร้านค้า (DEPLOY 172)
-- รันหลัง grant_market_plant_pl1.sql · รันซ้ำได้ · ไม่แก้กิจการที่ร้านเลือกไว้ สินค้า ตู้ หรือคำสั่งซื้อเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.shop_profile') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_plant_pl1.sql ก่อน'; END IF;
  IF to_regclass('market.tail') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_tail_mk4.sql ก่อน'; END IF;
END $$;

BEGIN;
ALTER TABLE market.shop_profile DROP CONSTRAINT IF EXISTS shop_profile_kind_check;
ALTER TABLE market.shop_profile ADD CONSTRAINT shop_profile_kind_check CHECK (kind IN ('stall', 'plant', 'importer'));   -- importer = ผู้นำเข้า ขายท้ายตู้
COMMIT;

SELECT 'พร้อมใช้: ผู้นำเข้า ขายท้ายตู้' AS result, (SELECT count(*) FROM market.shop_profile) AS shops;
