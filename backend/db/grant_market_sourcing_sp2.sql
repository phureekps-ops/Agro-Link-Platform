-- ============================================================
-- จัดซื้ออัจฉริยะ ช่วง 2 (SP2) — Smart Procurement & Logistics SDS V1.1 — 2026-12
--   1. market.freight_ask / freight_invite / freight_offer   ขอราคาขนส่งของแผนซื้อก่อนยืนยัน · คิวรถและรถอิสระเสนอแยกรายการ · ต่อรองได้ เก็บทุกครั้ง
--   2. logistics.freight_hold      กันรถจริงไว้ให้ข้อเสนอที่ผู้ซื้อเลือก (มีเวลาหมด) — ลงปฏิทินจองรถกลาง รถคันเดียวจองซ้อนเวลาไม่ได้
--   3. logistics.queue_tariff      ราคาตั้งต้นที่เจ้าของคิวตั้งเอง ให้ระบบเสนอราคาแทน (เริ่มที่ปิด)
--   4. logistics.dispatch_run      งานที่ผู้ซื้อเลือกคิวแล้ว เสนอเฉพาะรถในคิวนั้น
--   5. market.deal / deal_step     ต่อรองราคาสินค้ากับร้าน · ราคาที่ตกลงใช้ได้ครั้งเดียว เฉพาะผู้ซื้อรายนั้นและจำนวนนั้น
-- AgroLink ไม่ถือเงิน · ใช้สวิตช์เดิม sourcing_open (ไม่เปิดให้เอง)
-- รันหลัง grant_market_sourcing_sp1.sql · รันซ้ำได้ · หลังรันไฟล์นี้ห้ามรัน grant_logistics_route_lg3.sql และ grant_logistics_core_lg1.sql ซ้ำ
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.buy_plan') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp1.sql ก่อน'; END IF;
  IF to_regclass('logistics.dispatch_run') IS NULL OR to_regclass('logistics.truck_queue') IS NULL THEN RAISE EXCEPTION 'ต้องรันระบบคิวรถและจัดสรรงาน (lg2 และ lg4) ก่อน'; END IF;
END $$;

ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS freight_hold_minutes integer NOT NULL DEFAULT 60 CHECK (freight_hold_minutes BETWEEN 10 AND 1440);   -- กันรถไว้นานเท่านี้ ระหว่างผู้ซื้อยังไม่ยืนยันสั่งซื้อ

-- ---------------------------------------------------------------- 1. ขอราคาขนส่ง
CREATE SEQUENCE IF NOT EXISTS market.freight_ask_seq;
CREATE TABLE IF NOT EXISTS market.freight_ask (
  ask_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_no       text NOT NULL UNIQUE DEFAULT 'FA-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.freight_ask_seq')::text, 5, '0'),
  list_id      uuid NOT NULL REFERENCES market.buy_list(list_id) ON DELETE CASCADE,
  plan_id      uuid REFERENCES market.buy_plan(plan_id) ON DELETE SET NULL,
  truck        smallint NOT NULL,                                                 -- รถคันที่เท่าไรในแผน
  buyer_type   text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id     uuid NOT NULL,
  buyer_name   text NOT NULL,
  -- open รับข้อเสนอ · chosen เลือกแล้ว กันรถไว้ · used สั่งซื้อแล้ว รอเรียกรถ · called เรียกรถแล้ว · cancelled · expired
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'chosen', 'used', 'called', 'cancelled', 'expired')),
  close_at     timestamptz NOT NULL,
  load         jsonb NOT NULL,                                                    -- จุดรับส่ง น้ำหนัก ปริมาตร อุณหภูมิ ขนาดรถ (ไม่มีชื่อร้าน ราคาสินค้า และเบอร์ติดต่อ)
  pickup_at    timestamptz NOT NULL,
  arrive_at    timestamptz NOT NULL,
  need_by      date,
  note         text CHECK (note IS NULL OR char_length(note) <= 300),
  offer_id     uuid,                                                              -- ข้อเสนอที่เลือก
  move_at      timestamptz,                                                       -- ผู้ซื้อขอเลื่อนเวลารับของ รอผู้เสนอตอบ
  job_id       uuid REFERENCES procurement.transport_job(job_id),
  closed_note  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (arrive_at > pickup_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS freight_ask_live ON market.freight_ask (plan_id, truck) WHERE status IN ('open', 'chosen', 'used', 'called');
CREATE INDEX IF NOT EXISTS freight_ask_list ON market.freight_ask (list_id, created_at DESC);
/** ผู้ที่ได้รับคำขอ: คิวหนึ่งคิว หรือบริษัทรถอิสระหนึ่งราย — เห็นได้เฉพาะที่อยู่ในรายชื่อนี้ */
CREATE TABLE IF NOT EXISTS market.freight_invite (
  invite_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_id     uuid NOT NULL REFERENCES market.freight_ask(ask_id) ON DELETE CASCADE,
  queue_id   uuid REFERENCES logistics.truck_queue(queue_id),
  org_id     uuid REFERENCES identity.organization(org_id),                       -- ว่าง = คิวที่ AgroLink ดูแลเอง
  trucks     integer NOT NULL DEFAULT 1,                                          -- รถที่พร้อมตอนส่งคำขอ
  why        text NOT NULL,
  CHECK (queue_id IS NOT NULL OR org_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS freight_invite_once ON market.freight_invite (ask_id, COALESCE(queue_id, org_id));
CREATE INDEX IF NOT EXISTS freight_invite_org ON market.freight_invite (org_id, ask_id);
CREATE INDEX IF NOT EXISTS freight_invite_queue ON market.freight_invite (queue_id, ask_id) WHERE queue_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.freight_offer (
  offer_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_id        uuid NOT NULL REFERENCES market.freight_ask(ask_id) ON DELETE CASCADE,
  invite_id     uuid NOT NULL REFERENCES market.freight_invite(invite_id) ON DELETE CASCADE,
  seq           smallint NOT NULL,                                                -- ครั้งที่เท่าไรของผู้เสนอรายนี้
  parts         jsonb NOT NULL,                                                   -- [{ key, amount }] ค่าขนส่ง หลายจุด ความเย็น ยกของ รอ ภาษี อื่น ๆ
  basis         text NOT NULL DEFAULT 'trip' CHECK (basis IN ('trip', 'kg', 'km')),
  rate          numeric(12,2),
  total         numeric(12,2) NOT NULL CHECK (total > 0),
  carrier_vehicle_id uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),   -- รถอิสระระบุคันที่จะวิ่ง · คิวให้ระบบเลือกตามลำดับคิว
  arrive_at     timestamptz NOT NULL,
  valid_until   timestamptz NOT NULL,
  terms         text CHECK (terms IS NULL OR char_length(terms) <= 300),           -- เงื่อนไขยกเลิกและหมายเหตุ
  auto          boolean NOT NULL DEFAULT false,                                   -- ระบบเสนอจากราคาตั้งต้นของคิว
  status        text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'countered', 'replaced', 'withdrawn', 'chosen', 'lost', 'expired')),
  counter_price numeric(12,2) CHECK (counter_price IS NULL OR counter_price > 0),
  counter_note  text CHECK (counter_note IS NULL OR char_length(counter_note) <= 300),
  counter_at    timestamptz,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invite_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS freight_offer_live ON market.freight_offer (invite_id) WHERE status IN ('sent', 'countered', 'chosen');
CREATE INDEX IF NOT EXISTS freight_offer_ask ON market.freight_offer (ask_id);

-- ---------------------------------------------------------------- 2. กันรถ
CREATE TABLE IF NOT EXISTS logistics.freight_hold (
  hold_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ask_id             uuid NOT NULL REFERENCES market.freight_ask(ask_id) ON DELETE CASCADE,
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  label              text NOT NULL,
  start_at           timestamptz NOT NULL,
  end_at             timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'released')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at > start_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS freight_hold_one ON logistics.freight_hold (ask_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS freight_hold_due ON logistics.freight_hold (expires_at) WHERE status = 'active';
ALTER TABLE logistics.resource_booking DROP CONSTRAINT IF EXISTS resource_booking_source_kind_check;
ALTER TABLE logistics.resource_booking ADD CONSTRAINT resource_booking_source_kind_check
  CHECK (source_kind IN ('transport_job', 'procurement_trip', 'group_buy_trip', 'coop_shipment', 'fleet_block', 'route_reservation', 'freight_hold'));
CREATE OR REPLACE FUNCTION logistics.trg_booking_freight_hold() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM logistics.sync_work('freight_hold', NEW.hold_id, NEW.org_id, NEW.carrier_vehicle_id, NULL::uuid, NEW.label, NEW.start_at, NEW.end_at, CASE NEW.status WHEN 'active' THEN 'active' ELSE 'cancelled' END, 0);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_freight_hold ON logistics.freight_hold;
CREATE TRIGGER booking_freight_hold AFTER INSERT OR UPDATE ON logistics.freight_hold FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_freight_hold();

-- ---------------------------------------------------------------- 3. ราคาตั้งต้นของคิว
CREATE TABLE IF NOT EXISTS logistics.queue_tariff (
  queue_id      uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  vehicle_class text NOT NULL CHECK (vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer')),
  start_price   numeric(12,2) NOT NULL CHECK (start_price >= 0),
  per_km        numeric(12,2) NOT NULL CHECK (per_km >= 0),
  per_stop      numeric(12,2) NOT NULL DEFAULT 0 CHECK (per_stop >= 0),           -- จุดรับเพิ่มจุดละ
  active        boolean NOT NULL DEFAULT false,
  updated_by    text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (queue_id, vehicle_class),
  CHECK (start_price + per_km > 0)
);

-- ---------------------------------------------------------------- 4. งานที่เลือกคิวไว้แล้ว
ALTER TABLE logistics.dispatch_run ADD COLUMN IF NOT EXISTS queue_id uuid REFERENCES logistics.truck_queue(queue_id);
ALTER TABLE logistics.dispatch_run ADD COLUMN IF NOT EXISTS hold_id  uuid REFERENCES logistics.freight_hold(hold_id);
ALTER TABLE logistics.dispatch_run ADD COLUMN IF NOT EXISTS queue_empty_at timestamptz;                            -- รถในคิวไม่ว่างหรือไม่รับทั้งหมด แจ้งผู้ซื้อแล้ว

-- ---------------------------------------------------------------- 5. ต่อรองราคาสินค้า
CREATE SEQUENCE IF NOT EXISTS market.deal_seq;
CREATE TABLE IF NOT EXISTS market.deal (
  deal_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_no       text NOT NULL UNIQUE DEFAULT 'DL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.deal_seq')::text, 5, '0'),
  buyer_type    text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id      uuid NOT NULL,
  buyer_name    text NOT NULL,
  seller_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id     uuid NOT NULL REFERENCES market.branch(branch_id),
  product_id    uuid NOT NULL REFERENCES market.product(product_id),
  tail_id       uuid REFERENCES market.tail(tail_id),
  qty           numeric(18,3) NOT NULL CHECK (qty > 0),
  list_price    numeric(18,2) NOT NULL,                                           -- ราคาต่อหน่วยที่ผู้ซื้อเห็นตอนเริ่มต่อรอง
  price         numeric(18,2) NOT NULL CHECK (price > 0),                         -- ราคาล่าสุดที่เสนอหรือที่ตกลง
  status        text NOT NULL DEFAULT 'seller' CHECK (status IN ('seller', 'buyer', 'agreed', 'used', 'rejected', 'cancelled', 'expired')),   -- seller รอร้านตอบ · buyer รอผู้ซื้อตอบ
  expires_at    timestamptz NOT NULL,
  sale_id       uuid REFERENCES market.sale(sale_id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS deal_live ON market.deal (buyer_type, buyer_id, product_id, branch_id, COALESCE(tail_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status IN ('seller', 'buyer', 'agreed');
CREATE INDEX IF NOT EXISTS deal_seller ON market.deal (seller_org_id, status, updated_at DESC);
CREATE TABLE IF NOT EXISTS market.deal_step (
  step_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deal_id     uuid NOT NULL REFERENCES market.deal(deal_id) ON DELETE CASCADE,
  side        text NOT NULL CHECK (side IN ('buyer', 'seller')),
  action      text NOT NULL CHECK (action IN ('offer', 'accept', 'reject', 'cancel')),
  price       numeric(18,2),
  note        text CHECK (note IS NULL OR char_length(note) <= 300),
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS deal_step_deal ON market.deal_step (deal_id, step_id);
ALTER TABLE market.quote_line ADD COLUMN IF NOT EXISTS deal_id uuid REFERENCES market.deal(deal_id);

GRANT SELECT, INSERT, UPDATE ON market.freight_ask, market.freight_offer, market.deal, logistics.freight_hold TO agrolink_app;
GRANT SELECT, INSERT ON market.freight_invite, market.deal_step TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.queue_tariff TO agrolink_app;
GRANT UPDATE (deal_id) ON market.quote_line TO agrolink_app;
GRANT USAGE ON SEQUENCE market.freight_ask_seq, market.deal_seq TO agrolink_app;

SELECT 'พร้อมใช้: จัดซื้ออัจฉริยะ ช่วง 2' AS result, (SELECT sourcing_open FROM market.setting WHERE id = 1) AS sourcing_open, (SELECT freight_hold_minutes FROM market.setting WHERE id = 1) AS freight_hold_minutes, (SELECT count(*) FROM market.freight_ask) AS freight_asks, (SELECT count(*) FROM market.deal) AS deals;
