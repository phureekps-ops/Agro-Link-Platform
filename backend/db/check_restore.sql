-- ============================================================
-- ตรวจฐานข้อมูลหลังกู้คืน ทั้งระบบ (อ่านอย่างเดียว ไม่แก้ข้อมูล) — ระบบสมาชิกระดับประเทศ ช่วง 8
-- รันสองครั้ง: 1) กับฐานข้อมูลจริง  2) กับฐานข้อมูลใหม่ที่กู้คืนมา แล้วเทียบช่องสอง
--   ช่องแรก  ข้อมูลล่าสุดของฐานนี้ (ตัวที่กู้คืนต้องใกล้เวลาที่เลือกกู้คืน)
--   ช่องสอง  จำนวนรายการหลัก (ตัวที่กู้คืนต้องเท่ากับหรือน้อยกว่าของจริงเล็กน้อย ตามเวลาที่เลือก)
--   ช่องสาม  ต้องเป็น ok ทุกแถว ถ้ามี FAIL อย่าสลับมาใช้
-- ============================================================
\pset footer off
SELECT 'Latest data' AS "1", w.what AS "item", to_char(w.at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI') AS "Thai time", round(extract(epoch FROM now() - w.at) / 60) AS "minutes ago" FROM (
  SELECT 'member' AS what, max(created_at) AS at FROM membership.member UNION ALL SELECT 'access log', max(occurred_at) FROM audit.access_log UNION ALL SELECT 'admin action', max(at) FROM authn.admin_action_log
  UNION ALL SELECT 'market order', max(requested_at) FROM marketplace.product_order UNION ALL SELECT 'transport job', max(created_at) FROM procurement.transport_job) w;
SELECT 'Counts' AS "2", x.* FROM (
  SELECT 'members' AS "item", count(*) AS "rows" FROM membership.member UNION ALL SELECT 'consents', count(*) FROM membership.consent UNION ALL SELECT 'farmers', count(*) FROM identity.farmer UNION ALL SELECT 'organizations', count(*) FROM identity.organization
  UNION ALL SELECT 'admins', count(*) FROM authn.platform_admin UNION ALL SELECT 'market orders', count(*) FROM marketplace.product_order UNION ALL SELECT 'transport jobs', count(*) FROM procurement.transport_job UNION ALL SELECT 'invoices', count(*) FROM procurement.invoice
  UNION ALL SELECT 'partner territories', count(*) FROM provincial.territory UNION ALL SELECT 'partner statements', count(*) FROM provincial.statement UNION ALL SELECT 'files', count(*) FROM storage.file_object
  UNION ALL SELECT 'tables', count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') UNION ALL SELECT 'functions', count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
  UNION ALL SELECT 'triggers', count(*) FROM pg_trigger WHERE NOT tgisinternal) x;
SELECT 'Checks' AS "3", c.name AS "item", CASE WHEN c.ok THEN 'ok' ELSE 'FAIL - do not switch' END AS "result" FROM (
  SELECT 'app role agrolink_app exists' AS name, EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agrolink_app') AS ok
  UNION ALL SELECT 'this login can act as agrolink_app', pg_has_role(current_user, 'agrolink_app', 'MEMBER')
  UNION ALL SELECT 'app can read and write members', has_table_privilege('agrolink_app', 'membership.member', 'SELECT') AND has_table_privilege('agrolink_app', 'membership.consent', 'INSERT')
  UNION ALL SELECT 'row level security is on', (SELECT count(*) FROM pg_class WHERE relrowsecurity) > 0
  UNION ALL SELECT '77 provinces', (SELECT count(*) FROM registry.province) = 77
  UNION ALL SELECT 'every farmer and organization has a member number', NOT EXISTS (SELECT 1 FROM (SELECT 'farmer' AS t, farmer_id AS i FROM identity.farmer UNION ALL SELECT 'organization', org_id FROM identity.organization) s WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = s.t AND a.subject_id = s.i AND a.relation = 'self' AND (a.ended_at IS NULL OR a.ended_by = 'account_delete')))
  UNION ALL SELECT 'member numbers are unique', (SELECT count(*) = count(DISTINCT member_code) FROM membership.member)
  UNION ALL SELECT 'statement totals match their lines', NOT EXISTS (SELECT 1 FROM provincial.statement s WHERE s.status <> 'void' AND s.share_total <> COALESCE((SELECT sum(l.share_amount) FROM provincial.statement_line l WHERE l.statement_id = s.statement_id), 0))
  UNION ALL SELECT 'approved statements are locked (trigger)', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'statement_line_guard' AND tgenabled = 'O') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'statement_frozen' AND tgenabled = 'O')
  UNION ALL SELECT 'truck double booking is blocked (constraint)', EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'logistics.resource_booking'::regclass AND contype = 'x')
  UNION ALL SELECT 'an owner admin can still log in', NOT EXISTS (SELECT 1 FROM authn.platform_admin) OR EXISTS (SELECT 1 FROM authn.platform_admin WHERE active AND mfa_enabled_at IS NOT NULL AND 'owner' = ANY(duties))
  UNION ALL SELECT 'no invalid index', NOT EXISTS (SELECT 1 FROM pg_index WHERE NOT indisvalid)
  UNION ALL SELECT 'no unvalidated constraint', NOT EXISTS (SELECT 1 FROM pg_constraint WHERE NOT convalidated)) c;
