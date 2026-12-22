-- ============================================================
-- ระบบขนส่งรวม ช่วง 6 (LG6) — หลายจุดรับ-ส่ง รวมออเดอร์ และศูนย์รับส่งสินค้าของสหกรณ์ — 2026-12
--   1. logistics.work_stop / work_lot / work_stop_lot   จุดรับ-ส่ง ล็อตสินค้า และยอดรายล็อตรายจุดของงานเรียกรถ
--        ยอดจัดส่งรวมของแต่ละล็อตต้องเท่ากับยอดต้นทาง และยอดบนรถไม่ติดลบ (ฐานข้อมูลตรวจตอนจบธุรกรรม)
--   2. transport_job.merged_into    งานเดิมที่รวมเข้าเที่ยวเดียวกัน (คำสั่งซื้อในตลาดยังติดตามได้)
--   3. logistics.hub / hub_lot / hub_movement   ศูนย์ ล็อตในศูนย์ (รับเข้า ตรวจนับ จัดเก็บ จัดรถออก) และบัญชีเคลื่อนไหว
--   4. logistics.cargo_conflict     สินค้าที่ห้ามขึ้นรถคันเดียวกัน (ทีมงานแก้ได้)
--   5. บทบาท logistics.hub          เจ้าหน้าที่ศูนย์ (Hub Operator)
-- งานเรียกรถจุดเดียวทำงานตามเดิมทุกอย่าง · รันหลัง grant_logistics_backup_lg5.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.work_proof') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_backup_lg5.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 0. ค่ากลาง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS stop_minutes smallint NOT NULL DEFAULT 30;          -- เวลาขึ้น/ลงของต่อจุดระหว่างทาง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS max_stops smallint NOT NULL DEFAULT 20;             -- จุดรับ+จุดส่งสูงสุดต่อเที่ยว
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS max_detour_percent smallint NOT NULL DEFAULT 60;    -- รวมเที่ยวได้เมื่อระยะรวมไม่เกินระยะของงานไกลสุด + เท่านี้
ALTER TABLE logistics.transport_settings DROP CONSTRAINT IF EXISTS transport_settings_lg6_check;
ALTER TABLE logistics.transport_settings ADD CONSTRAINT transport_settings_lg6_check CHECK (stop_minutes BETWEEN 0 AND 480 AND max_stops BETWEEN 2 AND 40 AND max_detour_percent BETWEEN 0 AND 500);

CREATE TABLE IF NOT EXISTS logistics.cargo_conflict (
  cargo_a    text NOT NULL,
  cargo_b    text NOT NULL,
  reason     text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 200),
  active     boolean NOT NULL DEFAULT true,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cargo_a, cargo_b),
  CONSTRAINT cargo_conflict_order CHECK (cargo_a < cargo_b)
);
INSERT INTO logistics.cargo_conflict (cargo_a, cargo_b, reason) VALUES
  ('chicken', 'fertilizer_input', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับอาหาร'), ('fertilizer_input', 'pork', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับอาหาร'), ('fertilizer_input', 'seafood', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับอาหาร'),
  ('fertilizer_input', 'vegetable_fruit', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับอาหาร'), ('fertilizer_input', 'frozen', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับอาหาร'), ('fertilizer_input', 'rice_produce', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับอาหาร'),
  ('chicken', 'vegetable_fruit', 'เนื้อสัตว์สดปนเปื้อนผักผลไม้ได้'), ('pork', 'vegetable_fruit', 'เนื้อสัตว์สดปนเปื้อนผักผลไม้ได้'), ('seafood', 'vegetable_fruit', 'อาหารทะเลสดปนเปื้อนผักผลไม้ได้'),
  ('chicken', 'rice_produce', 'เนื้อสัตว์สดปนเปื้อนสินค้าแห้งได้'), ('pork', 'rice_produce', 'เนื้อสัตว์สดปนเปื้อนสินค้าแห้งได้'), ('rice_produce', 'seafood', 'อาหารทะเลสดปนเปื้อนสินค้าแห้งได้')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- 1. ศูนย์รับส่งสินค้า
CREATE SEQUENCE IF NOT EXISTS logistics.hub_seq;
CREATE TABLE IF NOT EXISTS logistics.hub (
  hub_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hub_no         text NOT NULL UNIQUE DEFAULT 'HB-' || lpad(nextval('logistics.hub_seq')::text, 4, '0'),
  owner_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),
  address        text NOT NULL CHECK (char_length(address) BETWEEN 2 AND 500),
  province       text NOT NULL,
  lat            numeric(8,5) NOT NULL,
  lng            numeric(8,5) NOT NULL,
  contact_name   text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_phone  text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  open_from      time,
  open_to        time,
  open_days      smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  cargo_types    text[] NOT NULL DEFAULT '{}',                 -- ว่าง = ทุกประเภท
  capacity_tons  numeric(10,2) CHECK (capacity_tons IS NULL OR capacity_tons > 0),
  cold_storage   boolean NOT NULL DEFAULT false,
  accept_public  boolean NOT NULL DEFAULT true,                -- ผู้เรียกรถรายอื่นเลือกเป็นจุดส่ง/จุดถ่ายสินค้าได้
  rules          text CHECK (rules IS NULL OR char_length(rules) <= 1000),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'closed')),
  status_note    text,
  paused_by      text,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hub_owner_idx ON logistics.hub (owner_org_id);
CREATE INDEX IF NOT EXISTS hub_active_idx ON logistics.hub (province) WHERE status = 'active';

-- ---------------------------------------------------------------- 2. จุดรับ-ส่ง และล็อตของงานเรียกรถ
CREATE TABLE IF NOT EXISTS logistics.work_stop (
  stop_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  seq           smallint NOT NULL CHECK (seq >= 1),
  kind          text NOT NULL CHECK (kind IN ('pickup', 'delivery')),
  hub_id        uuid REFERENCES logistics.hub(hub_id),
  name          text CHECK (name IS NULL OR char_length(name) <= 150),
  address       text NOT NULL CHECK (char_length(address) BETWEEN 2 AND 500),
  province      text NOT NULL,
  lat           numeric(8,5) NOT NULL,
  lng           numeric(8,5) NOT NULL,
  contact_name  text NOT NULL,
  contact_phone text NOT NULL,
  due_from      timestamptz,                                   -- ช่วงเวลาที่จุดนี้รับ/ส่งของได้ (เว้นได้)
  due_to        timestamptz,
  leg_km        numeric(9,2) NOT NULL DEFAULT 0,               -- จากจุดก่อนหน้า
  leg_min       numeric(9,1) NOT NULL DEFAULT 0,
  planned_at    timestamptz,                                   -- เวลาถึงตามแผน
  eta_at        timestamptz,                                   -- ปรับตามตำแหน่งรถ
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'arrived', 'loaded', 'delivered', 'failed', 'returned')),
  arrived_at    timestamptz,
  done_at       timestamptz,
  received_by   text CHECK (received_by IS NULL OR char_length(received_by) <= 120),
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  seal_open     text CHECK (seal_open IS NULL OR char_length(seal_open) <= 60),     -- เลขซีลที่ตัดเมื่อเปิดตู้
  seal_close    text CHECK (seal_close IS NULL OR char_length(seal_close) <= 60),   -- เลขซีลใหม่เมื่อปิดเพื่อวิ่งต่อ
  confirmed_at  timestamptz,                                   -- ผู้รับของจุดนี้ยืนยันจากลิงก์ติดตาม
  track_token   text NOT NULL UNIQUE,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_stop_order UNIQUE (job_id, seq) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT work_stop_due CHECK (due_from IS NULL OR due_to IS NULL OR due_to >= due_from)
);
CREATE INDEX IF NOT EXISTS work_stop_hub_idx ON logistics.work_stop (hub_id) WHERE hub_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS logistics.work_lot (
  lot_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  lot_no        text NOT NULL CHECK (char_length(lot_no) BETWEEN 1 AND 60),
  product       text NOT NULL CHECK (char_length(product) BETWEEN 1 AND 200),
  cargo_type    text NOT NULL,
  grade         text CHECK (grade IS NULL OR char_length(grade) <= 60),
  package       text CHECK (package IS NULL OR char_length(package) <= 60),
  quantity      numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit          text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 30),
  weight_tons   numeric(10,3) NOT NULL CHECK (weight_tons > 0),
  temp_min_c    numeric(5,1),
  temp_max_c    numeric(5,1),
  owner_name    text CHECK (owner_name IS NULL OR char_length(owner_name) <= 150),   -- ผู้ซื้อ/เจ้าของของล็อต
  onward        jsonb,                                          -- ปลายทางถัดไปเมื่อล็อตนี้ลงที่ศูนย์
  source_job_id uuid REFERENCES procurement.transport_job(job_id),   -- งานเดิมก่อนรวมเที่ยว
  hub_lot_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, lot_no),
  CONSTRAINT work_lot_temp CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR temp_min_c <= temp_max_c))
);
CREATE INDEX IF NOT EXISTS work_lot_source_idx ON logistics.work_lot (source_job_id) WHERE source_job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS logistics.work_stop_lot (
  stop_id      uuid NOT NULL REFERENCES logistics.work_stop(stop_id),
  lot_id       uuid NOT NULL REFERENCES logistics.work_lot(lot_id),
  qty_planned  numeric(14,3) NOT NULL CHECK (qty_planned > 0),
  qty_good     numeric(14,3) CHECK (qty_good >= 0),            -- จุดรับ: ขึ้นรถจริง · จุดส่ง: ผู้รับรับไว้สภาพดี
  qty_damaged  numeric(14,3) CHECK (qty_damaged >= 0),
  qty_rejected numeric(14,3) CHECK (qty_rejected >= 0),        -- ผู้รับไม่รับ — ของยังอยู่บนรถ
  qty_missing  numeric(14,3) CHECK (qty_missing >= 0),
  PRIMARY KEY (stop_id, lot_id),
  CONSTRAINT work_stop_lot_total CHECK (qty_good IS NULL OR qty_good + COALESCE(qty_damaged, 0) + COALESCE(qty_rejected, 0) + COALESCE(qty_missing, 0) = qty_planned)
);
CREATE INDEX IF NOT EXISTS work_stop_lot_lot_idx ON logistics.work_stop_lot (lot_id);

-- ยอดรายล็อต: รับ = ส่ง = ยอดต้นทาง และยอดบนรถหลังทุกจุดไม่ติดลบ (ตรวจครั้งเดียวตอน COMMIT)
CREATE OR REPLACE FUNCTION logistics.trg_check_lot_balance() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE l record; b record;
BEGIN
  SELECT * INTO l FROM logistics.work_lot WHERE lot_id = NEW.lot_id;
  SELECT COALESCE(sum(x.qty_planned) FILTER (WHERE s.kind = 'pickup'), 0) AS loaded, COALESCE(sum(x.qty_planned) FILTER (WHERE s.kind = 'delivery'), 0) AS dropped, bool_or(s.job_id <> l.job_id) AS other
    INTO b FROM logistics.work_stop_lot x JOIN logistics.work_stop s ON s.stop_id = x.stop_id WHERE x.lot_id = NEW.lot_id;
  IF b.other THEN RAISE EXCEPTION 'ล็อต % อยู่คนละงานกับจุดส่ง', l.lot_no USING ERRCODE = 'check_violation', CONSTRAINT = 'work_lot_same_job'; END IF;
  IF b.loaded <> l.quantity OR b.dropped <> l.quantity THEN
    RAISE EXCEPTION 'ล็อต % ยอดไม่ตรง: ต้นทาง % รับ % ส่ง %', l.lot_no, l.quantity, b.loaded, b.dropped USING ERRCODE = 'check_violation', CONSTRAINT = 'work_lot_balance';
  END IF;
  IF EXISTS (SELECT 1 FROM (SELECT sum(CASE s.kind WHEN 'pickup' THEN x.qty_planned ELSE -x.qty_planned END) OVER (ORDER BY s.seq) AS left_on
                              FROM logistics.work_stop_lot x JOIN logistics.work_stop s ON s.stop_id = x.stop_id WHERE x.lot_id = NEW.lot_id) t WHERE t.left_on < 0) THEN
    RAISE EXCEPTION 'ล็อต % ส่งก่อนรับ', l.lot_no USING ERRCODE = 'check_violation', CONSTRAINT = 'work_lot_balance';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS check_lot_balance ON logistics.work_stop_lot;
CREATE CONSTRAINT TRIGGER check_lot_balance AFTER INSERT OR UPDATE OF qty_planned ON logistics.work_stop_lot DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION logistics.trg_check_lot_balance();
CREATE OR REPLACE FUNCTION logistics.trg_lot_needs_stop() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM logistics.work_stop_lot WHERE lot_id = NEW.lot_id) THEN RAISE EXCEPTION 'ล็อต % ไม่มีจุดรับ-ส่ง', NEW.lot_no USING ERRCODE = 'check_violation', CONSTRAINT = 'work_lot_balance'; END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS lot_needs_stop ON logistics.work_lot;
CREATE CONSTRAINT TRIGGER lot_needs_stop AFTER INSERT ON logistics.work_lot DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION logistics.trg_lot_needs_stop();

-- รวมเที่ยว: งานเดิมปิดเป็น "ยกเลิก" และชี้ไปงานใหม่
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES procurement.transport_job(job_id);
ALTER TABLE procurement.transport_job DROP CONSTRAINT IF EXISTS transport_job_merged_check;
ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_merged_check CHECK (merged_into IS NULL OR (status = 'cancelled' AND merged_into <> job_id));
CREATE INDEX IF NOT EXISTS transport_job_merged_idx ON procurement.transport_job (merged_into) WHERE merged_into IS NOT NULL;

-- ---------------------------------------------------------------- 3. ล็อตในศูนย์
CREATE SEQUENCE IF NOT EXISTS logistics.hub_lot_seq;
CREATE SEQUENCE IF NOT EXISTS logistics.hub_receipt_seq;
CREATE TABLE IF NOT EXISTS logistics.hub_lot (
  hub_lot_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hub_id           uuid NOT NULL REFERENCES logistics.hub(hub_id),
  lot_no           text NOT NULL UNIQUE DEFAULT 'HL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.hub_lot_seq')::text, 5, '0'),
  qr_token         text NOT NULL UNIQUE CHECK (char_length(qr_token) BETWEEN 20 AND 64),
  receipt_no       text NOT NULL,                               -- ใบรับสินค้า (หลายล็อตต่อใบได้)
  source           text NOT NULL CHECK (source IN ('counter', 'truck')),
  source_stop_id   uuid REFERENCES logistics.work_stop(stop_id),
  source_lot_id    uuid REFERENCES logistics.work_lot(lot_id),
  origin_lot_no    text,                                        -- เลขล็อตเดิมที่มากับรถ
  sender_name      text NOT NULL CHECK (char_length(sender_name) BETWEEN 2 AND 150),
  sender_phone     text,
  sender_org_id    uuid REFERENCES identity.organization(org_id),
  sender_farmer_id uuid REFERENCES identity.farmer(farmer_id),
  product          text NOT NULL CHECK (char_length(product) BETWEEN 1 AND 200),
  cargo_type       text NOT NULL,
  grade            text CHECK (grade IS NULL OR char_length(grade) <= 60),
  package          text CHECK (package IS NULL OR char_length(package) <= 60),
  unit             text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 30),
  qty_expected     numeric(14,3) NOT NULL CHECK (qty_expected > 0),
  qty_received     numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),       -- สภาพดีที่ตรวจรับ
  qty_damaged      numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_damaged >= 0),
  qty_missing      numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_missing >= 0),
  on_hand          numeric(14,3) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  allocated        numeric(14,3) NOT NULL DEFAULT 0 CHECK (allocated >= 0),          -- จัดขึ้นรถแล้ว รอรถมารับ
  unit_tons        numeric(14,8) NOT NULL CHECK (unit_tons > 0),                     -- น้ำหนักต่อหน่วย (ตัน)
  temp_min_c       numeric(5,1),
  temp_max_c       numeric(5,1),
  zone             text CHECK (zone IS NULL OR char_length(zone) <= 60),
  dest             jsonb,                                       -- { name, address, province, lat, lng, contact_name, contact_phone, hub_id? }
  order_ref        text CHECK (order_ref IS NULL OR char_length(order_ref) <= 100),
  note             text CHECK (note IS NULL OR char_length(note) <= 500),
  status           text NOT NULL DEFAULT 'expected' CHECK (status IN ('expected', 'stored', 'closed')),   -- expected = รถส่งถึงศูนย์แล้ว รอตรวจนับ
  received_at      timestamptz,
  received_by      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_lot_alloc CHECK (allocated <= on_hand),
  CONSTRAINT hub_lot_source UNIQUE (source_stop_id, source_lot_id),          -- ยืนยันจากรถซ้ำ = ไม่เกิดยอดรับซ้ำ
  CONSTRAINT hub_lot_temp CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR temp_min_c <= temp_max_c))
);
CREATE INDEX IF NOT EXISTS hub_lot_hub_idx ON logistics.hub_lot (hub_id, status);
CREATE INDEX IF NOT EXISTS hub_lot_sender_org_idx ON logistics.hub_lot (sender_org_id) WHERE sender_org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hub_lot_sender_farmer_idx ON logistics.hub_lot (sender_farmer_id) WHERE sender_farmer_id IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_lot_hub_lot_fk') THEN
    ALTER TABLE logistics.work_lot ADD CONSTRAINT work_lot_hub_lot_fk FOREIGN KEY (hub_lot_id) REFERENCES logistics.hub_lot(hub_lot_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS work_lot_hub_lot_idx ON logistics.work_lot (hub_lot_id) WHERE hub_lot_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS logistics.hub_movement (
  movement_id bigserial PRIMARY KEY,
  hub_lot_id  uuid NOT NULL REFERENCES logistics.hub_lot(hub_lot_id),
  kind        text NOT NULL CHECK (kind IN ('receive', 'allocate', 'release', 'load', 'collect', 'adjust', 'move')),   -- load = ขึ้นรถออก · collect = ผู้รับมารับเอง
  quantity    numeric(14,3) NOT NULL,                           -- ผลต่อยอดคงคลัง หรือยอดจัดรถ (allocate/release)
  job_id      uuid REFERENCES procurement.transport_job(job_id),
  person_name text,
  detail      text,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hub_movement_lot_idx ON logistics.hub_movement (hub_lot_id, movement_id);
CREATE UNIQUE INDEX IF NOT EXISTS hub_movement_job_once ON logistics.hub_movement (hub_lot_id, job_id, kind) WHERE job_id IS NOT NULL;

/* งานที่จัดจากศูนย์: ยกเลิก = คืนยอดจัดรถ · รถรับสินค้าขึ้นแล้ว = ตัดยอดตามที่ขึ้นจริง */
CREATE OR REPLACE FUNCTION logistics.trg_hub_job_status() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; got numeric;
BEGIN
  IF NEW.status = OLD.status OR NEW.status NOT IN ('cancelled', 'picked_up') THEN RETURN NULL; END IF;
  FOR r IN SELECT l.lot_id, l.hub_lot_id, l.quantity FROM logistics.work_lot l WHERE l.job_id = NEW.job_id AND l.hub_lot_id IS NOT NULL ORDER BY l.hub_lot_id LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM logistics.hub_movement m WHERE m.hub_lot_id = r.hub_lot_id AND m.job_id = NEW.job_id AND m.kind IN ('load', 'release'));
    IF NEW.status = 'cancelled' THEN
      UPDATE logistics.hub_lot SET allocated = allocated - r.quantity, updated_at = now() WHERE hub_lot_id = r.hub_lot_id;
      INSERT INTO logistics.hub_movement (hub_lot_id, kind, quantity, job_id, detail, actor) VALUES (r.hub_lot_id, 'release', -r.quantity, NEW.job_id, 'งานขนส่งถูกยกเลิก', 'system');
    ELSE
      SELECT COALESCE(sum(COALESCE(x.qty_good, x.qty_planned)), r.quantity) INTO got FROM logistics.work_stop_lot x JOIN logistics.work_stop s ON s.stop_id = x.stop_id WHERE x.lot_id = r.lot_id AND s.kind = 'pickup';
      UPDATE logistics.hub_lot SET allocated = allocated - r.quantity, on_hand = on_hand - got, status = CASE WHEN on_hand - got = 0 THEN 'closed' ELSE status END, updated_at = now() WHERE hub_lot_id = r.hub_lot_id;
      INSERT INTO logistics.hub_movement (hub_lot_id, kind, quantity, job_id, detail, actor) VALUES (r.hub_lot_id, 'load', -got, NEW.job_id, CASE WHEN got < r.quantity THEN 'ขึ้นรถไม่ครบ จัดไว้ ' || trim_scale(r.quantity) END, 'system');
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS hub_job_status ON procurement.transport_job;
CREATE TRIGGER hub_job_status AFTER UPDATE OF status ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_hub_job_status();

CREATE TABLE IF NOT EXISTS logistics.hub_log (
  log_id     bigserial PRIMARY KEY,
  hub_id     uuid NOT NULL REFERENCES logistics.hub(hub_id),
  action     text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}',
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hub_log_hub_idx ON logistics.hub_log (hub_id, log_id DESC);

-- รูปตอนรับเข้า/ส่งมอบที่ศูนย์ เก็บใน logistics.work_file (owner_kind = 'hub_lot')
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot'));

-- หลักฐานรับ/ส่งรายจุดของงานเรียกรถหลายจุด
ALTER TABLE logistics.work_proof ADD COLUMN IF NOT EXISTS job_stop_id uuid REFERENCES logistics.work_stop(stop_id);
ALTER TABLE logistics.work_proof DROP CONSTRAINT IF EXISTS work_proof_job_stop;
ALTER TABLE logistics.work_proof ADD CONSTRAINT work_proof_job_stop CHECK (job_stop_id IS NULL OR work_kind = 'transport_job');
CREATE INDEX IF NOT EXISTS work_proof_job_stop_idx ON logistics.work_proof (job_stop_id) WHERE job_stop_id IS NOT NULL;

-- ---------------------------------------------------------------- 4. บทบาทเจ้าหน้าที่ศูนย์
INSERT INTO identity.role (role_code, description) VALUES
  ('logistics.hub', 'เจ้าหน้าที่ศูนย์รับส่งสินค้า — รับเข้า ตรวจนับ พิมพ์ป้าย จัดเก็บ และเรียกรถออกจากศูนย์')
ON CONFLICT (role_code) DO NOTHING;
CREATE OR REPLACE FUNCTION identity.set_logistics_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('logistics.fleet', 'logistics.dispatcher', 'logistics.queue', 'logistics.viewer', 'logistics.hub') THEN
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

-- ---------------------------------------------------------------- 5. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.hub, logistics.hub_lot, logistics.work_stop, logistics.work_stop_lot, logistics.cargo_conflict TO agrolink_app;
GRANT SELECT, INSERT ON logistics.work_lot, logistics.hub_movement, logistics.hub_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.hub_seq, logistics.hub_lot_seq, logistics.hub_receipt_seq, logistics.hub_movement_movement_id_seq, logistics.hub_log_log_id_seq TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: หลายจุดรับ-ส่ง รวมเที่ยว และศูนย์รับส่งสินค้า · สินค้าห้ามขนร่วม % คู่', (SELECT count(*) FROM logistics.cargo_conflict WHERE active); END $$;
