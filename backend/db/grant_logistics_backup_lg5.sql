-- ============================================================
-- ระบบขนส่งรวม ช่วง 5 (LG5) — รถสำรอง เหตุขัดข้อง หน้าคนขับเดียวทุกงาน และหลักฐานรับ-ส่ง — 2026-12
--   1. logistics.work_leg         ช่วงรับผิดชอบ: งานหนึ่งงานเปลี่ยนรถ/คนขับ/ผู้ขนส่งได้ ประวัติรถเดิมไม่หาย (บันทึกโดย trigger)
--   2. logistics.work_incident    เหตุขัดข้อง · logistics.backup_request = คำขอรถสำรอง (รถเดิมรับผิดชอบจนกว่ารถใหม่ยืนยัน)
--   3. logistics.compensation_rule / compensation_case   ค่าปรับ/ค่าชดเชยตามสัญญา: ต้องมีหลักฐาน ให้คู่กรณีชี้แจง และผู้อนุมัติคนละคนกับผู้เสนอ — ระบบไม่ปรับเอง
--   4. logistics.work_proof + work_file   หลักฐานรับ/ส่งสินค้า (รูป ลายเซ็น ชื่อผู้รับ พิกัด จำนวนดี/เสีย/ปฏิเสธ/ขาด)
--   5. logistics.driver_link      ลิงก์เดียวของคนขับ เห็นทุกงานของตน · driver_event = รายการที่ส่งจากมือถือ (ส่งซ้ำไม่เกิดรายการซ้ำ)
--   6. logistics.work_notice      ข้อความแจ้งผู้เกี่ยวข้องทาง LINE/อีเมล
-- งานขนส่งที่กำลังทำอยู่ทำต่อได้ตามเดิม · รันหลัง grant_logistics_dispatch_lg4.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.dispatch_offer') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_dispatch_lg4.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 0. ค่ากลาง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS late_pickup_minutes smallint NOT NULL DEFAULT 60;     -- เลยเวลารับเท่านี้ = เปิดเหตุ "มาช้า" (0 = ปิด)
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS require_delivery_proof boolean NOT NULL DEFAULT false; -- งานเรียกรถต้องมีหลักฐานก่อนแจ้งส่งถึง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS response_hours smallint NOT NULL DEFAULT 72;           -- เวลาให้คู่กรณีชี้แจงเรื่องค่าปรับ/ค่าชดเชย
ALTER TABLE logistics.transport_settings DROP CONSTRAINT IF EXISTS transport_settings_lg5_check;
ALTER TABLE logistics.transport_settings ADD CONSTRAINT transport_settings_lg5_check CHECK (late_pickup_minutes BETWEEN 0 AND 1440 AND response_hours BETWEEN 1 AND 720);

-- ---------------------------------------------------------------- 1. เหตุขัดข้อง
CREATE SEQUENCE IF NOT EXISTS logistics.work_incident_seq;
CREATE TABLE IF NOT EXISTS logistics.work_incident (
  incident_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_no   text NOT NULL UNIQUE DEFAULT 'INC-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.work_incident_seq')::text, 5, '0'),
  work_kind     text NOT NULL CHECK (work_kind IN ('transport_job', 'procurement_trip', 'group_buy_trip')),
  work_id       uuid NOT NULL,
  code          text NOT NULL CHECK (code IN ('no_show', 'carrier_cancelled', 'driver_unavailable', 'breakdown', 'late', 'over_capacity', 'cargo_not_allowed', 'accident', 'temperature', 'seal', 'quantity_mismatch', 'delivery_failed', 'other')),
  detail        text CHECK (detail IS NULL OR char_length(detail) <= 1000),
  source        text NOT NULL CHECK (source IN ('driver', 'carrier', 'requester', 'platform', 'system')),
  after_pickup  boolean NOT NULL,
  carrier_org_id uuid REFERENCES identity.organization(org_id),   -- ผู้รับผิดชอบงานขณะเกิดเหตุ
  license_plate text,
  lat           numeric(9,6),
  lng           numeric(9,6),
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  reported_by   text NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution    text CHECK (resolution IS NULL OR char_length(resolution) <= 1000),
  resolved_by   text,
  resolved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_incident_resolved CHECK (status = 'open' OR resolved_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS work_incident_work_idx ON logistics.work_incident (work_kind, work_id, created_at);
CREATE INDEX IF NOT EXISTS work_incident_open_idx ON logistics.work_incident (created_at DESC) WHERE status = 'open';

-- ---------------------------------------------------------------- 2. ช่วงรับผิดชอบ (ประวัติรถ/คนขับ/ผู้ขนส่ง)
CREATE TABLE IF NOT EXISTS logistics.work_leg (
  leg_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_kind          text NOT NULL CHECK (work_kind IN ('transport_job', 'procurement_trip')),
  work_id            uuid NOT NULL,
  seq                smallint NOT NULL,
  carrier_org_id     uuid REFERENCES identity.organization(org_id),
  carrier_vehicle_id uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  driver_id          uuid REFERENCES logistics.carrier_driver(driver_id),
  license_plate      text,
  driver_name        text,
  driver_phone       text,
  price              numeric(12,2),                       -- ค่าขนส่งที่ตกลงของช่วงนี้
  started_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  picked_up_at       timestamptz,
  ended_at           timestamptz,
  end_reason         text,                                -- delivered · cancelled · reassigned · backup
  backup_id          uuid,                                -- คำขอรถสำรองที่ทำให้ช่วงนี้จบ
  CONSTRAINT work_leg_seq UNIQUE (work_kind, work_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS work_leg_one_open ON logistics.work_leg (work_kind, work_id) WHERE ended_at IS NULL;   -- ผู้รับผิดชอบทีละรายเดียว
CREATE INDEX IF NOT EXISTS work_leg_carrier_idx ON logistics.work_leg (carrier_org_id, started_at DESC);

CREATE OR REPLACE FUNCTION logistics.record_leg(p_kind text, p_id uuid, p_old jsonb, p_new jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE cur logistics.work_leg%ROWTYPE; same boolean; v_seq smallint; v_backup uuid := NULLIF(current_setting('agrolink.backup_id', true), '')::uuid;
BEGIN
  SELECT * INTO cur FROM logistics.work_leg WHERE work_kind = p_kind AND work_id = p_id AND ended_at IS NULL FOR UPDATE;
  SELECT COALESCE(max(seq), 0) INTO v_seq FROM logistics.work_leg WHERE work_kind = p_kind AND work_id = p_id;
  -- งานที่จัดรถไว้ก่อนมีตารางนี้: เก็บรถเดิมก่อนเปลี่ยน
  IF cur.leg_id IS NULL AND v_seq = 0 AND p_old->>'vehicle_id' IS NOT NULL AND p_old->>'state' = 'active' THEN
    v_seq := 1;
    INSERT INTO logistics.work_leg (work_kind, work_id, seq, carrier_org_id, carrier_vehicle_id, driver_id, license_plate, driver_name, driver_phone, price, started_at, picked_up_at)
    VALUES (p_kind, p_id, 1, (p_old->>'org_id')::uuid, (p_old->>'vehicle_id')::uuid, (p_old->>'driver_id')::uuid, p_old->>'plate', p_old->>'driver_name', p_old->>'driver_phone', (p_old->>'price')::numeric,
            COALESCE((p_old->>'assigned_at')::timestamptz, now()), (p_old->>'picked_up_at')::timestamptz) RETURNING * INTO cur;
  END IF;
  same := cur.leg_id IS NOT NULL AND cur.carrier_org_id IS NOT DISTINCT FROM (p_new->>'org_id')::uuid AND cur.carrier_vehicle_id IS NOT DISTINCT FROM (p_new->>'vehicle_id')::uuid
          AND (cur.driver_id IS NULL OR cur.driver_id IS NOT DISTINCT FROM (p_new->>'driver_id')::uuid);
  IF p_new->>'state' <> 'active' THEN
    IF cur.leg_id IS NOT NULL THEN UPDATE logistics.work_leg SET ended_at = clock_timestamp(), end_reason = p_new->>'state', picked_up_at = COALESCE(picked_up_at, (p_new->>'picked_up_at')::timestamptz) WHERE leg_id = cur.leg_id; END IF;
    RETURN;
  END IF;
  IF same THEN
    UPDATE logistics.work_leg SET driver_id = (p_new->>'driver_id')::uuid, driver_name = p_new->>'driver_name', driver_phone = p_new->>'driver_phone', license_plate = COALESCE(p_new->>'plate', license_plate),
           price = (p_new->>'price')::numeric, picked_up_at = COALESCE(picked_up_at, (p_new->>'picked_up_at')::timestamptz) WHERE leg_id = cur.leg_id;
    RETURN;
  END IF;
  IF cur.leg_id IS NOT NULL THEN
    UPDATE logistics.work_leg SET ended_at = clock_timestamp(), end_reason = CASE WHEN v_backup IS NOT NULL THEN 'backup' ELSE 'reassigned' END, backup_id = v_backup WHERE leg_id = cur.leg_id;
  END IF;
  IF p_new->>'vehicle_id' IS NOT NULL THEN
    INSERT INTO logistics.work_leg (work_kind, work_id, seq, carrier_org_id, carrier_vehicle_id, driver_id, license_plate, driver_name, driver_phone, price)
    VALUES (p_kind, p_id, v_seq + 1, (p_new->>'org_id')::uuid, (p_new->>'vehicle_id')::uuid, (p_new->>'driver_id')::uuid, p_new->>'plate', p_new->>'driver_name', p_new->>'driver_phone', (p_new->>'price')::numeric);
  END IF;
END $$;
REVOKE ALL ON FUNCTION logistics.record_leg(text, uuid, jsonb, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION logistics.trg_leg_transport_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE f jsonb[]; r procurement.transport_job%ROWTYPE; i integer;
BEGIN
  FOR i IN 1..2 LOOP
    IF i = 1 THEN r := OLD; ELSE r := NEW; END IF;
    f[i] := jsonb_build_object('org_id', r.carrier_org_id, 'vehicle_id', r.carrier_vehicle_id, 'driver_id', r.driver_id, 'plate', r.vehicle_snapshot->>'license_plate', 'driver_name', r.driver_snapshot->>'name', 'driver_phone', r.driver_snapshot->>'phone',
      'price', r.agreed_price, 'assigned_at', r.assigned_at, 'picked_up_at', r.picked_up_at,
      'state', CASE WHEN r.status IN ('assigned', 'picked_up', 'in_transit') THEN 'active' WHEN r.status IN ('delivered', 'completed') THEN 'delivered' WHEN r.status = 'cancelled' THEN 'cancelled' ELSE 'open' END);
  END LOOP;
  PERFORM logistics.record_leg('transport_job', NEW.job_id, f[1], f[2]);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS leg_transport_job ON procurement.transport_job;
CREATE TRIGGER leg_transport_job AFTER UPDATE OF status, carrier_org_id, carrier_vehicle_id, driver_id ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_leg_transport_job();

CREATE OR REPLACE FUNCTION logistics.trg_leg_transport_trip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE f jsonb[]; r procurement.transport_trip%ROWTYPE; i integer; v_org uuid;
BEGIN
  SELECT carrier_org_id INTO v_org FROM procurement.transport_order WHERE order_id = NEW.order_id;
  FOR i IN 1..2 LOOP
    IF i = 1 THEN r := OLD; ELSE r := NEW; END IF;
    f[i] := jsonb_build_object('org_id', v_org, 'vehicle_id', r.carrier_vehicle_id, 'driver_id', r.driver_id, 'plate', r.vehicle_snapshot->>'plate', 'driver_name', r.driver_snapshot->>'name', 'driver_phone', r.driver_snapshot->>'phone',
      'picked_up_at', r.departed_at, 'state', CASE WHEN r.status IN ('assigned', 'in_transit') THEN 'active' WHEN r.status = 'arrived' THEN 'delivered' WHEN r.status = 'cancelled' THEN 'cancelled' ELSE 'open' END);
  END LOOP;
  PERFORM logistics.record_leg('procurement_trip', NEW.trip_id, f[1], f[2]);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS leg_transport_trip ON procurement.transport_trip;
CREATE TRIGGER leg_transport_trip AFTER UPDATE OF status, carrier_vehicle_id, driver_id ON procurement.transport_trip FOR EACH ROW EXECUTE FUNCTION logistics.trg_leg_transport_trip();

-- ---------------------------------------------------------------- 3. คำขอรถสำรอง
CREATE SEQUENCE IF NOT EXISTS logistics.backup_request_seq;
CREATE TABLE IF NOT EXISTS logistics.backup_request (
  backup_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_no         text NOT NULL UNIQUE DEFAULT 'BK-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.backup_request_seq')::text, 5, '0'),
  job_id            uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  incident_id       uuid NOT NULL REFERENCES logistics.work_incident(incident_id),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'offering', 'confirmed', 'rejected', 'cancelled')),   -- รอผู้เรียกรถอนุมัติ · หารถ · รถใหม่ยืนยัน
  after_pickup      boolean NOT NULL,                      -- ของอยู่บนรถเดิมแล้ว = ต้องถ่ายของที่จุดนัด
  original_price    numeric(12,2) NOT NULL,
  backup_price      numeric(12,2) NOT NULL CHECK (backup_price > 0),
  prior_amount      numeric(12,2) NOT NULL DEFAULT 0 CHECK (prior_amount >= 0),   -- ค่าช่วงที่รถเดิมวิ่งไปแล้ว (ข้อเสนอ)
  pickup_at         timestamptz NOT NULL,                  -- เวลาที่รถใหม่ต้องถึงจุดรับ/จุดนัดถ่ายของ
  handover          jsonb,                                 -- { address, province, lat, lng, contact_name, contact_phone } เมื่อ after_pickup
  prior_org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  prior_vehicle_id  uuid REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  prior_plate       text,
  new_org_id        uuid REFERENCES identity.organization(org_id),
  new_plate         text,
  requested_by      text NOT NULL,
  requested_role    text NOT NULL CHECK (requested_role IN ('requester', 'carrier', 'platform')),
  approved_by       text,                                  -- ผู้อนุมัติราคา/แผน
  approved_role     text CHECK (approved_role IN ('requester', 'platform', 'not_needed')),
  approved_at       timestamptz,
  confirmed_at      timestamptz,
  closed_by         text,
  closed_reason     text CHECK (closed_reason IS NULL OR char_length(closed_reason) <= 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT backup_handover CHECK (NOT after_pickup OR handover IS NOT NULL),
  CONSTRAINT backup_approved CHECK (status NOT IN ('offering', 'confirmed') OR approved_at IS NOT NULL)
);
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS pickup_override jsonb;   -- จุดนัดถ่ายของของรถสำรอง (แทนจุดรับเดิม)
CREATE UNIQUE INDEX IF NOT EXISTS backup_request_one_active ON logistics.backup_request (job_id) WHERE status IN ('pending', 'offering');
CREATE INDEX IF NOT EXISTS backup_request_job_idx ON logistics.backup_request (job_id, created_at);
ALTER TABLE logistics.dispatch_run ADD COLUMN IF NOT EXISTS backup_id uuid REFERENCES logistics.backup_request(backup_id);
ALTER TABLE logistics.dispatch_offer ADD COLUMN IF NOT EXISTS backup_id uuid REFERENCES logistics.backup_request(backup_id);
DROP INDEX IF EXISTS logistics.dispatch_offer_one_winner;   -- เดิมหนึ่งงานหนึ่งราย → หนึ่งรายต่อรอบจัดหา (ครั้งแรก / รถสำรองแต่ละครั้ง)
CREATE UNIQUE INDEX IF NOT EXISTS dispatch_offer_one_winner_round ON logistics.dispatch_offer (job_id, COALESCE(backup_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status = 'accepted';

/** งานจบ/ยกเลิก/รถเดิมทำต่อจนส่งถึง → ปิดคำขอรถสำรองที่ค้าง · งานได้ผู้ขนส่ง → ปิดการจัดสรรรอบแรก (ช่วง 4) */
CREATE OR REPLACE FUNCTION logistics.trg_dispatch_job_closed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE b uuid;
BEGIN
  IF NEW.status IN ('delivered', 'completed', 'cancelled') AND OLD.status NOT IN ('delivered', 'completed', 'cancelled') THEN
    UPDATE logistics.backup_request SET status = 'cancelled', closed_by = 'system', closed_reason = CASE WHEN NEW.status = 'cancelled' THEN 'งานถูกยกเลิก' ELSE 'รถเดิมส่งสินค้าถึงแล้ว' END, updated_at = now()
     WHERE job_id = NEW.job_id AND status IN ('pending', 'offering') RETURNING backup_id INTO b;
    IF b IS NOT NULL THEN
      UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = 'system' WHERE job_id = NEW.job_id AND status = 'offered';
      UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = 'backup_cancelled', updated_at = now() WHERE job_id = NEW.job_id AND status <> 'closed';
    END IF;
  END IF;
  IF OLD.status <> 'open' OR NEW.status = 'open' THEN RETURN NULL; END IF;
  UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = 'system' WHERE job_id = NEW.job_id AND status = 'offered';
  UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = NEW.status, updated_at = now() WHERE job_id = NEW.job_id AND status <> 'closed';
  IF FOUND THEN
    INSERT INTO logistics.dispatch_log (job_id, action, detail, actor) VALUES (NEW.job_id, CASE WHEN NEW.status = 'cancelled' THEN 'job_cancelled' ELSE 'job_assigned' END, jsonb_build_object('carrier_org_id', NEW.carrier_org_id), 'system');
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- 4. ค่าปรับ/ค่าชดเชย (ไม่คิดอัตโนมัติ · ยังไม่ตัดเงิน — สรุปยอดในช่วง 9)
CREATE TABLE IF NOT EXISTS logistics.compensation_rule (
  rule_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),
  contract_ref         text CHECK (contract_ref IS NULL OR char_length(contract_ref) <= 300),   -- สัญญา/ข้อตกลงที่กำหนดยอดนี้
  requester_org_id     uuid REFERENCES identity.organization(org_id),                            -- เฉพาะผู้ว่าจ้างรายนี้ (ว่าง = ทุกราย)
  cargo_types          text[] NOT NULL DEFAULT '{}',
  incident_codes       text[] NOT NULL CHECK (cardinality(incident_codes) > 0),
  penalty_amount       numeric(12,2) NOT NULL CHECK (penalty_amount > 0),
  backup_share_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (backup_share_percent BETWEEN 0 AND 100),   -- ส่วนที่แบ่งให้รถสำรอง
  active               boolean NOT NULL DEFAULT false,
  updated_by           text,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compensation_rule_contract CHECK (NOT active OR char_length(COALESCE(contract_ref, '')) >= 3)   -- เปิดใช้ได้เมื่อระบุสัญญา
);
INSERT INTO logistics.compensation_rule (name, cargo_types, incident_codes, penalty_amount, backup_share_percent, active)
SELECT 'โครงการขนส่งไก่สด — รถไม่มารับโดยไม่แจ้งเหตุผล (ตัวอย่างจากข้อกำหนด)', '{chicken}', '{no_show}', 500, 100, false
 WHERE NOT EXISTS (SELECT 1 FROM logistics.compensation_rule);

CREATE SEQUENCE IF NOT EXISTS logistics.compensation_case_seq;
CREATE TABLE IF NOT EXISTS logistics.compensation_case (
  case_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_no          text NOT NULL UNIQUE DEFAULT 'CP-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.compensation_case_seq')::text, 5, '0'),
  job_id           uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  incident_id      uuid NOT NULL REFERENCES logistics.work_incident(incident_id),
  backup_id        uuid REFERENCES logistics.backup_request(backup_id),
  kind             text NOT NULL CHECK (kind IN ('penalty', 'backup_pay', 'prior_leg')),   -- ค่าปรับรถเดิม · ค่าตอบแทนรถสำรอง · ค่าช่วงที่รถเดิมวิ่งแล้ว
  rule_id          uuid REFERENCES logistics.compensation_rule(rule_id),
  payer_org_id     uuid REFERENCES identity.organization(org_id),
  payer_farmer_id  uuid REFERENCES identity.farmer(farmer_id),
  payee_org_id     uuid REFERENCES identity.organization(org_id),
  payee_farmer_id  uuid REFERENCES identity.farmer(farmer_id),
  items            jsonb NOT NULL,                          -- [{ code, amount, note }]
  amount           numeric(12,2) NOT NULL CHECK (amount > 0),
  backup_org_id    uuid REFERENCES identity.organization(org_id),   -- ผู้ได้ส่วนแบ่งค่าปรับ
  backup_amount    numeric(12,2) NOT NULL DEFAULT 0 CHECK (backup_amount >= 0),
  reason           text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 1000),
  status           text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'disputed', 'approved', 'rejected', 'withdrawn')),
  proposed_by      text NOT NULL,
  proposed_role    text NOT NULL CHECK (proposed_role IN ('payer', 'payee', 'platform')),
  respond_by       timestamptz NOT NULL,
  statement        text CHECK (statement IS NULL OR char_length(statement) <= 1000),
  responded_by     text,
  responded_at     timestamptz,
  decided_by       text,
  decided_at       timestamptz,
  decision_note    text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  approved_amount  numeric(12,2) CHECK (approved_amount IS NULL OR approved_amount >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compensation_case_payer CHECK ((payer_org_id IS NULL) <> (payer_farmer_id IS NULL)),
  CONSTRAINT compensation_case_payee CHECK ((payee_org_id IS NULL) <> (payee_farmer_id IS NULL)),
  CONSTRAINT compensation_case_rule CHECK (kind <> 'penalty' OR rule_id IS NOT NULL),                 -- ค่าปรับต้องอ้างข้อกำหนดตามสัญญา
  CONSTRAINT compensation_case_two_people CHECK (decided_by IS NULL OR status NOT IN ('approved') OR decided_by <> proposed_by)
);
CREATE INDEX IF NOT EXISTS compensation_case_job_idx ON logistics.compensation_case (job_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS compensation_case_once ON logistics.compensation_case (incident_id, kind) WHERE status NOT IN ('rejected', 'withdrawn');

-- ---------------------------------------------------------------- 5. หลักฐาน
CREATE TABLE IF NOT EXISTS logistics.work_proof (
  proof_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL UNIQUE,                     -- รหัสจากมือถือ — ส่งซ้ำไม่เกิดรายการซ้ำ
  work_kind      text NOT NULL CHECK (work_kind IN ('transport_job', 'procurement_trip', 'group_buy_trip')),
  work_id        uuid NOT NULL,
  stop_id        uuid REFERENCES procurement.shipment_stop(stop_id),
  stage          text NOT NULL CHECK (stage IN ('pickup', 'delivery', 'handover')),
  person_name    text CHECK (person_name IS NULL OR char_length(person_name) <= 120),   -- ผู้ส่งมอบ/ผู้รับ
  qty_good       numeric(14,3) CHECK (qty_good >= 0),
  qty_damaged    numeric(14,3) CHECK (qty_damaged >= 0),
  qty_rejected   numeric(14,3) CHECK (qty_rejected >= 0),
  qty_missing    numeric(14,3) CHECK (qty_missing >= 0),
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  lat            numeric(9,6),
  lng            numeric(9,6),
  accuracy_m     numeric(8,1),
  carrier_org_id uuid REFERENCES identity.organization(org_id),
  license_plate  text,
  driver_name    text,
  recorded_by    text NOT NULL,
  recorded_at    timestamptz NOT NULL,                     -- เวลาที่บันทึกบนมือถือ
  created_at     timestamptz NOT NULL DEFAULT now(),       -- เวลาที่ถึงเซิร์ฟเวอร์
  CONSTRAINT work_proof_stop CHECK ((work_kind = 'group_buy_trip' AND stage = 'delivery') = (stop_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS work_proof_work_idx ON logistics.work_proof (work_kind, work_id, recorded_at);
CREATE TABLE IF NOT EXISTS logistics.work_file (
  file_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_kind   text NOT NULL CHECK (owner_kind IN ('proof', 'incident', 'case')),
  owner_id     uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('photo', 'signature', 'document')),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  byte_size    integer NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  sha256       text NOT NULL,
  storage_path text,                                       -- ไฟล์ใน bucket (เมื่อตั้ง S3_*)
  data         bytea,                                      -- ยังไม่ตั้ง bucket = เก็บในฐานข้อมูล (ดิสก์ของ Render ถูกล้างทุก deploy)
  uploaded_by  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_file_place CHECK ((storage_path IS NULL) <> (data IS NULL))
);
CREATE INDEX IF NOT EXISTS work_file_owner_idx ON logistics.work_file (owner_kind, owner_id);

-- ---------------------------------------------------------------- 6. ลิงก์คนขับ + รายการจากมือถือ
CREATE TABLE IF NOT EXISTS logistics.driver_link (
  link_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id  uuid NOT NULL REFERENCES logistics.carrier_driver(driver_id),
  org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  opened_at  timestamptz,
  revoked_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS driver_link_one_active ON logistics.driver_link (driver_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS logistics.driver_event (
  event_id    uuid PRIMARY KEY,
  work_kind   text NOT NULL,
  work_id     uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('status', 'proof', 'incident', 'position')),
  recorded_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  ok          boolean NOT NULL,
  result      jsonb NOT NULL DEFAULT '{}',
  actor       text NOT NULL
);
CREATE INDEX IF NOT EXISTS driver_event_work_idx ON logistics.driver_event (work_kind, work_id, recorded_at);
CREATE TABLE IF NOT EXISTS logistics.work_position (        -- เที่ยวประมูลรวมออเดอร์ (ระบบอื่นมีตารางตำแหน่งของตน)
  trip_id     uuid NOT NULL REFERENCES procurement.shipment_trip(trip_id),
  recorded_at timestamptz NOT NULL,
  lat         numeric(9,6) NOT NULL,
  lng         numeric(9,6) NOT NULL,
  accuracy_m  numeric(8,1),
  speed_kmh   numeric(6,1),
  PRIMARY KEY (trip_id, recorded_at)
);

-- ---------------------------------------------------------------- 7. แจ้งผู้เกี่ยวข้อง
CREATE TABLE IF NOT EXISTS logistics.work_notice (
  notice_id  bigserial PRIMARY KEY,
  org_id     uuid REFERENCES identity.organization(org_id),
  farmer_id  uuid REFERENCES identity.farmer(farmer_id),
  work_kind  text NOT NULL,
  work_id    uuid NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  path       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  CONSTRAINT work_notice_to CHECK ((org_id IS NULL) <> (farmer_id IS NULL))
);
CREATE INDEX IF NOT EXISTS work_notice_unsent_idx ON logistics.work_notice (notice_id) WHERE sent_at IS NULL;

-- ---------------------------------------------------------------- 8. สิทธิ์
GRANT SELECT, UPDATE ON logistics.work_leg TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON logistics.work_incident, logistics.backup_request, logistics.compensation_rule, logistics.compensation_case, logistics.driver_link, logistics.work_notice TO agrolink_app;
GRANT SELECT, INSERT ON logistics.work_proof, logistics.work_file, logistics.driver_event, logistics.work_position TO agrolink_app;   -- หลักฐานแก้/ลบไม่ได้
GRANT USAGE ON SEQUENCE logistics.work_incident_seq, logistics.backup_request_seq, logistics.compensation_case_seq, logistics.work_notice_notice_id_seq TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: รถสำรอง เหตุขัดข้อง หลักฐาน · กติกาค่าปรับ % รายการ (เปิดใช้ %)', (SELECT count(*) FROM logistics.compensation_rule), (SELECT count(*) FROM logistics.compensation_rule WHERE active); END $$;
