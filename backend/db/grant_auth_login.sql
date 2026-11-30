-- AgroLink -- เข้าสู่ระบบจริง: OTP ทางมือถือ + LINE Login · บัญชีผู้ดูแลระบบรายบุคคลพร้อม MFA (TOTP) · เลขบัตรประชาชนแบบ HMAC
--
--   authn.login_identity   ช่องทางเข้าสู่ระบบที่ยืนยันแล้วของแต่ละบัญชี (เบอร์มือถือ E.164 หรือ LINE userId)
--                          เบอร์เดียวผูกได้หลายบัญชี (เช่น เป็นทั้งเกษตรกรและเจ้าหน้าที่สหกรณ์) → ผู้ใช้เลือกบัญชีตอนเข้า
--   authn.otp_challenge    รหัส OTP (เก็บ HMAC ของรหัส ไม่เก็บรหัสจริง) · หมดอายุ 5 นาที · ผิดได้ 5 ครั้ง
--   authn.legacy_claim     รหัส oidc|... เดิม: ใช้ได้เพื่อผูกเบอร์/LINE ครั้งแรกเท่านั้น แล้วถูกปลดระวาง (retired_at)
--   authn.recovery_code    รหัสกู้บัญชีใช้ครั้งเดียวที่ผู้ดูแลระบบออกให้ (หมดอายุ 24 ชม.)
--   authn.exchange_code    รหัสแลก session ครั้งเดียว 2 นาที (หลังกลับจาก LINE — ไม่ส่ง token ใน URL)
--   authn.platform_admin   ผู้ดูแลระบบรายบุคคล: รหัสผ่าน scrypt + TOTP (บังคับ) · ล็อก 15 นาทีหลังผิด 5 ครั้ง
--   authn.admin_action_log บันทึกการกระทำของผู้ดูแลระบบรายคน (แยกได้ว่าใครทำอะไร)
--   identity.*.national_id_hash_v  1 = SHA-256 เดิม · 2 = HMAC(pepper, SHA-256) — backend แปลงให้เองเมื่อตั้ง NATIONAL_ID_PEPPER
--                                  9 = พบคนเดียวกันลงทะเบียนซ้ำระหว่างแปลง (ให้ผู้ดูแลตรวจ)
--
-- รันซ้ำได้ · ไม่มีสิทธิ์ DELETE สำหรับ agrolink_app (ถอนช่องทางใช้ revoked_at)
-- ============================================================================
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS authn;
GRANT USAGE ON SCHEMA authn TO agrolink_app;

CREATE TABLE IF NOT EXISTS authn.login_identity (
  identity_id    uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  subject_type   text NOT NULL CHECK (subject_type IN ('farmer', 'organization', 'organization_member', 'government_officer')),
  subject_id     uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('phone', 'line')),
  value          text NOT NULL CHECK (
                   (kind = 'phone' AND value ~ '^\+[1-9][0-9]{7,14}$') OR (kind = 'line' AND value ~ '^U[0-9a-f]{32}$')),
  label          text CHECK (label IS NULL OR length(label) <= 80),
  verified_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_login_identity_active ON authn.login_identity (kind, value, subject_type, subject_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_login_identity_subject ON authn.login_identity (subject_type, subject_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS authn.otp_challenge (
  challenge_id   uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  phone          text NOT NULL,
  purpose        text NOT NULL CHECK (purpose IN ('login', 'bind')),
  code_hmac      text NOT NULL,
  bind_subject   text,
  attempts       int NOT NULL DEFAULT 0,
  expires_at     timestamptz NOT NULL,
  consumed_at    timestamptz,
  ip_hash        text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_otp_phone_time ON authn.otp_challenge (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_otp_ip_time ON authn.otp_challenge (ip_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS authn.legacy_claim (
  subject_type   text NOT NULL,
  subject_id     uuid NOT NULL,
  first_used_at  timestamptz NOT NULL DEFAULT now(),
  retired_at     timestamptz,
  PRIMARY KEY (subject_type, subject_id)
);

CREATE TABLE IF NOT EXISTS authn.recovery_code (
  code_hmac      text PRIMARY KEY,
  subject_type   text NOT NULL CHECK (subject_type IN ('farmer', 'organization', 'organization_member', 'government_officer')),
  subject_id     uuid NOT NULL,
  reason         text NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  issued_by      uuid NOT NULL,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS authn.exchange_code (
  code_hmac      text PRIMARY KEY,
  payload        jsonb NOT NULL,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

CREATE TABLE IF NOT EXISTS authn.platform_admin (
  admin_id         uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  email            text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  display_name     text NOT NULL CHECK (length(display_name) BETWEEN 2 AND 120),
  password_hash    text NOT NULL,
  totp_secret_enc  text,
  mfa_enabled_at   timestamptz,
  totp_last_step   bigint,
  active           boolean NOT NULL DEFAULT true,
  failed_count     int NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  last_login_at    timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE authn.platform_admin ADD COLUMN IF NOT EXISTS totp_last_step bigint;
CREATE UNIQUE INDEX IF NOT EXISTS uq_platform_admin_email ON authn.platform_admin (email);

CREATE TABLE IF NOT EXISTS authn.admin_action_log (
  log_id       bigserial PRIMARY KEY,
  admin_id     uuid,
  method       text NOT NULL,
  path         text NOT NULL,
  status       int,
  ip_hash      text,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_action_admin_time ON authn.admin_action_log (admin_id, at DESC);

-- เลขบัตรประชาชน: รุ่นของค่าแฮช
ALTER TABLE identity.farmer ADD COLUMN IF NOT EXISTS national_id_hash_v smallint NOT NULL DEFAULT 1;
ALTER TABLE identity.organization_member ADD COLUMN IF NOT EXISTS national_id_hash_v smallint NOT NULL DEFAULT 1;
ALTER TABLE identity.government_officer ADD COLUMN IF NOT EXISTS national_id_hash_v smallint NOT NULL DEFAULT 1;

GRANT SELECT, INSERT, UPDATE ON authn.login_identity, authn.otp_challenge, authn.legacy_claim, authn.recovery_code,
  authn.exchange_code, authn.platform_admin TO agrolink_app;
GRANT SELECT, INSERT ON authn.admin_action_log TO agrolink_app;
GRANT USAGE ON SEQUENCE authn.admin_action_log_log_id_seq TO agrolink_app;
GRANT UPDATE (national_id_hash, national_id_hash_v) ON identity.farmer, identity.organization_member, identity.government_officer TO agrolink_app;
