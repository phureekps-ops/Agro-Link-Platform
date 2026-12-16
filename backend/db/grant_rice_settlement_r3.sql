-- ============================================================
-- Rice Procurement SDS — R3 ใบสรุปยอดชำระ (Settlement) + ข้อตกลงค่าธรรมเนียม AgroLink แบบตั้งค่าได้ — 2026-12
-- ต่อจาก grant_rice_master_po_r2.sql
--   1. fee_agreement: ทีมงานตั้งค่าธรรมเนียมของระบบจัดซื้อ — % ของมูลค่าที่รับจริง / บาทต่อหน่วย / คงที่ต่อใบสรุปยอด
--      ขอบเขต: ทั่วไป · เฉพาะผู้ซื้อ · เฉพาะผู้ขาย · เฉพาะคู่ · เฉพาะใบสั่งซื้อหลัก (สัญญา) — ข้อตกลงที่เจาะจงกว่าชนะ · ผู้จ่าย = ผู้ซื้อ หรือ ผู้ขาย
--      ไม่มีข้อตกลงที่ตรง = ไม่มีค่าธรรมเนียม (ไม่ตั้งอัตราตายตัวในโค้ด) · ไม่มีข้อตกลงเริ่มต้น
--   2. settlement_statement: ใบสรุปยอดชำระของรายการใบสั่งซื้อ (ผู้ขายหนึ่งราย) จากปริมาณที่ผู้ซื้อรับจริง
--      ยอดสินค้า − ปรับคุณภาพ (หัก % ที่ตกลงรายเที่ยว) ± รายการปรับอื่น (มีเหตุผล) = ฐาน · + VAT − หัก ณ ที่จ่าย = ยอดสุทธิ
--      แยกแสดง: ค่าขนส่ง (จ่ายผู้ขนส่ง) · ค่าธรรมเนียม AgroLink · ผู้ให้กู้ (ถ้ามี) · ยอดที่ชำระผ่านใบแจ้งหนี้แล้ว
--      ฝ่ายหนึ่งจัดทำ → ส่ง → อีกฝ่ายอนุมัติ/ตีกลับ → ผู้ซื้อบันทึกการจ่าย → ผู้ขายยืนยันได้รับ = ปิด · ไม่มีการอนุมัติอัตโนมัติ
--      ทำได้หลายใบต่อรายการ (ส่งบางส่วน) — เที่ยวส่งมอบหนึ่งเที่ยวอยู่ในใบที่ยังมีผลได้ใบเดียว
--   3. procurement_fee_charge: ค่าธรรมเนียมที่เกิดเมื่ออนุมัติใบสรุปยอด (ผู้จ่ายแจ้งโอน → ทีมงานยืนยัน/ยกเว้น) · นับส่วนแบ่งตัวแทนจังหวัด
-- รันหลัง grant_rice_master_po_r2.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS procurement.fee_agreement (
  agreement_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  buyer_org_id     uuid REFERENCES identity.organization(org_id),
  supplier_org_id  uuid REFERENCES identity.organization(org_id),
  master_id        uuid REFERENCES procurement.master_po(master_id),
  fee_type         text NOT NULL CHECK (fee_type IN ('percent', 'per_unit', 'fixed')),
  rate             numeric(18,4) NOT NULL CHECK (rate >= 0),
  payer            text NOT NULL CHECK (payer IN ('buyer', 'supplier')),
  valid_from       date NOT NULL,
  valid_to         date,
  active           boolean NOT NULL DEFAULT true,
  note             text CHECK (note IS NULL OR char_length(note) <= 1000),
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fee_agreement_percent_cap CHECK (fee_type <> 'percent' OR rate <= 20),
  CONSTRAINT fee_agreement_window CHECK (valid_to IS NULL OR valid_to >= valid_from)
);

CREATE SEQUENCE IF NOT EXISTS procurement.settlement_seq;
CREATE TABLE IF NOT EXISTS procurement.settlement_statement (
  settlement_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_no     text NOT NULL UNIQUE,
  master_id         uuid REFERENCES procurement.master_po(master_id),
  allocation_id     uuid NOT NULL REFERENCES procurement.sourcing_allocation(allocation_id),
  round_id          uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  buyer_org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  supplier_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  prepared_side     text NOT NULL CHECK (prepared_side IN ('buyer', 'supplier')),
  prepared_label    text,
  status            text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'submitted', 'returned', 'approved', 'payment_recorded', 'settled', 'cancelled')),
  unit_price        numeric(18,2) NOT NULL,
  accepted_qty      numeric(14,2) NOT NULL DEFAULT 0,
  rejected_qty      numeric(14,2) NOT NULL DEFAULT 0,
  gross_amount      numeric(18,2) NOT NULL DEFAULT 0,
  quality_adjustment numeric(18,2) NOT NULL DEFAULT 0 CHECK (quality_adjustment >= 0),
  adjustments       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(adjustments) = 'array'),
  adjustment_total  numeric(18,2) NOT NULL DEFAULT 0,
  taxable_amount    numeric(18,2) NOT NULL DEFAULT 0,
  vat_percent       numeric(5,2) NOT NULL DEFAULT 0 CHECK (vat_percent IN (0, 7)),
  vat_amount        numeric(18,2) NOT NULL DEFAULT 0,
  wht_percent       numeric(5,2) NOT NULL DEFAULT 0 CHECK (wht_percent IN (0, 1, 2, 3, 5)),
  wht_amount        numeric(18,2) NOT NULL DEFAULT 0,
  net_payable       numeric(18,2) NOT NULL DEFAULT 0,
  paid_via_invoices numeric(18,2) NOT NULL DEFAULT 0,
  outstanding       numeric(18,2) NOT NULL DEFAULT 0,
  freight_info      jsonb NOT NULL DEFAULT '{}'::jsonb,
  lender_info       jsonb,
  fees              jsonb NOT NULL DEFAULT '[]'::jsonb,
  note              text CHECK (note IS NULL OR char_length(note) <= 1000),
  submitted_at      timestamptz,
  decided_label     text,
  decided_at        timestamptz,
  decision_note     text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  payment_amount    numeric(18,2),
  payment_paid_on   date,
  payment_ref       text CHECK (payment_ref IS NULL OR char_length(payment_ref) BETWEEN 2 AND 200),
  payment_recorded_at timestamptz,
  ack_note          text CHECK (ack_note IS NULL OR char_length(ack_note) <= 500),
  settled_at        timestamptz,
  cancelled_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlement_net CHECK (net_payable = taxable_amount + vat_amount - wht_amount)
);
-- เปิดใบใหม่ได้ครั้งละ 1 ใบต่อรายการ (ระหว่างจัดทำ/รออนุมัติ)
CREATE UNIQUE INDEX IF NOT EXISTS settlement_one_open ON procurement.settlement_statement (allocation_id) WHERE status IN ('draft', 'submitted', 'returned');
CREATE INDEX IF NOT EXISTS settlement_master_idx ON procurement.settlement_statement (master_id, created_at);

CREATE TABLE IF NOT EXISTS procurement.settlement_delivery (
  settlement_id uuid NOT NULL REFERENCES procurement.settlement_statement(settlement_id),
  delivery_id   uuid NOT NULL REFERENCES procurement.sourcing_delivery(delivery_id),
  quantity      numeric(14,2) NOT NULL,
  deduction_percent numeric(7,4) NOT NULL DEFAULT 0,
  active        boolean NOT NULL DEFAULT true,
  PRIMARY KEY (settlement_id, delivery_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS settlement_delivery_once ON procurement.settlement_delivery (delivery_id) WHERE active;

CREATE SEQUENCE IF NOT EXISTS procurement.procurement_fee_seq;
CREATE TABLE IF NOT EXISTS procurement.procurement_fee_charge (
  charge_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no        text NOT NULL UNIQUE,
  settlement_id    uuid NOT NULL REFERENCES procurement.settlement_statement(settlement_id),
  agreement_id     uuid NOT NULL REFERENCES procurement.fee_agreement(agreement_id),
  payer_side       text NOT NULL CHECK (payer_side IN ('buyer', 'supplier')),
  payer_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  fee_type         text NOT NULL,
  rate             numeric(18,4) NOT NULL,
  basis_amount     numeric(18,2) NOT NULL,
  basis_qty        numeric(14,2) NOT NULL,
  fee_amount       numeric(18,2) NOT NULL CHECK (fee_amount >= 0),
  status           text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived')),
  due_date         date NOT NULL,
  paid_on          date,
  bank_ref         text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 120),
  report_note      text CHECK (report_note IS NULL OR char_length(report_note) <= 500),
  reported_at      timestamptz,
  decided_at       timestamptz,
  decided_by_subject_id uuid,
  decision_note    text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT procurement_fee_once UNIQUE (settlement_id, payer_side)
);
CREATE INDEX IF NOT EXISTS procurement_fee_payer_idx ON procurement.procurement_fee_charge (payer_org_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON procurement.fee_agreement TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.settlement_seq, procurement.procurement_fee_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.settlement_statement TO agrolink_app;
GRANT SELECT, INSERT ON procurement.settlement_delivery TO agrolink_app;
GRANT UPDATE (active) ON procurement.settlement_delivery TO agrolink_app;
GRANT SELECT, INSERT ON procurement.procurement_fee_charge TO agrolink_app;
GRANT UPDATE (status, paid_on, bank_ref, report_note, reported_at, decided_at, decided_by_subject_id, decision_note) ON procurement.procurement_fee_charge TO agrolink_app;

-- ส่วนแบ่งตัวแทนจังหวัด: ประเภทรายได้ใหม่ procurement_fee (อัตราเริ่มต้น 0% — ตั้งจริงในหน้าแอดมิน)
DO $$
DECLARE r record; d text;
BEGIN
  IF to_regclass('provincial.share_rule') IS NULL THEN RETURN; END IF;
  FOR r IN SELECT * FROM (VALUES ('provincial.share_rule'::regclass, 'share_rule_revenue_type_check'),
                                 ('provincial.statement_line'::regclass, 'statement_line_revenue_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''procurement_fee''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''procurement_fee''::text, '));
    END IF;
  END LOOP;
  INSERT INTO provincial.share_rule (revenue_type, share_percent, effective_from, created_by, note)
  SELECT 'procurement_fee', 0, DATE '2020-01-01', 'migration', 'ค่าเริ่มต้น — ทีมงานตั้งอัตราจริงในหน้าแอดมิน'
   WHERE NOT EXISTS (SELECT 1 FROM provincial.share_rule x WHERE x.revenue_type = 'procurement_fee' AND x.agent_org_id IS NULL);
END $$;
