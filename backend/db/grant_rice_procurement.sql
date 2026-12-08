-- ============================================================
-- ระบบรวบรวมข้าว ระยะ 1 (Rice Procurement) — 2026-12 : ต่อยอดจากหยงดิจิทัล (grant_rice_sourcing.sql)
--   ตามเอกสาร "ออกแบบระบบรวบรวมข้าวให้ทั้งผู้ส่งออกและผู้ซื้อในประเทศ" + "รวมระบบ Logistics"
--   1. ผู้ซื้อเปิดความต้องการซื้อเองได้ (Purchase Requirement) — หยงยังเปิดรอบแทนได้เหมือนเดิม (broker_org_id ว่างได้)
--      ประเภทผู้ซื้อ: ส่งออก / ในประเทศ · ข้าวสาร/ข้าวเปลือก · ชนิดข้าว · พันธุ์ · ราคาเป้าหมาย (ผู้ขายไม่เห็น)
--      สัญญาครั้งเดียว (spot) หรือสัญญาต่อเนื่อง (standing) พร้อมงวดส่งมอบ
--   2. ผู้ขายไม่จำกัดแค่โรงสี: โรงสี (Mill) · สหกรณ์ (Cooperative) · ผู้รวบรวม/ลานรับซื้อ (RiceCollector — บทบาทใหม่)
--      ผู้ซื้อเลือกได้ว่ารับข้อเสนอจากผู้ขายประเภทใด (supplier_types)
--   3. สต็อกข้าวรายล็อตของผู้ขาย (rice_lot): Free Stock = คงเหลือ − จอง − ระงับ · ห้ามเสนอขายเกิน Free Stock
--      จองสต็อกแบบ atomic เมื่อผู้ขายยืนยันปริมาณ · ทุกการเปลี่ยนยอดบันทึกเป็นรายการเคลื่อนไหว (ไม่เขียนทับ)
--      สต็อก "แจ้งเอง" กับ "ตรวจแล้ว" (ทีมงาน AgroLink ยืนยัน) แยกกัน · ล็อตไม่ผ่านคุณภาพเสนอขายไม่ได้
--   4. วิธีจัดสรร: 'landed_cost' (เดิม — ต้นทุนถึงโกดังต่ำสุด) หรือ 'score' (คะแนนจับคู่
--      S = 0.30 คุณภาพ + 0.25 ราคา + 0.15 ค่าขนส่ง + 0.15 ความพร้อมปริมาณ + 0.15 ประวัติส่งมอบ)
--   5. ติดตามการส่งมอบรายใบสั่งซื้อ: ผู้ขายบันทึกการส่งแต่ละเที่ยว (ส่งบางส่วนได้) → ผู้ซื้อยืนยันรับ/โต้แย้ง
--      ส่งรวมเกินปริมาณในใบสั่งซื้อไม่ได้ · บันทึกแล้วแก้ไม่ได้ (โต้แย้งแทน)
--   6. ช่อง "ต้องการสินเชื่อเพื่อรับซื้อ" (finance_required) — เชื่อมระบบสินเชื่อในระยะ 3
--   คอลัมน์ mill_org_id ในตารางเดิมหมายถึง "ผู้ขาย" (โรงสี/สหกรณ์/ผู้รวบรวม) ตั้งแต่ไฟล์นี้
-- รันหลัง grant_rice_sourcing.sql · รันซ้ำได้
-- ============================================================

-- 1. บทบาทผู้รวบรวม/ลานรับซื้อข้าว
DO $$
DECLARE d text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'organization_org_type_check' AND conrelid = 'identity.organization'::regclass;
  IF d IS NOT NULL AND position('RiceCollector' IN d) = 0 THEN
    EXECUTE 'ALTER TABLE identity.organization DROP CONSTRAINT organization_org_type_check';
    EXECUTE 'ALTER TABLE identity.organization ADD CONSTRAINT organization_org_type_check '
      || replace(d, 'ARRAY[', 'ARRAY[''RiceCollector''::text, ');
  END IF;
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'organization_role_role_type_check' AND conrelid = 'identity.organization_role'::regclass;
  IF d IS NOT NULL AND position('RiceCollector' IN d) = 0 THEN
    EXECUTE 'ALTER TABLE identity.organization_role DROP CONSTRAINT organization_role_role_type_check';
    EXECUTE 'ALTER TABLE identity.organization_role ADD CONSTRAINT organization_role_role_type_check '
      || replace(d, 'ARRAY[', 'ARRAY[''RiceCollector''::text, ');
  END IF;
END $$;

-- 2. ความต้องการซื้อ = รอบจัดหาเดิม + ข้อมูลผู้ซื้อ
ALTER TABLE procurement.sourcing_round ALTER COLUMN broker_org_id DROP NOT NULL;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS buyer_type text NOT NULL DEFAULT 'export';
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS product_form text NOT NULL DEFAULT 'milled';
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS rice_type text;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS variety text;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS target_price numeric(18,2);
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS price_basis_pref text;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS supplier_types text[] NOT NULL DEFAULT ARRAY['Mill']::text[];
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS allocation_method text NOT NULL DEFAULT 'landed_cost';
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS contract_kind text NOT NULL DEFAULT 'spot';
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS finance_required boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS notes text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_buyer_type_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_buyer_type_check CHECK (buyer_type IN ('export', 'domestic'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_product_form_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_product_form_check CHECK (product_form IN ('milled', 'paddy'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_rice_type_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_rice_type_check CHECK (rice_type IS NULL OR rice_type IN
      ('hom_mali', 'pathum_thani', 'white', 'glutinous', 'parboiled', 'brown', 'colored', 'other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_variety_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_variety_check CHECK (variety IS NULL OR char_length(variety) <= 120);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_target_price_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_target_price_check CHECK (target_price IS NULL OR target_price > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_price_basis_pref_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_price_basis_pref_check CHECK (price_basis_pref IS NULL OR price_basis_pref IN ('ex_mill', 'delivered'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_supplier_types_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_supplier_types_check
      CHECK (cardinality(supplier_types) >= 1 AND supplier_types <@ ARRAY['Mill', 'Cooperative', 'RiceCollector']::text[]);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_allocation_method_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_allocation_method_check CHECK (allocation_method IN ('landed_cost', 'score'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_contract_kind_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_contract_kind_check CHECK (contract_kind IN ('spot', 'standing'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_notes_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_notes_check CHECK (notes IS NULL OR char_length(notes) <= 1000);
  END IF;
  -- ผู้เปิด: หยง (ต้องมี broker) · ผู้ส่งออก/ผู้ซื้อเปิดรอบเพิ่ม ('exporter') · ผู้ซื้อเปิดความต้องการเอง ('buyer')
  ALTER TABLE procurement.sourcing_round DROP CONSTRAINT IF EXISTS sourcing_round_opened_by_check;
  ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_opened_by_check CHECK (opened_by IN ('broker', 'exporter', 'buyer'));
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_broker_present') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_broker_present CHECK (opened_by <> 'broker' OR broker_org_id IS NOT NULL);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS sourcing_round_open_types_idx ON procurement.sourcing_round USING gin (supplier_types) WHERE status = 'open';

-- 2b. งวดส่งมอบ (สัญญาต่อเนื่อง หรือแบ่งรับหลายครั้ง)
CREATE TABLE IF NOT EXISTS procurement.sourcing_schedule (
  line_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id   uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  due_date   date NOT NULL,
  quantity   numeric(14,2) NOT NULL CHECK (quantity > 0),
  note       text CHECK (note IS NULL OR char_length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sourcing_schedule_round_date UNIQUE (round_id, due_date)
);

-- 3. สต็อกข้าวรายล็อตของผู้ขาย
CREATE SEQUENCE IF NOT EXISTS procurement.rice_lot_seq;
CREATE TABLE IF NOT EXISTS procurement.rice_lot (
  lot_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_no            text NOT NULL UNIQUE,
  supplier_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  product_form      text NOT NULL CHECK (product_form IN ('milled', 'paddy')),
  rice_type         text NOT NULL CHECK (rice_type IN ('hom_mali', 'pathum_thani', 'white', 'glutinous', 'parboiled', 'brown', 'colored', 'other')),
  variety           text CHECK (variety IS NULL OR char_length(variety) <= 120),
  harvest_season    text CHECK (harvest_season IS NULL OR char_length(harvest_season) <= 20),
  warehouse_name    text NOT NULL CHECK (char_length(warehouse_name) BETWEEN 2 AND 200),
  warehouse_address text NOT NULL CHECK (char_length(warehouse_address) BETWEEN 5 AND 500),
  province          text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 100),
  quantity_unit     text NOT NULL DEFAULT 'ตัน',
  on_hand           numeric(14,2) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved          numeric(14,2) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  blocked           numeric(14,2) NOT NULL DEFAULT 0 CHECK (blocked >= 0),
  moisture_percent  numeric(5,2) CHECK (moisture_percent IS NULL OR (moisture_percent >= 0 AND moisture_percent <= 40)),
  quality           jsonb NOT NULL DEFAULT '{}'::jsonb,
  quality_status    text NOT NULL DEFAULT 'pending' CHECK (quality_status IN ('pending', 'passed', 'failed')),
  verification      text NOT NULL DEFAULT 'self_declared' CHECK (verification IN ('self_declared', 'verified')),
  verified_at       timestamptz,
  verified_note     text CHECK (verified_note IS NULL OR char_length(verified_note) <= 500),
  asking_price      numeric(18,2) CHECK (asking_price IS NULL OR asking_price > 0),
  available_from    date,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  note              text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rice_lot_free_stock CHECK (reserved + blocked <= on_hand)
);
CREATE INDEX IF NOT EXISTS rice_lot_supplier_idx ON procurement.rice_lot (supplier_org_id, status);

CREATE TABLE IF NOT EXISTS procurement.rice_lot_movement (
  movement_id   bigserial PRIMARY KEY,
  lot_id        uuid NOT NULL REFERENCES procurement.rice_lot(lot_id),
  kind          text NOT NULL CHECK (kind IN ('open', 'adjust', 'block', 'unblock', 'reserve', 'release', 'ship', 'verify', 'close')),
  qty_delta     numeric(14,2) NOT NULL DEFAULT 0,
  on_hand_after numeric(14,2) NOT NULL,
  reserved_after numeric(14,2) NOT NULL,
  blocked_after numeric(14,2) NOT NULL,
  ref_type      text,
  ref_id        uuid,
  reason        text CHECK (reason IS NULL OR char_length(reason) <= 500),
  actor_type    text NOT NULL,
  actor_id      uuid,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rice_lot_movement_lot_idx ON procurement.rice_lot_movement (lot_id, at);

-- 4. ข้อเสนอ/ผลจัดสรร: ล็อตที่เสนอ ประเภทผู้ขาย คะแนนจับคู่ ปริมาณที่จองจากล็อต
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS lot_id uuid REFERENCES procurement.rice_lot(lot_id);
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS supplier_type text NOT NULL DEFAULT 'Mill';
ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS score numeric(6,2);
ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS score_detail jsonb;
ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS lot_id uuid REFERENCES procurement.rice_lot(lot_id);
ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS lot_reserved numeric(14,2) NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_offer_supplier_type_check') THEN
    ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_supplier_type_check CHECK (supplier_type IN ('Mill', 'Cooperative', 'RiceCollector'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_allocation_lot_reserved_check') THEN
    ALTER TABLE procurement.sourcing_allocation ADD CONSTRAINT sourcing_allocation_lot_reserved_check CHECK (lot_reserved >= 0 AND lot_reserved <= quantity);
  END IF;
END $$;

-- 5. การส่งมอบรายเที่ยว (ระยะ 1: ผู้ขายบันทึก → ผู้ซื้อยืนยัน/โต้แย้ง · ใบชั่ง/e-POD เต็มรูปแบบในระยะ 2)
CREATE TABLE IF NOT EXISTS procurement.sourcing_delivery (
  delivery_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id   uuid NOT NULL REFERENCES procurement.sourcing_allocation(allocation_id),
  round_id        uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  delivered_on    date NOT NULL,
  quantity        numeric(14,2) NOT NULL CHECK (quantity > 0),
  ticket_ref      text CHECK (ticket_ref IS NULL OR char_length(ticket_ref) <= 100),
  vehicle_plate   text CHECK (vehicle_plate IS NULL OR char_length(vehicle_plate) <= 40),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'confirmed', 'disputed')),
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  buyer_decided_at timestamptz,
  buyer_note      text CHECK (buyer_note IS NULL OR char_length(buyer_note) <= 500)
);
CREATE INDEX IF NOT EXISTS sourcing_delivery_alloc_idx ON procurement.sourcing_delivery (allocation_id, status);
CREATE INDEX IF NOT EXISTS sourcing_delivery_round_idx ON procurement.sourcing_delivery (round_id);

-- 6. ประวัติส่งมอบของผู้ขาย (ใช้คำนวณคะแนน R) — นับจากผลจัดสรรที่โรงสี/ผู้ขายตัดสินแล้ว
CREATE OR REPLACE VIEW procurement.rice_supplier_record AS
SELECT mill_org_id AS supplier_org_id,
       count(*) FILTER (WHERE state = 'accepted')::int AS accepted,
       count(*) FILTER (WHERE state = 'declined')::int AS declined,
       count(*) FILTER (WHERE state = 'expired')::int AS expired
  FROM procurement.sourcing_allocation
 WHERE state IN ('accepted', 'declined', 'expired')
 GROUP BY mill_org_id;

GRANT SELECT, INSERT, UPDATE, DELETE ON procurement.sourcing_schedule TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.rice_lot TO agrolink_app;
GRANT SELECT, INSERT ON procurement.rice_lot_movement TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.rice_lot_movement_movement_id_seq TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.rice_lot_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.sourcing_delivery TO agrolink_app;
GRANT SELECT ON procurement.rice_supplier_record TO agrolink_app;
