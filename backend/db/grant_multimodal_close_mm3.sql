-- ขนส่งหลายรูปแบบ ช่วง 3: ติดตามทุกช่วง อุณหภูมิ เคลม บัญชีของงาน ค่าบริการ AgroLink และปิดงาน (Global Multimodal Logistics SDS v1.0 · AT05 AT07 AT08 AT09)
-- รันหลัง grant_multimodal_work_mm2.sql · รันซ้ำได้ · ตารางใหม่อยู่ใน schema multimodal · ตารางเดิมเพิ่มเฉพาะประเภทรายได้ multimodal_fee ในรายการที่อนุญาต
-- ค่าบริการเริ่มที่ไม่เก็บ จนฝ่ายการเงินตั้งอัตราเอง · AgroLink ไม่รับหรือถือค่าขนส่ง (บัญชีของงานเป็นบันทึกที่สองฝ่ายยืนยันกัน)
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('multimodal.change') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_multimodal_work_mm2.sql ก่อน'; END IF;
  IF to_regclass('provincial.fee_split') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_multi_ceo_mc1.sql ก่อน'; END IF;
END $$;

ALTER TABLE multimodal.setting ADD COLUMN IF NOT EXISTS temp_gap_hours integer NOT NULL DEFAULT 6 CHECK (temp_gap_hours BETWEEN 1 AND 72);   -- ไม่มีค่าอุณหภูมินานเท่านี้ = ข้อมูลขาด
ALTER TABLE multimodal.setting ADD COLUMN IF NOT EXISTS close_days integer NOT NULL DEFAULT 7 CHECK (close_days BETWEEN 1 AND 60);           -- ส่งถึงแล้วกี่วัน Forwarder ปิดงานเองได้
ALTER TABLE multimodal.setting ADD COLUMN IF NOT EXISTS fee_due_days integer NOT NULL DEFAULT 7 CHECK (fee_due_days BETWEEN 1 AND 60);
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS eta timestamptz;             -- เวลาถึงล่าสุดที่แจ้งระหว่างติดตาม
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS eta_told_at timestamptz;     -- เวลาของเหตุการณ์ที่แจ้ง (เหตุการณ์เก่ากว่าไม่ทับ)
ALTER TABLE multimodal.shipment ADD COLUMN IF NOT EXISTS closed_at timestamptz;

-- ---------------------------------------------------------------- 1. เหตุการณ์ติดตาม: รหัสเดิมจากแหล่งเดิมรับครั้งเดียว
CREATE TABLE IF NOT EXISTS multimodal.track_event (
  event_id      bigserial PRIMARY KEY,
  shipment_id   uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  leg_id        uuid REFERENCES multimodal.leg(leg_id),
  container_id  uuid REFERENCES multimodal.container(container_id),
  code          text NOT NULL CHECK (code ~ '^[a-z_]{3,30}$'),
  source_kind   text NOT NULL CHECK (source_kind IN ('manual', 'csv', 'api')),
  source        text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 120),
  external_id   text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 160),
  event_time    timestamptz NOT NULL,                                            -- เวลาเกิดเหตุ
  received_at   timestamptz NOT NULL DEFAULT clock_timestamp(),                   -- เวลาที่ระบบได้รับ
  place         text CHECK (place IS NULL OR char_length(place) <= 160),
  eta           timestamptz,
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  effect        text NOT NULL CHECK (effect IN ('applied', 'recorded', 'late', 'blocked')),   -- เปลี่ยนสถานะ / บันทึกอย่างเดียว / มาช้ากว่าสถานะปัจจุบัน / ยังไม่ครบเงื่อนไข
  effect_note   text,
  created_by    text NOT NULL,
  UNIQUE (shipment_id, source, external_id)
);
CREATE INDEX IF NOT EXISTS track_event_list ON multimodal.track_event (shipment_id, event_time DESC);

-- ---------------------------------------------------------------- 2. อุณหภูมิ และรายการเฝ้าระวัง
CREATE TABLE IF NOT EXISTS multimodal.temp_reading (
  reading_id    bigserial PRIMARY KEY,
  shipment_id   uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  container_id  uuid REFERENCES multimodal.container(container_id),
  at            timestamptz NOT NULL,
  temp_c        numeric(5, 2) NOT NULL CHECK (temp_c BETWEEN -60 AND 80),
  source_kind   text NOT NULL CHECK (source_kind IN ('manual', 'csv', 'api')),
  source        text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 120),
  created_by    text NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS temp_reading_once ON multimodal.temp_reading (shipment_id, COALESCE(container_id, '00000000-0000-0000-0000-000000000000'::uuid), source, at);
CREATE TABLE IF NOT EXISTS multimodal.watch (
  watch_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id   uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  container_id  uuid REFERENCES multimodal.container(container_id),
  leg_id        uuid REFERENCES multimodal.leg(leg_id),
  kind          text NOT NULL CHECK (kind IN ('temp_out', 'temp_gap', 'late')),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb,
  opened_at     timestamptz NOT NULL,
  closed_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS watch_one_open ON multimodal.watch (shipment_id, kind, COALESCE(container_id, leg_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE closed_at IS NULL;

-- ---------------------------------------------------------------- 3. เคลม: ระบุช่วงและผู้รับผิดชอบ · ไม่หักเงินเอง
CREATE SEQUENCE IF NOT EXISTS multimodal.claim_seq;
CREATE TABLE IF NOT EXISTS multimodal.claim (
  claim_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no      text NOT NULL UNIQUE DEFAULT 'MC-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('multimodal.claim_seq')::text, 5, '0'),
  shipment_id   uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  leg_id        uuid REFERENCES multimodal.leg(leg_id),
  container_id  uuid REFERENCES multimodal.container(container_id),
  asked_by      text NOT NULL CHECK (asked_by IN ('forwarder', 'requester')),
  kind          text NOT NULL CHECK (kind IN ('damage', 'shortage', 'temperature', 'late', 'container_charge', 'other')),
  blamed        text NOT NULL CHECK (blamed IN ('forwarder', 'requester', 'carrier', 'terminal', 'unclear')),   -- ผู้รับผิดชอบตามที่ผู้เคลมแจ้ง
  detail        text NOT NULL CHECK (char_length(detail) BETWEEN 5 AND 1000),
  happened_at   timestamptz,
  currency      text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount        numeric(18, 2) NOT NULL CHECK (amount >= 0),
  facts         jsonb NOT NULL DEFAULT '{}'::jsonb,                               -- ข้อมูลในระบบ ณ วันที่แจ้ง
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'offered', 'rejected', 'escalated', 'agreed', 'ruled', 'withdrawn')),
  offer         numeric(18, 2) CHECK (offer >= 0),
  answer        text CHECK (answer IS NULL OR char_length(answer) <= 1000),
  settled       numeric(18, 2) CHECK (settled >= 0),                             -- ยอดที่ตกลงหรือชี้ขาด
  ruled_against text CHECK (ruled_against IN ('forwarder', 'requester', 'carrier', 'terminal', 'unclear')),
  decided_by    text,
  decided_at    timestamptz,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('agreed', 'ruled')) = (settled IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS claim_list ON multimodal.claim (shipment_id, created_at);
ALTER TABLE multimodal.shipment_file ADD COLUMN IF NOT EXISTS claim_id uuid REFERENCES multimodal.claim(claim_id);
ALTER TABLE multimodal.shipment_file DROP CONSTRAINT IF EXISTS shipment_file_kind_check;
ALTER TABLE multimodal.shipment_file ADD CONSTRAINT shipment_file_kind_check CHECK (kind IN ('invoice', 'packing_list', 'product_spec', 'certificate', 'photo', 'other', 'booking_confirmation', 'bill_of_lading', 'delivery_order', 'customs_doc', 'vgm_doc', 'handover', 'container_return', 'claim_evidence', 'payment_slip'));

-- ---------------------------------------------------------------- 4. บัญชีของงาน: บวก = ผู้ว่าจ้างค้างจ่าย Forwarder · แก้ไม่ได้ ยกเลิกด้วยรายการกลับ
CREATE TABLE IF NOT EXISTS multimodal.payment (
  pay_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  kind         text NOT NULL CHECK (kind IN ('pay', 'refund')),                   -- ผู้ว่าจ้างจ่าย / Forwarder คืน
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount       numeric(18, 2) NOT NULL CHECK (amount > 0),
  paid_on      date NOT NULL,
  bank_ref     text NOT NULL CHECK (char_length(bank_ref) BETWEEN 3 AND 80),
  status       text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected', 'reversed')),
  note         text CHECK (note IS NULL OR char_length(note) <= 300),
  doc_id       uuid REFERENCES multimodal.shipment_file(doc_id),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  CHECK ((status = 'reported') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_ref_once ON multimodal.payment (shipment_id, kind, lower(bank_ref)) WHERE status IN ('reported', 'confirmed');
CREATE TABLE IF NOT EXISTS multimodal.ledger (
  entry_id     bigserial PRIMARY KEY,
  shipment_id  uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  key          text NOT NULL,                                                    -- ที่มาหนึ่งรายการลงบัญชีได้ครั้งเดียว
  kind         text NOT NULL CHECK (kind IN ('quote', 'change', 'claim', 'pay', 'refund', 'reverse', 'cancel_cost')),
  label        text NOT NULL,
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount       numeric(18, 2) NOT NULL CHECK (amount <> 0),
  reverses     text,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (shipment_id, key)
);

-- ---------------------------------------------------------------- 5. ค่าบริการ AgroLink: อัตราเป็นรุ่น ฝ่ายการเงินตั้ง · ผู้จ่าย = Forwarder
CREATE TABLE IF NOT EXISTS multimodal.fee_rate (
  rate_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode         text NOT NULL CHECK (mode IN ('road', 'rail', 'ocean', 'air')),    -- รูปแบบของช่วงหลัก
  fee_percent  numeric(5, 2) NOT NULL CHECK (fee_percent BETWEEN 0 AND 20),
  note         text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS fee_rate_latest ON multimodal.fee_rate (mode, created_at DESC);
CREATE SEQUENCE IF NOT EXISTS multimodal.fee_seq;
CREATE TABLE IF NOT EXISTS multimodal.fee_charge (
  charge_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no       text NOT NULL UNIQUE DEFAULT 'MMF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('multimodal.fee_seq')::text, 5, '0'),
  shipment_id     uuid NOT NULL REFERENCES multimodal.shipment(shipment_id),
  forwarder_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  mode            text NOT NULL,
  base_amount     numeric(18, 2) NOT NULL CHECK (base_amount > 0),                -- บาท ไม่รวมภาษีอากร และรถที่เสียค่าธรรมเนียมในระบบเรียกรถแล้ว
  fee_percent     numeric(5, 2) NOT NULL,
  fee_amount      numeric(18, 2) NOT NULL CHECK (fee_amount > 0),
  detail          jsonb NOT NULL,                                                -- วิธีคิดและอัตราแลกเปลี่ยนที่ใช้
  status          text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived', 'reversed')),
  due_date        date NOT NULL,
  paid_on         date,
  bank_ref        text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  reported_at     timestamptz,
  decided_by      text,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  credit_amount   numeric(18, 2) CHECK (credit_amount IS NULL OR credit_amount > 0),   -- เก็บแล้วต้องคืน Forwarder
  credit_ref      text,
  credited_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mm_fee_charge_one ON multimodal.fee_charge (shipment_id);
CREATE INDEX IF NOT EXISTS mm_fee_charge_org ON multimodal.fee_charge (forwarder_org_id, status);

-- ---------------------------------------------------------------- 6. ประเภทรายได้ใหม่ในระบบแบ่งรายได้เดิม · ส่วนกลาง 35 CEO ฝั่งผู้ว่าจ้าง 35 CEO ฝั่ง Forwarder 20 กองทุน 5 + 5 (อนุมัติ 29 ธ.ค. 2569)
DO $$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('provincial.share_rule'::regclass, 'share_rule_revenue_type_check'), ('provincial.statement_line'::regclass, 'statement_line_revenue_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''multimodal_fee''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''multimodal_fee''::text, '));
    END IF;
  END LOOP;
END $$;
INSERT INTO provincial.share_rule (revenue_type, share_percent, effective_from, created_by, note)
SELECT 'multimodal_fee', 0, DATE '2020-01-01', 'migration', 'ใช้วิธีแบ่งแยกฝั่ง อัตรานี้ไม่ถูกใช้'
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_rule WHERE revenue_type = 'multimodal_fee' AND agent_org_id IS NULL);
INSERT INTO provincial.share_policy (revenue_type, version_no, mode, cap_percent, buyer_percent, seller_percent, reward_percent, marketing_percent, effective_from, created_by, note)
SELECT 'multimodal_fee', 1, 'legs', 100, 35, 20, 5, 5, DATE '2020-01-01', 'migration', 'ขนส่งหลายรูปแบบ: ผู้ซื้อ = ผู้ว่าจ้าง ผู้ขาย = Forwarder'
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_policy WHERE revenue_type = 'multimodal_fee');

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['track_event', 'temp_reading', 'ledger', 'fee_rate'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS keep_history ON multimodal.%I', t);
    EXECUTE format('CREATE TRIGGER keep_history BEFORE UPDATE OR DELETE ON multimodal.%I FOR EACH ROW EXECUTE FUNCTION multimodal.keep_history()', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON multimodal.track_event, multimodal.temp_reading, multimodal.ledger, multimodal.fee_rate TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON multimodal.watch, multimodal.claim, multimodal.payment, multimodal.fee_charge TO agrolink_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA multimodal TO agrolink_app;

SELECT 'พร้อมใช้: ขนส่งหลายรูปแบบ ช่วง 3' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'multimodal' AND tablename IN ('track_event', 'temp_reading', 'watch', 'claim', 'payment', 'ledger', 'fee_rate', 'fee_charge')) AS new_tables,
       (SELECT count(*) FROM multimodal.fee_rate) AS fee_rates, (SELECT buyer_percent || '/' || seller_percent || '/' || reward_percent || '/' || marketing_percent FROM provincial.share_policy WHERE revenue_type = 'multimodal_fee' AND active ORDER BY effective_from DESC LIMIT 1) AS split;
