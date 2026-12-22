-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 2 — หน้าสมัครเดียว — 2026-12
--   ข้อตัดสินใจ (22 ธ.ค. 2569): สมัครด้วยชื่อ เบอร์ที่ผ่าน OTP จังหวัด และประเภทธุรกิจ · ขอเลขบัตร/เลขผู้เสียภาษีเมื่อเปิดบริการ
--     · จังหวัดหลักของสมาชิกเป็นผู้ดูแล รหัสแนะนำนับเป็นผลงานผู้ชวน
--
--   สมาชิกที่เพิ่งสมัคร = มีเลขสมาชิกและเบอร์ แต่ยังไม่มีบัญชีเกษตรกร/องค์กร (subject_type 'member' เข้าได้เฉพาะหน้าสมาชิก)
--   เปิดบริการ = สร้างบัญชีเกษตรกร/องค์กรผูกกับเลขเดิม แล้วเบอร์เดียวกันใช้เข้าสู่ระบบบัญชีนั้นต่อ
--
--   1. authn: subject_type 'member' · OTP วัตถุประสงค์ 'signup'
--   2. member: เบอร์ อีเมล ผู้ติดต่อ · ช่องทางสมัคร
--   3. registration      สมัครจากไหน ใครชวน ใครช่วยสมัคร (1 แถวต่อสมาชิก)
--   4. member_business   ประเภทธุรกิจ M01–M18 (เลือกได้หลายประเภท) · member_interest บริการที่สนใจ
--   5. create_member() · ensure_member() ผูกบัญชีใหม่กับเลขที่มีอยู่เมื่อเปิดบริการ
-- รันหลัง grant_national_member_m1.sql · รันซ้ำได้ (หลังไฟล์นี้ห้ามรัน m1 ซ้ำ — m1 จะหยุดเอง)
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.v_member') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. เข้าสู่ระบบ
ALTER TABLE authn.login_identity DROP CONSTRAINT IF EXISTS login_identity_subject_type_check;
ALTER TABLE authn.login_identity ADD CONSTRAINT login_identity_subject_type_check CHECK (subject_type IN ('farmer', 'organization', 'organization_member', 'government_officer', 'member'));
ALTER TABLE authn.otp_challenge DROP CONSTRAINT IF EXISTS otp_challenge_purpose_check;
ALTER TABLE authn.otp_challenge ADD CONSTRAINT otp_challenge_purpose_check CHECK (purpose IN ('login', 'bind', 'signup'));
CREATE INDEX IF NOT EXISTS idx_otp_signup_time ON authn.otp_challenge (created_at DESC) WHERE purpose = 'signup';

-- ---------------------------------------------------------------- 2. สมาชิก
ALTER TABLE membership.member ADD COLUMN IF NOT EXISTS phone text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE membership.member ADD COLUMN IF NOT EXISTS email text CHECK (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'));
ALTER TABLE membership.member ADD COLUMN IF NOT EXISTS contact_name text CHECK (contact_name IS NULL OR char_length(contact_name) BETWEEN 2 AND 120);
ALTER TABLE membership.member DROP CONSTRAINT IF EXISTS member_source_check;
ALTER TABLE membership.member ADD CONSTRAINT member_source_check CHECK (source IN ('legacy', 'web', 'main_web', 'provincial_web', 'referral', 'staff'));
ALTER TABLE membership.consent DROP CONSTRAINT IF EXISTS consent_channel_check;
ALTER TABLE membership.consent ADD CONSTRAINT consent_channel_check CHECK (channel IN ('member_page', 'merge', 'signup', 'assisted_signup'));
ALTER TABLE membership.event DROP CONSTRAINT IF EXISTS event_kind_check;
ALTER TABLE membership.event ADD CONSTRAINT event_kind_check CHECK (kind IN ('merged', 'merged_away', 'account_unlinked', 'restored', 'manage_linked', 'manage_ended', 'registered', 'activated'));

-- ---------------------------------------------------------------- 3. การสมัคร
CREATE TABLE IF NOT EXISTS membership.registration (
  member_id      uuid PRIMARY KEY REFERENCES membership.member(member_id),
  challenge_id   uuid NOT NULL UNIQUE,                       -- OTP ที่ใช้สมัคร: ยืนยันเบอร์ครั้งหนึ่งสมัครได้หนึ่งราย
  channel        text NOT NULL CHECK (channel IN ('main_web', 'provincial_web', 'referral', 'staff')),
  page_province  text,                                       -- หน้าเว็บจังหวัดที่กดสมัคร (TH-xx) อาจต่างจากจังหวัดหลักของสมาชิก
  invite_id      uuid REFERENCES provincial.invite(invite_id),
  assisted_by    text CHECK (assisted_by IS NULL OR channel = 'staff'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registration_staff CHECK (channel <> 'staff' OR (assisted_by IS NOT NULL AND invite_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS registration_invite ON membership.registration (invite_id) WHERE invite_id IS NOT NULL;

-- ---------------------------------------------------------------- 4. ประเภทธุรกิจและบริการที่สนใจ (รายการและการจับคู่กับพอร์ทัลอยู่ใน lib/memberCatalog.js)
CREATE TABLE IF NOT EXISTS membership.member_business (
  member_id    uuid NOT NULL REFERENCES membership.member(member_id),
  code         text NOT NULL CHECK (code ~ '^M(0[1-9]|1[0-8])$'),
  note         text CHECK (note IS NULL OR char_length(note) <= 120),    -- M18 อื่น ๆ: ระบุ
  created_at   timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz,
  PRIMARY KEY (member_id, code)
);
CREATE INDEX IF NOT EXISTS member_business_code ON membership.member_business (code) WHERE removed_at IS NULL;
CREATE TABLE IF NOT EXISTS membership.member_interest (
  member_id    uuid NOT NULL REFERENCES membership.member(member_id),
  code         text NOT NULL CHECK (code ~ '^[A-Z_]{3,30}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz,
  PRIMARY KEY (member_id, code)
);

-- ---------------------------------------------------------------- 5. ออกเลขให้ผู้สมัคร และผูกบัญชีใหม่กับเลขเดิม
CREATE OR REPLACE FUNCTION membership.create_member(p_type text, p_name text, p_region text, p_district text, p_source text, p_phone text, p_email text, p_contact text) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO membership.member (member_code, member_type, display_name, region_code, district_code, source, phone, email, contact_name)
  VALUES (membership.new_code(), p_type, p_name, p_region, p_district, p_source, p_phone, p_email, p_contact) RETURNING member_id
$$;

/**
 * สมาชิกของบัญชี — ยังไม่มีเลขก็ออกให้ (ทำซ้ำได้) · คืน NULL เมื่อไม่พบบัญชี
 * ตั้ง membership.attach = เลขสมาชิก (เฉพาะในธุรกรรมเปิดบริการ) → บัญชีใหม่ผูกกับสมาชิกนั้นแทนการออกเลขใหม่
 */
CREATE OR REPLACE FUNCTION membership.ensure_member(p_type text, p_id uuid, p_source text DEFAULT 'web') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v uuid; a record; att uuid := NULLIF(current_setting('membership.attach', true), '')::uuid;
BEGIN
  SELECT member_id INTO v FROM membership.member_account WHERE subject_type = p_type AND subject_id = p_id AND relation = 'self' AND ended_at IS NULL;
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF p_type = 'farmer' THEN
    SELECT 'individual' AS mtype, f.full_name AS name, f.region_code, f.district_code, f.created_at INTO a FROM identity.farmer f WHERE f.farmer_id = p_id;
  ELSIF p_type = 'organization' THEN
    SELECT membership.org_member_type(o.tax_id) AS mtype, o.org_name AS name, o.region_code, o.district_code, o.created_at INTO a FROM identity.organization o WHERE o.org_id = p_id;
  END IF;
  IF a IS NULL OR a.name IS NULL THEN RETURN NULL; END IF;
  IF att IS NOT NULL THEN
    -- ชื่อสมาชิกคงเดิม (ชื่อร้านไม่ทับชื่อคน) · บัญชีแรกเป็นบัญชีหลัก จังหวัดปรับตามบัญชีหลักหลังจากนี้
    UPDATE membership.member SET primary_type = COALESCE(primary_type, p_type), primary_id = COALESCE(primary_id, p_id), updated_at = now()
     WHERE member_id = att AND status = 'active' AND member_type = a.mtype RETURNING member_id INTO v;
    IF v IS NULL THEN RAISE EXCEPTION 'membership.attach: สมาชิก % รับบัญชีประเภทนี้ไม่ได้', att; END IF;
    INSERT INTO membership.member_account (member_id, subject_type, subject_id, relation, proof, linked_by) VALUES (v, p_type, p_id, 'self', 'own', 'activation');
    RETURN v;
  END IF;
  INSERT INTO membership.member (member_code, member_type, display_name, region_code, district_code, primary_type, primary_id, source, created_at)
    VALUES (membership.new_code(), a.mtype, COALESCE(NULLIF(left(btrim(a.name), 300), ''), '-'), a.region_code, a.district_code, p_type, p_id, p_source, a.created_at)
    ON CONFLICT (primary_type, primary_id) WHERE primary_id IS NOT NULL DO NOTHING RETURNING member_id INTO v;
  IF v IS NULL THEN   -- อีกคำขอออกเลขให้พร้อมกัน — ใช้เลขนั้น
    SELECT member_id INTO v FROM membership.member_account WHERE subject_type = p_type AND subject_id = p_id AND relation = 'self' AND ended_at IS NULL;
    RETURN v;
  END IF;
  INSERT INTO membership.member_account (member_id, subject_type, subject_id, relation, proof, linked_by, linked_at) VALUES (v, p_type, p_id, 'self', 'own', 'system', a.created_at);
  RETURN v;
END $$;

-- ชื่อสมาชิกบุคคลที่บัญชีหลักเป็นร้าน (สมัครผ่านหน้าใหม่) ไม่เปลี่ยนตามชื่อร้าน
CREATE OR REPLACE FUNCTION membership.on_account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t text := TG_ARGV[0]; j jsonb := to_jsonb(NEW); k uuid; nm text;
BEGIN
  k := (j ->> CASE t WHEN 'farmer' THEN 'farmer_id' ELSE 'org_id' END)::uuid;
  nm := COALESCE(NULLIF(left(btrim(j ->> CASE t WHEN 'farmer' THEN 'full_name' ELSE 'org_name' END), 300), ''), '-');
  IF TG_OP = 'INSERT' THEN
    PERFORM membership.ensure_member(t, k);
  ELSE
    UPDATE membership.member m SET display_name = x.nm, region_code = j ->> 'region_code', district_code = j ->> 'district_code', updated_at = now()
      FROM (SELECT mm.member_id, CASE WHEN t = 'organization' AND mm.member_type = 'individual' AND EXISTS (SELECT 1 FROM membership.registration r WHERE r.member_id = mm.member_id) THEN mm.display_name ELSE nm END AS nm
              FROM membership.member mm WHERE mm.primary_type = t AND mm.primary_id = k) x
     WHERE m.member_id = x.member_id AND (m.display_name, m.region_code, m.district_code) IS DISTINCT FROM (x.nm, j ->> 'region_code', j ->> 'district_code');
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- 6. มุมมองรวม (accounts = 0 คือสมัครแล้วยังไม่เปิดบริการ)
DROP VIEW IF EXISTS membership.v_member;
CREATE VIEW membership.v_member AS
SELECT m.*, p.province_name_th,
       x.accounts, x.open_accounts, x.org_types, x.has_farmer,
       CASE WHEN x.verified THEN 'verified'
            WHEN x.contact OR (x.accounts = 0 AND EXISTS (SELECT 1 FROM authn.login_identity li WHERE li.subject_type = 'member' AND li.subject_id = m.member_id AND li.revoked_at IS NULL)) THEN 'contact'
            ELSE 'none' END AS verification,
       (SELECT count(*)::int FROM membership.member_account g WHERE g.member_id = m.member_id AND g.relation = 'manages' AND g.ended_at IS NULL) AS managed,
       x.demo, x.is_agent
  FROM membership.member m
  LEFT JOIN registry.province p ON p.iso_code = m.region_code
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS accounts,
           count(*) FILTER (WHERE f.status IN ('pending_kyc', 'active', 'suspended') OR o.org_id IS NOT NULL)::int AS open_accounts,
           array_remove(array_agg(o.org_type ORDER BY o.created_at), NULL) AS org_types,
           COALESCE(bool_or(f.farmer_id IS NOT NULL), false) AS has_farmer,
           COALESCE(bool_or(f.status = 'active' OR o.kyb_status = 'Verified'), false) AS verified,
           COALESCE(bool_or(EXISTS (SELECT 1 FROM authn.login_identity li WHERE li.subject_type = a.subject_type AND li.subject_id = a.subject_id AND li.revoked_at IS NULL)), false) AS contact,
           COALESCE(bool_or(EXISTS (SELECT 1 FROM procurement.demo_organization d WHERE d.org_id = o.org_id)), false) AS demo,
           COALESCE(bool_or(o.org_type = 'ProvincialAgent'), false) AS is_agent
      FROM membership.member_account a
      LEFT JOIN identity.farmer f ON a.subject_type = 'farmer' AND f.farmer_id = a.subject_id
      LEFT JOIN identity.organization o ON a.subject_type = 'organization' AND o.org_id = a.subject_id
     WHERE a.member_id = m.member_id AND a.relation = 'self' AND a.ended_at IS NULL) x ON true;

-- ---------------------------------------------------------------- 7. สิทธิ์
REVOKE ALL ON FUNCTION membership.create_member(text, text, text, text, text, text, text, text), membership.ensure_member(text, uuid, text), membership.on_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION membership.create_member(text, text, text, text, text, text, text, text), membership.ensure_member(text, uuid, text) TO agrolink_app;
GRANT SELECT ON membership.v_member, membership.registration, membership.member_business, membership.member_interest TO agrolink_app;
GRANT INSERT ON membership.registration, membership.member_business, membership.member_interest TO agrolink_app;
GRANT UPDATE (removed_at, note) ON membership.member_business TO agrolink_app;
GRANT UPDATE (removed_at) ON membership.member_interest TO agrolink_app;
GRANT UPDATE (district_code) ON membership.member TO agrolink_app;

SELECT 'พร้อมใช้: หน้าสมัครเดียว' AS result, (SELECT count(*) FROM membership.member WHERE status = 'active') AS members, (SELECT count(*) FROM membership.registration) AS registered;
