-- ============================================================
-- ระบบขนส่งกลาง L1 — คำสั่งขนส่งจากใบสั่งซื้อ · ประกวดราคาค่าขนส่ง · เที่ยวรถ (รถ + คนขับ) · ผูกการส่งมอบ/ใบชั่งกับเที่ยวรถ — 2026-12
-- ใช้ร่วมทุกสินค้าในระบบจัดซื้อ (ข้าว · วัตถุดิบอาหารสัตว์ · ปุ๋ย) และใช้ทะเบียนรถ/คนขับเดิมของผู้ขนส่ง (logistics.carrier_vehicle / carrier_driver)
--   1. ผู้จ่ายค่าขนส่งเปิดคำสั่งขนส่งจากใบสั่งซื้อ: ราคาหน้าคลัง = ผู้ซื้อ · ราคาส่งถึง = ผู้ขาย
--      ระบบแบ่งเที่ยวตามความจุรถ (ค่าเริ่มต้น 21 ตัน) จากปริมาณที่ยังไม่ได้ส่ง
--   2. วิธีหาผู้ขนส่ง: open (ผู้ขนส่งสมาชิกทุกราย) · invited (เชิญเฉพาะราย) · agreed (ผู้ขนส่งที่เสนอค่าขนส่งไว้ตอนจัดหาแล้ว — มอบงานทันที)
--      ผู้ขนส่งไม่เห็นราคาของรายอื่น · ผู้จ่ายเลือกผู้ชนะเอง (ไม่จำเป็นต้องต่ำสุด)
--   3. มอบงานแล้ว (ราคาหน้าคลัง): บันทึกค่าขนส่งที่ตกลงเข้าผลจัดสรร → ใบแจ้งหนี้ค่าขนส่งของระบบเดิมใช้ได้ทันที
--   4. ผู้ขนส่งกำหนดรถ + คนขับรายเที่ยว (ตรวจรถ/คนขับเป็นของตน ใบขับขี่ไม่หมดอายุ · เตือนเมื่อบรรทุกเกินความจุ) → ออกเดินทาง → ถึงปลายทาง
--   5. ผู้ขายบันทึกการส่งมอบโดยอ้างเที่ยวรถ → ใบชั่ง/ตรวจรับ/e-POD ของเที่ยวนั้นผูกกับรถและคนขับ
-- รันหลัง grant_price_intelligence_f4.sql · รันซ้ำได้
-- ============================================================

CREATE SEQUENCE IF NOT EXISTS procurement.transport_order_seq;
CREATE TABLE IF NOT EXISTS procurement.transport_order (
  order_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no             text NOT NULL UNIQUE,
  allocation_id        uuid NOT NULL REFERENCES procurement.sourcing_allocation(allocation_id),
  round_id             uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  shipper_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  shipper_role         text NOT NULL CHECK (shipper_role IN ('buyer', 'supplier')),
  commodity_id         uuid REFERENCES procurement.commodity(commodity_id),
  origin_address       text NOT NULL CHECK (char_length(origin_address) BETWEEN 2 AND 500),
  origin_province      text NOT NULL CHECK (char_length(origin_province) BETWEEN 2 AND 100),
  destination_address  text NOT NULL CHECK (char_length(destination_address) BETWEEN 2 AND 500),
  destination_province text NOT NULL CHECK (char_length(destination_province) BETWEEN 2 AND 100),
  total_tons           numeric(14,3) NOT NULL CHECK (total_tons > 0),
  truck_capacity_tons  numeric(6,2) NOT NULL DEFAULT 21 CHECK (truck_capacity_tons BETWEEN 1 AND 60),
  pickup_from          date NOT NULL,
  pickup_to            date NOT NULL,
  vehicle_class        text NOT NULL DEFAULT 'any' CHECK (vehicle_class IN ('any', '6w', '10w', 'trailer')),
  cargo_form           text NOT NULL DEFAULT 'bulk' CHECK (cargo_form IN ('bulk', 'bag', 'bigbag', 'tank', 'other')),
  requirements         text CHECK (requirements IS NULL OR char_length(requirements) <= 500),
  method               text NOT NULL CHECK (method IN ('open', 'invited', 'agreed')),
  closes_at            timestamptz,
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'awarded', 'cancelled')),
  awarded_bid_id       uuid,
  carrier_org_id       uuid REFERENCES identity.organization(org_id),
  price_per_ton        numeric(18,2) CHECK (price_per_ton IS NULL OR price_per_ton > 0),
  awarded_at           timestamptz,
  cancel_reason        text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  cancelled_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_order_pickup CHECK (pickup_to >= pickup_from),
  CONSTRAINT transport_order_awarded CHECK (status <> 'awarded' OR (carrier_org_id IS NOT NULL AND price_per_ton IS NOT NULL AND awarded_at IS NOT NULL)),
  CONSTRAINT transport_order_cancelled CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND cancelled_at IS NOT NULL))
);
-- ใบสั่งซื้อหนึ่งใบมีคำสั่งขนส่งที่ยังไม่ยกเลิกได้ครั้งละ 1
CREATE UNIQUE INDEX IF NOT EXISTS transport_order_alloc_once ON procurement.transport_order (allocation_id) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS transport_order_status ON procurement.transport_order (status, closes_at);
CREATE INDEX IF NOT EXISTS transport_order_carrier ON procurement.transport_order (carrier_org_id) WHERE carrier_org_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS procurement.transport_order_invite (
  order_id       uuid NOT NULL REFERENCES procurement.transport_order(order_id),
  carrier_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  PRIMARY KEY (order_id, carrier_org_id)
);

CREATE TABLE IF NOT EXISTS procurement.transport_bid (
  bid_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES procurement.transport_order(order_id),
  carrier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  price_per_ton   numeric(18,2) NOT NULL CHECK (price_per_ton > 0),
  vehicle_class   text NOT NULL DEFAULT '10w' CHECK (vehicle_class IN ('6w', '10w', 'trailer')),
  trucks_per_day  integer CHECK (trucks_per_day IS NULL OR trucks_per_day BETWEEN 1 AND 200),
  available_from  date,
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_bid_once UNIQUE (order_id, carrier_org_id)
);

CREATE TABLE IF NOT EXISTS procurement.transport_trip (
  trip_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           uuid NOT NULL REFERENCES procurement.transport_order(order_id),
  trip_seq           integer NOT NULL CHECK (trip_seq >= 1),
  planned_tons       numeric(14,3) NOT NULL CHECK (planned_tons > 0),
  planned_date       date,
  carrier_vehicle_id uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  vehicle_snapshot   jsonb,
  driver_snapshot    jsonb,
  warnings           jsonb NOT NULL DEFAULT '[]'::jsonb,
  status             text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'assigned', 'in_transit', 'arrived', 'cancelled')),
  departed_at        timestamptz,
  arrived_at         timestamptz,
  delivery_id        uuid REFERENCES procurement.sourcing_delivery(delivery_id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_trip_seq UNIQUE (order_id, trip_seq),
  CONSTRAINT transport_trip_assigned CHECK (status IN ('planned', 'cancelled') OR (carrier_vehicle_id IS NOT NULL AND driver_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS transport_trip_delivery_once ON procurement.transport_trip (delivery_id) WHERE delivery_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON procurement.transport_order TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON procurement.transport_order_invite TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.transport_bid TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.transport_trip TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.transport_order_seq TO agrolink_app;
