-- ============================================================
-- บันทึกการจ่ายเงินนอกระบบ (Offline payment) — 2026-12
--
-- ปัญหา: procurement.pay_invoice() และ distribute_group_buy_settlement()
-- ย้ายเงินผ่าน ledger ภายในแพลตฟอร์มเท่านั้น แต่บัญชี vendor_settlement ยังไม่มี
-- เงินจริงเข้า (ระบบธนาคารจริงยังเป็น sandbox) → รอบประมูลปุ๋ยจริงจ่ายเงิน/แบ่งต้นทุน
-- ผ่านระบบไม่ได้
--
-- ทางออก: ผู้จ่ายโอนเงินจริงผ่านธนาคารนอกระบบ แล้ว "แจ้งโอน" พร้อมหลักฐาน
-- (เลขอ้างอิง + ลิงก์หรือไฟล์สลิป) → ผู้รับเงิน "ยืนยันรับเงิน" (หรือปฏิเสธ)
-- เมื่อยืนยันแล้วระบบจะปิดสถานะเหมือนจ่ายผ่าน ledger ทุกอย่าง ยกเว้นไม่มีรายการ ledger:
--   - ใบแจ้งหนี้: invoice → paid, PO → completed, สัญญา → completed เมื่อรับของครบ
--   - ส่วนแบ่งต้นทุนรวมออเดอร์: settlement line → paid, แผน → distributed เมื่อจ่ายครบทุกบรรทัด
--
-- ไม่แก้ฟังก์ชันเดิม — โหมด ledger ทำงานเหมือนเดิมทุกอย่าง
-- รันหลัง grant_group_buy.sql และ grant_ledger_revenue_segregation.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.invoice
  ADD COLUMN IF NOT EXISTS payment_method text;
DO $$ BEGIN
  ALTER TABLE procurement.invoice
    ADD CONSTRAINT invoice_payment_method_check CHECK (payment_method IS NULL OR payment_method IN ('ledger', 'offline'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE procurement.group_buy_settlement_plan
  ADD COLUMN IF NOT EXISTS settlement_mode text NOT NULL DEFAULT 'ledger';
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_settlement_plan
    ADD CONSTRAINT gb_settlement_plan_mode_check CHECK (settlement_mode IN ('ledger', 'offline'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE procurement.group_buy_settlement_line
  ADD COLUMN IF NOT EXISTS settled_via text,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz;
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_settlement_line
    ADD CONSTRAINT gb_settlement_line_settled_via_check CHECK (settled_via IS NULL OR settled_via IN ('ledger', 'offline'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS procurement.offline_payment (
  payment_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id            uuid REFERENCES procurement.invoice(invoice_id),
  settlement_line_id    uuid REFERENCES procurement.group_buy_settlement_line(line_id),
  payer_subject_type    text NOT NULL CHECK (payer_subject_type IN ('farmer', 'organization')),
  payer_subject_id      uuid NOT NULL,
  payee_subject_type    text NOT NULL CHECK (payee_subject_type IN ('farmer', 'organization')),
  payee_subject_id      uuid NOT NULL,
  amount                numeric(18,2) NOT NULL CHECK (amount > 0),
  paid_on               date NOT NULL,
  bank_ref              text NOT NULL CHECK (char_length(bank_ref) BETWEEN 2 AND 120),
  evidence_url          text CHECK (evidence_url IS NULL OR evidence_url ~* '^https://'),
  evidence_storage_path text,
  evidence_file_name    text,
  evidence_content_type text,
  note                  text CHECK (note IS NULL OR char_length(note) <= 1000),
  status                text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected')),
  reported_at           timestamptz NOT NULL DEFAULT now(),
  decided_at            timestamptz,
  decision_note         text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  CONSTRAINT offline_payment_target_check CHECK ((invoice_id IS NULL) <> (settlement_line_id IS NULL)),
  CONSTRAINT offline_payment_evidence_check CHECK (evidence_url IS NOT NULL OR evidence_storage_path IS NOT NULL)
);

-- รอตรวจได้ทีละ 1 รายการ และยืนยันได้ครั้งเดียว ต่อใบแจ้งหนี้/บรรทัดส่วนแบ่ง
CREATE UNIQUE INDEX IF NOT EXISTS offline_payment_invoice_open_uq
  ON procurement.offline_payment (invoice_id) WHERE invoice_id IS NOT NULL AND status IN ('reported', 'confirmed');
CREATE UNIQUE INDEX IF NOT EXISTS offline_payment_line_open_uq
  ON procurement.offline_payment (settlement_line_id) WHERE settlement_line_id IS NOT NULL AND status IN ('reported', 'confirmed');
CREATE INDEX IF NOT EXISTS offline_payment_payer_idx ON procurement.offline_payment (payer_subject_type, payer_subject_id);
CREATE INDEX IF NOT EXISTS offline_payment_payee_idx ON procurement.offline_payment (payee_subject_type, payee_subject_id);

-- ============================================================
-- ยืนยันรับเงิน — ทำทุกขั้นในธุรกรรมเดียว (SECURITY DEFINER แบบเดียวกับ pay_invoice)
-- คืนค่า 'invoice' หรือ 'settlement_line'
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.confirm_offline_payment(
  p_payment_id uuid,
  p_subject_type text,
  p_subject_id uuid,
  p_note text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_pay procurement.offline_payment%ROWTYPE;
  v_inv_status text;
  v_inv_amount numeric(18,2);
  v_po_id uuid;
  v_contract_id uuid;
  v_agreed_quantity numeric(12,3);
  v_total_accepted_paid numeric(14,2);
  v_line_status text;
  v_line_amount numeric(18,2);
  v_plan_id uuid;
BEGIN
  SELECT * INTO v_pay FROM procurement.offline_payment WHERE payment_id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบรายการแจ้งโอน';
  END IF;
  IF v_pay.payee_subject_type <> p_subject_type OR v_pay.payee_subject_id <> p_subject_id THEN
    RAISE EXCEPTION 'สิทธิ์ไม่ตรง: เฉพาะผู้รับเงินเท่านั้นที่ยืนยันได้';
  END IF;
  IF v_pay.status <> 'reported' THEN
    RAISE EXCEPTION 'รายการนี้ถูกตรวจไปแล้ว (สถานะ %)', v_pay.status;
  END IF;

  IF v_pay.invoice_id IS NOT NULL THEN
    SELECT status, amount, po_id INTO v_inv_status, v_inv_amount, v_po_id
      FROM procurement.invoice WHERE invoice_id = v_pay.invoice_id FOR UPDATE;
    IF v_inv_status <> 'issued' THEN
      RAISE EXCEPTION 'ใบแจ้งหนี้อยู่ในสถานะ % ยืนยันการชำระไม่ได้', v_inv_status;
    END IF;
    IF v_inv_amount <> v_pay.amount THEN
      RAISE EXCEPTION 'ยอดที่แจ้งโอน (%) ไม่ตรงกับยอดใบแจ้งหนี้ (%)', v_pay.amount, v_inv_amount;
    END IF;

    UPDATE procurement.invoice
       SET status = 'paid', paid_at = now(), payment_method = 'offline', updated_at = now()
     WHERE invoice_id = v_pay.invoice_id;

    UPDATE procurement.purchase_order
       SET status = 'completed', updated_at = now()
     WHERE po_id = v_po_id AND status IN ('acknowledged', 'in_fulfillment');

    SELECT contract_id INTO v_contract_id FROM procurement.purchase_order WHERE po_id = v_po_id;
    IF v_contract_id IS NOT NULL THEN
      SELECT agreed_quantity INTO v_agreed_quantity FROM contract.contract WHERE contract_id = v_contract_id;
      SELECT COALESCE(SUM(gr.accepted_quantity), 0) INTO v_total_accepted_paid
        FROM procurement.goods_receipt gr
        JOIN procurement.purchase_order po ON po.po_id = gr.po_id
        JOIN procurement.invoice inv ON inv.po_id = po.po_id
       WHERE po.contract_id = v_contract_id AND inv.status = 'paid';
      IF v_agreed_quantity IS NOT NULL AND v_total_accepted_paid >= v_agreed_quantity THEN
        UPDATE contract.contract SET status = 'completed' WHERE contract_id = v_contract_id AND status = 'active';
      END IF;
    END IF;

    UPDATE procurement.offline_payment
       SET status = 'confirmed', decided_at = now(), decision_note = p_note
     WHERE payment_id = p_payment_id;
    RETURN 'invoice';
  END IF;

  SELECT status, amount, plan_id INTO v_line_status, v_line_amount, v_plan_id
    FROM procurement.group_buy_settlement_line WHERE line_id = v_pay.settlement_line_id FOR UPDATE;
  IF v_line_status NOT IN ('pending', 'failed') THEN
    RAISE EXCEPTION 'ส่วนแบ่งนี้อยู่ในสถานะ % ยืนยันไม่ได้', v_line_status;
  END IF;
  IF v_line_amount <> v_pay.amount THEN
    RAISE EXCEPTION 'ยอดที่แจ้งโอน (%) ไม่ตรงกับยอดส่วนแบ่ง (%)', v_pay.amount, v_line_amount;
  END IF;

  UPDATE procurement.group_buy_settlement_line
     SET status = 'paid', settled_via = 'offline', paid_at = now(), failure_reason = NULL
   WHERE line_id = v_pay.settlement_line_id;

  UPDATE procurement.offline_payment
     SET status = 'confirmed', decided_at = now(), decision_note = p_note
   WHERE payment_id = p_payment_id;

  -- แผนโหมดนอกระบบปิดเมื่อทุกบรรทัดจ่ายครบ (แผนโหมด ledger เป็น distributed อยู่แล้ว)
  UPDATE procurement.group_buy_settlement_plan p
     SET status = 'distributed', distributed_at = now()
   WHERE p.plan_id = v_plan_id AND p.status = 'pending'
     AND NOT EXISTS (SELECT 1 FROM procurement.group_buy_settlement_line l
                      WHERE l.plan_id = v_plan_id AND l.status <> 'paid');
  RETURN 'settlement_line';
END;
$$;

-- แผนโหมดนอกระบบที่ไม่มีบรรทัดเลย (หัวขบวนรับไว้คนเดียว) → ปิดทันที
CREATE OR REPLACE FUNCTION procurement.start_offline_group_buy_settlement(p_group_buy_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_plan_id uuid;
BEGIN
  v_plan_id := procurement.create_group_buy_settlement_plan(p_group_buy_id);
  UPDATE procurement.group_buy_settlement_plan SET settlement_mode = 'offline' WHERE plan_id = v_plan_id;
  UPDATE procurement.group_buy_settlement_plan p
     SET status = 'distributed', distributed_at = now()
   WHERE p.plan_id = v_plan_id
     AND NOT EXISTS (SELECT 1 FROM procurement.group_buy_settlement_line l WHERE l.plan_id = v_plan_id);
  RETURN v_plan_id;
END;
$$;

-- ใบแจ้งหนี้ที่จ่ายผ่าน ledger ก่อนหน้านี้ → ระบุวิธีจ่ายย้อนหลัง
UPDATE procurement.invoice SET payment_method = 'ledger'
 WHERE status = 'paid' AND payment_method IS NULL AND paid_entry_id IS NOT NULL;
UPDATE procurement.group_buy_settlement_line SET settled_via = 'ledger'
 WHERE status = 'paid' AND settled_via IS NULL AND transfer_entry_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON procurement.offline_payment TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.confirm_offline_payment(uuid, text, uuid, text) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.start_offline_group_buy_settlement(uuid) TO agrolink_app;
