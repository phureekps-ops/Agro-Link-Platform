-- ============================================================
-- แพ็กเกจพอร์ทัลเกษตรกร ฟรี / Pro / Max — 2026-12
--   เกษตรกรสมัครเอง: ขออัปเกรด (โอนเงินนอกระบบ แจ้งเลขอ้างอิง) → ทีมงานอนุมัติในหน้าแอดมิน
--   ไม่มีแถว = ฟรี · หมดอายุ = ฟรี แต่ยังดูข้อมูลเดิมของเมนูแพ็กเกจที่เคยใช้ได้ (readonly_tier)
--   การจัดเมนูเข้าแพ็กเกจ (feature_tiers) ทีมงานแก้ได้ — ค่าเริ่มต้นอยู่ใน backend/src/lib/farmerPlan.js
-- รันหลัง grant_coop_plans_t1.sql (ใช้ schema saas) · รันซ้ำได้
-- ============================================================
CREATE SCHEMA IF NOT EXISTS saas;
GRANT USAGE ON SCHEMA saas TO agrolink_app;

CREATE TABLE IF NOT EXISTS saas.farmer_plan_setting (
  id              smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  price_monthly   jsonb NOT NULL DEFAULT '{"free": 0, "pro": 0, "max": 0}'::jsonb,
  feature_tiers   jsonb NOT NULL DEFAULT '{}'::jsonb,          -- { feature: 'free'|'pro'|'max' } ทับค่าเริ่มต้นในโค้ด
  payment_note    text CHECK (payment_note IS NULL OR char_length(payment_note) <= 1000),
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO saas.farmer_plan_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS saas.farmer_plan (
  farmer_id       uuid PRIMARY KEY REFERENCES identity.farmer(farmer_id),
  tier            text NOT NULL CHECK (tier IN ('free', 'pro', 'max')),
  expires_at      timestamptz,                                 -- NULL = ไม่มีวันหมดอายุ
  readonly_tier   text NOT NULL DEFAULT 'free' CHECK (readonly_tier IN ('free', 'pro', 'max')),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas.farmer_plan_history (
  history_id      bigserial PRIMARY KEY,
  farmer_id       uuid NOT NULL REFERENCES identity.farmer(farmer_id),
  from_tier       text,
  to_tier         text NOT NULL,
  expires_at      timestamptz,
  reason          text CHECK (reason IS NULL OR char_length(reason) <= 500),
  changed_by      text NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS farmer_plan_history_farmer ON saas.farmer_plan_history (farmer_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS saas.farmer_plan_request (
  request_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farmer_id       uuid NOT NULL REFERENCES identity.farmer(farmer_id),
  requested_tier  text NOT NULL CHECK (requested_tier IN ('pro', 'max')),
  months          integer NOT NULL CHECK (months BETWEEN 1 AND 36),
  amount          numeric(12,2) NOT NULL CHECK (amount >= 0),     -- ราคา ณ วันขอ × จำนวนเดือน
  paid_on         date,
  bank_ref        text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  admin_note      text CHECK (admin_note IS NULL OR char_length(admin_note) <= 500),
  decided_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS farmer_plan_request_one_pending ON saas.farmer_plan_request (farmer_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS farmer_plan_request_status ON saas.farmer_plan_request (status, created_at);

GRANT SELECT, UPDATE ON saas.farmer_plan_setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON saas.farmer_plan, saas.farmer_plan_request TO agrolink_app;
GRANT SELECT, INSERT ON saas.farmer_plan_history TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE saas.farmer_plan_history_history_id_seq TO agrolink_app;
