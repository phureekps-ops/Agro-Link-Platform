-- ร้านประจำของฉัน ช่วง 1 (Mahachai Seafood Network SDS V1.1 ข้อ 19-20): สมุดร้านส่วนตัว ส่งรายการขอราคาทางลิงก์ ร้านตอบราคาได้โดยไม่ต้องสมัคร (DEPLOY 179)
-- รันหลัง grant_queue_slip_mh5.sql · รันซ้ำได้ · ไม่แก้คำสั่งซื้อ รายการซื้อ หรือการขอราคาเดิม
-- เริ่มที่ปิด ส่วนกลางเปิดเอง · ราคาที่ตอบเป็นราคาเบื้องต้น ยังไม่ใช่คำสั่งซื้อ · ไม่มีค่าธรรมเนียม · คนอื่น ร้านอื่น คิวรถ และ CEO เปิดสมุดร้านไม่ได้
-- รันแล้วอย่ารัน grant_queue_return_mh3.sql ซ้ำ
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.queue_slip') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_queue_slip_mh5.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS my_shop_open boolean NOT NULL DEFAULT false;
CREATE SEQUENCE IF NOT EXISTS market.shop_ask_seq;

-- ---------------------------------------------------------------- 1. สมุดร้านส่วนตัวของผู้ซื้อ
CREATE TABLE IF NOT EXISTS market.my_shop (
  shop_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id       uuid NOT NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  phone          text CHECK (phone ~ '^\+?[0-9]{9,12}$'),
  province       text CHECK (char_length(province) BETWEEN 2 AND 60),
  goods          text CHECK (char_length(goods) BETWEEN 2 AND 200),                 -- ขายอะไร เช่น กุ้ง ปลาหมึก
  note           text CHECK (char_length(note) BETWEEN 2 AND 300),
  seller_org_id  uuid REFERENCES identity.organization(org_id),                     -- มีเมื่อเพิ่มจากร้านที่เคยซื้อในตลาด · ไม่จับคู่จากชื่อหรือเบอร์เอง
  no_ask_at      timestamptz,                                                       -- ร้านขอไม่รับคำขอราคาจากผู้ซื้อรายนี้อีก
  archived_at    timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS my_shop_buyer ON market.my_shop (buyer_type, buyer_id, archived_at);
CREATE UNIQUE INDEX IF NOT EXISTS my_shop_phone ON market.my_shop (buyer_type, buyer_id, phone) WHERE archived_at IS NULL AND phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS my_shop_org ON market.my_shop (buyer_type, buyer_id, seller_org_id) WHERE archived_at IS NULL AND seller_org_id IS NOT NULL;

-- ---------------------------------------------------------------- 2. คำขอราคา: หนึ่งรายการ หลายร้าน เลือกสินค้าให้แต่ละร้านได้
CREATE TABLE IF NOT EXISTS market.shop_ask (
  ask_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_no         text NOT NULL UNIQUE DEFAULT 'SA-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.shop_ask_seq')::text, 5, '0'),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id       uuid NOT NULL,
  buyer_name     text NOT NULL,
  request_id     text NOT NULL CHECK (char_length(request_id) BETWEEN 8 AND 80),
  title          text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 120),
  province       text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 60),
  need_by        date,
  reply_hours    integer NOT NULL DEFAULT 48 CHECK (reply_hours BETWEEN 1 AND 168),
  reply_by       timestamptz,                                                       -- เริ่มนับเมื่อส่งลิงก์แรก
  contact_phone  text CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),                   -- ใส่เมื่ออยากให้ร้านโทรกลับ ร้านจึงเห็น
  note           text CHECK (char_length(note) BETWEEN 2 AND 300),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed', 'cancelled')),
  seen_at        timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_type, buyer_id, request_id),
  CHECK (status <> 'open' OR reply_by IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS shop_ask_buyer ON market.shop_ask (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.shop_ask_line (
  line_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_id   uuid NOT NULL REFERENCES market.shop_ask(ask_id) ON DELETE CASCADE,
  seq      smallint NOT NULL CHECK (seq > 0),
  name     text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  spec     text CHECK (char_length(spec) <= 200),
  qty      numeric(18,3) NOT NULL CHECK (qty > 0),
  unit     text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 30),
  UNIQUE (ask_id, seq)
);
CREATE TABLE IF NOT EXISTS market.shop_ask_to (
  to_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_id      uuid NOT NULL REFERENCES market.shop_ask(ask_id) ON DELETE CASCADE,
  shop_id     uuid NOT NULL REFERENCES market.my_shop(shop_id),
  lines       uuid[] NOT NULL CHECK (cardinality(lines) > 0),                       -- สินค้าที่ส่งให้ร้านนี้
  shared_at   timestamptz,                                                          -- ผู้ซื้อกดส่งหรือคัดลอกลิงก์ ไม่ได้แปลว่าร้านได้รับ
  shared_via  text CHECK (shared_via IN ('line', 'sms', 'copy')),
  viewed_at   timestamptz,
  UNIQUE (ask_id, shop_id)
);
CREATE INDEX IF NOT EXISTS shop_ask_to_shop ON market.shop_ask_to (shop_id);
CREATE TABLE IF NOT EXISTS market.shop_ask_link (
  link_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_id       uuid NOT NULL REFERENCES market.shop_ask_to(to_id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,                                                 -- เก็บเฉพาะค่าแฮช
  via         text NOT NULL CHECK (via IN ('line', 'sms', 'copy')),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_ask_link_to ON market.shop_ask_link (to_id);

-- ---------------------------------------------------------------- 3. ราคาที่ร้านตอบ: แก้ทุกครั้ง = รุ่นใหม่ รุ่นเดิมเก็บไว้ แก้หรือลบไม่ได้
CREATE TABLE IF NOT EXISTS market.shop_quote (
  quote_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_id        uuid NOT NULL REFERENCES market.shop_ask_to(to_id) ON DELETE CASCADE,
  rev          integer NOT NULL CHECK (rev > 0),
  request_id   text NOT NULL CHECK (char_length(request_id) BETWEEN 8 AND 80),
  kind         text NOT NULL CHECK (kind IN ('quote', 'decline')),
  reply_name   text CHECK (char_length(reply_name) BETWEEN 2 AND 120),
  deliver      text CHECK (deliver IN ('pickup', 'queue', 'door')),
  place        text CHECK (char_length(place) BETWEEN 2 AND 200),                   -- จุดรับ หรือคิวที่ร้านจะไปส่ง
  freight      numeric(12,2) CHECK (freight >= 0),                                  -- ว่าง = ยังไม่รู้
  vat_extra    boolean NOT NULL DEFAULT false,                                      -- ราคายังไม่รวม VAT
  ready_at     timestamptz,
  valid_until  timestamptz,
  note         text CHECK (char_length(note) BETWEEN 2 AND 300),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (to_id, rev),
  UNIQUE (to_id, request_id),
  CHECK (kind = 'decline' OR (deliver IS NOT NULL AND valid_until IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS market.shop_quote_line (
  quote_id    uuid NOT NULL REFERENCES market.shop_quote(quote_id) ON DELETE CASCADE,
  line_id     uuid NOT NULL REFERENCES market.shop_ask_line(line_id) ON DELETE CASCADE,
  unit_price  numeric(14,2) NOT NULL CHECK (unit_price > 0),
  qty         numeric(18,3) NOT NULL CHECK (qty > 0),                               -- จำนวนที่มีให้
  sub_name    text CHECK (char_length(sub_name) BETWEEN 2 AND 200),                 -- ของทดแทน ไม่ตรงกับที่ขอ
  PRIMARY KEY (quote_id, line_id)
);

-- ---------------------------------------------------------------- 4. รูปสินค้าจากร้าน ใช้ที่เก็บไฟล์งานเดิม (เพิ่มชนิดเดียว คงชนิดเดิมทั้งหมด)
DO $$ DECLARE d text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conname = 'work_file_owner_kind_check' AND conrelid = 'logistics.work_file'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'ไม่พบเงื่อนไขชนิดไฟล์งานเดิม'; END IF;
  IF position('''shop_quote''' IN d) = 0 THEN
    d := replace(d, '''queue_bill''::text', '''queue_bill''::text, ''shop_quote''::text');
    IF position('''shop_quote''' IN d) = 0 THEN RAISE EXCEPTION 'เงื่อนไขชนิดไฟล์งานเดิมไม่ตรงที่คาดไว้'; END IF;
    ALTER TABLE logistics.work_file DROP CONSTRAINT work_file_owner_kind_check;
    EXECUTE 'ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check ' || d;
  END IF;
END $$;

GRANT USAGE, SELECT ON SEQUENCE market.shop_ask_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON market.my_shop TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.shop_ask, market.shop_ask_line, market.shop_ask_to, market.shop_ask_link TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.shop_quote, market.shop_quote_line TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ร้านประจำของฉัน' AS result, (SELECT my_shop_open FROM market.setting WHERE id = 1) AS open, (SELECT count(*) FROM market.my_shop) AS shops, (SELECT count(*) FROM market.shop_ask) AS asks;
