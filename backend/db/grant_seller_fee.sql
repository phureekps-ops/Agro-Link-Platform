-- ============================================================
-- ค่าธรรมเนียมการขายจากผู้ขาย — ประมูลรวมออเดอร์ (ข้อตัดสินใจที่ 7, 2026-12-04)
--   วิธีเก็บ: ผู้ขายจ่าย AgroLink หลังได้รับเงินจากผู้ซื้อ · ไม่เปิดเผยต่อผู้ซื้อ
--   อัตรา: ทีมงานกำหนดได้ในระบบ — ค่าเริ่มต้น + อัตรารายหมวดสินค้า + อัตรารายรอบ (ตอนแปลงเป็นประมูล)
--          ล็อกอัตรากับรอบตอนแปลงเป็นประมูล (ก่อนเริ่มรับราคา) แก้ภายหลังไม่ได้ · ผู้ขายเห็นอัตราก่อนเสนอราคา
--   ค่าเริ่มต้น 0% (ยังไม่เก็บ) จนทีมงานตั้งอัตราจากผลประหยัดของรอบนำร่อง
--   ยอดที่ต้องจ่าย: สร้างอัตโนมัติเมื่อใบแจ้งหนี้ของรอบนั้นถูกชำระ (โอนนอกระบบที่ผู้ขายยืนยัน หรือ ledger)
--          = ยอดใบแจ้งหนี้ × อัตราที่ล็อกไว้ → ผู้ขายแจ้งโอนพร้อมเลขอ้างอิง → ทีมงานยืนยัน (หรือยกเว้น)
-- รอบที่แปลงเป็นประมูลก่อนรันไฟล์นี้ไม่มีอัตรา (ไม่เก็บ) · รันหลัง grant_group_buy_shipment.sql · รันซ้ำได้
-- ============================================================

-- 1. อัตรา: 'default' หรือ 'category:<หมวดเดียวกับ group_buy.category>'
CREATE TABLE IF NOT EXISTS procurement.seller_fee_rate (
  scope                 text PRIMARY KEY CHECK (scope IN (
                          'default', 'category:input_product', 'category:produce', 'category:processed_good',
                          'category:machinery_service', 'category:other')),
  fee_percent           numeric(5,2) NOT NULL CHECK (fee_percent >= 0 AND fee_percent <= 20),
  note                  text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_subject_id uuid
);
INSERT INTO procurement.seller_fee_rate (scope, fee_percent, note)
VALUES ('default', 0, 'ยังไม่เก็บ — ตั้งอัตราจากผลประหยัดของรอบนำร่อง')
ON CONFLICT (scope) DO NOTHING;

-- 2. วิธีชำระ (แสดงให้ผู้ขาย) + ระยะเวลาชำระหลังได้รับเงิน
CREATE TABLE IF NOT EXISTS procurement.seller_fee_config (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  payment_instructions text CHECK (payment_instructions IS NULL OR char_length(payment_instructions) <= 1000),
  due_days             integer NOT NULL DEFAULT 15 CHECK (due_days BETWEEN 1 AND 90),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO procurement.seller_fee_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- 3. อัตราที่ล็อกกับรอบ
ALTER TABLE procurement.group_buy ADD COLUMN IF NOT EXISTS seller_fee_percent numeric(5,2);
ALTER TABLE procurement.group_buy ADD COLUMN IF NOT EXISTS seller_fee_source text;
ALTER TABLE procurement.group_buy ADD COLUMN IF NOT EXISTS seller_fee_locked_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_buy_seller_fee_check') THEN
    ALTER TABLE procurement.group_buy ADD CONSTRAINT group_buy_seller_fee_check CHECK (
      (seller_fee_percent IS NULL OR (seller_fee_percent >= 0 AND seller_fee_percent <= 20))
      AND (seller_fee_source IS NULL OR seller_fee_source IN ('default', 'category', 'round')));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION procurement.trg_group_buy_seller_fee_lock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.seller_fee_locked_at IS NOT NULL AND (
       NEW.seller_fee_percent IS DISTINCT FROM OLD.seller_fee_percent
    OR NEW.seller_fee_source IS DISTINCT FROM OLD.seller_fee_source
    OR NEW.seller_fee_locked_at IS DISTINCT FROM OLD.seller_fee_locked_at) THEN
    RAISE EXCEPTION 'seller_fee_locked: อัตราค่าธรรมเนียมของรอบนี้ล็อกแล้ว';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS group_buy_seller_fee_lock ON procurement.group_buy;
CREATE TRIGGER group_buy_seller_fee_lock BEFORE UPDATE ON procurement.group_buy
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_group_buy_seller_fee_lock();

-- อัตราที่จะใช้ (รายรอบ > รายหมวด > ค่าเริ่มต้น)
CREATE OR REPLACE FUNCTION procurement.resolve_seller_fee(p_category text, p_round_percent numeric DEFAULT NULL)
RETURNS TABLE (fee_percent numeric, source text) LANGUAGE sql STABLE AS $$
  SELECT x.fee_percent, x.source FROM (
    SELECT p_round_percent AS fee_percent, 'round'::text AS source, 1 AS pri WHERE p_round_percent IS NOT NULL
    UNION ALL
    SELECT r.fee_percent, 'category', 2 FROM procurement.seller_fee_rate r WHERE r.scope = 'category:' || p_category
    UNION ALL
    SELECT r.fee_percent, 'default', 3 FROM procurement.seller_fee_rate r WHERE r.scope = 'default'
    UNION ALL
    SELECT 0::numeric, 'default', 4
  ) x ORDER BY x.pri LIMIT 1;
$$;

-- 4. ยอดค่าธรรมเนียมรายใบแจ้งหนี้
CREATE TABLE IF NOT EXISTS procurement.seller_fee_charge (
  charge_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no             text NOT NULL UNIQUE,
  group_buy_id          uuid NOT NULL REFERENCES procurement.group_buy(group_buy_id),
  invoice_id            uuid NOT NULL UNIQUE REFERENCES procurement.invoice(invoice_id),
  seller_org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  base_amount           numeric(18,2) NOT NULL CHECK (base_amount > 0),
  fee_percent           numeric(5,2) NOT NULL CHECK (fee_percent > 0 AND fee_percent <= 20),
  fee_amount            numeric(18,2) NOT NULL CHECK (fee_amount >= 0),
  status                text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived')),
  due_date              date NOT NULL,
  paid_on               date,
  bank_ref              text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 120),
  evidence_url          text CHECK (evidence_url IS NULL OR evidence_url ~* '^https://'),
  report_note           text CHECK (report_note IS NULL OR char_length(report_note) <= 500),
  reported_at           timestamptz,
  decided_at            timestamptz,
  decided_by_subject_id uuid,
  decision_note         text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seller_fee_charge_seller_idx ON procurement.seller_fee_charge (seller_org_id, status);
CREATE INDEX IF NOT EXISTS seller_fee_charge_status_idx ON procurement.seller_fee_charge (status, due_date);

-- รอบรวมออเดอร์ของใบสั่งซื้อ (ใบส่งสินค้ารายผู้ซื้อ หรือสัญญาของ RFQ แบบหัวขบวนรับรวม)
CREATE OR REPLACE FUNCTION procurement.group_buy_of_po(p_po_id uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT dn.group_buy_id FROM procurement.group_buy_delivery_note dn WHERE dn.po_id = p_po_id LIMIT 1),
    (SELECT gb.group_buy_id FROM procurement.purchase_order po
       JOIN procurement.rfq r ON r.contract_id = po.contract_id
       JOIN procurement.group_buy gb ON gb.converted_rfq_id = r.rfq_id
      WHERE po.po_id = p_po_id LIMIT 1));
$$;

-- ใบแจ้งหนี้ถูกชำระ → สร้างยอดค่าธรรมเนียม (ไม่แตะฟังก์ชันชำระเงินเดิม)
CREATE OR REPLACE FUNCTION procurement.trg_invoice_paid_seller_fee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_gb uuid;
  v_pct numeric;
  v_seller uuid;
  v_days integer;
BEGIN
  v_gb := procurement.group_buy_of_po(NEW.po_id);
  IF v_gb IS NULL THEN RETURN NEW; END IF;
  SELECT seller_fee_percent INTO v_pct FROM procurement.group_buy WHERE group_buy_id = v_gb;
  IF v_pct IS NULL OR v_pct <= 0 OR NEW.amount IS NULL OR NEW.amount <= 0 THEN RETURN NEW; END IF;
  v_seller := COALESCE(
    (SELECT dn.seller_org_id FROM procurement.group_buy_delivery_note dn WHERE dn.po_id = NEW.po_id LIMIT 1),
    CASE WHEN NEW.issued_by_subject_type = 'organization' THEN NEW.issued_by_subject_id END);
  IF v_seller IS NULL THEN RETURN NEW; END IF;
  SELECT due_days INTO v_days FROM procurement.seller_fee_config WHERE id;
  INSERT INTO procurement.seller_fee_charge
    (charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, due_date)
  VALUES ('SF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-'
            || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
          v_gb, NEW.invoice_id, v_seller, NEW.amount, v_pct, round(NEW.amount * v_pct / 100, 2),
          (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE(v_days, 15))
  ON CONFLICT (invoice_id) DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS invoice_paid_seller_fee ON procurement.invoice;
CREATE TRIGGER invoice_paid_seller_fee AFTER UPDATE OF status ON procurement.invoice
  FOR EACH ROW WHEN (NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid')
  EXECUTE FUNCTION procurement.trg_invoice_paid_seller_fee();

GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.seller_fee_rate TO agrolink_app;
GRANT SELECT, UPDATE ON procurement.seller_fee_config TO agrolink_app;
GRANT SELECT, UPDATE ON procurement.seller_fee_charge TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.resolve_seller_fee(text, numeric) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.group_buy_of_po(uuid) TO agrolink_app;
