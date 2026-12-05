-- ============================================================
-- Collective Procurement ระยะ 2 ส่วน C (1/3) — ราคา Mode A: ราคากลาง + ค่าขนส่งแยก (PRD v2.0 BR-02 / FR-06) — 2026-12
--
-- group_buy.pricing_mode (ทีมงานเลือกตอนแปลงเป็นประมูล แล้วล็อก):
--   'delivered' = Mode B (เดิม) ราคาส่งถึงรายปลายทาง ราคาเดียวรวมค่าขนส่ง
--   'split'     = Mode A ผู้ขายเสนอ "ราคาสินค้ากลาง" ราคาเดียวทุกผู้ซื้อ + "ค่าขนส่งต่อหน่วย" แยกรายปลายทาง (0 ได้)
--                 → จัดอันดับด้วยต้นทุนรวมถึงปลายทางเหมือน Mode B (ราคาสินค้า + ค่าขนส่ง)
--
-- ตรวจค่าใช้จ่ายซ้ำ (Mode A):
--   - ค่าขนส่งอยู่แยกในใบแจ้งต้นทุน/ใบสั่งซื้อ/ใบส่งสินค้า/ใบแจ้งหนี้ (invoice.transport_amount) คิดครั้งเดียวต่อใบส่งสินค้า
--   - การปรับราคาตามผลตรวจคุณภาพ/คืนสินค้า คิดจากราคาสินค้าเท่านั้น (ใบส่งสินค้า unit_price = ราคาสินค้า) ไม่หักค่าขนส่งซ้ำ
--   - ค่าธรรมเนียมการขายคิดจากยอดสินค้า ไม่รวมค่าขนส่ง (ค่าขนส่งมีค่าธรรมเนียมขนส่ง 5% จากผู้ขนส่งอยู่แล้ว)
--
-- รันหลัง grant_group_buy_dispute.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.group_buy
  ADD COLUMN IF NOT EXISTS pricing_mode text NOT NULL DEFAULT 'delivered';
DO $$ BEGIN
  ALTER TABLE procurement.group_buy ADD CONSTRAINT group_buy_pricing_mode_check CHECK (pricing_mode IN ('delivered', 'split'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- แปลงเป็นประมูลแล้ว (มี RFQ) → เปลี่ยนรูปแบบราคาไม่ได้ ผู้ขายเสนอราคาตามรูปแบบที่ประกาศ
CREATE OR REPLACE FUNCTION procurement.trg_group_buy_pricing_mode_lock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.converted_rfq_id IS NOT NULL AND NEW.pricing_mode IS DISTINCT FROM OLD.pricing_mode THEN
    RAISE EXCEPTION 'pricing_mode_locked: รูปแบบราคาของรอบนี้ล็อกแล้ว';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS group_buy_pricing_mode_lock ON procurement.group_buy;
CREATE TRIGGER group_buy_pricing_mode_lock BEFORE UPDATE OF pricing_mode ON procurement.group_buy
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_group_buy_pricing_mode_lock();

-- ราคาที่เสนอ: delivered_unit_price = ราคาสินค้า + ค่าขนส่งต่อหน่วย (Mode A) หรือราคาส่งถึง (Mode B)
ALTER TABLE procurement.auction_bid_destination
  ADD COLUMN IF NOT EXISTS product_unit_price   numeric(18,2),
  ADD COLUMN IF NOT EXISTS transport_unit_price numeric(18,2);
DO $$ BEGIN
  ALTER TABLE procurement.auction_bid_destination ADD CONSTRAINT abd_split_price_check CHECK (
    (product_unit_price IS NULL AND transport_unit_price IS NULL)
    OR (product_unit_price > 0 AND transport_unit_price >= 0 AND delivered_unit_price = product_unit_price + transport_unit_price));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE procurement.group_buy_award_line
  ADD COLUMN IF NOT EXISTS product_unit_price   numeric(18,2),
  ADD COLUMN IF NOT EXISTS transport_unit_price numeric(18,2),
  ADD COLUMN IF NOT EXISTS transport_amount     numeric(18,2);

-- ใบส่งสินค้า Mode A: unit_price/amount = สินค้าเท่านั้น · ค่าขนส่งที่เรียกเก็บจากผู้ซื้อแยกไว้
-- (transport_price เดิม = ค่าขนส่งของผู้ขนส่งที่ผู้ขายตกลงไว้ เป็นต้นทุนของผู้ขาย คนละอย่างกัน)
ALTER TABLE procurement.group_buy_delivery_note
  ADD COLUMN IF NOT EXISTS pricing_mode          text NOT NULL DEFAULT 'delivered',
  ADD COLUMN IF NOT EXISTS transport_unit_charge numeric(18,2),
  ADD COLUMN IF NOT EXISTS transport_charge      numeric(18,2);
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_delivery_note ADD CONSTRAINT dn_transport_charge_check CHECK (
    (pricing_mode = 'delivered' AND transport_charge IS NULL)
    OR (pricing_mode = 'split' AND transport_charge >= 0 AND transport_unit_charge >= 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE procurement.invoice
  ADD COLUMN IF NOT EXISTS transport_amount numeric(18,2) NOT NULL DEFAULT 0;
DO $$ BEGIN
  ALTER TABLE procurement.invoice ADD CONSTRAINT invoice_transport_amount_check CHECK (transport_amount >= 0 AND transport_amount <= amount);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================
-- ปิดประมูล → ข้อเสนอผลการจัดซื้อ (เพิ่มราคาสินค้า/ค่าขนส่งแยกของ Mode A)
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.split_group_buy_award(p_rfq_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_gb procurement.group_buy%ROWTYPE;
  v_auction procurement.auction%ROWTYPE;
  v_bid procurement.auction_bid%ROWTYPE;
  v_main uuid;
  v_seller uuid;
  v_unit text;
  v_offer uuid;
  n integer;
BEGIN
  SELECT * INTO v_gb FROM procurement.group_buy
   WHERE converted_rfq_id = p_rfq_id AND award_mode = 'per_buyer' FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM procurement.group_buy_award WHERE group_buy_id = v_gb.group_buy_id) THEN RETURN 0; END IF;

  SELECT * INTO v_auction FROM procurement.auction WHERE rfq_id = p_rfq_id;
  IF v_auction.winning_bid_id IS NULL THEN RETURN 0; END IF;
  SELECT * INTO v_bid FROM procurement.auction_bid WHERE bid_id = v_auction.winning_bid_id;
  SELECT contract_id, quantity_unit INTO v_main, v_unit FROM procurement.rfq WHERE rfq_id = p_rfq_id;
  v_seller := v_bid.bidder_org_id;

  SELECT s.offer_id INTO v_offer
    FROM procurement.transport_selection s
    JOIN procurement.transport_offer o ON o.offer_id = s.offer_id AND o.status = 'active'
   WHERE s.auction_id = v_auction.auction_id AND s.seller_org_id = v_seller;

  INSERT INTO procurement.group_buy_award
    (group_buy_id, auction_id, winning_bid_id, seller_org_id, main_contract_id, committed_offer_id, approval_deadline)
  VALUES
    (v_gb.group_buy_id, v_auction.auction_id, v_bid.bid_id, v_seller, v_main, v_offer,
     now() + make_interval(hours => v_gb.approval_hours));

  INSERT INTO procurement.group_buy_award_line
    (group_buy_id, participant_id, buyer_org_id, quantity, quantity_unit, delivered_unit_price, amount,
     product_unit_price, transport_unit_price, transport_amount)
  SELECT v_gb.group_buy_id, p.participant_id, p.org_id, p.requested_qty, COALESCE(v_unit, v_gb.target_unit),
         COALESCE(d.delivered_unit_price, v_bid.bid_price),
         CASE WHEN d.product_unit_price IS NOT NULL
              THEN round(p.requested_qty * d.product_unit_price, 2) + round(p.requested_qty * d.transport_unit_price, 2)
              ELSE round(p.requested_qty * COALESCE(d.delivered_unit_price, v_bid.bid_price), 2) END,
         d.product_unit_price, d.transport_unit_price,
         CASE WHEN d.product_unit_price IS NOT NULL THEN round(p.requested_qty * d.transport_unit_price, 2) END
    FROM procurement.group_buy_participant p
    LEFT JOIN procurement.auction_bid_destination d ON d.bid_id = v_bid.bid_id AND d.participant_id = p.participant_id
   WHERE p.group_buy_id = v_gb.group_buy_id AND p.status = 'joined';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- ============================================================
-- หัวขบวนยืนยันแผนกลุ่ม → สัญญา/PO/ใบส่งสินค้า (Mode A: ราคาสินค้าในสัญญา/PO · ค่าขนส่งแยกในใบส่งสินค้า · PO ยอดรวมทั้งสอง)
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.confirm_group_buy_award(p_group_buy_id uuid, p_org_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_gb procurement.group_buy%ROWTYPE;
  v_award procurement.group_buy_award%ROWTYPE;
  v_type text;
  v_seller_role text;
  v_contract uuid;
  v_po uuid;
  v_addr text;
  v_lead_used boolean := false;
  v_split boolean;
  v_unit_price numeric(18,2);
  v_goods numeric(18,2);
  v_terms text;
  l record;
  n integer := 0;
BEGIN
  SELECT * INTO v_gb FROM procurement.group_buy WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบรอบรวมออเดอร์'; END IF;
  IF v_gb.lead_org_id <> p_org_id THEN RAISE EXCEPTION 'สิทธิ์ไม่ตรง: เฉพาะสหกรณ์หัวขบวนยืนยันแผนกลุ่ม'; END IF;
  PERFORM procurement.refresh_group_buy_award(p_group_buy_id);
  SELECT * INTO v_award FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'รอบนี้ยังไม่มีผลการประมูล'; END IF;
  IF v_award.status = 'pending_approval' THEN RAISE EXCEPTION 'ยังมีผู้ซื้อที่ยังไม่อนุมัติ — รอจนครบหรือหมดเวลาอนุมัติ'; END IF;
  IF v_award.status = 'seller_reconfirm' THEN RAISE EXCEPTION 'มีผู้ซื้อไม่อนุมัติ — รอผู้ขายยืนยันขายตามปริมาณที่เหลือก่อน'; END IF;
  IF v_award.status <> 'ready' THEN RAISE EXCEPTION 'ผลการประมูลอยู่ในสถานะ % ยืนยันไม่ได้', v_award.status; END IF;

  SELECT contract_type INTO v_type FROM contract.contract WHERE contract_id = v_award.main_contract_id;
  SELECT party_role INTO v_seller_role FROM contract.contract_party
   WHERE contract_id = v_award.main_contract_id AND party_type = 'organization' AND party_id = v_award.seller_org_id
     AND party_role NOT IN ('farmer', 'buyer') LIMIT 1;

  FOR l IN
    SELECT al.*, p.delivery_address, p.delivery_province, p.contact_name, p.contact_phone
      FROM procurement.group_buy_award_line al
      JOIN procurement.group_buy_participant p ON p.participant_id = al.participant_id
     WHERE al.group_buy_id = p_group_buy_id AND al.decision = 'approved'
     ORDER BY al.quantity DESC
  LOOP
    v_split := l.product_unit_price IS NOT NULL;
    v_unit_price := CASE WHEN v_split THEN l.product_unit_price ELSE l.delivered_unit_price END;
    v_goods := CASE WHEN v_split THEN l.amount - l.transport_amount ELSE l.amount END;
    v_terms := CASE WHEN v_split
      THEN 'ราคาสินค้ากลาง ' || l.product_unit_price::text || ' บาท/หน่วย + ค่าขนส่งแยก ' || l.transport_unit_price::text || ' บาท/หน่วย (Mode A)'
      ELSE 'ราคาส่งถึงผู้ซื้อ' END;
    IF l.buyer_org_id = v_gb.lead_org_id THEN
      v_contract := v_award.main_contract_id;
      v_lead_used := true;
      UPDATE contract.contract
         SET agreed_quantity = l.quantity, agreed_unit_price = v_unit_price,
             terms_summary = COALESCE(terms_summary, '') || ' · ส่วนของสหกรณ์หัวขบวนในการประมูลรวมออเดอร์ (' || v_terms || ')'
       WHERE contract_id = v_contract;
    ELSE
      INSERT INTO contract.contract
        (contract_type, status, agreed_quantity, agreed_unit_price, quantity_unit, effective_date, terms_summary)
      VALUES
        (v_type, 'active', l.quantity, v_unit_price, l.quantity_unit, CURRENT_DATE,
         'สร้างอัตโนมัติจากการประมูลรวมออเดอร์ ' || p_group_buy_id::text || ' — ' || v_terms || ' (ผู้ซื้ออนุมัติแล้ว)')
      RETURNING contract_id INTO v_contract;
      INSERT INTO contract.contract_party (contract_id, party_role, party_type, party_id) VALUES
        (v_contract, 'buyer', 'organization', l.buyer_org_id),
        (v_contract, v_seller_role, 'organization', v_award.seller_org_id);
    END IF;

    v_addr := concat_ws(' จ.', NULLIF(l.delivery_address, ''), NULLIF(l.delivery_province, ''));
    INSERT INTO procurement.purchase_order
      (po_number, contract_id, issued_by_subject_type, issued_by_subject_id, quantity, quantity_unit,
       unit_price, total_amount, delivery_location, status, notes, acknowledged_at)
    VALUES
      ('PO-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       v_contract, 'organization', l.buyer_org_id, l.quantity, l.quantity_unit, v_unit_price, l.amount,
       v_addr, 'acknowledged',
       'ออกอัตโนมัติจากการประมูลรวมออเดอร์ — ' || v_terms
         || CASE WHEN v_split THEN ' · ยอดรวมค่าขนส่ง ' || l.transport_amount::text || ' บาท' ELSE '' END || ' (ผู้ซื้ออนุมัติแล้ว)', now())
    RETURNING po_id INTO v_po;

    INSERT INTO procurement.group_buy_delivery_note
      (delivery_note_no, group_buy_id, participant_id, buyer_org_id, seller_org_id, contract_id, po_id,
       product_description, quantity, quantity_unit, unit_price, amount,
       delivery_address, delivery_province, contact_name, contact_phone, transport_price,
       pricing_mode, transport_unit_charge, transport_charge)
    VALUES
      ('DN-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       p_group_buy_id, l.participant_id, l.buyer_org_id, v_award.seller_org_id, v_contract, v_po,
       v_gb.product_description, l.quantity, l.quantity_unit, v_unit_price, v_goods,
       l.delivery_address, l.delivery_province, l.contact_name, l.contact_phone,
       (SELECT price FROM procurement.transport_offer_line
         WHERE offer_id = v_award.committed_offer_id AND participant_id = l.participant_id),
       CASE WHEN v_split THEN 'split' ELSE 'delivered' END,
       CASE WHEN v_split THEN l.transport_unit_price END,
       CASE WHEN v_split THEN l.transport_amount END);
    n := n + 1;
  END LOOP;

  IF NOT v_lead_used THEN
    UPDATE contract.contract SET status = 'terminated' WHERE contract_id = v_award.main_contract_id AND status = 'active';
  END IF;

  UPDATE procurement.group_buy SET committed_offer_id = v_award.committed_offer_id WHERE group_buy_id = p_group_buy_id;
  UPDATE procurement.group_buy_award
     SET status = 'confirmed', confirmed_at = now(), confirmed_by_org_id = p_org_id, updated_at = now()
   WHERE group_buy_id = p_group_buy_id;
  RETURN n;
END;
$$;

-- ============================================================
-- ค่าธรรมเนียมการขาย: ฐาน = ยอดใบแจ้งหนี้ − ค่าขนส่ง (Mode A) — ไม่คิดค่าธรรมเนียมซ้ำบนค่าขนส่ง
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.trg_invoice_paid_seller_fee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_gb uuid;
  v_pct numeric;
  v_seller uuid;
  v_days integer;
  v_base numeric(18,2);
BEGIN
  v_gb := procurement.group_buy_of_po(NEW.po_id);
  IF v_gb IS NULL THEN RETURN NEW; END IF;
  SELECT seller_fee_percent INTO v_pct FROM procurement.group_buy WHERE group_buy_id = v_gb;
  v_base := COALESCE(NEW.amount, 0) - COALESCE(NEW.transport_amount, 0);
  IF v_pct IS NULL OR v_pct <= 0 OR v_base <= 0 THEN RETURN NEW; END IF;
  v_seller := COALESCE(
    (SELECT dn.seller_org_id FROM procurement.group_buy_delivery_note dn WHERE dn.po_id = NEW.po_id LIMIT 1),
    CASE WHEN NEW.issued_by_subject_type = 'organization' THEN NEW.issued_by_subject_id END);
  IF v_seller IS NULL THEN RETURN NEW; END IF;
  SELECT due_days INTO v_days FROM procurement.seller_fee_config WHERE id;
  INSERT INTO procurement.seller_fee_charge
    (charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, due_date)
  VALUES ('SF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-'
            || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
          v_gb, NEW.invoice_id, v_seller, v_base, v_pct, round(v_base * v_pct / 100, 2),
          (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE(v_days, 15))
  ON CONFLICT (invoice_id) DO NOTHING;
  RETURN NEW;
END;
$$;

GRANT SELECT, INSERT ON procurement.auction_bid_destination TO agrolink_app;
GRANT SELECT, UPDATE ON procurement.group_buy_award_line TO agrolink_app;
