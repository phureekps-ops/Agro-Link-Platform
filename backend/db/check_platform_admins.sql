-- ตรวจบัญชีผู้ดูแลระบบ (Platform Ops) — อ่านอย่างเดียว ไม่แก้ข้อมูล ไม่แสดงรหัสผ่านหรือคีย์ใด ๆ
-- วิธีรัน: tools\run-render-sql.bat backend\db\check_platform_admins.sql
BEGIN READ ONLY;

\echo '=== บัญชีผู้ดูแลระบบทั้งหมด ==='
SELECT email,
       display_name,
       active                                   AS ใช้งานอยู่,
       failed_count                             AS ใส่ผิดติดกัน,
       CASE WHEN locked_until > now()
            THEN ceil(extract(epoch FROM locked_until - now()) / 60)::int || ' นาที'
            ELSE '-' END                        AS ล็อกเหลือ,
       (mfa_enabled_at IS NOT NULL)             AS ตั้ง_2FA_แล้ว,
       must_change_password                     AS ต้องเปลี่ยนรหัส,
       to_char(last_login_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI') AS เข้าล่าสุด,
       to_char(created_at   AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI') AS สร้างเมื่อ
  FROM authn.platform_admin
 ORDER BY created_at;

\echo '=== เข้าสู่ระบบไม่สำเร็จ 10 ครั้งล่าสุด (เฉพาะอีเมลที่มีอยู่ในระบบ) ==='
SELECT to_char(l.at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI:SS') AS เวลา,
       a.email,
       l.status
  FROM authn.admin_action_log l
  LEFT JOIN authn.platform_admin a ON a.admin_id = l.admin_id
 WHERE l.method = 'LOGIN_FAIL'
 ORDER BY l.at DESC
 LIMIT 10;

ROLLBACK;
