-- ============================================================
-- ระบบจัดซื้อวัตถุดิบอาหารสัตว์ ระยะ F3 (คุณภาพและการรับสินค้า) — 2026-12 : ใช้เที่ยวส่งมอบ/ใบแจ้งหนี้เดิมของข้าว
--   1. ผลตรวจคุณภาพรายเที่ยวตามข้อกำหนดของผู้ซื้อ (delivery_inspection) — ใช้ได้ทุกสินค้า:
--      ต้นทาง (ผู้ขาย: ผลตรวจก่อนส่ง/COA) · ปลายทาง (ผู้ซื้อ: ตรวจรับ) · รหัสตัวอย่าง · ล็อต/แบตช์ของผู้ขาย · ค่าที่ตรวจ ·
--      ผลเทียบข้อกำหนด (ระดับ A–D + % หักราคาตามสูตรที่ผู้ซื้อประกาศไว้ตั้งแต่เปิดความต้องการซื้อ) · ผู้ตรวจ · แล็บ · ไฟล์
--   2. การตัดสินรับสินค้า: รับเต็ม · รับแบบมีเงื่อนไข (หักราคา % — ผู้ขายต้องยอมรับก่อน) · ปฏิเสธ (สินค้าถูกปฏิเสธ รอผู้ขายรับคืน) · โต้แย้ง (เดิม)
--   3. ประวัติการตรวจและผู้อนุมัติทุกขั้น (delivery_quality_event — เพิ่มอย่างเดียว)
--   4. ใบแจ้งหนี้ค่าสินค้าหักคุณภาพรายเที่ยวอัตโนมัติ (quality_deduction_amount แยกจากส่วนหักอื่น)
-- รันหลัง grant_feed_procurement_f2.sql · รันซ้ำได้
-- ============================================================

-- 1. สถานะเที่ยวส่งมอบ: เพิ่ม rejected (ปฏิเสธคุณภาพ — ยอดนี้ไม่นับ และผู้ขายต้องรับคืน)
ALTER TABLE procurement.sourcing_delivery DROP CONSTRAINT IF EXISTS sourcing_delivery_status_check;
ALTER TABLE procurement.sourcing_delivery ADD CONSTRAINT sourcing_delivery_status_check
  CHECK (status IN ('recorded', 'confirmed', 'disputed', 'rejected'));
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS acceptance text;                         -- full / conditional (เมื่อ confirmed)
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS quality_deduction_percent numeric(7,4) NOT NULL DEFAULT 0;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS conditional_percent numeric(7,4);        -- ข้อเสนอหักราคาที่รอผู้ขายตอบ
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS conditional_note text;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS conditional_at timestamptz;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS reject_reason text;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS returned_at timestamptz;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS return_note text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_delivery_f3_check') THEN
    ALTER TABLE procurement.sourcing_delivery ADD CONSTRAINT sourcing_delivery_f3_check CHECK (
          (acceptance IS NULL OR acceptance IN ('full', 'conditional'))
      AND quality_deduction_percent >= 0 AND quality_deduction_percent < 100
      AND (conditional_percent IS NULL OR (conditional_percent > 0 AND conditional_percent < 100))
      AND (conditional_note IS NULL OR char_length(conditional_note) <= 500)
      AND (reject_reason IS NULL OR char_length(reject_reason) <= 500)
      AND (return_note IS NULL OR char_length(return_note) <= 500)
      AND (status <> 'rejected' OR (reject_reason IS NOT NULL AND rejected_at IS NOT NULL))
      AND (returned_at IS NULL OR status = 'rejected'));
  END IF;
END $$;
-- เที่ยวที่ยืนยันรับก่อน F3 = รับเต็ม
UPDATE procurement.sourcing_delivery SET acceptance = 'full' WHERE status = 'confirmed' AND acceptance IS NULL;

-- 2. ผลตรวจคุณภาพรายเที่ยว (เพิ่มอย่างเดียว ไม่แก้ไข — ตรวจซ้ำ = บันทึกใหม่)
CREATE TABLE IF NOT EXISTS procurement.delivery_inspection (
  inspection_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id       uuid NOT NULL REFERENCES procurement.sourcing_delivery(delivery_id),
  side              text NOT NULL CHECK (side IN ('origin', 'destination')),
  sample_id         text NOT NULL CHECK (char_length(sample_id) BETWEEN 1 AND 60),
  lot_ref           text CHECK (lot_ref IS NULL OR char_length(lot_ref) <= 80),
  measured          jsonb NOT NULL CHECK (jsonb_typeof(measured) = 'object'),
  evaluation        jsonb NOT NULL DEFAULT '[]'::jsonb,
  quality_class     text CHECK (quality_class IS NULL OR quality_class IN ('A', 'B', 'C', 'D')),
  deduction_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (deduction_percent >= 0 AND deduction_percent <= 100),
  suggestion        text NOT NULL CHECK (suggestion IN ('accept', 'conditional', 'reject', 'incomplete')),
  missing           text[] NOT NULL DEFAULT '{}',
  inspector_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  inspector_name    text NOT NULL CHECK (char_length(inspector_name) BETWEEN 2 AND 200),
  lab_name          text CHECK (lab_name IS NULL OR char_length(lab_name) <= 200),
  sampled_at        timestamptz,
  tested_at         timestamptz NOT NULL,
  note              text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delivery_inspection_delivery ON procurement.delivery_inspection (delivery_id, created_at);
CREATE TABLE IF NOT EXISTS procurement.delivery_inspection_file (
  inspection_id uuid NOT NULL REFERENCES procurement.delivery_inspection(inspection_id),
  file_id       uuid NOT NULL REFERENCES procurement.rice_attachment(file_id),
  PRIMARY KEY (inspection_id, file_id)
);

-- 3. ประวัติการตรวจ/อนุมัติ (เพิ่มอย่างเดียว)
CREATE TABLE IF NOT EXISTS procurement.delivery_quality_event (
  event_id      bigserial PRIMARY KEY,
  delivery_id   uuid NOT NULL REFERENCES procurement.sourcing_delivery(delivery_id),
  kind          text NOT NULL CHECK (kind IN ('inspection', 'accepted', 'conditional_proposed', 'conditional_accepted',
                                              'conditional_declined', 'rejected', 'disputed', 'returned')),
  actor_org_id  uuid REFERENCES identity.organization(org_id),
  actor_name    text CHECK (actor_name IS NULL OR char_length(actor_name) <= 200),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delivery_quality_event_delivery ON procurement.delivery_quality_event (delivery_id, event_id);

-- 4. ใบแจ้งหนี้: ส่วนหักคุณภาพรายเที่ยว (รวมอยู่ใน deduction_amount)
ALTER TABLE procurement.rice_invoice ADD COLUMN IF NOT EXISTS quality_deduction_amount numeric(18,2) NOT NULL DEFAULT 0;
ALTER TABLE procurement.rice_invoice_delivery ADD COLUMN IF NOT EXISTS quality_deduction numeric(18,2) NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rice_invoice_quality_deduction_check') THEN
    ALTER TABLE procurement.rice_invoice ADD CONSTRAINT rice_invoice_quality_deduction_check
      CHECK (quality_deduction_amount >= 0 AND quality_deduction_amount <= deduction_amount);
  END IF;
END $$;

GRANT SELECT, INSERT ON procurement.delivery_inspection TO agrolink_app;
GRANT SELECT, INSERT ON procurement.delivery_inspection_file TO agrolink_app;
GRANT SELECT, INSERT ON procurement.delivery_quality_event TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.delivery_quality_event_event_id_seq TO agrolink_app;
