-- ============================================================
-- ระบบขนส่งรวม ช่วง 11 (LG11) — จัดรถพร้อมกันหลายงานไม่ชนกันเอง — 2026-12
--   เดิม: สองคำขอจองรถหรือคนขับรายการเดียวกันในเวลาเดียวกันพอดี ฐานข้อมูลให้ต่างฝ่ายต่างรอกัน (deadlock)
--         แล้วตัดคำขอหนึ่งทิ้งเป็นข้อผิดพลาดของระบบ (ไม่เคยเกิดคิวซ้อน แต่ผู้ใช้ไม่รู้ว่าติดงานไหน)
--   ใหม่: ทุกการจองเข้าคิวตามกุญแจของรถ คนขับ หาง ตู้ หรือช่องจอดก่อนเขียน คำขอที่มาทีหลังจึงเห็นงานที่จองไปแล้ว
--   แก้เฉพาะฟังก์ชัน ไม่แตะตารางและข้อมูลเดิม · ปล่อยคิวเองเมื่อจบธุรกรรม
-- รันหลัง grant_logistics_heavy_lg7.sql · รันซ้ำได้ · ถ้ารัน lg1 หรือ lg7 ซ้ำ ต้องรันไฟล์นี้ตามอีกครั้ง
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.work_rig') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_heavy_lg7.sql ก่อน'; END IF;
END $$;

/** กุญแจเดียวกับ backend src/lib/fleetBooking.js lockKeys() */
CREATE OR REPLACE FUNCTION logistics.lock_resource(p_key text) RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('booking:' || p_key, 0)) WHERE p_key IS NOT NULL
$$;

/** จองเวลาของรถ คนขับ หาง ตู้ หรือช่องจอด (เหมือน LG7 เพิ่มการเข้าคิวก่อนจอง) */
CREATE OR REPLACE FUNCTION logistics.sync_booking(
  p_kind text, p_source uuid, p_type text, p_org uuid, p_resource uuid, p_key text, p_trip_key text, p_label text,
  p_start timestamptz, p_end timestamptz, p_state text, p_tail_min integer DEFAULT 0
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE b logistics.resource_booking%ROWTYPE; v_end timestamptz;
BEGIN
  SELECT * INTO b FROM logistics.resource_booking WHERE source_kind = p_kind AND source_id = p_source AND resource_type = p_type FOR UPDATE;
  IF p_state = 'active' AND p_resource IS NOT NULL AND p_start IS NOT NULL AND p_end IS NOT NULL THEN
    IF b.booking_id IS NOT NULL AND b.status = 'active' AND b.resource_key = p_key AND b.resource_id = p_resource AND b.period = tstzrange(p_start, p_end) THEN RETURN; END IF;
    PERFORM logistics.lock_resource(p_key);   -- เข้าคิวทีละงานต่อรถหรือคนหนึ่งรายการ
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
  RAISE EXCEPTION '%', CASE p_type WHEN 'driver' THEN 'คนขับติดงานอื่นในช่วงเวลานี้ — เลือกเวลาหรือคนขับอื่น' WHEN 'trailer' THEN 'หางนี้ติดงานอื่นในช่วงเวลานี้ — เลือกหางอื่น'
      WHEN 'container' THEN 'ตู้นี้ติดงานอื่นในช่วงเวลานี้ — เลือกตู้อื่น' WHEN 'slot' THEN 'ช่องจอดนี้มีผู้จองช่วงเวลานี้แล้ว — เลือกช่องอื่น' ELSE 'รถคันนี้ติดงานอื่นในช่วงเวลานี้ — เลือกเวลาหรือรถคันอื่น' END
    USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'resource_booking_no_overlap', TABLE = 'resource_booking', COLUMN = p_type;
END $$;

/** แก้ทะเบียนหรือเลขใบขับขี่ (เหมือน LG1 เพิ่มการเข้าคิวก่อนย้ายการจอง) */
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
  PERFORM logistics.lock_resource(v_new);
  UPDATE logistics.resource_booking SET resource_key = v_new, updated_at = now() WHERE resource_type = v_type AND resource_id = v_id AND status <> 'cancelled';
  RETURN NEW;
EXCEPTION WHEN exclusion_violation THEN
  RAISE EXCEPTION 'ทะเบียนนี้มีงานช่วงเวลาเดียวกันอยู่แล้วในอีกรายการ — ตรวจทะเบียน จังหวัด หรือเลขใบขับขี่อีกครั้ง'
    USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'resource_booking_no_overlap', TABLE = 'resource_booking';
END $$;
REVOKE ALL ON FUNCTION logistics.lock_resource(text) FROM PUBLIC;

SELECT 'พร้อมใช้: จัดรถพร้อมกันเข้าคิวทีละงาน (LG11)' AS result,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'logistics' AND p.proname IN ('sync_booking', 'trg_fleet_rekey') AND p.prosrc LIKE '%lock_resource%') AS functions_updated,
  (SELECT count(*) FROM logistics.resource_booking WHERE status = 'active') AS bookings_kept;
