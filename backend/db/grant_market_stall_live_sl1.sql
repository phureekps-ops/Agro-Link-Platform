-- AgroLink Live: แผงค้าแจ้งรอบ Live ที่ถ่ายผ่าน Facebook YouTube หรือ TikTok · ลูกค้าดูและเลือกสินค้าจากหน้าร้านของแผงได้ในหน้าเดียว
-- รันหลัง grant_market_smart_stall_ss5.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้สินค้า ราคา หรือคำสั่งซื้อเดิม · เริ่มที่ปิด
--   AgroLink เก็บเฉพาะลิงก์ ไม่เก็บหรือถ่ายทอดภาพและเสียงเอง
--   ผู้ติดตามต้องกดรับแจ้ง Live เอง (แยกจากของเข้าใหม่ นาทีทอง และคูปอง) ผู้ติดตามเดิมทุกคนเริ่มที่ไม่รับ
SET client_min_messages = warning;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'stall_follow' AND column_name = 'coupons') THEN RAISE EXCEPTION 'ต้องรัน grant_market_smart_stall_ss5.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS live_open boolean NOT NULL DEFAULT false;
ALTER TABLE market.stall_follow ADD COLUMN IF NOT EXISTS lives boolean NOT NULL DEFAULT false;       -- ผู้ติดตามกดรับแจ้งเมื่อแผงเริ่ม Live
ALTER TABLE market.stall_follow ADD COLUMN IF NOT EXISTS lives_at timestamptz;                       -- เวลาที่ยอมรับล่าสุด

CREATE TABLE IF NOT EXISTS market.stall_live (
  live_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id      uuid NOT NULL REFERENCES market.branch(branch_id),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),
  title          text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
  provider       text CHECK (provider IN ('facebook', 'youtube', 'tiktok')),
  url            text CHECK (url ~ '^https://' AND char_length(url) <= 500),        -- ตั้งรอบไว้ก่อนแล้วใส่ลิงก์ตอนเริ่มได้
  starts_at      timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'live', 'ended', 'cancelled', 'stopped')),   -- stopped = ส่วนกลางสั่งหยุด
  live_at        timestamptz,
  ended_at       timestamptz,
  pin_product_id uuid REFERENCES market.product(product_id),                         -- สินค้าที่กำลังขายอยู่ในตอนนี้
  told           integer CHECK (told >= 0),                                          -- แจ้งผู้ติดตามไปกี่ราย
  reason         text CHECK (char_length(reason) BETWEEN 3 AND 300),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((provider IS NULL) = (url IS NULL)),
  CHECK (status <> 'live' OR (url IS NOT NULL AND live_at IS NOT NULL AND ended_at IS NULL)),
  CHECK (status <> 'stopped' OR reason IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS stall_live_one ON market.stall_live (branch_id) WHERE status = 'live';   -- แผงหนึ่ง Live ได้ครั้งละรอบเดียว
CREATE INDEX IF NOT EXISTS stall_live_when ON market.stall_live (status, starts_at);
CREATE INDEX IF NOT EXISTS stall_live_branch ON market.stall_live (branch_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON market.stall_live TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: AgroLink Live ของแผงค้า' AS result, (SELECT live_open FROM market.setting WHERE id = 1) AS live_open;
