-- แผงค้าอัจฉริยะ รอบ 2 (Smart Stall SDS v1.0): ชั่งจริงก่อนคิดเงิน · ร้านตอบเป็นนาที · เวลาหยุดขายของล็อต · รหัสรับของหน้าแผง
-- รันหลัง grant_market_smart_stall_ss1.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้คำสั่งซื้อ ราคา หรือสต๊อกเดิม · เริ่มที่ปิด
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.stall_told') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss1.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. สวิตช์และเวลาที่ส่วนกลางกำหนด
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_order_open boolean NOT NULL DEFAULT false;
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_answer_minutes smallint NOT NULL DEFAULT 5 CHECK (stall_answer_minutes BETWEEN 1 AND 120);
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_weigh_minutes smallint NOT NULL DEFAULT 60 CHECK (stall_weigh_minutes BETWEEN 5 AND 1440);
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_review_minutes smallint NOT NULL DEFAULT 30 CHECK (stall_review_minutes BETWEEN 5 AND 1440);
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_pay_minutes smallint NOT NULL DEFAULT 60 CHECK (stall_pay_minutes BETWEEN 5 AND 1440);

-- ---------------------------------------------------------------- 2. วิธีรับออเดอร์ที่แต่ละแผงเลือกเอง
CREATE TABLE IF NOT EXISTS market.stall_rule (
  branch_id    uuid PRIMARY KEY REFERENCES market.branch(branch_id),
  weigh        boolean NOT NULL DEFAULT false,        -- ชั่งจริงก่อนคิดเงิน เฉพาะของสดที่ขายเป็นกิโล
  box_fee      numeric(10,2) NOT NULL DEFAULT 0 CHECK (box_fee BETWEEN 0 AND 100000),   -- ค่ากล่องต่อออเดอร์ที่ชั่ง
  quick_answer boolean NOT NULL DEFAULT false,        -- ตอบภายในนาทีที่ส่วนกลางกำหนด เฉพาะช่วงที่ร้านเปิด
  pickup_code  boolean NOT NULL DEFAULT false,        -- ผู้มารับต้องบอกรหัส
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS stall jsonb;   -- { สาขา: { box_fee, products } } ที่ผู้ซื้อเห็นตอนขอราคา

-- ---------------------------------------------------------------- 3. ชั่งจริงก่อนคิดเงิน · ราคาต่อหน่วยล็อกตั้งแต่สั่ง
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS weigh_state text CHECK (weigh_state IN ('waiting', 'review', 'done'));   -- รอชั่ง · รอผู้ซื้อยืนยัน · ชั่งแล้ว
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS by_scale boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS market.sale_weigh (
  sale_id     uuid PRIMARY KEY REFERENCES market.sale(sale_id),
  weigh_id    uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),       -- ใช้ผูกรูปตาชั่ง
  tol_percent numeric(5,2) NOT NULL CHECK (tol_percent BETWEEN 0 AND 20),
  max_goods   numeric(18,2) NOT NULL CHECK (max_goods > 0),         -- เพดานค่าสินค้าที่ผู้ซื้อยอมรับ (ยอดสูงสุดหักค่ากล่องและค่าส่งที่เห็นตอนสั่ง)
  weigh_by    timestamptz,
  review_by   timestamptz,
  items       jsonb,                                               -- [{ line_id, name, unit, ordered, gross, tare, net }]
  goods       numeric(18,2),                                       -- ค่าสินค้าตามน้ำหนักจริง
  why         text[],                                              -- over · under · ceiling
  tries       smallint NOT NULL DEFAULT 0,
  weighed_by  text,
  weighed_at  timestamptz,
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_weigh_review ON market.sale_weigh (review_by) WHERE review_by IS NOT NULL;

-- ---------------------------------------------------------------- 4. รหัสรับของหน้าแผง ใช้ได้ครั้งเดียว · รับไม่หมดได้รหัสใหม่
CREATE TABLE IF NOT EXISTS market.sale_pickup (
  pickup_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  code         text NOT NULL CHECK (code ~ '^[0-9]{6}$'),
  tries        smallint NOT NULL DEFAULT 0,
  locked_until timestamptz,
  used_at      timestamptz,
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sale_pickup_live ON market.sale_pickup (sale_id) WHERE used_at IS NULL;

-- ---------------------------------------------------------------- 5. เวลาหยุดขายของล็อต · ของที่กันไว้ให้คำสั่งซื้อเดิมไม่กระทบ
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS sell_until timestamptz;
CREATE OR REPLACE FUNCTION market.available(p_product uuid, p_branch uuid) RETURNS numeric LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(sum(on_hand - reserved), 0) FROM market.lot
   WHERE product_id = p_product AND branch_id = p_branch AND status = 'ok' AND tail_id IS NULL AND (expires_on IS NULL OR expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date) AND (sell_until IS NULL OR sell_until > now())
$fn$;
COMMIT;

GRANT SELECT, INSERT, UPDATE ON market.stall_rule, market.sale_weigh, market.sale_pickup TO agrolink_app;
SELECT 'พร้อมใช้: แผงค้าอัจฉริยะ รอบ 2' AS result, (SELECT stall_order_open FROM market.setting WHERE id = 1) AS stall_order_open;
