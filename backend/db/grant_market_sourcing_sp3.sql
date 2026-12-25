-- ============================================================
-- จัดซื้ออัจฉริยะ ช่วง 3 (SP3) — Smart Procurement & Logistics SDS V1.1 — 2026-12
--   1. market.tail.whole_off / lot_off   ลดเมื่อซื้อทั้งตู้ หรือยกล็อต (ผู้ขายตั้งเอง ว่าง = ไม่เปิด)
--      market.tail_line.flash_price       ราคาเร่งระบาย มีเวลาหมด ใช้ได้เฉพาะของที่ผ่านการตรวจ
--   2. market.tail_group                  รวมซื้อตามตู้: เป้า เวลาปิด ส่วนลดตามยอดรวม · คำสั่งซื้อและเงินแยกรายผู้ซื้อเหมือนเดิม
--   3. logistics.yard_rate                ค่าจอด ไฟ ยก และตรวจของลานจอดตู้ (เจ้าของลานตั้งเอง) ใช้เทียบจุดเปิดท้าย
--   4. market.list_read                   บันทึกการให้ AI อ่านรูปหรือเสียงเป็นรายการซื้อ (ไม่เก็บรูป เสียง หรือข้อความ) · เริ่มที่ปิด
-- รันหลัง grant_market_sourcing_sp2.sql · รันซ้ำได้ (ไม่ทับค่าที่ตั้งแล้ว)
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.freight_ask') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp2.sql ก่อน'; END IF;
  IF to_regclass('logistics.yard_slot') IS NULL OR to_regclass('market.ai_setting') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_heavy_lg7.sql และ grant_market_ai_mk11.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ซื้อทั้งตู้ ยกล็อต เร่งระบาย
ALTER TABLE market.tail ADD COLUMN IF NOT EXISTS whole_off     numeric(4,1) CHECK (whole_off >= 0 AND whole_off <= 60);   -- ลดกี่ % เมื่อซื้อทั้งตู้ (0 = ขายทั้งตู้ในราคาปกติ)
ALTER TABLE market.tail ADD COLUMN IF NOT EXISTS lot_off       numeric(4,1) CHECK (lot_off >= 0 AND lot_off <= 60);       -- ลดกี่ % เมื่อซื้อยกล็อต
ALTER TABLE market.tail ADD COLUMN IF NOT EXISTS from_place    jsonb;                                                     -- จุดที่หัวลากไปรับตู้ ใช้เทียบจุดเปิดท้าย
ALTER TABLE market.tail ADD COLUMN IF NOT EXISTS customs_ok_at timestamptz;                                               -- ผู้ขายยืนยันว่าผ่านพิธีการศุลกากรแล้ว
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS flash_price numeric(18,2) CHECK (flash_price > 0);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS flash_until timestamptz;
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS tail_deal text CHECK (tail_deal IS NULL OR tail_deal IN ('whole', 'lot'));
ALTER TABLE market.sale  ADD COLUMN IF NOT EXISTS tail_deal text CHECK (tail_deal IS NULL OR tail_deal IN ('whole', 'lot', 'group'));

-- ---------------------------------------------------------------- 2. รวมซื้อตามตู้
CREATE TABLE IF NOT EXISTS market.tail_group (
  group_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tail_id       uuid NOT NULL REFERENCES market.tail(tail_id),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code text,                                                     -- ว่าง = ทุกปลายทาง
  prices        jsonb NOT NULL,                                           -- { product_id: ราคาตอนเปิดกลุ่ม } สินค้าที่ร่วมได้ หน่วยเดียวกันทั้งหมด
  unit          text NOT NULL,
  steps         jsonb NOT NULL,                                           -- [{ qty, off }] ขั้นแรก = เป้า · off = ลดกี่ %
  close_at      timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'met', 'missed', 'cancelled')),
  result_qty    numeric(18,3),
  result_off    numeric(4,1),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz
);
CREATE INDEX IF NOT EXISTS tail_group_tail ON market.tail_group (tail_id);
CREATE INDEX IF NOT EXISTS tail_group_due ON market.tail_group (close_at) WHERE status = 'open';
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS tail_group_id uuid REFERENCES market.tail_group(group_id);
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS group_miss text CHECK (group_miss IS NULL OR group_miss IN ('cancel', 'normal'));   -- ผู้ซื้อเลือกไว้ตอนร่วม: ไม่ครบเป้าแล้วยกเลิก หรือซื้อต่อราคาปกติ
CREATE INDEX IF NOT EXISTS sale_tail_group ON market.sale (tail_group_id) WHERE tail_group_id IS NOT NULL;

-- ---------------------------------------------------------------- 3. ค่าใช้ลานจอดตู้
CREATE TABLE IF NOT EXISTS logistics.yard_rate (
  hub_id         uuid PRIMARY KEY REFERENCES logistics.hub(hub_id),
  park_per_day   numeric(12,2) NOT NULL CHECK (park_per_day >= 0),
  power_per_hour numeric(12,2) NOT NULL DEFAULT 0 CHECK (power_per_hour >= 0),
  lift_per_ton   numeric(12,2) NOT NULL DEFAULT 0 CHECK (lift_per_ton >= 0),
  inspect_fee    numeric(12,2) NOT NULL DEFAULT 0 CHECK (inspect_fee >= 0),
  updated_by     text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 4. AI อ่านรูปหรือเสียง
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS list_ai_open  boolean  NOT NULL DEFAULT false;
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS list_ai_daily smallint NOT NULL DEFAULT 10 CHECK (list_ai_daily BETWEEN 1 AND 200);   -- ครั้งต่อผู้ซื้อต่อวัน
CREATE TABLE IF NOT EXISTS market.list_read (
  read_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_type  text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('image', 'audio')),
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  error       text,
  lines       smallint,
  tokens_in   integer NOT NULL DEFAULT 0,
  tokens_out  integer NOT NULL DEFAULT 0,
  cost_usd    numeric(12,6) NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS list_read_buyer ON market.list_read (buyer_type, buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS list_read_month ON market.list_read (created_at);

GRANT SELECT, INSERT, UPDATE ON market.tail_group, market.list_read, logistics.yard_rate TO agrolink_app;

SELECT 'พร้อมใช้: จัดซื้ออัจฉริยะ ช่วง 3' AS result, (SELECT list_ai_open FROM market.setting WHERE id = 1) AS list_ai_open, (SELECT count(*) FROM market.tail_group) AS tail_groups, (SELECT count(*) FROM logistics.yard_rate) AS yard_rates;
