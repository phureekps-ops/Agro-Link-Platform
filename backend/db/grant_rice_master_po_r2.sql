-- ============================================================
-- Rice Procurement SDS — R2 ใบสั่งซื้อหลัก (Master PO) · การแก้ไขใบสั่งซื้อแบบมีเวอร์ชัน · การจองสต็อกมีวันหมดอายุ — 2026-12
-- ต่อจาก grant_rice_negotiation_n1.sql
--   1. master_po: ใบสั่งซื้อหลัก 1 ใบต่อรอบ (ความต้องการของผู้ซื้อ 1 รายการ) รวมใบสั่งซื้อรายผู้ขาย (purchase_order เดิม = รายการของใบหลัก)
--      เลข MPO-ปปปปดดวว-XXXXXX · สร้างอัตโนมัติเมื่อออกใบสั่งซื้อรายผู้ขายครบ (และย้อนหลังให้รอบเดิมเมื่อเปิดดู/งานตั้งเวลา)
--   2. master_po_version: สำเนาทั้งใบทุกเวอร์ชัน (v1 = ตอนออก · +1 ทุกครั้งที่อนุมัติการแก้ไข) — เพิ่มได้อย่างเดียว แก้/ลบไม่ได้
--   3. po_amendment: ขอแก้รายการของใบสั่งซื้อที่อนุมัติแล้ว (ปริมาณ ราคา ช่วงส่งมอบ บรรจุ ขนส่ง คุณภาพ หรือยกเลิกรายการ)
--      ฝ่ายหนึ่งเสนอพร้อมเหตุผล → อีกฝ่ายอนุมัติ/ไม่อนุมัติ (SDS: ผู้ขายแก้ใบสั่งซื้อที่ผู้ซื้ออนุมัติแล้วเองไม่ได้ · ไม่อนุมัติอัตโนมัติ)
--   4. การจองสต็อกของรายการ (sourcing_allocation): จองถึง reserved_until = วันสิ้นสุดส่งมอบที่ตกลง + 7 วัน
--      เลยกำหนดยังส่งไม่ครบ = ปล่อยยอดจองคืนสต็อกขายได้ (บันทึก release ในประวัติล็อต) · ขยายช่วงส่งมอบผ่านการแก้ไข = จองใหม่
-- รันหลัง grant_rice_negotiation_n1.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS agreed_terms jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS reserved_until date;
ALTER TABLE procurement.sourcing_allocation ADD COLUMN IF NOT EXISTS reservation_released_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_allocation_agreed_terms_check') THEN
    ALTER TABLE procurement.sourcing_allocation ADD CONSTRAINT sourcing_allocation_agreed_terms_check CHECK (jsonb_typeof(agreed_terms) = 'object');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS procurement.master_po (
  master_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  master_no     text NOT NULL UNIQUE,
  round_id      uuid NOT NULL UNIQUE REFERENCES procurement.sourcing_round(round_id),
  buyer_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS master_po_buyer_idx ON procurement.master_po (buyer_org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS procurement.master_po_version (
  master_id     uuid NOT NULL REFERENCES procurement.master_po(master_id),
  version       integer NOT NULL CHECK (version >= 1),
  snapshot      jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  change_note   text CHECK (change_note IS NULL OR char_length(change_note) <= 2000),
  amendment_id  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (master_id, version)
);

CREATE SEQUENCE IF NOT EXISTS procurement.po_amendment_seq;
CREATE TABLE IF NOT EXISTS procurement.po_amendment (
  amendment_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amendment_no     text NOT NULL UNIQUE,
  master_id        uuid NOT NULL REFERENCES procurement.master_po(master_id),
  allocation_id    uuid NOT NULL REFERENCES procurement.sourcing_allocation(allocation_id),
  proposer_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  proposer_side    text NOT NULL CHECK (proposer_side IN ('buyer', 'supplier')),
  proposer_label   text CHECK (proposer_label IS NULL OR char_length(proposer_label) <= 200),
  kind             text NOT NULL CHECK (kind IN ('change', 'cancel')),
  changes          jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'object'),
  previous         jsonb NOT NULL CHECK (jsonb_typeof(previous) = 'object'),
  reason           text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 1000),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn', 'void')),
  responded_org_id uuid REFERENCES identity.organization(org_id),
  responded_label  text CHECK (responded_label IS NULL OR char_length(responded_label) <= 200),
  responded_at     timestamptz,
  response_note    text CHECK (response_note IS NULL OR char_length(response_note) <= 1000),
  result_version   integer,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS po_amendment_one_pending ON procurement.po_amendment (allocation_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS po_amendment_master_idx ON procurement.po_amendment (master_id, created_at);

-- ไฟล์/ประวัติเพิ่มได้อย่างเดียว · การแก้ไขเปลี่ยนได้เฉพาะสถานะและการตอบ
GRANT USAGE, SELECT ON SEQUENCE procurement.po_amendment_seq TO agrolink_app;
GRANT SELECT, INSERT ON procurement.master_po TO agrolink_app;
GRANT UPDATE (version, status, updated_at) ON procurement.master_po TO agrolink_app;
GRANT SELECT, INSERT ON procurement.master_po_version TO agrolink_app;
GRANT SELECT, INSERT ON procurement.po_amendment TO agrolink_app;
GRANT UPDATE (status, responded_org_id, responded_label, responded_at, response_note, result_version) ON procurement.po_amendment TO agrolink_app;
