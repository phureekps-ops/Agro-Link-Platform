-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 1 — แกนสมาชิก — 2026-12
--   ข้อตัดสินใจ (22 ธ.ค. 2569): เชื่อมบัญชีเดิมไว้ใต้เลขสมาชิกเดียว ไม่ยุบบัญชี · พันธมิตรจังหวัดเห็นข้อมูลเกษตรกรเฉพาะผู้ที่ยินยอม
--
--   ตารางเกษตรกร (identity.farmer) และองค์กร (identity.organization) ยังเป็นบัญชีจริงเหมือนเดิม — แกนสมาชิกแค่ชี้ไปหา
--   · เกษตรกร และองค์กรที่ใช้เลขบัตรประชาชนเป็นเลขผู้เสียภาษี (บุคคลธรรมดา) = สมาชิกบุคคล · คนเดียวกันใช้เลขสมาชิกเดียวได้
--   · นิติบุคคล/สหกรณ์ = สมาชิกองค์กร มีเลขของตนเอง (คนละตัวตนตามกฎหมาย) · บุคคลเชื่อมเป็น "ผู้ดูแล" ได้
--   · พนักงานรายคนขององค์กร (organization_member) ไม่ใช่สมาชิก — ทำงานในนามองค์กร
--
--   1. member              เลขสมาชิก ชื่อ จังหวัดหลัก (ตามบัญชีหลัก ทริกเกอร์ปรับให้ตรงเสมอ)
--   2. member_account      บัญชีของสมาชิก: self = ตัวสมาชิกเอง (บัญชีละ 1 เลข) · manages = กิจการที่ดูแล
--   3. link_code           รหัสเชื่อมบัญชีใช้ครั้งเดียว 10 นาที (เก็บ HMAC) — พิสูจน์ว่าเข้าใช้ได้ทั้งสองบัญชี
--   4. consent_purpose · consent   ความยินยอมแยกวัตถุประสงค์ + รุ่นของข้อความ (บันทึกเพิ่มอย่างเดียว ค่าล่าสุดมีผล)
--   5. event               ประวัติ (เชื่อม ยกเลิก รวมเลข) บันทึกเพิ่มอย่างเดียว
--   6. ทริกเกอร์: บัญชีใหม่ทุกช่องทาง (สมัครเอง ทีมงานเพิ่ม นำเข้า) ได้เลขสมาชิกทันที · บัญชีเดิมออกเลขให้ท้ายไฟล์
-- รันหลัง grant_auth_login.sql, grant_provincial_agent_p5.sql และ grant_rice_demo_r7.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.registration') IS NOT NULL THEN RAISE EXCEPTION 'รัน grant_national_member_m2.sql ไปแล้ว ไม่ต้องรันไฟล์นี้ซ้ำ'; END IF;
  IF to_regclass('authn.login_identity') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_auth_login.sql ก่อน'; END IF;
  IF to_regclass('provincial.region_history') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_agent_p5.sql ก่อน'; END IF;
  IF to_regclass('procurement.demo_organization') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_rice_demo_r7.sql ก่อน'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS membership;
GRANT USAGE ON SCHEMA membership TO agrolink_app;

-- ---------------------------------------------------------------- 1. สมาชิก
CREATE TABLE IF NOT EXISTS membership.member (
  member_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_code      text NOT NULL UNIQUE CHECK (member_code ~ '^AGL-[0-9]{4}-[0-9]{4}-[0-9]$'),
  member_type      text NOT NULL CHECK (member_type IN ('individual', 'organization')),
  display_name     text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 300),
  region_code      text,
  district_code    text,
  primary_type     text CHECK (primary_type IN ('farmer', 'organization')),
  primary_id       uuid,
  source           text NOT NULL CHECK (source IN ('legacy', 'web')),   -- legacy = มีบัญชีก่อนเปิดระบบสมาชิก · ช่องทางละเอียดเพิ่มในช่วง 2
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged')),
  merged_into      uuid REFERENCES membership.member(member_id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_primary CHECK ((primary_type IS NULL) = (primary_id IS NULL)),
  CONSTRAINT member_merged CHECK ((status = 'merged') = (merged_into IS NOT NULL) AND merged_into IS DISTINCT FROM member_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS member_primary_once ON membership.member (primary_type, primary_id) WHERE primary_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS member_region ON membership.member (region_code, created_at DESC) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS member_created ON membership.member (created_at DESC) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS member_merged_into ON membership.member (merged_into) WHERE merged_into IS NOT NULL;

-- ---------------------------------------------------------------- 2. บัญชีของสมาชิก
CREATE TABLE IF NOT EXISTS membership.member_account (
  link_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id         uuid NOT NULL REFERENCES membership.member(member_id),
  subject_type      text NOT NULL CHECK (subject_type IN ('farmer', 'organization')),
  subject_id        uuid NOT NULL,
  relation          text NOT NULL CHECK (relation IN ('self', 'manages')),
  origin_member_id  uuid REFERENCES membership.member(member_id),   -- เลขเดิมของบัญชีก่อนรวม (ยกเลิกการเชื่อม = กลับไปเลขเดิม)
  proof             text NOT NULL CHECK (proof IN ('own', 'code', 'verified_channel')),
  linked_by         text NOT NULL,
  linked_at         timestamptz NOT NULL DEFAULT now(),
  ended_at          timestamptz,
  ended_by          text,
  CONSTRAINT member_account_ended CHECK ((ended_at IS NULL) = (ended_by IS NULL)),
  CONSTRAINT member_account_manages CHECK (relation = 'self' OR (subject_type = 'organization' AND origin_member_id IS NULL))
);
-- บัญชีหนึ่งเป็นของสมาชิกเลขเดียวในเวลาเดียวกัน · บุคคลเดียวเป็นผู้ดูแลองค์กรเดิมซ้ำไม่ได้
CREATE UNIQUE INDEX IF NOT EXISTS member_account_self ON membership.member_account (subject_type, subject_id) WHERE relation = 'self' AND ended_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS member_account_manages_once ON membership.member_account (member_id, subject_id) WHERE relation = 'manages' AND ended_at IS NULL;
CREATE INDEX IF NOT EXISTS member_account_member ON membership.member_account (member_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS member_account_managed ON membership.member_account (subject_id) WHERE relation = 'manages' AND ended_at IS NULL;

-- ---------------------------------------------------------------- 3. รหัสเชื่อมบัญชี
CREATE TABLE IF NOT EXISTS membership.link_code (
  code_hmac     text PRIMARY KEY,
  subject_type  text NOT NULL CHECK (subject_type IN ('farmer', 'organization')),
  subject_id    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz                                    -- ใช้แล้ว หรือถูกแทนด้วยรหัสใหม่
);
CREATE INDEX IF NOT EXISTS link_code_subject ON membership.link_code (subject_type, subject_id, created_at DESC);

-- ---------------------------------------------------------------- 4. ความยินยอม
CREATE TABLE IF NOT EXISTS membership.consent_purpose (
  purpose        text PRIMARY KEY,
  version        int NOT NULL CHECK (version >= 1),            -- แก้ข้อความ = เพิ่มรุ่น → ต้องขอความยินยอมใหม่
  optional       boolean NOT NULL,                             -- false = รับทราบ (เงื่อนไข/ประกาศ) ถอนไม่ได้
  title_th       text NOT NULL,
  detail_th      text NOT NULL,
  url            text,
  sort           int NOT NULL
);
INSERT INTO membership.consent_purpose (purpose, version, optional, title_th, detail_th, url, sort) VALUES
  ('terms', 1, false, 'ข้อกำหนดการใช้งาน', 'รับทราบและยอมรับข้อกำหนดการใช้งาน AgroLink', 'terms-of-use.html', 1),
  ('privacy', 1, false, 'นโยบายความเป็นส่วนตัว', 'รับทราบว่า AgroLink เก็บ ใช้ และเปิดเผยข้อมูลส่วนบุคคลอย่างไร', 'privacy-policy.html', 2),
  ('partner_contact', 1, true, 'ให้พันธมิตรจังหวัดเห็นข้อมูลและติดต่อ',
   'พันธมิตร AgroLink ประจำจังหวัดของท่านเห็นชื่อ อำเภอ และเบอร์โทร เพื่อแนะนำบริการและนัดอบรม — ไม่เห็นเลขบัตรประชาชน ข้อมูลการเงิน หรือข้อมูลแปลง', NULL, 3),
  ('news', 1, true, 'รับข่าวสารและกิจกรรม', 'AgroLink ส่งข่าวบริการใหม่ กิจกรรม และการอบรมในพื้นที่ให้ท่าน', NULL, 4)
ON CONFLICT (purpose) DO NOTHING;

CREATE TABLE IF NOT EXISTS membership.consent (
  consent_id   bigserial PRIMARY KEY,
  member_id    uuid NOT NULL REFERENCES membership.member(member_id),
  purpose      text NOT NULL REFERENCES membership.consent_purpose(purpose),
  version      int NOT NULL,
  granted      boolean NOT NULL,
  channel      text NOT NULL CHECK (channel IN ('member_page', 'merge')),   -- merge = ปรับให้ตรงกันตอนรวมเลขสมาชิก
  given_by     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consent_latest ON membership.consent (member_id, purpose, consent_id DESC);

-- ---------------------------------------------------------------- 5. ประวัติ
CREATE TABLE IF NOT EXISTS membership.event (
  event_id     bigserial PRIMARY KEY,
  member_id    uuid NOT NULL REFERENCES membership.member(member_id),
  kind         text NOT NULL CHECK (kind IN ('merged', 'merged_away', 'account_unlinked', 'restored', 'manage_linked', 'manage_ended')),
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS event_member ON membership.event (member_id, event_id DESC);

-- ---------------------------------------------------------------- 6. ออกเลขและปรับให้ตรงกับบัญชี
/** เลขสมาชิก: สุ่ม 8 หลัก + หลักตรวจ (Luhn) — ไม่เรียงลำดับ จึงเดาจำนวนสมาชิกหรือเลขคนอื่นจากเลขของตนไม่ได้ */
CREATE OR REPLACE FUNCTION membership.new_code() RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public AS $$
DECLARE d text; s int; x int; code text;
BEGIN
  LOOP
    d := lpad(floor(random() * 100000000)::int::text, 8, '0'); s := 0;
    FOR i IN 1..8 LOOP
      x := substr(d, i, 1)::int;
      IF i % 2 = 0 THEN x := x * 2; IF x > 9 THEN x := x - 9; END IF; END IF;
      s := s + x;
    END LOOP;
    code := 'AGL-' || substr(d, 1, 4) || '-' || substr(d, 5, 4) || '-' || ((10 - s % 10) % 10)::text;
    IF NOT EXISTS (SELECT 1 FROM membership.member m WHERE m.member_code = code) THEN RETURN code; END IF;
  END LOOP;
END $$;

/** ประเภทสมาชิกขององค์กร: เลขผู้เสียภาษี 13 หลักที่ไม่ขึ้นต้นด้วย 0 = เลขบัตรประชาชน (บุคคลธรรมดา) */
CREATE OR REPLACE FUNCTION membership.org_member_type(p_tax_id text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN regexp_replace(COALESCE(p_tax_id, ''), '[\s-]', '', 'g') ~ '^[1-8][0-9]{12}$' THEN 'individual' ELSE 'organization' END
$$;

/** สมาชิกของบัญชี — ยังไม่มีเลขก็ออกให้ (ทำซ้ำได้) · คืน NULL เมื่อไม่พบบัญชี */
CREATE OR REPLACE FUNCTION membership.ensure_member(p_type text, p_id uuid, p_source text DEFAULT 'web') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v uuid; a record;
BEGIN
  SELECT member_id INTO v FROM membership.member_account WHERE subject_type = p_type AND subject_id = p_id AND relation = 'self' AND ended_at IS NULL;
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF p_type = 'farmer' THEN
    SELECT 'individual' AS mtype, f.full_name AS name, f.region_code, f.district_code, f.created_at INTO a FROM identity.farmer f WHERE f.farmer_id = p_id;
  ELSIF p_type = 'organization' THEN
    SELECT membership.org_member_type(o.tax_id) AS mtype, o.org_name AS name, o.region_code, o.district_code, o.created_at INTO a FROM identity.organization o WHERE o.org_id = p_id;
  END IF;
  IF a IS NULL OR a.name IS NULL THEN RETURN NULL; END IF;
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

CREATE OR REPLACE FUNCTION membership.on_account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t text := TG_ARGV[0]; j jsonb := to_jsonb(NEW); k uuid; nm text;
BEGIN
  k := (j ->> CASE t WHEN 'farmer' THEN 'farmer_id' ELSE 'org_id' END)::uuid;
  nm := COALESCE(NULLIF(left(btrim(j ->> CASE t WHEN 'farmer' THEN 'full_name' ELSE 'org_name' END), 300), ''), '-');
  IF TG_OP = 'INSERT' THEN
    PERFORM membership.ensure_member(t, k);
  ELSE
    UPDATE membership.member SET display_name = nm, region_code = j ->> 'region_code', district_code = j ->> 'district_code', updated_at = now()
     WHERE primary_type = t AND primary_id = k AND (display_name, region_code, district_code) IS DISTINCT FROM (nm, j ->> 'region_code', j ->> 'district_code');
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS member_new ON identity.farmer;
CREATE TRIGGER member_new AFTER INSERT ON identity.farmer FOR EACH ROW EXECUTE FUNCTION membership.on_account('farmer');
DROP TRIGGER IF EXISTS member_sync ON identity.farmer;
CREATE TRIGGER member_sync AFTER UPDATE OF full_name, region_code, district_code ON identity.farmer FOR EACH ROW EXECUTE FUNCTION membership.on_account('farmer');
DROP TRIGGER IF EXISTS member_new ON identity.organization;
CREATE TRIGGER member_new AFTER INSERT ON identity.organization FOR EACH ROW EXECUTE FUNCTION membership.on_account('organization');
DROP TRIGGER IF EXISTS member_sync ON identity.organization;
CREATE TRIGGER member_sync AFTER UPDATE OF org_name, region_code, district_code ON identity.organization FOR EACH ROW EXECUTE FUNCTION membership.on_account('organization');

-- บัญชีเดิมที่ยังไม่มีเลข (รันซ้ำ = ข้ามบัญชีที่มีเลขแล้ว)
DO $$
BEGIN
  PERFORM membership.ensure_member('farmer', f.farmer_id, 'legacy') FROM identity.farmer f
    WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = 'farmer' AND a.subject_id = f.farmer_id AND a.relation = 'self' AND a.ended_at IS NULL);
  PERFORM membership.ensure_member('organization', o.org_id, 'legacy') FROM identity.organization o
    WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = 'organization' AND a.subject_id = o.org_id AND a.relation = 'self' AND a.ended_at IS NULL);
END $$;

-- ---------------------------------------------------------------- 7. มุมมองรวม
/** สถานะยืนยันตัวตนอ่านจากบัญชีจริงเสมอ: verified = ผ่านการตรวจ (KYC/KYB) · contact = ผูกเบอร์/LINE แล้ว · none · demo = ข้อมูลตัวอย่าง (ไม่นับสถิติ) */
CREATE OR REPLACE VIEW membership.v_member AS
SELECT m.*, p.province_name_th,
       x.accounts, x.open_accounts, x.org_types, x.has_farmer,
       CASE WHEN x.verified THEN 'verified' WHEN x.contact THEN 'contact' ELSE 'none' END AS verification,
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

-- ---------------------------------------------------------------- 8. สิทธิ์ (ไม่มี DELETE · ความยินยอมและประวัติแก้ย้อนหลังไม่ได้)
REVOKE ALL ON FUNCTION membership.ensure_member(text, uuid, text), membership.on_account(), membership.new_code() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION membership.ensure_member(text, uuid, text) TO agrolink_app;
GRANT SELECT ON membership.member, membership.member_account, membership.link_code, membership.consent_purpose, membership.consent, membership.event, membership.v_member TO agrolink_app;
GRANT UPDATE (status, merged_into, updated_at) ON membership.member TO agrolink_app;
GRANT INSERT ON membership.member_account, membership.link_code, membership.consent, membership.event TO agrolink_app;
GRANT UPDATE (ended_at, ended_by) ON membership.member_account TO agrolink_app;
GRANT UPDATE (used_at) ON membership.link_code TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE membership.consent_consent_id_seq, membership.event_event_id_seq TO agrolink_app;

-- ผลตรวจหลังรัน: ทุกบัญชีต้องมีเลขสมาชิก (missing = 0)
SELECT (SELECT count(*) FROM membership.member WHERE status = 'active') AS members,
       (SELECT count(*) FROM identity.farmer) AS farmers, (SELECT count(*) FROM identity.organization) AS organizations,
       (SELECT count(*) FROM (SELECT 'farmer' AS t, farmer_id AS id FROM identity.farmer UNION ALL SELECT 'organization', org_id FROM identity.organization) s
         WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = s.t AND a.subject_id = s.id AND a.relation = 'self' AND a.ended_at IS NULL)) AS missing;
