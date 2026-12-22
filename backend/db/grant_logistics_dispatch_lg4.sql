-- ============================================================
-- ระบบขนส่งรวม ช่วง 4 (LG4) — เครื่องจัดสรรงาน: เสนองานเรียกรถตามลำดับสิทธิ์ หมดเวลาแล้วเลื่อนเอง บันทึกเหตุผลทุกขั้น — 2026-12
--   ลำดับสิทธิ์: รถของเจ้าของงาน → รถหลักของเส้นทาง → รถประจำเพิ่ม/รถสำรองของเส้นทาง → รถในคิว → รถในภูมิภาค → เปิดทั้งประเทศ (กระดานงานเดิม)
--   1. logistics.dispatch_tier      ลำดับ เวลาตอบรับ จำนวนรถที่เสนอพร้อมกัน จำนวนรอบ — แก้ได้ในหน้าแอดมิน
--   2. logistics.dispatch_profile   ชุดน้ำหนักคะแนน + เวลาตอบรับแยกตามประเภทสินค้า
--   3. logistics.dispatch_run       สถานะการจัดสรรของงานหนึ่งงาน · dispatch_offer = ข้อเสนอรายคัน · dispatch_log = ประวัติ
--   4. เส้นทางกำหนดเวลาตอบรับของตนเองได้ (transport_route.offer_minutes) · สมาชิกคิวอนุญาตให้เจ้าของคิวตอบรับแทนได้ (owner_can_accept)
--   5. บทบาทพนักงาน logistics.dispatcher (ผู้รับงานและจัดรถ) = ผู้จัดการรถ + ตอบรับงานแทนบริษัท
-- งานเรียกรถที่เปิดอยู่ก่อนรันไฟล์นี้ และงานที่เปิดให้เสนอราคา อยู่บนกระดานงานเหมือนเดิม
-- รันหลัง grant_logistics_route_lg3.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.route_reservation') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_route_lg3.sql ก่อน'; END IF;
  IF to_regclass('logistics.backup_request') IS NOT NULL THEN RAISE EXCEPTION 'รัน grant_logistics_backup_lg5.sql ไปแล้ว — ไม่ต้องรันไฟล์นี้ซ้ำ (ฐานข้อมูลพร้อมใช้อยู่แล้ว)'; END IF;
  IF to_regprocedure('procurement.is_demo_org(uuid)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_rice_demo_r7.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. กติกา
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS dispatch_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE logistics.transport_route ADD COLUMN IF NOT EXISTS offer_minutes smallint;
ALTER TABLE logistics.transport_route DROP CONSTRAINT IF EXISTS transport_route_offer_minutes_check;
ALTER TABLE logistics.transport_route ADD CONSTRAINT transport_route_offer_minutes_check CHECK (offer_minutes IS NULL OR offer_minutes BETWEEN 1 AND 1440);
ALTER TABLE logistics.truck_queue_member ADD COLUMN IF NOT EXISTS owner_can_accept boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS logistics.dispatch_tier (
  tier            text PRIMARY KEY CHECK (tier IN ('own', 'route_primary', 'route_support', 'queue', 'regional', 'national')),
  seq             smallint NOT NULL,
  enabled         boolean NOT NULL DEFAULT true,
  timeout_minutes smallint NOT NULL CHECK (timeout_minutes BETWEEN 1 AND 1440),
  batch_size      smallint NOT NULL CHECK (batch_size BETWEEN 1 AND 50),   -- เสนอพร้อมกันกี่คัน
  rounds          smallint NOT NULL DEFAULT 1 CHECK (rounds BETWEEN 1 AND 10),  -- เสนอกี่รอบก่อนเลื่อนระดับ
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dispatch_tier_seq UNIQUE (seq) DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT dispatch_tier_national CHECK (tier <> 'national' OR (enabled AND seq = 99))   -- ระดับสุดท้ายเสมอ
);
INSERT INTO logistics.dispatch_tier (tier, seq, timeout_minutes, batch_size, rounds) VALUES
  ('own', 1, 5, 5, 1), ('route_primary', 2, 5, 1, 1), ('route_support', 3, 5, 3, 1), ('queue', 4, 3, 5, 2), ('regional', 5, 3, 10, 1), ('national', 99, 3, 1, 1)
ON CONFLICT (tier) DO NOTHING;

CREATE TABLE IF NOT EXISTS logistics.dispatch_profile (
  profile_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  cargo_types text[] NOT NULL DEFAULT '{}',
  weights     jsonb NOT NULL,        -- { route, ready, distance, capacity, history } รวม 100
  timeouts    jsonb NOT NULL DEFAULT '{}',   -- { tier: นาที } แทนค่ากลาง
  is_default  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dispatch_profile_default CHECK (NOT is_default OR (active AND cargo_types = '{}'))
);
CREATE UNIQUE INDEX IF NOT EXISTS dispatch_profile_one_default ON logistics.dispatch_profile (is_default) WHERE is_default;
INSERT INTO logistics.dispatch_profile (name, weights, is_default)
SELECT 'ทั่วไป', '{"route": 30, "ready": 25, "distance": 20, "capacity": 15, "history": 10}', true
 WHERE NOT EXISTS (SELECT 1 FROM logistics.dispatch_profile WHERE is_default);

-- ---------------------------------------------------------------- 2. การจัดสรรของแต่ละงาน
CREATE TABLE IF NOT EXISTS logistics.dispatch_run (
  job_id        uuid PRIMARY KEY REFERENCES procurement.transport_job(job_id),
  status        text NOT NULL DEFAULT 'offering' CHECK (status IN ('offering', 'board', 'closed')),   -- เสนอตามลำดับ · เปิดบนกระดานงาน · จบ
  tier          text NOT NULL,
  round         smallint NOT NULL DEFAULT 0,
  resume_tier   text,                                    -- ระดับที่จะทำต่อหลังข้อเสนอแบบข้ามลำดับ
  profile_id    uuid REFERENCES logistics.dispatch_profile(profile_id),
  plan_start_at timestamptz NOT NULL,
  plan_end_at   timestamptz NOT NULL,
  started_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  board_at      timestamptz,
  closed_at     timestamptz,
  closed_reason text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dispatch_run_offering_idx ON logistics.dispatch_run (updated_at) WHERE status = 'offering';

CREATE TABLE IF NOT EXISTS logistics.dispatch_offer (
  offer_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id             uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  resource_key       text NOT NULL,
  tier               text NOT NULL CHECK (tier IN ('own', 'route_primary', 'route_support', 'queue', 'regional', 'override')),
  round              smallint NOT NULL,
  route_truck_id     uuid REFERENCES logistics.route_truck(route_truck_id),
  queue_member_id    uuid REFERENCES logistics.truck_queue_member(member_id),
  reservation_id     uuid REFERENCES logistics.route_reservation(reservation_id),
  price              numeric(12,2) NOT NULL,
  score              numeric(5,1) NOT NULL,
  breakdown          jsonb NOT NULL DEFAULT '{}',
  reason             text NOT NULL,                       -- ทำไมรถคันนี้ได้รับข้อเสนอ
  status             text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'declined', 'expired', 'withdrawn')),
  offered_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at         timestamptz NOT NULL,
  responded_at       timestamptz,
  responded_by       text,
  decline_reason     text CHECK (decline_reason IS NULL OR char_length(decline_reason) <= 300),
  notified_at        timestamptz
);
ALTER TABLE logistics.dispatch_run ALTER COLUMN started_at SET DEFAULT clock_timestamp();
ALTER TABLE logistics.dispatch_offer ALTER COLUMN offered_at SET DEFAULT clock_timestamp();
CREATE UNIQUE INDEX IF NOT EXISTS dispatch_offer_live_once ON logistics.dispatch_offer (job_id, resource_key) WHERE status = 'offered';
CREATE UNIQUE INDEX IF NOT EXISTS dispatch_offer_one_winner ON logistics.dispatch_offer (job_id) WHERE status = 'accepted';   -- งานหนึ่งงานมีรถที่ได้งานคันเดียว
CREATE INDEX IF NOT EXISTS dispatch_offer_org_idx ON logistics.dispatch_offer (org_id, offered_at DESC);
CREATE INDEX IF NOT EXISTS dispatch_offer_job_idx ON logistics.dispatch_offer (job_id, offered_at);
CREATE INDEX IF NOT EXISTS dispatch_offer_notify_idx ON logistics.dispatch_offer (offered_at) WHERE notified_at IS NULL AND status = 'offered';

CREATE TABLE IF NOT EXISTS logistics.dispatch_log (
  log_id     bigserial PRIMARY KEY,
  job_id     uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  offer_id   uuid REFERENCES logistics.dispatch_offer(offer_id),
  action     text NOT NULL,
  tier       text,
  detail     jsonb NOT NULL DEFAULT '{}',
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dispatch_log_job_idx ON logistics.dispatch_log (job_id, log_id);

/** งานได้ผู้ขนส่ง/ถูกยกเลิก ไม่ว่าทางใด → ปิดการจัดสรรและถอนข้อเสนอที่ค้าง */
CREATE OR REPLACE FUNCTION logistics.trg_dispatch_job_closed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status <> 'open' OR NEW.status = 'open' THEN RETURN NULL; END IF;
  UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = 'system' WHERE job_id = NEW.job_id AND status = 'offered';
  UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = NEW.status, updated_at = now() WHERE job_id = NEW.job_id AND status <> 'closed';
  IF FOUND THEN
    INSERT INTO logistics.dispatch_log (job_id, action, detail, actor) VALUES (NEW.job_id, CASE WHEN NEW.status = 'cancelled' THEN 'job_cancelled' ELSE 'job_assigned' END, jsonb_build_object('carrier_org_id', NEW.carrier_org_id), 'system');
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS dispatch_job_closed ON procurement.transport_job;
CREATE TRIGGER dispatch_job_closed AFTER UPDATE OF status ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_dispatch_job_closed();

-- ---------------------------------------------------------------- 3. บทบาทผู้รับงานและจัดรถ
INSERT INTO identity.role (role_code, description) VALUES
  ('logistics.dispatcher', 'ผู้รับงานและจัดรถของบริษัทขนส่ง — ทำงานเหมือนผู้จัดการรถ และตอบรับงานที่เสนอมา/กดรับงานราคาระบบแทนบริษัทได้')
ON CONFLICT (role_code) DO NOTHING;
CREATE OR REPLACE FUNCTION identity.set_logistics_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('logistics.fleet', 'logistics.dispatcher', 'logistics.queue', 'logistics.viewer') THEN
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

-- ---------------------------------------------------------------- 4. สิทธิ์
GRANT SELECT, UPDATE ON logistics.dispatch_tier TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.dispatch_profile, logistics.dispatch_run, logistics.dispatch_offer TO agrolink_app;
GRANT SELECT, INSERT ON logistics.dispatch_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.dispatch_log_log_id_seq TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: ลำดับสิทธิ์ % ระดับ · จัดสรรอัตโนมัติ %', (SELECT count(*) FROM logistics.dispatch_tier), (SELECT CASE WHEN dispatch_enabled THEN 'เปิด' ELSE 'ปิด' END FROM logistics.transport_settings); END $$;
