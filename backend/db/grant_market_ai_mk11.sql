-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 11 (MK11) — ผู้ช่วย AI ของผู้ขาย — 2026-12
--   1. market.ai_setting   สวิตช์กลาง งบต่อเดือน จำนวนคำถามต่อวัน และราคาต่อโทเคนที่ใช้ประมาณค่าใช้จ่าย (เริ่มปิด)
--   2. market.ai_shop      ร้านที่ทีมงานเปิดให้ใช้ และการยินยอมของเจ้าของร้านก่อนส่งข้อมูลให้ผู้ให้บริการ AI
--   3. market.ai_thread / ai_message   บทสนทนาแยกตามผู้ถาม เก็บไม่เกิน 90 วัน · ชื่อผู้ซื้อเก็บเป็นรหัสแทน
--   4. market.ai_action    ร่างที่ AI เสนอ ไม่มีผลจนกว่าคนที่มีสิทธิ์กดอนุมัติ · อนุมัติได้ครั้งเดียวและต้องตรงกับข้อมูลตอนร่าง
--   5. market.ai_event     คำขอที่ปฏิเสธและเครื่องมือที่ถูกกัน
-- รันหลัง grant_market_fuel_mk10.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.fuel_permit') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_fuel_mk10.sql ก่อน'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS market.ai_setting (
  id           smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  active       boolean NOT NULL DEFAULT false,
  daily_limit  int NOT NULL DEFAULT 20 CHECK (daily_limit BETWEEN 1 AND 500),            -- คำถามต่อร้านต่อวัน
  budget_usd   numeric(10,2) NOT NULL DEFAULT 10 CHECK (budget_usd BETWEEN 0 AND 100000), -- รวมทุกร้านต่อเดือน ครบแล้วหยุดเอง
  price_in     numeric(10,4) NOT NULL DEFAULT 0.30 CHECK (price_in >= 0),                 -- ดอลลาร์ต่อ 1 ล้านโทเคน
  price_out    numeric(10,4) NOT NULL DEFAULT 2.50 CHECK (price_out >= 0),
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO market.ai_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS market.ai_shop (
  org_id       uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  enabled      boolean NOT NULL DEFAULT false,
  daily_limit  int CHECK (daily_limit BETWEEN 1 AND 500),                                 -- ว่าง = ใช้ค่ากลาง
  agreed_at    timestamptz,                                                              -- เจ้าของร้านยินยอม
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS market.ai_thread (
  thread_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  actor        text NOT NULL,                                                            -- org:… หรือ staff:… เห็นเฉพาะของตน
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  names        jsonb NOT NULL DEFAULT '{}'::jsonb,                                       -- รหัสแทน → ชื่อผู้ซื้อ ไม่ส่งออกนอกระบบ
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_thread_mine ON market.ai_thread (org_id, actor, updated_at DESC);

CREATE TABLE IF NOT EXISTS market.ai_message (
  message_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id    uuid REFERENCES market.ai_thread(thread_id) ON DELETE SET NULL,           -- ลบบทสนทนาแล้วเหลือเฉพาะตัวเลขการใช้
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  actor        text NOT NULL,
  request_id   text NOT NULL CHECK (char_length(request_id) BETWEEN 6 AND 80),
  question     text CHECK (question IS NULL OR char_length(question) <= 1000),
  answer       text,
  sources      jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing      jsonb NOT NULL DEFAULT '[]'::jsonb,
  unchecked    jsonb NOT NULL DEFAULT '[]'::jsonb,                                       -- ตัวเลขในคำตอบที่ไม่พบในข้อมูล
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  error        text,
  model        text,
  tokens_in    int NOT NULL DEFAULT 0,
  tokens_out   int NOT NULL DEFAULT 0,
  cost_usd     numeric(12,6) NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  UNIQUE (org_id, request_id)
);
CREATE INDEX IF NOT EXISTS ai_message_thread ON market.ai_message (thread_id, created_at);
CREATE INDEX IF NOT EXISTS ai_message_use ON market.ai_message (created_at, org_id);

CREATE TABLE IF NOT EXISTS market.ai_action (
  action_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id    uuid REFERENCES market.branch(branch_id),
  message_id   uuid NOT NULL REFERENCES market.ai_message(message_id),
  kind         text NOT NULL CHECK (kind IN ('price', 'round', 'tail', 'post')),
  payload      jsonb NOT NULL,
  basis        jsonb NOT NULL,                                                           -- รุ่นของข้อมูลตอนร่าง
  summary      jsonb NOT NULL,                                                           -- สิ่งที่คนอนุมัติเห็น
  hash         text NOT NULL CHECK (char_length(hash) = 64),
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected', 'stale')),
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  result       jsonb,
  CONSTRAINT ai_action_decided CHECK ((status = 'proposed') = (decided_at IS NULL))
);
CREATE INDEX IF NOT EXISTS ai_action_message ON market.ai_action (message_id);

CREATE TABLE IF NOT EXISTS market.ai_event (
  event_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  message_id   uuid REFERENCES market.ai_message(message_id),
  actor        text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('refused', 'blocked_tool', 'provider_refused', 'stale')),
  detail       text NOT NULL CHECK (char_length(detail) <= 300),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_event_recent ON market.ai_event (created_at DESC);

GRANT SELECT, UPDATE ON market.ai_setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON market.ai_shop, market.ai_message, market.ai_action TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.ai_thread TO agrolink_app;
GRANT SELECT, INSERT ON market.ai_event TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 11 (ผู้ช่วย AI ของผู้ขาย)' AS result, (SELECT active FROM market.ai_setting) AS ai_on, (SELECT count(*) FROM market.ai_shop WHERE enabled) AS shops_on, (SELECT count(*) FROM market.ai_message) AS questions;
