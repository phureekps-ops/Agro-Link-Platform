-- ============================================================
-- จัดซื้ออัจฉริยะ ช่วง 1 (SP1) — Smart Procurement & Logistics SDS V1.1 — 2026-12
--   1. market.buy_list / buy_item   รายการซื้อเดียว หลายสินค้า จากร้านและตู้เปิดท้าย · แก้แล้วขึ้นรุ่นใหม่ แผนเดิมใช้ไม่ได้
--   2. market.buy_plan              แผนที่คิดไว้ (สำเนาราคา ณ ตอนคิด มีเวลาหมด) — ยืนยันแล้วกลายเป็นคำสั่งซื้อเดิมของตลาดหลายหมวด
--   3. market.sale.buy_list_id      คำสั่งซื้อที่มาจากรายการซื้อเดียวกัน
--   4. market.ship_round            รอบเก็บของที่ผู้ซื้อเป็นเจ้าของ: รถคันเดียวรับหลายร้าน (ใช้รอบส่งและงานรถเดิม)
-- ไม่มีตารางสินค้า สต๊อก คำสั่งซื้อ การชำระ หรือส่วนแบ่งชุดใหม่ · เริ่มที่ปิด (sourcing_open = false)
-- รันหลัง grant_market_ai_mk11.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.tail') IS NULL OR to_regclass('market.rfq') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_tail_mk4.sql และ grant_market_build_mk6.sql ก่อน'; END IF;
END $$;

ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS sourcing_open  boolean  NOT NULL DEFAULT false;                                      -- เปิดเมนูรายการซื้อให้ผู้ซื้อ
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS plan_max_sites smallint NOT NULL DEFAULT 4 CHECK (plan_max_sites BETWEEN 1 AND 6);   -- จุดรับของสูงสุดต่อแผน

CREATE SEQUENCE IF NOT EXISTS market.buy_seq;
CREATE TABLE IF NOT EXISTS market.buy_list (
  list_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_no      text NOT NULL UNIQUE DEFAULT 'BL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.buy_seq')::text, 5, '0'),
  buyer_type   text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id     uuid NOT NULL,
  buyer_name   text NOT NULL,
  title        text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 120),
  deliver_to   jsonb NOT NULL,
  need_by      date,
  budget       numeric(18,2) CHECK (budget IS NULL OR budget > 0),                -- รวมค่าของและค่ารถ
  allow_split  boolean NOT NULL DEFAULT true,                                     -- หนึ่งรายการซื้อจากหลายร้านได้
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'cancelled')),
  revision     integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buy_list_buyer ON market.buy_list (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.buy_item (
  item_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id        uuid NOT NULL REFERENCES market.buy_list(list_id) ON DELETE CASCADE,
  seq            smallint NOT NULL CHECK (seq > 0),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  spec           text CHECK (spec IS NULL OR char_length(spec) <= 200),           -- เกรด ขนาด ยี่ห้อ ประเทศ
  category_code  text REFERENCES market.category(category_code),
  qty            numeric(18,3) NOT NULL CHECK (qty > 0),
  unit           text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 30),
  unit_kg        numeric(18,3) CHECK (unit_kg IS NULL OR unit_kg > 0),
  sub_ok         boolean NOT NULL DEFAULT false,                                  -- รับของที่สเปกไม่ตรงได้
  only_keys      text[] NOT NULL DEFAULT '{}',                                    -- ผู้ซื้อเลือกผู้ขายเอง (ว่าง = ระบบใช้ทุกรายที่ตรง)
  rfq_id         uuid REFERENCES market.rfq(rfq_id),                              -- ไม่พบของ จึงขอราคาแทน
  UNIQUE (list_id, seq)
);
CREATE TABLE IF NOT EXISTS market.buy_plan (
  plan_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id     uuid NOT NULL REFERENCES market.buy_list(list_id) ON DELETE CASCADE,
  revision    integer NOT NULL,
  seq         smallint NOT NULL,
  kinds       text[] NOT NULL CHECK (kinds <@ ARRAY['cost', 'few', 'sure', 'next']),
  data        jsonb NOT NULL,                                                     -- จุดรับ รายการ รถ และต้นทุน ณ ตอนคิด
  goods       numeric(18,2) NOT NULL,
  freight     numeric(18,2),                                                      -- ว่าง = คิดค่ารถไม่ได้
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buy_plan_list ON market.buy_plan (list_id, created_at DESC);

ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS buy_list_id uuid REFERENCES market.buy_list(list_id);
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS buy_truck smallint;                                              -- รถคันที่เท่าไรในแผน
CREATE INDEX IF NOT EXISTS sale_buy_list ON market.sale (buy_list_id) WHERE buy_list_id IS NOT NULL;

-- รอบเก็บของของผู้ซื้อ: ไม่มีร้านเจ้าของรอบ · ร้านในรอบเห็นเฉพาะคำสั่งซื้อของตนเหมือนเดิม
ALTER TABLE market.ship_round ADD COLUMN IF NOT EXISTS buy_list_id uuid REFERENCES market.buy_list(list_id);
ALTER TABLE market.ship_round ALTER COLUMN owner_org_id DROP NOT NULL;
ALTER TABLE market.ship_round ALTER COLUMN branch_id DROP NOT NULL;
ALTER TABLE market.ship_round DROP CONSTRAINT IF EXISTS round_owner;
ALTER TABLE market.ship_round ADD CONSTRAINT round_owner CHECK ((buy_list_id IS NOT NULL AND owner_org_id IS NULL AND branch_id IS NULL) OR (buy_list_id IS NULL AND owner_org_id IS NOT NULL AND branch_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS ship_round_list ON market.ship_round (buy_list_id) WHERE buy_list_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON market.buy_list TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.buy_item, market.buy_plan TO agrolink_app;
GRANT USAGE ON SEQUENCE market.buy_seq TO agrolink_app;

SELECT 'พร้อมใช้: จัดซื้ออัจฉริยะ ช่วง 1' AS result, (SELECT sourcing_open FROM market.setting WHERE id = 1) AS sourcing_open, (SELECT plan_max_sites FROM market.setting WHERE id = 1) AS plan_max_sites, (SELECT count(*) FROM market.buy_list) AS buy_lists;
