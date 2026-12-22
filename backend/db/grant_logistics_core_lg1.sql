-- ============================================================
-- ระบบขนส่งรวม ช่วง 1 (LG1) — ทะเบียนรถ/คนขับกลาง + ปฏิทินจอง (รถหนึ่งคัน/คนขับหนึ่งคน รับได้หนึ่งงานต่อหนึ่งช่วงเวลา) — 2026-12
--   1. logistics.resource_booking = ปฏิทินจองกลางของงานขนส่งทั้ง 4 ระบบ:
--        transport_job (เรียกรถ) · procurement_trip (จัดซื้อ) · group_buy_trip (ประมูลรวมออเดอร์) · coop_shipment (สหกรณ์) + fleet_block (ซ่อมบำรุง/ลางาน)
--      ฐานข้อมูลปฏิเสธช่วงเวลาที่ทับกันเอง (EXCLUDE) — trigger บนตารางงานเดิมจอง/คืนเวลาให้อัตโนมัติ ทุกเส้นทางโค้ดจึงใช้กติกาเดียวกัน
--   2. รถคันเดียวกันที่ขึ้นทะเบียนไว้หลายบริษัท (ทะเบียน + จังหวัดเดียวกัน) และคนขับคนเดียวกัน (เลขใบขับขี่ + ชื่อเดียวกัน) ใช้ปฏิทินเดียวกัน
--   3. งานจบก่อนเวลา → คืนเวลาที่เหลือ · ยกเลิก → คืนทั้งช่วง
--   4. เที่ยวรถของสหกรณ์: เที่ยวของสหกรณ์เดียวกัน รถคันเดียวกัน วันเดียวกัน = แผนเที่ยวเดียวกัน (ส่งหลายจุด) ไม่ถือว่าชนกัน
--   5. ข้อมูลรถเพิ่ม (ลักษณะตัวถัง ปริมาตร ความยาว ภาษี/ทะเบียนหมดอายุ) · เอกสารรถ/คนขับ · ทีมงานตรวจ (ยังไม่บังคับ — เปิดบังคับได้ในหน้าแอดมิน)
--   6. มุมมองรวม logistics.v_transport_work (สถานะกลางชุดเดียว)
-- งานเดิม: ใส่ช่วงเวลาโดยประมาณให้ · งานเดิมที่เวลาชนกันอยู่แล้วจะยังไม่จองเวลา (แสดงให้ผู้ขนส่งกำหนดเวลาใหม่) — ไม่แก้สถานะงานใด
-- รันหลัง grant_supplier_plans.sql / grant_rice_demo_r7.sql / fix_contract_rls_owner.sql · รันซ้ำได้
-- ============================================================
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------- 1. ค่าตั้ง
CREATE TABLE IF NOT EXISTS logistics.transport_settings (
  id                 boolean PRIMARY KEY DEFAULT true CHECK (id),
  load_minutes       integer NOT NULL DEFAULT 60 CHECK (load_minutes BETWEEN 0 AND 720),
  unload_minutes     integer NOT NULL DEFAULT 60 CHECK (unload_minutes BETWEEN 0 AND 720),
  coop_default_hours integer NOT NULL DEFAULT 4 CHECK (coop_default_hours BETWEEN 1 AND 72),
  require_verified   boolean NOT NULL DEFAULT false,
  updated_by         text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO logistics.transport_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- 2. ข้อมูลรถ/คนขับเพิ่ม + ผลตรวจ
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS body_type text;
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS volume_cbm numeric(8,2);
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS cargo_length_m numeric(6,2);
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS registration_expires_on date;
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'unverified';
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS review_note text;
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE logistics.carrier_driver  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'unverified';
ALTER TABLE logistics.carrier_driver  ADD COLUMN IF NOT EXISTS review_note text;
ALTER TABLE logistics.carrier_driver  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE logistics.carrier_driver  ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_body_type_check;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_body_type_check
  CHECK (body_type IS NULL OR body_type IN ('open', 'cage', 'box', 'reefer', 'flatbed', 'tank', 'dump', 'container', 'other'));
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_size_check;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_size_check
  CHECK ((volume_cbm IS NULL OR volume_cbm > 0) AND (cargo_length_m IS NULL OR cargo_length_m > 0));
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_review_check;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_review_check
  CHECK (review_status IN ('unverified', 'pending', 'verified', 'rejected', 'suspended'));
ALTER TABLE logistics.carrier_driver DROP CONSTRAINT IF EXISTS carrier_driver_review_check;
ALTER TABLE logistics.carrier_driver ADD CONSTRAINT carrier_driver_review_check
  CHECK (review_status IN ('unverified', 'pending', 'verified', 'rejected', 'suspended'));

CREATE TABLE IF NOT EXISTS logistics.fleet_document (
  document_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  resource_type text NOT NULL CHECK (resource_type IN ('vehicle', 'driver')),
  resource_id   uuid NOT NULL,
  doc_type      text NOT NULL CHECK (doc_type IN ('registration', 'tax', 'insurance', 'transport_permit', 'driver_license', 'photo', 'other')),
  file_id       uuid NOT NULL REFERENCES storage.file_object(file_id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz
);
CREATE INDEX IF NOT EXISTS fleet_document_resource_idx ON logistics.fleet_document (resource_type, resource_id) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS logistics.fleet_review_log (
  log_id        bigserial PRIMARY KEY,
  resource_type text NOT NULL,
  resource_id   uuid NOT NULL,
  from_status   text,
  to_status     text NOT NULL,
  note          text,
  actor         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fleet_review_log_idx ON logistics.fleet_review_log (resource_type, resource_id, created_at DESC);

-- ---------------------------------------------------------------- 3. กุญแจกลางของรถ/คนขับ
/** ทะเบียนรถ + จังหวัด → กุญแจกลาง · จังหวัดพิมพ์ต่อท้ายทะเบียนก็อ่านได้ · ไม่ทราบจังหวัด = ใช้ id ของรถ (ไม่เดาว่าเป็นคันเดียวกัน) */
CREATE OR REPLACE FUNCTION logistics.plate_core(p_plate text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(upper(regexp_replace(COALESCE(p_plate, ''), '[[:space:].\-]', '', 'g')), '^(.*[0-9])[ก-๙]+$', '\1')
$$;
CREATE OR REPLACE FUNCTION logistics.vehicle_key(p_plate text, p_province text, p_id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  WITH x AS (
    SELECT logistics.plate_core(p_plate) AS core,
           regexp_replace(COALESCE(NULLIF(btrim(p_province), ''),
             substring(regexp_replace(COALESCE(p_plate, ''), '[[:space:].\-]', '', 'g') FROM '[0-9]([ก-๙]+)$'), ''), '[[:space:].ฯ]|^จังหวัด|^จ\.', '', 'g') AS prov)
  SELECT CASE WHEN core = '' OR prov = '' THEN 'v#' || p_id::text
              ELSE 'v:' || core || '|' || CASE WHEN prov IN ('กทม', 'กรุงเทพ', 'กรุงเทพมหานคร') THEN 'กรุงเทพมหานคร' ELSE prov END END FROM x
$$;
/** คนขับ: เลขใบขับขี่ + ชื่อ (ตัดคำนำหน้าและช่องว่าง) — เลขที่พิมพ์มั่วซ้ำกันข้ามบริษัทจึงไม่ถูกนับเป็นคนเดียวกัน */
CREATE OR REPLACE FUNCTION logistics.driver_key(p_license text, p_name text, p_id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  WITH x AS (SELECT upper(regexp_replace(COALESCE(p_license, ''), '[[:space:]./\-]', '', 'g')) AS lic,
                    regexp_replace(regexp_replace(COALESCE(p_name, ''), '[[:space:].]', '', 'g'), '^(นางสาว|นาย|นาง|นส)', '') AS nm)
  SELECT CASE WHEN lic = '' OR nm = '' THEN 'd#' || p_id::text ELSE 'd:' || lic || '|' || nm END FROM x
$$;

-- ---------------------------------------------------------------- 4. ช่วงเวลาตามแผนของงานเดิม
ALTER TABLE procurement.transport_job  ADD COLUMN IF NOT EXISTS plan_start_at timestamptz;
ALTER TABLE procurement.transport_job  ADD COLUMN IF NOT EXISTS plan_end_at   timestamptz;
ALTER TABLE procurement.transport_trip ADD COLUMN IF NOT EXISTS plan_start_at timestamptz;
ALTER TABLE procurement.transport_trip ADD COLUMN IF NOT EXISTS plan_end_at   timestamptz;
ALTER TABLE procurement.shipment_trip  ADD COLUMN IF NOT EXISTS plan_start_at timestamptz;
ALTER TABLE procurement.shipment_trip  ADD COLUMN IF NOT EXISTS plan_end_at   timestamptz;
ALTER TABLE logistics.shipment         ADD COLUMN IF NOT EXISTS plan_end_at   timestamptz;
ALTER TABLE procurement.transport_job  DROP CONSTRAINT IF EXISTS transport_job_plan_check;
ALTER TABLE procurement.transport_job  ADD CONSTRAINT transport_job_plan_check  CHECK (plan_end_at IS NULL OR (plan_start_at IS NOT NULL AND plan_end_at > plan_start_at));
ALTER TABLE procurement.transport_trip DROP CONSTRAINT IF EXISTS transport_trip_plan_check;
ALTER TABLE procurement.transport_trip ADD CONSTRAINT transport_trip_plan_check CHECK (plan_end_at IS NULL OR (plan_start_at IS NOT NULL AND plan_end_at > plan_start_at));
ALTER TABLE procurement.shipment_trip  DROP CONSTRAINT IF EXISTS shipment_trip_plan_check;
ALTER TABLE procurement.shipment_trip  ADD CONSTRAINT shipment_trip_plan_check  CHECK (plan_end_at IS NULL OR (plan_start_at IS NOT NULL AND plan_end_at > plan_start_at));

-- ---------------------------------------------------------------- 5. ปฏิทินจองกลาง
CREATE TABLE IF NOT EXISTS logistics.resource_booking (
  booking_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  resource_type text NOT NULL CHECK (resource_type IN ('vehicle', 'driver', 'coop_vehicle')),
  resource_id   uuid NOT NULL,
  resource_key  text NOT NULL,
  source_kind   text NOT NULL CHECK (source_kind IN ('transport_job', 'procurement_trip', 'group_buy_trip', 'coop_shipment', 'fleet_block')),
  source_id     uuid NOT NULL,
  trip_key      text NOT NULL,
  label         text NOT NULL,
  period        tstzrange NOT NULL CHECK (NOT isempty(period) AND lower(period) IS NOT NULL AND upper(period) IS NOT NULL),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_booking_source_once UNIQUE (source_kind, source_id, resource_type),
  CONSTRAINT resource_booking_no_overlap EXCLUDE USING gist (resource_key WITH =, trip_key WITH <>, period WITH &&) WHERE (status <> 'cancelled')
);
CREATE INDEX IF NOT EXISTS resource_booking_org_idx ON logistics.resource_booking USING gist (org_id, period) WHERE status <> 'cancelled';

CREATE TABLE IF NOT EXISTS logistics.fleet_block (
  block_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  start_at           timestamptz NOT NULL,
  end_at             timestamptz NOT NULL,
  reason             text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 200),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  cancelled_at       timestamptz,
  CHECK (end_at > start_at),
  CHECK (num_nonnulls(carrier_vehicle_id, driver_id) = 1)
);
CREATE INDEX IF NOT EXISTS fleet_block_org_idx ON logistics.fleet_block (org_id, start_at);

/**
 * จอง/ปรับ/คืนเวลาของทรัพยากรหนึ่งรายการให้ตรงกับงาน
 *   p_state: active = จองเต็มช่วงแผน · done = งานจบแล้ว คืนเวลาที่เหลือ (เผื่อลงสินค้า p_tail_min นาที) · อื่น ๆ = คืนทั้งช่วง
 */
CREATE OR REPLACE FUNCTION logistics.sync_booking(
  p_kind text, p_source uuid, p_type text, p_org uuid, p_resource uuid, p_key text, p_trip_key text, p_label text,
  p_start timestamptz, p_end timestamptz, p_state text, p_tail_min integer DEFAULT 0
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE b logistics.resource_booking%ROWTYPE; v_end timestamptz;
BEGIN
  SELECT * INTO b FROM logistics.resource_booking WHERE source_kind = p_kind AND source_id = p_source AND resource_type = p_type FOR UPDATE;
  IF p_state = 'active' AND p_resource IS NOT NULL AND p_start IS NOT NULL AND p_end IS NOT NULL THEN
    IF b.booking_id IS NOT NULL AND b.status = 'active' AND b.resource_key = p_key AND b.resource_id = p_resource AND b.period = tstzrange(p_start, p_end) THEN RETURN; END IF;
    INSERT INTO logistics.resource_booking (org_id, resource_type, resource_id, resource_key, source_kind, source_id, trip_key, label, period)
    VALUES (p_org, p_type, p_resource, p_key, p_kind, p_source, p_trip_key, p_label, tstzrange(p_start, p_end))
    ON CONFLICT ON CONSTRAINT resource_booking_source_once DO UPDATE
      SET org_id = EXCLUDED.org_id, resource_id = EXCLUDED.resource_id, resource_key = EXCLUDED.resource_key, trip_key = EXCLUDED.trip_key,
          label = EXCLUDED.label, period = EXCLUDED.period, status = 'active', updated_at = now();
  ELSIF b.booking_id IS NULL OR b.status <> 'active' THEN
    RETURN;
  ELSIF p_state = 'done' THEN
    v_end := LEAST(upper(b.period), now() + make_interval(mins => p_tail_min));
    IF v_end <= lower(b.period) THEN UPDATE logistics.resource_booking SET status = 'cancelled', updated_at = now() WHERE booking_id = b.booking_id;
    ELSE UPDATE logistics.resource_booking SET status = 'done', period = tstzrange(lower(b.period), v_end), updated_at = now() WHERE booking_id = b.booking_id; END IF;
  ELSE
    UPDATE logistics.resource_booking SET status = 'cancelled', updated_at = now() WHERE booking_id = b.booking_id;
  END IF;
EXCEPTION WHEN exclusion_violation THEN
  RAISE EXCEPTION '%', CASE WHEN p_type = 'driver' THEN 'คนขับติดงานอื่นในช่วงเวลานี้ — เลือกเวลาหรือคนขับอื่น' ELSE 'รถคันนี้ติดงานอื่นในช่วงเวลานี้ — เลือกเวลาหรือรถคันอื่น' END
    USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'resource_booking_no_overlap', TABLE = 'resource_booking', COLUMN = p_type;
END $$;

/** จองทั้งรถและคนขับของงานหนึ่งงาน (ทะเบียนของผู้ขนส่ง) */
CREATE OR REPLACE FUNCTION logistics.sync_work(
  p_kind text, p_source uuid, p_org uuid, p_vehicle uuid, p_driver uuid, p_label text, p_start timestamptz, p_end timestamptz, p_state text, p_tail_min integer
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_vk text; v_dk text; v_tk text := p_kind || ':' || p_source;
BEGIN
  SELECT logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) INTO v_vk FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = p_vehicle;
  SELECT logistics.driver_key(license_no, full_name, driver_id) INTO v_dk FROM logistics.carrier_driver WHERE driver_id = p_driver;
  PERFORM logistics.sync_booking(p_kind, p_source, 'vehicle', p_org, p_vehicle, v_vk, v_tk, p_label, p_start, p_end, CASE WHEN p_vehicle IS NULL THEN 'cancelled' ELSE p_state END, p_tail_min);
  PERFORM logistics.sync_booking(p_kind, p_source, 'driver', p_org, p_driver, v_dk, v_tk, p_label, p_start, p_end, CASE WHEN p_driver IS NULL THEN 'cancelled' ELSE p_state END, p_tail_min);
END $$;

CREATE OR REPLACE FUNCTION logistics.trg_booking_transport_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM logistics.sync_work('transport_job', NEW.job_id, NEW.carrier_org_id, NEW.carrier_vehicle_id, NEW.driver_id, NEW.job_no, NEW.plan_start_at, NEW.plan_end_at,
    CASE WHEN NEW.status IN ('assigned', 'picked_up', 'in_transit') THEN 'active' WHEN NEW.status IN ('delivered', 'completed') THEN 'done' ELSE 'cancelled' END, 0);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_transport_job ON procurement.transport_job;
CREATE TRIGGER booking_transport_job AFTER INSERT OR UPDATE OF status, carrier_vehicle_id, driver_id, plan_start_at, plan_end_at ON procurement.transport_job
  FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_transport_job();

CREATE OR REPLACE FUNCTION logistics.trg_booking_transport_trip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t record;
BEGIN
  SELECT carrier_org_id, order_no INTO t FROM procurement.transport_order WHERE order_id = NEW.order_id;
  PERFORM logistics.sync_work('procurement_trip', NEW.trip_id, t.carrier_org_id, NEW.carrier_vehicle_id, NEW.driver_id, t.order_no || ' #' || NEW.trip_seq, NEW.plan_start_at, NEW.plan_end_at,
    CASE WHEN NEW.status IN ('assigned', 'in_transit') THEN 'active' WHEN NEW.status = 'arrived' THEN 'done' ELSE 'cancelled' END,
    (SELECT unload_minutes FROM logistics.transport_settings));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_transport_trip ON procurement.transport_trip;
CREATE TRIGGER booking_transport_trip AFTER INSERT OR UPDATE OF status, carrier_vehicle_id, driver_id, plan_start_at, plan_end_at ON procurement.transport_trip
  FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_transport_trip();

CREATE OR REPLACE FUNCTION logistics.trg_booking_shipment_trip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM logistics.sync_work('group_buy_trip', NEW.trip_id, NEW.carrier_org_id, NEW.carrier_vehicle_id, NEW.driver_id, NEW.trip_no, NEW.plan_start_at, NEW.plan_end_at,
    CASE WHEN NEW.status IN ('planned', 'loading', 'in_transit') THEN 'active' WHEN NEW.status = 'completed' THEN 'done' ELSE 'cancelled' END, 0);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_shipment_trip ON procurement.shipment_trip;
CREATE TRIGGER booking_shipment_trip AFTER INSERT OR UPDATE OF status, carrier_vehicle_id, driver_id, plan_start_at, plan_end_at ON procurement.shipment_trip
  FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_shipment_trip();

/** เที่ยวรถของสหกรณ์: ผู้ขนส่งที่ผูกบัญชีไว้ + ทะเบียนตรงกับรถในทะเบียนของผู้ขนส่ง → ใช้ปฏิทินของรถคันนั้น · ไม่ผูก = ปฏิทินรถของสหกรณ์เอง */
CREATE OR REPLACE FUNCTION logistics.trg_booking_coop_shipment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v record; m record; n integer; s logistics.transport_settings%ROWTYPE; v_start timestamptz; v_end timestamptz; v_state text; v_key text;
BEGIN
  IF NEW.vehicle_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM logistics.transport_settings;
  v_start := COALESCE(NEW.scheduled_at, NEW.dispatched_at);
  v_end := COALESCE(NEW.plan_end_at, v_start + make_interval(hours => s.coop_default_hours));
  v_state := CASE NEW.status WHEN 'Pending' THEN 'active' WHEN 'InTransit' THEN 'active' WHEN 'Delivered' THEN 'done' ELSE 'cancelled' END;
  SELECT x.license_plate, c.linked_org_id INTO v FROM logistics.vehicle x JOIN logistics.carrier c ON c.carrier_id = x.carrier_id WHERE x.vehicle_id = NEW.vehicle_id;
  v_key := 'coop:' || NEW.org_id || ':' || NEW.vehicle_id || ':' || COALESCE((v_start AT TIME ZONE 'Asia/Bangkok')::date::text, '-');
  SELECT count(*) INTO n FROM logistics.carrier_vehicle cv
   WHERE cv.org_id = v.linked_org_id AND cv.status = 'active' AND logistics.plate_core(cv.license_plate) = logistics.plate_core(v.license_plate);
  IF n = 1 THEN
    SELECT cv.carrier_vehicle_id, logistics.vehicle_key(cv.license_plate, cv.plate_province, cv.carrier_vehicle_id) AS k INTO m FROM logistics.carrier_vehicle cv
     WHERE cv.org_id = v.linked_org_id AND cv.status = 'active' AND logistics.plate_core(cv.license_plate) = logistics.plate_core(v.license_plate);
    PERFORM logistics.sync_booking('coop_shipment', NEW.shipment_id, 'vehicle', v.linked_org_id, m.carrier_vehicle_id, m.k, v_key, 'เที่ยวรถสหกรณ์ → ' || NEW.destination_name, v_start, v_end, v_state, 0);
  ELSE
    PERFORM logistics.sync_booking('coop_shipment', NEW.shipment_id, 'coop_vehicle', NEW.org_id, NEW.vehicle_id, 'c#' || NEW.vehicle_id, v_key, 'เที่ยวรถสหกรณ์ → ' || NEW.destination_name, v_start, v_end, v_state, 0);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_coop_shipment ON logistics.shipment;
CREATE TRIGGER booking_coop_shipment AFTER INSERT OR UPDATE OF status, vehicle_id, scheduled_at, plan_end_at, dispatched_at ON logistics.shipment
  FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_coop_shipment();

CREATE OR REPLACE FUNCTION logistics.trg_booking_fleet_block() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM logistics.sync_work('fleet_block', NEW.block_id, NEW.org_id, NEW.carrier_vehicle_id, NEW.driver_id, NEW.reason, NEW.start_at, NEW.end_at, NEW.status, 0);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS booking_fleet_block ON logistics.fleet_block;
CREATE TRIGGER booking_fleet_block AFTER INSERT OR UPDATE ON logistics.fleet_block FOR EACH ROW EXECUTE FUNCTION logistics.trg_booking_fleet_block();

/** แก้ทะเบียน/จังหวัด/เลขใบขับขี่: ย้ายการจองไปกุญแจใหม่ · ผลตรวจเดิมใช้ไม่ได้ (ต้องส่งตรวจใหม่) */
CREATE OR REPLACE FUNCTION logistics.trg_fleet_rekey() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_old text; v_new text; v_type text; v_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'carrier_vehicle' THEN
    v_type := 'vehicle'; v_id := NEW.carrier_vehicle_id;
    v_old := logistics.vehicle_key(OLD.license_plate, OLD.plate_province, OLD.carrier_vehicle_id); v_new := logistics.vehicle_key(NEW.license_plate, NEW.plate_province, NEW.carrier_vehicle_id);
  ELSE
    v_type := 'driver'; v_id := NEW.driver_id;
    v_old := logistics.driver_key(OLD.license_no, OLD.full_name, OLD.driver_id); v_new := logistics.driver_key(NEW.license_no, NEW.full_name, NEW.driver_id);
  END IF;
  IF v_old = v_new THEN RETURN NEW; END IF;
  IF NEW.review_status IN ('verified', 'pending') THEN NEW.review_status := 'unverified'; NEW.review_note := 'แก้ข้อมูลสำคัญหลังตรวจ — ส่งตรวจใหม่'; END IF;
  UPDATE logistics.resource_booking SET resource_key = v_new, updated_at = now() WHERE resource_type = v_type AND resource_id = v_id AND status <> 'cancelled';
  RETURN NEW;
EXCEPTION WHEN exclusion_violation THEN
  RAISE EXCEPTION 'ทะเบียนนี้มีงานช่วงเวลาเดียวกันอยู่แล้วในอีกรายการ — ตรวจทะเบียน จังหวัด หรือเลขใบขับขี่อีกครั้ง'
    USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'resource_booking_no_overlap', TABLE = 'resource_booking';
END $$;
DROP TRIGGER IF EXISTS fleet_rekey ON logistics.carrier_vehicle;
CREATE TRIGGER fleet_rekey BEFORE UPDATE OF license_plate, plate_province ON logistics.carrier_vehicle FOR EACH ROW EXECUTE FUNCTION logistics.trg_fleet_rekey();
DROP TRIGGER IF EXISTS fleet_rekey ON logistics.carrier_driver;
CREATE TRIGGER fleet_rekey BEFORE UPDATE OF license_no, full_name ON logistics.carrier_driver FOR EACH ROW EXECUTE FUNCTION logistics.trg_fleet_rekey();

-- ---------------------------------------------------------------- 6. มุมมองงานขนส่งรวม (สถานะกลาง)
-- open = หาผู้ขนส่ง · awarded = ได้ผู้ขนส่ง รอจัดรถ · assigned = จัดรถแล้ว · loading = รับ/ขึ้นสินค้า · in_transit · delivered = ส่งถึง · completed · cancelled
CREATE OR REPLACE VIEW logistics.v_transport_work AS
  SELECT 'transport_job'::text AS source_kind, j.job_id AS source_id, j.job_no AS ref_no, j.carrier_org_id, j.requester_org_id AS shipper_org_id,
         COALESCE(ro.org_name, rf.full_name) AS shipper_name, j.cargo_desc AS cargo, j.weight_tons::numeric AS tons, j.origin_province, j.dest_province,
         j.carrier_vehicle_id, j.driver_id, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'name' AS driver_name, j.status AS raw_status,
         CASE WHEN j.status = 'open' THEN 'open' WHEN j.status = 'assigned' AND j.carrier_vehicle_id IS NULL THEN 'awarded' WHEN j.status = 'picked_up' THEN 'loading' ELSE j.status END AS std_status,
         j.pickup_date AS work_date, j.plan_start_at, j.plan_end_at, j.departed_at, j.delivered_at AS arrived_at, j.created_at
    FROM procurement.transport_job j LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id LEFT JOIN identity.farmer rf ON rf.farmer_id = j.requester_farmer_id
  UNION ALL
  SELECT 'procurement_trip', x.trip_id, t.order_no || ' #' || x.trip_seq, t.carrier_org_id, t.shipper_org_id, so.org_name, cm.name_th, x.planned_tons::numeric, t.origin_province, t.destination_province,
         x.carrier_vehicle_id, x.driver_id, x.vehicle_snapshot->>'plate', x.driver_snapshot->>'name', x.status,
         CASE WHEN x.status = 'planned' AND t.status = 'open' THEN 'open' WHEN x.status = 'planned' THEN 'awarded' WHEN x.status = 'arrived' THEN 'delivered' ELSE x.status END,
         COALESCE(x.planned_date, t.pickup_from), x.plan_start_at, x.plan_end_at, x.departed_at, x.arrived_at, x.created_at
    FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
    LEFT JOIN identity.organization so ON so.org_id = t.shipper_org_id LEFT JOIN procurement.commodity cm ON cm.commodity_id = t.commodity_id
  UNION ALL
  SELECT 'group_buy_trip', s.trip_id, s.trip_no, s.carrier_org_id, b.seller_org_id, so.org_name, g.product_description,
         (SELECT sum(p.quantity) FROM procurement.shipment_stop p WHERE p.trip_id = s.trip_id)::numeric, NULL,
         (SELECT string_agg(DISTINCT dn.receiving_snapshot->>'province', ', ') FROM procurement.shipment_stop p JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = p.delivery_note_id WHERE p.trip_id = s.trip_id),
         s.carrier_vehicle_id, s.driver_id, s.vehicle_snapshot->>'license_plate', s.driver_snapshot->>'full_name', s.status,
         CASE WHEN s.status = 'planned' THEN 'assigned' ELSE s.status END,
         (s.planned_departure_at AT TIME ZONE 'Asia/Bangkok')::date, s.plan_start_at, s.plan_end_at, s.departed_at, s.completed_at, s.created_at
    FROM procurement.shipment_trip s JOIN procurement.transport_booking b ON b.booking_id = s.booking_id JOIN procurement.group_buy g ON g.group_buy_id = s.group_buy_id
    LEFT JOIN identity.organization so ON so.org_id = b.seller_org_id
  UNION ALL
  SELECT 'coop_shipment', h.shipment_id, 'SHP-' || upper(left(h.shipment_id::text, 8)), c.linked_org_id, h.org_id, o.org_name, h.destination_name,
         (SELECT sum(i.quantity_ton) FROM logistics.shipment_item i WHERE i.shipment_id = h.shipment_id)::numeric, NULL, NULL,
         NULL, NULL, v.license_plate, h.driver_name, h.status,
         CASE h.status WHEN 'Pending' THEN CASE WHEN h.vehicle_id IS NULL THEN 'awarded' ELSE 'assigned' END WHEN 'InTransit' THEN 'in_transit' WHEN 'Delivered' THEN 'completed' ELSE 'cancelled' END,
         (COALESCE(h.scheduled_at, h.created_at) AT TIME ZONE 'Asia/Bangkok')::date, h.scheduled_at, h.plan_end_at, h.dispatched_at, h.delivered_at, h.created_at
    FROM logistics.shipment h LEFT JOIN logistics.carrier c ON c.carrier_id = h.carrier_id LEFT JOIN logistics.vehicle v ON v.vehicle_id = h.vehicle_id
    LEFT JOIN identity.organization o ON o.org_id = h.org_id;

-- ---------------------------------------------------------------- 7. งานเดิมที่ยังไม่จบ: ใส่ช่วงเวลาโดยประมาณ (งานที่ชนกันอยู่แล้ว = ข้าม ให้ผู้ขนส่งกำหนดเอง)
DO $$
DECLARE r record; n_ok integer := 0; n_skip integer := 0; s logistics.transport_settings%ROWTYPE;
BEGIN
  SELECT * INTO s FROM logistics.transport_settings;
  FOR r IN
    SELECT 'job' AS k, job_id AS id, (pickup_date + COALESCE(pickup_time_from, time '08:00')) AT TIME ZONE 'Asia/Bangkok' AS a,
           (pickup_date + COALESCE(pickup_time_from, time '08:00')) AT TIME ZONE 'Asia/Bangkok' + make_interval(mins => (s.load_minutes + s.unload_minutes + COALESCE(duration_min, 120))::int) AS b
      FROM procurement.transport_job WHERE status IN ('assigned', 'picked_up', 'in_transit') AND carrier_vehicle_id IS NOT NULL AND plan_start_at IS NULL
    UNION ALL
    SELECT 'trip', trip_id, (planned_date + time '08:00') AT TIME ZONE 'Asia/Bangkok', (planned_date + time '17:00') AT TIME ZONE 'Asia/Bangkok'
      FROM procurement.transport_trip WHERE status IN ('assigned', 'in_transit') AND planned_date IS NOT NULL AND plan_start_at IS NULL
    UNION ALL
    SELECT 'gb', t.trip_id, t.planned_departure_at - make_interval(mins => s.load_minutes),
           GREATEST(t.planned_departure_at, (SELECT max(p.planned_arrival_at) FROM procurement.shipment_stop p WHERE p.trip_id = t.trip_id)) + make_interval(mins => s.unload_minutes + 1)
      FROM procurement.shipment_trip t WHERE t.status IN ('planned', 'loading', 'in_transit') AND t.plan_start_at IS NULL
    UNION ALL
    SELECT 'coop', shipment_id, NULL, NULL FROM logistics.shipment h WHERE status IN ('Pending', 'InTransit') AND vehicle_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.source_kind = 'coop_shipment' AND b.source_id = h.shipment_id)
    ORDER BY 3 NULLS LAST
  LOOP
    BEGIN
      IF r.k = 'job' THEN UPDATE procurement.transport_job SET plan_start_at = r.a, plan_end_at = r.b WHERE job_id = r.id;
      ELSIF r.k = 'trip' THEN UPDATE procurement.transport_trip SET plan_start_at = r.a, plan_end_at = r.b WHERE trip_id = r.id;
      ELSIF r.k = 'gb' THEN UPDATE procurement.shipment_trip SET plan_start_at = r.a, plan_end_at = r.b WHERE trip_id = r.id;
      ELSE UPDATE logistics.shipment SET status = status WHERE shipment_id = r.id; END IF;
      n_ok := n_ok + 1;
    EXCEPTION WHEN exclusion_violation THEN n_skip := n_skip + 1;
    END;
  END LOOP;
  RAISE NOTICE 'งานเดิมที่จองเวลาให้แล้ว % งาน · เวลาชนกันอยู่ (ให้ผู้ขนส่งกำหนดใหม่) % งาน', n_ok, n_skip;
END $$;

-- ---------------------------------------------------------------- 8. สิทธิ์
GRANT SELECT, UPDATE ON logistics.transport_settings TO agrolink_app;
GRANT SELECT ON logistics.resource_booking TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.fleet_block TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.fleet_document TO agrolink_app;
GRANT SELECT, INSERT ON logistics.fleet_review_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.fleet_review_log_log_id_seq TO agrolink_app;
GRANT SELECT ON logistics.v_transport_work TO agrolink_app;
REVOKE ALL ON FUNCTION logistics.sync_booking(text, uuid, text, uuid, uuid, text, text, text, timestamptz, timestamptz, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION logistics.sync_work(text, uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION logistics.plate_core(text), logistics.vehicle_key(text, text, uuid), logistics.driver_key(text, text, uuid) TO agrolink_app;
