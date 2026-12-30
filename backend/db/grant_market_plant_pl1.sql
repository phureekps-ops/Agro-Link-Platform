-- โรงเชือด/โรงแปรรูปเนื้อสัตว์ในพอร์ทัลร้านค้า · ขายด่วน (ราคาลดมีเวลาหมด) · ขายหน้าโรงงานหรือหน้าแผง
-- รันหลัง grant_market_queue_ship_qs1.sql · รันซ้ำได้ · ไม่แก้สินค้า ราคา สต๊อก หรือคำสั่งซื้อเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.queue_drop') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_queue_ship_qs1.sql ก่อน'; END IF;
END $$;

BEGIN;
-- ---------------------------------------------------------------- 1. กิจการของร้าน: เจ้าของเลือกเอง · ไม่เลือก = แผงหรือร้านเหมือนเดิม
CREATE TABLE IF NOT EXISTS market.shop_profile (
  org_id      uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  kind        text NOT NULL CHECK (kind IN ('stall', 'plant')),    -- stall = แผงหรือร้าน · plant = โรงเชือดหรือโรงแปรรูป
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 2. ขายด่วน: สินค้าหนึ่งชนิดต่อสาขามีได้ครั้งละหนึ่งรายการ · ตัดสต๊อกเดียวกับที่ขายปกติ
CREATE TABLE IF NOT EXISTS market.flash (
  flash_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id   uuid NOT NULL REFERENCES market.branch(branch_id),
  product_id  uuid NOT NULL REFERENCES market.product(product_id),
  price       numeric(14,2) NOT NULL CHECK (price > 0),
  was_price   numeric(14,2) NOT NULL,                               -- ราคาทั่วไปตอนเปิดขายด่วน
  qty         numeric(14,3) NOT NULL CHECK (qty > 0),
  min_qty     numeric(14,3) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  audience    text NOT NULL DEFAULT 'trade' CHECK (audience IN ('trade', 'all')),   -- trade = ร้านและแผงที่ขายหมวดเดียวกัน
  ways        text[] NOT NULL DEFAULT '{pickup,truck}' CHECK (cardinality(ways) > 0 AND ways <@ ARRAY['pickup', 'truck', 'queue']),   -- มารับเอง · เรียกรถไปส่ง · ส่งเข้าคิวรถ
  note        text CHECK (char_length(note) BETWEEN 2 AND 200),
  ends_at     timestamptz NOT NULL,
  status      text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'closed')),
  told        integer NOT NULL DEFAULT 0,                           -- แจ้งเตือนไปกี่ร้าน
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  closed_by   text,
  closed_at   timestamptz,
  CHECK (price < was_price),
  CHECK (min_qty <= qty),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS flash_one_live ON market.flash (product_id, branch_id) WHERE status = 'live';
CREATE INDEX IF NOT EXISTS flash_live ON market.flash (ends_at) WHERE status = 'live';
CREATE INDEX IF NOT EXISTS flash_org ON market.flash (org_id, created_at DESC);
-- คำสั่งซื้อที่ใช้ราคาขายด่วน · ร้านไม่รับหรือผู้ซื้อยกเลิก = จำนวนกลับมาขายต่อเอง
CREATE TABLE IF NOT EXISTS market.flash_use (
  flash_id  uuid NOT NULL REFERENCES market.flash(flash_id),
  sale_id   uuid NOT NULL REFERENCES market.sale(sale_id),
  qty       numeric(14,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (flash_id, sale_id)
);
ALTER TABLE market.quote_line ADD COLUMN IF NOT EXISTS flash_id uuid REFERENCES market.flash(flash_id) ON DELETE SET NULL;
CREATE OR REPLACE FUNCTION market.flash_left(p uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT f.qty - COALESCE((SELECT sum(u.qty) FROM market.flash_use u JOIN market.sale s USING (sale_id) WHERE u.flash_id = f.flash_id AND s.status NOT IN ('rejected', 'cancelled', 'expired')), 0) FROM market.flash f WHERE f.flash_id = p;
$$;

-- ---------------------------------------------------------------- 3. ขายหน้าโรงงานหรือหน้าแผง: ลูกค้าเดินเข้ามาซื้อ ตัดสต๊อกทันที · ไม่ใช่คำสั่งซื้อผ่านตลาด จึงไม่มีค่าธรรมเนียม
CREATE SEQUENCE IF NOT EXISTS market.counter_seq;
CREATE TABLE IF NOT EXISTS market.counter_sale (
  counter_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  counter_no   text NOT NULL UNIQUE DEFAULT 'CS-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.counter_seq')::text, 5, '0'),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id    uuid NOT NULL REFERENCES market.branch(branch_id),
  buyer_name   text CHECK (char_length(buyer_name) BETWEEN 2 AND 120),
  buyer_phone  text CHECK (buyer_phone ~ '^\+?[0-9]{9,12}$'),
  pay          text NOT NULL CHECK (pay IN ('cash', 'transfer', 'later')),
  total        numeric(14,2) NOT NULL CHECK (total >= 0),
  request_id   text NOT NULL,
  status       text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'void')),
  void_reason  text CHECK (char_length(void_reason) BETWEEN 3 AND 300),
  voided_by    text,
  voided_at    timestamptz,
  paid_at      timestamptz,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, request_id),
  CHECK ((status = 'void') = (voided_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS counter_sale_day ON market.counter_sale (org_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.counter_line (
  counter_id  uuid NOT NULL REFERENCES market.counter_sale(counter_id),
  seq         smallint NOT NULL,
  product_id  uuid NOT NULL REFERENCES market.product(product_id),
  name        text NOT NULL,
  unit        text NOT NULL,
  qty         numeric(14,3) NOT NULL CHECK (qty > 0),
  unit_price  numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  amount      numeric(14,2) NOT NULL,
  lots        jsonb NOT NULL,                                       -- [{ lot_id, qty }] ใช้คืนสต๊อกและย้อนกลับถึงผู้ซื้อ
  PRIMARY KEY (counter_id, seq)
);
GRANT SELECT, INSERT, UPDATE ON market.shop_profile, market.flash, market.flash_use, market.counter_sale, market.counter_line TO agrolink_app;
GRANT UPDATE (flash_id) ON market.quote_line TO agrolink_app;
GRANT USAGE ON SEQUENCE market.counter_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.flash_left(uuid) TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: โรงเชือด ขายด่วน และขายหน้าโรงงาน' AS result, (SELECT count(*) FROM market.shop_profile WHERE kind = 'plant') AS plants;
