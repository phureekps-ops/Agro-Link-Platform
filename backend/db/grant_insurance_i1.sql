-- ============================================================
-- AgroLink พอร์ทัลบริษัทประกันภัย ระยะ 1 — 2026-12
--   บริษัทประกันภัย (org_type InsuranceCompany ผ่าน KYB) ลงแบบประกัน → เกษตรกร/สหกรณ์ (แบบกลุ่มแทนสมาชิก) ยื่นขอ
--   → บริษัทพิจารณา (ขอข้อมูลเพิ่ม / เสนอเบี้ย / ไม่อนุมัติ) → ผู้ยื่นโอนเบี้ยให้บริษัทโดยตรง (นอกระบบ)
--   → บริษัทยืนยันรับเบี้ย = ออกกรมธรรม์ → แจ้งเคลม → บริษัทพิจารณา/จ่ายสินไหม
--   ค่าธรรมเนียม AgroLink = % ของเบี้ยที่บริษัทได้รับ (ตั้งในหน้าแอดมิน · เริ่มต้น 0%) บริษัทแจ้งโอน ทีมงานยืนยัน
--   ข้อมูลแปลง/ผลประเมินดาวเทียมของผู้ยื่น: บริษัทเห็นเฉพาะใบที่ผู้ยื่นยินยอม (PDPA) · บันทึกการเข้าถึงทุกครั้ง
--   ส่วนแบ่งตัวแทนจังหวัด: เพิ่มประเภทรายได้ insurance_fee (นับตามจังหวัดของผู้เอาประกัน ณ วันออกกรมธรรม์)
-- รันหลัง grant_provincial_agent_p8.sql · รันซ้ำได้
-- ============================================================
CREATE SCHEMA IF NOT EXISTS insurance;
GRANT USAGE ON SCHEMA insurance TO agrolink_app;

CREATE TABLE IF NOT EXISTS insurance.settings (
  id                   int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  fee_percent          numeric(5,2) NOT NULL DEFAULT 0 CHECK (fee_percent >= 0 AND fee_percent <= 50),
  due_days             int NOT NULL DEFAULT 30 CHECK (due_days BETWEEN 1 AND 120),
  payment_instructions text CHECK (payment_instructions IS NULL OR char_length(payment_instructions) <= 1000),
  updated_by           text NOT NULL DEFAULT 'migration',
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO insurance.settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS insurance.product (
  product_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  insurer_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  category         text NOT NULL CHECK (category IN ('crop', 'fruit', 'livestock', 'aquaculture', 'structure', 'other')),
  commodity_note   text CHECK (commodity_note IS NULL OR char_length(commodity_note) <= 200),
  perils           text NOT NULL CHECK (char_length(perils) BETWEEN 5 AND 1000),
  description      text CHECK (description IS NULL OR char_length(description) <= 2000),
  premium_note     text CHECK (premium_note IS NULL OR char_length(premium_note) <= 300),
  sum_insured_min  numeric(14,2) CHECK (sum_insured_min IS NULL OR sum_insured_min > 0),
  sum_insured_max  numeric(14,2) CHECK (sum_insured_max IS NULL OR sum_insured_max > 0),
  term_months      int NOT NULL DEFAULT 12 CHECK (term_months BETWEEN 1 AND 60),
  provinces        text[] NOT NULL DEFAULT '{}',            -- province_code · ว่าง = ทั่วประเทศ
  applicant_types  text[] NOT NULL DEFAULT ARRAY['farmer', 'coop'] CHECK (applicant_types <@ ARRAY['farmer', 'coop'] AND cardinality(applicant_types) > 0),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  published_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_sum_range CHECK (sum_insured_min IS NULL OR sum_insured_max IS NULL OR sum_insured_max >= sum_insured_min)
);
CREATE INDEX IF NOT EXISTS product_insurer ON insurance.product (insurer_org_id);
CREATE INDEX IF NOT EXISTS product_published ON insurance.product (status) WHERE status = 'published';

CREATE SEQUENCE IF NOT EXISTS insurance.application_seq;
CREATE TABLE IF NOT EXISTS insurance.application (
  application_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_no   text NOT NULL UNIQUE,
  product_id       uuid NOT NULL REFERENCES insurance.product(product_id),
  insurer_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  applicant_type   text NOT NULL CHECK (applicant_type IN ('farmer', 'organization')),
  applicant_id     uuid NOT NULL,
  region_code      text,                                    -- จังหวัด (ISO) ของผู้ยื่น ณ วันยื่น
  sum_insured      numeric(14,2) NOT NULL CHECK (sum_insured > 0),
  area_rai         numeric(12,2) CHECK (area_rai IS NULL OR area_rai > 0),
  desired_start    date,
  note             text CHECK (note IS NULL OR char_length(note) <= 1000),
  consent_data     boolean NOT NULL DEFAULT false,          -- ยินยอมให้บริษัทเห็นข้อมูลแปลง/ผลประเมินดาวเทียม
  consent_at       timestamptz,
  consent_withdrawn_at timestamptz,
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'info_requested', 'approved', 'rejected', 'cancelled', 'issued')),
  info_request     text CHECK (info_request IS NULL OR char_length(info_request) <= 1000),
  applicant_reply  text CHECK (applicant_reply IS NULL OR char_length(applicant_reply) <= 1000),
  premium          numeric(14,2) CHECK (premium IS NULL OR premium > 0),   -- เบี้ยที่เสนอ (เมื่ออนุมัติ)
  offer_terms      text CHECK (offer_terms IS NULL OR char_length(offer_terms) <= 1000),
  decision_note    text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_offer CHECK (status NOT IN ('approved', 'issued') OR premium IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS application_insurer ON insurance.application (insurer_org_id, status);
CREATE INDEX IF NOT EXISTS application_applicant ON insurance.application (applicant_type, applicant_id);

-- แปลง/หน่วยผลิตที่ขอเอาประกัน (ของเกษตรกรผู้ยื่น หรือของสมาชิกในใบแบบกลุ่ม)
CREATE TABLE IF NOT EXISTS insurance.application_unit (
  application_id   uuid NOT NULL REFERENCES insurance.application(application_id),
  unit_id          uuid NOT NULL REFERENCES registry.production_unit(unit_id),
  PRIMARY KEY (application_id, unit_id)
);
-- สมาชิกในใบสมัครแบบกลุ่มของสหกรณ์
CREATE TABLE IF NOT EXISTS insurance.application_member (
  application_id   uuid NOT NULL REFERENCES insurance.application(application_id),
  farmer_id        uuid NOT NULL REFERENCES identity.farmer(farmer_id),
  sum_insured      numeric(14,2) CHECK (sum_insured IS NULL OR sum_insured > 0),
  PRIMARY KEY (application_id, farmer_id)
);

CREATE TABLE IF NOT EXISTS insurance.policy (
  policy_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_no        text NOT NULL CHECK (char_length(policy_no) BETWEEN 3 AND 40),
  application_id   uuid NOT NULL UNIQUE REFERENCES insurance.application(application_id),
  product_id       uuid NOT NULL REFERENCES insurance.product(product_id),
  insurer_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  holder_type      text NOT NULL CHECK (holder_type IN ('farmer', 'organization')),
  holder_id        uuid NOT NULL,
  region_code      text,                                    -- จังหวัด (ISO) ของผู้เอาประกัน ณ วันออกกรมธรรม์
  sum_insured      numeric(14,2) NOT NULL CHECK (sum_insured > 0),
  premium          numeric(14,2) NOT NULL CHECK (premium > 0),
  starts_on        date NOT NULL,
  ends_on          date NOT NULL,
  premium_paid_on  date NOT NULL,
  premium_ref      text NOT NULL CHECK (char_length(premium_ref) BETWEEN 3 AND 80),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_at     timestamptz,
  cancel_note      text CHECK (cancel_note IS NULL OR char_length(cancel_note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_dates CHECK (ends_on > starts_on),
  CONSTRAINT policy_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS policy_no_per_insurer ON insurance.policy (insurer_org_id, policy_no);
CREATE INDEX IF NOT EXISTS policy_holder ON insurance.policy (holder_type, holder_id);

CREATE SEQUENCE IF NOT EXISTS insurance.claim_seq;
CREATE TABLE IF NOT EXISTS insurance.claim (
  claim_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no         text NOT NULL UNIQUE,
  policy_id        uuid NOT NULL REFERENCES insurance.policy(policy_id),
  insurer_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  member_farmer_id uuid REFERENCES identity.farmer(farmer_id), -- กรมธรรม์กลุ่ม: สมาชิกที่เสียหาย
  loss_date        date NOT NULL,
  loss_type        text NOT NULL CHECK (loss_type IN ('flood', 'drought', 'storm', 'pest', 'disease', 'fire', 'death', 'theft', 'other')),
  description      text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 2000),
  estimated_loss   numeric(14,2) CHECK (estimated_loss IS NULL OR estimated_loss > 0),
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'info_requested', 'approved', 'rejected', 'paid', 'withdrawn')),
  info_request     text CHECK (info_request IS NULL OR char_length(info_request) <= 1000),
  holder_reply     text CHECK (holder_reply IS NULL OR char_length(holder_reply) <= 1000),
  approved_amount  numeric(14,2) CHECK (approved_amount IS NULL OR approved_amount > 0),
  decision_note    text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  paid_on          date,
  payment_ref      text CHECK (payment_ref IS NULL OR char_length(payment_ref) <= 80),
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT claim_approved CHECK (status NOT IN ('approved', 'paid') OR approved_amount IS NOT NULL),
  CONSTRAINT claim_paid CHECK (status <> 'paid' OR (paid_on IS NOT NULL AND payment_ref IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS claim_policy ON insurance.claim (policy_id);
CREATE INDEX IF NOT EXISTS claim_insurer ON insurance.claim (insurer_org_id, status);

CREATE TABLE IF NOT EXISTS insurance.claim_file (
  claim_id         uuid NOT NULL REFERENCES insurance.claim(claim_id),
  file_id          uuid NOT NULL REFERENCES storage.file_object(file_id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (claim_id, file_id)
);

CREATE SEQUENCE IF NOT EXISTS insurance.fee_seq;
CREATE TABLE IF NOT EXISTS insurance.fee_charge (
  charge_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no        text NOT NULL UNIQUE,
  policy_id        uuid NOT NULL UNIQUE REFERENCES insurance.policy(policy_id),
  insurer_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  region_code      text,
  base_amount      numeric(14,2) NOT NULL CHECK (base_amount > 0),
  fee_percent      numeric(5,2) NOT NULL CHECK (fee_percent > 0),
  fee_amount       numeric(14,2) NOT NULL CHECK (fee_amount > 0),
  status           text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived')),
  due_date         date NOT NULL,
  paid_on          date,
  bank_ref         text CHECK (bank_ref IS NULL OR char_length(bank_ref) <= 80),
  evidence_url     text CHECK (evidence_url IS NULL OR (char_length(evidence_url) <= 500 AND evidence_url ~ '^https://')),
  report_note      text CHECK (report_note IS NULL OR char_length(report_note) <= 500),
  reported_at      timestamptz,
  decided_at       timestamptz,
  decided_by       text,
  decision_note    text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fee_charge_insurer ON insurance.fee_charge (insurer_org_id, status);

-- ประวัติการดำเนินการ (แสดงในใบสมัคร/เคลม)
CREATE TABLE IF NOT EXISTS insurance.event (
  event_id         bigserial PRIMARY KEY,
  entity           text NOT NULL CHECK (entity IN ('product', 'application', 'policy', 'claim', 'fee')),
  entity_id        uuid NOT NULL,
  action           text NOT NULL,
  actor            text NOT NULL,
  note             text CHECK (note IS NULL OR char_length(note) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS event_entity ON insurance.event (entity, entity_id, created_at);

GRANT SELECT, UPDATE ON insurance.settings TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON insurance.product, insurance.application, insurance.policy, insurance.claim, insurance.fee_charge TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON insurance.application_unit, insurance.application_member, insurance.claim_file TO agrolink_app;
GRANT SELECT, INSERT ON insurance.event TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE insurance.application_seq, insurance.claim_seq, insurance.fee_seq, insurance.event_event_id_seq TO agrolink_app;

-- ส่วนแบ่งตัวแทนจังหวัด: ประเภทรายได้ใหม่ insurance_fee (อัตราเริ่มต้น 0% — ตั้งจริงในหน้าแอดมิน)
DO $$
DECLARE r record; d text;
BEGIN
  IF to_regclass('provincial.share_rule') IS NULL THEN RETURN; END IF;
  FOR r IN SELECT * FROM (VALUES ('provincial.share_rule'::regclass, 'share_rule_revenue_type_check'),
                                 ('provincial.statement_line'::regclass, 'statement_line_revenue_type_check')) v(tbl, con) LOOP
    SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = r.tbl AND conname = r.con;
    IF d IS NOT NULL AND position('''insurance_fee''' IN d) = 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.con, replace(d, 'ARRAY[', 'ARRAY[''insurance_fee''::text, '));
    END IF;
  END LOOP;
  INSERT INTO provincial.share_rule (revenue_type, share_percent, effective_from, created_by, note)
  SELECT 'insurance_fee', 0, DATE '2020-01-01', 'migration', 'ค่าเริ่มต้น — ทีมงานตั้งอัตราจริงในหน้าแอดมิน'
   WHERE NOT EXISTS (SELECT 1 FROM provincial.share_rule x WHERE x.revenue_type = 'insurance_fee' AND x.agent_org_id IS NULL);
END $$;
