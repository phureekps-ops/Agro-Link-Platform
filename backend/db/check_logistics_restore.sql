-- ============================================================
-- ตรวจฐานข้อมูลหลังกู้คืน (อ่านอย่างเดียว ไม่แก้ข้อมูล) — ระบบขนส่งรวม ช่วง 10
-- ใช้กับฐานข้อมูลใหม่ที่กู้คืนแล้ว เทียบกับฐานข้อมูลจริงก่อนสลับระบบ
--   ช่องแรก  ข้อมูลล่าสุดก่อนเวลากู้คืนกี่นาที (เป้าไม่เกิน 15 นาทีนับจากเหตุ)
--   ช่องสอง  จำนวนรายการหลัก · ช่องสาม ส่วนประกอบที่ต้องครบ (ต้องเป็น ok ทุกแถว ถ้ามี FAIL อย่าสลับมาใช้)
-- ============================================================
\pset footer off
SELECT 'ข้อมูลล่าสุด' AS "1", w.what AS "เรื่อง", to_char(w.at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI:SS') AS "เวลาไทย", round(extract(epoch FROM now() - w.at) / 60, 1) AS "ผ่านมา (นาที)" FROM (
  SELECT 'เหตุการณ์ของงาน' AS what, max(created_at) AS at FROM procurement.transport_job_event UNION ALL SELECT 'พิกัดรถ', max(recorded_at) FROM procurement.transport_job_location
  UNION ALL SELECT 'การจ่ายเงิน', max(created_at) FROM logistics.settlement_payment UNION ALL SELECT 'คำสั่งจากคู่ค้า API', max(created_at) FROM logistics.api_log) w;
SELECT 'จำนวนรายการ' AS "2", x.* FROM (
  SELECT 'องค์กร' AS "ตาราง", count(*) AS "จำนวน" FROM identity.organization UNION ALL SELECT 'งานเรียกรถ', count(*) FROM procurement.transport_job UNION ALL SELECT 'ประวัติงาน', count(*) FROM procurement.transport_job_event UNION ALL SELECT 'พิกัด', count(*) FROM procurement.transport_job_location
  UNION ALL SELECT 'ปฏิทินจอง', count(*) FROM logistics.resource_booking UNION ALL SELECT 'หลักฐาน', count(*) FROM logistics.work_proof UNION ALL SELECT 'ไฟล์แนบ', count(*) FROM logistics.work_file UNION ALL SELECT 'ยอดเงิน', count(*) FROM logistics.settlement UNION ALL SELECT 'การจ่าย', count(*) FROM logistics.settlement_payment UNION ALL SELECT 'กุญแจ API', count(*) FROM logistics.api_key) x;
SELECT 'ส่วนประกอบ' AS "3", c.name AS "รายการ", CASE WHEN c.ok THEN 'ok' ELSE 'FAIL - do not switch' END AS "ผล" FROM (
  SELECT 'กันจองรถซ้ำเวลา (exclusion constraint)' AS name, EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'logistics.resource_booking'::regclass AND contype = 'x') AS ok
  UNION ALL SELECT 'trigger ของงานเรียกรถครบ', (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'procurement.transport_job'::regclass AND NOT tgisinternal) >= 9
  UNION ALL SELECT 'trigger เหตุการณ์คู่ค้า', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_api_job')
  UNION ALL SELECT 'บทบาทของแอป (agrolink_app)', EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agrolink_app')
  UNION ALL SELECT 'แอปอ่านงานได้', has_table_privilege('agrolink_app', 'procurement.transport_job', 'SELECT, INSERT, UPDATE')
  UNION ALL SELECT 'แยกข้อมูลรายองค์กร (RLS) เปิดอยู่', (SELECT count(*) FROM pg_class WHERE relrowsecurity) > 0
  UNION ALL SELECT 'ลำดับเลขงานไม่ย้อน', (SELECT last_value FROM procurement.transport_job_seq) >= COALESCE((SELECT max(substring(job_no FROM '^TJ-\d{6}-(\d+)$')::bigint) FROM procurement.transport_job), 0)) c;
