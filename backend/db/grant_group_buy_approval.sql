-- ============================================================
-- Collective Procurement ระยะ 1 (ส่วน A) — 2026-12
--   1. ราคาส่งถึงรายปลายทาง (PRD v2.0 Mode B / BR-02): ผู้ขายเสนอราคาส่งถึงต่อผู้ซื้อแต่ละรายได้
--      (procurement.auction_bid_destination) · ราคาของการเสนอ = ค่าเฉลี่ยถ่วงน้ำหนักตามปริมาณ
--      = ต้นทุนรวมถึงปลายทาง ÷ ปริมาณรวม จึงใช้จัดอันดับแบบเดิมได้
--   2. ใบแจ้งต้นทุนรายผู้ซื้อ + อนุมัติรายผู้ซื้อ + ยืนยันกลุ่ม (BR-08 / BR-09):
--      ปิดประมูลได้ผู้ชนะ → ข้อเสนอผลการจัดซื้อ (group_buy_award) รอผู้ซื้ออนุมัติภายใน approval_hours
--      → ผู้ซื้อทุกรายอนุมัติ = พร้อม · มีผู้ไม่อนุมัติ/ไม่ตอบ = ผู้ขายยืนยันขายตามปริมาณที่เหลือก่อน
--      → สหกรณ์หัวขบวนยืนยันแผนกลุ่ม → จึงออกสัญญา/PO/ใบส่งสินค้ารายผู้ซื้อ (confirm_group_buy_award)
--
-- procurement.split_group_buy_award(rfq) ถูกเปลี่ยนจาก "ออกเอกสารทันที" เป็น "สร้างข้อเสนอรออนุมัติ"
-- (ชื่อเดิม เพื่อให้ routes/procurement.js เรียกที่จุดเดิมได้โดยไม่ต้องแก้)
-- รันหลัง grant_group_buy_fulfillment.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.group_buy
  ADD COLUMN IF NOT EXISTS approval_hours integer NOT NULL DEFAULT 48;
DO $$ BEGIN
  ALTER TABLE procurement.group_buy ADD CONSTRAINT group_buy_approval_hours_check CHECK (approval_hours BETWEEN 1 AND 336);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS procurement.auction_bid_destination (
  bid_id               uuid NOT NULL REFERENCES procurement.auction_bid(bid_id) ON DELETE CASCADE,
  participant_id       uuid NOT NULL REFERENCES procurement.group_buy_participant(participant_id),
  delivered_unit_price numeric(18,2) NOT NULL CHECK (delivered_unit_price > 0),
  PRIMARY KEY (bid_id, participant_id)
);

CREATE TABLE IF NOT EXISTS procurement.group_buy_award (
  group_buy_id        uuid PRIMARY KEY REFERENCES procurement.group_buy(group_buy_id),
  auction_id          uuid NOT NULL REFERENCES procurement.auction(auction_id),
  winning_bid_id      uuid NOT NULL REFERENCES procurement.auction_bid(bid_id),
  seller_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  main_contract_id    uuid REFERENCES contract.contract(contract_id),
  committed_offer_id  uuid REFERENCES procurement.transport_offer(offer_id),
  status              text NOT NULL DEFAULT 'pending_approval'
                      CHECK (status IN ('pending_approval', 'seller_reconfirm', 'ready', 'confirmed', 'cancelled')),
  approval_deadline   timestamptz NOT NULL,
  seller_decision     text CHECK (seller_decision IS NULL OR seller_decision IN ('accepted', 'declined')),
  seller_decided_at   timestamptz,
  seller_note         text CHECK (seller_note IS NULL OR char_length(seller_note) <= 1000),
  confirmed_at        timestamptz,
  confirmed_by_org_id uuid REFERENCES identity.organization(org_id),
  cancelled_reason    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS procurement.group_buy_award_line (
  group_buy_id         uuid NOT NULL REFERENCES procurement.group_buy_award(group_buy_id),
  participant_id       uuid NOT NULL REFERENCES procurement.group_buy_participant(participant_id),
  buyer_org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  quantity             numeric(14,2) NOT NULL CHECK (quantity > 0),
  quantity_unit        text,
  delivered_unit_price numeric(18,2) NOT NULL CHECK (delivered_unit_price > 0),
  amount               numeric(18,2) NOT NULL,
  decision             text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'approved', 'declined', 'expired')),
  decided_at           timestamptz,
  decision_note        text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  PRIMARY KEY (group_buy_id, participant_id)
);
CREATE INDEX IF NOT EXISTS gb_award_seller_idx ON procurement.group_buy_award (seller_org_id, status);
CREATE INDEX IF NOT EXISTS gb_award_line_buyer_idx ON procurement.group_buy_award_line (buyer_org_id);

-- ============================================================
-- 1. ปิดประมูล → ข้อเสนอผลการจัดซื้อรออนุมัติ (ชื่อฟังก์ชันเดิม, เรียกจาก closeAndAwardAuction)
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

  -- ผู้ขนส่งที่ผู้ชนะเลือกไว้ตอนปิดประมูล = ผู้ขนส่งที่ตกลงกันไว้ (เงื่อนไข ≥ 80% ใช้ตอนเรียกใช้)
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
    (group_buy_id, participant_id, buyer_org_id, quantity, quantity_unit, delivered_unit_price, amount)
  SELECT v_gb.group_buy_id, p.participant_id, p.org_id, p.requested_qty, COALESCE(v_unit, v_gb.target_unit),
         COALESCE(d.delivered_unit_price, v_bid.bid_price),
         round(p.requested_qty * COALESCE(d.delivered_unit_price, v_bid.bid_price), 2)
    FROM procurement.group_buy_participant p
    LEFT JOIN procurement.auction_bid_destination d ON d.bid_id = v_bid.bid_id AND d.participant_id = p.participant_id
   WHERE p.group_buy_id = v_gb.group_buy_id AND p.status = 'joined';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- ============================================================
-- สถานะข้อเสนอ (เรียกก่อนอ่าน/ดำเนินการทุกครั้ง): หมดเวลา → ผู้ที่ยังไม่ตอบ = expired
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.refresh_group_buy_award(p_group_buy_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_award procurement.group_buy_award%ROWTYPE;
  v_pending int;
  v_approved int;
  v_total int;
BEGIN
  SELECT * INTO v_award FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_award.status <> 'pending_approval' THEN RETURN v_award.status; END IF;

  IF now() >= v_award.approval_deadline THEN
    UPDATE procurement.group_buy_award_line SET decision = 'expired', decided_at = now()
     WHERE group_buy_id = p_group_buy_id AND decision = 'pending';
  END IF;

  SELECT count(*) FILTER (WHERE decision = 'pending'), count(*) FILTER (WHERE decision = 'approved'), count(*)
    INTO v_pending, v_approved, v_total
    FROM procurement.group_buy_award_line WHERE group_buy_id = p_group_buy_id;
  IF v_pending > 0 THEN RETURN 'pending_approval'; END IF;

  IF v_approved = 0 THEN
    UPDATE procurement.group_buy_award
       SET status = 'cancelled', cancelled_reason = 'ไม่มีผู้ซื้อรายใดอนุมัติ', updated_at = now()
     WHERE group_buy_id = p_group_buy_id;
    UPDATE contract.contract SET status = 'terminated' WHERE contract_id = v_award.main_contract_id AND status = 'active';
    RETURN 'cancelled';
  ELSIF v_approved = v_total THEN
    UPDATE procurement.group_buy_award SET status = 'ready', updated_at = now() WHERE group_buy_id = p_group_buy_id;
    RETURN 'ready';
  ELSE
    -- มีผู้ซื้อไม่อนุมัติ/ไม่ตอบ → ปริมาณลดลง ผู้ขายต้องยืนยันว่ายังขายตามราคาเดิมได้
    UPDATE procurement.group_buy_award SET status = 'seller_reconfirm', updated_at = now() WHERE group_buy_id = p_group_buy_id;
    RETURN 'seller_reconfirm';
  END IF;
END;
$$;

-- ผู้ขายยืนยัน/ไม่ยืนยันขายตามปริมาณที่เหลือ
CREATE OR REPLACE FUNCTION procurement.seller_decide_group_buy_award(
  p_group_buy_id uuid, p_seller_org_id uuid, p_accept boolean, p_note text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_award procurement.group_buy_award%ROWTYPE;
BEGIN
  PERFORM procurement.refresh_group_buy_award(p_group_buy_id);
  SELECT * INTO v_award FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบผลการประมูลของรอบนี้'; END IF;
  IF v_award.seller_org_id <> p_seller_org_id THEN RAISE EXCEPTION 'สิทธิ์ไม่ตรง: เฉพาะผู้ขายที่ชนะประมูล'; END IF;
  IF v_award.status <> 'seller_reconfirm' THEN
    RAISE EXCEPTION 'ยังไม่ถึงขั้นให้ผู้ขายยืนยัน (สถานะ %)', v_award.status;
  END IF;
  IF p_accept THEN
    UPDATE procurement.group_buy_award
       SET status = 'ready', seller_decision = 'accepted', seller_decided_at = now(), seller_note = p_note, updated_at = now()
     WHERE group_buy_id = p_group_buy_id;
    RETURN 'ready';
  END IF;
  UPDATE procurement.group_buy_award
     SET status = 'cancelled', seller_decision = 'declined', seller_decided_at = now(), seller_note = p_note,
         cancelled_reason = 'ผู้ขายไม่ยืนยันขายตามปริมาณที่เหลือ', updated_at = now()
   WHERE group_buy_id = p_group_buy_id;
  UPDATE contract.contract SET status = 'terminated' WHERE contract_id = v_award.main_contract_id AND status = 'active';
  RETURN 'cancelled';
END;
$$;

-- ============================================================
-- 2. สหกรณ์หัวขบวนยืนยันแผนกลุ่ม → ออกสัญญา/PO/ใบส่งสินค้ารายผู้ซื้อที่อนุมัติ (ราคาส่งถึงรายปลายทาง)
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
    IF l.buyer_org_id = v_gb.lead_org_id THEN
      v_contract := v_award.main_contract_id;
      v_lead_used := true;
      UPDATE contract.contract
         SET agreed_quantity = l.quantity, agreed_unit_price = l.delivered_unit_price,
             terms_summary = COALESCE(terms_summary, '') || ' · ส่วนของสหกรณ์หัวขบวนในการประมูลรวมออเดอร์ (ราคาส่งถึงผู้ซื้อ)'
       WHERE contract_id = v_contract;
    ELSE
      INSERT INTO contract.contract
        (contract_type, status, agreed_quantity, agreed_unit_price, quantity_unit, effective_date, terms_summary)
      VALUES
        (v_type, 'active', l.quantity, l.delivered_unit_price, l.quantity_unit, CURRENT_DATE,
         'สร้างอัตโนมัติจากการประมูลรวมออเดอร์ ' || p_group_buy_id::text || ' — ราคาส่งถึงผู้ซื้อ (ผู้ซื้ออนุมัติแล้ว)')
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
       v_contract, 'organization', l.buyer_org_id, l.quantity, l.quantity_unit, l.delivered_unit_price, l.amount,
       v_addr, 'acknowledged', 'ออกอัตโนมัติจากการประมูลรวมออเดอร์ — ราคาส่งถึงผู้ซื้อ (ผู้ซื้ออนุมัติแล้ว)', now())
    RETURNING po_id INTO v_po;

    INSERT INTO procurement.group_buy_delivery_note
      (delivery_note_no, group_buy_id, participant_id, buyer_org_id, seller_org_id, contract_id, po_id,
       product_description, quantity, quantity_unit, unit_price, amount,
       delivery_address, delivery_province, contact_name, contact_phone, transport_price)
    VALUES
      ('DN-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       p_group_buy_id, l.participant_id, l.buyer_org_id, v_award.seller_org_id, v_contract, v_po,
       v_gb.product_description, l.quantity, l.quantity_unit, l.delivered_unit_price, l.amount,
       l.delivery_address, l.delivery_province, l.contact_name, l.contact_phone,
       (SELECT price FROM procurement.transport_offer_line
         WHERE offer_id = v_award.committed_offer_id AND participant_id = l.participant_id));
    n := n + 1;
  END LOOP;

  -- หัวขบวนไม่อนุมัติส่วนของตนเอง → สัญญาหลัก (ปริมาณรวม) ไม่ใช้แล้ว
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

GRANT SELECT, INSERT ON procurement.auction_bid_destination TO agrolink_app;
GRANT SELECT ON procurement.group_buy_award TO agrolink_app;
GRANT SELECT, UPDATE ON procurement.group_buy_award_line TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.refresh_group_buy_award(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.seller_decide_group_buy_award(uuid, uuid, boolean, text) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.confirm_group_buy_award(uuid, uuid) TO agrolink_app;
