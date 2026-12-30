-- ส่งเข้าคิวรถ: ร้านนำกล่องไปส่งที่คิวรถ คิวส่งต่อถึงจังหวัดปลายทาง คิดค่าส่งรายกล่องตามราคาที่เจ้าของคิวตั้งเอง
-- รันหลัง grant_market_meat_ck1.sql · รันซ้ำได้ · ไม่แก้คำสั่งซื้อ งานขนส่ง หรือค่าธรรมเนียมเดิม
-- ทุกคิวและทุกสาขาเริ่มที่ปิด · AgroLink ไม่ถือเงินค่าส่ง · อัตราค่าธรรมเนียมของบริการนี้ยังไม่ตั้ง = ไม่คิด
SET client_min_messages = warning;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'lot' AND column_name = 'made_at') THEN RAISE EXCEPTION 'ต้องรัน grant_market_meat_ck1.sql ก่อน'; END IF;
  IF to_regclass('logistics.truck_queue') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_queue_lg2.sql ก่อน'; END IF;
  IF to_regclass('procurement.transport_service_fee') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_transport_service_fee_sf1.sql ก่อน'; END IF;
END $$;

BEGIN;
-- ---------------------------------------------------------------- 1. คิวรถเปิดรับฝากส่งรายกล่อง
CREATE TABLE IF NOT EXISTS logistics.queue_parcel (
  queue_id    uuid PRIMARY KEY REFERENCES logistics.truck_queue(queue_id),
  active      boolean NOT NULL DEFAULT false,
  address     text NOT NULL CHECK (char_length(address) BETWEEN 5 AND 300),
  lat         numeric(9,6) CHECK (lat BETWEEN 5 AND 21),
  lng         numeric(9,6) CHECK (lng BETWEEN 97 AND 106),
  drop_from   time,
  cutoff      time NOT NULL,                                   -- ร้านต้องนำของมาถึงก่อนเวลานี้ จึงออกรอบวันนั้น
  cold        boolean NOT NULL DEFAULT false,                  -- ใช้รถเย็น
  min_charge  numeric(10,2) NOT NULL DEFAULT 0 CHECK (min_charge >= 0),   -- ค่าส่งขั้นต่ำต่อคำสั่งซื้อ
  pay_how     text CHECK (char_length(pay_how) BETWEEN 2 AND 300),        -- วิธีจ่ายค่าส่งให้คิวโดยตรง
  note        text CHECK (char_length(note) <= 300),
  updated_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((lat IS NULL) = (lng IS NULL))
);
-- ราคาต่อกล่องตามจังหวัดปลายทางและน้ำหนัก (แก้ = ปิดแถวเดิมแล้วเพิ่มแถวใหม่ เก็บประวัติ)
CREATE TABLE IF NOT EXISTS logistics.queue_parcel_rate (
  rate_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id    uuid NOT NULL REFERENCES logistics.queue_parcel(queue_id),
  provinces   text[] NOT NULL CHECK (cardinality(provinces) BETWEEN 1 AND 77),
  deliver     text NOT NULL CHECK (deliver IN ('door', 'point')),          -- ถึงที่อยู่ผู้รับ · ผู้รับมารับที่จุดของคิว
  point_note  text CHECK (char_length(point_note) BETWEEN 3 AND 200),
  max_kg      numeric(8,2) NOT NULL CHECK (max_kg > 0),
  price       numeric(10,2) NOT NULL CHECK (price > 0),
  hours       integer NOT NULL CHECK (hours BETWEEN 1 AND 240),            -- ถึงปลายทางภายในกี่ชั่วโมงหลังเวลาปิดรับ
  active      boolean NOT NULL DEFAULT true,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  CHECK (active = (closed_at IS NULL)),
  CHECK (deliver = 'door' OR point_note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS queue_parcel_rate_live ON logistics.queue_parcel_rate (queue_id) WHERE active;

-- ---------------------------------------------------------------- 2. ร้าน: รับส่งเข้าคิวรถไหม ใครจ่ายค่าส่ง และการแพ็กของสินค้า
CREATE TABLE IF NOT EXISTS market.branch_queue (
  branch_id    uuid PRIMARY KEY REFERENCES market.branch(branch_id),
  active       boolean NOT NULL DEFAULT false,
  buyer_pays   boolean NOT NULL DEFAULT true,                  -- ลูกค้าจ่ายค่าส่งให้คิวเอง
  in_bill      boolean NOT NULL DEFAULT true,                  -- รวมค่าส่งในบิลร้าน ร้านจ่ายให้คิว
  other_queue  boolean NOT NULL DEFAULT true,                  -- ลูกค้าระบุคิวนอกระบบได้
  free_boxes   integer CHECK (free_boxes BETWEEN 1 AND 10000), -- ครบกี่กล่องร้านออกค่าส่งให้ · ว่าง = ไม่มี
  radius_km    integer NOT NULL DEFAULT 60 CHECK (radius_km BETWEEN 1 AND 500),
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT active OR buyer_pays OR in_bill)
);
CREATE TABLE IF NOT EXISTS market.product_pack (
  product_id     uuid PRIMARY KEY REFERENCES market.product(product_id),
  units_per_box  numeric(12,3) NOT NULL CHECK (units_per_box > 0),
  box_kg         numeric(8,2) NOT NULL CHECK (box_kg > 0),     -- น้ำหนักต่อกล่องรวมน้ำแข็งและกล่อง
  kind           text NOT NULL CHECK (kind IN ('foam', 'carton', 'crate', 'bag')),
  ice            boolean NOT NULL DEFAULT false,
  cold_hours     integer CHECK (cold_hours BETWEEN 1 AND 240), -- กล่องเก็บความเย็นได้กี่ชั่วโมง
  updated_by     text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 3. ของที่ร้านนำไปส่งที่คิวแล้ว (หนึ่งแถวต่อหนึ่งเที่ยวส่ง)
CREATE TABLE IF NOT EXISTS market.queue_drop (
  delivery_id     uuid PRIMARY KEY REFERENCES market.delivery(delivery_id),
  sale_id         uuid NOT NULL REFERENCES market.sale(sale_id),
  queue_id        uuid REFERENCES logistics.truck_queue(queue_id),   -- ว่าง = คิวนอกระบบที่ลูกค้าระบุ
  queue_name      text NOT NULL,
  payer           text NOT NULL CHECK (payer IN ('buyer', 'shop')),
  freight         numeric(12,2) CHECK (freight >= 0),                -- ว่าง = คิวนอกระบบ ไม่รู้ราคา
  fee_percent     numeric(5,2) NOT NULL DEFAULT 0 CHECK (fee_percent BETWEEN 0 AND 20),
  boxes           integer NOT NULL CHECK (boxes BETWEEN 1 AND 10000),
  kg              numeric(12,2),
  status          text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'received', 'loaded', 'arrived', 'refused', 'returned')),
  boxes_got       integer CHECK (boxes_got BETWEEN 1 AND 10000),
  plate           text CHECK (char_length(plate) BETWEEN 2 AND 60),
  driver_phone    text,
  reason          text CHECK (char_length(reason) BETWEEN 3 AND 300),
  freight_got     numeric(12,2) CHECK (freight_got >= 0),
  freight_got_at  timestamptz,
  received_at     timestamptz,
  loaded_at       timestamptz,
  arrived_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (freight_got IS NULL OR freight IS NULL OR freight_got <= freight)
);
CREATE INDEX IF NOT EXISTS queue_drop_queue ON market.queue_drop (queue_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS queue_drop_sale ON market.queue_drop (sale_id);
CREATE INDEX IF NOT EXISTS sale_by_queue ON market.sale ((ship_quote->>'queue_id')) WHERE ship_quote->>'via' = 'queue';

-- ---------------------------------------------------------------- 4. ค่าธรรมเนียม AgroLink จากค่าส่งรายกล่อง: ส่วนกลางตั้งอัตราเอง · ยังไม่ตั้ง = ไม่คิด
ALTER TABLE procurement.transport_service_fee DROP CONSTRAINT IF EXISTS transport_service_fee_service_key_check;
ALTER TABLE procurement.transport_service_fee ADD CONSTRAINT transport_service_fee_service_key_check CHECK (service_key IN ('return_trip', 'large_truck', 'farm_cage', 'pickup', 'small_vehicle', 'queue_parcel'));
ALTER TABLE procurement.transport_fee_charge
  ADD COLUMN IF NOT EXISTS queue_drop_id uuid REFERENCES market.queue_drop(delivery_id),
  ADD COLUMN IF NOT EXISTS source_text text,
  ADD COLUMN IF NOT EXISTS requester_type text CHECK (requester_type IN ('farmer', 'organization')),
  ADD COLUMN IF NOT EXISTS requester_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS transport_fee_charge_drop_once ON procurement.transport_fee_charge (queue_drop_id) WHERE queue_drop_id IS NOT NULL;
ALTER TABLE procurement.transport_fee_charge DROP CONSTRAINT IF EXISTS transport_fee_charge_source;
ALTER TABLE procurement.transport_fee_charge ADD CONSTRAINT transport_fee_charge_source CHECK (
  (queue_drop_id IS NULL AND ((job_id IS NULL AND booking_id IS NOT NULL AND group_buy_id IS NOT NULL) OR (job_id IS NOT NULL AND booking_id IS NULL)))
  OR (queue_drop_id IS NOT NULL AND job_id IS NULL AND booking_id IS NULL AND group_buy_id IS NULL AND source_text IS NOT NULL AND requester_id IS NOT NULL));
-- คิดค่าธรรมเนียมเมื่อของถึงผู้รับแล้ว · อัตราล็อกตั้งแต่ร้านนำของไปส่ง · เรียกซ้ำได้ไม่คิดซ้ำ
CREATE OR REPLACE FUNCTION logistics.charge_queue_drop(p_drop uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO procurement.transport_fee_charge (charge_no, queue_drop_id, source_text, requester_type, requester_id, carrier_org_id, base_amount, fee_percent, fee_amount, due_date)
  SELECT 'TF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
         d.delivery_id, 'ฝากส่งที่คิว ' || s.sale_no || ' ' || COALESCE(d.boxes_got, d.boxes) || ' กล่อง', CASE WHEN d.payer = 'buyer' THEN s.buyer_type ELSE 'organization' END, CASE WHEN d.payer = 'buyer' THEN s.buyer_id ELSE s.seller_org_id END,
         q.owner_org_id, z.base, d.fee_percent, round(z.base * d.fee_percent / 100, 2), (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE((SELECT due_days FROM procurement.seller_fee_config WHERE id), 15)
    FROM market.queue_drop d JOIN market.sale s USING (sale_id) JOIN market.delivery t ON t.delivery_id = d.delivery_id JOIN logistics.truck_queue q ON q.queue_id = d.queue_id
    CROSS JOIN LATERAL (SELECT COALESCE(d.freight_got, d.freight) AS base) z
   WHERE d.delivery_id = p_drop AND q.owner_org_id IS NOT NULL AND d.status NOT IN ('refused', 'returned') AND t.status IN ('arrived', 'received') AND s.buyer_type IN ('farmer', 'organization')
     AND round(z.base * d.fee_percent / 100, 2) > 0 AND NOT procurement.is_demo_org(q.owner_org_id) AND NOT procurement.is_demo_org(s.seller_org_id)
  ON CONFLICT DO NOTHING;
$$;
REVOKE ALL ON FUNCTION logistics.charge_queue_drop(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION logistics.charge_queue_drop(uuid) TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.queue_parcel, logistics.queue_parcel_rate, market.branch_queue, market.product_pack, market.queue_drop TO agrolink_app;
GRANT DELETE ON market.product_pack TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ส่งเข้าคิวรถ' AS result, (SELECT count(*) FROM logistics.truck_queue WHERE status = 'active') AS queues_open, (SELECT count(*) FROM logistics.queue_parcel WHERE active) AS queues_taking_boxes, COALESCE((SELECT fee_percent::text || '%' FROM procurement.transport_service_fee WHERE service_key = 'queue_parcel' AND active), 'ยังไม่ตั้ง = ไม่คิด') AS agrolink_fee;
