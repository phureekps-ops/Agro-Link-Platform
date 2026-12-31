-- แผงค้าอัจฉริยะ รอบ 3 (Smart Stall SDS v1.0 · F09): ซื้อหลายแผง ผู้รวบรวมเดินรับทีละแผง ส่งเที่ยวเดียว
-- รันหลัง grant_market_smart_stall_ss2.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้คำสั่งซื้อ ราคา หรือสต๊อกเดิม · เริ่มที่ปิด
--   แต่ละแผงยังเป็นคำสั่งซื้อและรับเงินของตัวเอง · ค่ารวบรวมและค่าส่งผู้รวบรวมตั้งเองและรับจากผู้ซื้อโดยตรง AgroLink ไม่ถือเงินและยังไม่คิดค่าธรรมเนียมส่วนนี้
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.sale_pickup') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS bundle_open boolean NOT NULL DEFAULT false;
-- ---------------------------------------------------------------- 1. ผู้รวบรวม: องค์กรที่ส่วนกลางตรวจแล้ว ตั้งจุดรวม รัศมี ราคา และเวลาตัดรอบเอง
CREATE TABLE IF NOT EXISTS market.bundler (
  org_id       uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  phone        text NOT NULL,
  address      text NOT NULL CHECK (char_length(address) BETWEEN 2 AND 300),
  province_code text NOT NULL,
  lat          numeric(9,6) NOT NULL,
  lng          numeric(9,6) NOT NULL,
  radius_m     integer NOT NULL CHECK (radius_m BETWEEN 100 AND 5000),          -- เดินรับได้ไกลจากจุดรวมแค่ไหน
  base_fee     numeric(10,2) NOT NULL CHECK (base_fee BETWEEN 0 AND 100000),
  stall_fee    numeric(10,2) NOT NULL CHECK (stall_fee BETWEEN 0 AND 100000),   -- ต่อหนึ่งแผง
  temps        text[] NOT NULL CHECK (cardinality(temps) BETWEEN 1 AND 3 AND temps <@ ARRAY['normal', 'chilled', 'frozen']),
  pay_when     text NOT NULL CHECK (pay_when IN ('before', 'after')),           -- จ่ายก่อนเริ่มรับของ หรือเมื่อของถึง
  days         smallint[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  cutoff       time NOT NULL,                                                   -- ร้านต้องพร้อมส่งมอบก่อนเวลานี้
  promptpay_id text,
  bank_name    text,
  account_no   text,
  account_name text,
  paused       boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'open', 'returned', 'blocked')),
  reason       text CHECK (char_length(reason) <= 300),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS market.bundler_area (
  org_id        uuid NOT NULL REFERENCES market.bundler(org_id),
  province_code text NOT NULL,
  price_by      text NOT NULL CHECK (price_by IN ('order', 'kg')),
  price         numeric(10,2) NOT NULL CHECK (price >= 0),
  min_charge    numeric(10,2) NOT NULL DEFAULT 0 CHECK (min_charge >= 0),
  max_kg        numeric(10,2) CHECK (max_kg > 0),                               -- ว่าง = ไม่จำกัด
  lead_days     smallint NOT NULL CHECK (lead_days BETWEEN 0 AND 7),
  arrive_from   time NOT NULL,
  arrive_to     time NOT NULL,
  PRIMARY KEY (org_id, province_code),
  CHECK (arrive_from < arrive_to)
);

-- ---------------------------------------------------------------- 2. ชุดคำสั่งซื้อที่รวมส่ง · ราคาและเงื่อนไขล็อกตอนสั่ง ของลดแล้วยอดลดได้ แต่ไม่เกินยอดที่ตกลง
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS bundle jsonb;
CREATE SEQUENCE IF NOT EXISTS market.bundle_seq;
CREATE TABLE IF NOT EXISTS market.bundle (
  bundle_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_no     text NOT NULL UNIQUE DEFAULT 'MG-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.bundle_seq')::text, 5, '0'),
  org_id        uuid NOT NULL REFERENCES market.bundler(org_id),
  quote_id      uuid NOT NULL UNIQUE REFERENCES market.quote(quote_id),
  buyer_type    text NOT NULL,
  buyer_id      uuid NOT NULL,
  buyer_name    text NOT NULL,
  deliver_to    jsonb NOT NULL,
  terms         jsonb NOT NULL,                                                 -- { base_fee, stall_fee, price_by, price, min_charge, pay_when, name, phone, address, lat, lng }
  agreed        numeric(12,2) NOT NULL CHECK (agreed >= 0),                     -- เพดานที่ผู้ซื้อเห็นตอนสั่ง
  final         numeric(12,2),                                                  -- ยอดจริง ล็อกเมื่อรถออก
  short_rule    text NOT NULL CHECK (short_rule IN ('ask', 'go')),
  short_ask     boolean NOT NULL DEFAULT false,                                 -- มีแผงขาด รอผู้ซื้อตอบ
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'out', 'delivered', 'cancelled')),
  cutoff_at     timestamptz NOT NULL,
  arrive_from   timestamptz NOT NULL,
  arrive_to     timestamptz NOT NULL,
  ask           jsonb,                                                          -- เวลาถึงใหม่ที่รอผู้ซื้อตอบ { from, to, reason }
  work_hash     text UNIQUE,                                                    -- ลิงก์คนเดินรับ เก็บเฉพาะแฮช
  worker        text CHECK (char_length(worker) <= 120),
  tries         smallint NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  vehicle       text CHECK (char_length(vehicle) <= 60),
  driver        text CHECK (char_length(driver) <= 120),
  driver_phone  text,
  temps_out     jsonb,                                                          -- อุณหภูมิที่วัดตอนออกรถ แยกตามความเย็น { chilled, frozen }
  out_at        timestamptz,
  delivered_at  timestamptz,
  receiver_name text CHECK (char_length(receiver_name) <= 120),
  closed_reason text CHECK (char_length(closed_reason) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (arrive_from < arrive_to),
  CHECK (final IS NULL OR final <= agreed)
);
CREATE INDEX IF NOT EXISTS bundle_org ON market.bundle (org_id, status, cutoff_at);
CREATE INDEX IF NOT EXISTS bundle_buyer ON market.bundle (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.bundle_sale (
  sale_id     uuid PRIMARY KEY REFERENCES market.sale(sale_id),                 -- คำสั่งซื้อหนึ่งใบรวมส่งได้ชุดเดียว
  bundle_id   uuid NOT NULL REFERENCES market.bundle(bundle_id),
  code        text NOT NULL CHECK (code ~ '^[0-9]{6}$'),                        -- ร้านให้คนเดินรับสแกน ใช้ได้ครั้งเดียว
  state       text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'picked', 'left')),   -- left = ไม่ไปกับเที่ยวนี้แล้ว
  left_why    text CHECK (left_why IN ('shop', 'buyer', 'service')),
  boxes       smallint CHECK (boxes BETWEEN 1 AND 999),
  issue       jsonb,                                                            -- ปัญหาที่พบหน้าแผง { note, at, answer }
  delivery_id uuid REFERENCES market.delivery(delivery_id),
  picked_at   timestamptz,
  picked_by   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bundle_id, code),
  CHECK ((state = 'picked') = (delivery_id IS NOT NULL AND boxes IS NOT NULL)),
  CHECK ((state = 'left') = (left_why IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS bundle_sale_bundle ON market.bundle_sale (bundle_id);
-- รูปจากหน้างาน แก้และลบไม่ได้
CREATE TABLE IF NOT EXISTS market.bundle_file (
  file_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id    uuid NOT NULL REFERENCES market.bundle(bundle_id),
  sale_id      uuid REFERENCES market.sale(sale_id),
  kind         text NOT NULL CHECK (kind IN ('pick', 'issue', 'out', 'deliver')),
  content_type text NOT NULL,
  sha256       text NOT NULL,
  storage_path text,
  data         bytea,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((storage_path IS NULL) <> (data IS NULL))
);
CREATE INDEX IF NOT EXISTS bundle_file_bundle ON market.bundle_file (bundle_id);
-- เงินระหว่างผู้ซื้อกับผู้รวบรวม โอนตรง ผู้รับยืนยัน
CREATE TABLE IF NOT EXISTS market.bundle_pay (
  pay_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id  uuid NOT NULL REFERENCES market.bundle(bundle_id),
  kind       text NOT NULL CHECK (kind IN ('pay', 'refund')),
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  method     text NOT NULL CHECK (method IN ('transfer', 'cash')),
  bank_ref   text CHECK (char_length(bank_ref) BETWEEN 3 AND 80),
  paid_on    date NOT NULL,
  status     text NOT NULL CHECK (status IN ('reported', 'confirmed', 'rejected')),
  reason     text CHECK (char_length(reason) <= 300),
  created_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (method = 'cash' OR bank_ref IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS bundle_pay_bundle ON market.bundle_pay (bundle_id);
CREATE UNIQUE INDEX IF NOT EXISTS bundle_pay_once ON market.bundle_pay (bundle_id, kind, upper(bank_ref)) WHERE status <> 'rejected';
COMMIT;

GRANT SELECT, INSERT, UPDATE ON market.bundler, market.bundle, market.bundle_sale, market.bundle_pay TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.bundler_area TO agrolink_app;
GRANT SELECT, INSERT ON market.bundle_file TO agrolink_app;
GRANT USAGE ON SEQUENCE market.bundle_seq TO agrolink_app;
SELECT 'พร้อมใช้: แผงค้าอัจฉริยะ รอบ 3' AS result, bundle_open FROM market.setting WHERE id = 1;
