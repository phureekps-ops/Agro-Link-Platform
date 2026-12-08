-- ============================================================
-- ระบบจัดซื้อวัตถุดิบอาหารสัตว์ ระยะ F2 (Procurement) — 2026-12 : ใช้ engine ความต้องการซื้อ/ข้อเสนอ/จัดสรร/ใบสั่งซื้อเดิมของข้าว
--   1. ความต้องการซื้อ (sourcing_round) รองรับทุกสินค้า: สินค้า · เกรด · ข้อกำหนดคุณภาพเฉพาะผู้ซื้อ (จากแม่แบบของสินค้า)
--      · หน่วย/ปริมาณต้นฉบับ (ระบบเก็บปริมาณเป็นตัน) · อ้างพยากรณ์ที่เผยแพร่ (forecast_id)
--   2. วิธีจัดซื้อ 4 แบบ: open (เปิดทั่วไปตามประเภทผู้ขาย) · invited (เชิญเฉพาะราย) · reverse_auction (ประมูลลดราคา)
--      · direct (ซื้อตรงจากสินค้าที่ผู้ขายประกาศ — ผู้ขายยืนยันก่อนออกใบสั่งซื้อ)
--   3. ประเมินเทคนิคก่อนราคา: ผู้ซื้อตัดสิน ผ่าน/ไม่ผ่าน ต่อข้อเสนอ · ไม่ผ่าน = ไม่จัดสรรแม้ราคาต่ำสุด ·
--      ถ้าเปิด technical_eval ข้อเสนอที่ยังไม่ประเมินจะไม่ถูกจัดสรร
--   4. ประวัติการเสนอราคาทุกครั้ง (sourcing_offer_bid) — บันทึกเวลาส่งราคา ตรวจย้อนหลังได้
--   5. ประมูลลดราคา: ราคาใหม่ต้องต่ำกว่าราคาเดิมของตนอย่างน้อย auction_min_decrement ·
--      เสนอในช่วง auction_extend_minutes ก่อนปิด = ขยายเวลาปิดออกไปอีกเท่านั้น (กติกาประกาศไว้ตั้งแต่เปิดรอบ)
-- รันหลัง grant_feed_procurement_f1.sql · รันซ้ำได้
-- ============================================================

-- 1. ความต้องการซื้อหลายสินค้า
ALTER TABLE procurement.sourcing_round ALTER COLUMN product_form DROP NOT NULL;   -- ข้าวเท่านั้นที่ใช้ ข้าวสาร/ข้าวเปลือก
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS commodity_id uuid REFERENCES procurement.commodity(commodity_id);
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS grade text;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS original_unit text;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS original_quantity numeric(16,3);
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS procurement_method text NOT NULL DEFAULT 'open';
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS quality_requirements jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS technical_eval boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS auction_min_decrement numeric(18,2);
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS auction_extend_minutes integer;
ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS forecast_id uuid REFERENCES procurement.demand_forecast(forecast_id);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_procurement_method_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_procurement_method_check
      CHECK (procurement_method IN ('open', 'invited', 'reverse_auction', 'direct'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_grade_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_grade_check CHECK (grade IS NULL OR char_length(grade) <= 80);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_quality_requirements_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_quality_requirements_check CHECK (jsonb_typeof(quality_requirements) = 'array');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_round_auction_check') THEN
    ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_auction_check CHECK (
      procurement_method <> 'reverse_auction'
      OR (auction_min_decrement > 0 AND auction_extend_minutes BETWEEN 1 AND 60));
  END IF;
END $$;
-- รอบเดิมทั้งหมดเป็นข้าว
UPDATE procurement.sourcing_round SET commodity_id = (SELECT commodity_id FROM procurement.commodity WHERE code = 'RICE')
 WHERE commodity_id IS NULL;
CREATE INDEX IF NOT EXISTS sourcing_round_commodity_idx ON procurement.sourcing_round (commodity_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS sourcing_round_forecast_once ON procurement.sourcing_round (forecast_id)
  WHERE forecast_id IS NOT NULL AND status <> 'cancelled';

-- 2. ผู้ขายที่ได้รับเชิญ (invited / direct)
CREATE TABLE IF NOT EXISTS procurement.sourcing_round_invite (
  round_id         uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  supplier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  invited_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, supplier_org_id)
);
CREATE INDEX IF NOT EXISTS sourcing_round_invite_supplier ON procurement.sourcing_round_invite (supplier_org_id);

-- 3. ข้อเสนอ: อ้างสินค้าที่ประกาศ · ค่าคุณภาพที่ผู้ขายแจ้งตามข้อกำหนดของผู้ซื้อ · ผลประเมินเทคนิค
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS listing_id uuid REFERENCES procurement.supply_listing(listing_id);
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS quality_declared jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS technical_status text NOT NULL DEFAULT 'pending';
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS technical_note text;
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS technical_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_offer_technical_status_check') THEN
    ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_technical_status_check CHECK (technical_status IN ('pending', 'pass', 'fail'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_offer_quality_declared_check') THEN
    ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_quality_declared_check CHECK (jsonb_typeof(quality_declared) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_offer_technical_note_check') THEN
    ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_technical_note_check CHECK (technical_note IS NULL OR char_length(technical_note) <= 500);
  END IF;
END $$;

-- 4. ประวัติการเสนอราคา (เพิ่มอย่างเดียว ไม่แก้ไข)
CREATE TABLE IF NOT EXISTS procurement.sourcing_offer_bid (
  bid_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id     uuid NOT NULL REFERENCES procurement.sourcing_offer(offer_id),
  round_id     uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  unit_price   numeric(18,2) NOT NULL CHECK (unit_price > 0),
  max_qty      numeric(14,2) NOT NULL CHECK (max_qty > 0),
  price_basis  text NOT NULL,
  extended_to  timestamptz,
  bid_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sourcing_offer_bid_round ON procurement.sourcing_offer_bid (round_id, bid_at);

GRANT SELECT, INSERT, DELETE ON procurement.sourcing_round_invite TO agrolink_app;
GRANT SELECT, INSERT ON procurement.sourcing_offer_bid TO agrolink_app;
