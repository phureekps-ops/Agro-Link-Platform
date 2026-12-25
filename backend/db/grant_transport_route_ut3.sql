-- ============================================================
-- AgroLink หลายจุดส่งและรับงานตามเส้นทาง (Universal Transport SDS V2.0 ช่วง 3) — 2026-12
--   1. ค่าตั้ง                    สวิตช์รับงานตามเส้นทาง (เริ่มปิด) จำนวนจุดส่ง ระยะเวลาที่ยอมให้ช้า
--   2. logistics.local_rate.stop_satang   ค่าจุดส่งเพิ่ม (ว่าง = อัตรานั้นไม่รับงานหลายจุด)
--   3. logistics.local_stop      รหัสรับของแยกรายจุดส่ง
--   4. logistics.driver_route    คนขับบอกว่ากำลังจะไปไหน อ้อมได้แค่ไหน
--   5. logistics.local_trip      ลำดับแวะของเที่ยวที่มีหลายงาน · งานในเที่ยวเดียวกันใช้ปฏิทินรถร่วมกัน
--   ไม่เปลี่ยนงาน ราคา ค่าธรรมเนียม ส่วนแบ่ง หรือเงินที่ใช้อยู่
-- รันหลัง grant_transport_local_ut2.sql · รันซ้ำได้ ไม่ทับค่าที่ตั้งเอง
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.local_job') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_transport_local_ut2.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ค่าตั้ง
ALTER TABLE logistics.on_demand_setting
  ADD COLUMN IF NOT EXISTS along_open          boolean  NOT NULL DEFAULT false,   -- เปิดให้คนขับรับงานตามเส้นทาง
  ADD COLUMN IF NOT EXISTS max_drops           smallint NOT NULL DEFAULT 5,       -- จุดส่งสูงสุดต่องาน
  ADD COLUMN IF NOT EXISTS along_max_jobs      smallint NOT NULL DEFAULT 3,       -- งานพร้อมกันสูงสุดต่อเที่ยว
  ADD COLUMN IF NOT EXISTS along_max_delay_min smallint NOT NULL DEFAULT 30,      -- งานเดิมช้าลงได้ไม่เกิน (ต้องมากกว่า handling_minutes)
  ADD COLUMN IF NOT EXISTS along_max_eta_min   smallint NOT NULL DEFAULT 60;      -- งานทันที: ต้องถึงจุดรับภายใน
ALTER TABLE logistics.on_demand_setting DROP CONSTRAINT IF EXISTS on_demand_setting_along;
ALTER TABLE logistics.on_demand_setting ADD CONSTRAINT on_demand_setting_along CHECK (max_drops BETWEEN 1 AND 10 AND along_max_jobs BETWEEN 1 AND 6 AND along_max_delay_min BETWEEN 0 AND 120 AND along_max_eta_min BETWEEN 5 AND 360);

-- ---------------------------------------------------------------- 2. ค่าจุดส่งเพิ่ม
ALTER TABLE logistics.local_rate ADD COLUMN IF NOT EXISTS stop_satang integer CHECK (stop_satang BETWEEN 0 AND 10000000);

-- ---------------------------------------------------------------- 3. หลายจุดส่ง
ALTER TABLE logistics.local_job ADD COLUMN IF NOT EXISTS drops    smallint NOT NULL DEFAULT 1 CHECK (drops BETWEEN 1 AND 10);
ALTER TABLE logistics.local_job ADD COLUMN IF NOT EXISTS share_ok boolean  NOT NULL DEFAULT true;            -- ลูกค้ายอมให้มีของงานอื่นบนรถคันเดียวกัน
ALTER TABLE logistics.local_job ADD COLUMN IF NOT EXISTS trip_id  uuid REFERENCES procurement.transport_job(job_id);   -- เที่ยวเดียวกัน = งานแรกของเที่ยว · ว่าง = วิ่งงานเดียว
ALTER TABLE logistics.local_job ADD COLUMN IF NOT EXISTS extra_km numeric(7,2) CHECK (extra_km >= 0);        -- ระยะที่คนขับวิ่งเพิ่มเมื่อรับตามเส้นทาง
CREATE INDEX IF NOT EXISTS local_job_trip_idx ON logistics.local_job (trip_id) WHERE trip_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS logistics.local_stop (
  stop_id      uuid PRIMARY KEY REFERENCES logistics.work_stop(stop_id),
  delivery_pin text NOT NULL CHECK (delivery_pin ~ '^[0-9]{4}$'),
  pin_tries    smallint NOT NULL DEFAULT 0,
  pod          text CHECK (pod IN ('pin', 'proof'))
);

-- ---------------------------------------------------------------- 4. เส้นทางของคนขับ
CREATE TABLE IF NOT EXISTS logistics.driver_route (
  route_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id          uuid NOT NULL REFERENCES logistics.carrier_driver(driver_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  label              text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  dest_lat           double precision NOT NULL CHECK (dest_lat BETWEEN 5 AND 21),
  dest_lng           double precision NOT NULL CHECK (dest_lng BETWEEN 97 AND 106),
  depart_at          timestamptz NOT NULL DEFAULT now(),
  arrive_by          timestamptz,
  max_detour_km      smallint NOT NULL CHECK (max_detour_km BETWEEN 1 AND 100),
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  ended_at           timestamptz,
  CHECK (arrive_by IS NULL OR arrive_by > depart_at),
  CHECK (active = (ended_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS driver_route_once ON logistics.driver_route (driver_id) WHERE active;
CREATE UNIQUE INDEX IF NOT EXISTS driver_route_vehicle_once ON logistics.driver_route (carrier_vehicle_id) WHERE active;

-- ---------------------------------------------------------------- 5. เที่ยวที่มีหลายงาน
CREATE TABLE IF NOT EXISTS logistics.local_trip (
  trip_id    uuid PRIMARY KEY REFERENCES procurement.transport_job(job_id),
  stop_order jsonb NOT NULL CHECK (jsonb_typeof(stop_order) = 'array'),       -- ["<job_id>:p", "<job_id>:d", …]
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- งานในเที่ยวเดียวกันจองช่วงเวลาทับกันได้ (trip_key เดียวกัน) · ชนกับงานนอกเที่ยวยังถูกปฏิเสธเหมือนเดิม · งานอื่นทุกประเภทเหมือนเดิม
CREATE OR REPLACE FUNCTION logistics.trg_booking_transport_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_state text := CASE WHEN NEW.status IN ('assigned', 'picked_up', 'in_transit') THEN 'active' WHEN NEW.status IN ('delivered', 'completed') THEN 'done' ELSE 'cancelled' END; v_trip uuid; v_vk text; v_dk text;
BEGIN
  IF NEW.source_type = 'local' THEN SELECT trip_id INTO v_trip FROM logistics.local_job WHERE job_id = NEW.job_id; END IF;
  IF v_trip IS NULL THEN
    PERFORM logistics.sync_work('transport_job', NEW.job_id, NEW.carrier_org_id, NEW.carrier_vehicle_id, NEW.driver_id, NEW.job_no, NEW.plan_start_at, NEW.plan_end_at, v_state, 0);
    RETURN NULL;
  END IF;
  SELECT logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) INTO v_vk FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = NEW.carrier_vehicle_id;
  SELECT logistics.driver_key(license_no, full_name, driver_id) INTO v_dk FROM logistics.carrier_driver WHERE driver_id = NEW.driver_id;
  PERFORM logistics.sync_booking('transport_job', NEW.job_id, 'vehicle', NEW.carrier_org_id, NEW.carrier_vehicle_id, v_vk, 'transport_job:' || v_trip, NEW.job_no, NEW.plan_start_at, NEW.plan_end_at, CASE WHEN NEW.carrier_vehicle_id IS NULL THEN 'cancelled' ELSE v_state END, 0);
  PERFORM logistics.sync_booking('transport_job', NEW.job_id, 'driver', NEW.carrier_org_id, NEW.driver_id, v_dk, 'transport_job:' || v_trip, NEW.job_no, NEW.plan_start_at, NEW.plan_end_at, CASE WHEN NEW.driver_id IS NULL THEN 'cancelled' ELSE v_state END, 0);
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.local_stop, logistics.local_trip TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.driver_route TO agrolink_app;

SELECT 'พร้อมใช้: หลายจุดส่งและรับงานตามเส้นทาง ช่วง 3' AS result, (SELECT along_open FROM logistics.on_demand_setting) AS along_open, (SELECT max_drops FROM logistics.on_demand_setting) AS max_drops, (SELECT count(*) FROM logistics.driver_route WHERE active) AS active_routes;
