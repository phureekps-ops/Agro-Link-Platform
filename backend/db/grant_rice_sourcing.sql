-- ============================================================
-- หยงดิจิทัล (H1–H2) — 2026-12 : รวบรวมข้าวสารจากหลายโรงสีส่งผู้ส่งออก
--   AgroLink ไม่ได้เป็นหยงเอง — หยงตัวจริงเป็นสมาชิก (เก็บค่าสมาชิก) ใช้ระบบเปิดและดูแลรอบ
--   1. บทบาทใหม่ 'RiceBroker' (หยง) · โรงสีใช้บทบาท 'Mill' เดิม · ผู้ส่งออกใช้บทบาท 'Buyer'
--   2. ค่าสมาชิกหยง (procurement.broker_membership) — ทีมงานบันทึกหลังรับชำระนอกระบบ
--   3. รอบจัดหา (sourcing_round): หยงเปิดรอบระบุผู้ส่งออก → ผู้ส่งออกตอบรับ + เลือกจุดรับข้าว → เปิดให้โรงสีเสนอ
--      → ปิดตามเวลา (งานตั้งเวลา) → ระบบเสนอผลจัดสรร → ผู้ส่งออกปรับ/ยืนยัน → โรงสียืนยันปริมาณ
--      (ปฏิเสธ/หมดเวลา = ระบบเลื่อนรายถัดไปขึ้นมาแทน) → ออกสัญญา + ใบสั่งซื้อรายโรงสี
--   4. ข้อเสนอโรงสี (sourcing_offer): ราคาหน้าโรงสี (หรือราคาส่งถึง) ปริมาณสูงสุด/ขั้นต่ำ ต้นทาง
--   5. ค่าขนส่งต่อต้นทาง (sourcing_transport_quote): ผู้ขนส่งสมาชิกเสนอบาท/ตัน จากโรงสีถึงจุดรับข้าวผู้ส่งออก
--   6. ผลจัดสรร (sourcing_allocation): ต้นทุนถึงโกดัง = ราคาหน้าโรงสี + ค่าขนส่งต่ำสุดของต้นทางนั้น
--   ค่านายหน้าของหยงเก็บจากโรงสี (ตั้งในรอบ) — ไม่แสดงให้ผู้ส่งออกเห็น
--   7. รอบเพิ่ม: โรงสียืนยันไม่ครบ → ผู้ส่งออกเปิดรอบเพิ่มเฉพาะส่วนที่ขาด (หยงเดิม เงื่อนไขเดิม เปิดรับข้อเสนอทันที)
-- รันหลัง grant_group_buy_shipment.sql · รันซ้ำได้
-- ============================================================

-- 1. บทบาทหยง (ต่อท้ายรายการเดิมโดยไม่แตะค่าอื่น)
DO $$
DECLARE d text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'organization_org_type_check' AND conrelid = 'identity.organization'::regclass;
  IF d IS NOT NULL AND position('RiceBroker' IN d) = 0 THEN
    EXECUTE 'ALTER TABLE identity.organization DROP CONSTRAINT organization_org_type_check';
    EXECUTE 'ALTER TABLE identity.organization ADD CONSTRAINT organization_org_type_check '
      || replace(d, 'ARRAY[', 'ARRAY[''RiceBroker''::text, ');
  END IF;
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'organization_role_role_type_check' AND conrelid = 'identity.organization_role'::regclass;
  IF d IS NOT NULL AND position('RiceBroker' IN d) = 0 THEN
    EXECUTE 'ALTER TABLE identity.organization_role DROP CONSTRAINT organization_role_role_type_check';
    EXECUTE 'ALTER TABLE identity.organization_role ADD CONSTRAINT organization_role_role_type_check '
      || replace(d, 'ARRAY[', 'ARRAY[''RiceBroker''::text, ');
  END IF;
END $$;

-- 2. ค่าสมาชิกหยง
CREATE TABLE IF NOT EXISTS procurement.broker_membership (
  org_id       uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  monthly_fee  numeric(12,2) NOT NULL DEFAULT 0 CHECK (monthly_fee >= 0),
  paid_until   date,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- 3. รอบจัดหา
CREATE TABLE IF NOT EXISTS procurement.sourcing_round (
  round_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_no            text NOT NULL UNIQUE,
  broker_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  exporter_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  spec_id             uuid REFERENCES procurement.product_spec(spec_id),
  product_description text NOT NULL CHECK (char_length(product_description) BETWEEN 2 AND 300),
  quantity            numeric(14,2) NOT NULL CHECK (quantity > 0),
  quantity_unit       text NOT NULL DEFAULT 'ตัน',
  delivery_from       date NOT NULL,
  delivery_to         date NOT NULL,
  vessel_note         text CHECK (vessel_note IS NULL OR char_length(vessel_note) <= 500),
  packaging           text CHECK (packaging IS NULL OR char_length(packaging) <= 300),
  payment_terms       text CHECK (payment_terms IS NULL OR char_length(payment_terms) <= 500),
  deduction_terms     text CHECK (deduction_terms IS NULL OR char_length(deduction_terms) <= 1000),
  -- ค่านายหน้าของหยง เก็บจากโรงสี (ไม่แสดงให้ผู้ส่งออก)
  commission_type     text NOT NULL DEFAULT 'per_ton' CHECK (commission_type IN ('per_ton', 'percent')),
  commission_value    numeric(12,2) NOT NULL DEFAULT 0 CHECK (commission_value >= 0),
  min_lot             numeric(14,2) NOT NULL DEFAULT 0 CHECK (min_lot >= 0),
  max_mills           integer CHECK (max_mills IS NULL OR max_mills BETWEEN 1 AND 100),
  max_share_percent   numeric(5,2) CHECK (max_share_percent IS NULL OR (max_share_percent > 0 AND max_share_percent <= 100)),
  duration_minutes    integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 43200),
  mill_confirm_hours  integer NOT NULL DEFAULT 24 CHECK (mill_confirm_hours BETWEEN 1 AND 336),
  receiving_point_id  uuid REFERENCES procurement.receiving_point(point_id),
  receiving_snapshot  jsonb,
  delivery_address    text,
  delivery_province   text,
  status              text NOT NULL DEFAULT 'pending_exporter'
                      CHECK (status IN ('pending_exporter', 'open', 'allocating', 'awaiting_mills', 'completed', 'cancelled')),
  starts_at           timestamptz,
  closes_at           timestamptz,
  exporter_accepted_at timestamptz,
  allocation_proposed_at timestamptz,
  exporter_confirmed_at timestamptz,
  completed_at        timestamptz,
  cancelled_at        timestamptz,
  cancel_reason       text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sourcing_round_delivery_window CHECK (delivery_from <= delivery_to),
  CONSTRAINT sourcing_round_times CHECK (closes_at IS NULL OR starts_at IS NULL OR closes_at > starts_at),
  CONSTRAINT sourcing_round_parties CHECK (broker_org_id <> exporter_org_id)
);
CREATE INDEX IF NOT EXISTS sourcing_round_status_idx ON procurement.sourcing_round (status, closes_at);
CREATE INDEX IF NOT EXISTS sourcing_round_broker_idx ON procurement.sourcing_round (broker_org_id);
CREATE INDEX IF NOT EXISTS sourcing_round_exporter_idx ON procurement.sourcing_round (exporter_org_id);
-- รอบเพิ่มสำหรับส่วนที่ขาด (เพิ่ม 2026-12-04): ผู้ส่งออกเปิดต่อจากรอบที่โรงสียืนยันไม่ครบ — หยงเดิม เงื่อนไขเดิม
-- รอบหนึ่งมีรอบเพิ่มที่ยังไม่ยกเลิกได้ครั้งละ 1 รอบ (รอบเพิ่มที่ขาดอีกเปิดต่อจากรอบเพิ่มนั้นได้)
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS parent_round_id uuid REFERENCES procurement.sourcing_round(round_id);
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS opened_by text NOT NULL DEFAULT 'broker';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_opened_by_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_opened_by_check CHECK (opened_by IN ('broker', 'exporter'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS sourcing_round_one_follow_up ON procurement.sourcing_round (parent_round_id)
  WHERE parent_round_id IS NOT NULL AND status <> 'cancelled';

-- 4. ข้อเสนอโรงสี
CREATE TABLE IF NOT EXISTS procurement.sourcing_offer (
  offer_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id        uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  mill_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  price_basis     text NOT NULL DEFAULT 'ex_mill' CHECK (price_basis IN ('ex_mill', 'delivered')),
  unit_price      numeric(18,2) NOT NULL CHECK (unit_price > 0),
  max_qty         numeric(14,2) NOT NULL CHECK (max_qty > 0),
  min_qty         numeric(14,2) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  origin_address  text NOT NULL CHECK (char_length(origin_address) BETWEEN 5 AND 500),
  origin_province text NOT NULL CHECK (char_length(origin_province) BETWEEN 2 AND 100),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sourcing_offer_min_max CHECK (min_qty <= max_qty),
  CONSTRAINT sourcing_offer_round_mill UNIQUE (round_id, mill_org_id)
);

-- 5. ค่าขนส่งต่อต้นทาง (บาท/ตัน)
CREATE TABLE IF NOT EXISTS procurement.sourcing_transport_quote (
  quote_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id        uuid NOT NULL REFERENCES procurement.sourcing_offer(offer_id),
  carrier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  price_per_unit  numeric(18,2) NOT NULL CHECK (price_per_unit > 0),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sourcing_quote_offer_carrier UNIQUE (offer_id, carrier_org_id)
);

-- 6. ผลจัดสรร
CREATE TABLE IF NOT EXISTS procurement.sourcing_allocation (
  allocation_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id          uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  offer_id          uuid NOT NULL REFERENCES procurement.sourcing_offer(offer_id),
  mill_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  quantity          numeric(14,2) NOT NULL CHECK (quantity > 0),
  price_basis       text NOT NULL,
  unit_price        numeric(18,2) NOT NULL,
  transport_per_unit numeric(18,2),
  transport_quote_id uuid REFERENCES procurement.sourcing_transport_quote(quote_id),
  landed_per_unit   numeric(18,2) NOT NULL,
  source            text NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual', 'backfill')),
  state             text NOT NULL DEFAULT 'proposed'
                    CHECK (state IN ('proposed', 'pending_mill', 'accepted', 'declined', 'expired')),
  mill_deadline     timestamptz,
  mill_decided_at   timestamptz,
  decision_note     text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  contract_id       uuid REFERENCES contract.contract(contract_id),
  po_id             uuid REFERENCES procurement.purchase_order(po_id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sourcing_allocation_round_idx ON procurement.sourcing_allocation (round_id, state);
CREATE INDEX IF NOT EXISTS sourcing_allocation_mill_idx ON procurement.sourcing_allocation (mill_org_id, state);

-- 7. ออกสัญญา + ใบสั่งซื้อรายโรงสี (ผลจัดสรรที่โรงสียืนยันแล้ว) — ผู้ซื้อ = ผู้ส่งออก ผู้ขาย = โรงสี
--    ราคาในสัญญา = ราคาที่โรงสีเสนอ (หน้าโรงสี หรือส่งถึง) · ค่าขนส่งจ้างแยกกับผู้ขนส่ง
CREATE OR REPLACE FUNCTION procurement.issue_sourcing_documents(p_round_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_r procurement.sourcing_round%ROWTYPE;
  v_contract uuid;
  v_po uuid;
  a record;
  n integer := 0;
BEGIN
  SELECT * INTO v_r FROM procurement.sourcing_round WHERE round_id = p_round_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ไม่พบรอบจัดหา'; END IF;
  FOR a IN
    SELECT * FROM procurement.sourcing_allocation
     WHERE round_id = p_round_id AND state = 'accepted' AND contract_id IS NULL
     ORDER BY landed_per_unit, created_at FOR UPDATE
  LOOP
    INSERT INTO contract.contract
      (contract_type, status, agreed_quantity, agreed_unit_price, quantity_unit, effective_date, terms_summary)
    VALUES
      ('forward_purchase', 'active', a.quantity, a.unit_price, v_r.quantity_unit, CURRENT_DATE,
       'รอบจัดหาข้าว ' || v_r.round_no || ' — ' || v_r.product_description
       || CASE WHEN a.price_basis = 'delivered' THEN ' · ราคาส่งถึงจุดรับข้าวผู้ส่งออก' ELSE ' · ราคาหน้าโรงสี (ค่าขนส่งจ้างแยก)' END
       || ' · ส่งมอบ ' || to_char(v_r.delivery_from, 'YYYY-MM-DD') || ' ถึง ' || to_char(v_r.delivery_to, 'YYYY-MM-DD'))
    RETURNING contract_id INTO v_contract;
    INSERT INTO contract.contract_party (contract_id, party_role, party_type, party_id) VALUES
      (v_contract, 'buyer', 'organization', v_r.exporter_org_id),
      (v_contract, 'seller', 'organization', a.mill_org_id);
    INSERT INTO procurement.purchase_order
      (po_number, contract_id, issued_by_subject_type, issued_by_subject_id, quantity, quantity_unit,
       unit_price, total_amount, delivery_location, status, notes, acknowledged_at)
    VALUES
      ('PO-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
       v_contract, 'organization', v_r.exporter_org_id, a.quantity, v_r.quantity_unit, a.unit_price,
       round(a.quantity * a.unit_price, 2),
       concat_ws(' จ.', NULLIF(v_r.delivery_address, ''), NULLIF(v_r.delivery_province, '')),
       'acknowledged', 'ออกอัตโนมัติจากรอบจัดหาข้าว ' || v_r.round_no || ' (โรงสียืนยันปริมาณแล้ว)', now())
    RETURNING po_id INTO v_po;
    UPDATE procurement.sourcing_allocation SET contract_id = v_contract, po_id = v_po WHERE allocation_id = a.allocation_id;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

-- 8. ตัวอย่างสเปกข้าวสาร (ร่าง) — มีแต่ชื่อคุณสมบัติ ต้องกรอกเกณฑ์จากมาตรฐานสินค้าข้าวไทยก่อนเปิดใช้
INSERT INTO procurement.product_spec (spec_code, version, name, category, unit, standard_reference, description, parameters)
VALUES
  ('RICE-HOMMALI-100', 1, 'ข้าวหอมมะลิไทย 100% (ร่าง)', 'processed_good', 'ตัน',
   'มาตรฐานสินค้าข้าวไทย — กรอกเกณฑ์จากประกาศทางการก่อนเปิดใช้',
   'ร่างโดยระบบ: มีเฉพาะชื่อคุณสมบัติ ยังไม่มีค่าเกณฑ์ · ความบริสุทธิ์ข้าวหอมมะลิต้องใช้ผลห้องปฏิบัติการ',
   '[{"key":"WHOLE","name":"ข้าวเต็มเมล็ด/ต้นข้าว","unit":"%","min":null,"max":null,"required":true},
     {"key":"BROKEN","name":"ข้าวหัก","unit":"%","min":null,"max":null,"required":true},
     {"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},
     {"key":"YELLOW","name":"เมล็ดเหลือง","unit":"%","min":null,"max":null,"required":true},
     {"key":"DAMAGED","name":"เมล็ดเสีย/เมล็ดแดง","unit":"%","min":null,"max":null,"required":true},
     {"key":"CHALKY","name":"เมล็ดท้องไข่","unit":"%","min":null,"max":null,"required":true},
     {"key":"PURITY","name":"ความบริสุทธิ์ข้าวหอมมะลิ","unit":"%","min":null,"max":null,"required":true}]'),
  ('RICE-WHITE-5', 1, 'ข้าวขาว 5% (ร่าง)', 'processed_good', 'ตัน',
   'มาตรฐานสินค้าข้าวไทย — กรอกเกณฑ์จากประกาศทางการก่อนเปิดใช้',
   'ร่างโดยระบบ: มีเฉพาะชื่อคุณสมบัติ ยังไม่มีค่าเกณฑ์',
   '[{"key":"WHOLE","name":"ข้าวเต็มเมล็ด/ต้นข้าว","unit":"%","min":null,"max":null,"required":true},
     {"key":"BROKEN","name":"ข้าวหัก","unit":"%","min":null,"max":null,"required":true},
     {"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},
     {"key":"YELLOW","name":"เมล็ดเหลือง","unit":"%","min":null,"max":null,"required":true},
     {"key":"DAMAGED","name":"เมล็ดเสีย/เมล็ดแดง","unit":"%","min":null,"max":null,"required":true},
     {"key":"CHALKY","name":"เมล็ดท้องไข่","unit":"%","min":null,"max":null,"required":true}]')
ON CONFLICT (spec_code, version) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON procurement.broker_membership TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.sourcing_round TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.sourcing_offer TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.sourcing_transport_quote TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.sourcing_allocation TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.issue_sourcing_documents(uuid) TO agrolink_app;
