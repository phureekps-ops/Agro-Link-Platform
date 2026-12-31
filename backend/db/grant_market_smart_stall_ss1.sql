-- แผงค้าอัจฉริยะ รอบ 1 (Smart Stall SDS v1.0): หน้าร้านจาก QR · ติดตามแผง · แจ้งของเข้าใหม่ครั้งเดียวต่อล็อต · ขายด่วนตั้งเวลาเริ่มและจำกัดต่อคน
-- รันหลัง grant_market_plant_pl1.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้สินค้า ราคา สต๊อก หรือคำสั่งซื้อเดิม · เริ่มที่ปิด
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.flash_use') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_plant_pl1.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. สวิตช์รวม และอายุป้ายของเข้าใหม่
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_open boolean NOT NULL DEFAULT false;
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS stall_new_hours smallint NOT NULL DEFAULT 24 CHECK (stall_new_hours BETWEEN 1 AND 168);

-- ---------------------------------------------------------------- 2. หน้าร้านของแผง: รหัสใน QR คงที่ตลอด · เปิดได้เมื่อส่วนกลางตรวจแล้ว
CREATE TABLE IF NOT EXISTS market.stall_page (
  branch_id    uuid PRIMARY KEY REFERENCES market.branch(branch_id),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  slug         text NOT NULL UNIQUE CHECK (slug ~ '^[A-HJ-NP-Z2-9]{7}$'),
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'open', 'returned', 'blocked')),   -- รอตรวจ · เปิด · ส่งกลับให้แก้ · ระงับ
  visible      boolean NOT NULL DEFAULT true,          -- ร้านซ่อนเองได้ ไม่ต้องขอใหม่
  reason       text CHECK (char_length(reason) BETWEEN 3 AND 300),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('returned', 'blocked') OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS stall_page_status ON market.stall_page (status, requested_at);

-- ---------------------------------------------------------------- 3. ผู้ติดตามแผง · notify = รับแจ้งของเข้าใหม่ (แยกจากแจ้งสถานะคำสั่งซื้อ)
CREATE TABLE IF NOT EXISTS market.stall_follow (
  branch_id     uuid NOT NULL REFERENCES market.branch(branch_id),
  follower_type text NOT NULL CHECK (follower_type IN ('farmer', 'organization', 'member')),
  follower_id   uuid NOT NULL,
  notify        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, follower_type, follower_id)
);
CREATE INDEX IF NOT EXISTS stall_follow_who ON market.stall_follow (follower_type, follower_id);
-- หนึ่งคนได้รับแจ้งล็อตหนึ่งครั้งเดียว ไม่ว่าจะแก้รูป แก้ราคา หรือรับของเพิ่มในล็อตเดิม
CREATE TABLE IF NOT EXISTS market.stall_told (
  lot_id        uuid NOT NULL REFERENCES market.lot(lot_id),
  follower_type text NOT NULL,
  follower_id   uuid NOT NULL,
  told_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lot_id, follower_type, follower_id)
);
CREATE INDEX IF NOT EXISTS stall_told_who ON market.stall_told (follower_type, follower_id, told_at);

-- ---------------------------------------------------------------- 4. ขายด่วน: เริ่มตามเวลา จำกัดต่อผู้ซื้อ และราคาต่ำสุดที่ร้านยอมขาย
ALTER TABLE market.flash ADD COLUMN IF NOT EXISTS starts_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE market.flash ADD COLUMN IF NOT EXISTS per_buyer numeric(14,3) CHECK (per_buyer > 0);
ALTER TABLE market.product_branch ADD COLUMN IF NOT EXISTS floor_price numeric(14,2) CHECK (floor_price > 0);   -- เห็นเฉพาะร้าน

GRANT SELECT, INSERT, UPDATE ON market.stall_page TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.stall_follow TO agrolink_app;
GRANT SELECT, INSERT ON market.stall_told TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: แผงค้าอัจฉริยะ รอบ 1' AS result, (SELECT stall_open FROM market.setting WHERE id = 1) AS stall_open;
