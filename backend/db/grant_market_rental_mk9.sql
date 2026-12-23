-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 9 (MK9) — รถเช่าขับเอง — 2026-12
--   1. หมวดรถเช่า 2 หมวด (ปิดไว้ก่อน) · จุดรับรถใช้ market.stay_place ร่วมกับที่พัก (ทีมงานอนุมัติรายแห่ง) แยกด้วย branch.kind = 'rental'
--   2. market.car_type / car      รุ่นรถกับราคา และรถรายคัน (ทะเบียน เลขไมล์ น้ำมัน วันหมดอายุภาษีและ พ.ร.บ.)
--   3. market.car_slot            ช่วงเวลาที่รถไม่ว่าง รวมเวลาเตรียมรถ — เวลาซ้อนถูกปฏิเสธที่ระดับฐานข้อมูล
--   4. market.car_handover        สภาพรถตอนรับและตอนคืน ยืนยันทั้งสองฝ่าย
--   5. ต่อเติม market.booking / booking_case ให้รองรับรถเช่า (ตารางเงิน การเปลี่ยน และเงินประกันใช้ชุดเดียวกับที่พัก)
-- แยกจากรถขนส่งสินค้าของ AgroLink ทั้งหมด (ไม่ใช้ตาราง logistics / procurement.transport_job)
-- รันหลัง grant_market_stay_mk8.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.booking') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_stay_mk8.sql ก่อน'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------- 1. หมวดและจุดรับรถ
INSERT INTO market.category (category_code, group_code, name_th, description, sort_order, created_by) VALUES
  ('rental_car',        'rental', 'รถยนต์ให้เช่าขับเอง', 'เช่าเป็นวันหรือชั่วโมง จองเป็นรายคัน ทีมงานตรวจเอกสารของจุดรับรถก่อนเปิดจอง', 710, 'migration'),
  ('rental_motorcycle', 'rental', 'รถจักรยานยนต์ให้เช่า', 'เช่าเป็นวันหรือชั่วโมง จองเป็นรายคัน ทีมงานตรวจเอกสารของจุดรับรถก่อนเปิดจอง', 720, 'migration')
ON CONFLICT (category_code) DO NOTHING;
ALTER TABLE market.stay_place ALTER COLUMN category_code DROP NOT NULL;                    -- จุดรับรถ: หมวดอยู่ที่รุ่นรถ
ALTER TABLE market.stay_place DROP CONSTRAINT IF EXISTS stay_place_license_kind_check;
ALTER TABLE market.stay_place ADD CONSTRAINT stay_place_license_kind_check CHECK (license_kind IN ('hotel', 'notice', 'rental'));
ALTER TABLE market.stay_place ADD COLUMN IF NOT EXISTS prep_minutes  smallint NOT NULL DEFAULT 60 CHECK (prep_minutes BETWEEN 0 AND 1440);  -- เวลาเตรียมรถก่อนรอบถัดไป
ALTER TABLE market.stay_place ADD COLUMN IF NOT EXISTS grace_minutes smallint NOT NULL DEFAULT 30 CHECK (grace_minutes BETWEEN 0 AND 720);  -- คืนช้าไม่เกินนี้ไม่คิดค่าเกินเวลา
ALTER TABLE market.stay_place ADD COLUMN IF NOT EXISTS returns       jsonb NOT NULL DEFAULT '[]';                                            -- [{ branch_id, fee }] คืนรถที่จุดอื่นได้
ALTER TABLE market.stay_place ADD COLUMN IF NOT EXISTS driver_rules  text CHECK (driver_rules IS NULL OR char_length(driver_rules) <= 500);  -- เกณฑ์ผู้ขับและเอกสาร
ALTER TABLE market.stay_place DROP CONSTRAINT IF EXISTS stay_place_returns;
ALTER TABLE market.stay_place ADD CONSTRAINT stay_place_returns CHECK (jsonb_typeof(returns) = 'array');

-- ---------------------------------------------------------------- 2. รุ่นรถและรถรายคัน
CREATE TABLE IF NOT EXISTS market.car_type (
  car_type_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  body           text NOT NULL CHECK (body IN ('sedan', 'suv', 'pickup', 'van', 'motorcycle', 'other')),
  seats          smallint NOT NULL CHECK (seats BETWEEN 1 AND 30),
  gear           text NOT NULL CHECK (gear IN ('auto', 'manual')),
  fuel           text NOT NULL CHECK (fuel IN ('gasoline', 'diesel', 'hybrid', 'ev')),
  description    text CHECK (description IS NULL OR char_length(description) <= 1000),
  day_price      numeric(12,2) NOT NULL CHECK (day_price > 0),                -- ต่อคันต่อรอบ 24 ชั่วโมง รวมภาษีและค่าบริการ
  hour_price     numeric(12,2) NOT NULL CHECK (hour_price > 0),               -- ชั่วโมงที่เกินรอบ และค่าเกินเวลา (รวมแล้วไม่เกินราคาหนึ่งวัน)
  km_per_day     integer CHECK (km_per_day IS NULL OR km_per_day > 0),        -- ว่าง = ไม่จำกัดระยะทาง
  km_price       numeric(8,2) NOT NULL DEFAULT 0 CHECK (km_price >= 0),       -- กิโลเมตรที่เกิน
  fuel_price     numeric(8,2) NOT NULL DEFAULT 0 CHECK (fuel_price >= 0),     -- ค่าน้ำมันหรือค่าชาร์จที่ขาดต่อ 1 ใน 8 ถัง
  coverage       text NOT NULL CHECK (char_length(coverage) BETWEEN 5 AND 1000),   -- ความคุ้มครอง
  exclusions     text CHECK (exclusions IS NULL OR char_length(exclusions) <= 1000), -- ข้อยกเว้น
  excess         numeric(12,2) NOT NULL DEFAULT 0 CHECK (excess >= 0),        -- ค่าเสียหายส่วนแรกที่ผู้เช่ารับ
  deposit        numeric(12,2) NOT NULL DEFAULT 0 CHECK (deposit >= 0),       -- เงินประกันต่อคัน
  extras         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(extras) = 'array'),
  photo_url      text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS car_type_org ON market.car_type (org_id);
CREATE TABLE IF NOT EXISTS market.car (
  car_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  car_type_id    uuid NOT NULL REFERENCES market.car_type(car_type_id),
  branch_id      uuid NOT NULL REFERENCES market.stay_place(branch_id),       -- จุดที่รถจอดอยู่ตอนนี้
  plate          text NOT NULL CHECK (char_length(plate) BETWEEN 2 AND 40),
  plate_key      text GENERATED ALWAYS AS (upper(regexp_replace(plate, '[\s\-.]', '', 'g'))) STORED,
  color          text CHECK (color IS NULL OR char_length(color) <= 40),
  odometer       integer NOT NULL DEFAULT 0 CHECK (odometer >= 0),
  fuel_level     smallint NOT NULL DEFAULT 8 CHECK (fuel_level BETWEEN 0 AND 8),
  tax_until      date NOT NULL,                                               -- ภาษีประจำปี
  act_until      date NOT NULL,                                               -- พ.ร.บ.
  insured_until  date,                                                        -- ประกันภาคสมัครใจ
  status         text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'out', 'check', 'repair', 'off')),  -- check = คืนแล้วรอตรวจ
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS car_plate_once ON market.car (plate_key) WHERE status <> 'off';   -- รถคันเดียวลงประกาศได้ร้านเดียว
CREATE INDEX IF NOT EXISTS car_branch ON market.car (branch_id, car_type_id);

-- ---------------------------------------------------------------- 3. แกนการจองรองรับรถเช่า
ALTER TABLE market.booking ADD COLUMN IF NOT EXISTS car_type_id      uuid REFERENCES market.car_type(car_type_id);
ALTER TABLE market.booking ADD COLUMN IF NOT EXISTS return_branch_id uuid REFERENCES market.branch(branch_id);
ALTER TABLE market.booking ADD COLUMN IF NOT EXISTS used_amount      numeric(14,2) CHECK (used_amount IS NULL OR used_amount >= 0);   -- ค่าเช่าของเวลาที่ใช้จริง (ฐานค่าธรรมเนียม)
ALTER TABLE market.booking ADD COLUMN IF NOT EXISTS late_told_at     timestamptz;
ALTER TABLE market.booking DROP CONSTRAINT IF EXISTS booking_range;
ALTER TABLE market.booking ADD CONSTRAINT booking_range CHECK (end_at > start_at AND (end_on > start_on OR (kind = 'rental' AND end_on = start_on)));
ALTER TABLE market.booking DROP CONSTRAINT IF EXISTS booking_rental;
ALTER TABLE market.booking ADD CONSTRAINT booking_rental CHECK (kind <> 'rental' OR (car_type_id IS NOT NULL AND return_branch_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS booking_late ON market.booking (end_at) WHERE kind = 'rental' AND status = 'in_service';
ALTER TABLE market.booking_case ADD COLUMN IF NOT EXISTS items jsonb;   -- [{ kind: late|km|fuel|damage, label, amount, ok }] · ok = ผู้เช่ายอมรับรายการนี้แล้ว

CREATE TABLE IF NOT EXISTS market.car_slot (
  slot_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  car_id      uuid NOT NULL REFERENCES market.car(car_id),
  booking_id  uuid REFERENCES market.booking(booking_id),
  busy        tstzrange NOT NULL,                                       -- ต้นรวม ปลายไม่รวม · ปลาย = เวลาคืน + เวลาเตรียมรถ
  ends_at     timestamptz NOT NULL,                                     -- เวลาคืนตามกำหนด
  to_branch   uuid NOT NULL REFERENCES market.branch(branch_id),        -- รถจะอยู่ที่ไหนหลังช่วงนี้
  state       text NOT NULL CHECK (state IN ('held', 'confirmed', 'repair', 'released')),
  note        text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT car_slot_range CHECK (NOT isempty(busy) AND lower(busy) IS NOT NULL AND upper(busy) IS NOT NULL),
  CONSTRAINT car_slot_repair CHECK ((booking_id IS NULL) = (state = 'repair') OR state = 'released'),
  CONSTRAINT car_no_overlap EXCLUDE USING gist (car_id WITH =, busy WITH &&) WHERE (state <> 'released')
);
CREATE INDEX IF NOT EXISTS car_slot_booking ON market.car_slot (booking_id) WHERE booking_id IS NOT NULL;
-- รถจะจอดอยู่ที่ไหน ณ เวลา p_at (ดูจากการจองที่ยังไม่จบ) · p_skip = ไม่นับการจองนี้ (ใช้ตอนเปลี่ยนวัน)
CREATE OR REPLACE FUNCTION market.car_at(p_car uuid, p_at timestamptz, p_skip uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT s.to_branch FROM market.car_slot s WHERE s.car_id = p_car AND s.state IN ('held', 'confirmed') AND upper(s.busy) > now() AND lower(s.busy) < p_at AND s.booking_id IS DISTINCT FROM p_skip ORDER BY lower(s.busy) DESC LIMIT 1), (SELECT branch_id FROM market.car WHERE car_id = p_car))
$$;

-- ---------------------------------------------------------------- 4. รับและคืนรถ
CREATE TABLE IF NOT EXISTS market.car_handover (
  handover_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   uuid NOT NULL REFERENCES market.booking(booking_id),
  car_id       uuid NOT NULL REFERENCES market.car(car_id),
  side         text NOT NULL CHECK (side IN ('out', 'back')),
  odometer     integer NOT NULL CHECK (odometer >= 0),
  fuel_level   smallint NOT NULL CHECK (fuel_level BETWEEN 0 AND 8),
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  driver       jsonb,                                                   -- ตอนรับรถ: { name, license_last4, license_until } ไม่เก็บเลขใบขับขี่เต็มและไม่เก็บสำเนา
  at           timestamptz NOT NULL DEFAULT now(),
  created_by   text NOT NULL,
  buyer_ok_at  timestamptz,
  buyer_note   text CHECK (buyer_note IS NULL OR char_length(buyer_note) <= 500),
  UNIQUE (booking_id, car_id, side)
);

GRANT SELECT, INSERT, UPDATE ON market.car_type, market.car, market.car_slot, market.car_handover TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.car_at(uuid, timestamptz, uuid) TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 9 (รถเช่า)' AS result, (SELECT count(*) FROM market.category WHERE group_code = 'rental') AS new_categories, (SELECT count(*) FROM market.car) AS cars,
  (SELECT count(*) FROM market.booking WHERE kind = 'rental') AS rentals, (SELECT count(*) FROM market.switch s JOIN market.category k USING (category_code) WHERE k.group_code = 'rental' AND s.enabled) AS new_switches_on;
