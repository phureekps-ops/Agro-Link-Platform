-- ============================================================
-- AgroLink ศูนย์ลงสินค้า (LD1) — เช่น ตลาดไท ดูแลโดยทีมของ CEO จังหวัดปลายทาง — 2026-12
--   1. agent.dock      หน้าที่ใหม่ในทีม CEO จังหวัด "ผู้ประสานงานตลาด" เห็นเฉพาะหน้าลงสินค้า ไม่เห็นรายได้และข้อมูลสมาชิก
--   2. landing_site    จุดลงสินค้าที่ CEO จังหวัดเปิดไว้ (ตลาดไท ลาน/แผง) · ทีมที่ดูแล = CEO ที่ถือเขตจังหวัดนั้นอยู่
--      landing_site_member ผู้ประสานงานของแต่ละจุด — แยกทีมกัน เห็นเฉพาะจุดของตน (เจ้าของและผู้จัดการเห็นทุกจุด)
--   3. landing         ผู้ขายเลือกให้ทีมช่วยลงสินค้าของตู้/คันนั้น = ความยินยอมให้ทีมเห็นและนับของแทน · ไม่เลือก = ทีมไม่เห็น
--                      asked รอทีมตอบ → accepted รับงาน · declined ไม่รับ · withdrawn ผู้ขายถอน
--   4. landing_grade   ผลแยกเกรดตอนนับจริง · จำนวนนับจริงใช้ของเดิม (market.tail_line)
-- ทีมไม่เห็นราคา ไม่รับเงินแทน และแก้ราคาหรือยืนยันเงินไม่ได้ · ไม่เปลี่ยนค่าธรรมเนียมและส่วนแบ่ง
-- รันหลัง grant_market_tail_mk4.sql และ grant_provincial_agent_p3.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.tail') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_tail_mk4.sql ก่อน'; END IF;
  IF to_regprocedure('identity.set_agent_staff_role(uuid, text)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_agent_p3.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ผู้ประสานงานตลาด
INSERT INTO identity.role (role_code, description) VALUES ('agent.dock', 'ผู้ประสานงานตลาดของ CEO จังหวัด — รับรถ นับของ และส่งมอบที่จุดลงสินค้า ไม่เห็นราคาและรายได้') ON CONFLICT (role_code) DO NOTHING;
CREATE OR REPLACE FUNCTION identity.set_agent_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('agent.manager', 'agent.sales', 'agent.finance', 'agent.dock', 'agent.viewer') OR NOT EXISTS (SELECT 1 FROM identity.role WHERE role_code = p_role_code) THEN
    RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของทีมตัวแทน: %', p_role_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member m JOIN identity.organization o ON o.org_id = m.org_id
                  WHERE m.member_id = p_member_id AND o.org_type = 'ProvincialAgent') THEN
    RAISE EXCEPTION 'ไม่พบพนักงานของตัวแทน %', p_member_id;
  END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'agent.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_agent_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_agent_staff_role(uuid, text) TO agrolink_app;

-- ---------------------------------------------------------------- 2. จุดลงสินค้า
CREATE TABLE IF NOT EXISTS market.landing_site (
  site_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150),
  place          jsonb NOT NULL,                                                 -- { name, address, province, lat, lng, contact_name, contact_phone } แบบเดียวกับ market.tail.place
  hours          text CHECK (hours IS NULL OR char_length(hours) <= 120),
  spots          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(spots) <= 40),  -- ลาน/แผง/ช่อง
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS landing_site_name ON market.landing_site (province_code, lower(name));
CREATE TABLE IF NOT EXISTS market.landing_site_member (
  site_id     uuid NOT NULL REFERENCES market.landing_site(site_id),
  member_id   uuid NOT NULL REFERENCES identity.organization_member(member_id),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, member_id)
);
CREATE INDEX IF NOT EXISTS landing_site_member_m ON market.landing_site_member (member_id);

-- ---------------------------------------------------------------- 3. งานลงสินค้า 1 คัน
CREATE SEQUENCE IF NOT EXISTS market.landing_seq;
CREATE TABLE IF NOT EXISTS market.landing (
  landing_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  landing_no      text NOT NULL UNIQUE DEFAULT 'LD-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.landing_seq')::text, 4, '0'),
  tail_id         uuid NOT NULL UNIQUE REFERENCES market.tail(tail_id),
  site_id         uuid NOT NULL REFERENCES market.landing_site(site_id),
  status          text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'accepted', 'declined', 'withdrawn')),
  driver_phone    text CHECK (driver_phone IS NULL OR driver_phone ~ '^\+?[0-9]{9,12}$'),
  ask_note        text CHECK (ask_note IS NULL OR char_length(ask_note) <= 300),
  agent_org_id    uuid REFERENCES identity.organization(org_id),                 -- ทีมที่รับงาน
  spot            text CHECK (spot IS NULL OR char_length(spot) <= 60),
  member_id       uuid REFERENCES identity.organization_member(member_id),       -- ผู้ประสานงานที่รับผิดชอบ
  decline_reason  text CHECK (decline_reason IS NULL OR char_length(decline_reason) <= 300),
  answered_by     text,
  answered_at     timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT landing_taken CHECK (status <> 'accepted' OR (agent_org_id IS NOT NULL AND answered_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS landing_by_site ON market.landing (site_id, status);

-- ---------------------------------------------------------------- 4. แยกเกรด
CREATE TABLE IF NOT EXISTS market.landing_grade (
  tail_line_id  uuid PRIMARY KEY REFERENCES market.tail_line(tail_line_id) ON DELETE CASCADE,
  landing_id    uuid NOT NULL REFERENCES market.landing(landing_id),
  grades        jsonb NOT NULL,                                                  -- [{ name, qty }] รวมกันเท่ากับจำนวนดี (นับได้ − เสียหาย)
  actor         text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON market.landing_site, market.landing, market.landing_grade TO agrolink_app;
GRANT DELETE ON market.landing_grade TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.landing_site_member TO agrolink_app;
GRANT USAGE ON SEQUENCE market.landing_seq TO agrolink_app;

SELECT 'พร้อมใช้: ศูนย์ลงสินค้า' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'market' AND tablename LIKE 'landing%') AS landing_tables,
       (SELECT count(*) FROM identity.role WHERE role_code = 'agent.dock') AS new_role, (SELECT count(*) FROM market.landing_site) AS sites;
