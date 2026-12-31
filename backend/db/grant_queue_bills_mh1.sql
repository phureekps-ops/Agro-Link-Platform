-- ใบส่งของของคิวรถ (มหาชัย ช่วง 1): งานของลูกค้าที่คิวหามาเอง รวมใบขึ้นรถ ลิงก์คนขับ และลิงก์ติดตามของผู้รับโดยไม่ต้องสมัคร (DEPLOY 174)
-- รันหลัง grant_market_queue_ship_qs1.sql · รันซ้ำได้ · ไม่แก้คิว รถ งานขนส่ง หรือคำสั่งซื้อเดิม
-- ทุกคิวเริ่มที่ปิด ส่วนกลางเปิดให้ทีละคิว · งานในตารางนี้ไม่มีค่าธรรมเนียม AgroLink · AgroLink ไม่ถือเงินค่าส่ง
-- รันแล้วอย่ารัน grant_logistics_route_lg3.sql, grant_market_sourcing_sp2.sql, grant_logistics_hub_lg6.sql, grant_logistics_heavy_lg7.sql, grant_logistics_border_lg8.sql, grant_logistics_finance_lg9.sql, grant_market_appliance_mk7.sql หรือ grant_transport_local_ut2.sql ซ้ำ
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.queue_drop') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_queue_ship_qs1.sql ก่อน'; END IF;
  IF to_regclass('logistics.work_file') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_backup_lg5.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. ส่วนกลางเปิดให้ทีละคิว
CREATE TABLE IF NOT EXISTS logistics.queue_bill_access (
  queue_id    uuid PRIMARY KEY REFERENCES logistics.truck_queue(queue_id),
  open        boolean NOT NULL DEFAULT false,
  note        text CHECK (char_length(note) BETWEEN 2 AND 200),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS logistics.queue_bill_seq;
CREATE SEQUENCE IF NOT EXISTS logistics.queue_trip_seq;

-- ---------------------------------------------------------------- 2. เที่ยวรถ: หนึ่งคันหลายใบ
CREATE TABLE IF NOT EXISTS logistics.queue_trip (
  trip_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_no            text NOT NULL UNIQUE,
  queue_id           uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  member_id          uuid REFERENCES logistics.truck_queue_member(member_id),      -- ว่าง = รถที่ยังไม่อยู่ในระบบ พิมพ์ทะเบียนเอง
  org_id             uuid REFERENCES identity.organization(org_id),                -- เจ้าของรถ
  carrier_vehicle_id uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  plate              text NOT NULL CHECK (char_length(plate) BETWEEN 2 AND 60),
  driver_name        text CHECK (char_length(driver_name) BETWEEN 2 AND 120),
  driver_phone       text CHECK (driver_phone ~ '^\+?[0-9]{9,12}$'),
  capacity_kg        numeric(10,2) CHECK (capacity_kg > 0),
  plan_start_at      timestamptz NOT NULL,
  plan_end_at        timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'out', 'done', 'cancelled')),
  departed_at        timestamptz,
  done_at            timestamptz,
  driver_hash        text UNIQUE,
  driver_opened_at   timestamptz,
  last_lat           double precision,
  last_lng           double precision,
  last_accuracy_m    numeric(8,1),
  last_located_at    timestamptz,
  note               text CHECK (char_length(note) BETWEEN 2 AND 300),
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (plan_end_at > plan_start_at),
  CHECK ((member_id IS NULL) = (org_id IS NULL) AND (member_id IS NULL) = (carrier_vehicle_id IS NULL)),
  CHECK (status NOT IN ('out', 'done') OR departed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS queue_trip_queue ON logistics.queue_trip (queue_id, status, plan_start_at);
CREATE TABLE IF NOT EXISTS logistics.queue_trip_position (
  position_id  bigserial PRIMARY KEY,
  trip_id      uuid NOT NULL REFERENCES logistics.queue_trip(trip_id),
  lat          double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m   numeric(8,1),
  recorded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS queue_trip_position_trip ON logistics.queue_trip_position (trip_id, recorded_at DESC);

-- ---------------------------------------------------------------- 3. ใบส่งของ
CREATE TABLE IF NOT EXISTS logistics.queue_bill (
  bill_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_no           text NOT NULL UNIQUE,
  queue_id          uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  request_id        text NOT NULL CHECK (char_length(request_id) BETWEEN 8 AND 80),
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'assigned', 'out', 'delivered', 'failed', 'returned', 'closed', 'cancelled')),
  sender_name       text NOT NULL CHECK (char_length(sender_name) BETWEEN 2 AND 120),
  sender_phone      text NOT NULL CHECK (sender_phone ~ '^\+?[0-9]{9,12}$'),
  receiver_name     text NOT NULL CHECK (char_length(receiver_name) BETWEEN 2 AND 120),
  receiver_phone    text NOT NULL CHECK (receiver_phone ~ '^\+?[0-9]{9,12}$'),
  receiver_address  text NOT NULL CHECK (char_length(receiver_address) BETWEEN 2 AND 300),
  province          text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 60),
  lat               double precision,
  lng               double precision,
  goods             text NOT NULL CHECK (char_length(goods) BETWEEN 2 AND 300),
  boxes             integer NOT NULL CHECK (boxes BETWEEN 1 AND 10000),
  kg                numeric(10,2) NOT NULL CHECK (kg > 0 AND kg <= 60000),
  temp              text NOT NULL DEFAULT 'chilled' CHECK (temp IN ('normal', 'chilled', 'frozen')),
  due_from          timestamptz,
  due_to            timestamptz,
  freight           numeric(12,2) CHECK (freight >= 0),                             -- คิวกำหนดเอง · ร่างยังไม่ใส่ได้
  payer             text NOT NULL DEFAULT 'receiver' CHECK (payer IN ('sender', 'receiver')),
  freight_got_at    timestamptz,
  note              text CHECK (char_length(note) BETWEEN 2 AND 300),
  trip_id           uuid REFERENCES logistics.queue_trip(trip_id),
  seq               integer,
  boxes_delivered   integer CHECK (boxes_delivered >= 0),
  delivered_to      text CHECK (char_length(delivered_to) BETWEEN 2 AND 120),
  delivered_at      timestamptz,
  problem           text CHECK (char_length(problem) BETWEEN 3 AND 300),            -- ส่งไม่ครบ ส่งไม่ได้ หรือของเสียหาย
  resolution        text CHECK (char_length(resolution) BETWEEN 3 AND 300),
  confirmed_at      timestamptz,
  closed_at         timestamptz,
  version           integer NOT NULL DEFAULT 1,
  created_by        text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (queue_id, request_id),
  CHECK ((lat IS NULL) = (lng IS NULL)),
  CHECK (due_from IS NULL OR due_to IS NULL OR due_to >= due_from),
  CHECK (status IN ('draft', 'cancelled') OR freight IS NOT NULL),
  CHECK (status NOT IN ('assigned', 'out') OR trip_id IS NOT NULL),
  CHECK (boxes_delivered IS NULL OR boxes_delivered <= boxes),
  CHECK (status <> 'closed' OR problem IS NULL OR resolution IS NOT NULL)            -- ส่งไม่ครบ ปิดได้เมื่อบันทึกว่าตกลงกันอย่างไร
);
CREATE INDEX IF NOT EXISTS queue_bill_queue ON logistics.queue_bill (queue_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS queue_bill_trip ON logistics.queue_bill (trip_id) WHERE trip_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS queue_bill_receiver ON logistics.queue_bill (queue_id, receiver_phone);
CREATE INDEX IF NOT EXISTS queue_bill_sender ON logistics.queue_bill (queue_id, sender_phone);

-- ลิงก์ติดตาม: เก็บเฉพาะค่าแฮช · หมดอายุ 30 วันหลังออกลิงก์ หรือ 7 วันหลังส่งถึง แล้วแต่ถึงก่อน · ยกเลิกได้
CREATE TABLE IF NOT EXISTS logistics.queue_bill_link (
  link_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id     uuid NOT NULL REFERENCES logistics.queue_bill(bill_id),
  token_hash  text NOT NULL UNIQUE,
  via         text NOT NULL CHECK (via IN ('line', 'sms', 'copy')),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  opened_at   timestamptz,
  opens       integer NOT NULL DEFAULT 0,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS queue_bill_link_bill ON logistics.queue_bill_link (bill_id);

CREATE TABLE IF NOT EXISTS logistics.queue_bill_event (
  event_id    bigserial PRIMARY KEY,
  bill_id     uuid NOT NULL REFERENCES logistics.queue_bill(bill_id),
  kind        text NOT NULL,
  note        text CHECK (char_length(note) <= 500),
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS queue_bill_event_bill ON logistics.queue_bill_event (bill_id, event_id);

-- ---------------------------------------------------------------- 4. ใช้ปฏิทินรถเดิม: รถที่ออกเที่ยวของคิวรับงานอื่นซ้อนไม่ได้
ALTER TABLE logistics.resource_booking DROP CONSTRAINT IF EXISTS resource_booking_source_kind_check;
ALTER TABLE logistics.resource_booking ADD CONSTRAINT resource_booking_source_kind_check CHECK (source_kind IN ('transport_job', 'procurement_trip', 'group_buy_trip', 'coop_shipment', 'fleet_block', 'route_reservation', 'freight_hold', 'queue_trip'));
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return', 'border_from', 'border_to', 'border_release', 'border_permit', 'extra', 'claim', 'payment', 'market_job_before', 'market_job_after', 'local_job', 'queue_bill'));
CREATE OR REPLACE FUNCTION logistics.trg_booking_queue_trip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.carrier_vehicle_id IS NOT NULL THEN
    PERFORM logistics.sync_work('queue_trip', NEW.trip_id, NEW.org_id, NEW.carrier_vehicle_id, NULL, 'เที่ยวของคิว ' || NEW.trip_no, NEW.plan_start_at, NEW.plan_end_at,
      CASE WHEN NEW.status IN ('planned', 'out') THEN 'active' ELSE NEW.status END, 0);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_queue_trip ON logistics.queue_trip;
CREATE TRIGGER booking_queue_trip AFTER INSERT OR UPDATE OF status, carrier_vehicle_id, plan_start_at, plan_end_at ON logistics.queue_trip
  FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_queue_trip();

GRANT SELECT, INSERT, UPDATE ON logistics.queue_bill_access, logistics.queue_trip, logistics.queue_bill, logistics.queue_bill_link TO agrolink_app;
GRANT SELECT, INSERT ON logistics.queue_bill_event TO agrolink_app;                 -- ประวัติแก้หรือลบไม่ได้
GRANT SELECT, INSERT, DELETE ON logistics.queue_trip_position TO agrolink_app;      -- ลบตำแหน่งเมื่อครบ 30 วันหลังจบเที่ยว
GRANT USAGE, SELECT ON SEQUENCE logistics.queue_bill_seq, logistics.queue_trip_seq, logistics.queue_bill_event_event_id_seq, logistics.queue_trip_position_position_id_seq TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ใบส่งของของคิวรถ' AS result, (SELECT count(*) FROM logistics.queue_bill_access WHERE open) AS queues_open, (SELECT count(*) FROM logistics.queue_bill) AS bills;
