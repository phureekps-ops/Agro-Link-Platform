-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 5 — ลิงก์แนะนำและแคมเปญ — 2026-12
--   1. province.abbr      อักษรย่อจังหวัด 3 ตัว ใช้ในรหัสที่อ่านออก เช่น MSK-COOP-001 KKN-TRAINING-001
--   2. invite             กลุ่มเป้าหมาย (kind) เป้าจำนวนผู้สมัคร (goal) · รหัสเดิม 8 ตัวที่แจกไปแล้วใช้ได้เหมือนเดิม
--   3. invite_visit       ผู้เข้าชมต่อวัน (นับ 1 ครั้งต่อเครื่องต่อวัน) — ไม่เก็บข้อมูลที่ระบุตัวผู้เข้าชม
--      invite_visit_guard กันยิงซ้ำจากที่เดียว: ค่าแฮชของ IP รายวัน ลบทิ้งใน 2 วัน
--   4. membership.v_invitee  สมาชิกมาจากลิงก์ใด (สมาชิกหนึ่งรายนับให้ลิงก์แรกลิงก์เดียว)
--   รหัสแนะนำใช้วัดผลงานเท่านั้น ไม่ใช้คิดส่วนแบ่ง (กติกาเดิม)
-- รันหลัง grant_national_member_m4.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.training') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m4.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. อักษรย่อจังหวัด
ALTER TABLE registry.province ADD COLUMN IF NOT EXISTS abbr text;
UPDATE registry.province p SET abbr = v.abbr FROM (VALUES
  ('TH-10', 'BKK'), ('TH-11', 'SPK'), ('TH-12', 'NBI'), ('TH-13', 'PTE'), ('TH-14', 'AYA'), ('TH-15', 'ATG'), ('TH-16', 'LRI'), ('TH-17', 'SBR'),
  ('TH-18', 'CNT'), ('TH-19', 'SRI'), ('TH-20', 'CBI'), ('TH-21', 'RYG'), ('TH-22', 'CTI'), ('TH-23', 'TRT'), ('TH-24', 'CCO'), ('TH-25', 'PRI'),
  ('TH-26', 'NYK'), ('TH-27', 'SKW'), ('TH-30', 'NMA'), ('TH-31', 'BRM'), ('TH-32', 'SRN'), ('TH-33', 'SSK'), ('TH-34', 'UBN'), ('TH-35', 'YST'),
  ('TH-36', 'CPM'), ('TH-37', 'ACR'), ('TH-38', 'BKN'), ('TH-39', 'NBP'), ('TH-40', 'KKN'), ('TH-41', 'UDN'), ('TH-42', 'LEI'), ('TH-43', 'NKI'),
  ('TH-44', 'MSK'), ('TH-45', 'RET'), ('TH-46', 'KSN'), ('TH-47', 'SNK'), ('TH-48', 'NPM'), ('TH-49', 'MDH'), ('TH-50', 'CMI'), ('TH-51', 'LPN'),
  ('TH-52', 'LPG'), ('TH-53', 'UTD'), ('TH-54', 'PRE'), ('TH-55', 'NAN'), ('TH-56', 'PYO'), ('TH-57', 'CRI'), ('TH-58', 'MSN'), ('TH-60', 'NSN'),
  ('TH-61', 'UTI'), ('TH-62', 'KPT'), ('TH-63', 'TAK'), ('TH-64', 'STI'), ('TH-65', 'PLK'), ('TH-66', 'PCT'), ('TH-67', 'PNB'), ('TH-70', 'RBR'),
  ('TH-71', 'KRI'), ('TH-72', 'SPB'), ('TH-73', 'NPT'), ('TH-74', 'SKN'), ('TH-75', 'SKM'), ('TH-76', 'PBI'), ('TH-77', 'PKN'), ('TH-80', 'NRT'),
  ('TH-81', 'KBI'), ('TH-82', 'PNA'), ('TH-83', 'PKT'), ('TH-84', 'SNI'), ('TH-85', 'RNG'), ('TH-86', 'CPN'), ('TH-90', 'SKA'), ('TH-91', 'STN'),
  ('TH-92', 'TRG'), ('TH-93', 'PLG'), ('TH-94', 'PTN'), ('TH-95', 'YLA'), ('TH-96', 'NWT')
) v(iso, abbr) WHERE p.iso_code = v.iso AND p.abbr IS DISTINCT FROM v.abbr;
CREATE UNIQUE INDEX IF NOT EXISTS province_abbr ON registry.province (abbr) WHERE abbr IS NOT NULL;

-- ---------------------------------------------------------------- 2. ลิงก์แนะนำ
ALTER TABLE provincial.invite DROP CONSTRAINT IF EXISTS invite_code_check;
ALTER TABLE provincial.invite ADD CONSTRAINT invite_code_check CHECK (code ~ '^[A-Z0-9]{6,12}$' OR code ~ '^[A-Z]{3}-[A-Z]{3,10}-[0-9]{3,5}$');
ALTER TABLE provincial.invite ADD COLUMN IF NOT EXISTS kind text CHECK (kind IS NULL OR kind ~ '^[A-Z]{3,10}$');   -- รายการกลุ่มเป้าหมายอยู่ใน lib/referral.js
ALTER TABLE provincial.invite ADD COLUMN IF NOT EXISTS goal integer CHECK (goal IS NULL OR goal BETWEEN 1 AND 1000000);

-- ---------------------------------------------------------------- 3. ผู้เข้าชม
CREATE TABLE IF NOT EXISTS provincial.invite_visit (
  invite_id  uuid NOT NULL REFERENCES provincial.invite(invite_id),
  day        date NOT NULL,
  visits     integer NOT NULL DEFAULT 0 CHECK (visits >= 0),
  PRIMARY KEY (invite_id, day)
);
CREATE TABLE IF NOT EXISTS provincial.invite_visit_guard (
  invite_id  uuid NOT NULL REFERENCES provincial.invite(invite_id),
  day        date NOT NULL,
  ip_hash    text NOT NULL,
  n          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (invite_id, day, ip_hash)
);

-- ---------------------------------------------------------------- 4. สมาชิกมาจากลิงก์ใด
-- หน้าสมัครใหม่ (registration) และฟอร์มเดิม (referral ของบัญชี) · เลขที่ถูกรวมเข้าเลขเดิมไม่นับ (เป็นสมาชิกอยู่ก่อนแล้ว)
CREATE OR REPLACE VIEW membership.v_invitee AS
SELECT DISTINCT ON (x.member_id) x.member_id, x.invite_id, x.joined_at
  FROM (SELECT r.member_id, r.invite_id, r.created_at AS joined_at FROM membership.registration r WHERE r.invite_id IS NOT NULL
        UNION ALL
        SELECT a.member_id, f.invite_id, f.created_at FROM provincial.referral f
          JOIN membership.member_account a ON a.subject_type = f.subject_type AND a.subject_id = f.subject_id AND a.relation = 'self' AND a.ended_at IS NULL) x
  JOIN membership.member m ON m.member_id = x.member_id AND m.status = 'active'
 ORDER BY x.member_id, x.joined_at, x.invite_id;

GRANT SELECT, INSERT, UPDATE ON provincial.invite_visit TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provincial.invite_visit_guard TO agrolink_app;
GRANT SELECT ON membership.v_invitee TO agrolink_app;

SELECT 'พร้อมใช้: ลิงก์แนะนำและแคมเปญ' AS result, (SELECT count(*) FROM registry.province WHERE abbr IS NOT NULL) AS provinces, (SELECT count(*) FROM provincial.invite) AS invites, (SELECT count(*) FROM membership.v_invitee) AS invitees;
