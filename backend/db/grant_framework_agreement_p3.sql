-- ============================================================
-- ระบบจัดซื้อ P3 — สัญญาระยะยาว (Framework Agreement) + สั่งซื้อเป็นงวด (Call-off) — 2026-12
-- ใช้ได้ทุกสินค้าในระบบจัดซื้อ (ข้าว · วัตถุดิบอาหารสัตว์ · ปุ๋ย)
--   1. ผู้ซื้อเสนอสัญญากับผู้ขายหนึ่งราย: สินค้า/เกรด · ราคาต่อตัน (ส่งถึง/หน้าคลัง) · เพดานปริมาณตลอดสัญญา · ปริมาณขั้นต่ำที่ผู้ซื้อตั้งใจซื้อ (ไม่บังคับ) ·
--      ช่วงเวลา · ปริมาณขั้นต่ำต่องวด · แจ้งล่วงหน้ากี่วัน · เวลาให้ผู้ขายยืนยันงวด · ข้อกำหนดคุณภาพ (สูตรหัก/เกณฑ์ปฏิเสธแบบ F3) · เงื่อนไขชำระเงิน
--      → ผู้ขายยอมรับ (สินค้าที่ต้องมีเอกสารกำกับ: เลือกทะเบียนผลิตภัณฑ์ + ต้องมีใบอนุญาตที่ใช้ได้) / ปฏิเสธ
--   2. ปรับราคาระหว่างสัญญา: ฝ่ายหนึ่งเสนอราคาใหม่ + วันเริ่มใช้ → อีกฝ่ายยอมรับ/ปฏิเสธ (ประวัติราคาทั้งหมดเก็บไว้)
--   3. สั่งซื้อเป็นงวด: ผู้ซื้อสั่ง → ระบบสร้างรายการซื้อ (procurement_method = 'framework') ด้วยราคาที่มีผลวันนี้ →
--      ผู้ขายยืนยัน → สัญญา/ใบสั่งซื้อ → ส่งมอบ/ตรวจรับ/ใบแจ้งหนี้ ตามระบบเดิมทั้งหมด · รวมทุกงวดไม่เกินเพดาน
--   4. ยุติสัญญา (ฝ่ายใดก็ได้ + เหตุผล): สั่งงวดใหม่ไม่ได้ งวดที่ออกใบสั่งซื้อแล้วดำเนินต่อ
-- รันหลัง grant_fertilizer_procurement_p2.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.sourcing_round DROP CONSTRAINT IF EXISTS sourcing_round_procurement_method_check;
ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_procurement_method_check
  CHECK (procurement_method IN ('open', 'invited', 'reverse_auction', 'direct', 'framework'));

CREATE SEQUENCE IF NOT EXISTS procurement.framework_agreement_seq;
CREATE TABLE IF NOT EXISTS procurement.framework_agreement (
  fa_id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fa_no               text NOT NULL UNIQUE,
  buyer_org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  supplier_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  commodity_id        uuid NOT NULL REFERENCES procurement.commodity(commodity_id),
  grade               text CHECK (grade IS NULL OR char_length(grade) <= 80),
  title               text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 200),
  price_basis         text NOT NULL CHECK (price_basis IN ('delivered', 'ex_mill')),
  max_tons            numeric(14,3) NOT NULL CHECK (max_tons > 0),
  min_tons            numeric(14,3) CHECK (min_tons IS NULL OR min_tons >= 0),
  original_unit       text NOT NULL DEFAULT 'ton',
  valid_from          date NOT NULL,
  valid_to            date NOT NULL,
  call_off_min_tons   numeric(14,3) NOT NULL DEFAULT 0 CHECK (call_off_min_tons >= 0),
  lead_days           integer NOT NULL DEFAULT 0 CHECK (lead_days BETWEEN 0 AND 60),
  confirm_hours       integer NOT NULL DEFAULT 24 CHECK (confirm_hours BETWEEN 1 AND 168),
  quality_requirements jsonb NOT NULL DEFAULT '[]'::jsonb,
  payment_terms       text CHECK (payment_terms IS NULL OR char_length(payment_terms) <= 500),
  packaging           text CHECK (packaging IS NULL OR char_length(packaging) <= 300),
  notes               text CHECK (notes IS NULL OR char_length(notes) <= 1000),
  registration_doc_id uuid REFERENCES procurement.supplier_compliance_doc(doc_id),
  origin_address      text CHECK (origin_address IS NULL OR char_length(origin_address) BETWEEN 5 AND 500),   -- ผู้ขายระบุตอนยอมรับ
  origin_province     text CHECK (origin_province IS NULL OR char_length(origin_province) BETWEEN 2 AND 100),
  source_allocation_id uuid REFERENCES procurement.sourcing_allocation(allocation_id),
  status              text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'declined', 'withdrawn', 'terminated')),
  respond_note        text CHECK (respond_note IS NULL OR char_length(respond_note) <= 500),
  responded_at        timestamptz,
  terminated_by       uuid REFERENCES identity.organization(org_id),
  terminate_reason    text CHECK (terminate_reason IS NULL OR char_length(terminate_reason) <= 500),
  terminated_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT framework_agreement_parties CHECK (buyer_org_id <> supplier_org_id),
  CONSTRAINT framework_agreement_dates CHECK (valid_to >= valid_from AND valid_to <= valid_from + 1096),
  CONSTRAINT framework_agreement_min CHECK (min_tons IS NULL OR min_tons <= max_tons),
  CONSTRAINT framework_agreement_origin CHECK (status <> 'active' OR (origin_address IS NOT NULL AND origin_province IS NOT NULL)),
  CONSTRAINT framework_agreement_terminated CHECK (status <> 'terminated' OR (terminate_reason IS NOT NULL AND terminated_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS framework_agreement_buyer ON procurement.framework_agreement (buyer_org_id, status);
CREATE INDEX IF NOT EXISTS framework_agreement_supplier ON procurement.framework_agreement (supplier_org_id, status);

-- ราคา: ราคาเริ่มต้น (accepted ตั้งแต่สร้าง — ผู้ขายยอมรับพร้อมสัญญา) + ข้อเสนอปรับราคา
CREATE TABLE IF NOT EXISTS procurement.framework_price (
  price_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fa_id           uuid NOT NULL REFERENCES procurement.framework_agreement(fa_id),
  unit_price      numeric(18,2) NOT NULL CHECK (unit_price > 0),
  effective_from  date NOT NULL,
  proposed_by     uuid NOT NULL REFERENCES identity.organization(org_id),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected', 'cancelled')),
  responded_at    timestamptz,
  respond_note    text CHECK (respond_note IS NULL OR char_length(respond_note) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS framework_price_fa ON procurement.framework_price (fa_id, status, effective_from);
CREATE UNIQUE INDEX IF NOT EXISTS framework_price_one_pending ON procurement.framework_price (fa_id) WHERE status = 'proposed';  -- ข้อเสนอปรับราคาค้างได้ครั้งละ 1

-- งวดสั่งซื้อ = รายการซื้อในระบบเดิม
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS framework_id uuid REFERENCES procurement.framework_agreement(fa_id);
CREATE INDEX IF NOT EXISTS sourcing_round_framework ON procurement.sourcing_round (framework_id) WHERE framework_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON procurement.framework_agreement TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.framework_price TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.framework_agreement_seq TO agrolink_app;
