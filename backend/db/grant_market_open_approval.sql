-- ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียวทุกครั้ง (2026-12-09)
-- รันหลัง grant_coop_plans_t1.sql · รันซ้ำได้
--
-- ครอบ 2 ช่องทางที่สหกรณ์เคยเปิดได้เองทันที:
--   1. rfq_auction    — พอร์ทัลสหกรณ์ "จัดซื้อ & ประมูล" › ประกาศ RFQ › 🏆 เปิดประมูล (e-Auction)
--                       ขอเปิด = บันทึกคำขอ (ระยะเวลาเปิดตลาด + รูปแบบราคา) · ทีมงานอนุมัติ = สร้างประมูลจริง เริ่มตอนอนุมัติ
--   2. sourcing_round — พอร์ทัลตลาดข้าว/วัตถุดิบ "ความต้องการซื้อ" (ข้าว อาหารสัตว์ ปุ๋ย ฯลฯ) ที่สหกรณ์เป็นผู้ซื้อ
--                       รอบเริ่มที่สถานะ pending_approval (ผู้ขายยังไม่เห็น) · อนุมัติ = เปิดรับข้อเสนอตามระยะเวลาที่ขอ
-- รวมออเดอร์หลายสหกรณ์ (group buy) ทีมงานเป็นผู้แปลงเป็นประมูลอยู่แล้ว ไม่เกี่ยวกับไฟล์นี้ · องค์กรที่ไม่ใช่สหกรณ์เปิดได้ตามเดิม
SET client_min_messages = warning;

ALTER TABLE procurement.sourcing_round DROP CONSTRAINT IF EXISTS sourcing_round_status_check;
ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_status_check
  CHECK (status IN ('pending_approval', 'pending_exporter', 'open', 'allocating', 'awaiting_mills', 'completed', 'cancelled'));

CREATE TABLE IF NOT EXISTS procurement.market_open_request (
  request_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind              text NOT NULL CHECK (kind IN ('rfq_auction', 'sourcing_round')),
  org_id            uuid NOT NULL REFERENCES identity.organization(org_id),
  rfq_id            uuid REFERENCES procurement.rfq(rfq_id) ON DELETE CASCADE,
  round_id          uuid REFERENCES procurement.sourcing_round(round_id),
  duration_minutes  integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 43200),   -- เปิดตลาดนานเท่าไรนับจากเวลาเริ่ม
  bid_visibility    text CHECK (bid_visibility IS NULL OR bid_visibility IN ('live', 'sealed')),
  requested_starts_at timestamptz,                                                  -- รอบที่ขอเริ่มล่วงหน้า (ถ้ายังไม่ถึงตอนอนุมัติ)
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decision_note     text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  decided_at        timestamptz,
  decided_by        text,
  auction_id        uuid REFERENCES procurement.auction(auction_id),
  opened_starts_at  timestamptz,
  opened_closes_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT market_open_request_kind_ref CHECK (
    (kind = 'rfq_auction' AND rfq_id IS NOT NULL AND round_id IS NULL AND bid_visibility IS NOT NULL)
    OR (kind = 'sourcing_round' AND round_id IS NOT NULL AND rfq_id IS NULL)),
  CONSTRAINT market_open_request_decided CHECK (status = 'pending' OR decided_at IS NOT NULL),
  CONSTRAINT market_open_request_reject_note CHECK (status <> 'rejected' OR decision_note IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS market_open_request_one_pending_rfq ON procurement.market_open_request (rfq_id) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS market_open_request_one_round ON procurement.market_open_request (round_id) WHERE round_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS market_open_request_status ON procurement.market_open_request (status, created_at);
CREATE INDEX IF NOT EXISTS market_open_request_org ON procurement.market_open_request (org_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON procurement.market_open_request TO agrolink_app;
