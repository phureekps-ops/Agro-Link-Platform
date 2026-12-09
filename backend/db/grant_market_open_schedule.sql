-- ทีมงานผู้ตั้งตลาดกำหนดวัน-เวลาเปิด/ปิด และเลือกผู้ขายที่เข้าร่วมประมูลได้ (ต่อจาก grant_market_open_approval.sql) — 2026-12-09
-- รันหลัง grant_market_open_approval.sql · รันซ้ำได้
--   procurement.auction_invite        ผู้ขายที่ทีมงานเลือกให้เสนอราคาในประมูล RFQ (invite_only = true → ผู้อื่นไม่เห็น/เสนอไม่ได้)
--   procurement.auction.scheduled_by  ทีมงานกำหนดเวลาไว้ → ปิดตามเวลาที่ประกาศเท่านั้น (สหกรณ์ปิดก่อนไม่ได้ — ผู้ขายได้เวลาเท่ากัน)
--   procurement.sourcing_round.invite_only  ความต้องการซื้อที่ทีมงานจำกัดผู้ขาย (ใช้รายชื่อใน sourcing_round_invite ได้ทุกวิธีจัดซื้อ)
--   identity.organization.notify_email     อีเมลรับแจ้งเตือนขององค์กร (กรอกตอนสมัคร หรือหน้า "จัดการบทบาทธุรกิจ" · ว่าง = ไม่ส่ง)
--   procurement.market_notice              อีเมลแจ้งเปิดตลาดถึงผู้ซื้อ + ผู้ขายทุกราย (เชิญเฉพาะราย = ผู้ที่ถูกเชิญ · เปิดทั่วไป = ผู้ขายที่มีคุณสมบัติทุกราย)
--                                          ส่งทีละชุดทุก 1 นาทีเมื่อตั้ง SMTP_HOST (ชุดเดียวกับ WorkOS) · ตลาดปิดแล้วยังไม่ได้ส่ง = หมดอายุ
SET client_min_messages = warning;

ALTER TABLE procurement.auction ADD COLUMN IF NOT EXISTS invite_only boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.auction ADD COLUMN IF NOT EXISTS scheduled_by text;
CREATE TABLE IF NOT EXISTS procurement.auction_invite (
  auction_id  uuid NOT NULL REFERENCES procurement.auction(auction_id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  invited_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (auction_id, org_id)
);
CREATE INDEX IF NOT EXISTS auction_invite_org ON procurement.auction_invite (org_id);

ALTER TABLE procurement.sourcing_round ADD COLUMN IF NOT EXISTS invite_only boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.market_open_request ADD COLUMN IF NOT EXISTS invited_org_ids uuid[] NOT NULL DEFAULT '{}';

GRANT SELECT, INSERT, DELETE ON procurement.auction_invite TO agrolink_app;
GRANT DELETE ON procurement.sourcing_round_invite TO agrolink_app;

ALTER TABLE identity.organization ADD COLUMN IF NOT EXISTS notify_email text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organization_notify_email_check') THEN
    ALTER TABLE identity.organization ADD CONSTRAINT organization_notify_email_check
      CHECK (notify_email IS NULL OR (char_length(notify_email) <= 254 AND notify_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS procurement.market_notice (
  notice_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id   uuid NOT NULL REFERENCES procurement.market_open_request(request_id),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  recipient    text NOT NULL CHECK (recipient IN ('buyer', 'seller')),
  email        text,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'expired', 'no_email')),
  attempts     integer NOT NULL DEFAULT 0,
  last_error   text,
  expires_at   timestamptz NOT NULL,
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, org_id)
);
CREATE INDEX IF NOT EXISTS market_notice_pending ON procurement.market_notice (created_at) WHERE status = 'pending';
GRANT SELECT, INSERT, UPDATE ON procurement.market_notice TO agrolink_app;
