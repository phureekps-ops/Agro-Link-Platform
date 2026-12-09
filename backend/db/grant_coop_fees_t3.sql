-- แพ็กเกจพอร์ทัลสหกรณ์ T3 — ค่าธรรมเนียมการขายข้าวของสหกรณ์ (ตามแพ็กเกจ) + ส่วนแบ่งรายได้คาร์บอนเครดิต (แพ็กเกจ Max)
-- รันหลัง grant_coop_plans_t1.sql · รันซ้ำได้
--
-- 1. ค่าธรรมเนียมการขายข้าว: สหกรณ์ (ผู้ขาย) ออกใบแจ้งหนี้ค่าข้าวสาร/ข้าวเปลือกในตลาดรวบรวม (procurement.rice_invoice kind='rice')
--    เมื่อใบแจ้งหนี้ "ชำระครบ" → ยอดค่าธรรมเนียม = ยอดใบแจ้งหนี้ (net_amount) × อัตราตามแพ็กเกจที่มีผลของสหกรณ์ ณ ตอนนั้น
--    อัตราตั้งโดยทีมงานแยก ฟรี / Pro / Max (เริ่มต้น 0 ทั้งหมด = ไม่เก็บ) · ชำระนอกระบบ → แจ้งโอน → ทีมงานยืนยัน (ลำดับเดียวกับค่าธรรมเนียมอื่น)
--    เสนอขายในตลาดได้ทุกแพ็กเกจ (ไม่ล็อก) — ต่างกันที่อัตราค่าธรรมเนียม
-- 2. คาร์บอนเครดิต (แพ็กเกจ Max): ส่วนแบ่งรายได้ของ AgroLink จากยอดขายเครดิตของสหกรณ์ = % ที่ทีมงานตั้ง (แทนค่าที่สหกรณ์เคยกรอกเองรายโครงการ)
--    ใช้อัตรา ณ ตอนทีมงานจับคู่ผู้ซื้อ (บันทึกอัตราที่ใช้ไว้ในคำสั่งซื้อ) · สหกรณ์ที่ไม่ได้อยู่ Max จับคู่ไม่ได้
SET client_min_messages = warning;

ALTER TABLE saas.plan_setting
  ADD COLUMN IF NOT EXISTS rice_sale_fee_percent jsonb NOT NULL DEFAULT '{"free": 0, "pro": 0, "max": 0}'::jsonb,
  ADD COLUMN IF NOT EXISTS sale_fee_due_days integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS carbon_share_percent numeric(5,2) NOT NULL DEFAULT 10;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_setting_t3_check') THEN
    ALTER TABLE saas.plan_setting ADD CONSTRAINT plan_setting_t3_check CHECK (
      jsonb_typeof(rice_sale_fee_percent) = 'object'
      AND sale_fee_due_days BETWEEN 1 AND 90
      AND carbon_share_percent BETWEEN 0 AND 50);
  END IF;
END $$;

-- อัตราส่วนแบ่งคาร์บอนที่ใช้จริงตอนจับคู่ (ตรวจย้อนหลังได้)
ALTER TABLE carbon.marketplace_order ADD COLUMN IF NOT EXISTS platform_fee_pct numeric(5,2);

-- โครงการคาร์บอนของสหกรณ์ใช้อัตราที่ทีมงานตั้ง (ครั้งแรกเท่านั้นที่ปรับให้ตรง — หลังจากนั้นปรับตามเมื่อทีมงานบันทึกอัตรา)
UPDATE carbon.carbon_project p SET platform_fee_pct = s.carbon_share_percent, updated_at = now()
  FROM saas.plan_setting s
 WHERE s.id = 1 AND p.org_role_type = 'Cooperative' AND p.platform_fee_pct IS DISTINCT FROM s.carbon_share_percent;

CREATE SEQUENCE IF NOT EXISTS procurement.coop_sale_fee_seq;
CREATE TABLE IF NOT EXISTS procurement.coop_sale_fee_charge (
  charge_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no             text NOT NULL UNIQUE,
  invoice_id            uuid NOT NULL UNIQUE REFERENCES procurement.rice_invoice(invoice_id),
  coop_org_id           uuid NOT NULL REFERENCES identity.organization(org_id),
  tier                  text NOT NULL CHECK (tier IN ('free', 'pro', 'max')),
  base_amount           numeric(18,2) NOT NULL CHECK (base_amount > 0),
  fee_percent           numeric(5,2) NOT NULL CHECK (fee_percent > 0 AND fee_percent <= 20),
  fee_amount            numeric(18,2) NOT NULL CHECK (fee_amount >= 0),
  status                text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived')),
  settled_via           text CHECK (settled_via IS NULL OR settled_via IN ('transfer')),
  due_date              date NOT NULL,
  paid_on               date,
  bank_ref              text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 120),
  report_note           text CHECK (report_note IS NULL OR char_length(report_note) <= 500),
  reported_at           timestamptz,
  decided_at            timestamptz,
  decided_by_subject_id uuid,
  decision_note         text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coop_sale_fee_charge_coop ON procurement.coop_sale_fee_charge (coop_org_id, status);
CREATE INDEX IF NOT EXISTS coop_sale_fee_charge_status ON procurement.coop_sale_fee_charge (status, due_date);

GRANT SELECT, INSERT, UPDATE ON procurement.coop_sale_fee_charge TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE procurement.coop_sale_fee_seq TO agrolink_app;
