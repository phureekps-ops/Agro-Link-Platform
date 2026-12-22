-- ============================================================
-- ระบบขนส่งรวม ช่วง 7 (LG7) — รถหัวลาก หางรถ และตู้สินค้า — 2026-12
--   1. logistics.equipment        ทะเบียนหางและตู้ (หัวลาก = รถในทะเบียนเดิม ลักษณะตัวถัง "หัวลาก") · เลขตู้/ทะเบียนหางเดียวกันนับเป็นชิ้นเดียว
--   2. ปฏิทินจองเดิมเพิ่มหาง ตู้ และช่องจอด — หนึ่งเที่ยวจองทุกชิ้นพร้อมกัน ชิ้นใดชน = ไม่จองเลยสักชิ้น
--   3. logistics.work_rig         ชุดอุปกรณ์ของงานเรียกรถ: ใครจัดหาอะไร ส่งแบบรอลงของหรือปลดหัว ซีล และเงื่อนไขคืนตู้
--   4. logistics.hub.is_yard + yard_slot   ลานจอดตู้และช่องเสียบไฟ (ใช้ศูนย์รับส่งสินค้าเดิม)
--   5. logistics.custody / custody_transfer   ผู้ครอบครองปัจจุบัน (ได้หนึ่งรายต่อชิ้น) และใบรับฝาก/ปล่อย ที่ทั้งสองฝ่ายยืนยัน
--   6. logistics.return_task      ภาระคืนตู้/หาง แยกจากงานส่งสินค้า ปิดได้เมื่อมีใบรับคืนหรือหลักฐานโอนภาระเท่านั้น
-- งานเรียกรถทั่วไปทำงานตามเดิม · รันหลัง grant_logistics_hub_lg6.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.hub_lot') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_hub_lg6.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 0. ค่ากลาง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS return_alert_hours smallint[] NOT NULL DEFAULT '{12,4}';   -- เตือนก่อนครบกำหนดคืน (ชั่วโมง)
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS sell_window_hours smallint NOT NULL DEFAULT 48;            -- กรอบจอดขายเริ่มต้น
ALTER TABLE logistics.transport_settings DROP CONSTRAINT IF EXISTS transport_settings_lg7_check;
ALTER TABLE logistics.transport_settings ADD CONSTRAINT transport_settings_lg7_check CHECK (cardinality(return_alert_hours) BETWEEN 1 AND 5 AND 0 < ALL (return_alert_hours) AND 240 >= ALL (return_alert_hours) AND sell_window_hours BETWEEN 1 AND 720);

-- ---------------------------------------------------------------- 1. หัวลาก หาง ตู้
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_body_type_check;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_body_type_check
  CHECK (body_type IS NULL OR body_type IN ('open', 'cage', 'box', 'reefer', 'flatbed', 'tank', 'dump', 'container', 'other', 'tractor'));
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS coupling text;      -- ขนาดสลักพ่วงของหัวลาก (นิ้ว)
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_coupling_check;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_coupling_check CHECK (coupling IS NULL OR coupling IN ('2', '3.5'));

/** กุญแจกลาง: ตู้ = เลขตู้ · หาง = ทะเบียน + จังหวัด */
CREATE OR REPLACE FUNCTION logistics.equipment_key(p_kind text, p_no text, p_province text, p_id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind = 'container' THEN 'k:' || upper(regexp_replace(p_no, '[^A-Za-z0-9]', '', 'g')) ELSE replace(replace(logistics.vehicle_key(p_no, p_province, p_id), 'v:', 't:'), 'v#', 't#') END
$$;
CREATE TABLE IF NOT EXISTS logistics.equipment (
  equipment_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES identity.organization(org_id),       -- ผู้ลงทะเบียน (บริษัทขนส่ง ผู้นำเข้า หรือผู้ส่ง)
  kind           text NOT NULL CHECK (kind IN ('trailer', 'container')),
  registry_no    text NOT NULL CHECK (char_length(registry_no) BETWEEN 2 AND 30),
  plate_province text CHECK (plate_province IS NULL OR char_length(plate_province) <= 100),
  owner_name     text CHECK (owner_name IS NULL OR char_length(owner_name) <= 150),   -- เจ้าของจริง เช่น สายเรือ/บริษัทเช่าหาง (ว่าง = ผู้ลงทะเบียน)
  type           text NOT NULL,
  size           text,                                                        -- ตู้: ขนาดตู้ · หาง: ตู้ใหญ่สุดที่รับได้
  coupling       text CHECK (coupling IS NULL OR coupling IN ('2', '3.5')),
  max_load_tons  numeric(7,3) CHECK (max_load_tons IS NULL OR max_load_tons > 0),
  tare_tons      numeric(7,3) CHECK (tare_tons IS NULL OR tare_tons >= 0),
  is_reefer      boolean NOT NULL DEFAULT false,
  expires_on     date,                                                        -- ทะเบียน/ประกันหาง หรือรอบตรวจสภาพตู้
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_type_check CHECK ((kind = 'trailer' AND type IN ('skeleton', 'flatbed', 'lowbed', 'curtain', 'box', 'reefer', 'cage', 'tank')) OR (kind = 'container' AND type IN ('dry', 'reefer', 'open_top', 'flat_rack', 'tank'))),
  CONSTRAINT equipment_size_check CHECK (size IS NULL OR size IN ('20', '40', '40hc', '45')),
  CONSTRAINT equipment_container_size CHECK (kind <> 'container' OR size IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS equipment_once_per_org ON logistics.equipment (org_id, (logistics.equipment_key(kind, registry_no, plate_province, equipment_id)));
CREATE INDEX IF NOT EXISTS equipment_key_idx ON logistics.equipment ((logistics.equipment_key(kind, registry_no, plate_province, equipment_id)));

-- ---------------------------------------------------------------- 2. ปฏิทินจอง: เพิ่มหาง ตู้ ช่องจอด
ALTER TABLE logistics.resource_booking DROP CONSTRAINT IF EXISTS resource_booking_resource_type_check;
ALTER TABLE logistics.resource_booking ADD CONSTRAINT resource_booking_resource_type_check CHECK (resource_type IN ('vehicle', 'driver', 'coop_vehicle', 'trailer', 'container', 'slot'));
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
  RAISE EXCEPTION '%', CASE p_type WHEN 'driver' THEN 'คนขับติดงานอื่นในช่วงเวลานี้ — เลือกเวลาหรือคนขับอื่น' WHEN 'trailer' THEN 'หางนี้ติดงานอื่นในช่วงเวลานี้ — เลือกหางอื่น'
      WHEN 'container' THEN 'ตู้นี้ติดงานอื่นในช่วงเวลานี้ — เลือกตู้อื่น' WHEN 'slot' THEN 'ช่องจอดนี้มีผู้จองช่วงเวลานี้แล้ว — เลือกช่องอื่น' ELSE 'รถคันนี้ติดงานอื่นในช่วงเวลานี้ — เลือกเวลาหรือรถคันอื่น' END
    USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'resource_booking_no_overlap', TABLE = 'resource_booking', COLUMN = p_type;
END $$;

-- ---------------------------------------------------------------- 3. ลานจอดและช่อง
ALTER TABLE logistics.hub ADD COLUMN IF NOT EXISTS is_yard boolean NOT NULL DEFAULT false;     -- รับฝากหาง/ตู้
CREATE TABLE IF NOT EXISTS logistics.yard_slot (
  slot_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hub_id      uuid NOT NULL REFERENCES logistics.hub(hub_id),
  code        text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 20),
  has_power   boolean NOT NULL DEFAULT false,
  power_ok_at timestamptz,                                     -- ตรวจจุดจ่ายไฟล่าสุดว่าใช้งานได้ (ว่าง = ใช้ไม่ได้/ยังไม่ตรวจ)
  max_size    text CHECK (max_size IS NULL OR max_size IN ('20', '40', '40hc', '45')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hub_id, code)
);

-- ---------------------------------------------------------------- 4. ชุดอุปกรณ์ของงาน
CREATE TABLE IF NOT EXISTS logistics.work_rig (
  job_id           uuid PRIMARY KEY REFERENCES procurement.transport_job(job_id),
  need             text NOT NULL CHECK (need IN ('full', 'tractor_trailer', 'tractor')),   -- ผู้ขนส่งจัด: ครบชุด · หัวลาก+หาง · หัวลากอย่างเดียว
  mode             text NOT NULL CHECK (mode IN ('live', 'drop')),                          -- รอลงของ · ปลดหัวฝากที่ลาน
  uses_container   boolean NOT NULL DEFAULT true,
  container_size   text CHECK (container_size IS NULL OR container_size IN ('20', '40', '40hc', '45')),
  reefer           boolean NOT NULL DEFAULT false,
  no_open          boolean NOT NULL DEFAULT false,             -- ห้ามเปิดซีลระหว่างทาง
  trailer_id       uuid REFERENCES logistics.equipment(equipment_id),
  container_id     uuid REFERENCES logistics.equipment(equipment_id),
  drop_hub_id      uuid REFERENCES logistics.hub(hub_id),
  slot_id          uuid REFERENCES logistics.yard_slot(slot_id),
  sell_hours       smallint CHECK (sell_hours IS NULL OR sell_hours BETWEEN 1 AND 720),
  seal_no          text CHECK (seal_no IS NULL OR char_length(seal_no) <= 60),
  return_required  boolean NOT NULL DEFAULT false,
  return_by        text CHECK (return_by IS NULL OR return_by IN ('carrier', 'requester')),
  return_depot     jsonb,                                      -- { name, address, province, lat, lng, contact_name, contact_phone }
  return_due_at    timestamptz,
  late_fee_per_day numeric(16,2) CHECK (late_fee_per_day IS NULL OR late_fee_per_day >= 0),   -- ข้อมูลตามสัญญา ยังไม่คิดเงินอัตโนมัติ
  return_docs      text CHECK (return_docs IS NULL OR char_length(return_docs) <= 500),
  hooked_at        timestamptz,                                -- คนขับยืนยันชุดรถและซีลตอนรับ
  dropped_at       timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_rig_drop CHECK (mode <> 'drop' OR drop_hub_id IS NOT NULL),
  CONSTRAINT work_rig_return CHECK (NOT return_required OR (return_by IS NOT NULL AND return_depot IS NOT NULL AND return_due_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS work_rig_trailer_idx ON logistics.work_rig (trailer_id) WHERE trailer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_rig_container_idx ON logistics.work_rig (container_id) WHERE container_id IS NOT NULL;

/** จองหางและตู้ตามเวลาของงาน (คู่กับการจองหัวลากและคนขับในธุรกรรมเดียวกัน) */
CREATE OR REPLACE FUNCTION logistics.sync_rig(p_job uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE j procurement.transport_job%ROWTYPE; r logistics.work_rig%ROWTYPE; e logistics.equipment%ROWTYPE; v_state text; k text;
BEGIN
  SELECT * INTO r FROM logistics.work_rig WHERE job_id = p_job; IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO j FROM procurement.transport_job WHERE job_id = p_job;
  v_state := CASE WHEN j.status IN ('assigned', 'picked_up', 'in_transit') THEN 'active' WHEN j.status IN ('delivered', 'completed') THEN 'done' ELSE 'cancelled' END;
  FOREACH k IN ARRAY ARRAY['trailer', 'container'] LOOP
    e := NULL; SELECT * INTO e FROM logistics.equipment WHERE equipment_id = CASE k WHEN 'trailer' THEN r.trailer_id ELSE r.container_id END;
    PERFORM logistics.sync_booking('transport_job', p_job, k, COALESCE(j.carrier_org_id, e.org_id), e.equipment_id, logistics.equipment_key(e.kind, e.registry_no, e.plate_province, e.equipment_id), 'transport_job:' || p_job, j.job_no,
      j.plan_start_at, j.plan_end_at, CASE WHEN e.equipment_id IS NULL THEN 'cancelled' ELSE v_state END, 0);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION logistics.trg_rig_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM logistics.sync_rig(NEW.job_id);
  IF TG_TABLE_SCHEMA = 'procurement' THEN IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN   -- ช่องจอดที่จองไว้ล่วงหน้า
    UPDATE logistics.resource_booking SET status = 'cancelled', updated_at = now() WHERE source_kind = 'transport_job' AND source_id = NEW.job_id AND resource_type = 'slot' AND status = 'active';
    UPDATE logistics.custody_transfer SET status = 'cancelled', closed_reason = 'งานถูกยกเลิก', updated_at = now() WHERE job_id = NEW.job_id AND status = 'pending';
    -- งานคืนตู้ที่เรียกรถแล้วยกเลิก: กลับไปรอจัดรถ
    UPDATE logistics.return_task SET return_job_id = NULL, state = 'ready', updated_at = now() WHERE return_job_id = NEW.job_id AND state = 'assigned';
  END IF; END IF;
  RETURN NULL;
END $$;
/** จอง/คืนช่องจอดของงานที่ฝากหาง/ตู้ (p_slot ว่าง = คืนช่อง) — ช่องต้องอยู่ในลานปลายทางของงานนั้น */
CREATE OR REPLACE FUNCTION logistics.book_slot(p_job uuid, p_slot uuid, p_from timestamptz, p_until timestamptz) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_org uuid; v_no text;
BEGIN
  IF p_slot IS NULL THEN PERFORM logistics.sync_booking('transport_job', p_job, 'slot', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'done', 0); RETURN; END IF;
  SELECT h.owner_org_id, j.job_no INTO v_org, v_no FROM logistics.work_rig r JOIN procurement.transport_job j ON j.job_id = r.job_id JOIN logistics.yard_slot s ON s.slot_id = p_slot AND s.hub_id = r.drop_hub_id JOIN logistics.hub h ON h.hub_id = s.hub_id WHERE r.job_id = p_job;
  IF v_no IS NULL THEN RAISE EXCEPTION 'ช่องจอดไม่อยู่ในลานปลายทางของงานนี้' USING ERRCODE = 'check_violation'; END IF;
  PERFORM logistics.sync_booking('transport_job', p_job, 'slot', v_org, p_slot, 's:' || p_slot, 'transport_job:' || p_job, v_no, p_from, p_until, 'active', 0);
END $$;
DROP TRIGGER IF EXISTS rig_job ON procurement.transport_job;
CREATE TRIGGER rig_job AFTER UPDATE OF status, carrier_org_id, plan_start_at, plan_end_at ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_rig_job();
DROP TRIGGER IF EXISTS rig_job ON logistics.work_rig;
CREATE TRIGGER rig_job AFTER INSERT OR UPDATE OF trailer_id, container_id ON logistics.work_rig FOR EACH ROW EXECUTE FUNCTION logistics.trg_rig_job();

-- ---------------------------------------------------------------- 5. การครอบครองและการส่งมอบ
CREATE SEQUENCE IF NOT EXISTS logistics.custody_transfer_seq;
CREATE TABLE IF NOT EXISTS logistics.custody_transfer (
  transfer_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_no     text NOT NULL UNIQUE DEFAULT 'CT-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.custody_transfer_seq')::text, 5, '0'),
  event_id        uuid UNIQUE,                                  -- จากมือถือคนขับ ส่งซ้ำไม่เกิดใบซ้ำ
  kind            text NOT NULL CHECK (kind IN ('drop', 'release')),   -- drop = ฝากที่ลาน · release = ลานปล่อยให้รถมารับ
  job_id          uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  hub_id          uuid NOT NULL REFERENCES logistics.hub(hub_id),
  slot_id         uuid REFERENCES logistics.yard_slot(slot_id),
  trailer_id      uuid REFERENCES logistics.equipment(equipment_id),
  container_id    uuid REFERENCES logistics.equipment(equipment_id),
  carrier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  tractor_plate   text,
  driver_name     text,
  scanned         jsonb NOT NULL DEFAULT '{}',                  -- เลขที่คนขับสแกน/กรอก { tractor, trailer, container, slot }
  seal_no         text,
  temp_c          numeric(5,1),
  condition       text CHECK (condition IS NULL OR char_length(condition) <= 500),
  loaded          boolean NOT NULL DEFAULT true,                -- มีสินค้าอยู่ในตู้
  driver_by       text,
  driver_at       timestamptz,
  keeper_by       text,
  keeper_at       timestamptz,
  keeper_note     text CHECK (keeper_note IS NULL OR char_length(keeper_note) <= 500),
  power_ok        boolean,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled')),
  closed_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT custody_transfer_both CHECK (status <> 'confirmed' OR (driver_at IS NOT NULL AND keeper_at IS NOT NULL)),
  CONSTRAINT custody_transfer_item CHECK (trailer_id IS NOT NULL OR container_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS custody_transfer_one_open ON logistics.custody_transfer (job_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS custody_transfer_hub_idx ON logistics.custody_transfer (hub_id, created_at DESC);

CREATE TABLE IF NOT EXISTS logistics.custody (
  custody_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id  uuid NOT NULL REFERENCES logistics.equipment(equipment_id),
  resource_key  text NOT NULL,                                  -- ชิ้นจริงชิ้นเดียวกันที่ลงทะเบียนหลายองค์กร
  kind          text NOT NULL,
  holder_kind   text NOT NULL CHECK (holder_kind IN ('carrier', 'yard')),
  holder_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  job_id        uuid REFERENCES procurement.transport_job(job_id),
  hub_id        uuid REFERENCES logistics.hub(hub_id),
  slot_id       uuid REFERENCES logistics.yard_slot(slot_id),
  plate         text,
  loaded        boolean NOT NULL DEFAULT true,
  start_at      timestamptz NOT NULL,
  end_at        timestamptz,
  end_reason    text,
  transfer_id   uuid REFERENCES logistics.custody_transfer(transfer_id),
  sell_by_at    timestamptz,                                    -- กรอบจอดขาย
  sell_alerted  boolean NOT NULL DEFAULT false,
  CONSTRAINT custody_period CHECK (end_at IS NULL OR end_at >= start_at),
  CONSTRAINT custody_yard CHECK ((holder_kind = 'yard') = (hub_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS custody_one_holder ON logistics.custody (resource_key) WHERE end_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS custody_one_per_slot ON logistics.custody (slot_id, kind) WHERE end_at IS NULL AND slot_id IS NOT NULL;   -- หางกับตู้ที่เกี่ยวกันอยู่ช่องเดียวกันได้
CREATE INDEX IF NOT EXISTS custody_equipment_idx ON logistics.custody (equipment_id, start_at DESC);
CREATE INDEX IF NOT EXISTS custody_hub_idx ON logistics.custody (hub_id) WHERE end_at IS NULL AND hub_id IS NOT NULL;

-- ---------------------------------------------------------------- 6. ภาระคืนอุปกรณ์
CREATE SEQUENCE IF NOT EXISTS logistics.return_task_seq;
CREATE TABLE IF NOT EXISTS logistics.return_task (
  task_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_no            text NOT NULL UNIQUE DEFAULT 'RT-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.return_task_seq')::text, 5, '0'),
  equipment_id       uuid NOT NULL REFERENCES logistics.equipment(equipment_id),
  resource_key       text NOT NULL,
  job_id             uuid NOT NULL REFERENCES procurement.transport_job(job_id),     -- งานที่ทำให้เกิดภาระ
  responsible_org_id uuid REFERENCES identity.organization(org_id),
  responsible_farmer_id uuid REFERENCES identity.farmer(farmer_id),
  depot              jsonb,
  due_at             timestamptz,
  late_fee_per_day   numeric(16,2),
  docs               text,
  state              text NOT NULL DEFAULT 'in_use' CHECK (state IN ('in_use', 'ready', 'assigned', 'returned', 'transferred')),   -- in_use = ยังมีสินค้า/ยังใช้ · ready = ว่างแล้วรอคืน
  return_job_id      uuid REFERENCES procurement.transport_job(job_id),
  receipt_no         text CHECK (receipt_no IS NULL OR char_length(receipt_no) BETWEEN 2 AND 80),
  closed_note        text CHECK (closed_note IS NULL OR char_length(closed_note) <= 500),
  closed_at          timestamptz,
  closed_by          text,
  proof_transfer_id  uuid REFERENCES logistics.custody_transfer(transfer_id),       -- เจ้าของมารับเองจากลาน: ใบปล่อยที่ยืนยันสองฝ่ายเป็นหลักฐาน
  alerted            smallint[] NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT return_task_who CHECK (num_nonnulls(responsible_org_id, responsible_farmer_id) = 1),
  CONSTRAINT return_task_closed CHECK ((state IN ('returned', 'transferred')) = (closed_at IS NOT NULL) AND (closed_at IS NULL OR receipt_no IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS return_task_one_open ON logistics.return_task (resource_key) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS return_task_org_idx ON logistics.return_task (responsible_org_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS return_task_job_idx ON logistics.return_task (job_id);
ALTER TABLE logistics.return_task ADD COLUMN IF NOT EXISTS proof_transfer_id uuid REFERENCES logistics.custody_transfer(transfer_id);
/** ปิดภาระต้องมีไฟล์ใบรับคืน/หลักฐานโอนแนบ หรือใบปล่อยที่ลานและคนขับของเจ้าของยืนยันแล้ว เสมอ (ตรวจตอนจบธุรกรรม แม้โค้ดผิดพลาด) */
CREATE OR REPLACE FUNCTION logistics.trg_return_needs_proof() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.closed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM logistics.work_file WHERE owner_kind = 'return' AND owner_id = NEW.task_id)
    AND NOT EXISTS (SELECT 1 FROM logistics.custody_transfer WHERE transfer_id = NEW.proof_transfer_id AND kind = 'release' AND status = 'confirmed' AND NEW.equipment_id IN (trailer_id, container_id)) THEN
    RAISE EXCEPTION 'ปิดภาระ % ไม่ได้: ไม่มีใบรับคืนหรือหลักฐานโอน', NEW.task_no USING ERRCODE = 'check_violation', CONSTRAINT = 'return_needs_proof';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS return_needs_proof ON logistics.return_task;
CREATE CONSTRAINT TRIGGER return_needs_proof AFTER INSERT OR UPDATE OF closed_at ON logistics.return_task DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION logistics.trg_return_needs_proof();

CREATE TABLE IF NOT EXISTS logistics.equipment_log (
  log_id       bigserial PRIMARY KEY,
  equipment_id uuid NOT NULL REFERENCES logistics.equipment(equipment_id),
  action       text NOT NULL,
  job_id       uuid REFERENCES procurement.transport_job(job_id),
  detail       jsonb NOT NULL DEFAULT '{}',
  actor        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS equipment_log_idx ON logistics.equipment_log (equipment_id, log_id DESC);

ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return'));

ALTER TABLE logistics.driver_event DROP CONSTRAINT IF EXISTS driver_event_kind_check;
ALTER TABLE logistics.driver_event ADD CONSTRAINT driver_event_kind_check CHECK (kind IN ('status', 'proof', 'incident', 'position', 'drop'));   -- drop = ขอฝากหาง/ตู้ที่ลาน
-- เหตุใหม่: เลขหัว/หาง/ตู้ไม่ตรงใบงาน
ALTER TABLE logistics.work_incident DROP CONSTRAINT IF EXISTS work_incident_code_check;
ALTER TABLE logistics.work_incident ADD CONSTRAINT work_incident_code_check CHECK (code IN ('no_show', 'carrier_cancelled', 'driver_unavailable', 'breakdown', 'late', 'over_capacity', 'cargo_not_allowed', 'accident', 'temperature', 'seal', 'quantity_mismatch', 'delivery_failed', 'other', 'equipment_mismatch', 'custody_refused'));

-- ---------------------------------------------------------------- 7. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.equipment, logistics.yard_slot, logistics.work_rig, logistics.custody_transfer, logistics.custody, logistics.return_task TO agrolink_app;
GRANT SELECT, INSERT ON logistics.equipment_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.custody_transfer_seq, logistics.return_task_seq, logistics.equipment_log_log_id_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION logistics.equipment_key(text, text, text, uuid) TO agrolink_app;
REVOKE ALL ON FUNCTION logistics.sync_rig(uuid), logistics.trg_rig_job(), logistics.trg_return_needs_proof(), logistics.book_slot(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION logistics.book_slot(uuid, uuid, timestamptz, timestamptz) TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: หัวลาก หาง ตู้ ลานจอด และภาระคืนตู้ · เตือนก่อนครบกำหนด % ชั่วโมง', (SELECT array_to_string(return_alert_hours, ' และ ') FROM logistics.transport_settings); END $$;
