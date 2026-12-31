-- เที่ยวกลับของคิวรถ (มหาชัย ช่วง 3): รถที่ส่งของเสร็จแล้วรับหมู/ไก่กลับ เมื่อผ่านเอกสาร อุณหภูมิ การล้างรถ เวลา และระยะอ้อม (DEPLOY 176)
-- รันหลัง grant_queue_notice_mh2.sql · รันซ้ำได้ · ไม่แก้เที่ยว ใบส่งของ งานขนส่ง หรือคำสั่งซื้อเดิม
-- ทุกคิวเริ่มที่ปิด · รายการเอกสาร ระยะอ้อม อายุการล้างรถ และเวลาตอบรับ ส่วนกลางกำหนดเองทั้งหมด ยังไม่กำหนด = เปิดให้คิวไม่ได้
-- รันแล้วอย่ารัน grant_queue_bills_mh1.sql ซ้ำ (และไฟล์ที่ห้ามรันหลัง mh1 ยังห้ามเหมือนเดิม)
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.queue_bill_notice') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_queue_notice_mh2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. ส่วนกลางกำหนดเงื่อนไขและเปิดทีละคิว
ALTER TABLE logistics.queue_bill_access ADD COLUMN IF NOT EXISTS returns boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS logistics.queue_return_setting (
  only_one        boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  cargo_types     text[] NOT NULL DEFAULT '{pork,chicken}' CHECK (cardinality(cargo_types) BETWEEN 1 AND 4 AND cargo_types <@ '{pork,chicken,seafood,frozen}'::text[]),
  allow_direct    boolean NOT NULL DEFAULT false,                                  -- รวมงานเรียกรถตรงที่ไม่มีคำสั่งซื้อในระบบ
  max_detour_km   numeric(7,1) CHECK (max_detour_km BETWEEN 0 AND 1000),           -- ว่าง = ยังไม่กำหนด
  clean_hours     smallint CHECK (clean_hours BETWEEN 1 AND 168),                  -- ล้างรถแล้วต้องรับของภายในกี่ชั่วโมง
  answer_minutes  smallint CHECK (answer_minutes BETWEEN 5 AND 1440),              -- เจ้าของรถตอบรับภายในกี่นาที
  w_route         smallint NOT NULL DEFAULT 40 CHECK (w_route BETWEEN 0 AND 100),
  w_cost          smallint NOT NULL DEFAULT 30 CHECK (w_cost BETWEEN 0 AND 100),
  w_time          smallint NOT NULL DEFAULT 20 CHECK (w_time BETWEEN 0 AND 100),
  w_trust         smallint NOT NULL DEFAULT 10 CHECK (w_trust BETWEEN 0 AND 100),
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (w_route + w_cost + w_time + w_trust = 100)
);
INSERT INTO logistics.queue_return_setting DEFAULT VALUES ON CONFLICT DO NOTHING;

-- เอกสารที่ต้องมี: truck = เอกสารของรถ ส่วนกลางตรวจและมีวันหมดอายุ · cargo = เอกสารที่มากับสินค้า ตรวจที่จุดรับก่อนขึ้นรถ
CREATE TABLE IF NOT EXISTS logistics.queue_return_doc (
  doc_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cargo_type  text NOT NULL CHECK (cargo_type IN ('pork', 'chicken', 'seafood', 'frozen')),
  holder      text NOT NULL CHECK (holder IN ('truck', 'cargo')),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),
  active      boolean NOT NULL DEFAULT true,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS queue_return_doc_name ON logistics.queue_return_doc (cargo_type, holder, lower(name)) WHERE active;
CREATE TABLE IF NOT EXISTS logistics.queue_return_truck_doc (
  truck_doc_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_vehicle_id  uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  name                text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),   -- ชื่อเดียวกับรายการ จึงใช้ร่วมกันได้ทุกชนิดสินค้า
  number              text CHECK (char_length(number) BETWEEN 2 AND 60),
  valid_until         date NOT NULL,
  status              text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'ok', 'rejected', 'replaced')),
  reason              text CHECK (char_length(reason) BETWEEN 3 AND 300),
  sent_by             text NOT NULL,
  decided_by          text,
  decided_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'rejected' OR reason IS NOT NULL),
  CHECK (status IN ('waiting', 'replaced') OR decided_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS queue_return_truck_doc_live ON logistics.queue_return_truck_doc (carrier_vehicle_id, lower(name), status) WHERE status IN ('waiting', 'ok');
CREATE INDEX IF NOT EXISTS queue_return_truck_doc_wait ON logistics.queue_return_truck_doc (created_at) WHERE status = 'waiting';

-- ---------------------------------------------------------------- 2. เที่ยวกลับผูกกับเที่ยวขาไป
CREATE TABLE IF NOT EXISTS logistics.queue_return_leg (
  leg_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id             uuid NOT NULL UNIQUE REFERENCES logistics.queue_trip(trip_id),
  queue_id            uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  member_id           uuid NOT NULL REFERENCES logistics.truck_queue_member(member_id),
  org_id              uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id  uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),   -- closed = ไม่หางานแล้ว รถกลับตามแผนเดิม
  from_lat            double precision NOT NULL CHECK (from_lat BETWEEN -90 AND 90),
  from_lng            double precision NOT NULL CHECK (from_lng BETWEEN -180 AND 180),
  to_lat              double precision NOT NULL CHECK (to_lat BETWEEN -90 AND 90),
  to_lng              double precision NOT NULL CHECK (to_lng BETWEEN -180 AND 180),
  free_at             timestamptz NOT NULL,
  back_by             timestamptz NOT NULL,
  detour_km           numeric(7,1) NOT NULL CHECK (detour_km >= 0),
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (back_by > free_at)
);
CREATE INDEX IF NOT EXISTS queue_return_leg_queue ON logistics.queue_return_leg (queue_id, created_at DESC);

-- บันทึกการล้างรถ: มีรูปและชื่อผู้ตรวจ · คนขับส่งมา คิวต้องตรวจรูปก่อน · แก้ย้อนหลังไม่ได้ ล้างใหม่ = แถวใหม่
CREATE TABLE IF NOT EXISTS logistics.queue_return_clean (
  clean_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  leg_id      uuid NOT NULL REFERENCES logistics.queue_return_leg(leg_id),
  cleaned_at  timestamptz NOT NULL,
  method      text NOT NULL CHECK (method IN ('wash', 'wash_disinfect')),
  place       text CHECK (char_length(place) BETWEEN 2 AND 150),
  inspector   text NOT NULL CHECK (char_length(inspector) BETWEEN 2 AND 120),
  status      text NOT NULL CHECK (status IN ('waiting', 'ok', 'again')),
  reason      text CHECK (char_length(reason) BETWEEN 3 AND 300),
  created_by  text NOT NULL,
  decided_by  text,
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'again' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS queue_return_clean_leg ON logistics.queue_return_clean (leg_id, created_at DESC);

-- งานที่เสนอหรือรับแล้ว: offered = รอเจ้าของรถตอบ · taken = จองรถและรับงานแล้ว · งานขนส่งเป็นคนละใบกับขาไปเสมอ
CREATE TABLE IF NOT EXISTS logistics.queue_return_match (
  match_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  leg_id        uuid NOT NULL REFERENCES logistics.queue_return_leg(leg_id),
  job_id        uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  state         text NOT NULL CHECK (state IN ('offered', 'taken', 'declined', 'expired', 'withdrawn', 'cancelled')),
  price         numeric(12,2) NOT NULL CHECK (price > 0),
  score         numeric(5,1),
  plan          jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at    timestamptz,
  reason        text CHECK (char_length(reason) BETWEEN 2 AND 300),
  check_docs    jsonb,                                                            -- ตรวจที่จุดรับก่อนขึ้นของ
  check_temp_c  numeric(4,1) CHECK (check_temp_c BETWEEN -40 AND 60),
  check_person  text CHECK (char_length(check_person) BETWEEN 2 AND 120),
  checked_by    text,
  checked_at    timestamptz,
  created_by    text NOT NULL,
  answered_by   text,
  answered_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'offered' OR expires_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS queue_return_match_leg ON logistics.queue_return_match (leg_id) WHERE state IN ('offered', 'taken');
CREATE UNIQUE INDEX IF NOT EXISTS queue_return_match_job ON logistics.queue_return_match (job_id) WHERE state = 'taken';
CREATE INDEX IF NOT EXISTS queue_return_match_org ON logistics.queue_return_match (org_id, created_at DESC);

-- ---------------------------------------------------------------- 3. รูปหลักฐานใช้ที่เก็บไฟล์เดิม
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return', 'border_from', 'border_to', 'border_release', 'border_permit', 'extra', 'claim', 'payment', 'market_job_before', 'market_job_after', 'local_job', 'queue_bill', 'return_doc', 'return_clean', 'return_check'));

GRANT SELECT, INSERT, UPDATE ON logistics.queue_return_setting, logistics.queue_return_doc, logistics.queue_return_truck_doc, logistics.queue_return_leg, logistics.queue_return_clean, logistics.queue_return_match TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: เที่ยวกลับของคิวรถ' AS result, (SELECT count(*) FROM logistics.queue_bill_access WHERE returns) AS queues_open, (SELECT count(*) FROM logistics.queue_return_doc WHERE active) AS documents;
