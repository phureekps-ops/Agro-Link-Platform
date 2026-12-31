-- ============================================================
-- AgroLink ชวนผู้ขายต้นทางเข้าระบบ (Mahachai Seafood Network SDS V1.2 ข้อ 24-25 · FR-11) — 2026-12
--   1. provincial.origin_setting   สวิตช์ (เริ่มที่ปิด) จังหวัดต้นทาง และเป้าการใช้ร้านประจำ
--   2. provincial.origin_goal      เป้าผู้ขายแยกหมวด: ใส่ตัวเลขที่เอกสารเสนอไว้ให้ก่อน (300/40/40/20) ยังไม่ใช่เป้าจริงจนกว่าส่วนกลางกดยืนยัน
--   3. provincial.origin_ceo_goal  เป้าที่แบ่งให้ CEO แต่ละรายต่อจังหวัดและหมวด
--   4. provincial.seller_main      หมวดหลักของผู้ขายที่ส่วนกลางกำหนดเอง (ผู้ขายหนึ่งรายนับหมวดเดียว)
--   5. provincial.lead             Pipeline เดิม เพิ่มหมวด แหล่งที่มา และความยินยอมให้ติดต่อ · ร้านที่ไม่สนใจ ลบเบอร์และชื่อผู้ติดต่อ เก็บเฉพาะค่าแฮชไว้กันชวนซ้ำ
--   6. provincial.lead_link        ลิงก์ให้ร้านตอบเองว่าให้ติดต่อได้หรือไม่ (เก็บเฉพาะค่าแฮช)
--   7. provincial.shop_refer       ผู้ซื้อยอมให้ชวนร้านประจำของตน ส่วนกลางเลือก CEO ที่มีขอบเขตตรง
--   การชวนไม่ให้สิทธิดูแลและไม่มีส่วนแบ่ง · ไม่เปลี่ยนค่าธรรมเนียมใด
-- รันหลัง grant_ceo_multi_scope_cm1.sql และ grant_market_my_shop_ms1.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('provincial.right_claim') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_ceo_multi_scope_cm1.sql ก่อน'; END IF;
  IF to_regclass('market.my_shop') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_my_shop_ms1.sql ก่อน'; END IF;
END $$;

INSERT INTO provincial.right_category (code, name_th, sort) VALUES ('cold_store', 'ห้องเย็นและแปรรูปอาหาร', 45) ON CONFLICT (code) DO UPDATE SET name_th = EXCLUDED.name_th, sort = EXCLUDED.sort;

-- ---------------------------------------------------------------- 1. ตั้งค่า
CREATE TABLE IF NOT EXISTS provincial.origin_setting (
  only_one      boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  open          boolean NOT NULL DEFAULT false,
  provinces     text[] NOT NULL DEFAULT '{}',                                         -- จังหวัดต้นทางที่นับผู้ขาย · ว่าง = ทุกจังหวัด
  use_percent   smallint NOT NULL DEFAULT 30 CHECK (use_percent BETWEEN 1 AND 100),    -- ผู้ซื้อที่ใช้ร้านประจำ (ข้อเสนอในเอกสาร)
  reply_percent smallint NOT NULL DEFAULT 60 CHECK (reply_percent BETWEEN 1 AND 100),  -- ร้านที่เปิดลิงก์แล้วตอบราคา (ข้อเสนอในเอกสาร)
  updated_by    text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO provincial.origin_setting (only_one, provinces) SELECT true, COALESCE((SELECT array_agg(province_code ORDER BY province_code) FROM registry.province WHERE iso_code IN ('TH-70', 'TH-73', 'TH-74')), '{}') ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- 2-3. เป้า
CREATE TABLE IF NOT EXISTS provincial.origin_goal (
  category_code  text PRIMARY KEY REFERENCES provincial.right_category(code),
  target         integer NOT NULL CHECK (target BETWEEN 1 AND 100000),
  due_on         date NOT NULL,
  confirmed_by   text,
  confirmed_at   timestamptz,
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT origin_goal_confirmed CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL))
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM provincial.origin_goal) THEN
    INSERT INTO provincial.origin_goal (category_code, target, due_on) VALUES ('seafood', 300, '2027-06-30'), ('pork', 40, '2027-06-30'), ('poultry', 40, '2027-06-30'), ('cold_store', 20, '2027-06-30');
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS provincial.origin_ceo_goal (
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  category_code  text NOT NULL REFERENCES provincial.origin_goal(category_code),
  target         integer NOT NULL CHECK (target BETWEEN 1 AND 100000),
  set_by         text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_org_id, province_code, category_code)
);

-- ---------------------------------------------------------------- 4. หมวดหลักของผู้ขาย
CREATE TABLE IF NOT EXISTS provincial.seller_main (
  member_id      uuid PRIMARY KEY REFERENCES membership.member(member_id),
  category_code  text NOT NULL REFERENCES provincial.right_category(code),
  note           text NOT NULL CHECK (char_length(note) BETWEEN 3 AND 300),
  set_by         text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 5. Pipeline เดิม
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS category_code text REFERENCES provincial.right_category(code);
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS source text CHECK (source IN ('own', 'street', 'event', 'buyer', 'other'));
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS consent text NOT NULL DEFAULT 'none' CHECK (consent IN ('none', 'yes', 'refused'));
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS consent_at timestamptz;
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS consent_name text CHECK (consent_name IS NULL OR char_length(consent_name) BETWEEN 2 AND 120);
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS phone_hash text;
ALTER TABLE provincial.lead ADD COLUMN IF NOT EXISTS member_id uuid REFERENCES membership.member(member_id);   -- ร้านสมัครแล้ว (เบอร์ที่ยืนยันแล้วตรงกัน และร้านยอมให้ CEO เห็น)
ALTER TABLE provincial.lead DROP CONSTRAINT IF EXISTS lead_refused;
ALTER TABLE provincial.lead ADD CONSTRAINT lead_refused CHECK (consent <> 'refused' OR (phone IS NULL AND contact_name IS NULL AND stage = 'lost'));
CREATE UNIQUE INDEX IF NOT EXISTS lead_seller_phone ON provincial.lead (agent_org_id, category_code, phone_hash) WHERE category_code IS NOT NULL AND phone_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS lead_phone_hash ON provincial.lead (phone_hash) WHERE phone_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS lead_category ON provincial.lead (agent_org_id, category_code, province_code) WHERE category_code IS NOT NULL;

-- ---------------------------------------------------------------- 6. ลิงก์ให้ร้านตอบเอง
CREATE TABLE IF NOT EXISTS provincial.lead_link (
  link_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id      uuid NOT NULL REFERENCES provincial.lead(lead_id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  via          text NOT NULL CHECK (via IN ('line', 'sms', 'copy')),
  expires_at   timestamptz NOT NULL,
  viewed_at    timestamptz,
  answered_at  timestamptz,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_link_lead ON provincial.lead_link (lead_id, created_at DESC);

-- ---------------------------------------------------------------- 7. ผู้ซื้อยอมให้ชวนร้านของตน
CREATE SEQUENCE IF NOT EXISTS provincial.shop_refer_seq;
CREATE TABLE IF NOT EXISTS provincial.shop_refer (
  refer_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refer_no       text NOT NULL UNIQUE DEFAULT 'RF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('provincial.shop_refer_seq')::text, 4, '0'),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization', 'member')),
  buyer_id       uuid NOT NULL,
  shop_id        uuid NOT NULL REFERENCES market.my_shop(shop_id) ON DELETE CASCADE,
  name           text CHECK (name IS NULL OR char_length(name) BETWEEN 2 AND 120),
  phone          text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  category_code  text NOT NULL REFERENCES provincial.right_category(code),
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'rejected', 'cancelled')),
  agent_org_id   uuid REFERENCES identity.organization(org_id),
  lead_id        uuid REFERENCES provincial.lead(lead_id) ON DELETE SET NULL,
  decided_by     text,
  decided_at     timestamptz,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shop_refer_wait CHECK (status <> 'waiting' OR (name IS NOT NULL AND phone IS NOT NULL)),
  CONSTRAINT shop_refer_done CHECK (status = 'waiting' OR (name IS NULL AND phone IS NULL)),          -- ตัดสินแล้วไม่เก็บชื่อและเบอร์ซ้ำ
  CONSTRAINT shop_refer_sent CHECK (status <> 'sent' OR agent_org_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_refer_once ON provincial.shop_refer (shop_id) WHERE status IN ('waiting', 'sent');
CREATE INDEX IF NOT EXISTS shop_refer_wait_list ON provincial.shop_refer (created_at) WHERE status = 'waiting';

-- ---------------------------------------------------------------- 8. ผู้ขายที่นับได้
/**
 * หนึ่งแถวต่อสมาชิก: กิจการที่ยืนยันตัวตนและบทบาทผู้ขายแล้ว ไม่นับบัญชีตัวอย่าง คิวรถ และ CEO
 * หมวดหลัก = ที่ส่วนกลางกำหนด → หมวดที่มีสินค้าเปิดขายมากที่สุด → หมวดที่ CEO ชวนและร้านตอบรับ · ไม่รู้หมวด = NULL (ยังไม่นับในหมวดใด ส่วนกลางกำหนดเอง เช่น ห้องเย็น)
 */
CREATE OR REPLACE VIEW provincial.v_origin_seller AS
  WITH o AS (
    SELECT DISTINCT ON (a.member_id) a.member_id, o.org_id, o.org_name, p.province_code, p.iso_code, r.role_type
      FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.status = 'Verified' AND r.role_type IN ('InputSupplier', 'DryingYardService')
      JOIN membership.member_account a ON a.subject_type = 'organization' AND a.subject_id = o.org_id AND a.relation = 'self' AND a.ended_at IS NULL JOIN membership.member m ON m.member_id = a.member_id AND m.status = 'active' JOIN registry.province p ON p.iso_code = o.region_code
     WHERE o.kyb_status = 'Verified' AND NOT procurement.is_demo_org(o.org_id)
     ORDER BY a.member_id, (SELECT count(*) FROM market.product z WHERE z.org_id = o.org_id AND z.status = 'active') DESC, (r.role_type = 'InputSupplier') DESC, o.org_id)
  SELECT o.member_id, o.org_id, o.org_name, o.province_code, o.iso_code, o.role_type, COALESCE(s.category_code, g.code, (SELECT l.category_code FROM provincial.lead l WHERE l.member_id = o.member_id AND l.consent = 'yes' AND l.category_code IS NOT NULL ORDER BY l.consent_at LIMIT 1)) AS category_code, s.category_code IS NOT NULL AS by_hq,
         COALESCE(g.n, 0) > 0 AS listed, EXISTS (SELECT 1 FROM market.sale x WHERE x.seller_org_id = o.org_id AND x.confirmed_at > now() - interval '90 days' AND x.status IN ('confirmed', 'completed')) AS sold
    FROM o LEFT JOIN provincial.seller_main s USING (member_id)
    LEFT JOIN LATERAL (SELECT m.code, count(*) AS n FROM market.product z JOIN provincial.right_category_map m ON m.kind = 'market' AND m.key = z.category_code WHERE z.org_id = o.org_id AND z.status = 'active' GROUP BY m.code ORDER BY count(*) DESC, m.code LIMIT 1) g ON true;

-- ---------------------------------------------------------------- 9. สิทธิ์
GRANT SELECT, UPDATE ON provincial.origin_setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON provincial.origin_goal, provincial.seller_main, provincial.lead_link, provincial.shop_refer TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provincial.origin_ceo_goal TO agrolink_app;
GRANT SELECT ON provincial.v_origin_seller TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.shop_refer_seq TO agrolink_app;

SELECT 'พร้อมใช้: ชวนผู้ขายต้นทางและเป้าแยกหมวด' AS result, (SELECT open FROM provincial.origin_setting) AS open, (SELECT sum(target) FROM provincial.origin_goal) AS target, (SELECT count(*) FROM provincial.origin_goal WHERE confirmed_at IS NOT NULL) AS confirmed;
