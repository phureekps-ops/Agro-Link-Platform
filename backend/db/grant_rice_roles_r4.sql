-- ============================================================
-- Rice Procurement SDS — R4 บทบาท: เจ้าหน้าที่จัดซื้อ AgroLink · ผู้ตรวจคุณภาพภายนอก (Quality Passport) · ผู้ดูแลคลัง/ผู้ดูในทีมผู้ขาย — 2026-12
-- ต่อจาก grant_rice_settlement_r3.sql
--   1. เจ้าหน้าที่จัดซื้อ AgroLink (ทีมงานในหน้าแอดมิน): ดูทุกรอบ/ข้อเสนอ/ห้องต่อรอง/ใบสั่งซื้อหลัก/ใบสรุปยอด
--      และ "ร่างผลจัดสรรแนะนำ" ให้ผู้ซื้อ (allocation_recommendation) — ผู้ซื้อกดใช้/ไม่ใช้เอง แล้วยังต้องยืนยันผลจัดสรรตามปกติ
--   2. ผู้ตรวจคุณภาพภายนอก: ประเภทองค์กร/บทบาทใหม่ QualityInspector (สมัคร + KYB แบบองค์กรอื่น)
--      ผู้ซื้อหรือผู้ขายขอตรวจ ล็อต หรือ เที่ยวส่งมอบ (inspection_request) → ผู้ตรวจรับงาน/ปฏิเสธ → บันทึกผล
--      PASS / CONDITIONAL_PASS / FAIL / RETEST_REQUIRED พร้อมค่าที่วัด เครื่องมือ การสอบเทียบ ตัวอย่าง ภาพ/ผลแล็บ
--      ผลกับล็อต: PASS = ผ่าน · FAIL = ไม่ผ่าน (เสนอขาย/จอง/ส่งไม่ได้) · ผลกับเที่ยว: FAIL / RETEST_REQUIRED = ผู้ซื้อรับเต็มไม่ได้
--      Quality Passport: ประวัติคุณภาพทั้งหมดของล็อต (ผลตรวจทุกระดับ เที่ยวส่ง การรับ/ปฏิเสธของผู้ซื้อ)
--   3. ทีมของผู้ซื้อ/ผู้ขายในระบบจัดซื้อ: บัญชีพนักงานรายคน บทบาท rice.warehouse (ผู้ดูแลคลัง) · rice.viewer (ดูอย่างเดียว)
--      ผู้ดูแลคลัง: รับเข้า/ปรับ/ระงับสต็อก รวม/สีล็อต บันทึกผลตรวจล็อต บันทึกการขึ้นของ/ใบชั่งต้นทาง — งานการค้า (เสนอราคา ยืนยัน อนุมัติ เงิน) ทำไม่ได้
-- รันหลัง grant_rice_settlement_r3.sql · รันซ้ำได้
-- ============================================================

-- 2a. ประเภทองค์กร/บทบาท QualityInspector
DO $$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('identity.organization_role'::regclass, 'organization_role_role_type_check'),
                                 ('identity.organization'::regclass, 'organization_org_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''QualityInspector''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''QualityInspector''::text, '));
    END IF;
  END LOOP;
END $$;

-- 1. ผลจัดสรรแนะนำจากเจ้าหน้าที่จัดซื้อ
CREATE TABLE IF NOT EXISTS procurement.allocation_recommendation (
  rec_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id      uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  lines         jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  total         numeric(14,2) NOT NULL,
  note          text CHECK (note IS NULL OR char_length(note) <= 1000),
  prepared_by   text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'dismissed', 'superseded', 'expired')),
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS allocation_recommendation_one_pending ON procurement.allocation_recommendation (round_id) WHERE status = 'pending';

-- 2b. คำขอตรวจคุณภาพโดยผู้ตรวจภายนอก
ALTER TABLE procurement.rice_attachment DROP CONSTRAINT IF EXISTS rice_attachment_kind_check;
ALTER TABLE procurement.rice_attachment ADD CONSTRAINT rice_attachment_kind_check
  CHECK (kind IN ('weigh_photo', 'loading_photo', 'pod_photo', 'quality_photo', 'lab_report', 'disbursement_evidence', 'payment_slip',
                  'negotiation_doc', 'inspection_evidence'));

CREATE SEQUENCE IF NOT EXISTS procurement.inspection_request_seq;
CREATE TABLE IF NOT EXISTS procurement.inspection_request (
  request_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no        text NOT NULL UNIQUE,
  requester_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  requester_side    text NOT NULL CHECK (requester_side IN ('buyer', 'supplier')),
  inspector_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  lot_id            uuid REFERENCES procurement.rice_lot(lot_id),
  delivery_id       uuid REFERENCES procurement.sourcing_delivery(delivery_id),
  round_id          uuid REFERENCES procurement.sourcing_round(round_id),
  scope             text NOT NULL CHECK (char_length(scope) BETWEEN 5 AND 1000),
  inspection_location text CHECK (inspection_location IS NULL OR char_length(inspection_location) <= 300),
  status            text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'accepted', 'declined', 'completed', 'cancelled')),
  response_note     text CHECK (response_note IS NULL OR char_length(response_note) <= 500),
  accepted_at       timestamptz,
  result            text CHECK (result IS NULL OR result IN ('PASS', 'CONDITIONAL_PASS', 'FAIL', 'RETEST_REQUIRED')),
  measurements      jsonb,
  evaluation        jsonb,
  equipment         text CHECK (equipment IS NULL OR char_length(equipment) <= 300),
  calibration       text CHECK (calibration IS NULL OR char_length(calibration) <= 300),
  sample_ref        text CHECK (sample_ref IS NULL OR char_length(sample_ref) <= 120),
  sample_qty        text CHECK (sample_qty IS NULL OR char_length(sample_qty) <= 60),
  lab_name          text CHECK (lab_name IS NULL OR char_length(lab_name) <= 200),
  inspector_name    text CHECK (inspector_name IS NULL OR char_length(inspector_name) <= 200),
  inspected_at      timestamptz,
  result_note       text CHECK (result_note IS NULL OR char_length(result_note) <= 1000),
  file_ids          uuid[] NOT NULL DEFAULT '{}',
  completed_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inspection_request_target CHECK ((lot_id IS NOT NULL) <> (delivery_id IS NOT NULL)),
  CONSTRAINT inspection_request_result CHECK ((status = 'completed') = (result IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS inspection_request_inspector_idx ON procurement.inspection_request (inspector_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inspection_request_lot_idx ON procurement.inspection_request (lot_id) WHERE lot_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inspection_request_delivery_idx ON procurement.inspection_request (delivery_id) WHERE delivery_id IS NOT NULL;

-- ผลตรวจล็อตจากผู้ตรวจภายนอกเก็บใน rice_quality_test ด้วย (inspector_role = 'inspector')
ALTER TABLE procurement.rice_quality_test DROP CONSTRAINT IF EXISTS rice_quality_test_inspector_role_check;
ALTER TABLE procurement.rice_quality_test ADD CONSTRAINT rice_quality_test_inspector_role_check
  CHECK (inspector_role IN ('supplier', 'buyer', 'platform', 'inspector'));

-- 3. บทบาทพนักงานในระบบจัดซื้อ
INSERT INTO identity.role (role_code, description) VALUES
  ('rice.warehouse', 'ผู้ดูแลคลังของผู้ขาย/ผู้ซื้อในระบบจัดซื้อ — รับเข้า/ปรับ/ระงับสต็อกรายล็อต รวม/สีล็อต บันทึกผลตรวจล็อต บันทึกการขึ้นของและใบชั่ง'),
  ('rice.viewer', 'ผู้ดูข้อมูลในระบบจัดซื้อ — ดูอย่างเดียว')
ON CONFLICT (role_code) DO NOTHING;

CREATE OR REPLACE FUNCTION identity.set_rice_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('rice.warehouse', 'rice.viewer') THEN
    RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของทีมระบบจัดซื้อ: %', p_role_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member WHERE member_id = p_member_id) THEN
    RAISE EXCEPTION 'ไม่พบพนักงาน %', p_member_id;
  END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'rice.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_rice_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_rice_staff_role(uuid, text) TO agrolink_app;

GRANT SELECT, INSERT ON procurement.allocation_recommendation TO agrolink_app;
GRANT UPDATE (status, decided_at, decision_note) ON procurement.allocation_recommendation TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.inspection_request_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.inspection_request TO agrolink_app;
