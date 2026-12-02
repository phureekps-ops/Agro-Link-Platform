-- AgroLink WorkOS — Organization Performance & Intelligence System (Phase 1 Core MVP)
-- ระบบบริหารงานภายในบริษัท ภักดี คอร์ปอเรชั่น จำกัด — ตาม AgroLink_WorkOS_Developer_Specification v1.0 (2 ธ.ค. 2569)
--
--   แยกจากข้อมูลผู้ใช้ภายนอกของแพลตฟอร์ม: schema workos ของตัวเอง ผู้ใช้เข้าด้วย Google (@agrolinkthai.com)
--   token ของ WorkOS ใช้กับ API ของแพลตฟอร์มไม่ได้ และ token ของแพลตฟอร์มใช้กับ WorkOS ไม่ได้
--
--   department      โครงสร้างองค์กร (CEO office, PMO, 4 ฝ่าย)
--   app_user        บุคลากร + บทบาท (board/ceo/ceo_assistant/pmo/director/employee/finance) + ผู้ดูแลระบบ
--   project / milestone             โครงการและหลักไมล์ (planned / forecast / actual)
--   task / task_dependency / task_update   งาน ผู้รับผิดชอบ ผู้ตรวจรับ สถานะ ความคืบหน้า ผลการตรวจรับ
--   evidence        หลักฐานผลงาน (ไฟล์ใน object storage หรือลิงก์ Google Drive)
--   kpi / kpi_result                นิยาม KPI (สูตร หน่วย ทิศทาง แหล่งข้อมูล version) และผลรายรอบ + การอนุมัติ
--   risk            ทะเบียนความเสี่ยง/ประเด็นปัญหา
--   decision        เรื่องรอผู้บริหารตัดสินใจ
--   audit_log       ทุกการสร้าง/แก้ไข/อนุมัติ (เพิ่มได้อย่างเดียว ผู้ใช้แก้ย้อนหลังไม่ได้)
--
-- ไม่มีสิทธิ์ DELETE สำหรับ agrolink_app — ยกเลิกด้วยสถานะ cancelled / active=false แทน · รันซ้ำได้
-- ============================================================================
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS workos;
GRANT USAGE ON SCHEMA workos TO agrolink_app;

CREATE TABLE IF NOT EXISTS workos.department (
  department_id     uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  code              text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  name              text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  name_en           text CHECK (name_en IS NULL OR length(name_en) <= 160),
  director_user_id  uuid,
  parent_id         uuid REFERENCES workos.department(department_id),
  sort_order        int NOT NULL DEFAULT 0,
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workos.app_user (
  user_id        uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  email          text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  google_sub     text UNIQUE,
  display_name   text NOT NULL CHECK (length(display_name) BETWEEN 2 AND 160),
  employee_id    text CHECK (employee_id IS NULL OR length(employee_id) <= 40),
  position       text CHECK (position IS NULL OR length(position) <= 200),
  department_id  uuid REFERENCES workos.department(department_id),
  role           text NOT NULL DEFAULT 'employee'
                 CHECK (role IN ('board', 'ceo', 'ceo_assistant', 'pmo', 'director', 'employee', 'finance')),
  is_admin       boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_workos_user_email ON workos.app_user (email);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'department_director_fk') THEN
    ALTER TABLE workos.department ADD CONSTRAINT department_director_fk FOREIGN KEY (director_user_id) REFERENCES workos.app_user(user_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS workos.project (
  project_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  code            text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,24}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  description     text CHECK (description IS NULL OR length(description) <= 4000),
  department_id   uuid REFERENCES workos.department(department_id),
  sponsor_id      uuid REFERENCES workos.app_user(user_id),
  manager_id      uuid REFERENCES workos.app_user(user_id),
  start_date      date,
  end_date        date,
  status          text NOT NULL DEFAULT 'planning'
                  CHECK (status IN ('planning', 'on_track', 'at_risk', 'delayed', 'on_hold', 'completed', 'cancelled')),
  status_note     text CHECK (status_note IS NULL OR length(status_note) <= 1000),
  created_by      uuid NOT NULL REFERENCES workos.app_user(user_id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS workos.milestone (
  milestone_id    uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  project_id      uuid NOT NULL REFERENCES workos.project(project_id),
  name            text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  owner_id        uuid REFERENCES workos.app_user(user_id),
  planned_date    date NOT NULL,
  forecast_date   date,
  actual_date     date,
  status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'done', 'cancelled')),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workos_milestone_project ON workos.milestone (project_id, planned_date);

CREATE SEQUENCE IF NOT EXISTS workos.task_seq;
CREATE TABLE IF NOT EXISTS workos.task (
  task_id              uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  code                 text NOT NULL UNIQUE DEFAULT ('T-' || lpad(nextval('workos.task_seq')::text, 5, '0')),
  title                text NOT NULL CHECK (length(title) BETWEEN 2 AND 300),
  description          text CHECK (description IS NULL OR length(description) <= 8000),
  acceptance_criteria  text CHECK (acceptance_criteria IS NULL OR length(acceptance_criteria) <= 4000),
  project_id           uuid REFERENCES workos.project(project_id),
  milestone_id         uuid REFERENCES workos.milestone(milestone_id),
  department_id        uuid NOT NULL REFERENCES workos.department(department_id),
  assignee_id          uuid REFERENCES workos.app_user(user_id),
  reviewer_id          uuid REFERENCES workos.app_user(user_id),
  kpi_id               uuid,
  start_date           date,
  due_date             date,
  priority             text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  status               text NOT NULL DEFAULT 'not_started'
                       CHECK (status IN ('not_started', 'in_progress', 'pending_review', 'changes_requested', 'completed', 'on_hold', 'cancelled')),
  progress_pct         smallint NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  evidence_required    boolean NOT NULL DEFAULT true,
  blocked_reason       text CHECK (blocked_reason IS NULL OR length(blocked_reason) <= 1000),
  source               text NOT NULL DEFAULT 'assignment' CHECK (source IN ('assignment', 'directive', 'self')),
  created_by           uuid NOT NULL REFERENCES workos.app_user(user_id),
  completed_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (reviewer_id IS NULL OR assignee_id IS NULL OR reviewer_id <> assignee_id),
  CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_workos_task_assignee ON workos.task (assignee_id, status);
CREATE INDEX IF NOT EXISTS idx_workos_task_dept ON workos.task (department_id, status);
CREATE INDEX IF NOT EXISTS idx_workos_task_project ON workos.task (project_id);

CREATE TABLE IF NOT EXISTS workos.task_dependency (
  task_id        uuid NOT NULL REFERENCES workos.task(task_id),
  depends_on_id  uuid NOT NULL REFERENCES workos.task(task_id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);

CREATE TABLE IF NOT EXISTS workos.task_update (
  update_id      bigserial PRIMARY KEY,
  task_id        uuid NOT NULL REFERENCES workos.task(task_id),
  author_id      uuid NOT NULL REFERENCES workos.app_user(user_id),
  kind           text NOT NULL CHECK (kind IN ('progress', 'status', 'review', 'comment')),
  status_from    text,
  status_to      text,
  review_result  text CHECK (review_result IS NULL OR review_result IN ('approved', 'changes_requested', 'rejected')),
  progress_pct   smallint CHECK (progress_pct IS NULL OR progress_pct BETWEEN 0 AND 100),
  hours          numeric(6,2) CHECK (hours IS NULL OR hours BETWEEN 0 AND 1000),
  note           text CHECK (note IS NULL OR length(note) <= 4000),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workos_task_update_task ON workos.task_update (task_id, update_id);

CREATE TABLE IF NOT EXISTS workos.evidence (
  evidence_id    uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  entity_type    text NOT NULL CHECK (entity_type IN ('task', 'kpi_result', 'milestone')),
  entity_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('file', 'link')),
  url            text CHECK (url IS NULL OR (url ~ '^https://' AND length(url) <= 1000)),
  storage_path   text,
  file_name      text CHECK (file_name IS NULL OR length(file_name) <= 200),
  content_type   text,
  byte_size      int,
  sha256_hash    text,
  description    text CHECK (description IS NULL OR length(description) <= 1000),
  uploaded_by    uuid NOT NULL REFERENCES workos.app_user(user_id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'link' AND url IS NOT NULL) OR (kind = 'file' AND storage_path IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_workos_evidence_entity ON workos.evidence (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS workos.kpi (
  kpi_id             uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  code               text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,24}$'),
  name               text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  description        text CHECK (description IS NULL OR length(description) <= 2000),
  level              text NOT NULL DEFAULT 'department' CHECK (level IN ('company', 'department', 'individual')),
  department_id      uuid REFERENCES workos.department(department_id),
  owner_id           uuid REFERENCES workos.app_user(user_id),
  approver_id        uuid REFERENCES workos.app_user(user_id),
  unit               text NOT NULL CHECK (length(unit) BETWEEN 1 AND 40),
  direction          text NOT NULL DEFAULT 'higher' CHECK (direction IN ('higher', 'lower')),
  formula            text NOT NULL CHECK (length(formula) BETWEEN 2 AND 1000),
  source             text CHECK (source IS NULL OR length(source) <= 300),
  frequency          text NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'quarterly')),
  evidence_required  boolean NOT NULL DEFAULT true,
  weight             numeric(5,2) NOT NULL DEFAULT 1 CHECK (weight > 0 AND weight <= 100),
  version            int NOT NULL DEFAULT 1,
  active             boolean NOT NULL DEFAULT true,
  created_by         uuid NOT NULL REFERENCES workos.app_user(user_id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (level = 'company' OR department_id IS NOT NULL),
  CHECK (level <> 'individual' OR owner_id IS NOT NULL)
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_kpi_fk') THEN
    ALTER TABLE workos.task ADD CONSTRAINT task_kpi_fk FOREIGN KEY (kpi_id) REFERENCES workos.kpi(kpi_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS workos.kpi_result (
  result_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  kpi_id         uuid NOT NULL REFERENCES workos.kpi(kpi_id),
  period         text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$'),
  target         numeric(18,4),
  actual         numeric(18,4),
  achievement    numeric(9,2),
  kpi_version    int NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
  note           text CHECK (note IS NULL OR length(note) <= 2000),
  review_note    text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  submitted_by   uuid REFERENCES workos.app_user(user_id),
  submitted_at   timestamptz,
  approved_by    uuid REFERENCES workos.app_user(user_id),
  approved_at    timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kpi_id, period)
);

CREATE TABLE IF NOT EXISTS workos.risk (
  record_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  type           text NOT NULL CHECK (type IN ('risk', 'issue')),
  title          text NOT NULL CHECK (length(title) BETWEEN 2 AND 300),
  project_id     uuid REFERENCES workos.project(project_id),
  department_id  uuid REFERENCES workos.department(department_id),
  severity       text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  impact         text CHECK (impact IS NULL OR length(impact) <= 2000),
  mitigation     text CHECK (mitigation IS NULL OR length(mitigation) <= 2000),
  owner_id       uuid REFERENCES workos.app_user(user_id),
  due_date       date,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'mitigating', 'escalated', 'closed')),
  created_by     uuid NOT NULL REFERENCES workos.app_user(user_id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workos.decision (
  decision_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  title            text NOT NULL CHECK (length(title) BETWEEN 2 AND 300),
  context          text CHECK (context IS NULL OR length(context) <= 4000),
  impact           text CHECK (impact IS NULL OR length(impact) <= 2000),
  options          text CHECK (options IS NULL OR length(options) <= 4000),
  department_id    uuid REFERENCES workos.department(department_id),
  project_id       uuid REFERENCES workos.project(project_id),
  proposed_by      uuid NOT NULL REFERENCES workos.app_user(user_id),
  due_date         date,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'decided', 'deferred', 'cancelled')),
  decision_note    text CHECK (decision_note IS NULL OR length(decision_note) <= 4000),
  decided_by       uuid REFERENCES workos.app_user(user_id),
  decided_at       timestamptz,
  action_owner_id  uuid REFERENCES workos.app_user(user_id),
  action_due       date,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workos.audit_log (
  audit_id     bigserial PRIMARY KEY,
  actor_id     uuid,
  action       text NOT NULL,
  entity_type  text NOT NULL,
  entity_id    text,
  before_value jsonb,
  after_value  jsonb,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workos_audit_entity ON workos.audit_log (entity_type, entity_id, audit_id DESC);

-- โครงสร้างองค์กรตั้งต้น (AgroLink Management Structure) — ชื่อบุคลากรเพิ่มในหน้า Administration
INSERT INTO workos.department (code, name, name_en, sort_order) VALUES
  ('CEO', 'สำนักกรรมการผู้จัดการ', 'Office of the Managing Director', 0),
  ('PMO', 'สำนักบริหารโครงการ (PMO)', 'Project Management Office', 1),
  ('BD', 'ฝ่าย 1 พัฒนาธุรกิจและพันธมิตรเชิงกลยุทธ์', 'Business Development & Strategic Partnership', 2),
  ('TECH', 'ฝ่าย 2 เทคโนโลยี AI และข้อมูล', 'Technology, AI & Data Intelligence', 3),
  ('COOP', 'ฝ่าย 3 ปฏิบัติการสหกรณ์และงานภาคสนาม', 'Cooperative Operations & Field Implementation', 4),
  ('FIN', 'ฝ่าย 4 การเงินและบริหารองค์กร', 'Finance & Corporate Administration', 5)
ON CONFLICT (code) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON workos.department, workos.app_user, workos.project, workos.milestone, workos.task,
  workos.task_dependency, workos.kpi, workos.kpi_result, workos.risk, workos.decision TO agrolink_app;
GRANT SELECT, INSERT ON workos.task_update, workos.evidence, workos.audit_log TO agrolink_app;
GRANT USAGE ON SEQUENCE workos.task_seq, workos.task_update_update_id_seq, workos.audit_log_audit_id_seq TO agrolink_app;
-- ความเชื่อมโยงระหว่างงานเป็นตารางเชื่อมล้วน: ลบได้ (ทุกการเพิ่ม/ลบบันทึกใน audit_log)
GRANT DELETE ON workos.task_dependency TO agrolink_app;
