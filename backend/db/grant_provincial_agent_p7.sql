-- ============================================================
-- AgroLink Provincial Portal ระยะ 4 ส่วนที่ 3 — ประเภทองค์กรใหม่ตาม 12 กลุ่มธุรกิจของ SDS — 2026-12
--   SeafoodSupplier  ผู้จำหน่ายอาหารทะเล/สัตว์น้ำ
--   MeatSupplier     ผู้จำหน่ายเนื้อสัตว์ (ไก่/หมู)
--   ProduceSupplier  ผู้จำหน่ายผักผลไม้
--     → อนุมัติ KYB แล้วได้บทบาท "ผู้รับซื้อผลผลิต" (Buyer) ด้วย ใช้พอร์ทัลผู้รับซื้อ (รับซื้อจากเกษตรกร/สหกรณ์) ได้ทันที
--       และเสนอขายในตลาด RFQ หมวดผลผลิต/สินค้าแปรรูปได้
--   InsuranceCompany บริษัทประกันภัย → สมัครและผ่าน KYB เข้าเครือข่ายจังหวัด (ยังไม่มีพอร์ทัลเฉพาะ — ทีมงานประสานบริการเอง)
--   (ต่อท้ายรายการเดิมโดยอ่านจากเงื่อนไขที่มีอยู่ เหมือน grant_provincial_agent_p1.sql)
-- รันหลัง grant_provincial_agent_p6.sql · รันซ้ำได้
-- ============================================================
DO $$
DECLARE r record; d text; t text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('identity.organization'::regclass, 'organization_org_type_check'),
                                 ('identity.organization_role'::regclass, 'organization_role_role_type_check')) v(tbl, con) LOOP
    FOREACH t IN ARRAY ARRAY['SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier', 'InsuranceCompany'] LOOP
      SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
      IF d IS NOT NULL AND position(quote_literal(t) IN d) = 0 THEN
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', format('ARRAY[%L::text, ', t)));
      END IF;
    END LOOP;
  END LOOP;
END $$;
