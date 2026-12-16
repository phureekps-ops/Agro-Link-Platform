-- ============================================================
-- Rice Procurement SDS — R1 ศูนย์ต่อรอง (Negotiation Center) — 2026-12 : ต่อจาก grant_rice_procurement_phase3.sql
--   ผู้ซื้อ (หรือหยงของรอบ) กับผู้ขายแต่ละรายต่อรองข้อเสนอหลังปิดรับข้อเสนอ (รอบสถานะ allocating) ก่อนผู้ซื้อยืนยันผลจัดสรร
--   เรื่องที่ต่อรองได้: ราคาต่อหน่วย · ปริมาณ (สูงสุดที่ขาย) · ช่วงส่งมอบ · บรรจุภัณฑ์ · เงื่อนไขขนส่ง · ข้อกำหนดคุณภาพที่ตกลง
--   หลักการ (SDS Step 4 + Screen 09):
--     · ทุกรายการเก็บผู้บันทึก เวลา ค่าเดิม และค่าที่เสนอ — แก้/ลบย้อนหลังไม่ได้ (ไม่มีสิทธิ์ UPDATE ข้อความ/ค่าที่เสนอ)
--     · ข้อเสนอเปลี่ยนเงื่อนไขมีผลเมื่ออีกฝ่าย "ยอมรับ" เท่านั้น · ข้อเสนอค้างได้ครั้งละ 1 รายการต่อข้อเสนอขาย
--     · โต้กลับ = ปิดข้อเสนอเดิม (countered) แล้วเปิดข้อเสนอใหม่ของอีกฝ่าย
--     · รอบออกจากขั้นจัดสรรแล้ว ข้อเสนอที่ค้าง = หมดอายุ (expired) · การแก้หลังออกใบสั่งซื้อทำผ่านการแก้ไขใบสั่งซื้อ (R2)
--   ยอมรับแล้ว: ราคา/ปริมาณแก้ที่ข้อเสนอขาย (sourcing_offer) + ผลจัดสรรที่ยังเป็นข้อเสนอของรายนั้น · เงื่อนไขอื่นเก็บใน negotiated_terms
-- รันหลัง grant_rice_procurement_phase3.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS negotiated_terms jsonb NOT NULL DEFAULT '{}'::jsonb;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_offer_negotiated_terms_check') THEN
    ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_negotiated_terms_check CHECK (jsonb_typeof(negotiated_terms) = 'object');
  END IF;
END $$;

-- ไฟล์แนบในการต่อรอง
ALTER TABLE procurement.rice_attachment DROP CONSTRAINT IF EXISTS rice_attachment_kind_check;
ALTER TABLE procurement.rice_attachment ADD CONSTRAINT rice_attachment_kind_check
  CHECK (kind IN ('weigh_photo', 'loading_photo', 'pod_photo', 'quality_photo', 'lab_report', 'disbursement_evidence', 'payment_slip',
                  'negotiation_doc'));

CREATE TABLE IF NOT EXISTS procurement.offer_negotiation (
  entry_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id          uuid NOT NULL REFERENCES procurement.sourcing_offer(offer_id),
  round_id          uuid NOT NULL REFERENCES procurement.sourcing_round(round_id),
  author_org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  author_side       text NOT NULL CHECK (author_side IN ('buyer', 'supplier')),
  author_member_id  uuid,
  author_label      text CHECK (author_label IS NULL OR char_length(author_label) <= 200),
  kind              text NOT NULL CHECK (kind IN ('message', 'proposal')),
  message           text CHECK (message IS NULL OR char_length(message) <= 2000),
  proposed          jsonb,
  previous          jsonb,
  status            text,
  reply_to          uuid REFERENCES procurement.offer_negotiation(entry_id),
  responded_org_id  uuid REFERENCES identity.organization(org_id),
  responded_label   text CHECK (responded_label IS NULL OR char_length(responded_label) <= 200),
  responded_at      timestamptz,
  response_note     text CHECK (response_note IS NULL OR char_length(response_note) <= 1000),
  file_ids          uuid[] NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offer_negotiation_kind_shape CHECK (
    (kind = 'message' AND proposed IS NULL AND status IS NULL AND message IS NOT NULL)
    OR (kind = 'proposal' AND jsonb_typeof(proposed) = 'object' AND jsonb_typeof(previous) = 'object'
        AND status IN ('pending', 'accepted', 'rejected', 'countered', 'withdrawn', 'expired'))
  ),
  CONSTRAINT offer_negotiation_files CHECK (cardinality(file_ids) <= 5)
);
-- ข้อเสนอเปลี่ยนเงื่อนไขค้างได้ครั้งละ 1 รายการต่อข้อเสนอขาย
CREATE UNIQUE INDEX IF NOT EXISTS offer_negotiation_one_pending ON procurement.offer_negotiation (offer_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS offer_negotiation_offer_idx ON procurement.offer_negotiation (offer_id, created_at);
CREATE INDEX IF NOT EXISTS offer_negotiation_round_idx ON procurement.offer_negotiation (round_id, created_at);

-- สิทธิ์: เพิ่มรายการ + เปลี่ยนเฉพาะสถานะ/การตอบของข้อเสนอ (ข้อความและค่าที่เสนอแก้ไม่ได้)
GRANT SELECT, INSERT ON procurement.offer_negotiation TO agrolink_app;
GRANT UPDATE (status, responded_org_id, responded_label, responded_at, response_note) ON procurement.offer_negotiation TO agrolink_app;
