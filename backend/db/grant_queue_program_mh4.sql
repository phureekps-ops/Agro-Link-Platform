-- ผลโครงการมหาชัยเทียบเป้าหมาย คะแนนจากผู้รับ และผู้ช่วยหาของสำหรับผู้ซื้อ (มหาชัย ช่วง 4 · DEPLOY 177)
-- รันหลัง grant_queue_return_mh3.sql · รันซ้ำได้ · ไม่แก้ใบส่งของ คำสั่งซื้อ หรือสมาชิกเดิม · เป้าหมายที่แก้แล้วไม่ถูกเขียนทับ
-- ผู้ช่วยหาของเริ่มที่ปิด ส่วนกลางเปิดเอง · เป้าหมายตั้งต้นมาจาก SDS Mahachai V1.0 ข้อ 16 และ 18 เป็นตัวเลขวางแผน แก้ได้
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.queue_return_match') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_queue_return_mh3.sql ก่อน'; END IF;
  IF to_regclass('market.list_read') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp3.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. ช่วงโครงการและเป้าหมาย
CREATE TABLE IF NOT EXISTS logistics.queue_program (
  only_one    boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  start_on    date NOT NULL,
  end_on      date NOT NULL,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_on > start_on AND end_on - start_on <= 1100)
);
INSERT INTO logistics.queue_program (name, start_on, end_on) VALUES ('AgroLink Mahachai Seafood Network', '2027-01-01', '2027-06-30') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS logistics.queue_target (
  kpi         text NOT NULL CHECK (kpi IN ('queues', 'buyers', 'sellers', 'trucks', 'provinces', 'bills', 'on_time', 'retention', 'satisfied', 'gmv', 'links', 'return_routes', 'return_trips', 'return_fill', 'fees', 'incidents')),
  due_on      date NOT NULL,
  target      numeric(14,2) NOT NULL CHECK (target >= 0),
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kpi, due_on)
);
INSERT INTO logistics.queue_target (kpi, due_on, target, updated_by)
SELECT v.kpi, v.due_on::date, v.target, 'sds_v1' FROM (VALUES
  ('queues', '2027-01-31', 5), ('queues', '2027-02-28', 8), ('queues', '2027-03-31', 12), ('queues', '2027-04-30', 15), ('queues', '2027-05-31', 18), ('queues', '2027-06-30', 20),
  ('buyers', '2027-02-28', 300), ('buyers', '2027-03-31', 600), ('buyers', '2027-04-30', 900), ('buyers', '2027-05-31', 1200), ('buyers', '2027-06-30', 1500),
  ('sellers', '2027-02-28', 80), ('sellers', '2027-03-31', 150), ('sellers', '2027-04-30', 220), ('sellers', '2027-05-31', 300), ('sellers', '2027-06-30', 400),
  ('trucks', '2027-06-30', 300), ('provinces', '2027-06-30', 30), ('bills', '2027-06-30', 2000), ('on_time', '2027-06-30', 90), ('retention', '2027-06-30', 70), ('satisfied', '2027-06-30', 85),
  ('gmv', '2027-06-30', 5000000), ('links', '2027-06-30', 90), ('return_routes', '2027-06-30', 3), ('return_trips', '2027-06-30', 30), ('fees', '2027-06-30', 100), ('incidents', '2027-06-30', 0)
) v(kpi, due_on, target) WHERE NOT EXISTS (SELECT 1 FROM logistics.queue_target);

-- ---------------------------------------------------------------- 2. สิ่งที่ระบบนับเองไม่ได้
-- คะแนนจากผู้รับในหน้าติดตาม หนึ่งใบหนึ่งคะแนน แก้ได้จนลิงก์หมดอายุ
CREATE TABLE IF NOT EXISTS logistics.queue_bill_rating (
  bill_id     uuid PRIMARY KEY REFERENCES logistics.queue_bill(bill_id),
  queue_id    uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  stars       smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment     text CHECK (char_length(comment) BETWEEN 2 AND 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS queue_bill_rating_queue ON logistics.queue_bill_rating (queue_id, created_at DESC);
-- โทรถามว่ารถถึงไหน: before = ก่อนใช้ระบบ (นับใบเองด้วย) · after = หลังใช้ระบบ (ใบส่งของของวันนั้นระบบนับให้)
CREATE TABLE IF NOT EXISTS logistics.queue_call_count (
  queue_id    uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  on_day      date NOT NULL,
  phase       text NOT NULL CHECK (phase IN ('before', 'after')),
  calls       integer NOT NULL CHECK (calls BETWEEN 0 AND 100000),
  bills       integer NOT NULL CHECK (bills BETWEEN 1 AND 100000),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (queue_id, on_day)
);
-- เหตุข้อมูลข้ามคิวที่ส่วนกลางยืนยันแล้ว
CREATE TABLE IF NOT EXISTS logistics.queue_incident (
  incident_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  found_on     date NOT NULL,
  detail       text NOT NULL CHECK (char_length(detail) BETWEEN 3 AND 500),
  fixed        text CHECK (char_length(fixed) BETWEEN 3 AND 500),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  fixed_at     timestamptz
);

-- ---------------------------------------------------------------- 3. ผู้ช่วยหาของ
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS helper_open boolean NOT NULL DEFAULT false;
ALTER TABLE market.list_read DROP CONSTRAINT IF EXISTS list_read_kind_check;
ALTER TABLE market.list_read ADD CONSTRAINT list_read_kind_check CHECK (kind IN ('image', 'audio', 'text'));   -- text = อ่านความต้องการซื้อ ใช้โควตาและงบ AI เดิม
-- บันทึกว่าแนะนำจากรายการขายใด ดึงข้อมูลเมื่อไร · ไม่เก็บข้อความที่ผู้ซื้อพิมพ์ · ลบเมื่อครบ 90 วัน
CREATE TABLE IF NOT EXISTS market.helper_look (
  look_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_type  text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id    uuid NOT NULL,
  need        jsonb NOT NULL,
  listings    jsonb NOT NULL,
  best        integer NOT NULL DEFAULT 0,
  fetched_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS helper_look_buyer ON market.helper_look (buyer_type, buyer_id, fetched_at DESC);

GRANT SELECT, INSERT, UPDATE ON logistics.queue_program, logistics.queue_bill_rating, logistics.queue_call_count, logistics.queue_incident TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.queue_target TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.helper_look TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ผลโครงการมหาชัยและผู้ช่วยหาของ' AS result, (SELECT count(*) FROM logistics.queue_target) AS targets, (SELECT helper_open FROM market.setting WHERE id = 1) AS helper_open;
