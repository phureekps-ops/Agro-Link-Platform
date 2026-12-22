-- ============================================================
-- ระบบขนส่งรวม ช่วง 2 (LG2) — คิวรถหลายคิว + ทีมพนักงานของบริษัทขนส่ง — 2026-12
--   1. logistics.truck_queue = คิวรถ (ตลาดต้นทาง · สินค้าเกษตร · ทั่วไป · สหกรณ์ · รถเย็น) เปิดโดย AgroLink หรือผู้ขนส่ง/สหกรณ์ที่ยืนยันแล้ว (ทีมงานอนุมัติก่อนใช้)
--   2. logistics.truck_queue_member = รถในคิว — รถหนึ่งคันอยู่ได้หลายคิว สถานะแยกกันทุกคิว
--        รออนุมัติ → ใช้งาน → ระงับ/ออก/หมดอายุ · ผู้ขนส่งเปิด/ปิดรับงานแยกคิว (ปิดคิวหนึ่งไม่กระทบคิวอื่น)
--        รถคันจริงคันเดียวกัน (ทะเบียน + จังหวัด แม้ขึ้นทะเบียนไว้หลายบริษัท) อยู่ในคิวเดียวกันได้รายการเดียว
--   3. มุมมอง logistics.v_truck_queue_member = สถานะที่ใช้จริง + ว่าง/ติดงานตอนนี้ (จากปฏิทินจองช่วง 1) — ช่วง 4 ใช้เสนองาน
--   4. ประวัติทุกการเปลี่ยนแปลง logistics.truck_queue_log
--   5. บทบาทพนักงานบริษัทขนส่ง: logistics.fleet (ผู้จัดการรถ) · logistics.queue (ผู้ดูแลคิว) · logistics.viewer (ดูอย่างเดียว)
-- เปลี่ยนทะเบียน/จังหวัดของรถที่อยู่ในคิว → กลับไปรอเจ้าของคิวอนุมัติใหม่
-- รันหลัง grant_logistics_core_lg1.sql · รันซ้ำได้ · ไม่แตะงานขนส่งเดิม
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.resource_booking') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_core_lg1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. คิวรถ
CREATE SEQUENCE IF NOT EXISTS logistics.truck_queue_seq;
CREATE TABLE IF NOT EXISTS logistics.truck_queue (
  queue_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_no         text NOT NULL UNIQUE,
  owner_org_id     uuid REFERENCES identity.organization(org_id),        -- NULL = AgroLink ดูแลเอง
  name             text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 120),
  queue_type       text NOT NULL CHECK (queue_type IN ('market', 'agri', 'general', 'coop', 'cold')),
  hub_name         text CHECK (hub_name IS NULL OR char_length(hub_name) <= 200),
  province         text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 60),
  dest_provinces   text[] NOT NULL DEFAULT '{}',                          -- ว่าง = ทุกจังหวัด
  cargo_types      text[] NOT NULL DEFAULT '{}',                          -- ว่าง = ทุกประเภทสินค้า
  vehicle_classes  text[] NOT NULL DEFAULT '{}' CHECK (vehicle_classes <@ ARRAY['pickup', '6w', '10w', 'trailer']),
  open_days        smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}' CHECK (open_days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[] AND cardinality(open_days) > 0),
  open_from        time,
  open_to          time,
  member_limit     integer CHECK (member_limit IS NULL OR member_limit BETWEEN 1 AND 5000),
  require_verified boolean NOT NULL DEFAULT false,
  priority_level   text NOT NULL DEFAULT 'general' CHECK (priority_level IN ('contract', 'general')),
  rules            text CHECK (rules IS NULL OR char_length(rules) <= 2000),
  contact_name     text CHECK (contact_name IS NULL OR char_length(contact_name) <= 120),
  contact_phone    text CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9]{9,12}$'),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'closed')),
  status_note      text CHECK (status_note IS NULL OR char_length(status_note) <= 300),
  reviewed_by      text,
  reviewed_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT truck_queue_hours CHECK ((open_from IS NULL) = (open_to IS NULL) AND (open_from IS NULL OR open_from <> open_to))
);
CREATE INDEX IF NOT EXISTS truck_queue_owner_idx ON logistics.truck_queue (owner_org_id);
CREATE INDEX IF NOT EXISTS truck_queue_province_idx ON logistics.truck_queue (province) WHERE status = 'active';

-- ---------------------------------------------------------------- 2. รถในคิว
CREATE TABLE IF NOT EXISTS logistics.truck_queue_member (
  member_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id           uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  resource_key       text NOT NULL,                                       -- กุญแจกลางของรถ (ช่วง 1)
  member_type        text NOT NULL DEFAULT 'general' CHECK (member_type IN ('general', 'backup', 'temporary')),
  priority           smallint NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 9),   -- 1 = ก่อน
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'rejected', 'left', 'removed')),
  accepting          boolean NOT NULL DEFAULT true,
  paused_until       timestamptz,                                         -- ปิดรับงานถึงเวลานี้แล้วเปิดเอง · NULL = จนกว่าจะเปิด
  pause_reason       text CHECK (pause_reason IS NULL OR char_length(pause_reason) <= 200),
  accepting_since    timestamptz NOT NULL DEFAULT now(),                  -- เวลาเข้าแถว (ลำดับในคิวเมื่อสิทธิ์เท่ากัน)
  effective_from     date,
  effective_until    date,
  contact_phone      text CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9]{9,12}$'),
  note               text CHECK (note IS NULL OR char_length(note) <= 300),
  decision_note      text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  decided_by         text,
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT truck_queue_member_period CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from)
);
-- รถคันจริงคันเดียวกันอยู่ในคิวเดียวกันได้รายการเดียว (รวมที่รออนุมัติและถูกระงับ)
CREATE UNIQUE INDEX IF NOT EXISTS truck_queue_member_once ON logistics.truck_queue_member (queue_id, resource_key) WHERE status IN ('pending', 'active', 'suspended');
CREATE INDEX IF NOT EXISTS truck_queue_member_org_idx ON logistics.truck_queue_member (org_id, status);
CREATE INDEX IF NOT EXISTS truck_queue_member_vehicle_idx ON logistics.truck_queue_member (carrier_vehicle_id);

CREATE TABLE IF NOT EXISTS logistics.truck_queue_log (
  log_id     bigserial PRIMARY KEY,
  queue_id   uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  member_id  uuid REFERENCES logistics.truck_queue_member(member_id),
  action     text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}',
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS truck_queue_log_idx ON logistics.truck_queue_log (queue_id, created_at DESC);

-- ---------------------------------------------------------------- 3. สถานะที่ใช้จริง
-- state: pending รออนุมัติ · active รับงาน · unavailable ปิดรับชั่วคราว (ผู้ขนส่งปิด/รถปิดใช้งาน/คิวพัก) · expired หมดอายุ/ยังไม่เริ่ม · suspended · rejected · left · removed
CREATE OR REPLACE VIEW logistics.v_truck_queue_member AS
  SELECT x.*, (x.state = 'active' AND NOT x.busy_now) AS ready_now FROM (
    SELECT m.member_id, m.queue_id, m.org_id, m.carrier_vehicle_id, m.driver_id, m.resource_key, m.member_type, m.priority, m.status, m.paused_until, m.pause_reason,
           (m.accepting OR (m.paused_until IS NOT NULL AND m.paused_until <= now())) AS accepting,
           CASE WHEN NOT m.accepting AND m.paused_until <= now() THEN m.paused_until ELSE m.accepting_since END AS accepting_since,
           m.effective_from, m.effective_until, m.contact_phone, m.note, m.decision_note, m.decided_by, m.decided_at, m.created_at, m.updated_at,
           q.status AS queue_status, v.status AS vehicle_status, v.review_status AS vehicle_review_status,
           CASE WHEN m.status <> 'active' THEN m.status
                WHEN m.effective_until < (now() AT TIME ZONE 'Asia/Bangkok')::date THEN 'expired'
                WHEN v.status <> 'active' OR v.review_status = 'suspended' OR q.status <> 'active' OR m.effective_from > (now() AT TIME ZONE 'Asia/Bangkok')::date
                  OR NOT (m.accepting OR (m.paused_until IS NOT NULL AND m.paused_until <= now())) THEN 'unavailable'
                ELSE 'active' END AS state,
           EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = m.resource_key AND b.status = 'active' AND b.period @> now()) AS busy_now
      FROM logistics.truck_queue_member m
      JOIN logistics.truck_queue q ON q.queue_id = m.queue_id
      JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = m.carrier_vehicle_id) x;

-- ---------------------------------------------------------------- 4. เปลี่ยนทะเบียนรถที่อยู่ในคิว
CREATE OR REPLACE FUNCTION logistics.trg_queue_member_rekey() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; v_new text := logistics.vehicle_key(NEW.license_plate, NEW.plate_province, NEW.carrier_vehicle_id);
BEGIN
  IF v_new = logistics.vehicle_key(OLD.license_plate, OLD.plate_province, OLD.carrier_vehicle_id) THEN RETURN NULL; END IF;
  FOR r IN SELECT * FROM logistics.truck_queue_member WHERE carrier_vehicle_id = NEW.carrier_vehicle_id AND status IN ('pending', 'active', 'suspended') FOR UPDATE LOOP
    BEGIN
      UPDATE logistics.truck_queue_member SET resource_key = v_new, status = CASE WHEN status = 'active' THEN 'pending' ELSE status END,
             decision_note = CASE WHEN status = 'active' THEN 'เปลี่ยนทะเบียนรถ — รอเจ้าของคิวตรวจใหม่' ELSE decision_note END, updated_at = now() WHERE member_id = r.member_id;
    EXCEPTION WHEN unique_violation THEN
      UPDATE logistics.truck_queue_member SET status = 'removed', decision_note = 'ทะเบียนใหม่ซ้ำกับรถที่อยู่ในคิวแล้ว', updated_at = now() WHERE member_id = r.member_id;
    END;
    INSERT INTO logistics.truck_queue_log (queue_id, member_id, action, detail, actor)
    VALUES (r.queue_id, r.member_id, 'plate_changed', jsonb_build_object('from', OLD.license_plate, 'to', NEW.license_plate), 'system');
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS queue_member_rekey ON logistics.carrier_vehicle;
CREATE TRIGGER queue_member_rekey AFTER UPDATE OF license_plate, plate_province ON logistics.carrier_vehicle FOR EACH ROW EXECUTE FUNCTION logistics.trg_queue_member_rekey();

-- ---------------------------------------------------------------- 5. บทบาทพนักงานบริษัทขนส่ง
INSERT INTO identity.role (role_code, description) VALUES
  ('logistics.fleet', 'ผู้จัดการรถของบริษัทขนส่ง — ทะเบียนรถ/คนขับ ปฏิทิน จัดรถให้งานที่ได้รับ อัปเดตสถานะ สมัครและเปิด/ปิดรับงานในคิว'),
  ('logistics.queue', 'ผู้ดูแลคิวรถ — อนุมัติรถเข้าคิว จัดลำดับ พัก/เปิดคิว'),
  ('logistics.viewer', 'ผู้ดูข้อมูลของบริษัทขนส่ง — ดูอย่างเดียว')
ON CONFLICT (role_code) DO NOTHING;

CREATE OR REPLACE FUNCTION identity.set_logistics_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('logistics.fleet', 'logistics.queue', 'logistics.viewer') THEN
    RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของทีมขนส่ง: %', p_role_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member WHERE member_id = p_member_id) THEN
    RAISE EXCEPTION 'ไม่พบพนักงาน %', p_member_id;
  END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'logistics.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_logistics_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_logistics_staff_role(uuid, text) TO agrolink_app;

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.truck_queue TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.truck_queue_member TO agrolink_app;
GRANT SELECT, INSERT ON logistics.truck_queue_log TO agrolink_app;
GRANT SELECT ON logistics.v_truck_queue_member TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE logistics.truck_queue_seq TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.truck_queue_log_log_id_seq TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: คิวรถ % คิว · รถในคิว % รายการ', (SELECT count(*) FROM logistics.truck_queue), (SELECT count(*) FROM logistics.truck_queue_member); END $$;
