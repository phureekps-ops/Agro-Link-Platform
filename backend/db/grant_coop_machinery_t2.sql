-- ============================================================
-- แพ็กเกจพอร์ทัลสหกรณ์ T2 — เรียกใช้เครื่องจักรกลเกษตรสำหรับสมาชิกสหกรณ์ · ค่าธรรมเนียมการใช้บริการ 5% จากผู้ให้บริการ · แบ่ง 50% ให้สหกรณ์ — 2026-12
--   1. สหกรณ์ (ทุกแพ็กเกจ) จองบริการเครื่องจักรกล/ลานตากแทนสมาชิกได้ · สมาชิกที่จองเองผ่านพอร์ทัลเกษตรกรเลือกสหกรณ์ได้
--      (เป็นสมาชิกสหกรณ์เดียว = ผูกกับสหกรณ์นั้นอัตโนมัติ) — สมาชิกจ่ายค่าบริการตามที่ผู้ให้บริการประกาศ ไม่มีค่าใช้จ่ายเพิ่ม
--   2. ผู้ให้บริการบันทึก "ทำงานเสร็จ" พร้อมค่าบริการที่เก็บจริง → เกิดยอดค่าธรรมเนียม (ค่าเริ่มต้น 5%) ที่ผู้ให้บริการจ่าย AgroLink
--      ผู้ให้บริการแจ้งโอน → ทีมงานยืนยัน/ยกเว้น (ขั้นตอนเดียวกับค่าธรรมเนียมขนส่ง)
--   3. งานที่ผูกกับสหกรณ์: ส่วนแบ่งของสหกรณ์ (ค่าเริ่มต้น 50% ของค่าธรรมเนียม) สะสมไว้ → จ่ายได้เมื่อผู้ให้บริการชำระแล้ว →
--      ทีมงานโอนให้สหกรณ์และบันทึกเลขอ้างอิง (รวมหลายรายการในครั้งเดียว)
--   อัตรา/ส่วนแบ่ง/กำหนดชำระ: ทีมงานตั้งในหน้าแอดมิน — ล็อกอัตราไว้กับยอดแต่ละรายการตอนบันทึกงานเสร็จ
-- รันหลัง grant_coop_plans_t1.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;

-- 1. การจอง: ผูกสหกรณ์ · งานเสร็จ + ค่าบริการจริง
ALTER TABLE marketplace.machinery_booking
  ADD COLUMN IF NOT EXISTS coop_org_id uuid REFERENCES identity.organization(org_id),
  ADD COLUMN IF NOT EXISTS booked_by text NOT NULL DEFAULT 'farmer',
  ADD COLUMN IF NOT EXISTS coop_booked_by text,
  ADD COLUMN IF NOT EXISTS completed_amount numeric(18,2),
  ADD COLUMN IF NOT EXISTS completed_on date,
  ADD COLUMN IF NOT EXISTS completion_note text,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE marketplace.machinery_booking DROP CONSTRAINT IF EXISTS machinery_booking_status_check;
ALTER TABLE marketplace.machinery_booking ADD CONSTRAINT machinery_booking_status_check
  CHECK (status IN ('Requested', 'Accepted', 'Declined', 'Cancelled', 'Completed'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'machinery_booking_t2_check') THEN
    ALTER TABLE marketplace.machinery_booking ADD CONSTRAINT machinery_booking_t2_check CHECK (
      booked_by IN ('farmer', 'coop')
      AND (booked_by <> 'coop' OR coop_org_id IS NOT NULL)
      AND (coop_booked_by IS NULL OR char_length(coop_booked_by) <= 120)
      AND (completion_note IS NULL OR char_length(completion_note) <= 500)
      AND (status <> 'Completed' OR (completed_amount > 0 AND completed_on IS NOT NULL AND completed_at IS NOT NULL)));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_machinery_booking_coop ON marketplace.machinery_booking (coop_org_id, status) WHERE coop_org_id IS NOT NULL;

-- 2. ค่าตั้ง (แถวเดียว)
CREATE TABLE IF NOT EXISTS procurement.machinery_fee_setting (
  id                   smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  fee_percent          numeric(5,2) NOT NULL DEFAULT 5 CHECK (fee_percent BETWEEN 0 AND 20),
  coop_share_percent   numeric(5,2) NOT NULL DEFAULT 50 CHECK (coop_share_percent BETWEEN 0 AND 100),
  due_days             integer NOT NULL DEFAULT 15 CHECK (due_days BETWEEN 1 AND 90),
  payment_instructions text CHECK (payment_instructions IS NULL OR char_length(payment_instructions) <= 1000),
  updated_by           text,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO procurement.machinery_fee_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 3. ยอดค่าธรรมเนียมรายงาน (คอลัมน์สถานะ/การแจ้งโอน/การตัดสินเหมือน transport_fee_charge — ใช้ขั้นตอนยืนยันของทีมงานร่วมกัน)
CREATE TABLE IF NOT EXISTS procurement.coop_fee_payout (
  payout_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payout_no     text NOT NULL UNIQUE,
  coop_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  amount        numeric(18,2) NOT NULL CHECK (amount > 0),
  charges       integer NOT NULL CHECK (charges > 0),
  paid_on       date NOT NULL,
  bank_ref      text NOT NULL CHECK (char_length(bank_ref) BETWEEN 2 AND 120),
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coop_fee_payout_coop ON procurement.coop_fee_payout (coop_org_id, created_at DESC);

CREATE SEQUENCE IF NOT EXISTS procurement.machinery_fee_seq;
CREATE SEQUENCE IF NOT EXISTS procurement.coop_fee_payout_seq;
CREATE TABLE IF NOT EXISTS procurement.machinery_fee_charge (
  charge_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no             text NOT NULL UNIQUE,
  booking_id            uuid NOT NULL UNIQUE REFERENCES marketplace.machinery_booking(booking_id),
  provider_org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  base_amount           numeric(18,2) NOT NULL CHECK (base_amount > 0),
  fee_percent           numeric(5,2) NOT NULL CHECK (fee_percent > 0 AND fee_percent <= 20),
  fee_amount            numeric(18,2) NOT NULL CHECK (fee_amount >= 0),
  status                text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived')),
  settled_via           text CHECK (settled_via IS NULL OR settled_via IN ('transfer', 'ledger_auto')),
  due_date              date NOT NULL,
  paid_on               date,
  bank_ref              text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 120),
  evidence_url          text CHECK (evidence_url IS NULL OR evidence_url ~* '^https://'),
  report_note           text CHECK (report_note IS NULL OR char_length(report_note) <= 500),
  reported_at           timestamptz,
  decided_at            timestamptz,
  decided_by_subject_id uuid,
  decision_note         text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  -- ส่วนแบ่งของสหกรณ์ (ล็อกอัตราตอนสร้างยอด)
  coop_org_id           uuid REFERENCES identity.organization(org_id),
  coop_share_percent    numeric(5,2) CHECK (coop_share_percent IS NULL OR coop_share_percent BETWEEN 0 AND 100),
  coop_share_amount     numeric(18,2) NOT NULL DEFAULT 0 CHECK (coop_share_amount >= 0),
  coop_payout_id        uuid REFERENCES procurement.coop_fee_payout(payout_id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT machinery_fee_charge_share CHECK ((coop_org_id IS NULL) = (coop_share_percent IS NULL) AND coop_share_amount <= fee_amount)
);
CREATE INDEX IF NOT EXISTS machinery_fee_charge_provider ON procurement.machinery_fee_charge (provider_org_id, status);
CREATE INDEX IF NOT EXISTS machinery_fee_charge_status ON procurement.machinery_fee_charge (status, due_date);
CREATE INDEX IF NOT EXISTS machinery_fee_charge_coop ON procurement.machinery_fee_charge (coop_org_id, status) WHERE coop_org_id IS NOT NULL;

GRANT SELECT, UPDATE ON procurement.machinery_fee_setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.machinery_fee_charge TO agrolink_app;
GRANT SELECT, INSERT ON procurement.coop_fee_payout TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.machinery_fee_seq, procurement.coop_fee_payout_seq TO agrolink_app;
