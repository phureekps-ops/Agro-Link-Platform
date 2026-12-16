-- ============================================================
-- หมวดสินค้าในแค็ตตาล็อก (พอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิต · ตลาดสินค้า · แค็ตตาล็อกที่สหกรณ์ซื้อ/ขาย) — 2026-12
--   ปุ๋ย · ฮอร์โมน · สารเคมี · อุปกรณ์ · อาหารทะเล · ไก่ · หมู · ผัก/ผลไม้ · ไข่ไก่ · บรรจุภัณฑ์ · อื่นๆ
--   รหัสเดิมใช้ต่อ: fertilizer_hormone (= ปุ๋ย) · chemical_pesticide (= สารเคมี) · equipment · other
--   รหัสใหม่: hormone · seafood · chicken · pork · vegetable_fruit · egg · packaging
--   (produce / processed_good ของแค็ตตาล็อกผลผลิตสหกรณ์คงเดิม · สินค้าเดิมไม่ถูกย้ายหมวด)
--   ต่อท้ายเงื่อนไขเดิมของ product_listing และ product_order โดยอ่านจากฐานข้อมูล
-- รันซ้ำได้
-- ============================================================
DO $$
DECLARE r record; d text; t text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('marketplace.product_listing'::regclass, 'product_listing_category_check'),
                                 ('marketplace.product_order'::regclass, 'product_order_category_check')) v(tbl, con) LOOP
    FOREACH t IN ARRAY ARRAY['hormone', 'seafood', 'chicken', 'pork', 'vegetable_fruit', 'egg', 'packaging'] LOOP
      SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
      IF d IS NOT NULL AND position(quote_literal(t) IN d) = 0 THEN
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', format('ARRAY[%L::text, ', t)));
      END IF;
    END LOOP;
  END LOOP;
END $$;
