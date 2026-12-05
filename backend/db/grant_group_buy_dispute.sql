-- ============================================================
-- Collective Procurement ระยะ 2 (ส่วน B): ข้อโต้แย้ง · แล็บอิสระ · คืนสินค้า · เคลม · คะแนนความเป็นธรรม — 2026-12
--   1. ห้องเจรจา (quality_dispute + quality_dispute_event) เปิดเองเมื่อผลการตรวจรับเป็น "เจรจา" (ผู้ขายขอเจรจา / Class D)
--      ข้อความ · ข้อเสนอราคา+ปริมาณ · ข้อเสนอคืนสินค้า · เสนอแล็บอิสระ → อีกฝ่ายยอมรับ/ปฏิเสธ
--      ยอมรับข้อเสนอ = ผลการตรวจรับสิ้นสุดตามที่ตกลง · กำหนดปิดเรื่อง 30 วัน เลยกำหนด = ส่งทีมงาน AgroLink ชี้ขาด
--   2. แล็บอิสระที่ทั้งสองฝ่ายตกลง: ผลของแล็บนั้นผูกพัน (คำนวณตามสูตรที่ล็อกไว้) · Class D จากแล็บ = เจรจาคืนสินค้า/ราคาต่อ
--   3. คืนสินค้า: จ่ายเฉพาะปริมาณที่เก็บไว้ (return_quantity บันทึกในผลการตรวจรับ)
--   4. เคลมหลังตรวจรับ (ภายใน 30 วัน): ผู้ขายตอบภายใน 7 วัน (ไม่ตอบ = ส่งทีมงาน) · ยอมรับเต็ม/บางส่วน/ปฏิเสธ → ผู้ซื้อส่งทีมงานได้
--      ชำระคืน/ลดหนี้นอกระบบ แล้วผู้ซื้อยืนยันปิดเคลม
--   5. คะแนนความเป็นธรรม: คำนวณจากข้อมูลเหล่านี้ (src/lib/groupBuyFairness.js) ไม่มีตารางเพิ่ม
-- รันหลัง grant_group_buy_quality.sql · รันซ้ำได้
-- ============================================================

-- ผลการตรวจรับ: วิธีสิ้นสุดเพิ่ม + ปริมาณที่คืน
ALTER TABLE procurement.quality_settlement ADD COLUMN IF NOT EXISTS return_quantity numeric(14,3) NOT NULL DEFAULT 0;
ALTER TABLE procurement.quality_settlement DROP CONSTRAINT IF EXISTS quality_settlement_accepted_how_check;
ALTER TABLE procurement.quality_settlement ADD CONSTRAINT quality_settlement_accepted_how_check CHECK (
  accepted_how IS NULL OR accepted_how IN ('auto', 'seller', 'deemed', 'buyer_waived', 'negotiated', 'lab_binding', 'returned', 'admin_decision'));

-- 1. ห้องเจรจา
CREATE TABLE IF NOT EXISTS procurement.quality_dispute (
  dispute_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_note_id    uuid NOT NULL UNIQUE REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  opened_by_side      text NOT NULL CHECK (opened_by_side IN ('buyer', 'seller', 'system')),
  reason              text CHECK (reason IS NULL OR char_length(reason) <= 1000),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'lab_pending', 'escalated', 'resolved')),
  due_at              timestamptz NOT NULL DEFAULT now() + interval '30 days',
  lab_name            text CHECK (lab_name IS NULL OR char_length(lab_name) <= 200),
  lab_contact         text CHECK (lab_contact IS NULL OR char_length(lab_contact) <= 300),
  lab_agreed_at       timestamptz,
  resolution          text CHECK (resolution IS NULL OR resolution IN
                        ('negotiated', 'lab', 'returned', 'seller_accepted', 'buyer_waived', 'admin_decision')),
  resolved_at         timestamptz,
  escalated_at        timestamptz,
  escalated_by        text CHECK (escalated_by IS NULL OR escalated_by IN ('buyer', 'seller', 'system')),
  admin_note          text CHECK (admin_note IS NULL OR char_length(admin_note) <= 1000),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quality_dispute_status_idx ON procurement.quality_dispute (status, due_at);

CREATE TABLE IF NOT EXISTS procurement.quality_dispute_event (
  event_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id          uuid NOT NULL REFERENCES procurement.quality_dispute(dispute_id),
  side                text NOT NULL CHECK (side IN ('buyer', 'seller', 'admin', 'system')),
  kind                text NOT NULL CHECK (kind IN ('message', 'price_proposal', 'return_proposal', 'lab_proposal', 'response',
                        'escalate', 'lab_result', 'admin_decision', 'resolved')),
  message             text CHECK (message IS NULL OR char_length(message) <= 1000),
  unit_price          numeric(18,2) CHECK (unit_price IS NULL OR unit_price >= 0),
  quantity            numeric(14,3) CHECK (quantity IS NULL OR quantity >= 0),
  return_quantity     numeric(14,3) CHECK (return_quantity IS NULL OR return_quantity >= 0),
  lab_name            text CHECK (lab_name IS NULL OR char_length(lab_name) <= 200),
  lab_contact         text CHECK (lab_contact IS NULL OR char_length(lab_contact) <= 300),
  proposal_status     text CHECK (proposal_status IS NULL OR proposal_status IN ('open', 'accepted', 'rejected', 'superseded')),
  responds_to         uuid REFERENCES procurement.quality_dispute_event(event_id),
  org_id              uuid REFERENCES identity.organization(org_id),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quality_dispute_event_idx ON procurement.quality_dispute_event (dispute_id, created_at);

-- 2. เคลมหลังตรวจรับ
CREATE TABLE IF NOT EXISTS procurement.quality_claim (
  claim_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no            text NOT NULL UNIQUE,
  delivery_note_id    uuid NOT NULL REFERENCES procurement.group_buy_delivery_note(delivery_note_id),
  buyer_org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  seller_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  claim_type          text NOT NULL CHECK (claim_type IN ('hidden_defect', 'shortage', 'damage', 'other')),
  reason              text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 1000),
  amount_requested    numeric(18,2) NOT NULL CHECK (amount_requested > 0),
  evidence_url        text CHECK (evidence_url IS NULL OR evidence_url ~* '^https://'),
  status              text NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'accepted', 'partially_accepted', 'rejected', 'escalated', 'decided', 'closed')),
  amount_agreed       numeric(18,2) CHECK (amount_agreed IS NULL OR amount_agreed >= 0),
  seller_note         text CHECK (seller_note IS NULL OR char_length(seller_note) <= 1000),
  admin_note          text CHECK (admin_note IS NULL OR char_length(admin_note) <= 1000),
  respond_due_at      timestamptz NOT NULL DEFAULT now() + interval '7 days',
  responded_at        timestamptz,
  escalated_at        timestamptz,
  decided_at          timestamptz,
  closed_at           timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quality_claim_note_idx ON procurement.quality_claim (delivery_note_id);
CREATE INDEX IF NOT EXISTS quality_claim_status_idx ON procurement.quality_claim (status, respond_due_at);
CREATE INDEX IF NOT EXISTS quality_claim_seller_idx ON procurement.quality_claim (seller_org_id);
-- เคลมที่ยังไม่ปิดได้ครั้งละ 1 รายการต่อใบส่งสินค้า
CREATE UNIQUE INDEX IF NOT EXISTS quality_claim_one_open ON procurement.quality_claim (delivery_note_id)
  WHERE status IN ('open', 'escalated');

GRANT SELECT, INSERT, UPDATE ON procurement.quality_dispute TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.quality_dispute_event TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.quality_claim TO agrolink_app;
