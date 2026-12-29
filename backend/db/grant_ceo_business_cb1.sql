-- เมนูบริหารธุรกิจจังหวัดในพอร์ทัล CEO ช่วง 1: สวิตช์เปิดใช้ทีละองค์กร และคำขอสิทธิ์เพิ่ม
-- รันหลัง grant_provincial_multi_ceo_mc1.sql · รันซ้ำได้ · ไม่แก้จุดลงสินค้า ตู้ คำสั่งซื้อ คิวรถ หรือส่วนแบ่งเดิม
-- ทุกองค์กรเริ่มที่ปิด · อนุมัติคำขอไม่เปิดสิทธิ์ให้เอง ทีมงานเปิดบัญชีร้านค้าหรือจัดคิวที่หน้าเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.landing_site_member') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_landing_ld1.sql ก่อน'; END IF;
  IF to_regclass('provincial.member_ceo') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_multi_ceo_mc1.sql ก่อน'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS provincial.biz_org (
  org_id     uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  enabled    boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS provincial.biz_request (
  request_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no   text NOT NULL UNIQUE DEFAULT 'BR-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  capability   text NOT NULL CHECK (capability IN ('sell', 'queue')),            -- sell = ขายสินค้าเอง · queue = ให้ส่วนกลางจัดคิวรถให้
  site_id      uuid REFERENCES market.landing_site(site_id),                     -- ว่าง = ทั้งองค์กร
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by text NOT NULL,
  reviewed_by  text,
  reviewed_at  timestamptz,
  note         text CHECK (note IS NULL OR char_length(note) <= 500),            -- ผลที่ CEO เห็น
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('approved', 'rejected') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND note IS NOT NULL)),
  CHECK (reviewed_by IS DISTINCT FROM requested_by)
);
-- คำขอค้างได้ชุดเดียวต่อเรื่องและจุด
CREATE UNIQUE INDEX IF NOT EXISTS biz_request_one_open ON provincial.biz_request (org_id, capability, COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS biz_request_org ON provincial.biz_request (org_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON provincial.biz_org, provincial.biz_request TO agrolink_app;

SELECT 'พร้อมใช้: บริหารธุรกิจจังหวัด ช่วง 1' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'provincial' AND tablename IN ('biz_org', 'biz_request')) AS new_tables,
       (SELECT count(*) FROM provincial.biz_org WHERE enabled) AS enabled_orgs, (SELECT count(*) FROM provincial.biz_request) AS requests;
