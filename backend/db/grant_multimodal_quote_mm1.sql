-- ขนส่งหลายรูปแบบ (ถนน ราง เรือ อากาศ) ช่วง 1: ผู้ให้บริการ Forwarder ขอราคา และเทียบราคาหลายสกุลเงิน (Global Multimodal Logistics SDS v1.0 · AT01–AT03)
-- รันหลังระบบขนส่งรวม (grant_logistics_backup_lg5.sql) · รันซ้ำได้ · ตารางใหม่ทั้งหมดอยู่ใน schema multimodal ไม่แก้ตารางเดิม
-- เริ่มที่ปิด: ยังไม่มีเส้นทาง ไม่มีองค์กรที่ใช้ได้ และไม่เก็บค่าบริการ จนส่วนกลางตั้งเอง
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('storage.file_object') IS NULL OR to_regclass('logistics.work_notice') IS NULL THEN RAISE EXCEPTION 'ต้องรันระบบเก็บไฟล์และ grant_logistics_backup_lg5.sql ก่อน'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS multimodal;

-- ---------------------------------------------------------------- 1. สวิตช์ เส้นทาง และผู้ที่ใช้ได้
CREATE TABLE IF NOT EXISTS multimodal.setting (
  id           smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_open      boolean NOT NULL DEFAULT false,                                   -- เปิดให้ขอราคา
  audience     text NOT NULL DEFAULT 'listed' CHECK (audience IN ('listed', 'all')),   -- เฉพาะรายชื่อที่อนุญาต / ทุกบัญชี
  join_open    boolean NOT NULL DEFAULT false,                                   -- เปิดรับสมัคร Forwarder
  need_docs    text[] NOT NULL DEFAULT ARRAY['company_cert', 'license'] CHECK (need_docs <@ ARRAY['company_cert', 'license', 'insurance', 'broker_license', 'other']),
  fx_max_days  integer NOT NULL DEFAULT 7 CHECK (fx_max_days BETWEEN 1 AND 60),   -- อัตราเก่ากว่านี้ไม่ใช้เทียบราคา
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO multimodal.setting (id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS multimodal.lane (
  lane_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 120),
  origin_country  text NOT NULL CHECK (origin_country ~ '^[A-Z]{2}$'),
  dest_country    text NOT NULL CHECK (dest_country ~ '^[A-Z]{2}$'),
  modes           text[] NOT NULL CHECK (cardinality(modes) > 0 AND modes <@ ARRAY['road', 'rail', 'ocean', 'air']),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),          -- ข้อความถึงผู้ขอราคา เช่น เอกสารที่ต้องเตรียม
  active          boolean NOT NULL DEFAULT false,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS multimodal.member_access (
  subject_type  text NOT NULL CHECK (subject_type IN ('farmer', 'organization')),
  subject_id    uuid NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  changed_by    text NOT NULL,
  changed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_type, subject_id)
);

-- ---------------------------------------------------------------- 2. Forwarder: บทบาทเพิ่มในบัญชีองค์กรเดิม
CREATE TABLE IF NOT EXISTS multimodal.forwarder (
  org_id        uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'returned', 'approved', 'suspended')),
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,                               -- { contact, phone, email, about, license_no, modes, lanes }
  lanes         uuid[] NOT NULL DEFAULT '{}',                                     -- เส้นทางที่ส่วนกลางอนุมัติ
  modes         text[] NOT NULL DEFAULT '{}' CHECK (modes <@ ARRAY['road', 'rail', 'ocean', 'air']),
  valid_until   date,                                                            -- วันหมดอายุของใบอนุญาตที่ตรวจ
  message       text CHECK (message IS NULL OR char_length(message) <= 500),      -- เหตุผลที่ผู้สมัครเห็น
  submitted_at  timestamptz,
  reviewed_by   text,
  reviewed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'approved' OR (reviewed_at IS NOT NULL AND cardinality(lanes) > 0 AND cardinality(modes) > 0))
);
CREATE TABLE IF NOT EXISTS multimodal.forwarder_file (
  doc_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES multimodal.forwarder(org_id),
  kind        text NOT NULL CHECK (kind IN ('company_cert', 'license', 'insurance', 'broker_license', 'other')),
  file_id     uuid NOT NULL REFERENCES storage.file_object(file_id),
  live        boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS forwarder_file_org ON multimodal.forwarder_file (org_id) WHERE live;
CREATE TABLE IF NOT EXISTS multimodal.forwarder_event (
  event_id    bigserial PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES multimodal.forwarder(org_id),
  action      text NOT NULL,
  detail      jsonb,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- ---------------------------------------------------------------- 3. งานขนส่ง
CREATE SEQUENCE IF NOT EXISTS multimodal.shipment_seq;
CREATE TABLE IF NOT EXISTS multimodal.shipment (
  shipment_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_no     text NOT NULL UNIQUE DEFAULT 'MM-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('multimodal.shipment_seq')::text, 5, '0'),
  requester_type  text NOT NULL CHECK (requester_type IN ('farmer', 'organization')),
  requester_id    uuid NOT NULL,
  requester_name  text NOT NULL,                                                  -- Forwarder เห็นหลังถูกเลือกเท่านั้น
  requester_region text,
  lane_id         uuid NOT NULL REFERENCES multimodal.lane(lane_id),
  -- สถานะครบตาม SDS ข้อ 9 · ช่วง 1 ใช้ถึง BOOKING_PENDING และ CANCELLED
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'RFQ', 'QUOTED', 'BOOKING_PENDING', 'CONFIRMED', 'IN_TRANSIT', 'DELIVERED', 'CLOSED', 'CANCELLED', 'EXCEPTION', 'DISPUTED')),
  side            text CHECK (side IN ('shipper', 'consignee')),                   -- ผู้ขอราคาเป็นฝั่งส่งหรือฝั่งรับ
  incoterm        text CHECK (incoterm IN ('EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP')),
  incoterm_place  text CHECK (incoterm_place IS NULL OR char_length(incoterm_place) <= 120),
  currency        text NOT NULL DEFAULT 'THB' CHECK (currency ~ '^[A-Z]{3}$'),     -- สกุลที่ใช้เทียบราคา
  modes           text[] NOT NULL DEFAULT '{}' CHECK (modes <@ ARRAY['road', 'rail', 'ocean', 'air']),
  origin          jsonb NOT NULL DEFAULT '{}'::jsonb,                             -- { place, unlocode, address, contact, phone }
  destination     jsonb NOT NULL DEFAULT '{}'::jsonb,
  load_type       text CHECK (load_type IN ('fcl', 'lcl', 'bulk')),
  equipment       jsonb NOT NULL DEFAULT '[]'::jsonb,                             -- [{ type, qty }]
  ready_on        date,
  deliver_by      date,
  note            text CHECK (note IS NULL OR char_length(note) <= 1000),
  chosen_quote_id uuid,
  chosen          jsonb,                                                         -- ราคาและอัตราแลกเปลี่ยนที่เห็นตอนเลือก
  version         integer NOT NULL DEFAULT 1,
  cancel_reason   text,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('BOOKING_PENDING', 'CONFIRMED', 'IN_TRANSIT', 'DELIVERED', 'CLOSED')) <= (chosen_quote_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS shipment_requester ON multimodal.shipment (requester_type, requester_id, created_at DESC);
CREATE TABLE IF NOT EXISTS multimodal.cargo_item (
  item_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id) ON DELETE CASCADE,
  seq          smallint NOT NULL,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  hs_code      text CHECK (hs_code ~ '^[0-9]{6,12}$'),
  qty          numeric(14, 3) CHECK (qty > 0),
  unit         text CHECK (char_length(unit) <= 30),
  weight_kg    numeric(14, 3) NOT NULL CHECK (weight_kg > 0),
  volume_m3    numeric(12, 3) CHECK (volume_m3 > 0),
  temp_min     numeric(5, 1),
  temp_max     numeric(5, 1),
  dangerous    boolean NOT NULL DEFAULT false,
  UNIQUE (shipment_id, seq),
  CHECK ((temp_min IS NULL) = (temp_max IS NULL) AND (temp_min IS NULL OR temp_min <= temp_max))
);
-- เอกสารของงาน: เห็นเฉพาะเจ้าของงาน / ผู้ได้รับคำขอราคา / Forwarder ที่ถูกเลือก
CREATE TABLE IF NOT EXISTS multimodal.shipment_file (
  doc_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  kind         text NOT NULL CHECK (kind IN ('invoice', 'packing_list', 'product_spec', 'certificate', 'photo', 'other')),
  version_no   integer NOT NULL DEFAULT 1,
  access       text NOT NULL DEFAULT 'owner' CHECK (access IN ('owner', 'bidders', 'chosen')),
  file_id      uuid NOT NULL REFERENCES storage.file_object(file_id),
  live         boolean NOT NULL DEFAULT true,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, kind, version_no)
);
CREATE TABLE IF NOT EXISTS multimodal.shipment_event (
  event_id     bigserial PRIMARY KEY,
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  action       text NOT NULL,
  from_status  text,
  to_status    text,
  detail       jsonb,
  actor        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS shipment_event_list ON multimodal.shipment_event (shipment_id, event_id);

-- ---------------------------------------------------------------- 4. คำขอราคาและข้อเสนอ
CREATE TABLE IF NOT EXISTS multimodal.rfq (
  rfq_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  round        integer NOT NULL,
  expires_at   timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
  snapshot     jsonb NOT NULL,                                                   -- รายละเอียดที่ผู้เสนอราคาเห็น ณ ตอนส่ง (ไม่มีชื่อ ที่อยู่ และเบอร์)
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, round)
);
CREATE UNIQUE INDEX IF NOT EXISTS rfq_one_open ON multimodal.rfq (shipment_id) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS multimodal.rfq_invite (
  rfq_id       uuid NOT NULL REFERENCES multimodal.rfq(rfq_id),
  org_id       uuid NOT NULL REFERENCES multimodal.forwarder(org_id),
  seen_at      timestamptz,
  declined_at  timestamptz,
  reason       text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rfq_id, org_id)
);
CREATE INDEX IF NOT EXISTS rfq_invite_org ON multimodal.rfq_invite (org_id, created_at DESC);
CREATE TABLE IF NOT EXISTS multimodal.quote (
  quote_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id      uuid NOT NULL REFERENCES multimodal.rfq(rfq_id),
  org_id      uuid NOT NULL REFERENCES multimodal.forwarder(org_id),
  revision    integer NOT NULL DEFAULT 1,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'chosen', 'lost')),
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, org_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS quote_one_chosen ON multimodal.quote (rfq_id) WHERE status = 'chosen';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shipment_chosen_quote_fk') THEN
    ALTER TABLE multimodal.shipment ADD CONSTRAINT shipment_chosen_quote_fk FOREIGN KEY (chosen_quote_id) REFERENCES multimodal.quote(quote_id);
  END IF;
END $$;
-- ทุกฉบับที่แก้เก็บไว้ แก้ย้อนหลังไม่ได้
CREATE TABLE IF NOT EXISTS multimodal.quote_revision (
  quote_id        uuid NOT NULL REFERENCES multimodal.quote(quote_id),
  revision        integer NOT NULL,
  valid_until     timestamptz NOT NULL,
  modes           text[] NOT NULL CHECK (cardinality(modes) > 0 AND modes <@ ARRAY['road', 'rail', 'ocean', 'air']),
  transit_min     smallint NOT NULL CHECK (transit_min BETWEEN 0 AND 200),
  transit_max     smallint NOT NULL CHECK (transit_max BETWEEN 0 AND 200),
  transshipments  smallint NOT NULL DEFAULT 0 CHECK (transshipments BETWEEN 0 AND 10),
  depart_on       date,
  route_note      text CHECK (route_note IS NULL OR char_length(route_note) <= 500),
  free_port_days  smallint CHECK (free_port_days BETWEEN 0 AND 90),                -- วางตู้ในท่าฟรี (demurrage)
  free_out_days   smallint CHECK (free_out_days BETWEEN 0 AND 90),                 -- ใช้ตู้นอกท่าฟรี (detention)
  after_free      text CHECK (after_free IS NULL OR char_length(after_free) <= 300),
  excluded        jsonb NOT NULL DEFAULT '[]'::jsonb,                             -- [{ code, note }] ยังไม่รวม
  not_needed      text[] NOT NULL DEFAULT '{}',                                   -- ไม่เกี่ยวข้องกับงานนี้
  note            text CHECK (note IS NULL OR char_length(note) <= 1000),
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (quote_id, revision),
  CHECK (transit_min <= transit_max)
);
CREATE TABLE IF NOT EXISTS multimodal.quote_line (
  quote_id     uuid NOT NULL,
  revision     integer NOT NULL,
  seq          smallint NOT NULL,
  charge_code  text NOT NULL,
  label        text CHECK (label IS NULL OR char_length(label) <= 120),
  payer        text NOT NULL CHECK (payer IN ('requester', 'other_side')),
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  qty          numeric(12, 3) NOT NULL CHECK (qty > 0),
  unit_price   numeric(16, 2) NOT NULL CHECK (unit_price >= 0),
  amount       numeric(18, 2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (quote_id, revision, seq),
  FOREIGN KEY (quote_id, revision) REFERENCES multimodal.quote_revision(quote_id, revision)
);

-- ---------------------------------------------------------------- 5. อัตราแลกเปลี่ยนที่ใช้เทียบ (ส่วนกลางกรอก พร้อมที่มาและเวลา) และกันคำสั่งซ้ำ
CREATE TABLE IF NOT EXISTS multimodal.fx_rate (
  fx_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  currency    text NOT NULL CHECK (currency ~ '^[A-Z]{3}$' AND currency <> 'THB'),
  thb         numeric(16, 6) NOT NULL CHECK (thb > 0),                            -- บาทต่อ 1 หน่วย
  source      text NOT NULL CHECK (char_length(source) BETWEEN 2 AND 160),
  as_of       timestamptz NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fx_rate_latest ON multimodal.fx_rate (currency, as_of DESC, created_at DESC);
CREATE TABLE IF NOT EXISTS multimodal.request_key (
  subject_type  text NOT NULL,
  subject_id    uuid NOT NULL,
  key           text NOT NULL CHECK (char_length(key) BETWEEN 8 AND 128),
  body_hash     text NOT NULL,
  result_id     uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_type, subject_id, key)
);

-- ประวัติและฉบับราคาแก้หรือลบไม่ได้
CREATE OR REPLACE FUNCTION multimodal.keep_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'แก้หรือลบประวัติไม่ได้ (%)', TG_TABLE_NAME; END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['shipment_event', 'forwarder_event', 'quote_revision', 'quote_line', 'fx_rate'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS keep_history ON multimodal.%I', t);
    EXECUTE format('CREATE TRIGGER keep_history BEFORE UPDATE OR DELETE ON multimodal.%I FOR EACH ROW EXECUTE FUNCTION multimodal.keep_history()', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA multimodal TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA multimodal TO agrolink_app;
GRANT DELETE ON multimodal.cargo_item TO agrolink_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA multimodal TO agrolink_app;

SELECT 'พร้อมใช้: ขนส่งหลายรูปแบบ ช่วง 1' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'multimodal') AS new_tables,
       (SELECT is_open FROM multimodal.setting) AS is_open, (SELECT count(*) FROM multimodal.lane) AS lanes, (SELECT count(*) FROM multimodal.forwarder) AS forwarders;
