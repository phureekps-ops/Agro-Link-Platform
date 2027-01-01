-- ตลาดสดอำเภอและสินค้าเพื่อสุขภาพ รอบ 3 (District Fresh Market & Healthy Local Products SDS v1.0 · FR-08)
-- ตะกร้าประจำหลายร้าน ชุดที่ CEO จังหวัดจัดไว้ และการเปลี่ยนของแทนเมื่อของขาด
-- รันหลัง grant_market_healthy_hp2.sql · รันซ้ำได้ · เพิ่มอย่างเดียว
--   ตะกร้า = รอบส่งประจำ (market.plan) ของแต่ละร้านที่ผูกเลขชุดเดียวกัน คำสั่งซื้อ การจ่ายเงิน และเวลาตัดรอบใช้ของเดิมทั้งหมด ระบบไม่ตัดเงิน
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.district_fee') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_healthy_hp2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. ชุดที่ CEO จัดไว้ (รายการแนะนำ ไม่ใช่สินค้าใหม่ ราคาและของมาจากร้าน)
CREATE TABLE IF NOT EXISTS market.basket_set (
  set_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  district     text NOT NULL CONSTRAINT basket_set_district CHECK (district ~ '^TH-[0-9]{2}-[0-9]{2}$'),
  owner_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  note         text CHECK (char_length(note) <= 200),
  live         boolean NOT NULL DEFAULT true,
  updated_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS basket_set_place ON market.basket_set (district) WHERE live;
CREATE TABLE IF NOT EXISTS market.basket_set_line (
  set_id     uuid NOT NULL REFERENCES market.basket_set(set_id),
  product_id uuid NOT NULL REFERENCES market.product(product_id),
  branch_id  uuid NOT NULL REFERENCES market.branch(branch_id),
  qty        numeric(18,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (set_id, product_id, branch_id)
);
-- ---------------------------------------------------------------- 2. ตะกร้าประจำของผู้ซื้อ
CREATE SEQUENCE IF NOT EXISTS market.basket_seq;
CREATE TABLE IF NOT EXISTS market.basket (
  basket_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  basket_no   text NOT NULL UNIQUE DEFAULT 'HB-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.basket_seq')::text, 5, '0'),
  buyer_type  text NOT NULL CONSTRAINT basket_buyer CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id    uuid NOT NULL,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  set_id      uuid REFERENCES market.basket_set(set_id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS basket_of ON market.basket (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.basket_told (                                   -- แจ้งเตือนก่อนตัดรอบไปแล้ว
  basket_id  uuid NOT NULL REFERENCES market.basket(basket_id),
  round_date date NOT NULL,
  told_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (basket_id, round_date)
);
ALTER TABLE market.plan ADD COLUMN IF NOT EXISTS basket_id uuid REFERENCES market.basket(basket_id);
ALTER TABLE market.plan ADD COLUMN IF NOT EXISTS on_short text NOT NULL DEFAULT 'ask';   -- ของขาด: ask ถามก่อน · rest ส่งเท่าที่มี
ALTER TABLE market.plan DROP CONSTRAINT IF EXISTS plan_on_short;
ALTER TABLE market.plan ADD CONSTRAINT plan_on_short CHECK (on_short IN ('ask', 'rest'));
ALTER TABLE market.plan_round ADD COLUMN IF NOT EXISTS subs jsonb;                        -- { product_id เดิม: { product_id, qty, price } } เฉพาะรอบที่ผู้ซื้อยืนยัน
CREATE INDEX IF NOT EXISTS plan_basket ON market.plan (basket_id) WHERE basket_id IS NOT NULL;
GRANT SELECT, INSERT, UPDATE ON market.basket_set, market.basket TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.basket_set_line TO agrolink_app;
GRANT SELECT, INSERT ON market.basket_told TO agrolink_app;
GRANT USAGE ON SEQUENCE market.basket_seq TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ตลาดสดอำเภอ รอบ 3 (ตะกร้าประจำหลายร้าน)' AS result, (SELECT count(*) FROM market.basket_set) AS sets, (SELECT count(*) FROM market.basket) AS baskets;
