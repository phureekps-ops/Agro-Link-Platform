-- ============================================================
-- รันย้อนหลัง 2 ไฟล์ของระบบรวมออเดอร์ที่ฐานข้อมูลจริงยังขาด (24 ธ.ค. 2569) โดยไม่ทับของใหม่
--   1. grant_offline_payment.sql          บันทึกการชำระนอกระบบ (l.paid_at) — ศูนย์บัญชาการสมาชิก หน้าสมาชิกและธุรกรรม และรวมออเดอร์ใช้
--   2. grant_group_buy_pricing_mode.sql   รูปแบบราคาของประมูลรวมออเดอร์ (gb.pricing_mode)
--   สองไฟล์นี้มีฟังก์ชัน 2 ตัวที่ไฟล์รุ่นหลังแก้ต่อแล้ว (grant_platform_fee_auto.sql · grant_group_buy_multi_seller.sql) → เก็บรุ่นปัจจุบันไว้ก่อน แล้วใส่คืนหลังรัน
--   3. เติมค่าที่อนุญาตของ 4 เงื่อนไขให้ครบ (เพิ่มอย่างเดียว ไม่ตัดค่าที่มีอยู่)
-- ทุกอย่างอยู่ในธุรกรรมเดียว: พลาดตรงไหนย้อนกลับทั้งหมด · ไม่ลบข้อมูล · รันซ้ำได้
-- วิธีใช้: tools\run-render-sql.bat backend\db\catchup_group_buy_1224.sql
-- ============================================================
\set ON_ERROR_STOP on
\pset pager off
\pset footer off
SET client_min_messages = warning;
BEGIN;
SET LOCAL lock_timeout = '30s';
DO $$ BEGIN
  IF to_regprocedure('procurement.trg_invoice_paid_seller_fee()') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_platform_fee_auto.sql ก่อน'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'confirm_group_buy_award' AND pronamespace = 'procurement'::regnamespace) THEN RAISE EXCEPTION 'ต้องรัน grant_group_buy_multi_seller.sql ก่อน'; END IF;
END $$;
CREATE TEMP TABLE keep_fn ON COMMIT DROP AS
  SELECT oid::regprocedure::text AS sig, pg_get_functiondef(oid) AS def FROM pg_proc
   WHERE pronamespace = 'procurement'::regnamespace AND proname IN ('trg_invoice_paid_seller_fee', 'confirm_group_buy_award');

\ir grant_offline_payment.sql
\ir grant_group_buy_pricing_mode.sql

-- ใส่ฟังก์ชันรุ่นปัจจุบันคืน
DO $$ DECLARE r record; BEGIN FOR r IN SELECT def FROM keep_fn LOOP EXECUTE r.def; END LOOP; END $$;

-- ค่าที่อนุญาต: ของเดิมทั้งหมด + ค่าที่ระบบรุ่นล่าสุดใช้
DO $$
DECLARE r record; have text[]; want text[]; col text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('identity.organization'::regclass, 'organization_org_type_check', 'org_type', false, ARRAY['BookingProvider','QualityInspector','InsuranceCompany','ProduceSupplier','MeatSupplier','SeafoodSupplier','ProvincialAgent','FeedSupplier','RiceCollector','RiceBroker','AgriCommunityEnterprise','Bank','Buyer','Cooperative','DroneService','DryingYardService','FarmerAidFund','FertilizerMixingService','HarvesterService','InputSupplier','Lender','Logistics','MachineryService','MarketVenue','Mill','SavingsCooperative','TractorService','TruckService','VillageFund','CreditUnion']),
      ('marketplace.service_listing'::regclass, 'service_listing_service_type_check', 'service_type', false, ARRAY['land_preparation','harvesting','pest_control','transport','drying_storage','fertilizer_mixing','straw_processing','other']),
      ('provincial.share_rule'::regclass, 'share_rule_revenue_type_check', 'revenue_type', false, ARRAY['procurement_fee','insurance_fee','seller_fee','transport_fee','coop_sale_fee','machinery_fee','carrier_membership','market_fee','booking_fee']),
      ('provincial.statement_line'::regclass, 'statement_line_revenue_type_check', 'revenue_type', true, ARRAY['procurement_fee','insurance_fee','seller_fee','transport_fee','coop_sale_fee','machinery_fee','carrier_membership','market_fee','booking_fee'])
    ) v(tbl, con, col, nullable, need) LOOP
    SELECT array_agg(m[1]) INTO have FROM pg_constraint k, regexp_matches(pg_get_constraintdef(k.oid), '''([^'']+)''', 'g') m WHERE k.conrelid = r.tbl AND k.conname = r.con;
    CONTINUE WHEN have IS NOT NULL AND have @> r.need;
    SELECT array_agg(x ORDER BY x) INTO want FROM (SELECT unnest(COALESCE(have, '{}')) AS x UNION SELECT unnest(r.need)) u;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.tbl, r.con);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%s%I IN (%s))', r.tbl, r.con, CASE WHEN r.nullable THEN format('%I IS NULL OR ', r.col) ELSE '' END, r.col, (SELECT string_agg(quote_literal(x), ', ' ORDER BY x) FROM unnest(want) x));
    RAISE WARNING 'เติมค่าที่ขาดใน %', r.con;
  END LOOP;
END $$;
COMMIT;
SELECT 'พร้อมใช้: ชำระนอกระบบและรูปแบบราคา' AS result,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'procurement' AND (table_name, column_name) IN (('group_buy_settlement_line', 'paid_at'), ('group_buy', 'pricing_mode'))) AS columns_ready,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'procurement'::regnamespace AND proname = 'confirm_group_buy_award' AND prosrc LIKE '%seller%') > 0 AS newer_functions_kept;
