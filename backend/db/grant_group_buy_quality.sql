-- ============================================================
-- Collective Procurement ระยะ 2 (ส่วน A): ตรวจรับคุณภาพ + ปรับราคาตามสูตร — 2026-12
--   1. สูตรปรับราคาอยู่ในสเปกกลาง (แก้ไม่ได้เมื่อเปิดใช้ · รอบล็อกสเปกตอนแปลงเป็นประมูล = สูตรล็อกก่อนเสนอราคา)
--      parameters[].deduct_percent / reject_deviation + product_spec.price_adjustment (เกณฑ์ Class B/C, น้ำหนัก, เวลาตอบ)
--   2. ชั่ง/นับปริมาณต้นทาง (ผู้ขาย) และปลายทาง (ผู้ซื้อ) ต่อใบส่งสินค้า — เพิ่มรายการใหม่เมื่อแก้ ไม่เขียนทับ
--   3. ตัวอย่างพร้อมเลขซีล (อีกฝ่ายรับทราบเลขซีลได้) · ผลตรวจ (ผู้ซื้อ/ผู้ขาย/แล็บ) → Class A–D อัตโนมัติ
--   4. ข้อเสนอการตรวจรับต่อใบส่งสินค้า: ปริมาณที่จ่าย × ราคาหลังหัก
--      A → ยอมรับอัตโนมัติ · B/C → ผู้ขายยอมรับหรือขอเจรจา (ไม่ตอบภายในเวลา = ยอมรับ) · D → ต้องเจรจาก่อนปฏิเสธ
--   5. วางบิล: ใช้ยอดหลังตรวจรับ · รอบที่สเปกมีสูตรปรับราคา ต้องตรวจรับก่อนวางบิล
-- รันหลัง grant_seller_fee.sql · รันซ้ำได้
-- ============================================================

-- 1. สูตรระดับสเปก + ขยายตัวป้องกันการแก้สเปกที่เปิดใช้แล้ว
ALTER TABLE procurement.product_spec ADD COLUMN IF NOT EXISTS price_adjustment jsonb;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_spec_price_adjustment_check') THEN
    ALTER TABLE procurement.product_spec ADD CONSTRAINT product_spec_price_adjustment_check
      CHECK (price_adjustment IS NULL OR jsonb_typeof(price_adjustment) = 'object');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION procurement.product_spec_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.spec_code IS DISTINCT FROM OLD.spec_code OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.name IS DISTINCT FROM OLD.name OR NEW.category IS DISTINCT FROM OLD.category
    OR NEW.unit IS DISTINCT FROM OLD.unit OR NEW.pack_size IS DISTINCT FROM OLD.pack_size
    OR NEW.standard_reference IS DISTINCT FROM OLD.standard_reference
    OR NEW.description IS DISTINCT FROM OLD.description OR NEW.parameters IS DISTINCT FROM OLD.parameters
    OR NEW.price_adjustment IS DISTINCT FROM OLD.price_adjustment) THEN
    RAISE EXCEPTION 'spec_version_immutable' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'spec_retired' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'draft' THEN
    RAISE EXCEPTION 'spec_already_active' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 2. ชั่ง/นับปริมาณ
CREATE TABLE IF NOT EXISTS procurement.delivery_weighing (
  weighing_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_note_id    uuid NOT NULL REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  stage               text NOT NULL CHECK (stage IN ('origin', 'destination')),
  net_quantity        numeric(14,3) NOT NULL CHECK (net_quantity >= 0),
  method              text NOT NULL DEFAULT 'weighbridge' CHECK (method IN ('weighbridge', 'count', 'other')),
  ticket_no           text CHECK (ticket_no IS NULL OR char_length(ticket_no) <= 60),
  weighbridge         text CHECK (weighbridge IS NULL OR char_length(weighbridge) <= 120),
  evidence_url        text CHECK (evidence_url IS NULL OR evidence_url ~* '^https://'),
  note                text CHECK (note IS NULL OR char_length(note) <= 500),
  supersedes_id       uuid REFERENCES procurement.delivery_weighing(weighing_id),
  recorded_by_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  recorded_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delivery_weighing_note_idx ON procurement.delivery_weighing (delivery_note_id, stage, recorded_at DESC);

-- 3. ตัวอย่างพร้อมเลขซีล
CREATE TABLE IF NOT EXISTS procurement.quality_sample (
  sample_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_note_id    uuid NOT NULL REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  stage               text NOT NULL CHECK (stage IN ('origin', 'destination')),
  seal_no             text NOT NULL CHECK (char_length(seal_no) BETWEEN 2 AND 60),
  kept_by             text NOT NULL DEFAULT 'buyer' CHECK (kept_by IN ('buyer', 'seller', 'carrier', 'lab')),
  witness_name        text CHECK (witness_name IS NULL OR char_length(witness_name) <= 120),
  note                text CHECK (note IS NULL OR char_length(note) <= 500),
  taken_by_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  taken_at            timestamptz NOT NULL DEFAULT now(),
  acknowledged_by_org_id uuid REFERENCES identity.organization(org_id),
  acknowledged_at     timestamptz,
  CONSTRAINT quality_sample_seal_unique UNIQUE (delivery_note_id, seal_no)
);

-- 4. ผลตรวจ (เพิ่มใหม่ทุกครั้ง · ผลล่าสุดของผู้ซื้อ/แล็บใช้คำนวณ · ผลของผู้ขายใช้เทียบ)
CREATE TABLE IF NOT EXISTS procurement.quality_result (
  result_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_note_id    uuid NOT NULL REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  sample_id           uuid REFERENCES procurement.quality_sample(sample_id),
  tested_by           text NOT NULL CHECK (tested_by IN ('buyer', 'seller', 'lab')),
  lab_name            text CHECK (lab_name IS NULL OR char_length(lab_name) <= 200),
  report_url          text CHECK (report_url IS NULL OR report_url ~* '^https://'),
  measured_values     jsonb NOT NULL CHECK (jsonb_typeof(measured_values) = 'object'),
  quality_class       text CHECK (quality_class IS NULL OR quality_class IN ('A', 'B', 'C', 'D')),
  deduction_percent   numeric(7,4) NOT NULL DEFAULT 0,
  evaluation          jsonb NOT NULL DEFAULT '[]',
  note                text CHECK (note IS NULL OR char_length(note) <= 500),
  recorded_by_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  recorded_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quality_result_note_idx ON procurement.quality_result (delivery_note_id, recorded_at DESC);

-- 5. ข้อเสนอ/ผลการตรวจรับต่อใบส่งสินค้า (ยอมรับแล้วแก้ไม่ได้)
CREATE TABLE IF NOT EXISTS procurement.quality_settlement (
  delivery_note_id    uuid PRIMARY KEY REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  spec_id             uuid REFERENCES procurement.product_spec(spec_id),
  result_id           uuid REFERENCES procurement.quality_result(result_id),
  ordered_quantity    numeric(14,3) NOT NULL,
  origin_quantity     numeric(14,3),
  destination_quantity numeric(14,3),
  payable_quantity    numeric(14,3) NOT NULL,
  quantity_basis      text NOT NULL,
  unit_price          numeric(18,2) NOT NULL,
  quality_class       text CHECK (quality_class IS NULL OR quality_class IN ('A', 'B', 'C', 'D')),
  deduction_percent   numeric(7,4) NOT NULL DEFAULT 0,
  adjusted_unit_price numeric(18,2) NOT NULL,
  adjusted_amount     numeric(18,2) NOT NULL,
  status              text NOT NULL CHECK (status IN ('awaiting_seller', 'negotiation', 'accepted')),
  seller_response_due timestamptz,
  accepted_how        text CHECK (accepted_how IS NULL OR accepted_how IN ('auto', 'seller', 'deemed', 'buyer_waived')),
  dispute_note        text CHECK (dispute_note IS NULL OR char_length(dispute_note) <= 1000),
  proposed_at         timestamptz NOT NULL DEFAULT now(),
  accepted_at         timestamptz,
  revision            integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS quality_settlement_due_idx ON procurement.quality_settlement (status, seller_response_due);

CREATE OR REPLACE FUNCTION procurement.trg_quality_settlement_lock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'accepted' THEN
    RAISE EXCEPTION 'quality_settlement_locked: ผลการตรวจรับที่ยอมรับแล้วแก้ไม่ได้';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS quality_settlement_lock ON procurement.quality_settlement;
CREATE TRIGGER quality_settlement_lock BEFORE UPDATE OR DELETE ON procurement.quality_settlement
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_quality_settlement_lock();

GRANT SELECT, INSERT ON procurement.delivery_weighing TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.quality_sample TO agrolink_app;
GRANT SELECT, INSERT ON procurement.quality_result TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.quality_settlement TO agrolink_app;
