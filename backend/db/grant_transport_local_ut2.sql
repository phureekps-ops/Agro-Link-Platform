-- ============================================================
-- AgroLink เรียกรถในพื้นที่ (Universal Transport SDS V2.0 ช่วง 2) — 2026-12
--   1. ค่าตั้ง                    สวิตช์เปิดให้ลูกค้าเรียก รัศมีค้นหา เวลาตอบ (เริ่มปิด)
--   2. logistics.local_rate      อัตราค่าส่งรายจังหวัด ประเภทรถ บริการ ช่วงเวลา (ไม่มีอัตราตั้งต้น ทีมงานใส่เอง)
--   3. logistics.local_quote     ใบเสนอราคา ล็อกราคาไว้ช่วงสั้น อัตราใหม่ไม่กระทบใบที่ออกแล้ว
--   4. logistics.local_job       ข้อมูลเพิ่มของงานในพื้นที่ (ตัวงานอยู่ใน procurement.transport_job เดิม source_type = 'local')
--   5. ขยายค่าที่ยอมรับของตารางเดิม ประเภทรถเล็ก ระดับข้อเสนอ 'nearby' ประเภทงานค่าธรรมเนียม 'local'
--   ไม่เปลี่ยนงาน ราคา ค่าธรรมเนียม ส่วนแบ่ง หรือเงินที่ใช้อยู่
-- รันหลัง grant_transport_universal_ut1.sql · รันซ้ำได้ ไม่ทับค่าที่ตั้งเอง
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regprocedure('logistics.hire_block(uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_transport_universal_ut1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ค่าตั้ง
ALTER TABLE logistics.on_demand_setting
  ADD COLUMN IF NOT EXISTS booking_open          boolean    NOT NULL DEFAULT false,                        -- เปิดให้ลูกค้าเรียกรถในพื้นที่
  ADD COLUMN IF NOT EXISTS require_road          boolean    NOT NULL DEFAULT true,                         -- ไม่มีระยะทางถนนจริง = ไม่เสนอราคา
  ADD COLUMN IF NOT EXISTS search_steps          smallint[] NOT NULL DEFAULT ARRAY[5, 10, 20]::smallint[], -- ขยายรัศมีหารถทีละขั้น (กม.)
  ADD COLUMN IF NOT EXISTS offer_seconds         smallint   NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS offer_batch           smallint   NOT NULL DEFAULT 3,                            -- เสนอพร้อมกันกี่คันต่อรอบ
  ADD COLUMN IF NOT EXISTS search_minutes        smallint   NOT NULL DEFAULT 15,                           -- งานทันที: หานานเท่านี้แล้วยังไม่ได้ = แจ้งลูกค้า
  ADD COLUMN IF NOT EXISTS schedule_lead_minutes smallint   NOT NULL DEFAULT 120,                          -- งานจองล่วงหน้า: เริ่มเสนอรถก่อนเวลารับ
  ADD COLUMN IF NOT EXISTS schedule_max_days     smallint   NOT NULL DEFAULT 14,
  ADD COLUMN IF NOT EXISTS handling_minutes      smallint   NOT NULL DEFAULT 15,                           -- เวลาขึ้นหรือลงของต่อจุด ใช้จองปฏิทินรถ
  ADD COLUMN IF NOT EXISTS quote_minutes         smallint   NOT NULL DEFAULT 15;
ALTER TABLE logistics.on_demand_setting DROP CONSTRAINT IF EXISTS on_demand_setting_local;
ALTER TABLE logistics.on_demand_setting ADD CONSTRAINT on_demand_setting_local CHECK (cardinality(search_steps) BETWEEN 1 AND 6 AND offer_seconds BETWEEN 20 AND 600 AND offer_batch BETWEEN 1 AND 20 AND search_minutes BETWEEN 2 AND 180
  AND schedule_lead_minutes BETWEEN 15 AND 1440 AND schedule_max_days BETWEEN 1 AND 60 AND handling_minutes BETWEEN 1 AND 180 AND quote_minutes BETWEEN 2 AND 120);

-- ---------------------------------------------------------------- 2. อัตราค่าส่ง (แก้ = เพิ่มแถวใหม่ แถวเดิมปิด เก็บไว้ตรวจย้อนหลัง)
CREATE TABLE IF NOT EXISTS logistics.local_rate (
  rate_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  province_code  text CHECK (province_code ~ '^TH-[0-9]{2}$'),          -- ว่าง = ทุกจังหวัด
  wheel_class    text NOT NULL CHECK (wheel_class IN ('motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer')),
  service_type   text CHECK (service_type IN ('express', 'local', 'interprovincial', 'cold', 'heavy')),   -- ว่าง = ทุกบริการ ยกเว้นของเย็น
  time_from      time,
  time_to        time,                                                 -- ช่วงเวลารับของ ข้ามเที่ยงคืนได้
  base_satang    integer NOT NULL CHECK (base_satang BETWEEN 100 AND 10000000),
  included_km    numeric(6,2) NOT NULL CHECK (included_km BETWEEN 0 AND 500),
  per_km_satang  integer NOT NULL CHECK (per_km_satang BETWEEN 0 AND 100000),
  help_satang    integer CHECK (help_satang BETWEEN 0 AND 10000000),    -- คนขับช่วยยก ว่าง = ไม่มีบริการนี้
  wait_free_min  smallint NOT NULL DEFAULT 15 CHECK (wait_free_min BETWEEN 0 AND 600),
  wait_satang    integer CHECK (wait_satang BETWEEN 0 AND 1000000),     -- ค่ารอทุก 15 นาที แจ้งลูกค้าก่อนยืนยัน เก็บจริงเมื่อลูกค้าอนุมัติ
  max_kg         numeric(8,2) NOT NULL CHECK (max_kg > 0 AND max_kg <= 60000),
  max_cbm        numeric(6,2) CHECK (max_cbm > 0),
  max_long_cm    integer CHECK (max_long_cm > 0),
  effective_from date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Bangkok')::date,
  active         boolean NOT NULL DEFAULT true,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  closed_by      text,
  closed_at      timestamptz,
  CHECK ((time_from IS NULL) = (time_to IS NULL) AND time_from IS DISTINCT FROM time_to OR time_from IS NULL AND time_to IS NULL)
);
CREATE INDEX IF NOT EXISTS local_rate_find_idx ON logistics.local_rate (wheel_class, province_code) WHERE active;

-- ---------------------------------------------------------------- 3. ใบเสนอราคา
CREATE TABLE IF NOT EXISTS logistics.local_quote (
  quote_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_type text NOT NULL CHECK (requester_type IN ('organization', 'farmer')),
  requester_id   uuid NOT NULL,
  data           jsonb NOT NULL,
  expires_at     timestamptz NOT NULL,
  job_id         uuid REFERENCES procurement.transport_job(job_id),      -- ใช้แล้ว กดซ้ำได้งานเดิม
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS local_quote_old_idx ON logistics.local_quote (created_at);

-- ---------------------------------------------------------------- 4. งานในพื้นที่
CREATE TABLE IF NOT EXISTS logistics.local_job (
  job_id        uuid PRIMARY KEY REFERENCES procurement.transport_job(job_id),
  kind          text NOT NULL CHECK (kind IN ('now', 'scheduled')),
  service_type  text NOT NULL CHECK (service_type IN ('express', 'local', 'interprovincial', 'cold', 'heavy')),
  cargo_kind    text NOT NULL CHECK (cargo_kind IN ('document', 'parcel', 'food', 'farm', 'goods')),
  weight_kg     numeric(8,2) NOT NULL CHECK (weight_kg > 0),
  pieces        integer CHECK (pieces BETWEEN 1 AND 100000),
  longest_cm    integer CHECK (longest_cm BETWEEN 1 AND 3000),
  help_load     boolean NOT NULL DEFAULT false,
  rate_id       uuid NOT NULL REFERENCES logistics.local_rate(rate_id),
  pickup_at     timestamptz NOT NULL,
  state         text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'searching', 'found', 'no_driver')),
  search_at     timestamptz NOT NULL,                                   -- เริ่มเสนอรถ
  search_until  timestamptz NOT NULL,
  radius_km     smallint,
  pickup_eta_at timestamptz,
  delivery_pin  text NOT NULL CHECK (delivery_pin ~ '^[0-9]{4}$'),
  pin_tries     smallint NOT NULL DEFAULT 0,
  pod           text CHECK (pod IN ('pin', 'proof')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS local_job_wait_idx ON logistics.local_job (search_at) WHERE state IN ('waiting', 'no_driver');

-- ---------------------------------------------------------------- 5. ตารางเดิม: ยอมรับค่าใหม่
ALTER TABLE procurement.transport_job DROP CONSTRAINT IF EXISTS transport_job_vehicle_class_check;
ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_vehicle_class_check CHECK (vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer') OR (source_type = 'local' AND vehicle_class IN ('motorcycle', 'car', 'suv')));
ALTER TABLE procurement.transport_job DROP CONSTRAINT IF EXISTS transport_job_source_type_check;
ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_source_type_check CHECK (source_type IN ('direct', 'marketplace', 'market', 'local'));
ALTER TABLE procurement.transport_fee_rule DROP CONSTRAINT IF EXISTS transport_fee_rule_job_type_check;
ALTER TABLE procurement.transport_fee_rule ADD CONSTRAINT transport_fee_rule_job_type_check CHECK (job_type IN ('all', 'direct', 'multi_stop', 'cross_border', 'heavy', 'procurement', 'group_buy', 'local'));
ALTER TABLE logistics.dispatch_offer DROP CONSTRAINT IF EXISTS dispatch_offer_tier_check;
ALTER TABLE logistics.dispatch_offer ADD CONSTRAINT dispatch_offer_tier_check CHECK (tier IN ('own', 'route_primary', 'route_support', 'queue', 'regional', 'override', 'nearby'));
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return', 'border_from', 'border_to', 'border_release', 'border_permit', 'extra', 'claim', 'payment', 'market_job_before', 'market_job_after', 'local_job'));
CREATE INDEX IF NOT EXISTS dispatch_offer_driver_live_idx ON logistics.dispatch_offer (driver_id) WHERE status = 'offered' AND tier = 'nearby';

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.local_rate, logistics.local_job TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.local_quote TO agrolink_app;

SELECT 'พร้อมใช้: เรียกรถในพื้นที่ ช่วง 2' AS result, (SELECT booking_open FROM logistics.on_demand_setting) AS booking_open, (SELECT count(*) FROM logistics.local_rate WHERE active) AS active_rates, (SELECT count(*) FROM logistics.local_job) AS local_jobs;
