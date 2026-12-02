-- AgroLink WorkOS — Phase 3 (Intelligence): KPI อัตโนมัติจากข้อมูลแพลตฟอร์ม · Management Brief · รายงานมาตรฐาน PDF/Excel
-- ต่อจาก grant_workos.sql และ grant_workos_phase2.sql · ตาม Developer Specification §7, §13, §14, §16 · รันซ้ำได้
--
--   kpi.auto_metric             ตัวชี้วัดที่ระบบคำนวณเอง (src/lib/workosMetrics.js) — ผู้ใช้แก้ "ผลจริง" ไม่ได้
--   kpi_result.actual_source    manual | auto · computed_at · compute_detail (ส่วนประกอบของตัวเลข ตรวจย้อนได้)
--   setting metric_*            นิยามตั้งต้นของ GMV / Active และองค์กรทดสอบที่ตัดออก (แก้ได้ที่ Administration)
--   report_log                  ประวัติการออกรายงาน (ใคร รายงานอะไร ช่วงไหน รูปแบบไหน)
--
-- WorkOS อ่านตารางของแพลตฟอร์มแบบนับรวมเท่านั้น (ไม่คัดลอกข้อมูลรายบุคคลมาเก็บ)
-- ============================================================================
SET client_min_messages = warning;

ALTER TABLE workos.kpi ADD COLUMN IF NOT EXISTS auto_metric text;
DO $$ BEGIN
  ALTER TABLE workos.kpi DROP CONSTRAINT IF EXISTS kpi_auto_metric_check;
  ALTER TABLE workos.kpi ADD CONSTRAINT kpi_auto_metric_check CHECK (auto_metric IS NULL OR auto_metric IN (
    'platform.gmv', 'platform.coops_active', 'platform.farmers_active', 'platform.coops_verified', 'platform.coops_new',
    'platform.farmers_registered', 'platform.milk_kg', 'workos.on_time_completion', 'workos.overdue_tasks',
    'finance.budget_variance', 'finance.doc_completeness', 'finance.cash_position'));
END $$;

ALTER TABLE workos.kpi_result ADD COLUMN IF NOT EXISTS actual_source text NOT NULL DEFAULT 'manual';
ALTER TABLE workos.kpi_result ADD COLUMN IF NOT EXISTS computed_at timestamptz;
ALTER TABLE workos.kpi_result ADD COLUMN IF NOT EXISTS compute_detail jsonb;
DO $$ BEGIN
  ALTER TABLE workos.kpi_result DROP CONSTRAINT IF EXISTS kpi_result_actual_source_check;
  ALTER TABLE workos.kpi_result ADD CONSTRAINT kpi_result_actual_source_check CHECK (actual_source IN ('manual', 'auto'));
END $$;

INSERT INTO workos.setting (key, value) VALUES
  ('metric_gmv_flows', '["dairy_milk", "marketplace", "produce", "mushroom"]'),
  ('metric_active_flows', '["dairy_milk", "marketplace", "mushroom"]'),
  ('metric_exclude_orgs', '[]'),
  ('weekly_brief_enabled', 'true')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS workos.report_log (
  report_log_id  bigserial PRIMARY KEY,
  report_type    text NOT NULL CHECK (report_type IN ('ceo-weekly', 'department-monthly', 'project-status', 'employee-performance', 'finance-monthly')),
  format         text NOT NULL CHECK (format IN ('pdf', 'xlsx', 'email')),
  params         jsonb,
  generated_by   uuid REFERENCES workos.app_user(user_id),
  generated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workos_report_log ON workos.report_log (generated_at DESC);

GRANT SELECT, INSERT ON workos.report_log TO agrolink_app;
GRANT USAGE ON SEQUENCE workos.report_log_report_log_id_seq TO agrolink_app;
