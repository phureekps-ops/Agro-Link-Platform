-- ============================================================
-- ประมูลรวมออเดอร์: ส่งถึงผู้ซื้อแต่ละราย + ประกาศล่วงหน้า + ผู้ขนส่งเสนอราคา — 2026-12
--
-- 1. ผู้ร่วมรอบแจ้ง "ที่อยู่จัดส่ง + ผู้ติดต่อ" ตอนเข้าร่วม → ผู้เข้าร่วมประมูล (ผู้ขาย) และผู้ขนส่ง
--    เห็นชื่อ ที่อยู่ จังหวัด และปริมาณของผู้ซื้อทุกราย · ราคาที่เสนอเป็น "ราคาส่งถึงผู้ซื้อ"
-- 2. ทีม AgroLink ตั้งวัน-เวลาเริ่มประมูลล่วงหน้าได้ (procurement.auction.starts_at มีอยู่แล้ว —
--    ระหว่างรอเริ่ม ประกาศมองเห็นได้แต่ยังเสนอราคาไม่ได้; ตรวจใน routes/procurement.js)
-- 3. award_mode = 'per_buyer' (รอบที่แปลงหลัง migration นี้): เมื่อปิดประมูลได้ผู้ชนะ ระบบแยกให้อัตโนมัติ
--    สัญญา + ใบสั่งซื้อ (PO) + ใบส่งสินค้า (delivery note) ต่อผู้ซื้อแต่ละราย ตามปริมาณที่แจ้งไว้
--    แต่ละสหกรณ์รับของ (GRN) / รับใบแจ้งหนี้ / จ่ายผู้ขายเองโดยตรง — ไม่ต้องแบ่งต้นทุนผ่านหัวขบวน
--    รอบเดิม (lead_settlement) ทำงานแบบเดิมทุกอย่าง
-- 4. ผู้ให้บริการขนส่งที่เป็นสมาชิก (ชั่วคราว: ผ่าน KYB + บทบาท Logistics ที่ยืนยันแล้ว —
--    procurement.is_transport_member()) เห็นประกาศและเสนอราคาค่าขนส่ง "ต่อปลายทาง";
--    ผู้ขายเลือกผู้ขนส่งไว้ล่วงหน้า และเมื่อชนะประมูลเรียกใช้บริการได้ทันที (transport_booking)
-- 5. เงื่อนไขการใช้ผู้ขนส่ง (2026-12-02):
--    - ค่าธรรมเนียมแพลตฟอร์มจากผู้ให้บริการขนส่ง 5% ของค่าขนส่งที่เรียกเก็บจากผู้ใช้บริการ
--      (บันทึกอัตราและยอดไว้ในแต่ละงาน transport_booking.platform_fee_percent/amount)
--    - ผู้ขายที่ชนะรับประกันเรียกใช้ผู้ขนส่งที่เลือกไว้ตอนปิดประมูล (group_buy.committed_offer_id)
--      ไม่น้อยกว่า 80% ของปริมาณที่ประมูลได้ (transport_min_share_percent) — ส่วนที่เหลือหารถเที่ยวเปล่า
--      หรือขนส่งเองได้ (บันทึกใน group_buy_delivery_note.transport_note) · ถ้าผู้ขนส่งปฏิเสธงาน เงื่อนไขนี้สิ้นผล
--
-- รันหลัง grant_group_buy.sql, grant_offline_payment.sql · รันซ้ำได้
-- ============================================================

-- 1. ที่อยู่จัดส่งของผู้ร่วมรอบ
ALTER TABLE procurement.group_buy_participant
  ADD COLUMN IF NOT EXISTS delivery_address  text,
  ADD COLUMN IF NOT EXISTS delivery_province text,
  ADD COLUMN IF NOT EXISTS contact_name      text,
  ADD COLUMN IF NOT EXISTS contact_phone     text;
DO $$ BEGIN
  ALTER TABLE procurement.group_buy_participant ADD CONSTRAINT gbp_delivery_address_len
    CHECK (delivery_address IS NULL OR char_length(delivery_address) BETWEEN 10 AND 500);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3. โหมดหลังประมูล
ALTER TABLE procurement.group_buy
  ADD COLUMN IF NOT EXISTS award_mode text NOT NULL DEFAULT 'lead_settlement',
  ADD COLUMN IF NOT EXISTS transport_min_share_percent numeric(5,2) NOT NULL DEFAULT 80;
DO $$ BEGIN
  ALTER TABLE procurement.group_buy ADD CONSTRAINT group_buy_award_mode_check
    CHECK (award_mode IN ('lead_settlement', 'per_buyer'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 4. ผู้ขนส่ง: ข้อเสนอค่าขนส่งต่อปลายทาง
CREATE TABLE IF NOT EXISTS procurement.transport_offer (
  offer_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id       uuid NOT NULL REFERENCES procurement.auction(auction_id) ON DELETE CASCADE,
  carrier_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  origin_province  text NOT NULL CHECK (char_length(origin_province) BETWEEN 2 AND 100),
  vehicle_type     text CHECK (vehicle_type IS NULL OR char_length(vehicle_type) <= 100),
  available_from   date,
  note             text CHECK (note IS NULL OR char_length(note) <= 1000),
  total_price      numeric(18,2) NOT NULL CHECK (total_price > 0),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_transport_offer_carrier UNIQUE (auction_id, carrier_org_id)
);

CREATE TABLE IF NOT EXISTS procurement.transport_offer_line (
  offer_id        uuid NOT NULL REFERENCES procurement.transport_offer(offer_id) ON DELETE CASCADE,
  participant_id  uuid NOT NULL REFERENCES procurement.group_buy_participant(participant_id),
  price           numeric(18,2) NOT NULL CHECK (price > 0),
  PRIMARY KEY (offer_id, participant_id)
);

-- ผู้ขายแต่ละรายเลือกผู้ขนส่งไว้ล่วงหน้า (เปลี่ยนได้จนปิดประมูล)
CREATE TABLE IF NOT EXISTS procurement.transport_selection (
  auction_id     uuid NOT NULL REFERENCES procurement.auction(auction_id) ON DELETE CASCADE,
  seller_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  offer_id       uuid NOT NULL REFERENCES procurement.transport_offer(offer_id),
  selected_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (auction_id, seller_org_id)
);

CREATE TABLE IF NOT EXISTS procurement.transport_booking (
  booking_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_buy_id    uuid NOT NULL REFERENCES procurement.group_buy(group_buy_id),
  offer_id        uuid NOT NULL REFERENCES procurement.transport_offer(offer_id),
  seller_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  total_price     numeric(18,2) NOT NULL,
  pickup_note     text CHECK (pickup_note IS NULL OR char_length(pickup_note) <= 1000),
  status          text NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested', 'accepted', 'declined', 'in_transit', 'delivered', 'cancelled')),
  status_note     text CHECK (status_note IS NULL OR char_length(status_note) <= 1000),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- งานหนึ่งรอบแบ่งได้หลายงาน (ผู้ขนส่งที่ตกลงไว้ ≥ 80% + ส่วนที่เหลือ) → ไม่จำกัด 1 งานต่อรอบ
DROP INDEX IF EXISTS procurement.transport_booking_open_uq;
ALTER TABLE procurement.transport_booking
  ADD COLUMN IF NOT EXISTS quantity             numeric(14,2),
  ADD COLUMN IF NOT EXISTS platform_fee_percent numeric(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS platform_fee_amount  numeric(18,2);
CREATE INDEX IF NOT EXISTS transport_booking_group_buy_idx ON procurement.transport_booking (group_buy_id, status);
CREATE INDEX IF NOT EXISTS transport_booking_carrier_idx ON procurement.transport_booking (carrier_org_id, status);

-- 3. ใบส่งสินค้า (1 ใบต่อผู้ซื้อ 1 ราย)
CREATE TABLE IF NOT EXISTS procurement.group_buy_delivery_note (
  delivery_note_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_note_no   text NOT NULL UNIQUE,
  group_buy_id       uuid NOT NULL REFERENCES procurement.group_buy(group_buy_id),
  participant_id     uuid NOT NULL REFERENCES procurement.group_buy_participant(participant_id),
  buyer_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  seller_org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  contract_id        uuid NOT NULL REFERENCES contract.contract(contract_id),
  po_id              uuid NOT NULL REFERENCES procurement.purchase_order(po_id),
  product_description text NOT NULL,
  quantity           numeric(14,2) NOT NULL CHECK (quantity > 0),
  quantity_unit      text,
  unit_price         numeric(18,2) NOT NULL,
  amount             numeric(18,2) NOT NULL,
  delivery_address   text,
  delivery_province  text,
  contact_name       text,
  contact_phone      text,
  booking_id         uuid REFERENCES procurement.transport_booking(booking_id),
  transport_price    numeric(18,2),
  transport_note     text CHECK (transport_note IS NULL OR char_length(transport_note) <= 500),
  status             text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'dispatched', 'delivered', 'cancelled')),
  issued_at          timestamptz NOT NULL DEFAULT now(),
  dispatched_at      timestamptz,
  delivered_at       timestamptz,
  CONSTRAINT uq_delivery_note_participant UNIQUE (group_buy_id, participant_id)
);
ALTER TABLE procurement.group_buy_delivery_note
  ADD COLUMN IF NOT EXISTS transport_note text CHECK (transport_note IS NULL OR char_length(transport_note) <= 500);
-- ผู้ขนส่งที่ผู้ชนะเลือกไว้ตอนปิดประมูล = ผู้ขนส่งที่ตกลงกันไว้ (ใช้ตรวจเงื่อนไข 80%)
ALTER TABLE procurement.group_buy
  ADD COLUMN IF NOT EXISTS committed_offer_id uuid REFERENCES procurement.transport_offer(offer_id);
CREATE INDEX IF NOT EXISTS gb_delivery_note_seller_idx ON procurement.group_buy_delivery_note (seller_org_id);
CREATE INDEX IF NOT EXISTS gb_delivery_note_buyer_idx ON procurement.group_buy_delivery_note (buyer_org_id);

-- ============================================================
-- สมาชิกผู้ให้บริการขนส่ง — ชั่วคราว: ผ่าน KYB + บทบาท Logistics ยืนยันแล้ว
-- (เมื่อมีระบบค่าสมาชิก ให้แก้เฉพาะฟังก์ชันนี้ให้ตรวจวันหมดอายุสมาชิกเพิ่ม)
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.is_transport_member(p_org_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.organization o
      JOIN identity.organization_role r ON r.org_id = o.org_id
     WHERE o.org_id = p_org_id AND o.kyb_status = 'Verified'
       AND r.role_type = 'Logistics' AND r.status = 'Verified'
  );
$$;

-- ============================================================
-- แยกผลประมูลรวมออเดอร์เป็นรายผู้ซื้อ — เรียกจาก closeAndAwardAuction() หลังได้ผู้ชนะ
-- (ไม่มีผลกับ RFQ ทั่วไป หรือรอบโหมด lead_settlement) · คืนจำนวนใบส่งสินค้าที่สร้าง
-- ============================================================
CREATE OR REPLACE FUNCTION procurement.split_group_buy_award(p_rfq_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_gb procurement.group_buy%ROWTYPE;
  v_main uuid;
  v_price numeric(18,2);
  v_unit text;
  v_type text;
  v_seller uuid;
  v_seller_role text;
  v_contract uuid;
  v_po uuid;
  v_addr text;
  v_offer uuid;
  p record;
  n integer := 0;
BEGIN
  SELECT * INTO v_gb FROM procurement.group_buy
   WHERE converted_rfq_id = p_rfq_id AND award_mode = 'per_buyer' FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM procurement.group_buy_delivery_note WHERE group_buy_id = v_gb.group_buy_id) THEN
    RETURN 0;
  END IF;

  SELECT contract_id INTO v_main FROM procurement.rfq WHERE rfq_id = p_rfq_id;
  IF v_main IS NULL THEN RETURN 0; END IF;
  SELECT agreed_unit_price, quantity_unit, contract_type INTO v_price, v_unit, v_type
    FROM contract.contract WHERE contract_id = v_main;
  SELECT party_id, party_role INTO v_seller, v_seller_role FROM contract.contract_party
   WHERE contract_id = v_main AND party_type = 'organization' AND party_role NOT IN ('farmer', 'buyer') LIMIT 1;

  FOR p IN
    SELECT * FROM procurement.group_buy_participant
     WHERE group_buy_id = v_gb.group_buy_id AND status = 'joined'
     ORDER BY requested_qty DESC, joined_at
  LOOP
    IF p.org_id = v_gb.lead_org_id THEN
      v_contract := v_main;
      UPDATE contract.contract
         SET agreed_quantity = p.requested_qty,
             terms_summary = COALESCE(terms_summary, '') || ' · ส่วนของสหกรณ์หัวขบวนในการประมูลรวมออเดอร์ (ราคาส่งถึงผู้ซื้อ)'
       WHERE contract_id = v_main;
    ELSE
      INSERT INTO contract.contract
        (contract_type, status, agreed_quantity, agreed_unit_price, quantity_unit, effective_date, terms_summary)
      VALUES
        (v_type, 'active', p.requested_qty, v_price, v_unit, CURRENT_DATE,
         'สร้างอัตโนมัติจากการประมูลรวมออเดอร์ ' || v_gb.group_buy_id::text || ' — ราคาส่งถึงผู้ซื้อ อ้างอิง procurement.rfq ' || p_rfq_id::text)
      RETURNING contract_id INTO v_contract;
      INSERT INTO contract.contract_party (contract_id, party_role, party_type, party_id) VALUES
        (v_contract, 'buyer', 'organization', p.org_id),
        (v_contract, v_seller_role, 'organization', v_seller);
    END IF;

    v_addr := concat_ws(' จ.', NULLIF(p.delivery_address, ''), NULLIF(p.delivery_province, ''));

    -- ผู้ขายผูกพันตั้งแต่เสนอราคาแล้ว → PO อยู่สถานะ "รับทราบแล้ว" รอส่งของ / ผู้ซื้อบันทึกรับของได้เลย
    INSERT INTO procurement.purchase_order
      (po_number, contract_id, issued_by_subject_type, issued_by_subject_id, quantity, quantity_unit,
       unit_price, total_amount, delivery_location, status, notes, acknowledged_at)
    VALUES
      ('PO-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       v_contract, 'organization', p.org_id, p.requested_qty, v_unit, v_price, round(p.requested_qty * v_price, 2),
       v_addr, 'acknowledged', 'ออกอัตโนมัติจากการประมูลรวมออเดอร์ — ราคาส่งถึงผู้ซื้อ', now())
    RETURNING po_id INTO v_po;

    INSERT INTO procurement.group_buy_delivery_note
      (delivery_note_no, group_buy_id, participant_id, buyer_org_id, seller_org_id, contract_id, po_id,
       product_description, quantity, quantity_unit, unit_price, amount,
       delivery_address, delivery_province, contact_name, contact_phone)
    VALUES
      ('DN-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       v_gb.group_buy_id, p.participant_id, p.org_id, v_seller, v_contract, v_po,
       v_gb.product_description, p.requested_qty, v_unit, v_price, round(p.requested_qty * v_price, 2),
       p.delivery_address, p.delivery_province, p.contact_name, p.contact_phone);
    n := n + 1;
  END LOOP;

  -- ผู้ชนะเลือกผู้ขนส่งไว้ล่วงหน้า → เป็นผู้ขนส่งที่ตกลงกันไว้ (เงื่อนไข ≥ 80%) และใส่ค่าขนส่งต่อปลายทาง
  -- ไว้ในใบส่งสินค้า (ยังไม่จองจนกว่าผู้ขายกดเรียกใช้)
  SELECT s.offer_id INTO v_offer
    FROM procurement.transport_selection s
    JOIN procurement.auction a ON a.auction_id = s.auction_id
    JOIN procurement.transport_offer o ON o.offer_id = s.offer_id AND o.status = 'active'
   WHERE a.rfq_id = p_rfq_id AND s.seller_org_id = v_seller;
  IF v_offer IS NOT NULL THEN
    UPDATE procurement.group_buy SET committed_offer_id = v_offer WHERE group_buy_id = v_gb.group_buy_id;
    UPDATE procurement.group_buy_delivery_note dn
       SET transport_price = l.price
      FROM procurement.transport_offer_line l
     WHERE l.offer_id = v_offer AND l.participant_id = dn.participant_id AND dn.group_buy_id = v_gb.group_buy_id;
  END IF;
  RETURN n;
END;
$$;

-- ใบส่งสินค้า → "ส่งถึงแล้ว" เมื่อผู้ซื้อบันทึกรับของ (GRN) · "ยกเลิก" เมื่อ PO ถูกยกเลิก
CREATE OR REPLACE FUNCTION procurement.trg_delivery_note_on_grn()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  UPDATE procurement.group_buy_delivery_note
     SET status = 'delivered', delivered_at = now()
   WHERE po_id = NEW.po_id AND status IN ('issued', 'dispatched');
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS delivery_note_on_grn ON procurement.goods_receipt;
CREATE TRIGGER delivery_note_on_grn AFTER INSERT ON procurement.goods_receipt
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_delivery_note_on_grn();

CREATE OR REPLACE FUNCTION procurement.trg_delivery_note_on_po_cancel()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    UPDATE procurement.group_buy_delivery_note SET status = 'cancelled'
     WHERE po_id = NEW.po_id AND status IN ('issued', 'dispatched');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS delivery_note_on_po_cancel ON procurement.purchase_order;
CREATE TRIGGER delivery_note_on_po_cancel AFTER UPDATE OF status ON procurement.purchase_order
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_delivery_note_on_po_cancel();

GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.transport_offer TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.transport_offer_line TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.transport_selection TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.transport_booking TO agrolink_app;
GRANT SELECT, UPDATE ON procurement.group_buy_delivery_note TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.is_transport_member(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.split_group_buy_award(uuid) TO agrolink_app;
