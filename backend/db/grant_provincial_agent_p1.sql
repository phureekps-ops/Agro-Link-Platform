-- ============================================================
-- AgroLink Provincial Portal ระยะ 1 — ตัวแทนจังหวัด เขต ลิงก์ชวนสมัคร และหน้าเว็บจังหวัด — 2026-12
--   ข้อตัดสินใจ (15 ธ.ค. 2569): ตัวแทน = ประเภทองค์กรใหม่ ProvincialAgent (สมัครและผ่าน KYB แบบองค์กรอื่น)
--     · 1 จังหวัดมีตัวแทน 1 ราย ตัวแทน 1 รายถือได้หลายจังหวัด · ตัวแทนเห็นรายชื่อองค์กรในจังหวัด + ยอดรวม
--     · ส่วนแบ่งรายได้ (ระยะ 2) คิดจากสมาชิกทุกรายในจังหวัด — ลิงก์ชวนสมัครใช้วัดผลงาน ไม่ใช้คิดส่วนแบ่ง
--     · หน้าเว็บจังหวัดแบบ path /province/<ชื่อจังหวัด> · ตัวแทนแก้เนื้อหา ส่วนกลางอนุมัติก่อนเผยแพร่
--   1. ประเภทองค์กร/บทบาท ProvincialAgent (ต่อท้ายรายการเดิมโดยอ่านจากเงื่อนไขที่มีอยู่)
--   2. registry.province: iso_code (TH-xx ที่ใช้ใน identity.*.region_code) + slug (khon-kaen)
--   3. provincial.territory (+ event) · invite (ลิงก์/QR ชวนสมัคร) · referral (ใครมาจากลิงก์ไหน) · page (เนื้อหาหน้าจังหวัด)
-- รันซ้ำได้
-- ============================================================

-- 1. ProvincialAgent ใน org_type / role_type
DO $$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('identity.organization'::regclass, 'organization_org_type_check'),
                                 ('identity.organization_role'::regclass, 'organization_role_role_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''ProvincialAgent''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''ProvincialAgent''::text, '));
    END IF;
  END LOOP;
END $$;

-- 2. รหัส ISO และ slug ของจังหวัด
ALTER TABLE registry.province ADD COLUMN IF NOT EXISTS iso_code text;
ALTER TABLE registry.province ADD COLUMN IF NOT EXISTS slug text;
UPDATE registry.province p SET iso_code = m.iso
  FROM (VALUES ('TH-10','กรุงเทพมหานคร'),('TH-11','สมุทรปราการ'),('TH-12','นนทบุรี'),('TH-13','ปทุมธานี'),('TH-14','พระนครศรีอยุธยา'),('TH-15','อ่างทอง'),('TH-16','ลพบุรี'),('TH-17','สิงห์บุรี'),('TH-18','ชัยนาท'),('TH-19','สระบุรี'),('TH-20','ชลบุรี'),('TH-21','ระยอง'),('TH-22','จันทบุรี'),('TH-23','ตราด'),('TH-24','ฉะเชิงเทรา'),('TH-25','ปราจีนบุรี'),('TH-26','นครนายก'),('TH-27','สระแก้ว'),('TH-30','นครราชสีมา'),('TH-31','บุรีรัมย์'),('TH-32','สุรินทร์'),('TH-33','ศรีสะเกษ'),('TH-34','อุบลราชธานี'),('TH-35','ยโสธร'),('TH-36','ชัยภูมิ'),('TH-37','อำนาจเจริญ'),('TH-38','บึงกาฬ'),('TH-39','หนองบัวลำภู'),('TH-40','ขอนแก่น'),('TH-41','อุดรธานี'),('TH-42','เลย'),('TH-43','หนองคาย'),('TH-44','มหาสารคาม'),('TH-45','ร้อยเอ็ด'),('TH-46','กาฬสินธุ์'),('TH-47','สกลนคร'),('TH-48','นครพนม'),('TH-49','มุกดาหาร'),('TH-50','เชียงใหม่'),('TH-51','ลำพูน'),('TH-52','ลำปาง'),('TH-53','อุตรดิตถ์'),('TH-54','แพร่'),('TH-55','น่าน'),('TH-56','พะเยา'),('TH-57','เชียงราย'),('TH-58','แม่ฮ่องสอน'),('TH-60','นครสวรรค์'),('TH-61','อุทัยธานี'),('TH-62','กำแพงเพชร'),('TH-63','ตาก'),('TH-64','สุโขทัย'),('TH-65','พิษณุโลก'),('TH-66','พิจิตร'),('TH-67','เพชรบูรณ์'),('TH-70','ราชบุรี'),('TH-71','กาญจนบุรี'),('TH-72','สุพรรณบุรี'),('TH-73','นครปฐม'),('TH-74','สมุทรสาคร'),('TH-75','สมุทรสงคราม'),('TH-76','เพชรบุรี'),('TH-77','ประจวบคีรีขันธ์'),('TH-80','นครศรีธรรมราช'),('TH-81','กระบี่'),('TH-82','พังงา'),('TH-83','ภูเก็ต'),('TH-84','สุราษฎร์ธานี'),('TH-85','ระนอง'),('TH-86','ชุมพร'),('TH-90','สงขลา'),('TH-91','สตูล'),('TH-92','ตรัง'),('TH-93','พัทลุง'),('TH-94','ปัตตานี'),('TH-95','ยะลา'),('TH-96','นราธิวาส')) m(iso, name)
 WHERE p.province_name_th = m.name AND p.iso_code IS DISTINCT FROM m.iso;
UPDATE registry.province SET slug = lower(replace(province_code, '_', '-')) WHERE slug IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS province_iso_code ON registry.province (iso_code) WHERE iso_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS province_slug ON registry.province (slug) WHERE slug IS NOT NULL;
GRANT SELECT ON registry.province TO agrolink_app;

-- 3. ตัวแทน เขต ลิงก์ชวน หน้าเว็บ
CREATE SCHEMA IF NOT EXISTS provincial;
GRANT USAGE ON SCHEMA provincial TO agrolink_app;

CREATE TABLE IF NOT EXISTS provincial.territory (
  territory_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  status         text NOT NULL DEFAULT 'pilot' CHECK (status IN ('pilot', 'active', 'suspended', 'ended')),
  contract_no    text CHECK (contract_no IS NULL OR char_length(contract_no) <= 60),
  starts_on      date NOT NULL,
  ends_on        date,
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  CONSTRAINT territory_dates CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT territory_ended CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);
-- 1 จังหวัดมีตัวแทนที่ยังไม่สิ้นสุดได้ 1 ราย (ระงับชั่วคราวยังถือเขต)
CREATE UNIQUE INDEX IF NOT EXISTS territory_one_agent ON provincial.territory (province_code) WHERE status <> 'ended';
CREATE INDEX IF NOT EXISTS territory_agent ON provincial.territory (agent_org_id);

CREATE TABLE IF NOT EXISTS provincial.territory_event (
  event_id      bigserial PRIMARY KEY,
  territory_id  uuid NOT NULL REFERENCES provincial.territory(territory_id),
  status        text NOT NULL,
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  actor         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS territory_event_t ON provincial.territory_event (territory_id, created_at);

CREATE TABLE IF NOT EXISTS provincial.invite (
  invite_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{6,12}$'),
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  label          text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 100),
  is_default     boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_agent ON provincial.invite (agent_org_id, province_code);
-- ลิงก์ของหน้าเว็บจังหวัด: 1 ลิงก์ต่อตัวแทนต่อจังหวัด
CREATE UNIQUE INDEX IF NOT EXISTS invite_default ON provincial.invite (agent_org_id, province_code) WHERE is_default;

CREATE TABLE IF NOT EXISTS provincial.referral (
  referral_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type   text NOT NULL CHECK (subject_type IN ('farmer', 'organization')),
  subject_id     uuid NOT NULL,
  invite_id      uuid NOT NULL REFERENCES provincial.invite(invite_id),
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text REFERENCES registry.province(province_code),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_type, subject_id)
);
CREATE INDEX IF NOT EXISTS referral_agent ON provincial.referral (agent_org_id, created_at);
CREATE INDEX IF NOT EXISTS referral_invite ON provincial.referral (invite_id);

CREATE TABLE IF NOT EXISTS provincial.page (
  province_code  text PRIMARY KEY REFERENCES registry.province(province_code),
  draft          jsonb NOT NULL DEFAULT '{}'::jsonb,
  published      jsonb,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'published', 'rejected')),
  edited_by      text,
  submitted_at   timestamptz,
  reviewed_at    timestamptz,
  reviewed_by    text,
  review_note    text CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  published_at   timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON provincial.territory, provincial.invite, provincial.referral, provincial.page TO agrolink_app;
GRANT SELECT, INSERT ON provincial.territory_event TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.territory_event_event_id_seq TO agrolink_app;
