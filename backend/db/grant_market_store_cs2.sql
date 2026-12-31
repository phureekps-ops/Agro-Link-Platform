-- ห้องเย็นและร้านสมาชิก รอบ 2 (Smart Cold Storage LINE Commerce SDS v1.0 · CS02 CS03): ไฟล์ราคาหลายกลุ่ม · ไฟล์รับของเข้า · พนักงานทำรายการแทนลูกค้าที่สั่งในแชต
-- รันหลัง grant_market_store_cs1.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้สินค้า ราคา สต๊อก หรือคำสั่งซื้อเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.store_member') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_store_cs1.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. ไฟล์ที่นำเข้า: ตรวจก่อน แล้วยืนยันเฉพาะแถวที่ผ่าน · ยืนยันชุดเดิมซ้ำไม่มีผล
CREATE TABLE IF NOT EXISTS market.import_batch (
  batch_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  kind       text NOT NULL CHECK (kind IN ('price', 'stock')),
  branch_id  uuid REFERENCES market.branch(branch_id),              -- เฉพาะรับของเข้า
  file_hash  text NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  valid_from  timestamptz,                                          -- ไฟล์ราคา: ว่าง = ใช้ทันทีที่ยืนยัน
  valid_until timestamptz,
  rows       jsonb NOT NULL,
  result     jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_by text,
  applied_at timestamptz,
  CHECK ((kind = 'stock') = (branch_id IS NOT NULL)),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from),
  CHECK ((applied_at IS NULL) = (result IS NULL))
);
CREATE INDEX IF NOT EXISTS import_batch_org ON market.import_batch (org_id, created_at DESC);
-- ไฟล์รับของเข้าไฟล์เดียวกันเข้าสาขาเดียวกันได้ครั้งเดียว
CREATE UNIQUE INDEX IF NOT EXISTS import_stock_once ON market.import_batch (org_id, branch_id, file_hash) WHERE kind = 'stock' AND applied_at IS NOT NULL;

-- ---------------------------------------------------------------- 2. รายการที่พนักงานทำแทนลูกค้า: ยังไม่กันของและไม่ล็อกราคา จนกว่าลูกค้ายืนยันเอง
CREATE TABLE IF NOT EXISTS market.store_draft (
  draft_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id  uuid NOT NULL REFERENCES market.branch(branch_id),
  buyer_type text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id   uuid NOT NULL,
  lines      jsonb NOT NULL,                                        -- [{ product_id, qty }]
  mode       text NOT NULL CHECK (mode IN ('pickup', 'seller_delivers')),
  deliver_to jsonb,
  note       text CHECK (char_length(note) <= 300),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'used', 'declined', 'cancelled')),
  quote_ids  uuid[] NOT NULL DEFAULT '{}',                          -- ใบเสนอราคาที่ลูกค้าขอจากรายการนี้ · ใช้ได้ใบเดียว
  sale_id    uuid REFERENCES market.sale(sale_id),
  expires_at timestamptz NOT NULL,
  created_by text NOT NULL,                                         -- ร้านหรือพนักงานที่ทำรายการ
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'used') = (sale_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS store_draft_org ON market.store_draft (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS store_draft_quote ON market.store_draft USING gin (quote_ids);
CREATE INDEX IF NOT EXISTS store_draft_who ON market.store_draft (buyer_type, buyer_id) WHERE status = 'open';
COMMIT;

GRANT SELECT, INSERT, UPDATE, DELETE ON market.import_batch TO agrolink_app; -- ลบเฉพาะชุดที่ไม่ได้ยืนยันเกิน 2 วัน
GRANT SELECT, INSERT, UPDATE ON market.store_draft TO agrolink_app;
SELECT 'พร้อมใช้: ห้องเย็นและร้านสมาชิก รอบ 2' AS result, (SELECT count(*) FROM market.store) AS stores;
