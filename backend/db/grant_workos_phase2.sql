-- AgroLink WorkOS — Phase 2 (Performance): แจ้งเตือน · OKR · Finance basic · Business Pipeline
-- ต่อจาก grant_workos.sql (ต้องรันไฟล์นั้นก่อน) · ตาม Developer Specification §4 (โมดูล 06–08), §9, §10, §11, §13, §16
--
--   notification     แจ้งเตือนในระบบ (+ อีเมลถ้าตั้ง SMTP) · dedupe_key กันแจ้งซ้ำจากงานตั้งเวลา
--   setting          ค่าตั้งระบบ (เช่น แจ้งเตือนล่วงหน้ากี่วัน)
--   objective        OKR: Objective ที่ผูก KPI เป็น Key Results (kpi.objective_id)
--   budget           งบประมาณรายปี ฝ่าย/โครงการ/หมวด — CEO อนุมัติ
--   expense          คำขอเบิกจ่าย → อนุมัติตามวงเงิน → การเงินบันทึกจ่าย (เลขอ้างอิง + หลักฐาน)
--                    + รายการจ่ายจริงที่นำเข้าจากระบบบัญชี (import_batch ต้องมีผู้รับรองคนที่สอง)
--   approval_limit   วงเงินอนุมัติตามบทบาท (Delegation of Authority) — ยังไม่ตั้ง = CEO อนุมัติทุกยอด
--   cash_position    เงินสด ณ วันตัดยอด (ผู้บันทึก ≠ ผู้ตรวจ)
--   revenue_entry    รายได้รายเดือนตามแหล่งรายได้ 8 ประเภท (ผู้บันทึก ≠ ผู้รับรอง · แก้ตัวเลขที่รับรองแล้วด้วยรายการปรับปรุงเท่านั้น)
--   deal / deal_activity   Pipeline: Lead → Meeting → Proposal → Agreement → Activation → Revenue
--
-- ไม่มีสิทธิ์ DELETE · ยกเลิกด้วยสถานะ · audit_log บันทึกทุกการเปลี่ยนแปลง · รันซ้ำได้
-- ============================================================================
SET client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- แจ้งเตือน
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workos.notification (
  notification_id  bigserial PRIMARY KEY,
  user_id          uuid NOT NULL REFERENCES workos.app_user(user_id),
  kind             text NOT NULL CHECK (kind ~ '^[a-z_.]{2,60}$'),
  severity         text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  title            text NOT NULL CHECK (length(title) BETWEEN 2 AND 300),
  body             text CHECK (body IS NULL OR length(body) <= 2000),
  link             text CHECK (link IS NULL OR (link ~ '^#' AND length(link) <= 300)),
  entity_type      text,
  entity_id        text,
  dedupe_key       text CHECK (dedupe_key IS NULL OR length(dedupe_key) <= 200),
  read_at          timestamptz,
  emailed_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_workos_notification_dedupe ON workos.notification (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_workos_notification_user ON workos.notification (user_id, notification_id DESC);
CREATE INDEX IF NOT EXISTS idx_workos_notification_email ON workos.notification (created_at) WHERE emailed_at IS NULL;

ALTER TABLE workos.app_user ADD COLUMN IF NOT EXISTS email_notifications boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS workos.setting (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z_]{2,60}$'),
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES workos.app_user(user_id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO workos.setting (key, value) VALUES
  ('due_soon_days', '2'), ('review_reminder_days', '3'), ('decision_sla_days', '7'), ('deal_stale_days', '14')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- OKR
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workos.objective (
  objective_id   uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  title          text NOT NULL CHECK (length(title) BETWEEN 2 AND 300),
  description    text CHECK (description IS NULL OR length(description) <= 2000),
  level          text NOT NULL DEFAULT 'department' CHECK (level IN ('company', 'department', 'individual')),
  department_id  uuid REFERENCES workos.department(department_id),
  owner_id       uuid REFERENCES workos.app_user(user_id),
  period         text NOT NULL CHECK (period ~ '^[0-9]{4}(-Q[1-4])?$'),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'achieved', 'missed', 'dropped')),
  created_by     uuid NOT NULL REFERENCES workos.app_user(user_id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (level = 'company' OR department_id IS NOT NULL)
);
ALTER TABLE workos.kpi ADD COLUMN IF NOT EXISTS objective_id uuid REFERENCES workos.objective(objective_id);

-- ---------------------------------------------------------------------------
-- Finance basic
-- ---------------------------------------------------------------------------
-- หมวดค่าใช้จ่ายตั้งต้น — ต้อง map กับผังบัญชีจริงของบริษัท (Spec §13) ก่อนนำเข้าข้อมูลจากระบบบัญชี
--   personnel, operations, technology, marketing, travel, training, equipment, professional_fees, field_operations, other
CREATE TABLE IF NOT EXISTS workos.budget (
  budget_id        uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  fiscal_year      int NOT NULL CHECK (fiscal_year BETWEEN 2020 AND 2100),
  department_id    uuid NOT NULL REFERENCES workos.department(department_id),
  project_id       uuid REFERENCES workos.project(project_id),
  cost_category    text NOT NULL CHECK (cost_category IN ('personnel', 'operations', 'technology', 'marketing', 'travel', 'training',
                                                         'equipment', 'professional_fees', 'field_operations', 'other')),
  approved_amount  numeric(14,2) NOT NULL CHECK (approved_amount >= 0),
  note             text CHECK (note IS NULL OR length(note) <= 2000),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'closed')),
  review_note      text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  created_by       uuid NOT NULL REFERENCES workos.app_user(user_id),
  submitted_by     uuid REFERENCES workos.app_user(user_id),
  approved_by      uuid REFERENCES workos.app_user(user_id),
  approved_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> submitted_by)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_workos_budget_line ON workos.budget
  (fiscal_year, department_id, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid), cost_category)
  WHERE status <> 'rejected';

CREATE TABLE IF NOT EXISTS workos.approval_limit (
  role        text PRIMARY KEY CHECK (role IN ('ceo', 'director', 'finance', 'pmo')),
  max_amount  numeric(14,2) NOT NULL CHECK (max_amount >= 0),
  updated_by  uuid REFERENCES workos.app_user(user_id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workos.import_batch (
  batch_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  kind          text NOT NULL DEFAULT 'expense_actual' CHECK (kind IN ('expense_actual')),
  file_name     text CHECK (file_name IS NULL OR length(file_name) <= 200),
  row_count     int NOT NULL DEFAULT 0,
  total_amount  numeric(16,2) NOT NULL DEFAULT 0,
  note          text CHECK (note IS NULL OR length(note) <= 2000),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'certified', 'rejected')),
  uploaded_by   uuid NOT NULL REFERENCES workos.app_user(user_id),
  certified_by  uuid REFERENCES workos.app_user(user_id),
  certified_at  timestamptz,
  review_note   text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (certified_by IS NULL OR certified_by <> uploaded_by)
);

CREATE SEQUENCE IF NOT EXISTS workos.expense_seq;
CREATE TABLE IF NOT EXISTS workos.expense (
  expense_id       uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  code             text NOT NULL UNIQUE DEFAULT ('E-' || lpad(nextval('workos.expense_seq')::text, 5, '0')),
  title            text NOT NULL CHECK (length(title) BETWEEN 2 AND 300),
  description      text CHECK (description IS NULL OR length(description) <= 4000),
  department_id    uuid NOT NULL REFERENCES workos.department(department_id),
  project_id       uuid REFERENCES workos.project(project_id),
  budget_id        uuid REFERENCES workos.budget(budget_id),
  cost_category    text NOT NULL CHECK (cost_category IN ('personnel', 'operations', 'technology', 'marketing', 'travel', 'training',
                                                         'equipment', 'professional_fees', 'field_operations', 'other')),
  amount           numeric(14,2) NOT NULL CHECK (amount > 0),
  vendor           text CHECK (vendor IS NULL OR length(vendor) <= 200),
  needed_by        date,
  source           text NOT NULL DEFAULT 'request' CHECK (source IN ('request', 'import')),
  status           text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'paid', 'cancelled', 'pending_import')),
  requested_by     uuid NOT NULL REFERENCES workos.app_user(user_id),
  submitted_at     timestamptz,
  approved_by      uuid REFERENCES workos.app_user(user_id),
  approved_at      timestamptz,
  over_budget      boolean NOT NULL DEFAULT false,
  review_note      text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  paid_by          uuid REFERENCES workos.app_user(user_id),
  paid_on          date,
  transaction_ref  text CHECK (transaction_ref IS NULL OR length(transaction_ref) BETWEEN 2 AND 120),
  import_batch_id  uuid REFERENCES workos.import_batch(batch_id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK (paid_by IS NULL OR paid_by <> requested_by OR source = 'import'),
  CHECK (status <> 'paid' OR (transaction_ref IS NOT NULL AND paid_on IS NOT NULL)),
  CHECK (source <> 'import' OR import_batch_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_workos_expense_dept ON workos.expense (department_id, status);
CREATE INDEX IF NOT EXISTS idx_workos_expense_paid ON workos.expense (paid_on) WHERE status = 'paid';
CREATE UNIQUE INDEX IF NOT EXISTS uq_workos_expense_txref ON workos.expense (transaction_ref)
  WHERE transaction_ref IS NOT NULL AND status NOT IN ('cancelled', 'rejected');

CREATE TABLE IF NOT EXISTS workos.cash_position (
  cash_id       uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  as_of         date NOT NULL,
  account       text NOT NULL CHECK (length(account) BETWEEN 2 AND 120),
  amount        numeric(16,2) NOT NULL,
  note          text CHECK (note IS NULL OR length(note) <= 2000),
  status        text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'verified', 'rejected')),
  recorded_by   uuid NOT NULL REFERENCES workos.app_user(user_id),
  verified_by   uuid REFERENCES workos.app_user(user_id),
  verified_at   timestamptz,
  review_note   text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (verified_by IS NULL OR verified_by <> recorded_by)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_workos_cash ON workos.cash_position (as_of, account) WHERE status <> 'rejected';

-- แหล่งรายได้ 8 ประเภท (Dashboard concept): transaction_fee, membership, saas, advertising, data_ai, carbon_credit, value_added, international
CREATE TABLE IF NOT EXISTS workos.revenue_entry (
  revenue_id    uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  period        text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  source        text NOT NULL CHECK (source IN ('transaction_fee', 'membership', 'saas', 'advertising', 'data_ai', 'carbon_credit',
                                                'value_added', 'international')),
  kind          text NOT NULL DEFAULT 'entry' CHECK (kind IN ('entry', 'adjustment')),
  amount        numeric(16,2) NOT NULL,
  note          text CHECK (note IS NULL OR length(note) <= 2000),
  status        text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'certified', 'rejected')),
  recorded_by   uuid NOT NULL REFERENCES workos.app_user(user_id),
  certified_by  uuid REFERENCES workos.app_user(user_id),
  certified_at  timestamptz,
  review_note   text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (certified_by IS NULL OR certified_by <> recorded_by),
  CHECK (kind = 'adjustment' OR amount >= 0),
  CHECK (kind = 'entry' OR note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_workos_revenue_period ON workos.revenue_entry (period, source);
-- รายการปกติ 1 แถวต่อเดือนต่อแหล่ง (แก้ภายหลังด้วยรายการปรับปรุง)
CREATE UNIQUE INDEX IF NOT EXISTS uq_workos_revenue_entry ON workos.revenue_entry (period, source) WHERE kind = 'entry' AND status <> 'rejected';

-- หลักฐานใช้ตารางเดียวกับงาน/KPI — ขยายประเภทที่แนบได้
DO $$ BEGIN
  ALTER TABLE workos.evidence DROP CONSTRAINT IF EXISTS evidence_entity_type_check;
  ALTER TABLE workos.evidence ADD CONSTRAINT evidence_entity_type_check CHECK (entity_type IN
    ('task', 'kpi_result', 'milestone', 'expense', 'budget', 'cash_position', 'revenue_entry', 'import_batch', 'deal'));
END $$;

-- ---------------------------------------------------------------------------
-- Business Pipeline (ฝ่าย 1)
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS workos.deal_seq;
CREATE TABLE IF NOT EXISTS workos.deal (
  deal_id              uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  code                 text NOT NULL UNIQUE DEFAULT ('D-' || lpad(nextval('workos.deal_seq')::text, 5, '0')),
  name                 text NOT NULL CHECK (length(name) BETWEEN 2 AND 300),
  partner_name         text NOT NULL CHECK (length(partner_name) BETWEEN 2 AND 200),
  partner_type         text NOT NULL DEFAULT 'other' CHECK (partner_type IN ('cooperative', 'farmer_group', 'buyer', 'financial', 'technology',
                                                                            'government', 'insurer', 'logistics', 'other')),
  contact_name         text CHECK (contact_name IS NULL OR length(contact_name) <= 200),
  stage                text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead', 'meeting', 'proposal', 'agreement', 'activation', 'revenue', 'lost')),
  owner_id             uuid REFERENCES workos.app_user(user_id),
  department_id        uuid REFERENCES workos.department(department_id),
  project_id           uuid REFERENCES workos.project(project_id),
  revenue_source       text CHECK (revenue_source IS NULL OR revenue_source IN ('transaction_fee', 'membership', 'saas', 'advertising', 'data_ai',
                                                                                'carbon_credit', 'value_added', 'international')),
  expected_value       numeric(16,2) CHECK (expected_value IS NULL OR expected_value >= 0),
  probability          smallint CHECK (probability IS NULL OR probability BETWEEN 0 AND 100),
  expected_close       date,
  next_step            text CHECK (next_step IS NULL OR length(next_step) <= 500),
  next_step_date       date,
  agreement_signed_on  date,
  activated_on         date,
  lost_reason          text CHECK (lost_reason IS NULL OR length(lost_reason) <= 1000),
  stage_changed_at     timestamptz NOT NULL DEFAULT now(),
  last_activity_at     timestamptz NOT NULL DEFAULT now(),
  created_by           uuid NOT NULL REFERENCES workos.app_user(user_id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (stage <> 'lost' OR lost_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_workos_deal_stage ON workos.deal (stage, owner_id);

CREATE TABLE IF NOT EXISTS workos.deal_activity (
  activity_id  bigserial PRIMARY KEY,
  deal_id      uuid NOT NULL REFERENCES workos.deal(deal_id),
  author_id    uuid NOT NULL REFERENCES workos.app_user(user_id),
  kind         text NOT NULL CHECK (kind IN ('note', 'meeting', 'call', 'email', 'visit', 'stage')),
  stage_from   text,
  stage_to     text,
  occurred_on  date,
  note         text CHECK (note IS NULL OR length(note) <= 4000),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workos_deal_activity ON workos.deal_activity (deal_id, activity_id DESC);

-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON workos.notification, workos.setting, workos.objective, workos.budget, workos.approval_limit,
  workos.import_batch, workos.expense, workos.cash_position, workos.revenue_entry, workos.deal TO agrolink_app;
GRANT SELECT, INSERT ON workos.deal_activity TO agrolink_app;
GRANT USAGE ON SEQUENCE workos.notification_notification_id_seq, workos.expense_seq, workos.deal_seq,
  workos.deal_activity_activity_id_seq TO agrolink_app;
