-- ============================================================
-- Collective Procurement ระยะ 2 ส่วน C (2/3) — หักค่าธรรมเนียมอัตโนมัติ — 2026-12
--
-- หลักการ: เงินที่ผ่านบัญชี AgroLink (ledger) → หักค่าธรรมเนียมที่ต้นทางทันที ไม่ต้องแจ้งโอน
--          เงินที่โอนนอกระบบ → เกิดยอดค่าธรรมเนียมให้แจ้งโอน แล้วทีมงานยืนยัน (แบบเดิม)
--
-- 1. ค่าธรรมเนียมการขาย (seller_fee_charge): ผู้ซื้อจ่ายใบแจ้งหนี้ผ่าน ledger (procurement.pay_invoice)
--    → โอนค่าธรรมเนียมจากบัญชีผู้ขายเข้าบัญชีรายได้ค่าธรรมเนียมของแพลตฟอร์ม (fee_revenue) → ยอด = ชำระแล้ว (ledger_auto)
--    ถ้าหักไม่สำเร็จ (ยอดไม่พอ/ไม่มีบัญชี) → ยอดคงเป็น "รอชำระ" ให้แจ้งโอนตามเดิม — การชำระใบแจ้งหนี้ไม่ล้ม
-- 2. ค่าธรรมเนียมขนส่ง 5% (transport_fee_charge ใหม่): งานขนส่งส่งถึงแล้ว → เกิดยอดของผู้ขนส่ง
--    ผู้ขายจ่ายค่าขนส่งผ่าน ledger (procurement.pay_transport_booking) → โอนเต็มจำนวนให้ผู้ขนส่ง แล้วหัก 5% จากผู้ขนส่ง
--    เข้าบัญชีแพลตฟอร์มในธุรกรรมเดียวกัน · ผู้ขายบันทึกว่าโอนนอกระบบ → ผู้ขนส่งแจ้งโอนค่าธรรมเนียมเอง
--    ตรวจซ้ำ: หักอัตโนมัติเฉพาะยอดที่ "รอชำระ" — ผู้ขนส่งแจ้งโอนไปแล้ว/ชำระแล้ว/ยกเว้น = ไม่หักซ้ำ
--
-- งานขนส่งที่ส่งถึงก่อนรัน migration นี้ไม่สร้างยอดย้อนหลัง (ช่วงนั้นเก็บนอกระบบ)
-- รันหลัง grant_group_buy_pricing_mode.sql · รันซ้ำได้
-- ============================================================

-- บัญชีรายได้ค่าธรรมเนียมของแพลตฟอร์ม (มี 1 บัญชี)
INSERT INTO ledger.account (account_type, owner_type)
SELECT 'fee_revenue', 'platform'
 WHERE NOT EXISTS (SELECT 1 FROM ledger.account WHERE account_type = 'fee_revenue' AND owner_type = 'platform');

CREATE OR REPLACE FUNCTION procurement.fee_revenue_account()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT account_id FROM ledger.account WHERE account_type = 'fee_revenue' AND owner_type = 'platform' AND status = 'active'
   ORDER BY created_at LIMIT 1;
$$;

-- ============================================================
-- 1. ค่าธรรมเนียมการขาย — หักอัตโนมัติเมื่อจ่ายผ่าน ledger
-- ============================================================
ALTER TABLE procurement.seller_fee_charge
  ADD COLUMN IF NOT EXISTS settled_via     text,
  ADD COLUMN IF NOT EXISTS ledger_entry_id uuid;
DO $$ BEGIN
  ALTER TABLE procurement.seller_fee_charge ADD CONSTRAINT seller_fee_settled_via_check
    CHECK (settled_via IS NULL OR settled_via IN ('transfer', 'ledger_auto'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
UPDATE procurement.seller_fee_charge SET settled_via = 'transfer' WHERE status = 'paid' AND settled_via IS NULL;

CREATE OR REPLACE FUNCTION procurement.trg_invoice_paid_seller_fee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_gb uuid;
  v_pct numeric;
  v_seller uuid;
  v_days integer;
  v_base numeric(18,2);
  v_fee numeric(18,2);
  v_charge uuid;
  v_from uuid;
  v_to uuid;
  v_entry uuid;
BEGIN
  v_gb := procurement.group_buy_of_po(NEW.po_id);
  IF v_gb IS NULL THEN RETURN NEW; END IF;
  SELECT seller_fee_percent INTO v_pct FROM procurement.group_buy WHERE group_buy_id = v_gb;
  -- Mode A: ไม่คิดค่าธรรมเนียมการขายบนค่าขนส่ง (grant_group_buy_pricing_mode.sql)
  v_base := COALESCE(NEW.amount, 0) - COALESCE(NEW.transport_amount, 0);
  IF v_pct IS NULL OR v_pct <= 0 OR v_base <= 0 THEN RETURN NEW; END IF;
  v_seller := COALESCE(
    (SELECT dn.seller_org_id FROM procurement.group_buy_delivery_note dn WHERE dn.po_id = NEW.po_id LIMIT 1),
    CASE WHEN NEW.issued_by_subject_type = 'organization' THEN NEW.issued_by_subject_id END);
  IF v_seller IS NULL THEN RETURN NEW; END IF;
  SELECT due_days INTO v_days FROM procurement.seller_fee_config WHERE id;
  v_fee := round(v_base * v_pct / 100, 2);
  INSERT INTO procurement.seller_fee_charge
    (charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, due_date)
  VALUES ('SF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-'
            || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
          v_gb, NEW.invoice_id, v_seller, v_base, v_pct, v_fee,
          (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE(v_days, 15))
  ON CONFLICT (invoice_id) DO NOTHING
  RETURNING charge_id INTO v_charge;

  -- จ่ายผ่าน ledger → หักจากบัญชีผู้ขายเข้าบัญชีแพลตฟอร์มทันที
  IF v_charge IS NOT NULL AND v_fee > 0 AND NEW.paid_entry_id IS NOT NULL
     AND COALESCE(NEW.payment_method, 'ledger') = 'ledger' THEN
    SELECT settlement_account_id INTO v_from FROM partner.vendor_profile WHERE org_id = v_seller;
    v_to := procurement.fee_revenue_account();
    IF v_from IS NOT NULL AND v_to IS NOT NULL THEN
      BEGIN
        v_entry := ledger.transfer_funds(v_from, v_to, v_fee, 'FeeCharge',
          'ค่าธรรมเนียมการขาย AgroLink (หักอัตโนมัติ) ใบแจ้งหนี้ ' || NEW.invoice_id::text, 'seller_fee_charge', v_charge);
        UPDATE procurement.seller_fee_charge
           SET status = 'paid', settled_via = 'ledger_auto', ledger_entry_id = v_entry,
               paid_on = (now() AT TIME ZONE 'Asia/Bangkok')::date, decided_at = now(),
               decision_note = 'หักอัตโนมัติจากการชำระผ่านบัญชี AgroLink'
         WHERE charge_id = v_charge;
      EXCEPTION WHEN OTHERS THEN
        NULL; -- หักไม่สำเร็จ → คงรอชำระ ผู้ขายแจ้งโอนเอง
      END;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ============================================================
-- 2. ค่าธรรมเนียมขนส่ง
-- ============================================================
ALTER TABLE procurement.transport_booking
  ADD COLUMN IF NOT EXISTS paid_at        timestamptz,
  ADD COLUMN IF NOT EXISTS payment_method text,
  ADD COLUMN IF NOT EXISTS paid_entry_id  uuid,
  ADD COLUMN IF NOT EXISTS payment_ref    text,
  ADD COLUMN IF NOT EXISTS paid_on        date;
DO $$ BEGIN
  ALTER TABLE procurement.transport_booking ADD CONSTRAINT transport_booking_payment_check CHECK (
    (paid_at IS NULL AND payment_method IS NULL)
    OR (paid_at IS NOT NULL AND payment_method IN ('ledger', 'offline')
        AND (payment_method <> 'ledger' OR paid_entry_id IS NOT NULL)
        AND (payment_ref IS NULL OR char_length(payment_ref) BETWEEN 2 AND 120)));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS procurement.transport_fee_charge (
  charge_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no             text NOT NULL UNIQUE,
  booking_id            uuid NOT NULL UNIQUE REFERENCES procurement.transport_booking(booking_id),
  group_buy_id          uuid NOT NULL REFERENCES procurement.group_buy(group_buy_id),
  carrier_org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  base_amount           numeric(18,2) NOT NULL CHECK (base_amount > 0),
  fee_percent           numeric(5,2) NOT NULL CHECK (fee_percent > 0 AND fee_percent <= 20),
  fee_amount            numeric(18,2) NOT NULL CHECK (fee_amount >= 0),
  status                text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived')),
  settled_via           text CHECK (settled_via IS NULL OR settled_via IN ('transfer', 'ledger_auto')),
  ledger_entry_id       uuid,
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
CREATE INDEX IF NOT EXISTS transport_fee_charge_carrier_idx ON procurement.transport_fee_charge (carrier_org_id, status);
CREATE INDEX IF NOT EXISTS transport_fee_charge_status_idx ON procurement.transport_fee_charge (status, due_date);

-- งานขนส่งส่งถึงแล้ว (ทั้งกดเองและผ่านเที่ยวรถ) → ยอดค่าธรรมเนียมของผู้ขนส่ง
CREATE OR REPLACE FUNCTION procurement.trg_transport_booking_fee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_days integer;
  v_fee numeric(18,2);
BEGIN
  IF NEW.platform_fee_percent IS NULL OR NEW.platform_fee_percent <= 0 OR NEW.total_price IS NULL OR NEW.total_price <= 0 THEN
    RETURN NEW;
  END IF;
  v_fee := COALESCE(NEW.platform_fee_amount, round(NEW.total_price * NEW.platform_fee_percent / 100, 2));
  SELECT due_days INTO v_days FROM procurement.seller_fee_config WHERE id;
  INSERT INTO procurement.transport_fee_charge
    (charge_no, booking_id, group_buy_id, carrier_org_id, base_amount, fee_percent, fee_amount, due_date)
  VALUES ('TF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-'
            || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
          NEW.booking_id, NEW.group_buy_id, NEW.carrier_org_id, NEW.total_price, NEW.platform_fee_percent, v_fee,
          (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE(v_days, 15))
  ON CONFLICT (booking_id) DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS transport_booking_fee ON procurement.transport_booking;
CREATE TRIGGER transport_booking_fee AFTER UPDATE OF status ON procurement.transport_booking
  FOR EACH ROW WHEN (NEW.status = 'delivered' AND OLD.status IS DISTINCT FROM 'delivered')
  EXECUTE FUNCTION procurement.trg_transport_booking_fee();

-- ผู้ขายจ่ายค่าขนส่งผ่าน ledger: ผู้ขาย → ผู้ขนส่ง (เต็มจำนวน) → หักค่าธรรมเนียมผู้ขนส่ง → แพลตฟอร์ม · ธุรกรรมเดียว
CREATE OR REPLACE FUNCTION procurement.pay_transport_booking(p_booking_id uuid, p_seller_org_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_bk procurement.transport_booking%ROWTYPE;
  v_from uuid;
  v_carrier uuid;
  v_fee_acct uuid;
  v_entry uuid;
  v_fee_entry uuid;
  v_charge procurement.transport_fee_charge%ROWTYPE;
  v_deducted numeric(18,2) := 0;
BEGIN
  SELECT * INTO v_bk FROM procurement.transport_booking WHERE booking_id = p_booking_id FOR UPDATE;
  IF NOT FOUND OR v_bk.seller_org_id <> p_seller_org_id THEN RAISE EXCEPTION 'transport_booking_not_found'; END IF;
  IF v_bk.status <> 'delivered' THEN RAISE EXCEPTION 'booking_not_delivered'; END IF;
  IF v_bk.paid_at IS NOT NULL THEN RAISE EXCEPTION 'booking_already_paid'; END IF;
  SELECT settlement_account_id INTO v_from FROM partner.vendor_profile WHERE org_id = v_bk.seller_org_id;
  SELECT settlement_account_id INTO v_carrier FROM partner.vendor_profile WHERE org_id = v_bk.carrier_org_id;
  IF v_from IS NULL OR v_carrier IS NULL THEN RAISE EXCEPTION 'settlement_account_missing'; END IF;

  v_entry := ledger.transfer_funds(v_from, v_carrier, v_bk.total_price, 'Settlement',
    'ค่าขนส่งประมูลรวมออเดอร์ งาน ' || v_bk.booking_id::text, 'transport_booking', v_bk.booking_id);
  UPDATE procurement.transport_booking
     SET paid_at = now(), payment_method = 'ledger', paid_entry_id = v_entry, paid_on = (now() AT TIME ZONE 'Asia/Bangkok')::date,
         updated_at = now()
   WHERE booking_id = v_bk.booking_id;

  SELECT * INTO v_charge FROM procurement.transport_fee_charge WHERE booking_id = v_bk.booking_id FOR UPDATE;
  v_fee_acct := procurement.fee_revenue_account();
  -- หักเฉพาะยอดที่ยังรอชำระ (ผู้ขนส่งแจ้งโอนแล้ว/ชำระแล้ว/ยกเว้น = ไม่หักซ้ำ)
  IF FOUND AND v_charge.status = 'due' AND v_charge.fee_amount > 0 AND v_fee_acct IS NOT NULL THEN
    v_fee_entry := ledger.transfer_funds(v_carrier, v_fee_acct, v_charge.fee_amount, 'FeeCharge',
      'ค่าธรรมเนียมขนส่ง AgroLink (หักอัตโนมัติ) งาน ' || v_bk.booking_id::text, 'transport_fee_charge', v_charge.charge_id);
    UPDATE procurement.transport_fee_charge
       SET status = 'paid', settled_via = 'ledger_auto', ledger_entry_id = v_fee_entry,
           paid_on = (now() AT TIME ZONE 'Asia/Bangkok')::date, decided_at = now(),
           decision_note = 'หักอัตโนมัติจากค่าขนส่งที่ผู้ขายจ่ายผ่านบัญชี AgroLink'
     WHERE charge_id = v_charge.charge_id;
    v_deducted := v_charge.fee_amount;
  END IF;
  RETURN jsonb_build_object('booking_id', v_bk.booking_id, 'paid_amount', v_bk.total_price, 'fee_deducted', v_deducted,
                            'carrier_net', v_bk.total_price - v_deducted, 'entry_id', v_entry, 'fee_entry_id', v_fee_entry);
END;
$$;

GRANT SELECT, UPDATE ON procurement.transport_fee_charge TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.pay_transport_booking(uuid, uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.fee_revenue_account() TO agrolink_app;
