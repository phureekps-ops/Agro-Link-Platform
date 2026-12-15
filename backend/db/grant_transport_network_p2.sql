-- ============================================================
-- AgroLink Transport Network ระยะ 1 ส่วนที่ 2 — เรียกรถขนส่ง (สมาชิกทุกประเภท รวมเกษตรกร) — 2026-12
--   1. งานเรียกรถ (transport_job): ผู้เรียกรถ = องค์กร หรือ เกษตรกร · ปักหมุดต้นทาง/ปลายทาง · ระบบคำนวณราคาก่อนยืนยัน
--      (ระยะทางถนน OSRM + ตารางราคา — grant_transport_network_p1.sql) · ผู้จ่ายค่าขนส่ง = ผู้เรียกรถ (เช่น ผู้ขายรวมค่าส่งในราคาสินค้า)
--      หรือ ผู้รับสินค้า (จ่ายเอง) · วิธีจ่าย = โอน หรือ เงินสดให้คนขับ — จ่ายตรงให้ผู้ขนส่ง AgroLink ไม่ถือเงิน
--   2. หาผู้ขนส่ง: ราคาระบบ (ผู้ขนส่งสมาชิกรายแรกที่กดรับได้งาน) หรือ เปิดให้เสนอราคา (ผู้เรียกรถเลือกเอง)
--      ผู้ขนส่งเห็นแค่จังหวัด/อำเภอ สินค้า น้ำหนัก ราคา จนกว่าจะได้งาน — ที่อยู่และเบอร์ผู้ติดต่อเห็นหลังได้งาน
--   3. ผู้ขนส่งกำหนดรถ + คนขับ (ทะเบียนเดิมของพอร์ทัลโลจิสติกส์) → รับสินค้า → ออกเดินทาง (เวลาถึงโดยประมาณจากระยะทางถนน) → ส่งถึง
--      ผู้รับสินค้าเห็นทะเบียนรถ ประเภทรถ คนขับ และเวลาถึงโดยประมาณผ่านลิงก์ติดตาม (ไม่ต้องมีบัญชี) แล้วกดยืนยันรับสินค้า
--   4. ค่าธรรมเนียม AgroLink ล็อก ณ ตอนได้งาน (อัตราที่ทีมงานตั้ง) · ผู้ขนส่งบันทึกว่าได้รับค่าขนส่งแล้ว
--   5. รถตู้เย็น: logistics.carrier_vehicle.is_refrigerated
-- รันหลัง grant_transport_network_p1.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS is_refrigerated boolean NOT NULL DEFAULT false;

CREATE SEQUENCE IF NOT EXISTS procurement.transport_job_seq;
CREATE TABLE IF NOT EXISTS procurement.transport_job (
  job_id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_no               text NOT NULL UNIQUE,
  requester_type       text NOT NULL CHECK (requester_type IN ('organization', 'farmer')),
  requester_org_id     uuid REFERENCES identity.organization(org_id),
  requester_farmer_id  uuid REFERENCES identity.farmer(farmer_id),
  source_type          text NOT NULL DEFAULT 'direct' CHECK (source_type IN ('direct', 'marketplace')),
  source_ref           text CHECK (source_ref IS NULL OR char_length(source_ref) <= 100),
  cargo_type           text NOT NULL CHECK (cargo_type IN ('chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'other')),
  cargo_desc           text NOT NULL CHECK (char_length(cargo_desc) BETWEEN 2 AND 300),
  quantity             numeric(14,3) CHECK (quantity IS NULL OR quantity > 0),
  quantity_unit        text CHECK (quantity_unit IS NULL OR char_length(quantity_unit) <= 30),
  weight_tons          numeric(10,3) NOT NULL CHECK (weight_tons > 0 AND weight_tons <= 60),
  temp_min_c           numeric(5,1),
  temp_max_c           numeric(5,1),
  vehicle_class        text NOT NULL CHECK (vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer')),
  origin_name          text CHECK (origin_name IS NULL OR char_length(origin_name) <= 150),
  origin_address       text NOT NULL CHECK (char_length(origin_address) BETWEEN 2 AND 500),
  origin_province      text NOT NULL CHECK (char_length(origin_province) BETWEEN 2 AND 100),
  origin_lat           numeric(8,5) NOT NULL,
  origin_lng           numeric(8,5) NOT NULL,
  origin_contact_name  text NOT NULL CHECK (char_length(origin_contact_name) BETWEEN 2 AND 120),
  origin_contact_phone text NOT NULL CHECK (origin_contact_phone ~ '^\+?[0-9]{9,12}$'),
  dest_name            text CHECK (dest_name IS NULL OR char_length(dest_name) <= 150),
  dest_address         text NOT NULL CHECK (char_length(dest_address) BETWEEN 2 AND 500),
  dest_province        text NOT NULL CHECK (char_length(dest_province) BETWEEN 2 AND 100),
  dest_lat             numeric(8,5) NOT NULL,
  dest_lng             numeric(8,5) NOT NULL,
  receiver_name        text NOT NULL CHECK (char_length(receiver_name) BETWEEN 2 AND 120),
  receiver_phone       text NOT NULL CHECK (receiver_phone ~ '^\+?[0-9]{9,12}$'),
  pickup_date          date NOT NULL,
  pickup_time_from     time,
  pickup_time_to       time,
  requirements         text CHECK (requirements IS NULL OR char_length(requirements) <= 500),
  payer                text NOT NULL CHECK (payer IN ('requester', 'receiver')),
  payment_method       text NOT NULL CHECK (payment_method IN ('transfer', 'cash')),
  pricing_mode         text NOT NULL CHECK (pricing_mode IN ('fixed', 'bidding')),
  bid_closes_at        timestamptz,
  distance_km          numeric(9,2) NOT NULL CHECK (distance_km >= 0),
  duration_min         numeric(9,1),
  distance_source      text NOT NULL CHECK (distance_source IN ('osrm', 'osrm_cache', 'estimate')),
  quote                jsonb NOT NULL,
  system_price         numeric(12,2) NOT NULL CHECK (system_price > 0),
  status               text NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open', 'assigned', 'picked_up', 'in_transit', 'delivered', 'completed', 'cancelled')),
  carrier_org_id       uuid REFERENCES identity.organization(org_id),
  awarded_bid_id       uuid,
  agreed_price         numeric(12,2) CHECK (agreed_price IS NULL OR agreed_price > 0),
  fee_rule_id          uuid,
  fee_percent          numeric(5,2),
  fee_amount           numeric(12,2),
  assigned_at          timestamptz,
  carrier_vehicle_id   uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id            uuid REFERENCES logistics.carrier_driver(driver_id),
  vehicle_snapshot     jsonb,
  driver_snapshot      jsonb,
  warnings             jsonb NOT NULL DEFAULT '[]',
  picked_up_at         timestamptz,
  departed_at          timestamptz,
  eta_at               timestamptz,
  delivered_at         timestamptz,
  completed_at         timestamptz,
  received_by          text CHECK (received_by IS NULL OR char_length(received_by) <= 120),
  payment_received_at  timestamptz,
  cancel_reason        text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  cancelled_at         timestamptz,
  cancelled_by         text,
  track_token          text NOT NULL UNIQUE,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_job_requester CHECK (
    (requester_type = 'organization' AND requester_org_id IS NOT NULL AND requester_farmer_id IS NULL)
    OR (requester_type = 'farmer' AND requester_farmer_id IS NOT NULL AND requester_org_id IS NULL)),
  CONSTRAINT transport_job_temp CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR temp_min_c <= temp_max_c)),
  CONSTRAINT transport_job_pickup_time CHECK (pickup_time_from IS NULL OR pickup_time_to IS NULL OR pickup_time_to >= pickup_time_from),
  CONSTRAINT transport_job_awarded CHECK (status IN ('open', 'cancelled')
    OR (carrier_org_id IS NOT NULL AND agreed_price IS NOT NULL AND fee_percent IS NOT NULL AND fee_amount IS NOT NULL AND assigned_at IS NOT NULL)),
  CONSTRAINT transport_job_cancelled CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND cancelled_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS transport_job_open ON procurement.transport_job (status, pickup_date) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS transport_job_req_org ON procurement.transport_job (requester_org_id) WHERE requester_org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS transport_job_req_farmer ON procurement.transport_job (requester_farmer_id) WHERE requester_farmer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS transport_job_carrier ON procurement.transport_job (carrier_org_id) WHERE carrier_org_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS procurement.transport_job_bid (
  bid_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id         uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  carrier_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  price          numeric(12,2) NOT NULL CHECK (price > 0),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'awarded', 'lost')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, carrier_org_id)
);

CREATE TABLE IF NOT EXISTS procurement.transport_job_event (
  event_id   bigserial PRIMARY KEY,
  job_id     uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  status     text NOT NULL,
  note       text CHECK (note IS NULL OR char_length(note) <= 300),
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transport_job_event_job ON procurement.transport_job_event (job_id, created_at);

GRANT SELECT, INSERT, UPDATE ON procurement.transport_job TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.transport_job_bid TO agrolink_app;
GRANT SELECT, INSERT ON procurement.transport_job_event TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.transport_job_seq TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.transport_job_event_event_id_seq TO agrolink_app;
