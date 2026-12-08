-- ============================================================
-- ระบบรวบรวมข้าว ระยะ 3 (Finance & Settlement) — 2026-12 : ต่อจาก grant_rice_procurement_phase2.sql
--   หลักการ: AgroLink เป็นผู้จัดการข้อมูลและกระบวนการ ไม่ใช่ผู้ให้กู้ · ไม่ถือเงินลูกค้า · ไม่อนุมัติสินเชื่อแทน
--   การโอนเงินทุกรายการเกิดนอกระบบ (ธนาคาร/ผู้ให้บริการชำระเงิน) — ระบบบันทึกคำสั่ง หลักฐาน และกระทบยอด
--
--   1. สินเชื่อเพื่อรับซื้อ (rice_finance_application): ผู้ขาย (โรงสี/สหกรณ์/ผู้รวบรวม) ที่มีใบสั่งซื้อแล้ว ยื่นต่อองค์กรบทบาท Lender
--      ผู้ให้กู้อนุมัติวงเงิน เงื่อนไข (ข้อความของผู้ให้กู้เอง) วันครบกำหนด และบัญชีรับชำระ (ผู้ซื้อจ่ายค่าข้าวเข้าบัญชีนี้)
--      BR-011 การเบิกจ่ายต้องได้รับอนุมัติจากผู้ให้กู้ · เบิกเป็นงวดตามรายการซื้อจริง พร้อมหลักฐาน (ล็อต ใบชั่ง ผลตรวจ ภาพ/ใบรับซื้อ)
--   2. ใบแจ้งหนี้แยกบัญชี (rice_invoice kind = rice | freight) ภายใต้ใบสั่งซื้อเดียวกัน:
--      ค่าข้าว = ผู้ขายออกให้ผู้ซื้อ (จากเที่ยวที่ผู้ซื้อยืนยันรับแล้ว) · ค่าขนส่ง = ผู้ขนส่งออกให้ผู้ซื้อ (ข้อเสนอราคาหน้าโรงสี)
--      เที่ยวส่งมอบหนึ่งเที่ยวอยู่ในใบแจ้งหนี้ได้ใบเดียวต่อประเภท
--      ถ้าผู้ขายมีสินเชื่อที่อนุมัติแล้ว ใบแจ้งหนี้ค่าข้าวระบุให้ผู้ซื้อจ่ายเข้าบัญชีที่ผู้ให้กู้กำหนด
--   3. การชำระเงิน (rice_payment): ผู้จ่ายบันทึก (ผู้ซื้อ) → ผู้รับเงินยืนยันว่าได้รับ (ผู้ขาย / ผู้ขนส่ง / ผู้ให้กู้)
--      BR-013 ผู้ขายยืนยันรับเงินแทนผู้ซื้อหรือผู้ให้กู้ไม่ได้ · ผู้ให้กู้ยืนยันรับแล้ว = หักชำระหนี้อัตโนมัติ ส่วนเกินคืนผู้ขาย
--   4. ชำระคืน (rice_finance_repayment): จากเงินค่าข้าวที่ผู้ซื้อจ่ายเข้าบัญชีผู้ให้กู้ หรือผู้ขายชำระเอง — ผู้ให้กู้บันทึกเท่านั้น
-- รันหลัง grant_rice_procurement_phase2.sql · รันซ้ำได้
-- ============================================================

-- ไฟล์หลักฐานเพิ่ม 2 ชนิด: หลักฐานประกอบการเบิก และสลิป/หลักฐานการโอน
ALTER TABLE procurement.rice_attachment DROP CONSTRAINT IF EXISTS rice_attachment_kind_check;
ALTER TABLE procurement.rice_attachment ADD CONSTRAINT rice_attachment_kind_check
  CHECK (kind IN ('weigh_photo', 'loading_photo', 'pod_photo', 'quality_photo', 'lab_report', 'disbursement_evidence', 'payment_slip'));

-- 1. สินเชื่อเพื่อรับซื้อ
CREATE SEQUENCE IF NOT EXISTS procurement.rice_finance_seq;
CREATE TABLE IF NOT EXISTS procurement.rice_finance_application (
  app_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_no            text NOT NULL UNIQUE,
  allocation_id     uuid NOT NULL REFERENCES procurement.sourcing_allocation(allocation_id),
  supplier_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  lender_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  requested_amount  numeric(18,2) NOT NULL CHECK (requested_amount > 0),
  purpose           text NOT NULL CHECK (char_length(purpose) BETWEEN 5 AND 1000),
  supply_plan       text CHECK (supply_plan IS NULL OR char_length(supply_plan) <= 2000),
  status            text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'cancelled', 'closed')),
  approved_amount   numeric(18,2) CHECK (approved_amount IS NULL OR approved_amount > 0),
  terms             text CHECK (terms IS NULL OR char_length(terms) <= 2000),
  repayment_due     date,
  repayment_account text CHECK (repayment_account IS NULL OR char_length(repayment_account) BETWEEN 5 AND 300),
  decision_note     text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  decided_at        timestamptz,
  closed_at         timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_finance_not_self CHECK (supplier_org_id <> lender_org_id),
  CONSTRAINT rice_finance_approved_fields CHECK (status NOT IN ('approved', 'closed')
    OR (approved_amount IS NOT NULL AND repayment_due IS NOT NULL AND repayment_account IS NOT NULL))
);
-- ใบสั่งซื้อหนึ่งใบมีคำขอที่ยังมีผลได้ครั้งละ 1 คำขอ
CREATE UNIQUE INDEX IF NOT EXISTS rice_finance_one_active ON procurement.rice_finance_application (allocation_id)
  WHERE status IN ('submitted', 'approved');
CREATE INDEX IF NOT EXISTS rice_finance_lender_idx ON procurement.rice_finance_application (lender_org_id, status);
CREATE INDEX IF NOT EXISTS rice_finance_supplier_idx ON procurement.rice_finance_application (supplier_org_id, status);

CREATE TABLE IF NOT EXISTS procurement.rice_finance_disbursement (
  disb_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id         uuid NOT NULL REFERENCES procurement.rice_finance_application(app_id),
  amount         numeric(18,2) NOT NULL CHECK (amount > 0),
  request_note   text NOT NULL CHECK (char_length(request_note) BETWEEN 5 AND 1000),
  lot_ids        uuid[] NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'disbursed', 'rejected')),
  paid_to        text CHECK (paid_to IS NULL OR char_length(paid_to) BETWEEN 2 AND 500),
  transfer_ref   text CHECK (transfer_ref IS NULL OR char_length(transfer_ref) BETWEEN 2 AND 200),
  disbursed_on   date,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  CONSTRAINT rice_disb_paid_fields CHECK (status <> 'disbursed' OR (paid_to IS NOT NULL AND transfer_ref IS NOT NULL AND disbursed_on IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS rice_disb_app_idx ON procurement.rice_finance_disbursement (app_id, requested_at);
CREATE TABLE IF NOT EXISTS procurement.rice_disbursement_file (
  disb_id uuid NOT NULL REFERENCES procurement.rice_finance_disbursement(disb_id),
  file_id uuid NOT NULL REFERENCES procurement.rice_attachment(file_id),
  PRIMARY KEY (disb_id, file_id)
);

-- 2. ใบแจ้งหนี้ค่าข้าว / ค่าขนส่ง (คนละบัญชีธุรกรรม)
CREATE SEQUENCE IF NOT EXISTS procurement.rice_invoice_seq;
CREATE TABLE IF NOT EXISTS procurement.rice_invoice (
  invoice_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_no       text NOT NULL UNIQUE,
  kind             text NOT NULL CHECK (kind IN ('rice', 'freight')),
  round_id         uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  allocation_id    uuid NOT NULL REFERENCES procurement.sourcing_allocation(allocation_id),
  issuer_org_id    uuid NOT NULL REFERENCES identity.organization(org_id),
  payer_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  quantity         numeric(14,2) NOT NULL CHECK (quantity > 0),
  unit_price       numeric(18,2) NOT NULL CHECK (unit_price > 0),
  gross_amount     numeric(18,2) NOT NULL CHECK (gross_amount > 0),
  deduction_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (deduction_amount >= 0),
  deduction_note   text CHECK (deduction_note IS NULL OR char_length(deduction_note) <= 500),
  net_amount       numeric(18,2) NOT NULL CHECK (net_amount > 0),
  due_date         date NOT NULL,
  pay_to_account   text NOT NULL CHECK (char_length(pay_to_account) BETWEEN 5 AND 300),
  pay_to_lender_org_id uuid REFERENCES identity.organization(org_id),
  finance_app_id   uuid REFERENCES procurement.rice_finance_application(app_id),
  status           text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'paid', 'cancelled')),
  note             text CHECK (note IS NULL OR char_length(note) <= 500),
  cancel_reason    text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  issued_at        timestamptz NOT NULL DEFAULT now(),
  paid_at          timestamptz,
  CONSTRAINT rice_invoice_amounts CHECK (net_amount = gross_amount - deduction_amount),
  CONSTRAINT rice_invoice_lender_pair CHECK ((pay_to_lender_org_id IS NULL) = (finance_app_id IS NULL))
);
CREATE INDEX IF NOT EXISTS rice_invoice_round_idx ON procurement.rice_invoice (round_id, kind);
CREATE INDEX IF NOT EXISTS rice_invoice_issuer_idx ON procurement.rice_invoice (issuer_org_id, status);
CREATE INDEX IF NOT EXISTS rice_invoice_payer_idx ON procurement.rice_invoice (payer_org_id, status);
CREATE TABLE IF NOT EXISTS procurement.rice_invoice_delivery (
  invoice_id  uuid NOT NULL REFERENCES procurement.rice_invoice(invoice_id),
  delivery_id uuid NOT NULL REFERENCES procurement.sourcing_delivery(delivery_id),
  kind        text NOT NULL CHECK (kind IN ('rice', 'freight')),
  quantity    numeric(14,2) NOT NULL CHECK (quantity > 0),
  active      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (invoice_id, delivery_id)
);
-- เที่ยวหนึ่งเที่ยวอยู่ในใบแจ้งหนี้ที่ยังไม่ยกเลิกได้ใบเดียวต่อประเภท
CREATE UNIQUE INDEX IF NOT EXISTS rice_invoice_delivery_once ON procurement.rice_invoice_delivery (delivery_id, kind) WHERE active;

-- 3. การชำระเงิน: ผู้จ่ายบันทึก → ผู้รับยืนยัน
CREATE TABLE IF NOT EXISTS procurement.rice_payment (
  payment_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     uuid NOT NULL REFERENCES procurement.rice_invoice(invoice_id),
  amount         numeric(18,2) NOT NULL CHECK (amount > 0),
  paid_on        date NOT NULL,
  method         text NOT NULL CHECK (method IN ('transfer', 'cheque', 'other')),
  ref            text NOT NULL CHECK (char_length(ref) BETWEEN 2 AND 200),
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  recorded_by    uuid NOT NULL REFERENCES identity.organization(org_id),
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  payee_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  status         text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'received', 'not_received')),
  ack_note       text CHECK (ack_note IS NULL OR char_length(ack_note) <= 500),
  ack_at         timestamptz,
  applied_to_loan numeric(18,2) NOT NULL DEFAULT 0 CHECK (applied_to_loan >= 0),
  surplus_to_supplier numeric(18,2) NOT NULL DEFAULT 0 CHECK (surplus_to_supplier >= 0),
  surplus_ref    text CHECK (surplus_ref IS NULL OR char_length(surplus_ref) BETWEEN 2 AND 200),
  surplus_returned_at timestamptz,
  CONSTRAINT rice_payment_split CHECK (applied_to_loan + surplus_to_supplier <= amount)
);
CREATE INDEX IF NOT EXISTS rice_payment_invoice_idx ON procurement.rice_payment (invoice_id, recorded_at);
CREATE INDEX IF NOT EXISTS rice_payment_payee_idx ON procurement.rice_payment (payee_org_id, status);
CREATE TABLE IF NOT EXISTS procurement.rice_payment_file (
  payment_id uuid NOT NULL REFERENCES procurement.rice_payment(payment_id),
  file_id    uuid NOT NULL REFERENCES procurement.rice_attachment(file_id),
  PRIMARY KEY (payment_id, file_id)
);

-- 4. ชำระคืนผู้ให้กู้ (ผู้ให้กู้บันทึกเท่านั้น)
CREATE TABLE IF NOT EXISTS procurement.rice_finance_repayment (
  repayment_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id        uuid NOT NULL REFERENCES procurement.rice_finance_application(app_id),
  amount        numeric(18,2) NOT NULL CHECK (amount > 0),
  paid_on       date NOT NULL,
  source        text NOT NULL CHECK (source IN ('buyer_payment', 'supplier', 'other')),
  payment_id    uuid REFERENCES procurement.rice_payment(payment_id),
  ref           text CHECK (ref IS NULL OR char_length(ref) <= 200),
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_repayment_source_link CHECK ((source = 'buyer_payment') = (payment_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS rice_repayment_app_idx ON procurement.rice_finance_repayment (app_id, paid_on);

GRANT USAGE, SELECT ON SEQUENCE procurement.rice_finance_seq TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.rice_invoice_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rice_finance_application TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rice_finance_disbursement TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_disbursement_file TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rice_invoice TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rice_invoice_delivery TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rice_payment TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_payment_file TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_finance_repayment TO agrolink_app;
