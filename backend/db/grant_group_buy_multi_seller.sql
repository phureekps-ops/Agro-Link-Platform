-- ============================================================
-- Collective Procurement ระยะ 3 (ส่วน A) — ผู้ขายหลายราย หลายคลัง + ตัวคำนวณแผนจัดซื้อ — 2026-12
--
-- ข้อตัดสินใจ (5 ธ.ค. 2569):
--   - ผู้ขายหลายรายในรอบเดียว: ทีมงานเลือกตอนแปลงเป็นประมูล (group_buy.award_strategy = 'multi') แล้วล็อก
--   - แบ่งปริมาณของผู้ซื้อให้หลายผู้ขายได้ แต่ให้น้อยที่สุด: ปกติผู้ขายรายเดียวต่อปลายทาง
--     แบ่งเฉพาะเมื่อกำลังจัดส่งไม่พอ (ใบส่งสินค้า 1 ใบต่อคู่ผู้ซื้อ-ผู้ขาย)
--   - ผู้ซื้อจ่ายตามราคาของผู้ขายของตน (ไม่มีกองกลางปรับราคา) · แผนแสดงราคาเฉลี่ยเพื่อความโปร่งใส
--   - ตัวคำนวณอยู่ใน backend เดิม (src/lib/groupBuyOptimizer.js) ย้ายเป็น service แยกได้ภายหลัง
--
-- ผู้ขายเสนอ "ข้อเสนอรายคลัง" (group_buy_supply_offer): คลัง จังหวัด กำลังจัดส่งสูงสุด ขั้นต่ำ (ถ้ามี)
--   + ราคาเฉพาะปลายทางที่ส่งได้ (Mode B ราคาส่งถึง / Mode A ราคาสินค้าของคลัง + ค่าขนส่งต่อหน่วย)
-- ปิดตลาด → ตัวคำนวณหาแผนต้นทุนรวมถึงปลายทางต่ำสุด → group_buy_award (strategy multi, plan = ผลเปรียบเทียบ)
--   + บรรทัดรายผู้ซื้อ × ข้อเสนอ + group_buy_award_seller (ผู้ขนส่งที่ตกลงไว้ของผู้ขายแต่ละราย)
-- ผู้ซื้ออนุมัติ (เหมือนเดิม) → ผู้ขายที่ปริมาณลดลงยืนยัน/ไม่ยืนยันเฉพาะส่วนของตน (ไม่ยืนยัน = ผู้ซื้อของผู้ขายนั้นไม่ได้รับ)
--   → หัวขบวนยืนยันแผนกลุ่ม → สัญญา/PO/ใบส่งสินค้า ต่อคู่ผู้ซื้อ-ผู้ขาย
-- ราคาฐานเดิมของสหกรณ์ (group_buy_participant.baseline_unit_price, ไม่บังคับ) ใช้คำนวณผลประหยัด
--
-- รอบแบบเดิม (award_strategy = 'single') ทำงานเหมือนเดิมทุกอย่าง
-- รันหลัง grant_carrier_membership.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.group_buy
  ADD COLUMN IF NOT EXISTS award_strategy text NOT NULL DEFAULT 'single';
DO $$ BEGIN
  ALTER TABLE procurement.group_buy ADD CONSTRAINT group_buy_award_strategy_check CHECK (award_strategy IN ('single', 'multi'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION procurement.trg_group_buy_award_strategy_lock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.converted_rfq_id IS NOT NULL AND NEW.award_strategy IS DISTINCT FROM OLD.award_strategy THEN
    RAISE EXCEPTION 'award_strategy_locked: รูปแบบการจัดสรรของรอบนี้ล็อกแล้ว';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS group_buy_award_strategy_lock ON procurement.group_buy;
CREATE TRIGGER group_buy_award_strategy_lock BEFORE UPDATE OF award_strategy ON procurement.group_buy
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_group_buy_award_strategy_lock();

-- ราคาที่สหกรณ์เคยซื้อเองถึงปลายทาง (บาท/หน่วย) — ใช้คำนวณผลประหยัด เห็นเฉพาะสหกรณ์นั้นและทีมงาน
ALTER TABLE procurement.group_buy_participant
  ADD COLUMN IF NOT EXISTS baseline_unit_price numeric(18,2);
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_participant ADD CONSTRAINT gbp_baseline_price_check CHECK (baseline_unit_price IS NULL OR baseline_unit_price > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ข้อเสนอรายคลัง
CREATE TABLE IF NOT EXISTS procurement.group_buy_supply_offer (
  offer_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_buy_id        uuid NOT NULL REFERENCES procurement.group_buy(group_buy_id),
  auction_id          uuid NOT NULL REFERENCES procurement.auction(auction_id),
  seller_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  warehouse_name      text NOT NULL CHECK (char_length(warehouse_name) BETWEEN 2 AND 120),
  warehouse_province  text NOT NULL CHECK (char_length(warehouse_province) BETWEEN 2 AND 100),
  capacity_qty        numeric(14,2) NOT NULL CHECK (capacity_qty > 0),
  min_qty             numeric(14,2) CHECK (min_qty IS NULL OR min_qty >= 0),
  product_unit_price  numeric(18,2) CHECK (product_unit_price IS NULL OR product_unit_price > 0),
  note                text CHECK (note IS NULL OR char_length(note) <= 500),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supply_offer_min_le_cap CHECK (min_qty IS NULL OR min_qty <= capacity_qty)
);
CREATE UNIQUE INDEX IF NOT EXISTS supply_offer_one_per_warehouse
  ON procurement.group_buy_supply_offer (auction_id, seller_org_id, lower(warehouse_name)) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS supply_offer_auction_idx ON procurement.group_buy_supply_offer (auction_id, status);

CREATE TABLE IF NOT EXISTS procurement.group_buy_supply_offer_line (
  offer_id              uuid NOT NULL REFERENCES procurement.group_buy_supply_offer(offer_id) ON DELETE CASCADE,
  participant_id        uuid NOT NULL REFERENCES procurement.group_buy_participant(participant_id),
  delivered_unit_price  numeric(18,2) NOT NULL CHECK (delivered_unit_price > 0),
  transport_unit_price  numeric(18,2) CHECK (transport_unit_price IS NULL OR transport_unit_price >= 0),
  PRIMARY KEY (offer_id, participant_id)
);

-- ผลการจัดสรรหลายราย
ALTER TABLE procurement.group_buy_award
  ALTER COLUMN seller_org_id DROP NOT NULL,
  ALTER COLUMN winning_bid_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS strategy text NOT NULL DEFAULT 'single',
  ADD COLUMN IF NOT EXISTS plan jsonb;
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_award ADD CONSTRAINT group_buy_award_strategy_check CHECK (
    (strategy = 'single' AND seller_org_id IS NOT NULL AND winning_bid_id IS NOT NULL) OR strategy = 'multi');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE procurement.group_buy_award_line
  ADD COLUMN IF NOT EXISTS line_id            uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS seller_org_id      uuid REFERENCES identity.organization(org_id),
  ADD COLUMN IF NOT EXISTS supply_offer_id    uuid REFERENCES procurement.group_buy_supply_offer(offer_id),
  ADD COLUMN IF NOT EXISTS warehouse_name     text,
  ADD COLUMN IF NOT EXISTS warehouse_province text,
  ADD COLUMN IF NOT EXISTS split              boolean NOT NULL DEFAULT false;
-- คีย์หลักเดิม (รอบ, ผู้ซื้อ) → line_id เพื่อให้ผู้ซื้อหนึ่งรายมีได้หลายบรรทัด (กรณีแบ่งหลายผู้ขาย)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_buy_award_line_pkey'
              AND pg_get_constraintdef(oid) LIKE '%participant_id%') THEN
    ALTER TABLE procurement.group_buy_award_line DROP CONSTRAINT group_buy_award_line_pkey;
    ALTER TABLE procurement.group_buy_award_line ADD CONSTRAINT group_buy_award_line_pkey PRIMARY KEY (line_id);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS gbal_single_uq ON procurement.group_buy_award_line (group_buy_id, participant_id) WHERE supply_offer_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gbal_multi_uq ON procurement.group_buy_award_line (group_buy_id, participant_id, supply_offer_id) WHERE supply_offer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS gbal_seller_idx ON procurement.group_buy_award_line (seller_org_id);
ALTER TABLE procurement.group_buy_award_line DROP CONSTRAINT IF EXISTS group_buy_award_line_decision_check;
ALTER TABLE procurement.group_buy_award_line ADD CONSTRAINT group_buy_award_line_decision_check
  CHECK (decision IN ('pending', 'approved', 'declined', 'expired', 'seller_declined'));

CREATE TABLE IF NOT EXISTS procurement.group_buy_award_seller (
  group_buy_id        uuid NOT NULL REFERENCES procurement.group_buy_award(group_buy_id),
  seller_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  allocated_qty       numeric(14,2) NOT NULL,
  allocated_amount    numeric(18,2) NOT NULL,
  approved_qty        numeric(14,2) NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'awaiting'
                      CHECK (status IN ('awaiting', 'pending', 'accepted', 'declined', 'dropped')),
  committed_offer_id  uuid REFERENCES procurement.transport_offer(offer_id),
  decided_at          timestamptz,
  note                text CHECK (note IS NULL OR char_length(note) <= 1000),
  PRIMARY KEY (group_buy_id, seller_org_id)
);
CREATE INDEX IF NOT EXISTS gb_award_seller_seller_idx ON procurement.group_buy_award_seller (seller_org_id, status);

-- ใบส่งสินค้า: ผู้ซื้อหนึ่งรายมีได้หลายใบเมื่อแบ่งหลายผู้ขาย (1 ใบต่อคู่ผู้ซื้อ-ผู้ขาย)
ALTER TABLE procurement.group_buy_delivery_note DROP CONSTRAINT IF EXISTS uq_delivery_note_participant;
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_delivery_note ADD CONSTRAINT uq_delivery_note_participant_seller UNIQUE (group_buy_id, participant_id, seller_org_id);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- ============================================================
-- สถานะผลจัดสรรหลายราย: ผู้ซื้อครบ → ผู้ขายที่ปริมาณลดลงต้องยืนยัน · ปริมาณครบ = ยอมรับอัตโนมัติ
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.refresh_group_buy_award_multi(p_group_buy_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_award procurement.group_buy_award%ROWTYPE;
BEGIN
  SELECT * INTO v_award FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_award.status <> 'pending_approval' THEN RETURN v_award.status; END IF;
  IF now() >= v_award.approval_deadline THEN
    UPDATE procurement.group_buy_award_line SET decision = 'expired', decided_at = now()
     WHERE group_buy_id = p_group_buy_id AND decision = 'pending';
  END IF;
  IF EXISTS (SELECT 1 FROM procurement.group_buy_award_line WHERE group_buy_id = p_group_buy_id AND decision = 'pending') THEN
    RETURN 'pending_approval';
  END IF;
  UPDATE procurement.group_buy_award_seller s
     SET approved_qty = COALESCE((SELECT sum(l.quantity) FROM procurement.group_buy_award_line l
                                   WHERE l.group_buy_id = s.group_buy_id AND l.seller_org_id = s.seller_org_id
                                     AND l.decision = 'approved'), 0)
   WHERE s.group_buy_id = p_group_buy_id AND s.status = 'awaiting';
  UPDATE procurement.group_buy_award_seller
     SET status = CASE WHEN approved_qty <= 0 THEN 'dropped'
                       WHEN approved_qty + 0.005 >= allocated_qty THEN 'accepted'
                       ELSE 'pending' END,
         decided_at = CASE WHEN approved_qty <= 0 OR approved_qty + 0.005 >= allocated_qty THEN now() END
   WHERE group_buy_id = p_group_buy_id AND status = 'awaiting';
  IF NOT EXISTS (SELECT 1 FROM procurement.group_buy_award_line WHERE group_buy_id = p_group_buy_id AND decision = 'approved') THEN
    UPDATE procurement.group_buy_award SET status = 'cancelled', cancelled_reason = 'ไม่มีผู้ซื้อรายใดอนุมัติ', updated_at = now()
     WHERE group_buy_id = p_group_buy_id;
    RETURN 'cancelled';
  END IF;
  IF EXISTS (SELECT 1 FROM procurement.group_buy_award_seller WHERE group_buy_id = p_group_buy_id AND status = 'pending') THEN
    UPDATE procurement.group_buy_award SET status = 'seller_reconfirm', updated_at = now() WHERE group_buy_id = p_group_buy_id;
    RETURN 'seller_reconfirm';
  END IF;
  UPDATE procurement.group_buy_award SET status = 'ready', updated_at = now() WHERE group_buy_id = p_group_buy_id;
  RETURN 'ready';
END;
$$;

-- ผู้ขายแต่ละรายยืนยัน/ไม่ยืนยันส่วนของตน (ไม่ยืนยัน = บรรทัดที่อนุมัติของผู้ขายนั้นตกไป)
CREATE OR REPLACE FUNCTION procurement.seller_decide_group_buy_award_multi(
  p_group_buy_id uuid, p_seller_org_id uuid, p_accept boolean, p_note text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_award procurement.group_buy_award%ROWTYPE;
  v_s procurement.group_buy_award_seller%ROWTYPE;
BEGIN
  PERFORM procurement.refresh_group_buy_award_multi(p_group_buy_id);
  SELECT * INTO v_award FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบผลการประมูลของรอบนี้'; END IF;
  SELECT * INTO v_s FROM procurement.group_buy_award_seller WHERE group_buy_id = p_group_buy_id AND seller_org_id = p_seller_org_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'สิทธิ์ไม่ตรง: เฉพาะผู้ขายที่ได้รับจัดสรร'; END IF;
  IF v_award.status <> 'seller_reconfirm' OR v_s.status <> 'pending' THEN
    RAISE EXCEPTION 'ยังไม่ถึงขั้นให้ผู้ขายยืนยัน หรือยืนยันไปแล้ว (สถานะ %)', v_s.status;
  END IF;
  UPDATE procurement.group_buy_award_seller
     SET status = CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END, decided_at = now(), note = p_note
   WHERE group_buy_id = p_group_buy_id AND seller_org_id = p_seller_org_id;
  IF NOT p_accept THEN
    UPDATE procurement.group_buy_award_line SET decision = 'seller_declined', decided_at = now(),
           decision_note = COALESCE(p_note, 'ผู้ขายไม่ยืนยันขายตามปริมาณที่เหลือ')
     WHERE group_buy_id = p_group_buy_id AND seller_org_id = p_seller_org_id AND decision = 'approved';
  END IF;
  IF EXISTS (SELECT 1 FROM procurement.group_buy_award_seller WHERE group_buy_id = p_group_buy_id AND status = 'pending') THEN
    RETURN 'seller_reconfirm';
  END IF;
  IF EXISTS (SELECT 1 FROM procurement.group_buy_award_line WHERE group_buy_id = p_group_buy_id AND decision = 'approved') THEN
    UPDATE procurement.group_buy_award SET status = 'ready', updated_at = now() WHERE group_buy_id = p_group_buy_id;
    RETURN 'ready';
  END IF;
  UPDATE procurement.group_buy_award SET status = 'cancelled', cancelled_reason = 'ผู้ขายไม่ยืนยันขายตามปริมาณที่เหลือ', updated_at = now()
   WHERE group_buy_id = p_group_buy_id;
  RETURN 'cancelled';
END;
$$;

-- หัวขบวนยืนยันแผนกลุ่ม → สัญญา/PO/ใบส่งสินค้า ต่อคู่ผู้ซื้อ-ผู้ขาย (บรรทัดที่อนุมัติ + ผู้ขายยอมรับ)
CREATE OR REPLACE FUNCTION procurement.confirm_group_buy_award_multi(p_group_buy_id uuid, p_org_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_gb procurement.group_buy%ROWTYPE;
  v_award procurement.group_buy_award%ROWTYPE;
  v_type text;
  v_role text;
  v_contract uuid;
  v_po uuid;
  v_addr text;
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
  PERFORM procurement.refresh_group_buy_award_multi(p_group_buy_id);
  SELECT * INTO v_award FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'รอบนี้ยังไม่มีผลการประมูล'; END IF;
  IF v_award.status = 'pending_approval' THEN RAISE EXCEPTION 'ยังมีผู้ซื้อที่ยังไม่อนุมัติ — รอจนครบหรือหมดเวลาอนุมัติ'; END IF;
  IF v_award.status = 'seller_reconfirm' THEN RAISE EXCEPTION 'มีผู้ขายที่ต้องยืนยันปริมาณที่เหลือ — รอผู้ขายยืนยันก่อน'; END IF;
  IF v_award.status <> 'ready' THEN RAISE EXCEPTION 'ผลการประมูลอยู่ในสถานะ % ยืนยันไม่ได้', v_award.status; END IF;

  v_type := CASE v_gb.category WHEN 'input_product' THEN 'input_supply_agreement'
                               WHEN 'machinery_service' THEN 'service_agreement' ELSE 'forward_purchase' END;
  v_role := CASE v_gb.category WHEN 'input_product' THEN 'input_supplier'
                               WHEN 'machinery_service' THEN 'service_provider' ELSE 'seller' END;

  FOR l IN
    SELECT al.*, p.delivery_address, p.delivery_province, p.contact_name, p.contact_phone, s.committed_offer_id
      FROM procurement.group_buy_award_line al
      JOIN procurement.group_buy_participant p ON p.participant_id = al.participant_id
      JOIN procurement.group_buy_award_seller s ON s.group_buy_id = al.group_buy_id AND s.seller_org_id = al.seller_org_id
     WHERE al.group_buy_id = p_group_buy_id AND al.decision = 'approved' AND s.status = 'accepted'
     ORDER BY al.quantity DESC
  LOOP
    v_split := l.product_unit_price IS NOT NULL;
    v_unit_price := CASE WHEN v_split THEN l.product_unit_price ELSE l.delivered_unit_price END;
    v_goods := CASE WHEN v_split THEN l.amount - l.transport_amount ELSE l.amount END;
    v_terms := CASE WHEN v_split
      THEN 'ราคาสินค้า ' || l.product_unit_price::text || ' บาท/หน่วย + ค่าขนส่งแยก ' || l.transport_unit_price::text || ' บาท/หน่วย (Mode A)'
      ELSE 'ราคาส่งถึงผู้ซื้อ' END
      || ' · ผู้ขายหลายราย คลัง ' || COALESCE(l.warehouse_name, '-') || ' จ.' || COALESCE(l.warehouse_province, '-');
    INSERT INTO contract.contract
      (contract_type, status, agreed_quantity, agreed_unit_price, quantity_unit, effective_date, terms_summary)
    VALUES
      (v_type, 'active', l.quantity, v_unit_price, l.quantity_unit, CURRENT_DATE,
       'สร้างอัตโนมัติจากการประมูลรวมออเดอร์ ' || p_group_buy_id::text || ' — ' || v_terms || ' (ผู้ซื้ออนุมัติแล้ว)')
    RETURNING contract_id INTO v_contract;
    INSERT INTO contract.contract_party (contract_id, party_role, party_type, party_id) VALUES
      (v_contract, 'buyer', 'organization', l.buyer_org_id),
      (v_contract, v_role, 'organization', l.seller_org_id);

    v_addr := concat_ws(' จ.', NULLIF(l.delivery_address, ''), NULLIF(l.delivery_province, ''));
    INSERT INTO procurement.purchase_order
      (po_number, contract_id, issued_by_subject_type, issued_by_subject_id, quantity, quantity_unit,
       unit_price, total_amount, delivery_location, status, notes, acknowledged_at)
    VALUES
      ('PO-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       v_contract, 'organization', l.buyer_org_id, l.quantity, l.quantity_unit, v_unit_price, l.amount,
       v_addr, 'acknowledged', 'ออกอัตโนมัติจากการประมูลรวมออเดอร์ (ผู้ขายหลายราย) — ' || v_terms, now())
    RETURNING po_id INTO v_po;

    INSERT INTO procurement.group_buy_delivery_note
      (delivery_note_no, group_buy_id, participant_id, buyer_org_id, seller_org_id, contract_id, po_id,
       product_description, quantity, quantity_unit, unit_price, amount,
       delivery_address, delivery_province, contact_name, contact_phone, transport_price,
       pricing_mode, transport_unit_charge, transport_charge)
    VALUES
      ('DN-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       p_group_buy_id, l.participant_id, l.buyer_org_id, l.seller_org_id, v_contract, v_po,
       v_gb.product_description, l.quantity, l.quantity_unit, v_unit_price, v_goods,
       l.delivery_address, l.delivery_province, l.contact_name, l.contact_phone,
       (SELECT price FROM procurement.transport_offer_line WHERE offer_id = l.committed_offer_id AND participant_id = l.participant_id),
       CASE WHEN v_split THEN 'split' ELSE 'delivered' END,
       CASE WHEN v_split THEN l.transport_unit_price END,
       CASE WHEN v_split THEN l.transport_amount END);
    n := n + 1;
  END LOOP;

  UPDATE procurement.rfq SET status = 'awarded', updated_at = now() WHERE rfq_id = v_gb.converted_rfq_id AND status = 'open';
  UPDATE procurement.group_buy_award
     SET status = 'confirmed', confirmed_at = now(), confirmed_by_org_id = p_org_id, updated_at = now()
   WHERE group_buy_id = p_group_buy_id;
  RETURN n;
END;
$$;

-- ============================================================
-- ฟังก์ชันเดิม + ส่งต่อไปฟังก์ชันหลายรายเมื่อ strategy = 'multi' (รอบแบบเดิมทำงานเหมือนเดิม)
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
  -- ผู้ขายหลายราย (grant_group_buy_multi_seller.sql)
  IF v_award.strategy = 'multi' THEN RETURN procurement.refresh_group_buy_award_multi(p_group_buy_id); END IF;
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


CREATE OR REPLACE FUNCTION procurement.seller_decide_group_buy_award(
  p_group_buy_id uuid, p_seller_org_id uuid, p_accept boolean, p_note text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_award procurement.group_buy_award%ROWTYPE;
BEGIN
  IF (SELECT strategy FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id) = 'multi' THEN
    RETURN procurement.seller_decide_group_buy_award_multi(p_group_buy_id, p_seller_org_id, p_accept, p_note);
  END IF;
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
  IF (SELECT strategy FROM procurement.group_buy_award WHERE group_buy_id = p_group_buy_id) = 'multi' THEN
    RETURN procurement.confirm_group_buy_award_multi(p_group_buy_id, p_org_id);
  END IF;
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


GRANT SELECT, INSERT, UPDATE ON procurement.group_buy_supply_offer TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.group_buy_supply_offer_line TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.group_buy_award TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.group_buy_award_line TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.group_buy_award_seller TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.refresh_group_buy_award_multi(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.seller_decide_group_buy_award_multi(uuid, uuid, boolean, text) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.confirm_group_buy_award_multi(uuid, uuid) TO agrolink_app;
