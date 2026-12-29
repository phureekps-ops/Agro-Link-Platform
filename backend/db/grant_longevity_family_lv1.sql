-- AgroLink Longevity ช่วง 1 ส่วนที่ 1: ครัวเรือนซื้ออาหารด้วยเบอร์โทรที่ยืนยันแล้ว และสั่งให้คนในครอบครัว (DEPLOY 158)
-- รันหลัง grant_member_carrier_types_by2.sql · รันซ้ำได้ · ไม่ลบข้อมูล
-- เริ่มแบบปิด: family.setting.open = false จนกว่าส่วนกลางตั้งวงเงินและเปิดเอง · วงเงินไม่มีค่าตั้งต้น
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.plan') IS NULL OR to_regclass('provincial.member_ceo') IS NULL OR to_regclass('membership.member') IS NULL THEN RAISE EXCEPTION 'ต้องรันไฟล์ของตลาด (mk5) สมาชิก (m2) และหลาย CEO (mc1) ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- สมาชิกที่ยังไม่เปิดบริการเป็นผู้ซื้อได้
CREATE OR REPLACE FUNCTION security.set_session_context(p_subject_type text, p_subject_id uuid DEFAULT NULL::uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER
AS $function$
BEGIN
  IF p_subject_type NOT IN ('farmer', 'organization', 'platform', 'organization_member', 'government_officer', 'member') THEN
    RAISE EXCEPTION 'ประเภทผู้ใช้งานไม่ถูกต้อง: % (ต้องเป็น farmer, organization, organization_member, government_officer, member หรือ platform)', p_subject_type;
  END IF;

  IF p_subject_type <> 'platform' THEN
    IF p_subject_id IS NULL THEN
      RAISE EXCEPTION 'ต้องระบุ subject_id สำหรับผู้ใช้งานประเภท %', p_subject_type;
    END IF;
    IF p_subject_type = 'member' THEN
      IF NOT EXISTS (SELECT 1 FROM membership.member WHERE member_id = p_subject_id AND status = 'active') THEN
        RAISE EXCEPTION 'ไม่พบสมาชิก % ที่ใช้งานอยู่', p_subject_id;
      END IF;
    ELSIF NOT EXISTS (
      SELECT 1 FROM identity.subject_role
      WHERE subject_type = p_subject_type AND subject_id = p_subject_id
    ) THEN
      RAISE EXCEPTION 'ผู้ใช้งาน % (%) ยังไม่ได้รับสิทธิ์ (Role) ใดๆ ในระบบ ไม่สามารถเข้าใช้งานได้', p_subject_type, p_subject_id;
    END IF;
  END IF;

  PERFORM set_config('app.subject_type', p_subject_type, false);
  PERFORM set_config('app.subject_id', COALESCE(p_subject_id::text, ''), false);
END;
$function$;

ALTER TABLE audit.access_log DROP CONSTRAINT IF EXISTS access_log_subject_type_check;
ALTER TABLE audit.access_log ADD CONSTRAINT access_log_subject_type_check CHECK (subject_type IN ('farmer', 'organization', 'platform', 'organization_member', 'government_officer', 'member')) NOT VALID;
ALTER TABLE storage.file_object DROP CONSTRAINT IF EXISTS file_object_owner_subject_type_check;
ALTER TABLE storage.file_object ADD CONSTRAINT file_object_owner_subject_type_check CHECK (owner_subject_type IN ('farmer', 'organization', 'organization_member', 'government_officer', 'platform', 'member'));
ALTER TABLE market.quote DROP CONSTRAINT IF EXISTS quote_buyer_type_check;
ALTER TABLE market.quote ADD CONSTRAINT quote_buyer_type_check CHECK (buyer_type IN ('farmer', 'organization', 'member'));
ALTER TABLE market.sale DROP CONSTRAINT IF EXISTS sale_buyer_type_check;
ALTER TABLE market.sale ADD CONSTRAINT sale_buyer_type_check CHECK (buyer_type IN ('farmer', 'organization', 'member'));
ALTER TABLE market.plan DROP CONSTRAINT IF EXISTS plan_buyer_type_check;
ALTER TABLE market.plan ADD CONSTRAINT plan_buyer_type_check CHECK (buyer_type IN ('farmer', 'organization', 'member'));
ALTER TABLE provincial.statement_line DROP CONSTRAINT IF EXISTS statement_line_party_type_check;
ALTER TABLE provincial.statement_line ADD CONSTRAINT statement_line_party_type_check CHECK (party_type IN ('farmer', 'organization', 'member'));

ALTER TABLE logistics.work_notice ADD COLUMN IF NOT EXISTS member_id uuid REFERENCES membership.member(member_id);
ALTER TABLE logistics.work_notice DROP CONSTRAINT IF EXISTS work_notice_to;
ALTER TABLE logistics.work_notice ADD CONSTRAINT work_notice_to CHECK (num_nonnulls(org_id, farmer_id, member_id) = 1);

-- ---------------------------------------------------------------- ตั้งค่า ผู้รับ และความยินยอม
CREATE SCHEMA IF NOT EXISTS family;
CREATE TABLE IF NOT EXISTS family.setting (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  open           boolean NOT NULL DEFAULT false,                      -- เปิดให้ครัวเรือนซื้อ และเปิดหน้าดูแลคนที่บ้าน
  order_max      numeric(12,2) CHECK (order_max > 0),                 -- วงเงินต่อคำสั่งซื้อของสมาชิกที่ยืนยันแค่เบอร์
  month_max      numeric(12,2) CHECK (month_max > 0),                 -- วงเงินต่อเดือนของสมาชิกที่ยืนยันแค่เบอร์
  groups         text[] NOT NULL DEFAULT ARRAY['fresh', 'water'],     -- กลุ่มหมวดที่ซื้อได้
  sms_recipient  boolean NOT NULL DEFAULT true,                       -- ส่ง SMS บอกผู้รับเมื่อร้านส่งของออก
  updated_by     text, updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT setting_limits CHECK (NOT open OR (order_max IS NOT NULL AND month_max IS NOT NULL AND month_max >= order_max AND cardinality(groups) > 0))
);
INSERT INTO family.setting (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS family.recipient (
  recipient_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type     text NOT NULL CHECK (owner_type IN ('farmer', 'organization', 'member')),
  owner_id       uuid NOT NULL,
  owner_name     text NOT NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  relation       text NOT NULL CHECK (char_length(relation) BETWEEN 1 AND 40),
  phone          text NOT NULL CHECK (phone ~ '^\+66[2-9][0-9]{7,8}$'),
  address        text NOT NULL CHECK (char_length(address) BETWEEN 2 AND 500),
  province_code  text NOT NULL CHECK (province_code ~ '^TH-[0-9]{2}$'),
  district_code  text NOT NULL CHECK (district_code ~ '^TH-[0-9]{2}-[0-9]{2}$' AND left(district_code, 5) = province_code),
  lat            double precision NOT NULL, lng double precision NOT NULL,
  note           text CHECK (char_length(note) <= 300),               -- จุดสังเกต วิธีเข้าบ้าน
  leave_ok       boolean NOT NULL DEFAULT false,                      -- ไม่มีคนรับ วางไว้ได้
  month_budget   numeric(12,2) CHECK (month_budget > 0),
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'declined', 'stopped', 'removed')),
  token          text NOT NULL UNIQUE CHECK (token ~ '^[0-9a-f]{24}$'), -- ลิงก์ของผู้รับ: ยินยอม ไม่ยินยอม หรือหยุดรับ
  code_hash      text, code_until timestamptz, code_tries smallint NOT NULL DEFAULT 0,
  answered_at    timestamptz, answered_how text CHECK (answered_how IN ('code', 'link', 'self')),
  created_at     timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recipient_owner ON family.recipient (owner_type, owner_id) WHERE status <> 'removed';

CREATE TABLE IF NOT EXISTS family.event (
  event_id bigserial PRIMARY KEY, recipient_id uuid REFERENCES family.recipient(recipient_id), kind text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS event_recipient ON family.event (recipient_id, event_id DESC);

CREATE TABLE IF NOT EXISTS family.sms (
  sms_id bigserial PRIMARY KEY, recipient_id uuid NOT NULL REFERENCES family.recipient(recipient_id), kind text NOT NULL CHECK (kind IN ('consent', 'sent')), ref_id uuid, phone text, phone_key text NOT NULL, body text,   -- phone_key = เบอร์ที่แปลงแล้ว ใช้นับจำนวนครั้งต่อวันหลังลบเบอร์จริง
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, failed text
);
CREATE INDEX IF NOT EXISTS sms_waiting ON family.sms (sms_id) WHERE sent_at IS NULL AND failed IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sms_once ON family.sms (kind, ref_id) WHERE ref_id IS NOT NULL;

-- คำสั่งซื้อจำผู้รับ และเขต CEO ของจังหวัดผู้รับ ณ วันสั่ง
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS recipient_id uuid REFERENCES family.recipient(recipient_id);
ALTER TABLE market.plan  ADD COLUMN IF NOT EXISTS recipient_id uuid REFERENCES family.recipient(recipient_id);
ALTER TABLE market.sale  ADD COLUMN IF NOT EXISTS recipient_id uuid REFERENCES family.recipient(recipient_id);
ALTER TABLE market.sale  ADD COLUMN IF NOT EXISTS buyer_region text;
ALTER TABLE market.sale  ADD COLUMN IF NOT EXISTS buyer_territory_id uuid REFERENCES provincial.territory(territory_id);
ALTER TABLE market.plan_round ADD COLUMN IF NOT EXISTS budget_ok boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS sale_recipient ON market.sale (recipient_id, created_at DESC) WHERE recipient_id IS NOT NULL;

-- ---------------------------------------------------------------- ส่วนแบ่งฝั่งผู้ซื้อ = จังหวัดของผู้รับอาหาร
CREATE OR REPLACE FUNCTION provincial.region_at(p_type text, p_id uuid, p_ts timestamptz) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM provincial.region_history h WHERE h.subject_type = p_type AND h.subject_id = p_id)
    THEN (SELECT h.region_code FROM provincial.region_history h
           WHERE h.subject_type = p_type AND h.subject_id = p_id AND h.valid_from <= p_ts AND (h.valid_to IS NULL OR h.valid_to > p_ts)
           ORDER BY h.valid_from DESC LIMIT 1)
    ELSE CASE p_type
      WHEN 'organization' THEN (SELECT o.region_code FROM identity.organization o WHERE o.org_id = p_id)
      WHEN 'farmer' THEN (SELECT f.region_code FROM identity.farmer f WHERE f.farmer_id = p_id)
      WHEN 'member' THEN (SELECT m.region_code FROM membership.member m WHERE m.member_id = p_id)
    END
  END
$$;
-- จังหวัดที่มีหลาย CEO: 'territory' = เขตที่บันทึกไว้กับคำสั่งซื้อ · 'member' = CEO ที่สมาชิกเลือก
CREATE OR REPLACE FUNCTION provincial.assigned_at(p_type text, p_id uuid, p_province text, p_at timestamptz) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE p_type
    WHEN 'territory' THEN (SELECT t.territory_id FROM provincial.territory t WHERE t.territory_id = p_id AND t.province_code = p_province)
    WHEN 'member' THEN (SELECT x.territory_id FROM provincial.member_ceo x WHERE x.member_id = p_id AND x.province_code = p_province AND x.valid_from <= p_at AND (x.valid_to IS NULL OR x.valid_to > p_at) ORDER BY x.valid_from DESC LIMIT 1)
    ELSE (SELECT x.territory_id FROM membership.member_account a JOIN provincial.member_ceo x ON x.member_id IN (a.member_id, a.origin_member_id)
           WHERE a.subject_type = p_type AND a.subject_id = p_id AND a.relation = 'self' AND a.ended_at IS NULL
             AND x.province_code = p_province AND x.valid_from <= p_at AND (x.valid_to IS NULL OR x.valid_to > p_at)
           ORDER BY (x.member_id = a.member_id) DESC, x.valid_from DESC LIMIT 1) END
$$;

GRANT USAGE ON SCHEMA family TO agrolink_app;
GRANT SELECT, UPDATE ON family.setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON family.recipient, family.sms TO agrolink_app;
GRANT SELECT, INSERT ON family.event TO agrolink_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA family TO agrolink_app;

SELECT 'พร้อมใช้: Longevity ช่วง 1 ส่วนที่ 1' AS result, open AS family_open FROM family.setting;
