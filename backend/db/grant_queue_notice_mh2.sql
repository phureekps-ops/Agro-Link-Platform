-- มหาชัย ช่วง 2: แจ้งเตือนผู้รับอัตโนมัติ (LINE · SMS เมื่อส่วนกลางเปิด) QR ของคิว และคิวประจำของลูกค้า (DEPLOY 175)
-- รันหลัง grant_queue_bills_mh1.sql · รันซ้ำได้ · ไม่แก้ใบส่งของ สมาชิก หรือคำสั่งซื้อเดิม
-- SMS มีค่าข้อความทุกครั้ง จึงเริ่มที่ปิดทุกคิว · QR ของคิวใช้บอกที่มาเท่านั้น ไม่เปลี่ยน CEO ที่ดูแลและไม่ใช้คิดส่วนแบ่ง
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.queue_bill') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_queue_bills_mh1.sql ก่อน'; END IF;
  IF to_regclass('membership.member_account') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m1.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE logistics.queue_bill_access ADD COLUMN IF NOT EXISTS sms boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------- 1. ผู้รับกดรับแจ้งเตือนทาง LINE จากหน้าติดตาม (เฉพาะใบนั้น)
CREATE TABLE IF NOT EXISTS logistics.queue_bill_watch (
  bill_id       uuid NOT NULL REFERENCES logistics.queue_bill(bill_id),
  line_user_id  text NOT NULL CHECK (line_user_id ~ '^U[0-9a-f]{32}$'),
  started_at    timestamptz NOT NULL DEFAULT now(),
  stopped_at    timestamptz,
  PRIMARY KEY (bill_id, line_user_id)
);
CREATE INDEX IF NOT EXISTS queue_bill_watch_user ON logistics.queue_bill_watch (line_user_id) WHERE stopped_at IS NULL;
CREATE TABLE IF NOT EXISTS logistics.queue_bill_watch_code (
  code_hash   text PRIMARY KEY,
  bill_id     uuid NOT NULL REFERENCES logistics.queue_bill(bill_id),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 2. ข้อความที่ต้องส่ง: เรื่องเดียวกันถึงคนเดียวกันส่งครั้งเดียวต่อเที่ยว
CREATE TABLE IF NOT EXISTS logistics.queue_bill_notice (
  notice_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id     uuid NOT NULL REFERENCES logistics.queue_bill(bill_id),
  trip_id     uuid NOT NULL REFERENCES logistics.queue_trip(trip_id),
  event       text NOT NULL CHECK (event IN ('out', 'next', 'delivered', 'failed')),
  side        text NOT NULL CHECK (side IN ('receiver', 'sender')),
  channel     text NOT NULL CHECK (channel IN ('line', 'sms')),
  target      text NOT NULL,
  state       text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sent', 'failed')),
  tries       smallint NOT NULL DEFAULT 0,
  next_at     timestamptz NOT NULL DEFAULT now(),
  error       text CHECK (char_length(error) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  UNIQUE (bill_id, trip_id, event, channel, target)
);
CREATE INDEX IF NOT EXISTS queue_bill_notice_todo ON logistics.queue_bill_notice (next_at) WHERE state = 'queued';

-- ---------------------------------------------------------------- 3. ลูกค้าที่สมัครผ่านคิว และคิวประจำที่ลูกค้าเลือกเอง
CREATE TABLE IF NOT EXISTS logistics.queue_customer (
  member_id   uuid NOT NULL REFERENCES membership.member(member_id),
  queue_id    uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  via         text NOT NULL CHECK (via IN ('qr', 'track')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, queue_id)
);
CREATE TABLE IF NOT EXISTS logistics.queue_prefer (
  member_id   uuid PRIMARY KEY REFERENCES membership.member(member_id),
  queue_id    uuid REFERENCES logistics.truck_queue(queue_id),                        -- ว่าง = ยกเลิกคิวประจำ
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS queue_prefer_queue ON logistics.queue_prefer (queue_id);
CREATE TABLE IF NOT EXISTS logistics.queue_prefer_log (
  log_id      bigserial PRIMARY KEY,
  member_id   uuid NOT NULL REFERENCES membership.member(member_id),
  queue_id    uuid REFERENCES logistics.truck_queue(queue_id),
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON logistics.queue_bill_watch, logistics.queue_bill_watch_code, logistics.queue_bill_notice, logistics.queue_prefer TO agrolink_app;
GRANT DELETE ON logistics.queue_bill_watch_code, logistics.queue_bill_notice TO agrolink_app;   -- ลบเมื่อครบ 30 วัน
GRANT SELECT, INSERT ON logistics.queue_customer, logistics.queue_prefer_log TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE logistics.queue_prefer_log_log_id_seq TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: แจ้งเตือนผู้รับ QR ของคิว และคิวประจำ' AS result, (SELECT count(*) FROM logistics.queue_bill_access WHERE sms) AS queues_sms;
