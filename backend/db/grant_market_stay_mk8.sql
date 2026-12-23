-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 8 (MK8) — ที่พัก และแกนการจองกลาง — 2026-12
--   1. หมวดที่พัก 2 หมวด (ปิดไว้ก่อน) · market.branch.kind แยกที่พักออกจากสาขาของร้านค้า
--   2. ประเภทองค์กร BookingProvider และหน้าที่พนักงานต้อนรับ market.desk
--   3. market.stay_place / room_type / room_night   ที่พัก (ทีมงานอนุมัติรายแห่ง) ประเภทห้อง และจำนวนห้องรายคืน
--   4. market.booking_quote / booking / booking_night   แกนการจองกลาง (ช่วงรถเช่าจะใช้ตารางเดียวกัน)
--   5. market.booking_pay / booking_change / booking_case / booking_file   เงิน การเปลี่ยนวัน เรื่องเงินประกันและขอเงินคืน
--   6. market.fee_charge ผูกกับการจองได้ · รายได้ booking_fee ของพันธมิตรจังหวัด นับตามจังหวัดที่ตั้งของที่พัก (เริ่มที่ 0%)
-- เงินประกันเป็นยอดแยก ไม่ใช่รายได้ ไม่นำไปคิดค่าธรรมเนียม · ระบบบันทึกอย่างเดียว คู่สัญญาโอนให้กันโดยตรง
-- รันหลัง grant_market_appliance_mk7.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.job') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_appliance_mk7.sql ก่อน'; END IF;
  IF to_regclass('membership.member_business') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m2.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หมวดและชนิดของสาขา
INSERT INTO market.category (category_code, group_code, name_th, description, sort_order, created_by) VALUES
  ('stay_hotel',     'stay', 'โรงแรมและรีสอร์ต', 'ขายเป็นห้องต่อคืน ทีมงานตรวจใบอนุญาตของที่พักแต่ละแห่งก่อนเปิดจอง', 610, 'migration'),
  ('stay_community', 'stay', 'โฮมสเตย์และที่พักชุมชน', 'ขายเป็นห้องต่อคืน ทีมงานตรวจเอกสารของที่พักแต่ละแห่งก่อนเปิดจอง', 620, 'migration')
ON CONFLICT (category_code) DO NOTHING;
ALTER TABLE market.branch ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'shop';
ALTER TABLE market.branch DROP CONSTRAINT IF EXISTS branch_kind_check;
ALTER TABLE market.branch ADD CONSTRAINT branch_kind_check CHECK (kind IN ('shop', 'stay', 'rental'));
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS deposit_days smallint NOT NULL DEFAULT 3 CHECK (deposit_days BETWEEN 1 AND 30);   -- คืนเงินประกันภายในกี่วันหลังเช็กเอาต์ เกินแล้วขึ้นรายการของทีมงาน
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS dispute_days smallint NOT NULL DEFAULT 7 CHECK (dispute_days BETWEEN 1 AND 60);   -- ขอเงินคืนได้ภายในกี่วันหลังการจองจบ

-- ---------------------------------------------------------------- 2. ประเภทองค์กรและหน้าที่พนักงาน
DO $$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('identity.organization'::regclass, 'organization_org_type_check'), ('identity.organization_role'::regclass, 'organization_role_role_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''BookingProvider''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''BookingProvider''::text, '));
    END IF;
  END LOOP;
END $$;
-- ประเภทธุรกิจ M19 ในหน้าสมัครสมาชิก (lib/memberCatalog.js)
ALTER TABLE membership.member_business DROP CONSTRAINT IF EXISTS member_business_code_check;
ALTER TABLE membership.member_business ADD CONSTRAINT member_business_code_check CHECK (code ~ '^M(0[1-9]|1[0-9])$');
INSERT INTO identity.role (role_code, description) VALUES ('market.desk', 'พนักงานต้อนรับ — ดูการจอง เช็กอิน เช็กเอาต์ รับเงินสด และปิดห้องของที่พักที่ดูแล') ON CONFLICT (role_code) DO NOTHING;
CREATE OR REPLACE FUNCTION identity.set_market_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('market.manager', 'market.stock', 'market.viewer', 'market.qc', 'market.desk') THEN RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของร้านค้า: %', p_role_code; END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member WHERE member_id = p_member_id) THEN RAISE EXCEPTION 'ไม่พบพนักงาน %', p_member_id; END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'market.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_market_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_market_staff_role(uuid, text) TO agrolink_app;

-- ---------------------------------------------------------------- 3. ที่พัก ประเภทห้อง และห้องรายคืน
CREATE TABLE IF NOT EXISTS market.stay_place (
  branch_id      uuid PRIMARY KEY REFERENCES market.branch(branch_id),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  description    text CHECK (description IS NULL OR char_length(description) <= 2000),
  amenities      text[] NOT NULL DEFAULT '{}' CHECK (cardinality(amenities) <= 30),
  photos         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(photos) <= 6),
  house_rules    text CHECK (house_rules IS NULL OR char_length(house_rules) <= 1000),
  checkin_from   time NOT NULL DEFAULT '14:00',
  checkout_by    time NOT NULL DEFAULT '12:00',
  pay_when       text NOT NULL DEFAULT 'before' CHECK (pay_when IN ('before', 'arrival')),   -- before = โอนก่อนจึงยืนยัน · arrival = ยืนยันทันที จ่ายวันเข้าพัก
  hold_hours     smallint NOT NULL DEFAULT 12 CHECK (hold_hours BETWEEN 1 AND 72),           -- กันห้องรอโอนกี่ชั่วโมง
  deposit        numeric(12,2) NOT NULL DEFAULT 0 CHECK (deposit >= 0),                       -- เงินประกันต่อการจอง
  cancel_rules   jsonb NOT NULL DEFAULT '[{"days": 3, "pct": 100}]' CHECK (jsonb_typeof(cancel_rules) = 'array'),  -- ยกเลิกก่อนวันเข้าพักอย่างน้อย days วัน คืน pct % ของค่าห้อง
  noshow_pct     smallint NOT NULL DEFAULT 0 CHECK (noshow_pct BETWEEN 0 AND 100),            -- ไม่มาเข้าพัก คืนกี่ %
  noshow_hours   smallint NOT NULL DEFAULT 12 CHECK (noshow_hours BETWEEN 1 AND 48),          -- เวลาผ่อนผันนับจากเวลาเช็กอิน
  -- การอนุมัติรายแห่ง: ค่าที่ทีมงานอนุมัติแล้วเท่านั้นที่ใช้ได้ · ask = เอกสารที่ส่งมารอตรวจ
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'asked', 'approved', 'rejected', 'suspended')),
  license_kind   text CHECK (license_kind IN ('hotel', 'notice')),
  license_no     text,
  license_until  date,
  license_file   uuid REFERENCES storage.file_object(file_id),
  ask            jsonb,
  asked_at       timestamptz,
  decided_by     text,
  decided_at     timestamptz,
  decided_note   text CHECK (decided_note IS NULL OR char_length(decided_note) <= 500),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stay_place_licensed CHECK (status <> 'approved' OR (license_kind IS NOT NULL AND license_no IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS stay_place_org ON market.stay_place (org_id);
CREATE INDEX IF NOT EXISTS stay_place_ask ON market.stay_place (asked_at) WHERE ask IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.room_type (
  room_type_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id      uuid NOT NULL REFERENCES market.stay_place(branch_id),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  description    text CHECK (description IS NULL OR char_length(description) <= 1000),
  includes       text CHECK (includes IS NULL OR char_length(includes) <= 300),   -- สิ่งที่รวมในราคา
  max_guests     smallint NOT NULL CHECK (max_guests BETWEEN 1 AND 30),            -- ต่อห้อง
  rooms          smallint NOT NULL CHECK (rooms BETWEEN 0 AND 1000),               -- จำนวนห้องที่เปิดขายผ่าน AgroLink ต่อคืน
  price          numeric(12,2) NOT NULL CHECK (price > 0),                         -- ต่อห้องต่อคืน รวมภาษีและค่าบริการ
  weekend_price  numeric(12,2) CHECK (weekend_price IS NULL OR weekend_price > 0), -- คืนวันศุกร์และเสาร์
  extras         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(extras) = 'array'), -- [{ key, name, price, per: night|stay }]
  photo_url      text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS room_type_branch ON market.room_type (branch_id);
-- หนึ่งแถวต่อประเภทห้องต่อคืน สร้างเมื่อมีการตั้งค่าหรือจองคืนนั้น · ยอดรวมเกินจำนวนห้องไม่ได้ที่ระดับฐานข้อมูล
CREATE TABLE IF NOT EXISTS market.room_night (
  room_type_id  uuid NOT NULL REFERENCES market.room_type(room_type_id),
  stay_date     date NOT NULL,
  capacity      smallint NOT NULL CHECK (capacity >= 0),
  blocked       smallint NOT NULL DEFAULT 0 CHECK (blocked >= 0),      -- ปิดเองหรือขายช่องทางอื่น
  held          smallint NOT NULL DEFAULT 0 CHECK (held >= 0),
  confirmed     smallint NOT NULL DEFAULT 0 CHECK (confirmed >= 0),
  price         numeric(12,2) CHECK (price IS NULL OR price > 0),      -- ราคาเฉพาะคืนนั้น
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_type_id, stay_date),
  CONSTRAINT room_night_fits CHECK (blocked + held + confirmed <= capacity)
);
-- ห้องว่างและราคาของแต่ละคืน ตั้งแต่วันเข้าพักถึงคืนก่อนวันออก
CREATE OR REPLACE FUNCTION market.stay_nights(p_room uuid, p_from date, p_to date) RETURNS TABLE (stay_date date, price numeric, free integer) LANGUAGE sql STABLE AS $$
  SELECT d::date, COALESCE(n.price, CASE WHEN extract(dow FROM d) IN (5, 6) THEN r.weekend_price END, r.price), COALESCE(n.capacity - n.blocked - n.held - n.confirmed, r.rooms)::int
    FROM market.room_type r CROSS JOIN generate_series(p_from::timestamp, (p_to - 1)::timestamp, interval '1 day') d
    LEFT JOIN market.room_night n ON n.room_type_id = r.room_type_id AND n.stay_date = d::date WHERE r.room_type_id = p_room ORDER BY 1
$$;

-- ---------------------------------------------------------------- 4. แกนการจองกลาง
CREATE SEQUENCE IF NOT EXISTS market.booking_seq;
CREATE TABLE IF NOT EXISTS market.booking_quote (
  quote_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_type  text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id    uuid NOT NULL,
  data        jsonb NOT NULL,                                          -- ราคาและเงื่อนไขที่ผู้จองเห็น
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS booking_quote_buyer ON market.booking_quote (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.booking (
  booking_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_no      text NOT NULL UNIQUE DEFAULT 'BK-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.booking_seq')::text, 5, '0'),
  quote_id        uuid UNIQUE,
  kind            text NOT NULL CHECK (kind IN ('stay', 'rental')),
  buyer_type      text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id        uuid NOT NULL,
  buyer_name      text NOT NULL,
  org_id          uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id       uuid NOT NULL REFERENCES market.branch(branch_id),
  region_code     text NOT NULL,                                       -- จังหวัดที่ตั้ง ณ วันจอง (ใช้นับส่วนแบ่ง)
  category_code   text NOT NULL REFERENCES market.category(category_code),
  room_type_id    uuid REFERENCES market.room_type(room_type_id),
  item_name       text NOT NULL,
  start_at        timestamptz NOT NULL,
  end_at          timestamptz NOT NULL,
  start_on        date NOT NULL,
  end_on          date NOT NULL,
  qty             smallint NOT NULL CHECK (qty BETWEEN 1 AND 100),     -- จำนวนห้อง
  guests          smallint NOT NULL CHECK (guests BETWEEN 1 AND 999),
  guest_name      text NOT NULL CHECK (char_length(guest_name) BETWEEN 2 AND 120),
  guest_phone     text NOT NULL,
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL CHECK (status IN ('held', 'confirmed', 'in_service', 'completed', 'cancelled', 'no_show', 'expired')),
  hold_until      timestamptz,
  pay_when        text NOT NULL CHECK (pay_when IN ('before', 'arrival')),
  price           jsonb NOT NULL,                                      -- { nights: [{ date, price }], extras: [...] } ที่ผู้จองยอมรับ
  policy          jsonb NOT NULL,                                      -- เงื่อนไขยกเลิก ไม่มา และเวลาเข้าออกที่ผู้จองยอมรับ
  base_amount     numeric(14,2) NOT NULL CHECK (base_amount >= 0),     -- ค่าห้อง
  extra_amount    numeric(14,2) NOT NULL DEFAULT 0 CHECK (extra_amount >= 0),
  charge          numeric(14,2) NOT NULL CHECK (charge >= 0),          -- ยอดที่ผู้จองต้องจ่ายตอนนี้ (หลังหักยกเลิกและคืนเงิน)
  returned        numeric(14,2) NOT NULL DEFAULT 0 CHECK (returned >= 0), -- ส่วนที่ตกลงคืนหลังใช้บริการ
  deposit         numeric(12,2) NOT NULL DEFAULT 0 CHECK (deposit >= 0),
  deposit_kept    numeric(12,2) NOT NULL DEFAULT 0 CHECK (deposit_kept >= 0),
  fee_percent     numeric(5,2) NOT NULL DEFAULT 0 CHECK (fee_percent BETWEEN 0 AND 20),
  unit_names      text[] NOT NULL DEFAULT '{}',                        -- เลขห้องที่ส่งมอบ
  started_at      timestamptz,
  finished_at     timestamptz,
  used_nights     smallint,
  closed_reason   text CHECK (closed_reason IS NULL OR char_length(closed_reason) <= 500),
  closed_by       text,                                                -- buyer · seller · system
  closed_at       timestamptz,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_range CHECK (end_at > start_at AND end_on > start_on),
  CONSTRAINT booking_deposit CHECK (deposit_kept <= deposit),
  CONSTRAINT booking_stay CHECK (kind <> 'stay' OR room_type_id IS NOT NULL),
  CONSTRAINT booking_hold CHECK (status <> 'held' OR hold_until IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS booking_buyer ON market.booking (buyer_type, buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS booking_org ON market.booking (org_id, branch_id, start_on);
CREATE INDEX IF NOT EXISTS booking_hold_idx ON market.booking (hold_until) WHERE status = 'held';
CREATE TABLE IF NOT EXISTS market.booking_night (
  booking_id    uuid NOT NULL REFERENCES market.booking(booking_id),
  stay_date     date NOT NULL,
  room_type_id  uuid NOT NULL REFERENCES market.room_type(room_type_id),
  qty           smallint NOT NULL CHECK (qty > 0),
  price         numeric(12,2) NOT NULL CHECK (price >= 0),
  state         text NOT NULL CHECK (state IN ('held', 'confirmed', 'released')),
  PRIMARY KEY (booking_id, stay_date)
);
CREATE INDEX IF NOT EXISTS booking_night_room ON market.booking_night (room_type_id, stay_date) WHERE state <> 'released';

-- ---------------------------------------------------------------- 5. เงิน การเปลี่ยนแปลง และเรื่องที่ต้องตกลงกัน
CREATE TABLE IF NOT EXISTS market.booking_pay (
  pay_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES market.booking(booking_id),
  kind        text NOT NULL CHECK (kind IN ('pay', 'refund')),
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  method      text NOT NULL DEFAULT 'transfer' CHECK (method IN ('transfer', 'cash')),
  paid_on     date NOT NULL,
  bank_ref    text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  late        boolean NOT NULL DEFAULT false,                          -- แจ้งหลังการจองหมดสิทธิ์แล้ว
  status      text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected')),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_by  text,
  decided_at  timestamptz,
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 300),
  CONSTRAINT booking_pay_ref CHECK (method = 'cash' OR bank_ref IS NOT NULL),
  CONSTRAINT booking_pay_decided CHECK ((status = 'reported') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_pay_once ON market.booking_pay (booking_id, kind, bank_ref) WHERE bank_ref IS NOT NULL AND status <> 'rejected';
CREATE INDEX IF NOT EXISTS booking_pay_refs ON market.booking_pay (bank_ref) WHERE bank_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.booking_change (
  change_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES market.booking(booking_id),
  side        text NOT NULL CHECK (side IN ('buyer', 'seller')),
  data        jsonb NOT NULL,                                          -- ห้อง วัน และราคาใหม่ที่เสนอ
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 500),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn')),
  answer      text CHECK (answer IS NULL OR char_length(answer) <= 500),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_change_one ON market.booking_change (booking_id) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS market.booking_case (
  case_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id    uuid NOT NULL REFERENCES market.booking(booking_id),
  kind          text NOT NULL CHECK (kind IN ('deduct', 'refund')),    -- deduct ที่พักขอหักเงินประกัน · refund ผู้จองขอเงินคืน
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  agreed        numeric(14,2) CHECK (agreed IS NULL OR (agreed >= 0 AND agreed <= amount)),
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn', 'escalated', 'decided')),
  answer        text CHECK (answer IS NULL OR char_length(answer) <= 500),
  decided_by    text,                                                  -- buyer · seller · team:<ชื่อ> (ผู้เสนอหักอนุมัติเองไม่ได้)
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  escalated_at  timestamptz,
  decided_at    timestamptz,
  CONSTRAINT booking_case_agreed CHECK (status NOT IN ('accepted', 'decided') OR agreed IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_case_one ON market.booking_case (booking_id, kind) WHERE status IN ('open', 'declined', 'escalated');
CREATE INDEX IF NOT EXISTS booking_case_team ON market.booking_case (escalated_at) WHERE status = 'escalated';
CREATE TABLE IF NOT EXISTS market.booking_file (
  booking_id  uuid NOT NULL REFERENCES market.booking(booking_id),
  file_id     uuid NOT NULL REFERENCES storage.file_object(file_id),
  purpose     text NOT NULL CHECK (purpose IN ('payment', 'change', 'case', 'start', 'finish')),
  ref_id      uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (booking_id, file_id)
);
-- ยอดเงินของการจอง: due = ค่าบริการที่ต้องจ่าย · hold = เงินประกันที่ผู้ให้บริการถือได้ตอนนี้ · balance บวก = ผู้จองค้างจ่าย ลบ = ต้องคืนผู้จอง
-- ยกเลิกหรือไม่มา: เก็บได้ไม่เกินเงินที่รับไว้แล้ว ระบบไม่สร้างหนี้ค่าปรับให้ผู้จอง
CREATE OR REPLACE VIEW market.v_booking_money AS
SELECT b.booking_id, x.due, x.hold, x.due + x.hold AS total, p.paid, p.pending, p.pending_refund, x.due + x.hold - p.paid AS balance
  FROM market.booking b
  CROSS JOIN LATERAL (SELECT COALESCE(sum(CASE WHEN y.kind = 'pay' THEN y.amount ELSE -y.amount END) FILTER (WHERE y.status = 'confirmed'), 0) AS paid,
      COALESCE(sum(y.amount) FILTER (WHERE y.status = 'reported' AND y.kind = 'pay'), 0) AS pending, COALESCE(sum(y.amount) FILTER (WHERE y.status = 'reported' AND y.kind = 'refund'), 0) AS pending_refund
      FROM market.booking_pay y WHERE y.booking_id = b.booking_id) p
  CROSS JOIN LATERAL (SELECT GREATEST(CASE WHEN b.status IN ('cancelled', 'no_show', 'expired') THEN LEAST(b.charge, p.paid) ELSE b.charge END, 0) AS due,
      CASE WHEN b.status IN ('held', 'confirmed', 'in_service') THEN b.deposit
           ELSE LEAST(GREATEST(b.deposit_kept, COALESCE((SELECT k.amount FROM market.booking_case k WHERE k.booking_id = b.booking_id AND k.kind = 'deduct' AND k.status IN ('open', 'declined', 'escalated')), 0)), b.deposit) END AS hold) x;

-- ---------------------------------------------------------------- 6. ค่าธรรมเนียมและส่วนแบ่ง
ALTER TABLE market.fee_charge ALTER COLUMN sale_id DROP NOT NULL;
ALTER TABLE market.fee_charge ADD COLUMN IF NOT EXISTS booking_id uuid REFERENCES market.booking(booking_id);
ALTER TABLE market.fee_charge DROP CONSTRAINT IF EXISTS fee_charge_source;
ALTER TABLE market.fee_charge ADD CONSTRAINT fee_charge_source CHECK (num_nonnulls(sale_id, booking_id) = 1);
CREATE UNIQUE INDEX IF NOT EXISTS fee_charge_booking_one ON market.fee_charge (booking_id) WHERE booking_id IS NOT NULL AND status <> 'reversed';
DO $$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('provincial.share_rule'::regclass, 'share_rule_revenue_type_check'), ('provincial.statement_line'::regclass, 'statement_line_revenue_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''booking_fee''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''booking_fee''::text, '));
    END IF;
  END LOOP;
END $$;
INSERT INTO provincial.share_rule (revenue_type, share_percent, effective_from, created_by, note)
SELECT 'booking_fee', 0, DATE '2020-01-01', 'migration', 'ค่าเริ่มต้น — ทีมงานตั้งอัตราจริงในหน้าแอดมิน'
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_rule WHERE revenue_type = 'booking_fee' AND agent_org_id IS NULL);
INSERT INTO provincial.share_policy (revenue_type, version_no, mode, effective_from, created_by, note)
SELECT 'booking_fee', 1, 'payer', DATE '2020-01-01', 'migration', 'ตั้งต้น — นับจังหวัดที่ตั้งของที่พักฝ่ายเดียว'
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_policy WHERE revenue_type = 'booking_fee');

GRANT SELECT, INSERT, UPDATE ON market.stay_place, market.room_type, market.room_night, market.booking_quote, market.booking, market.booking_night, market.booking_pay, market.booking_change, market.booking_case TO agrolink_app;
GRANT DELETE ON market.booking_quote, market.booking_night TO agrolink_app;
GRANT SELECT, INSERT ON market.booking_file TO agrolink_app;
GRANT SELECT ON market.v_booking_money TO agrolink_app;
GRANT USAGE ON SEQUENCE market.booking_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.stay_nights(uuid, date, date) TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 8 (ที่พัก)' AS result, (SELECT count(*) FROM market.category WHERE group_code = 'stay') AS new_categories, (SELECT count(*) FROM market.stay_place) AS places,
  (SELECT count(*) FROM market.booking) AS bookings, (SELECT count(*) FROM market.switch s JOIN market.category k USING (category_code) WHERE k.group_code = 'stay' AND s.enabled) AS new_switches_on;
