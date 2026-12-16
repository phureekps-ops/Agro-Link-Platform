-- ============================================================
-- แพ็กเกจพอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิต ฟรี / Pro / Max — 2026-12
--   ใช้กับองค์กรประเภท InputSupplier / SeafoodSupplier / MeatSupplier / ProduceSupplier (พอร์ทัลหลักคือ inputsupplier/)
--   องค์กรประเภทอื่นที่มีบทบาทผู้จำหน่ายเพิ่ม (สหกรณ์ กองทุน วิสาหกิจชุมชน โรงสี ฯลฯ) ไม่ถูกจำกัด
--   ผู้ขายขออัปเกรด (โอนนอกระบบ แจ้งเลขอ้างอิง) → ทีมงานอนุมัติ · ไม่มีแถว/หมดอายุ = ฟรี (ดูข้อมูลเดิมของแพ็กเกจที่เคยใช้ได้)
--   จำนวนสินค้าที่เปิดขายในแค็ตตาล็อกจำกัดตามแพ็กเกจ (product_limit · null = ไม่จำกัด)
--   ทดลองใช้: ผู้จำหน่ายที่ผ่าน KYB แล้วตอนรันสคริปต์นี้ได้ Max 90 วัน · ผู้จำหน่ายใหม่ได้ trial_tier ตาม trial_days เมื่อใช้พอร์ทัลครั้งแรก
-- รันหลัง grant_farmer_plans.sql · รันซ้ำได้
-- ============================================================
CREATE SCHEMA IF NOT EXISTS saas;
GRANT USAGE ON SCHEMA saas TO agrolink_app;

CREATE TABLE IF NOT EXISTS saas.supplier_plan_setting (
  id              smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  price_monthly   jsonb NOT NULL DEFAULT '{"free": 0, "pro": 0, "max": 0}'::jsonb,
  product_limit   jsonb NOT NULL DEFAULT '{"free": 20, "pro": 200, "max": null}'::jsonb,
  feature_tiers   jsonb NOT NULL DEFAULT '{}'::jsonb,
  payment_note    text CHECK (payment_note IS NULL OR char_length(payment_note) <= 1000),
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO saas.supplier_plan_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS saas.supplier_plan (
  org_id          uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  tier            text NOT NULL CHECK (tier IN ('free', 'pro', 'max')),
  expires_at      timestamptz,
  readonly_tier   text NOT NULL DEFAULT 'free' CHECK (readonly_tier IN ('free', 'pro', 'max')),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas.supplier_plan_history (
  history_id      bigserial PRIMARY KEY,
  org_id          uuid NOT NULL REFERENCES identity.organization(org_id),
  from_tier       text,
  to_tier         text NOT NULL,
  expires_at      timestamptz,
  reason          text CHECK (reason IS NULL OR char_length(reason) <= 500),
  changed_by      text NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_plan_history_org ON saas.supplier_plan_history (org_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS saas.supplier_plan_request (
  request_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES identity.organization(org_id),
  requested_tier  text NOT NULL CHECK (requested_tier IN ('pro', 'max')),
  months          integer NOT NULL CHECK (months BETWEEN 1 AND 36),
  amount          numeric(12,2) NOT NULL CHECK (amount >= 0),
  paid_on         date,
  bank_ref        text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  admin_note      text CHECK (admin_note IS NULL OR char_length(admin_note) <= 500),
  decided_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_plan_request_one_pending ON saas.supplier_plan_request (org_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS supplier_plan_request_status ON saas.supplier_plan_request (status, created_at);

ALTER TABLE saas.supplier_plan_setting ADD COLUMN IF NOT EXISTS trial_tier text NOT NULL DEFAULT 'max' CHECK (trial_tier IN ('free', 'pro', 'max'));
ALTER TABLE saas.supplier_plan_setting ADD COLUMN IF NOT EXISTS trial_days integer NOT NULL DEFAULT 90 CHECK (trial_days BETWEEN 0 AND 365);
ALTER TABLE saas.supplier_plan ADD COLUMN IF NOT EXISTS is_trial boolean NOT NULL DEFAULT false;

-- ผู้จำหน่ายเดิม (ผ่าน KYB แล้ว) ได้ทดลองใช้ Max 90 วัน — ไม่ให้การเสนอราคาในตลาดของสหกรณ์สะดุดเมื่อเปิดระบบแพ็กเกจ
WITH ins AS (
  INSERT INTO saas.supplier_plan (org_id, tier, expires_at, is_trial, note, updated_by)
  SELECT o.org_id, 'max', now() + interval '90 days', true, 'ทดลองใช้ Max 90 วัน (เปิดระบบแพ็กเกจ)', 'migration'
    FROM identity.organization o
   WHERE o.org_type IN ('InputSupplier', 'SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier') AND o.kyb_status = 'Verified'
  ON CONFLICT (org_id) DO NOTHING
  RETURNING org_id, expires_at)
INSERT INTO saas.supplier_plan_history (org_id, from_tier, to_tier, expires_at, reason, changed_by)
SELECT org_id, NULL, 'max', expires_at, 'ทดลองใช้ Max 90 วัน (เปิดระบบแพ็กเกจ)', 'migration' FROM ins;

GRANT SELECT, UPDATE ON saas.supplier_plan_setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON saas.supplier_plan, saas.supplier_plan_request TO agrolink_app;
GRANT SELECT, INSERT ON saas.supplier_plan_history TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE saas.supplier_plan_history_history_id_seq TO agrolink_app;
