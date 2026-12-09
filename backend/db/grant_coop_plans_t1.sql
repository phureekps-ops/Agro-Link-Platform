-- ============================================================
-- แพ็กเกจพอร์ทัลสหกรณ์ T1 — ฟรี / Pro / Max · ล็อกเมนูตามแพ็กเกจ (หน้าจอ + หลังบ้าน) · โควตาเจ้าหน้าที่/ล็อต · ทดลองใช้ · คำขออัปเกรด — 2026-12
--   เมนูตามแพ็กเกจ (lib/coopPlan.js FEATURES):
--     ฟรี : ภาพรวม · รับซื้อ & ล็อต (โควตา/เดือน) · แค็ตตาล็อก · จัดซื้อ & ประมูล · รวมออเดอร์ · ภาครัฐ · สศก. · สินเชื่อออมทรัพย์ · เจ้าหน้าที่ 2 คน
--     Pro : + คลัง/ลานตาก · แปรรูป · ขนส่ง · ตรวจสอบย้อนกลับ & QR · Farmer 360° · การเงิน & เติมทุน · เจ้าหน้าที่ 5 คน · รับซื้อไม่จำกัด
--     Max : + ดาวเทียม · AI ติดตามแปลง · คาร์บอนเครดิต · เจ้าหน้าที่ 10 คน
--     โมดูลเสริมเห็ดฟาง: เปิดแยกจากแพ็กเกจ · โคนม: เฉพาะสหกรณ์โคนม (ไม่เกี่ยวกับแพ็กเกจ)
--   หมดอายุ/ลดแพ็กเกจ: ข้อมูลของเมนูที่เคยใช้ยังดูได้ (อ่านอย่างเดียว) · เพิ่ม/แก้ไม่ได้
--   สหกรณ์ใหม่: ทดลองใช้ Pro 30 วัน (สร้างอัตโนมัติเมื่อเข้าพอร์ทัลครั้งแรก)
--   สหกรณ์ที่มีอยู่ก่อนรันไฟล์นี้: Max ไม่มีวันหมดอายุ + โมดูลเห็ดฟาง (ไม่ให้ใช้งานเดิมหายทันที) — ทีมงานปรับรายสหกรณ์ภายหลัง
--   ราคา/โควตา/จำนวนวันทดลอง: ทีมงานตั้งในหน้าแอดมิน · การชำระค่าแพ็กเกจเกิดนอกระบบ ทีมงานเปิดแพ็กเกจหลังได้รับเงิน
-- รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS saas;
GRANT USAGE ON SCHEMA saas TO agrolink_app;

-- 1. ค่าตั้ง (แถวเดียว)
CREATE TABLE IF NOT EXISTS saas.plan_setting (
  id              smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  price_monthly   jsonb NOT NULL DEFAULT '{"free": 0, "pro": 0, "max": 0}'::jsonb,
  mushroom_price_monthly numeric(12,2) NOT NULL DEFAULT 0 CHECK (mushroom_price_monthly >= 0),
  staff_limit     jsonb NOT NULL DEFAULT '{"free": 2, "pro": 5, "max": 10}'::jsonb,
  free_lot_quota  integer NOT NULL DEFAULT 100 CHECK (free_lot_quota BETWEEN 0 AND 100000),
  trial_tier      text NOT NULL DEFAULT 'pro' CHECK (trial_tier IN ('free', 'pro', 'max')),
  trial_days      integer NOT NULL DEFAULT 30 CHECK (trial_days BETWEEN 0 AND 365),
  payment_note    text CHECK (payment_note IS NULL OR char_length(payment_note) <= 1000),
  seeded_at       timestamptz,                         -- ตั้งแพ็กเกจให้สหกรณ์เดิมแล้ว (ทำครั้งเดียว)
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO saas.plan_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 2. แพ็กเกจรายสหกรณ์
CREATE TABLE IF NOT EXISTS saas.coop_plan (
  org_id          uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  tier            text NOT NULL CHECK (tier IN ('free', 'pro', 'max')),
  expires_at      timestamptz,                        -- NULL = ไม่มีวันหมดอายุ
  is_trial        boolean NOT NULL DEFAULT false,
  readonly_tier   text NOT NULL DEFAULT 'free' CHECK (readonly_tier IN ('free', 'pro', 'max')), -- เมนูที่ยังดูข้อมูลเดิมได้หลังลดแพ็กเกจ
  mushroom_addon  boolean NOT NULL DEFAULT false,
  mushroom_expires_at timestamptz,
  mushroom_ever   boolean NOT NULL DEFAULT false,      -- เคยเปิดโมดูลเห็ดฟาง → ดูข้อมูลเดิมได้หลังปิด
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coop_plan_expires ON saas.coop_plan (expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS saas.coop_plan_history (
  history_id      bigserial PRIMARY KEY,
  org_id          uuid NOT NULL REFERENCES identity.organization(org_id),
  from_tier       text,
  to_tier         text NOT NULL,
  expires_at      timestamptz,
  is_trial        boolean NOT NULL DEFAULT false,
  mushroom_addon  boolean NOT NULL DEFAULT false,
  mushroom_expires_at timestamptz,
  reason          text CHECK (reason IS NULL OR char_length(reason) <= 500),
  changed_by      text NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coop_plan_history_org ON saas.coop_plan_history (org_id, changed_at DESC);

-- 3. คำขออัปเกรด/ต่ออายุจากสหกรณ์ (ทีมงานตรวจรับเงินนอกระบบแล้วเปิดให้)
CREATE TABLE IF NOT EXISTS saas.coop_plan_request (
  request_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES identity.organization(org_id),
  requested_tier  text NOT NULL CHECK (requested_tier IN ('free', 'pro', 'max')),
  months          integer NOT NULL CHECK (months BETWEEN 1 AND 36),
  mushroom_addon  boolean NOT NULL DEFAULT false,
  contact_name    text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_phone   text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  admin_note      text CHECK (admin_note IS NULL OR char_length(admin_note) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS coop_plan_request_pending ON saas.coop_plan_request (org_id) WHERE status = 'pending';

GRANT SELECT, UPDATE ON saas.plan_setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON saas.coop_plan TO agrolink_app;
GRANT SELECT, INSERT ON saas.coop_plan_history TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE saas.coop_plan_history_history_id_seq TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON saas.coop_plan_request TO agrolink_app;

-- 4. สหกรณ์ที่มีอยู่แล้ว: Max ไม่มีวันหมดอายุ + เห็ดฟาง — ทำครั้งเดียวตอนรันไฟล์นี้ครั้งแรก (รันซ้ำไม่ให้ Max กับสหกรณ์ใหม่ที่เกิดภายหลัง)
DO $$
BEGIN
  IF (SELECT seeded_at FROM saas.plan_setting WHERE id = 1) IS NULL THEN
    INSERT INTO saas.coop_plan (org_id, tier, expires_at, is_trial, readonly_tier, mushroom_addon, mushroom_ever, note, updated_by)
    SELECT r.org_id, 'max', NULL, false, 'max', true, true, 'สหกรณ์เดิมก่อนเริ่มใช้แพ็กเกจ — ทีมงานปรับภายหลัง', 'migration'
      FROM identity.organization_role r
     WHERE r.role_type = 'Cooperative' AND r.status = 'Verified'
    ON CONFLICT (org_id) DO NOTHING;
    INSERT INTO saas.coop_plan_history (org_id, from_tier, to_tier, mushroom_addon, reason, changed_by)
    SELECT p.org_id, NULL, 'max', true, p.note, 'migration' FROM saas.coop_plan p WHERE p.updated_by = 'migration';
    UPDATE saas.plan_setting SET seeded_at = now() WHERE id = 1;
  END IF;
END $$;
