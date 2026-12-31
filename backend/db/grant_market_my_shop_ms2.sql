-- ร้านประจำของฉัน ช่วง 2 (Mahachai Seafood Network SDS V1.1 ข้อ 20-23): สั่งซื้อจากราคาที่ร้านตอบ ร้านยืนยันด้วยรหัส SMS และรวมของหลายร้านขึ้นคิวรถเที่ยวเดียว (DEPLOY 180)
-- รันหลัง grant_market_my_shop_ms1.sql · รันซ้ำได้ · ไม่แก้คำสั่งซื้อในตลาด ใบส่งของ หรือราคาที่ร้านตอบไว้
-- ใช้สวิตช์เดิม (ร้านประจำของผู้ซื้อ) · AgroLink ไม่ถือเงิน ผู้ซื้อจ่ายร้านและคิวโดยตรง
-- ค่าธรรมเนียมซื้อขาย: ร้านประจำเดิมไม่เก็บในช่วงนำร่อง (เจ้าของระบบอนุมัติ) · ไฟล์นี้ไม่มีการเรียกเก็บใด ๆ เก็บเฉพาะว่าตอนยืนยันเป็นร้านเดิมหรือร้านใหม่ และอัตราที่ใช้ = 0
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.shop_quote') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_my_shop_ms1.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE market.my_shop ADD COLUMN IF NOT EXISTS relation text NOT NULL DEFAULT 'existing' CHECK (relation IN ('existing', 'new'));   -- ผู้ซื้อบอกเอง: เคยซื้อขายกันมาก่อน หรือเพิ่งรู้จัก
CREATE SEQUENCE IF NOT EXISTS market.shop_order_seq;
CREATE SEQUENCE IF NOT EXISTS market.shop_ship_seq;

-- ---------------------------------------------------------------- 1. คำสั่งซื้อ: หนึ่งร้านหนึ่งใบ ราคาคัดลอกจากรุ่นที่ผู้ซื้อเลือก
CREATE TABLE IF NOT EXISTS market.shop_order (
  order_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no       text NOT NULL UNIQUE DEFAULT 'SP-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.shop_order_seq')::text, 5, '0'),
  to_id          uuid NOT NULL REFERENCES market.shop_ask_to(to_id),
  shop_id        uuid NOT NULL REFERENCES market.my_shop(shop_id),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id       uuid NOT NULL,
  buyer_name     text NOT NULL,
  contact_name   text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_phone  text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  request_id     text NOT NULL CHECK (char_length(request_id) BETWEEN 8 AND 80),
  quote_rev      integer NOT NULL,
  shop_name      text NOT NULL,
  shop_phone     text NOT NULL,                                                     -- รหัสยืนยันส่งเบอร์นี้เท่านั้น
  status         text NOT NULL DEFAULT 'placed' CHECK (status IN ('placed', 'confirmed', 'declined', 'cancelled', 'done')),
  carry          text NOT NULL CHECK (carry IN ('buyer', 'shop')),                  -- ใครจัดการส่ง: ผู้ซื้อหาคิวหรือไปรับเอง / ร้านส่งตามที่เสนอ
  deliver        text NOT NULL CHECK (deliver IN ('pickup', 'queue', 'door')),
  place          text,
  province       text NOT NULL,
  address        text CHECK (char_length(address) BETWEEN 2 AND 300),               -- ต้องมีเมื่อร้านเป็นคนส่ง
  need_by        date,
  freight        numeric(12,2) CHECK (freight >= 0),
  vat_extra      boolean NOT NULL DEFAULT false,
  relation       text NOT NULL CHECK (relation IN ('existing', 'new')),
  fee_percent    numeric(5,2) NOT NULL DEFAULT 0 CHECK (fee_percent = 0),           -- ช่วงนำร่องไม่เก็บ · จะเก็บต้องมีไฟล์ใหม่ที่อนุมัติแล้ว
  note           text CHECK (char_length(note) BETWEEN 2 AND 300),
  confirm_by     timestamptz NOT NULL,
  code_hash      text,
  code_until     timestamptz,
  code_tries     integer NOT NULL DEFAULT 0,
  confirmed_at   timestamptz,
  confirmed_how  text CHECK (confirmed_how IN ('sms', 'account')),
  confirmed_name text CHECK (char_length(confirmed_name) BETWEEN 2 AND 120),
  terms_version  text,
  ready_at       timestamptz,
  boxes          integer CHECK (boxes BETWEEN 1 AND 10000),
  kg             numeric(10,2) CHECK (kg > 0 AND kg <= 60000),
  temp           text CHECK (temp IN ('normal', 'chilled', 'frozen')),
  change         jsonb,                                                             -- ร้านขอแก้จำนวนหรือเลื่อนเวลา รอผู้ซื้อตอบ
  reason         text CHECK (char_length(reason) BETWEEN 3 AND 300),
  done_at        timestamptz,
  problem        text CHECK (char_length(problem) BETWEEN 3 AND 300),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_type, buyer_id, request_id),
  CHECK (status NOT IN ('confirmed', 'done') OR (confirmed_at IS NOT NULL AND confirmed_how IS NOT NULL AND ready_at IS NOT NULL AND boxes IS NOT NULL AND kg IS NOT NULL AND temp IS NOT NULL)),
  CHECK (carry = 'buyer' OR (deliver <> 'pickup' AND address IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_order_one ON market.shop_order (to_id) WHERE status IN ('placed', 'confirmed', 'done');
CREATE INDEX IF NOT EXISTS shop_order_buyer ON market.shop_order (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.shop_order_line (
  order_id    uuid NOT NULL REFERENCES market.shop_order(order_id) ON DELETE CASCADE,
  line_id     uuid NOT NULL,
  seq         smallint NOT NULL,
  name        text NOT NULL,
  spec        text,
  unit        text NOT NULL,
  unit_price  numeric(14,2) NOT NULL CHECK (unit_price > 0),
  qty_first   numeric(18,3) NOT NULL CHECK (qty_first > 0),
  qty         numeric(18,3) NOT NULL CHECK (qty >= 0),                              -- 0 = ร้านไม่มีของและผู้ซื้อยอมรับแล้ว
  PRIMARY KEY (order_id, line_id)
);
CREATE TABLE IF NOT EXISTS market.shop_order_link (
  link_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL REFERENCES market.shop_order(order_id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  via         text NOT NULL CHECK (via IN ('line', 'sms', 'copy')),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_order_link_order ON market.shop_order_link (order_id);
CREATE TABLE IF NOT EXISTS market.shop_order_sms (                                   -- กันส่งรหัสถี่ ไม่เก็บรหัส
  sms_id      bigserial PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES market.shop_order(order_id) ON DELETE CASCADE,
  phone_key   text NOT NULL,
  failed      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_order_sms_phone ON market.shop_order_sms (phone_key, created_at DESC);
CREATE TABLE IF NOT EXISTS market.shop_order_event (
  event_id    bigserial PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES market.shop_order(order_id) ON DELETE CASCADE,
  kind        text NOT NULL,
  note        text CHECK (char_length(note) <= 500),
  actor       text NOT NULL CHECK (actor IN ('buyer', 'shop', 'queue', 'system')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_order_event_order ON market.shop_order_event (order_id, event_id);

-- ---------------------------------------------------------------- 2. รวมขนส่ง: ผู้ซื้อรวมหลายใบขอราคาคิวเดียว ตกลงแล้วกลายเป็นใบส่งของของคิว ใบละหนึ่งร้าน
CREATE TABLE IF NOT EXISTS market.shop_ship (
  ship_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ship_no           text NOT NULL UNIQUE DEFAULT 'SG-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.shop_ship_seq')::text, 5, '0'),
  buyer_type        text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id          uuid NOT NULL,
  buyer_name        text NOT NULL,
  request_id        text NOT NULL CHECK (char_length(request_id) BETWEEN 8 AND 80),
  queue_id          uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  pickup            text NOT NULL CHECK (pickup IN ('drop', 'collect')),            -- ร้านนำมาส่งที่คิว / รถไปรับที่ร้าน
  receiver_name     text NOT NULL CHECK (char_length(receiver_name) BETWEEN 2 AND 120),
  receiver_phone    text NOT NULL CHECK (receiver_phone ~ '^\+?[0-9]{9,12}$'),
  receiver_address  text NOT NULL CHECK (char_length(receiver_address) BETWEEN 2 AND 300),
  province          text NOT NULL,
  due_from          timestamptz,
  due_to            timestamptz,
  note              text CHECK (char_length(note) BETWEEN 2 AND 200),
  status            text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'quoted', 'booked', 'declined', 'cancelled')),
  freight           numeric(12,2) CHECK (freight >= 0),
  quote_note        text CHECK (char_length(quote_note) BETWEEN 2 AND 300),
  quote_until       timestamptz,
  reason            text CHECK (char_length(reason) BETWEEN 3 AND 300),
  booked_at         timestamptz,
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_type, buyer_id, request_id),
  CHECK (status NOT IN ('quoted', 'booked') OR (freight IS NOT NULL AND quote_until IS NOT NULL)),
  CHECK (due_from IS NULL OR due_to IS NULL OR due_to >= due_from)
);
CREATE INDEX IF NOT EXISTS shop_ship_queue ON market.shop_ship (queue_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS shop_ship_buyer ON market.shop_ship (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.shop_ship_order (
  ship_id   uuid NOT NULL REFERENCES market.shop_ship(ship_id) ON DELETE CASCADE,
  order_id  uuid NOT NULL REFERENCES market.shop_order(order_id) ON DELETE CASCADE,
  bill_id   uuid UNIQUE REFERENCES logistics.queue_bill(bill_id),                   -- มีเมื่อจองแล้ว
  PRIMARY KEY (ship_id, order_id)
);
CREATE INDEX IF NOT EXISTS shop_ship_order_order ON market.shop_ship_order (order_id);

GRANT USAGE, SELECT ON SEQUENCE market.shop_order_seq, market.shop_ship_seq, market.shop_order_sms_sms_id_seq, market.shop_order_event_event_id_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.shop_order, market.shop_order_line, market.shop_order_link, market.shop_order_sms, market.shop_ship, market.shop_ship_order TO agrolink_app;
GRANT SELECT, INSERT ON market.shop_order_event TO agrolink_app;                      -- ประวัติแก้หรือลบไม่ได้
COMMIT;

SELECT 'พร้อมใช้: สั่งซื้อกับร้านประจำและรวมขนส่ง' AS result, (SELECT my_shop_open FROM market.setting WHERE id = 1) AS open, (SELECT count(*) FROM market.shop_order) AS orders, (SELECT count(*) FROM market.shop_ship) AS ships;
