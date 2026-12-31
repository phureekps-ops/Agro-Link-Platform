-- แผงค้าอัจฉริยะ รอบ 4 (Smart Stall SDS v1.0 · ระยะ 3 ลูกค้าประจำ): คูปองของร้าน · ส่งฟรีเมื่อซื้อครบ · ลดราคาตามเวลา
-- รันหลัง grant_market_smart_stall_ss2.sql · รันซ้ำได้ · เริ่มที่ปิด · คำสั่งซื้อเดิมยอดไม่เปลี่ยน
--   ส่วนลดเป็นของร้าน ร้านตั้งและออกเองทั้งหมด AgroLink ไม่ออกเงินแทนและไม่ถือเงิน
--   ยอดคำสั่งซื้อ (market.v_sale_money) หักส่วนลดให้เอง · รันแล้วห้ามรัน grant_market_order_mk2.sql ซ้ำ ถ้าเผลอรันให้รันไฟล์นี้อีกครั้ง
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.sale_pickup') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS promo_open boolean NOT NULL DEFAULT false;
-- ---------------------------------------------------------------- 1. คูปองของร้าน ลดเฉพาะค่าสินค้าที่ไม่ได้อยู่ในราคาโปรอื่น
CREATE TABLE IF NOT EXISTS market.coupon (
  coupon_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id  uuid REFERENCES market.branch(branch_id),             -- ว่าง = ทุกสาขา
  code       text NOT NULL CHECK (code ~ '^[A-Z0-9]{4,20}$'),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  kind       text NOT NULL CHECK (kind IN ('amount', 'percent')),
  value      numeric(10,2) NOT NULL CHECK (value > 0),
  max_off    numeric(10,2) CHECK (max_off > 0),                    -- เพดานส่วนลดของคูปองแบบเปอร์เซ็นต์
  min_goods  numeric(12,2) NOT NULL CHECK (min_goods >= 0),
  audience   text NOT NULL CHECK (audience IN ('all', 'follow', 'past', 'code')), -- ทุกคน · ผู้ติดตามแผง · เคยซื้อแล้ว · ต้องใส่รหัสเอง
  quota      integer NOT NULL CHECK (quota BETWEEN 1 AND 100000),
  per_buyer  smallint NOT NULL DEFAULT 1 CHECK (per_buyer BETWEEN 1 AND 100),
  starts_at  timestamptz NOT NULL DEFAULT now(),
  ends_at    timestamptz NOT NULL,
  status     text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'closed')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at  timestamptz,
  closed_by  text,
  CHECK (starts_at < ends_at),
  CHECK (kind <> 'percent' OR (value <= 90 AND max_off IS NOT NULL)),
  CHECK (kind <> 'amount' OR (min_goods > value AND max_off IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS coupon_code_live ON market.coupon (org_id, code) WHERE status = 'live';
CREATE INDEX IF NOT EXISTS coupon_org ON market.coupon (org_id, created_at DESC);
-- ---------------------------------------------------------------- 2. ส่งฟรีเมื่อซื้อครบ เฉพาะร้านส่งเอง
CREATE TABLE IF NOT EXISTS market.free_ship (
  branch_id  uuid PRIMARY KEY REFERENCES market.branch(branch_id),
  min_goods  numeric(12,2) NOT NULL CHECK (min_goods > 0),
  max_ship   numeric(10,2) NOT NULL CHECK (max_ship > 0),          -- ร้านออกค่าส่งให้ไม่เกิน
  provinces  text[] NOT NULL DEFAULT '{}',                         -- ว่าง = ทุกจังหวัดที่ร้านส่ง
  active     boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- ---------------------------------------------------------------- 3. ส่วนลดที่ใช้กับคำสั่งซื้อ · ล็อกตอนสั่ง ของลดแล้วส่วนลดลดตามสัดส่วน ไม่เพิ่มเกินที่ตกลง
CREATE TABLE IF NOT EXISTS market.sale_promo (
  sale_id    uuid NOT NULL REFERENCES market.sale(sale_id),
  kind       text NOT NULL CHECK (kind IN ('coupon', 'ship')),
  coupon_id  uuid REFERENCES market.coupon(coupon_id),
  label      text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 120),
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),            -- coupon = ส่วนลดเต็ม · ship = ร้านออกค่าส่งให้ไม่เกิน
  base_goods numeric(18,2) NOT NULL CHECK (base_goods > 0),        -- ค่าสินค้าตอนสั่ง
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sale_id, kind),
  CHECK ((kind = 'coupon') = (coupon_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS sale_promo_coupon ON market.sale_promo (coupon_id) WHERE coupon_id IS NOT NULL;
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS promo jsonb;
-- charges = ค่าใช้จ่ายหักส่วนลดแล้ว จึงใช้กับยอดรวมและยอดค้างเดิมได้ทุกที่ · discount = ส่วนลดที่หักไป
CREATE OR REPLACE VIEW market.v_sale_money AS
SELECT s.sale_id, g.goods, c.charges - d.discount AS charges, c.deposit, g.goods + c.charges - d.discount AS total, p.paid, p.pending, g.goods + c.charges - d.discount - p.paid AS balance, d.discount
  FROM market.sale s
  CROSS JOIN LATERAL (SELECT COALESCE(sum(round((l.qty - l.dropped_qty - l.returned_qty) * l.unit_price, 2)), 0) AS goods FROM market.sale_line l WHERE l.sale_id = s.sale_id) g
  CROSS JOIN LATERAL (SELECT COALESCE(sum(x.amount) FILTER (WHERE NOT x.waived), 0) AS charges, COALESCE(sum(x.amount) FILTER (WHERE NOT x.waived AND x.kind = 'deposit'), 0) AS deposit, COALESCE(sum(x.amount) FILTER (WHERE NOT x.waived AND x.kind = 'shipping'), 0) AS shipping FROM market.sale_charge x WHERE x.sale_id = s.sale_id) c
  CROSS JOIN LATERAL (SELECT COALESCE(sum(CASE WHEN z.kind = 'coupon' THEN LEAST(z.amount, round(z.amount * g.goods / z.base_goods, 2)) ELSE LEAST(z.amount, c.shipping) END), 0) AS discount FROM market.sale_promo z WHERE z.sale_id = s.sale_id) d
  CROSS JOIN LATERAL (SELECT COALESCE(sum(CASE WHEN y.kind = 'pay' THEN y.amount ELSE -y.amount END) FILTER (WHERE y.status = 'confirmed'), 0) AS paid, count(*) FILTER (WHERE y.status = 'reported') AS pending FROM market.payment y WHERE y.sale_id = s.sale_id) p;
-- ---------------------------------------------------------------- 4. ลดราคาตามเวลา: ตารางที่ร้านอนุมัติเอง หยุดได้ทุกเมื่อ เริ่มนับใหม่ทุกวัน
CREATE TABLE IF NOT EXISTS market.markdown (
  markdown_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id   uuid NOT NULL REFERENCES market.branch(branch_id),
  product_id  uuid NOT NULL REFERENCES market.product(product_id),
  steps       jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 5),   -- [{ at: 'HH:MM', price }] เวลาเพิ่มขึ้น ราคาลดลง
  was_price   numeric(18,2) NOT NULL,
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,
  show_next   boolean NOT NULL DEFAULT false,                      -- ให้ลูกค้าเห็นราคาขั้นถัดไปของวันนี้
  status      text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'closed')),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  closed_by   text,
  CHECK (starts_on <= ends_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS markdown_one_live ON market.markdown (product_id, branch_id) WHERE status = 'live';
CREATE INDEX IF NOT EXISTS markdown_org ON market.markdown (org_id, created_at DESC);
ALTER TABLE market.quote_line ADD COLUMN IF NOT EXISTS markdown_id uuid REFERENCES market.markdown(markdown_id);
COMMIT;

GRANT SELECT, INSERT, UPDATE ON market.coupon, market.free_ship, market.markdown TO agrolink_app;
GRANT SELECT, INSERT ON market.sale_promo TO agrolink_app;
GRANT UPDATE (markdown_id) ON market.quote_line TO agrolink_app;
GRANT SELECT ON market.v_sale_money TO agrolink_app;
SELECT 'พร้อมใช้: แผงค้าอัจฉริยะ รอบ 4' AS result, promo_open FROM market.setting WHERE id = 1;
