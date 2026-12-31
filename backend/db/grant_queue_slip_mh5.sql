-- ใบแปะกล่องที่ผู้ขายทำเอง (มหาชัย ช่วง 5): ผู้ขายกรอกครั้งเดียว พิมพ์ได้ครบทุกกล่อง คิวสแกนหรือพิมพ์รหัสแล้วข้อมูลเข้าใบส่งของ (DEPLOY 178)
-- รันหลัง grant_queue_program_mh4.sql · รันซ้ำได้ · ไม่แก้ใบส่งของ คำสั่งซื้อ หรือสิทธิ์เดิม
-- ทุกคิวเริ่มที่ปิด ส่วนกลางเปิดให้ทีละคิว · ไม่มีค่าธรรมเนียม · ผู้ขายไม่ต้องมีบัญชี · QR มีเฉพาะรหัสใบ ไม่มีชื่อหรือเบอร์
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.queue_program') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_queue_program_mh4.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE logistics.queue_bill_access ADD COLUMN IF NOT EXISTS slips boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS logistics.queue_slip (
  slip_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL UNIQUE CHECK (code ~ '^[2-9A-HJKMNP-Z]{8}$'),          -- พิมพ์บนกล่อง เขียนด้วยมือได้ ไม่มีตัวที่อ่านสับสน
  queue_id          uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  token_hash        text NOT NULL UNIQUE,                                                -- ลิงก์แก้ไขของผู้ขาย เก็บเฉพาะค่าแฮช
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'used', 'refused', 'cancelled')),
  sender_name       text NOT NULL CHECK (char_length(sender_name) BETWEEN 2 AND 120),
  sender_phone      text NOT NULL CHECK (sender_phone ~ '^\+?[0-9]{9,12}$'),
  receiver_name     text NOT NULL CHECK (char_length(receiver_name) BETWEEN 2 AND 120),
  receiver_phone    text NOT NULL CHECK (receiver_phone ~ '^\+?[0-9]{9,12}$'),
  receiver_address  text NOT NULL CHECK (char_length(receiver_address) BETWEEN 2 AND 300),
  province          text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 60),
  goods             text NOT NULL CHECK (char_length(goods) BETWEEN 2 AND 300),
  boxes             integer NOT NULL CHECK (boxes BETWEEN 1 AND 300),
  kg                numeric(10,2) NOT NULL CHECK (kg > 0 AND kg <= 60000),
  temp              text NOT NULL DEFAULT 'chilled' CHECK (temp IN ('normal', 'chilled', 'frozen')),
  due_from          timestamptz,
  due_to            timestamptz,
  payer             text NOT NULL DEFAULT 'receiver' CHECK (payer IN ('sender', 'receiver')),
  note              text CHECK (char_length(note) BETWEEN 2 AND 300),
  reason            text CHECK (char_length(reason) BETWEEN 3 AND 300),                  -- คิวไม่รับเพราะอะไร ผู้ขายเห็นข้อความนี้
  bill_id           uuid UNIQUE REFERENCES logistics.queue_bill(bill_id),
  version           integer NOT NULL DEFAULT 1,
  expires_at        timestamptz NOT NULL DEFAULT now() + interval '14 days',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'used') = (bill_id IS NOT NULL)),
  CHECK (status <> 'refused' OR reason IS NOT NULL),
  CHECK (due_from IS NULL OR due_to IS NULL OR due_to >= due_from)
);
CREATE INDEX IF NOT EXISTS queue_slip_queue ON logistics.queue_slip (queue_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS queue_slip_sender ON logistics.queue_slip (queue_id, sender_phone) WHERE status = 'open';
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.queue_slip TO agrolink_app;            -- ลบเองเมื่อไม่มีการเปลี่ยนแปลงครบ 30 วัน
COMMIT;

SELECT 'พร้อมใช้: ใบแปะกล่องของผู้ขาย' AS result, (SELECT count(*) FROM logistics.queue_bill_access WHERE slips) AS queues_open, (SELECT count(*) FROM logistics.queue_slip) AS slips;
