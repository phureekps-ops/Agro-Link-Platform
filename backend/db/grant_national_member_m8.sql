-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 8 — ศูนย์บัญชาการและความปลอดภัย — 2026-12
--   1. platform_admin.duties  หน้าที่ของผู้ดูแลแต่ละคน (lib/adminDuty.js) · ผู้ดูแลเดิมทุกคน = owner (สิทธิ์เท่าเดิม)
--   2. data_export            คำขอไฟล์รายชื่อสมาชิก: มีวัตถุประสงค์ ผู้อนุมัติต้องเป็นคนละคน หมดอายุ จำกัดจำนวนครั้ง บันทึกทุกครั้งที่ดาวน์โหลด
--   3. retention_policy       อายุการเก็บบันทึก · เริ่มต้น "ปิด" ทุกข้อ — ไม่ลบอะไรจนกว่าผู้ดูแลจะเปิดเอง · ไม่รวมข้อมูลสมาชิก ธุรกรรม และการเงิน
--   4. restore_drill          บันทึกการซ้อมกู้คืนฐานข้อมูล
--   5. acceptance             ผลตรวจรับ 15 ข้อ
--   6. access_summary         สรุปว่าใครเปิดดูข้อมูลอะไร (จาก audit.access_log)
-- รันหลัง grant_national_member_m7.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('provincial.share_policy') IS NULL THEN RAISE EXCEPTION 'run grant_national_member_m7.sql first / ต้องรัน grant_national_member_m7.sql ก่อน'; END IF;
  IF to_regclass('authn.platform_admin') IS NULL THEN RAISE EXCEPTION 'run grant_auth_login.sql first / ต้องรัน grant_auth_login.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หน้าที่ของผู้ดูแล
ALTER TABLE authn.platform_admin ADD COLUMN IF NOT EXISTS duties text[] NOT NULL DEFAULT '{owner}';
ALTER TABLE authn.platform_admin DROP CONSTRAINT IF EXISTS platform_admin_duties;
ALTER TABLE authn.platform_admin ADD CONSTRAINT platform_admin_duties
  CHECK (cardinality(duties) BETWEEN 1 AND 8 AND duties <@ ARRAY['owner', 'members', 'market', 'transport', 'finance', 'field', 'privacy', 'viewer']);

-- ---------------------------------------------------------------- 2. คำขอไฟล์รายชื่อ
CREATE SEQUENCE IF NOT EXISTS security.data_export_seq;
CREATE TABLE IF NOT EXISTS security.data_export (
  export_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  export_no      text NOT NULL UNIQUE DEFAULT 'EX-' || lpad(nextval('security.data_export_seq')::text, 5, '0'),
  office         text NOT NULL,                                    -- 'hq' หรือ org_id ของพันธมิตร
  agent_org_id   uuid REFERENCES identity.organization(org_id),
  regions        text[] NOT NULL CHECK (cardinality(regions) <= 77),   -- ว่าง = ทุกจังหวัด (เฉพาะส่วนกลาง)
  purpose        text NOT NULL,                                    -- รายการวัตถุประสงค์อยู่ใน lib/dataExport.js
  detail         text NOT NULL CHECK (char_length(detail) BETWEEN 10 AND 500),
  fields         text[] NOT NULL CHECK (cardinality(fields) BETWEEN 1 AND 12),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by   text NOT NULL,                                    -- admin:<id> · org:<id> · staff:<id>
  requested_name text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  estimate       integer NOT NULL DEFAULT 0,
  decided_by     text,
  decided_name   text,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  expires_at     timestamptz,
  max_downloads  integer NOT NULL DEFAULT 3 CHECK (max_downloads BETWEEN 1 AND 5),
  CONSTRAINT data_export_two_people CHECK (status <> 'approved' OR (decided_by IS NOT NULL AND decided_by <> requested_by AND expires_at IS NOT NULL)),
  CONSTRAINT data_export_office CHECK ((office = 'hq') = (agent_org_id IS NULL) AND (office = 'hq' OR (office = agent_org_id::text AND cardinality(regions) > 0)))
);
CREATE INDEX IF NOT EXISTS data_export_office_idx ON security.data_export (office, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS data_export_one_pending ON security.data_export (requested_by, purpose, regions) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS security.data_export_download (
  download_id  bigserial PRIMARY KEY,
  export_id    uuid NOT NULL REFERENCES security.data_export(export_id),
  actor        text NOT NULL,
  actor_name   text NOT NULL,
  rows         integer NOT NULL,
  sha256       text NOT NULL,
  ip_hash      text,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS data_export_download_idx ON security.data_export_download (export_id);

-- ---------------------------------------------------------------- 3. อายุการเก็บบันทึก
CREATE TABLE IF NOT EXISTS security.retention_policy (
  key         text PRIMARY KEY,
  title       text NOT NULL,
  detail      text NOT NULL,
  keep_days   integer NOT NULL,
  min_days    integer NOT NULL,
  enabled     boolean NOT NULL DEFAULT false,
  sort        integer NOT NULL,
  updated_by  text,
  updated_at  timestamptz,
  CONSTRAINT retention_min CHECK (keep_days BETWEEN min_days AND 3650)
);
INSERT INTO security.retention_policy (key, title, detail, keep_days, min_days, sort) VALUES
  ('login_codes', 'รหัส OTP และรหัสใช้ครั้งเดียว', 'รหัสที่หมดอายุแล้ว: OTP รหัสกู้บัญชี และรหัสเชื่อมบัญชี', 30, 7, 1),
  ('page_views', 'การเข้าชมเว็บไซต์', 'หน้าที่ถูกเปิดและค่าแฮชรายวันของผู้เข้าชม (ไม่มีชื่อ)', 400, 90, 2),
  ('truck_locations', 'พิกัดรถระหว่างงานขนส่ง', 'เฉพาะงานที่จบหรือยกเลิกแล้ว · ประวัติสถานะและหลักฐานรับส่งยังอยู่', 365, 90, 3),
  ('sent_notices', 'ข้อความแจ้งเตือนที่ส่งแล้ว', 'อีเมลแจ้งเปิดตลาดและข้อความแจ้งงานขนส่ง', 365, 90, 4),
  ('admin_actions', 'ประวัติการกระทำของผู้ดูแล', 'ใช้ตรวจย้อนหลังว่าใครทำอะไร', 1095, 365, 5),
  ('access_log', 'บันทึกการเปิดดูข้อมูล', 'ใช้ตรวจย้อนหลังว่าใครเปิดดูข้อมูลส่วนบุคคล', 1095, 365, 6)
ON CONFLICT (key) DO UPDATE SET title = EXCLUDED.title, detail = EXCLUDED.detail, min_days = EXCLUDED.min_days, sort = EXCLUDED.sort;
CREATE TABLE IF NOT EXISTS security.retention_run (
  run_id   bigserial PRIMARY KEY,
  key      text NOT NULL REFERENCES security.retention_policy(key),
  cutoff   timestamptz NOT NULL,
  deleted  bigint NOT NULL,
  actor    text NOT NULL,
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS retention_run_idx ON security.retention_run (key, at DESC);

/** นับ (p_delete = false) หรือลบ (true) บันทึกที่เกินอายุของข้อนั้น · ลบได้เฉพาะข้อที่เปิดอยู่ ครั้งละไม่เกิน 50,000 แถวต่อตาราง */
CREATE OR REPLACE FUNCTION security.retention_apply(p_key text, p_delete boolean, p_actor text DEFAULT 'system') RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE p security.retention_policy%ROWTYPE; v_cut timestamptz; v_total bigint := 0; v_n bigint; r record;
BEGIN
  SELECT * INTO p FROM security.retention_policy WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown retention key'; END IF;
  IF p_delete AND NOT p.enabled THEN RAISE EXCEPTION 'retention disabled' USING ERRCODE = 'check_violation'; END IF;
  v_cut := now() - make_interval(days => p.keep_days);
  FOR r IN SELECT * FROM (VALUES
      ('login_codes', 'authn.otp_challenge', 'x.expires_at < $1'),
      ('login_codes', 'authn.recovery_code', 'x.expires_at < $1'),
      ('login_codes', 'authn.exchange_code', 'x.expires_at < $1'),
      ('login_codes', 'membership.link_code', 'x.expires_at < $1'),
      ('page_views', 'traffic.page_view', 'x.viewed_at < $1'),
      ('truck_locations', 'procurement.transport_job_location', 'x.recorded_at < $1 AND EXISTS (SELECT 1 FROM procurement.transport_job j WHERE j.job_id = x.job_id AND j.status IN (''delivered'', ''completed'', ''cancelled''))'),
      ('sent_notices', 'procurement.market_notice', 'x.created_at < $1 AND x.status <> ''pending'''),
      ('sent_notices', 'logistics.work_notice', 'x.created_at < $1 AND x.sent_at IS NOT NULL'),
      ('admin_actions', 'authn.admin_action_log', 'x.at < $1'),
      ('access_log', 'audit.access_log', 'x.occurred_at < $1')) v(k, tbl, cond) WHERE v.k = p_key AND to_regclass(v.tbl) IS NOT NULL
  LOOP
    IF p_delete THEN EXECUTE format('DELETE FROM %s WHERE ctid = ANY (ARRAY(SELECT x.ctid FROM %s x WHERE %s LIMIT 50000))', r.tbl, r.tbl, r.cond) USING v_cut; GET DIAGNOSTICS v_n = ROW_COUNT;
    ELSE EXECUTE format('SELECT count(*) FROM %s x WHERE %s', r.tbl, r.cond) INTO v_n USING v_cut; END IF;
    v_total := v_total + v_n;
  END LOOP;
  IF p_delete AND v_total > 0 THEN INSERT INTO security.retention_run (key, cutoff, deleted, actor) VALUES (p_key, v_cut, v_total, p_actor); END IF;
  RETURN v_total;
END $$;

-- ---------------------------------------------------------------- 4. ซ้อมกู้คืน
CREATE TABLE IF NOT EXISTS security.restore_drill (
  drill_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drilled_on   date NOT NULL,
  restored_to  timestamptz NOT NULL,                               -- เวลาที่เลือกกู้คืน
  minutes      integer NOT NULL CHECK (minutes BETWEEN 1 AND 10080),   -- ใช้เวลากี่นาทีจนตรวจเสร็จ
  passed       boolean NOT NULL,
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  recorded_by  text NOT NULL,
  recorded_name text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 5. ตรวจรับ 15 ข้อ (ข้อความอยู่ใน lib/acceptance.js)
CREATE TABLE IF NOT EXISTS security.acceptance (
  entry_id    bigserial PRIMARY KEY,
  item_no     smallint NOT NULL CHECK (item_no BETWEEN 1 AND 15),
  passed      boolean NOT NULL,
  note        text NOT NULL CHECK (char_length(note) BETWEEN 3 AND 500),
  actor       text NOT NULL,
  actor_name  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS acceptance_item ON security.acceptance (item_no, entry_id DESC);

-- ---------------------------------------------------------------- 6. ใครเปิดดูอะไร
CREATE INDEX IF NOT EXISTS access_log_time ON audit.access_log (occurred_at);
CREATE OR REPLACE FUNCTION security.access_summary(p_days integer) RETURNS TABLE (subject_type text, subject_id uuid, resource_type text, reads bigint, last_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.subject_type, a.subject_id, a.resource_type, count(*), max(a.occurred_at) FROM audit.access_log a
   WHERE a.action = 'read' AND a.occurred_at >= now() - make_interval(days => LEAST(GREATEST(p_days, 1), 365))
     AND (a.resource_type IN ('membership.follow_up', 'membership.member', 'membership.training', 'identity.farmer', 'provincial.members', 'provincial.lead', 'storage.file_object', 'security.data_export'))
   GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 200;
$$;

REVOKE ALL ON FUNCTION security.retention_apply(text, boolean, text), security.access_summary(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.retention_apply(text, boolean, text), security.access_summary(integer) TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON security.data_export TO agrolink_app;
GRANT SELECT, INSERT ON security.data_export_download, security.restore_drill, security.acceptance TO agrolink_app;
GRANT SELECT, UPDATE ON security.retention_policy TO agrolink_app;
GRANT SELECT ON security.retention_run TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE security.data_export_seq, security.data_export_download_download_id_seq, security.acceptance_entry_id_seq TO agrolink_app;

SELECT 'พร้อมใช้: ศูนย์บัญชาการและความปลอดภัย' AS result, (SELECT count(*) FROM authn.platform_admin WHERE active) AS admins, (SELECT count(*) FROM authn.platform_admin WHERE 'owner' = ANY(duties)) AS owners,
       (SELECT count(*) FROM security.retention_policy WHERE enabled) AS retention_enabled;
