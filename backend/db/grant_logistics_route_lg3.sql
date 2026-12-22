-- ============================================================
-- ระบบขนส่งรวม ช่วง 3 (LG3) — เส้นทางประจำ: ตารางรอบรถ ความจุ รถหลัก/รถเพิ่ม/รถสำรอง และการจองกำลังรถล่วงหน้า — 2026-12
--   1. logistics.transport_route       เส้นทาง 5 แบบ (ประจำจุดต่อจุด · หลายจุดตามแนวทาง · ภูมิภาค · ตามตารางเวลา · เปิดเมื่อมีคำสั่งซื้อ) + ขีดความสามารถ ราคา SLA
--   2. logistics.route_schedule        วันและเวลาบริการ → logistics.route_round = รอบรถรายวัน (เวลาตัดรอบ จำนวนรถ น้ำหนักสูงสุด ปริมาณคาดการณ์)
--   3. logistics.route_truck           รถหลัก (primary) · รถประจำเพิ่ม (secondary) · รถสำรองของเส้นทาง (backup) เรียงลำดับได้
--                                      รถคันเดียวประจำได้หลายเส้นทางเมื่อเวลาไม่ทับกัน (ตรวจตอนอนุมัติ/เพิ่มตาราง)
--   4. logistics.route_reservation     จองกำลังรถเข้ารอบ: ผู้ดูแลเส้นทางขอ → ผู้ขนส่งตอบรับ → ล็อกเวลาในปฏิทินจอง (ช่วง 1)
--                                      ถึงเวลาตัดรอบแล้วยังไม่มีงาน = คืนรถอัตโนมัติ · ไม่ตอบในเวลา = หมดอายุ
--   5. logistics.transport_route_log   ประวัติทุกการเปลี่ยนแปลง
-- สิทธิ์รถประจำ = ได้รับข้อเสนอก่อน ไม่ใช่การรับประกันปริมาณงาน (การเสนองานตามลำดับสิทธิ์ทำในช่วง 4)
-- รันหลัง grant_logistics_queue_lg2.sql · รันซ้ำได้ · ไม่แตะงานขนส่งเดิม
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.truck_queue') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_queue_lg2.sql ก่อน'; END IF;
END $$;

ALTER TABLE logistics.resource_booking DROP CONSTRAINT IF EXISTS resource_booking_source_kind_check;
ALTER TABLE logistics.resource_booking ADD CONSTRAINT resource_booking_source_kind_check
  CHECK (source_kind IN ('transport_job', 'procurement_trip', 'group_buy_trip', 'coop_shipment', 'fleet_block', 'route_reservation'));

-- ---------------------------------------------------------------- 1. เส้นทาง
CREATE SEQUENCE IF NOT EXISTS logistics.transport_route_seq;
CREATE TABLE IF NOT EXISTS logistics.transport_route (
  route_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_no         text NOT NULL UNIQUE,
  owner_org_id     uuid REFERENCES identity.organization(org_id),        -- ผู้ดูแลเส้นทาง · NULL = AgroLink
  name             text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 120),
  route_type       text NOT NULL CHECK (route_type IN ('fixed', 'corridor', 'regional', 'scheduled', 'on_demand')),
  origin_name      text NOT NULL CHECK (char_length(origin_name) BETWEEN 2 AND 200),
  origin_province  text NOT NULL,
  dest_name        text NOT NULL CHECK (char_length(dest_name) BETWEEN 2 AND 200),
  dest_province    text NOT NULL,
  stops            jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(stops) = 'array' AND jsonb_array_length(stops) <= 30),  -- [{ name, province }] ตามลำดับ
  service_provinces text[] NOT NULL DEFAULT '{}',                         -- พื้นที่บริการเพิ่ม (เส้นทางภูมิภาค)
  distance_km      numeric(7,1) CHECK (distance_km IS NULL OR distance_km > 0),
  cargo_types      text[] NOT NULL DEFAULT '{}',
  vehicle_classes  text[] NOT NULL DEFAULT '{}' CHECK (vehicle_classes <@ ARRAY['pickup', '6w', '10w', 'trailer']),
  cutoff_minutes   integer NOT NULL DEFAULT 720 CHECK (cutoff_minutes BETWEEN 0 AND 10080),   -- ปิดรับงานก่อนเวลารับสินค้า
  max_trips_per_day integer CHECK (max_trips_per_day IS NULL OR max_trips_per_day BETWEEN 1 AND 500),
  max_tons         numeric(9,2) CHECK (max_tons IS NULL OR max_tons > 0),       -- ต่อรอบ (รวมทุกคัน)
  max_cbm          numeric(9,2) CHECK (max_cbm IS NULL OR max_cbm > 0),
  max_stops        smallint CHECK (max_stops IS NULL OR max_stops BETWEEN 1 AND 30),
  price_type       text NOT NULL DEFAULT 'system' CHECK (price_type IN ('system', 'per_trip', 'per_ton')),
  price_amount     numeric(12,2) CHECK (price_amount IS NULL OR price_amount > 0),
  sla              text CHECK (sla IS NULL OR char_length(sla) <= 1000),
  rules            text CHECK (rules IS NULL OR char_length(rules) <= 2000),
  contact_name     text CHECK (contact_name IS NULL OR char_length(contact_name) <= 120),
  contact_phone    text CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9]{9,12}$'),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'closed')),
  status_note      text CHECK (status_note IS NULL OR char_length(status_note) <= 300),
  reviewed_by      text,
  reviewed_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_route_price CHECK ((price_type = 'system') = (price_amount IS NULL))
);
CREATE INDEX IF NOT EXISTS transport_route_owner_idx ON logistics.transport_route (owner_org_id);

-- ---------------------------------------------------------------- 2. ตาราง + รอบรถ
CREATE TABLE IF NOT EXISTS logistics.route_schedule (
  schedule_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id       uuid NOT NULL REFERENCES logistics.transport_route(route_id),
  days           smallint[] NOT NULL CHECK (days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[] AND cardinality(days) > 0),
  pickup_time    time NOT NULL,                                            -- เวลารับสินค้า
  depart_time    time NOT NULL,
  arrive_time    time NOT NULL,
  arrive_day     smallint NOT NULL DEFAULT 0 CHECK (arrive_day BETWEEN 0 AND 3),  -- ถึงปลายทางหลังวันออกกี่วัน
  trucks         smallint NOT NULL DEFAULT 1 CHECK (trucks BETWEEN 1 AND 100),
  effective_from date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Bangkok')::date,
  effective_until date,
  ended_at       timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT route_schedule_times CHECK (depart_time >= pickup_time AND (arrive_day > 0 OR arrive_time > depart_time)),
  CONSTRAINT route_schedule_period CHECK (effective_until IS NULL OR effective_until >= effective_from)
);
CREATE INDEX IF NOT EXISTS route_schedule_route_idx ON logistics.route_schedule (route_id) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS logistics.route_round (
  round_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id       uuid NOT NULL REFERENCES logistics.transport_route(route_id),
  schedule_id    uuid REFERENCES logistics.route_schedule(schedule_id),    -- NULL = รอบพิเศษ/เปิดเมื่อมีคำสั่งซื้อ
  service_date   date NOT NULL,
  pickup_at      timestamptz NOT NULL,
  depart_at      timestamptz NOT NULL,
  arrive_at      timestamptz NOT NULL,
  cutoff_at      timestamptz NOT NULL,
  trucks         smallint NOT NULL CHECK (trucks BETWEEN 1 AND 100),
  forecast_tons  numeric(9,2) CHECK (forecast_tons IS NULL OR forecast_tons >= 0),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cancelled')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT route_round_once UNIQUE (schedule_id, service_date),
  CONSTRAINT route_round_times CHECK (depart_at >= pickup_at AND arrive_at > depart_at AND cutoff_at <= pickup_at)
);
CREATE INDEX IF NOT EXISTS route_round_route_idx ON logistics.route_round (route_id, pickup_at);

/** สร้างรอบรถจากตารางของเส้นทางที่เปิดอยู่ ในช่วงวันที่กำหนด (ไม่สร้างซ้ำ ไม่สร้างย้อนหลัง) */
CREATE OR REPLACE FUNCTION logistics.ensure_route_rounds(p_from date, p_to date, p_route uuid DEFAULT NULL) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  IF p_to - p_from > 62 THEN RAISE EXCEPTION 'ช่วงวันที่ยาวเกิน 62 วัน'; END IF;
  INSERT INTO logistics.route_round (route_id, schedule_id, service_date, pickup_at, depart_at, arrive_at, cutoff_at, trucks)
  SELECT s.route_id, s.schedule_id, d::date, (d::date + s.pickup_time) AT TIME ZONE 'Asia/Bangkok', (d::date + s.depart_time) AT TIME ZONE 'Asia/Bangkok',
         (d::date + s.arrive_day + s.arrive_time) AT TIME ZONE 'Asia/Bangkok', (d::date + s.pickup_time) AT TIME ZONE 'Asia/Bangkok' - make_interval(mins => r.cutoff_minutes), s.trucks
    FROM logistics.route_schedule s JOIN logistics.transport_route r ON r.route_id = s.route_id AND r.status = 'active'
    CROSS JOIN LATERAL generate_series(GREATEST(p_from, s.effective_from, (now() AT TIME ZONE 'Asia/Bangkok')::date)::timestamp, LEAST(p_to, COALESCE(s.effective_until, p_to))::timestamp, interval '1 day') d
   WHERE s.ended_at IS NULL AND (p_route IS NULL OR s.route_id = p_route) AND EXTRACT(dow FROM d)::smallint = ANY (s.days)
     AND (d::date + s.pickup_time) AT TIME ZONE 'Asia/Bangkok' > now()
     AND NOT EXISTS (SELECT 1 FROM logistics.route_round x WHERE x.schedule_id = s.schedule_id AND x.service_date = d::date)
  ON CONFLICT ON CONSTRAINT route_round_once DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- ---------------------------------------------------------------- 3. รถประจำเส้นทาง
CREATE TABLE IF NOT EXISTS logistics.route_truck (
  route_truck_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id           uuid NOT NULL REFERENCES logistics.transport_route(route_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  resource_key       text NOT NULL,
  requested_role     text NOT NULL CHECK (requested_role IN ('primary', 'secondary', 'backup')),
  role               text NOT NULL CHECK (role IN ('primary', 'secondary', 'backup')),
  rank               smallint NOT NULL DEFAULT 1 CHECK (rank BETWEEN 1 AND 99),       -- ลำดับในบทบาทเดียวกัน
  days               smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}' CHECK (days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[] AND cardinality(days) > 0),
  offer_price        numeric(12,2) CHECK (offer_price IS NULL OR offer_price > 0),    -- ราคาที่ผู้ขนส่งเสนอ (หน่วยตาม price_type ของเส้นทาง)
  effective_from     date,
  effective_until    date,
  contact_phone      text CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9]{9,12}$'),
  note               text CHECK (note IS NULL OR char_length(note) <= 300),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'rejected', 'left', 'removed')),
  decision_note      text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  decided_by         text,
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT route_truck_period CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS route_truck_once ON logistics.route_truck (route_id, resource_key) WHERE status IN ('pending', 'active', 'suspended');
CREATE INDEX IF NOT EXISTS route_truck_org_idx ON logistics.route_truck (org_id, status);
CREATE INDEX IF NOT EXISTS route_truck_key_idx ON logistics.route_truck (resource_key) WHERE status = 'active';

-- ---------------------------------------------------------------- 4. การจองกำลังรถเข้ารอบ
CREATE TABLE IF NOT EXISTS logistics.route_reservation (
  reservation_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id           uuid NOT NULL REFERENCES logistics.route_round(round_id),
  route_truck_id     uuid NOT NULL REFERENCES logistics.route_truck(route_truck_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  resource_key       text NOT NULL,
  label              text NOT NULL,
  plan_start_at      timestamptz NOT NULL,
  plan_end_at        timestamptz NOT NULL,
  price_type         text NOT NULL,                                        -- เงื่อนไขราคา ณ วันที่ขอ
  price_amount       numeric(12,2),
  -- requested รอตอบรับ · reserved ล็อกรถแล้ว · confirmed ผู้ดูแลยืนยันว่ามีงาน (ไม่คืนอัตโนมัติ) · used ใช้กับงานจริงแล้ว
  -- declined ผู้ขนส่งไม่รับ · expired ไม่ตอบในเวลา · released ถึงเวลาตัดรอบไม่มีงาน คืนรถ · cancelled ยกเลิก
  status             text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'reserved', 'confirmed', 'used', 'declined', 'expired', 'released', 'cancelled')),
  respond_by         timestamptz NOT NULL,
  release_at         timestamptz NOT NULL,
  responded_at       timestamptz,
  work_kind          text CHECK (work_kind IS NULL OR work_kind IN ('transport_job', 'procurement_trip')),
  work_id            uuid,
  work_tons          numeric(9,2),
  reason             text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT route_reservation_period CHECK (plan_end_at > plan_start_at),
  CONSTRAINT route_reservation_work CHECK ((status = 'used') = (work_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS route_reservation_once ON logistics.route_reservation (round_id, resource_key) WHERE status IN ('requested', 'reserved', 'confirmed', 'used');
CREATE INDEX IF NOT EXISTS route_reservation_org_idx ON logistics.route_reservation (org_id, plan_start_at);
CREATE INDEX IF NOT EXISTS route_reservation_due_idx ON logistics.route_reservation (status, respond_by, release_at) WHERE status IN ('requested', 'reserved');

CREATE TABLE IF NOT EXISTS logistics.transport_route_log (
  log_id         bigserial PRIMARY KEY,
  route_id       uuid NOT NULL REFERENCES logistics.transport_route(route_id),
  route_truck_id uuid REFERENCES logistics.route_truck(route_truck_id),
  round_id       uuid REFERENCES logistics.route_round(round_id),
  action         text NOT NULL,
  detail         jsonb NOT NULL DEFAULT '{}',
  actor          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transport_route_log_idx ON logistics.transport_route_log (route_id, log_id DESC);

/** ล็อก/คืนเวลาในปฏิทินจองกลาง */
CREATE OR REPLACE FUNCTION logistics.trg_booking_route_reservation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM logistics.sync_work('route_reservation', NEW.reservation_id, NEW.org_id, NEW.carrier_vehicle_id, NEW.driver_id, NEW.label, NEW.plan_start_at, NEW.plan_end_at,
    CASE WHEN NEW.status IN ('reserved', 'confirmed') THEN 'active' ELSE 'cancelled' END, 0);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_route_reservation ON logistics.route_reservation;
CREATE TRIGGER booking_route_reservation AFTER INSERT OR UPDATE OF status, driver_id, plan_start_at, plan_end_at ON logistics.route_reservation
  FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_route_reservation();

/** ไม่ตอบในเวลา = หมดอายุ · ถึงเวลาตัดรอบแล้วไม่มีงาน = คืนรถ — เรียกทุก 1 นาทีและก่อนตรวจเวลาชน */
CREATE OR REPLACE FUNCTION logistics.release_due_reservations() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  WITH due AS (
    SELECT reservation_id FROM logistics.route_reservation
     WHERE (status = 'requested' AND respond_by <= now()) OR (status = 'reserved' AND release_at <= now()) ORDER BY reservation_id LIMIT 500 FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE logistics.route_reservation v SET status = CASE v.status WHEN 'requested' THEN 'expired' ELSE 'released' END, updated_at = now()
      FROM due WHERE v.reservation_id = due.reservation_id RETURNING v.reservation_id, v.round_id, v.route_truck_id, v.status
  )
  INSERT INTO logistics.transport_route_log (route_id, route_truck_id, round_id, action, actor)
  SELECT o.route_id, u.route_truck_id, u.round_id, 'reservation_' || u.status, 'system' FROM upd u JOIN logistics.route_round o ON o.round_id = u.round_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- ---------------------------------------------------------------- 5. เปลี่ยนทะเบียนรถประจำเส้นทาง → ตรวจใหม่
CREATE OR REPLACE FUNCTION logistics.trg_route_truck_rekey() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; v_new text := logistics.vehicle_key(NEW.license_plate, NEW.plate_province, NEW.carrier_vehicle_id);
BEGIN
  IF v_new = logistics.vehicle_key(OLD.license_plate, OLD.plate_province, OLD.carrier_vehicle_id) THEN RETURN NULL; END IF;
  FOR r IN SELECT * FROM logistics.route_truck WHERE carrier_vehicle_id = NEW.carrier_vehicle_id AND status IN ('pending', 'active', 'suspended') FOR UPDATE LOOP
    BEGIN
      UPDATE logistics.route_truck SET resource_key = v_new, status = CASE WHEN status = 'active' THEN 'pending' ELSE status END,
             decision_note = CASE WHEN status = 'active' THEN 'เปลี่ยนทะเบียนรถ — รอผู้ดูแลเส้นทางตรวจใหม่' ELSE decision_note END, updated_at = now() WHERE route_truck_id = r.route_truck_id;
    EXCEPTION WHEN unique_violation THEN
      UPDATE logistics.route_truck SET status = 'removed', decision_note = 'ทะเบียนใหม่ซ้ำกับรถที่อยู่ในเส้นทางแล้ว', updated_at = now() WHERE route_truck_id = r.route_truck_id;
    END;
    INSERT INTO logistics.transport_route_log (route_id, route_truck_id, action, detail, actor)
    VALUES (r.route_id, r.route_truck_id, 'plate_changed', jsonb_build_object('from', OLD.license_plate, 'to', NEW.license_plate), 'system');
  END LOOP;
  -- รอบที่ยังไม่วิ่ง: ยกเลิกคำขอ/การจองของทะเบียนเดิม
  UPDATE logistics.route_reservation SET status = 'cancelled', reason = 'เปลี่ยนทะเบียนรถ', updated_at = now()
   WHERE carrier_vehicle_id = NEW.carrier_vehicle_id AND status IN ('requested', 'reserved', 'confirmed') AND plan_start_at > now();
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS route_truck_rekey ON logistics.carrier_vehicle;
CREATE TRIGGER route_truck_rekey AFTER UPDATE OF license_plate, plate_province ON logistics.carrier_vehicle FOR EACH ROW EXECUTE FUNCTION logistics.trg_route_truck_rekey();

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.transport_route, logistics.route_schedule, logistics.route_round, logistics.route_truck, logistics.route_reservation TO agrolink_app;
GRANT DELETE ON logistics.route_round TO agrolink_app;
GRANT SELECT, INSERT ON logistics.transport_route_log TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE logistics.transport_route_seq TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.transport_route_log_log_id_seq TO agrolink_app;
REVOKE ALL ON FUNCTION logistics.ensure_route_rounds(date, date, uuid), logistics.release_due_reservations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION logistics.ensure_route_rounds(date, date, uuid), logistics.release_due_reservations() TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: เส้นทาง % เส้นทาง', (SELECT count(*) FROM logistics.transport_route); END $$;
