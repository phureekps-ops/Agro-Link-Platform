-- ============================================================================
-- fix_contract_rls_owner.sql : แก้ "ออกสัญญา/ใบสั่งซื้อไม่ได้" บน Render (500 internal_error)
-- ============================================================================
-- อาการ: ผู้ขายรายสุดท้ายยืนยันปริมาณ → 500 · ฐานข้อมูลตอบ
--   new row violates row-level security policy for table "contract"
--
-- สาเหตุ: contract.contract และ underwriting.loan_application ตั้ง FORCE ROW LEVEL SECURITY ไว้ และมีแต่ policy อ่าน (SELECT)
--   ฟังก์ชันที่ออกเอกสาร (issue_sourcing_documents, confirm_group_buy_award, create_contract_from_award, submit_application ฯลฯ)
--   เป็น SECURITY DEFINER ออกแบบให้ทำงานในสิทธิ์ "เจ้าของตาราง" ซึ่งต้องไม่ติด RLS
--   ตอนพัฒนาเจ้าของคือ superuser (ข้าม RLS เสมอ) แต่บน Render เจ้าของคือผู้ใช้ agrolink ธรรมดา → FORCE ทำให้เจ้าของติด RLS ด้วย
--   จึงเขียนไม่ได้เลย
--
-- แก้: เลิก FORCE เฉพาะ 2 ตารางนี้ (RLS ยังเปิดอยู่ตามเดิม)
--   · คำขอของผู้ใช้ทุกคนทำงานในบทบาท agrolink_app ซึ่งไม่ใช่เจ้าของตาราง → ยังถูกจำกัดให้เห็นเฉพาะสัญญา/คำขอของตนเหมือนเดิม
--   · มีผลเฉพาะฟังก์ชันของระบบที่ทำงานในสิทธิ์เจ้าของตาราง
-- ไม่แก้ข้อมูลเดิม · รันซ้ำได้
-- ============================================================================
BEGIN;

ALTER TABLE contract.contract NO FORCE ROW LEVEL SECURITY;
ALTER TABLE underwriting.loan_application NO FORCE ROW LEVEL SECURITY;

-- ตรวจผล: RLS ต้องยังเปิด · agrolink_app ต้องยังติด RLS · ฟังก์ชันออกเอกสารต้องเป็นของเจ้าของตาราง (ไม่ผ่าน = ยกเลิกทั้งไฟล์)
DO $$
DECLARE t record; v_bad text;
BEGIN
  FOR t IN SELECT c.oid, c.oid::regclass AS name, c.relowner, c.relrowsecurity
             FROM pg_class c WHERE c.oid IN ('contract.contract'::regclass, 'underwriting.loan_application'::regclass) LOOP
    IF NOT t.relrowsecurity THEN RAISE EXCEPTION 'RLS ของ % ไม่ได้เปิดอยู่', t.name; END IF;
    IF pg_has_role('agrolink_app', t.relowner, 'USAGE') THEN RAISE EXCEPTION 'agrolink_app มีสิทธิ์เจ้าของ % — ห้ามใช้ไฟล์นี้', t.name; END IF;
  END LOOP;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
   WHERE p.prosecdef AND p.prosrc ~* '(insert\s+into|update)\s+contract\.contract\M'
     AND NOT (r.rolsuper OR r.rolbypassrls OR p.proowner = (SELECT relowner FROM pg_class WHERE oid = 'contract.contract'::regclass));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'ฟังก์ชันเหล่านี้ไม่ใช่ของเจ้าของตารางสัญญา: %', v_bad; END IF;
END $$;

COMMIT;
