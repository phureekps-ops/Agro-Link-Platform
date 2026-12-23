-- ============================================================
-- ระบบขนส่งรวม ช่วง 9 (LG9) — การเงินรวมและรายงาน — 2026-12
--   1. rate_contract                     ราคาตามสัญญาระหว่างผู้เรียกรถกับผู้ขนส่ง (ใช้ได้เมื่อยอมรับทั้งสองฝ่าย)
--   2. transport_fee_rule                อัตราค่าธรรมเนียมแยกตามประเภทงาน + ฐานคิด (ทั้งยอด / เฉพาะค่าเที่ยว)
--   3. work_extra · cargo_claim          ค่าใช้จ่ายเพิ่มที่ต้องมีหลักฐานและผู้อนุมัติ · เคลมสินค้ารายล็อต พักเฉพาะยอดที่เกี่ยวข้อง
--   4. settlement · settlement_line · settlement_payment   ยอดค้างจ่ายรายช่วงขนส่ง → รายการ → การจ่าย (อ้างอิงซ้ำนับครั้งเดียว)
--   5. share_rule · fee_share · finance_request            ส่วนแบ่งเจ้าของคิว/เส้นทาง/ศูนย์ หักจากค่าธรรมเนียม AgroLink (เริ่ม 0%) · ผู้เตรียมกับผู้อนุมัติคนละคน
-- เงินจ่ายตรงระหว่างคู่สัญญา (ข้อตัดสินใจ 8) — ตารางเหล่านี้คำนวณและบันทึกผลเท่านั้น AgroLink ไม่ถือเงินแทน
-- งานที่เสร็จก่อนไฟล์นี้ไม่สร้างยอดย้อนหลัง · รันหลัง grant_logistics_border_lg8.sql · รันซ้ำได้ (ไม่ทับค่าที่ทีมงานตั้งไว้)
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.work_border') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_border_lg8.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 0. ค่ากลาง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS default_pay_days smallint NOT NULL DEFAULT 7;   -- โอน: ครบกำหนดหลังผู้รับยืนยัน (เงินสด = 0 · สัญญากำหนดเองได้)
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS claim_days smallint NOT NULL DEFAULT 3;         -- เปิดเคลมได้ภายในกี่วันหลังส่งถึง
ALTER TABLE logistics.transport_settings DROP CONSTRAINT IF EXISTS transport_settings_lg9_check;
ALTER TABLE logistics.transport_settings ADD CONSTRAINT transport_settings_lg9_check CHECK (default_pay_days BETWEEN 0 AND 120 AND claim_days BETWEEN 1 AND 60);

-- ---------------------------------------------------------------- 1. สัญญาราคา
CREATE SEQUENCE IF NOT EXISTS logistics.rate_contract_seq;
CREATE TABLE IF NOT EXISTS logistics.rate_contract (
  contract_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_no      text NOT NULL UNIQUE DEFAULT 'RC-' || lpad(nextval('logistics.rate_contract_seq')::text, 5, '0'),
  requester_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  carrier_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  ref_no           text CHECK (ref_no IS NULL OR char_length(ref_no) <= 100),
  origin_province  text NOT NULL CHECK (char_length(origin_province) BETWEEN 2 AND 60),
  dest_province    text NOT NULL CHECK (char_length(dest_province) BETWEEN 2 AND 60),
  vehicle_class    text NOT NULL CHECK (vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer')),
  cargo_types      text[] NOT NULL DEFAULT '{}',
  price_type       text NOT NULL CHECK (price_type IN ('per_trip', 'per_ton')),
  price            numeric(12,2) NOT NULL CHECK (price > 0),
  min_price        numeric(12,2) CHECK (min_price > 0),
  pay_days         smallint NOT NULL CHECK (pay_days BETWEEN 0 AND 120),
  valid_from       date NOT NULL,
  valid_until      date NOT NULL,
  note             text CHECK (note IS NULL OR char_length(note) <= 500),
  status           text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'rejected', 'ended')),
  proposed_side    text NOT NULL CHECK (proposed_side IN ('requester', 'carrier')),
  proposed_by      text NOT NULL,
  answered_by      text,
  answered_at      timestamptz,
  ended_by         text,
  ended_at         timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_contract_parties CHECK (requester_org_id <> carrier_org_id),
  CONSTRAINT rate_contract_valid CHECK (valid_until >= valid_from),
  CONSTRAINT rate_contract_answered CHECK (status NOT IN ('active', 'rejected') OR answered_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS rate_contract_requester_idx ON logistics.rate_contract (requester_org_id, status);
CREATE INDEX IF NOT EXISTS rate_contract_carrier_idx ON logistics.rate_contract (carrier_org_id, status);
/** ราคาในสัญญาที่ตกลงแล้วแก้ไม่ได้ — เปลี่ยนราคา = ทำสัญญาใหม่ */
CREATE OR REPLACE FUNCTION logistics.trg_rate_contract_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['status', 'answered_by', 'answered_at', 'ended_by', 'ended_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'answered_by', 'answered_at', 'ended_by', 'ended_at']) THEN
    RAISE EXCEPTION 'แก้เงื่อนไขสัญญา % ไม่ได้ ให้ทำสัญญาใหม่', OLD.contract_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rate_contract_frozen ON logistics.rate_contract;
CREATE TRIGGER rate_contract_frozen BEFORE UPDATE ON logistics.rate_contract FOR EACH ROW EXECUTE FUNCTION logistics.trg_rate_contract_frozen();

ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES logistics.rate_contract(contract_id);
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS pay_days smallint;              -- ล็อกตอนเรียกรถ
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS fee_base_amount numeric(12,2);  -- ฐานค่าธรรมเนียม ล็อกตอนได้งาน (ว่าง = ทั้งยอด)

-- ---------------------------------------------------------------- 2. ค่าธรรมเนียมแยกตามประเภทงาน
ALTER TABLE procurement.transport_fee_rule ADD COLUMN IF NOT EXISTS fee_basis text NOT NULL DEFAULT 'freight';
ALTER TABLE procurement.transport_fee_rule DROP CONSTRAINT IF EXISTS transport_fee_rule_basis_check;
ALTER TABLE procurement.transport_fee_rule ADD CONSTRAINT transport_fee_rule_basis_check CHECK (fee_basis IN ('freight', 'trip'));   -- trip = เฉพาะค่าเที่ยว ไม่รวมค่าบริการเพิ่มเติม
ALTER TABLE procurement.transport_fee_rule DROP CONSTRAINT IF EXISTS transport_fee_rule_job_type_check;
ALTER TABLE procurement.transport_fee_rule ADD CONSTRAINT transport_fee_rule_job_type_check CHECK (job_type IN ('all', 'direct', 'multi_stop', 'cross_border', 'heavy', 'procurement', 'group_buy'));

-- ---------------------------------------------------------------- 3. ค่าใช้จ่ายเพิ่ม และเคลมสินค้า
CREATE TABLE IF NOT EXISTS logistics.work_extra (
  extra_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  carrier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  code            text NOT NULL CHECK (code IN ('waiting', 'toll', 'extra_stop', 'power', 'yard', 'equipment_return', 'handling', 'other')),
  detail          text CHECK (detail IS NULL OR char_length(detail) <= 500),
  qty             numeric(10,2) NOT NULL CHECK (qty > 0),
  rate            numeric(12,2) NOT NULL CHECK (rate > 0),
  amount          numeric(12,2) GENERATED ALWAYS AS (round(qty * rate, 2)) STORED,
  status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected', 'withdrawn')),
  approved_amount numeric(12,2),
  proposed_by     text NOT NULL,
  decided_by      text,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_extra_approved CHECK (status <> 'approved' OR (approved_amount > 0 AND approved_amount <= round(qty * rate, 2) AND decided_by IS NOT NULL AND decided_by <> proposed_by))
);
CREATE INDEX IF NOT EXISTS work_extra_job_idx ON logistics.work_extra (job_id, created_at);

CREATE SEQUENCE IF NOT EXISTS logistics.cargo_claim_seq;
CREATE TABLE IF NOT EXISTS logistics.cargo_claim (
  claim_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no        text NOT NULL UNIQUE DEFAULT 'CL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.cargo_claim_seq')::text, 5, '0'),
  job_id          uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  incident_id     uuid NOT NULL REFERENCES logistics.work_incident(incident_id),
  carrier_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  lines           jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  amount          numeric(12,2) NOT NULL CHECK (amount > 0),
  reason          text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 1000),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'disputed', 'approved', 'rejected', 'withdrawn')),
  respond_by      timestamptz NOT NULL,
  statement       text CHECK (statement IS NULL OR char_length(statement) <= 1000),
  responded_by    text,
  responded_at    timestamptz,
  approved_amount numeric(12,2),
  claimed_by      text NOT NULL,
  decided_by      text,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cargo_claim_approved CHECK (status <> 'approved' OR (approved_amount > 0 AND approved_amount <= amount AND decided_by IS NOT NULL AND decided_by <> claimed_by))
);
CREATE INDEX IF NOT EXISTS cargo_claim_job_idx ON logistics.cargo_claim (job_id, created_at);
CREATE INDEX IF NOT EXISTS cargo_claim_open_idx ON logistics.cargo_claim (created_at) WHERE status IN ('open', 'disputed');
ALTER TABLE logistics.work_incident DROP CONSTRAINT IF EXISTS work_incident_code_check;
ALTER TABLE logistics.work_incident ADD CONSTRAINT work_incident_code_check CHECK (code IN ('no_show', 'carrier_cancelled', 'driver_unavailable', 'breakdown', 'late', 'over_capacity', 'cargo_not_allowed', 'accident', 'temperature', 'seal', 'quantity_mismatch', 'delivery_failed', 'other', 'equipment_mismatch', 'custody_refused', 'cargo_damaged'));
/** ปิดเหตุสินค้าเสียหายไม่ได้จนกว่าเคลมจะมีผู้อนุมัติ/ตัดสิน */
CREATE OR REPLACE FUNCTION logistics.trg_incident_claim() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status = 'resolved' AND OLD.status <> 'resolved' AND EXISTS (SELECT 1 FROM logistics.cargo_claim WHERE incident_id = NEW.incident_id AND status IN ('open', 'disputed')) THEN
    RAISE EXCEPTION 'เหตุ % ยังมีเคลมที่ไม่ได้ตัดสิน', NEW.incident_no USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_open';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS incident_claim ON logistics.work_incident;
CREATE TRIGGER incident_claim BEFORE UPDATE OF status ON logistics.work_incident FOR EACH ROW EXECUTE FUNCTION logistics.trg_incident_claim();
ALTER TABLE logistics.work_file DROP CONSTRAINT IF EXISTS work_file_owner_kind_check;
ALTER TABLE logistics.work_file ADD CONSTRAINT work_file_owner_kind_check CHECK (owner_kind IN ('proof', 'incident', 'case', 'hub_lot', 'transfer', 'return', 'border_from', 'border_to', 'border_release', 'border_permit', 'extra', 'claim', 'payment', 'market_job_before', 'market_job_after'));

-- ---------------------------------------------------------------- 4. ยอดค้างจ่ายและการจ่าย
CREATE SEQUENCE IF NOT EXISTS logistics.settlement_seq;
CREATE TABLE IF NOT EXISTS logistics.settlement (
  settlement_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_no   text NOT NULL UNIQUE DEFAULT 'ST-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.settlement_seq')::text, 5, '0'),
  job_id          uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  kind            text NOT NULL CHECK (kind IN ('freight', 'extra', 'backup_pay', 'prior_leg', 'penalty', 'penalty_share', 'claim')),
  payer_kind      text NOT NULL CHECK (payer_kind IN ('organization', 'farmer', 'receiver')),   -- receiver = ผู้รับสินค้าจ่ายปลายทาง (ไม่มีบัญชี)
  payer_org_id    uuid REFERENCES identity.organization(org_id),
  payer_farmer_id uuid REFERENCES identity.farmer(farmer_id),
  payer_name      text NOT NULL,
  payee_org_id    uuid REFERENCES identity.organization(org_id),
  payee_farmer_id uuid REFERENCES identity.farmer(farmer_id),
  due_on          date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlement_payer CHECK ((payer_kind = 'organization') = (payer_org_id IS NOT NULL) AND (payer_kind = 'farmer') = (payer_farmer_id IS NOT NULL)),
  CONSTRAINT settlement_payee CHECK ((payee_org_id IS NULL) <> (payee_farmer_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS settlement_once ON logistics.settlement (job_id, kind, COALESCE(payee_org_id, payee_farmer_id));
CREATE INDEX IF NOT EXISTS settlement_payer_idx ON logistics.settlement (payer_org_id, due_on);
CREATE INDEX IF NOT EXISTS settlement_payee_idx ON logistics.settlement (payee_org_id, due_on);
CREATE INDEX IF NOT EXISTS settlement_payer_farmer_idx ON logistics.settlement (payer_farmer_id) WHERE payer_farmer_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS logistics.settlement_line (
  line_id       bigserial PRIMARY KEY,
  settlement_id uuid NOT NULL REFERENCES logistics.settlement(settlement_id),
  kind          text NOT NULL CHECK (kind IN ('trip', 'service', 'extra', 'backup_pay', 'prior_leg', 'penalty', 'penalty_share', 'claim', 'adjustment')),
  ref_id        uuid NOT NULL,           -- งาน/ค่าใช้จ่าย/เคลม/รายการปรับปรุงต้นทาง
  label         text NOT NULL,
  amount        numeric(12,2) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, ref_id)                  -- หนึ่งที่มา = หนึ่งรายการ ไม่คิดซ้ำ
);
CREATE INDEX IF NOT EXISTS settlement_line_idx ON logistics.settlement_line (settlement_id, line_id);
CREATE TABLE IF NOT EXISTS logistics.settlement_payment (
  payment_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id uuid NOT NULL REFERENCES logistics.settlement(settlement_id),
  direction     text NOT NULL DEFAULT 'pay' CHECK (direction IN ('pay', 'refund')),
  amount        numeric(12,2) NOT NULL CHECK (amount > 0),
  method        text NOT NULL CHECK (method IN ('transfer', 'cash', 'other')),
  txn_ref       text NOT NULL CHECK (char_length(txn_ref) BETWEEN 2 AND 100),
  paid_on       date NOT NULL,
  status        text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected')),
  reported_by   text NOT NULL,
  confirmed_by  text,
  confirmed_at  timestamptz,
  reject_reason text CHECK (reject_reason IS NULL OR char_length(reject_reason) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlement_payment_confirmed CHECK (status <> 'confirmed' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
);
-- เลขอ้างอิงเดิมของยอดเดียวกัน = รายการเดิม (ส่งซ้ำ/กดซ้ำไม่เกิดการจ่ายสองครั้ง)
CREATE UNIQUE INDEX IF NOT EXISTS settlement_payment_ref_once ON logistics.settlement_payment (settlement_id, direction, upper(regexp_replace(txn_ref, '[\s-]', '', 'g'))) WHERE status <> 'rejected';
CREATE OR REPLACE FUNCTION logistics.trg_payment_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status <> 'reported' OR (NEW.settlement_id, NEW.direction, NEW.amount, NEW.method, NEW.txn_ref, NEW.paid_on, NEW.reported_by) IS DISTINCT FROM (OLD.settlement_id, OLD.direction, OLD.amount, OLD.method, OLD.txn_ref, OLD.paid_on, OLD.reported_by) THEN
    RAISE EXCEPTION 'แก้รายการจ่ายที่บันทึกแล้วไม่ได้ ให้ทำรายการปรับปรุง' USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_frozen';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS payment_frozen ON logistics.settlement_payment;
CREATE TRIGGER payment_frozen BEFORE UPDATE ON logistics.settlement_payment FOR EACH ROW EXECUTE FUNCTION logistics.trg_payment_frozen();

-- ---------------------------------------------------------------- 5. ส่วนแบ่ง และคำขอที่ต้องมีผู้อนุมัติ
CREATE TABLE IF NOT EXISTS logistics.share_rule (
  rule_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('queue', 'route', 'hub')),
  target_id  uuid,                                        -- ว่าง = ทุกคิว/เส้นทาง/ศูนย์
  percent    numeric(5,2) NOT NULL CHECK (percent BETWEEN 0 AND 100),   -- ร้อยละของค่าธรรมเนียม AgroLink
  note       text CHECK (note IS NULL OR char_length(note) <= 500),
  active     boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS share_rule_once ON logistics.share_rule (kind, COALESCE(target_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE active;
INSERT INTO logistics.share_rule (kind, percent, created_by) SELECT k, 0, 'system' FROM unnest(ARRAY['queue', 'route', 'hub']) k WHERE NOT EXISTS (SELECT 1 FROM logistics.share_rule s WHERE s.kind = k AND s.target_id IS NULL);

CREATE SEQUENCE IF NOT EXISTS logistics.finance_request_seq;
CREATE TABLE IF NOT EXISTS logistics.finance_request (
  request_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no    text NOT NULL UNIQUE DEFAULT 'FR-' || lpad(nextval('logistics.finance_request_seq')::text, 5, '0'),
  kind          text NOT NULL CHECK (kind IN ('adjustment', 'share_payout')),
  settlement_id uuid REFERENCES logistics.settlement(settlement_id),
  org_id        uuid REFERENCES identity.organization(org_id),
  amount        numeric(12,2) NOT NULL CHECK (amount <> 0),
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  bank_ref      text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 100),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  prepared_by   text NOT NULL,
  decided_by    text,
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT finance_request_target CHECK ((kind = 'adjustment') = (settlement_id IS NOT NULL) AND (kind = 'share_payout') = (org_id IS NOT NULL)),
  CONSTRAINT finance_request_two_people CHECK (status <> 'approved' OR (decided_by IS NOT NULL AND decided_by <> prepared_by))
);
CREATE TABLE IF NOT EXISTS logistics.fee_share (
  share_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_id  uuid NOT NULL REFERENCES procurement.transport_fee_charge(charge_id),
  job_id     uuid NOT NULL REFERENCES procurement.transport_job(job_id),
  kind       text NOT NULL CHECK (kind IN ('queue', 'route', 'hub')),
  target_id  uuid NOT NULL,
  target_name text NOT NULL,
  org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  percent    numeric(5,2) NOT NULL,
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  request_id uuid REFERENCES logistics.finance_request(request_id),   -- จองไว้กับคำขอจ่าย · อนุมัติแล้ว = จ่ายแล้ว
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (charge_id, kind, target_id)
);
CREATE INDEX IF NOT EXISTS fee_share_org_idx ON logistics.fee_share (org_id, created_at DESC);

-- ---------------------------------------------------------------- 6. คำนวณยอด
/** สร้างยอดและรายการที่ยังขาดจากงาน ค่าใช้จ่าย ค่าชดเชย และเคลมที่อนุมัติแล้ว — เรียกซ้ำได้ ไม่เกิดรายการซ้ำ */
CREATE OR REPLACE FUNCTION logistics.settle_sync(p_job uuid, p_force boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  j procurement.transport_job%ROWTYPE; s uuid; s0 uuid; x record; v_due date; v_name text; v_service numeric; v_days int;
BEGIN
  SELECT * INTO j FROM procurement.transport_job WHERE job_id = p_job;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(j.pay_days, CASE WHEN j.payment_method = 'cash' THEN 0 ELSE default_pay_days END) INTO v_days FROM logistics.transport_settings;
  v_due := (COALESCE(j.completed_at, now()) AT TIME ZONE 'Asia/Bangkok')::date + v_days;
  v_name := COALESCE((SELECT org_name FROM identity.organization WHERE org_id = j.requester_org_id), (SELECT full_name FROM identity.farmer WHERE farmer_id = j.requester_farmer_id), '-');
  SELECT settlement_id INTO s0 FROM logistics.settlement WHERE job_id = p_job AND kind = 'freight';
  IF s0 IS NULL AND j.carrier_org_id IS NOT NULL AND j.agreed_price > 0 AND (j.status = 'completed' OR (p_force AND j.status = 'delivered')) THEN
    INSERT INTO logistics.settlement (job_id, kind, payer_kind, payer_org_id, payer_farmer_id, payer_name, payee_org_id, due_on)
    VALUES (p_job, 'freight', CASE WHEN j.payer = 'receiver' THEN 'receiver' ELSE j.requester_type END, CASE WHEN j.payer <> 'receiver' THEN j.requester_org_id END, CASE WHEN j.payer <> 'receiver' THEN j.requester_farmer_id END,
            CASE WHEN j.payer = 'receiver' THEN j.receiver_name ELSE v_name END, j.carrier_org_id, v_due) RETURNING settlement_id INTO s0;
    -- ค่าบริการตามใบเสนอราคาแยกบรรทัด (เฉพาะงานที่จ่ายตามราคาระบบ/สัญญา · ราคาที่เสนอมาเป็นราคารวม)
    v_service := CASE WHEN j.agreed_price = j.system_price THEN LEAST(COALESCE((j.quote->>'surcharge_total')::numeric, 0), j.agreed_price) ELSE 0 END;
    IF j.agreed_price - v_service > 0 THEN INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) VALUES (s0, 'trip', p_job, 'ค่าเที่ยว ' || j.origin_province || ' → ' || j.dest_province, j.agreed_price - v_service); END IF;
    IF v_service > 0 THEN INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) VALUES (s0, 'service', p_job, 'ค่าบริการเพิ่มเติมตามใบเสนอราคา', v_service); END IF;
    IF j.payment_received_at IS NOT NULL THEN
      INSERT INTO logistics.settlement_payment (settlement_id, amount, method, txn_ref, paid_on, status, reported_by, confirmed_by, confirmed_at)
      VALUES (s0, j.agreed_price, j.payment_method, 'รับก่อนยืนยันรับสินค้า', (j.payment_received_at AT TIME ZONE 'Asia/Bangkok')::date, 'confirmed', 'org:' || j.carrier_org_id, 'org:' || j.carrier_org_id, j.payment_received_at);
    ELSIF j.payer <> 'receiver' THEN
      INSERT INTO logistics.work_notice (org_id, farmer_id, work_kind, work_id, title, body)
      SELECT j.requester_org_id, CASE WHEN j.requester_org_id IS NULL THEN j.requester_farmer_id END, 'transport_job', p_job, j.job_no || ': ค่าขนส่ง ' || to_char(j.agreed_price, 'FM999,999,990.00') || ' บาท', 'ครบกำหนดจ่าย ' || to_char(v_due, 'DD/MM/YYYY') || ' — จ่ายตรงให้ผู้ขนส่ง แล้วบันทึกเลขอ้างอิงในหน้าการเงินขนส่ง';
    END IF;
  END IF;
  IF s0 IS NOT NULL THEN
    FOR x IN SELECT e.* FROM logistics.work_extra e WHERE e.job_id = p_job AND e.status = 'approved' AND NOT EXISTS (SELECT 1 FROM logistics.settlement_line l WHERE l.kind = 'extra' AND l.ref_id = e.extra_id) ORDER BY e.created_at LOOP
      SELECT settlement_id INTO s FROM logistics.settlement WHERE settlement_id = s0 AND payer_kind <> 'receiver' AND payee_org_id = x.carrier_org_id;
      IF s IS NULL THEN
        INSERT INTO logistics.settlement (job_id, kind, payer_kind, payer_org_id, payer_farmer_id, payer_name, payee_org_id, due_on) VALUES (p_job, 'extra', j.requester_type, j.requester_org_id, j.requester_farmer_id, v_name, x.carrier_org_id, v_due) ON CONFLICT DO NOTHING;
        SELECT settlement_id INTO s FROM logistics.settlement WHERE job_id = p_job AND kind = 'extra' AND payee_org_id = x.carrier_org_id;
      END IF;
      INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount)
      VALUES (s, 'extra', x.extra_id, CASE x.code WHEN 'waiting' THEN 'ค่ารอเกินเวลา' WHEN 'toll' THEN 'ค่าทางด่วน' WHEN 'extra_stop' THEN 'ค่าจุดเพิ่ม' WHEN 'power' THEN 'ค่าไฟตู้เย็น' WHEN 'yard' THEN 'ค่าลาน' WHEN 'equipment_return' THEN 'ค่าคืนตู้/หาง' WHEN 'handling' THEN 'ค่าขึ้น-ลงสินค้า' ELSE 'ค่าใช้จ่ายอื่น' END || COALESCE(' — ' || left(x.detail, 120), ''), x.approved_amount) ON CONFLICT DO NOTHING;
    END LOOP;
    FOR x IN SELECT c.* FROM logistics.cargo_claim c WHERE c.job_id = p_job AND c.status = 'approved' AND NOT EXISTS (SELECT 1 FROM logistics.settlement_line l WHERE l.kind = 'claim' AND l.ref_id = c.claim_id) LOOP
      SELECT settlement_id INTO s FROM logistics.settlement WHERE settlement_id = s0 AND payer_kind <> 'receiver' AND payee_org_id = x.carrier_org_id;
      IF s IS NOT NULL THEN
        INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) VALUES (s, 'claim', x.claim_id, 'หักค่าสินค้าเสียหาย ' || x.claim_no, -x.approved_amount) ON CONFLICT DO NOTHING;
      ELSE   -- ผู้รับเป็นผู้จ่ายค่าขนส่ง: ผู้ขนส่งชดใช้ให้ผู้เรียกรถแยกต่างหาก
        INSERT INTO logistics.settlement (job_id, kind, payer_kind, payer_org_id, payer_name, payee_org_id, payee_farmer_id, due_on)
        VALUES (p_job, 'claim', 'organization', x.carrier_org_id, (SELECT org_name FROM identity.organization WHERE org_id = x.carrier_org_id), j.requester_org_id, j.requester_farmer_id, (now() AT TIME ZONE 'Asia/Bangkok')::date + v_days) ON CONFLICT DO NOTHING;
        INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) SELECT settlement_id, 'claim', x.claim_id, 'ชดใช้ค่าสินค้าเสียหาย ' || x.claim_no, x.approved_amount FROM logistics.settlement WHERE job_id = p_job AND kind = 'claim' LIMIT 1 ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;
  -- ค่าชดเชยที่ทีมงานอนุมัติแล้ว (ช่วง 5)
  FOR x IN SELECT k.* FROM logistics.compensation_case k WHERE k.job_id = p_job AND k.status = 'approved' AND k.approved_amount > 0 AND NOT EXISTS (SELECT 1 FROM logistics.settlement_line l WHERE l.kind IN ('backup_pay', 'prior_leg', 'penalty', 'penalty_share') AND l.ref_id = k.case_id) ORDER BY k.created_at LOOP
    s := NULL;
    IF x.kind = 'backup_pay' THEN
      SELECT settlement_id INTO s FROM logistics.settlement WHERE settlement_id = s0 AND payer_kind <> 'receiver' AND payee_org_id = x.payee_org_id;
      IF s IS NULL AND j.status NOT IN ('completed', 'cancelled') THEN CONTINUE; END IF;   -- รวมกับค่าขนส่งเมื่องานเสร็จ
    END IF;
    IF s IS NULL AND (x.approved_amount - (CASE WHEN x.kind = 'penalty' THEN x.backup_amount ELSE 0 END)) > 0 THEN
      INSERT INTO logistics.settlement (job_id, kind, payer_kind, payer_org_id, payer_farmer_id, payer_name, payee_org_id, payee_farmer_id, due_on)
      VALUES (p_job, x.kind, CASE WHEN x.payer_org_id IS NULL THEN 'farmer' ELSE 'organization' END, x.payer_org_id, x.payer_farmer_id, COALESCE((SELECT org_name FROM identity.organization WHERE org_id = x.payer_org_id), (SELECT full_name FROM identity.farmer WHERE farmer_id = x.payer_farmer_id), '-'),
              x.payee_org_id, x.payee_farmer_id, (now() AT TIME ZONE 'Asia/Bangkok')::date + v_days) ON CONFLICT DO NOTHING;
      SELECT settlement_id INTO s FROM logistics.settlement WHERE job_id = p_job AND kind = x.kind AND COALESCE(payee_org_id, payee_farmer_id) = COALESCE(x.payee_org_id, x.payee_farmer_id);
    END IF;
    IF s IS NOT NULL THEN
      INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount)
      VALUES (s, x.kind, x.case_id, CASE x.kind WHEN 'backup_pay' THEN 'ค่าตอบแทนรถสำรอง ' WHEN 'prior_leg' THEN 'ค่าขนส่งช่วงรถเดิม ' ELSE 'ค่าปรับตามสัญญา ' END || x.case_no, x.approved_amount - CASE WHEN x.kind = 'penalty' THEN x.backup_amount ELSE 0 END) ON CONFLICT DO NOTHING;
    END IF;
    IF x.kind = 'penalty' AND x.backup_amount > 0 AND x.backup_org_id IS NOT NULL THEN
      INSERT INTO logistics.settlement (job_id, kind, payer_kind, payer_org_id, payer_farmer_id, payer_name, payee_org_id, due_on)
      VALUES (p_job, 'penalty_share', CASE WHEN x.payer_org_id IS NULL THEN 'farmer' ELSE 'organization' END, x.payer_org_id, x.payer_farmer_id, COALESCE((SELECT org_name FROM identity.organization WHERE org_id = x.payer_org_id), '-'), x.backup_org_id, (now() AT TIME ZONE 'Asia/Bangkok')::date + v_days) ON CONFLICT DO NOTHING;
      INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) SELECT settlement_id, 'penalty_share', x.case_id, 'ส่วนของรถสำรองจากค่าปรับ ' || x.case_no, x.backup_amount FROM logistics.settlement WHERE job_id = p_job AND kind = 'penalty_share' AND payee_org_id = x.backup_org_id ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION logistics.trg_settle_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('completed', 'approved') THEN PERFORM logistics.settle_sync(NEW.job_id); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS settle_job ON procurement.transport_job;
CREATE TRIGGER settle_job AFTER UPDATE OF status ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_settle_sync();
DROP TRIGGER IF EXISTS settle_extra ON logistics.work_extra;
CREATE TRIGGER settle_extra AFTER UPDATE OF status ON logistics.work_extra FOR EACH ROW EXECUTE FUNCTION logistics.trg_settle_sync();
DROP TRIGGER IF EXISTS settle_claim ON logistics.cargo_claim;
CREATE TRIGGER settle_claim AFTER UPDATE OF status ON logistics.cargo_claim FOR EACH ROW EXECUTE FUNCTION logistics.trg_settle_sync();
DROP TRIGGER IF EXISTS settle_case ON logistics.compensation_case;
CREATE TRIGGER settle_case AFTER UPDATE OF status ON logistics.compensation_case FOR EACH ROW EXECUTE FUNCTION logistics.trg_settle_sync();

/** ยอดรวม จ่ายแล้ว พักไว้ คงจ่าย ต้องคืน */
CREATE OR REPLACE VIEW logistics.v_settlement AS
SELECT b.*, CASE WHEN b.refund_due > 0 THEN 'refund_due' WHEN b.total <= b.paid THEN 'paid' WHEN b.payable = 0 THEN 'held' WHEN b.due_on < (now() AT TIME ZONE 'Asia/Bangkok')::date THEN 'overdue' ELSE 'due' END AS state
  FROM (SELECT a.*, GREATEST(a.total - a.paid - a.held, 0) AS payable, GREATEST(a.paid - a.total, 0) AS refund_due
          FROM (SELECT s.*, l.total, p.paid, p.reported, LEAST(GREATEST(l.total - p.paid, 0), COALESCE(h.held, 0)) AS held
                  FROM logistics.settlement s
                  CROSS JOIN LATERAL (SELECT COALESCE(sum(amount), 0) AS total FROM logistics.settlement_line WHERE settlement_id = s.settlement_id) l
                  CROSS JOIN LATERAL (SELECT COALESCE(sum(CASE WHEN direction = 'pay' THEN amount ELSE -amount END) FILTER (WHERE status = 'confirmed'), 0) AS paid, COALESCE(sum(amount) FILTER (WHERE status = 'reported'), 0) AS reported FROM logistics.settlement_payment WHERE settlement_id = s.settlement_id) p
                  LEFT JOIN LATERAL (SELECT sum(c.amount) AS held FROM logistics.cargo_claim c WHERE s.kind = 'freight' AND s.payer_kind <> 'receiver' AND c.job_id = s.job_id AND c.carrier_org_id = s.payee_org_id AND c.status IN ('open', 'disputed')) h ON true) a) b;

/** รายการปรับปรุงที่ผู้อนุมัติคนละคนกับผู้เตรียมอนุมัติแล้ว → เพิ่มบรรทัดอ้างอิงคำขอ */
CREATE OR REPLACE FUNCTION logistics.apply_adjustment(p_request uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r logistics.finance_request%ROWTYPE;
BEGIN
  SELECT * INTO r FROM logistics.finance_request WHERE request_id = p_request AND kind = 'adjustment' AND status = 'approved' AND decided_by <> prepared_by;
  IF NOT FOUND THEN RAISE EXCEPTION 'คำขอปรับปรุงยังไม่ได้รับอนุมัติ' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) VALUES (r.settlement_id, 'adjustment', r.request_id, 'ปรับปรุง ' || r.request_no || ' — ' || left(r.reason, 150), r.amount) ON CONFLICT DO NOTHING;
END $$;

-- ---------------------------------------------------------------- 7. ค่าธรรมเนียมตามฐานที่ล็อกไว้ + ส่วนแบ่ง
/** ส่วนแบ่งของเจ้าของคิว เส้นทาง และศูนย์ที่ของลงจริง — หักจากค่าธรรมเนียม ไม่เกิน 100% · เจ้าของที่เป็นผู้ขนส่งงานนั้นเองไม่ได้ส่วนแบ่ง */
CREATE OR REPLACE FUNCTION logistics.accrue_share(p_job uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH c AS (SELECT charge_id, carrier_org_id, fee_amount FROM procurement.transport_fee_charge WHERE job_id = p_job),
  win AS (SELECT f.queue_member_id, f.route_truck_id FROM logistics.dispatch_offer f, c WHERE f.job_id = p_job AND f.status = 'accepted' AND f.org_id = c.carrier_org_id ORDER BY f.responded_at DESC LIMIT 1),
  t AS (
    SELECT 'queue' AS kind, q.queue_id AS id, q.name, q.owner_org_id AS org FROM win JOIN logistics.truck_queue_member m ON m.member_id = win.queue_member_id JOIN logistics.truck_queue q ON q.queue_id = m.queue_id
    UNION ALL SELECT 'route', r.route_id, r.name, r.owner_org_id FROM win JOIN logistics.route_truck x ON x.route_truck_id = win.route_truck_id JOIN logistics.transport_route r ON r.route_id = x.route_id
    UNION ALL SELECT 'hub', h.hub_id, h.name, h.owner_org_id FROM logistics.hub h WHERE h.hub_id IN (SELECT hub_id FROM logistics.work_stop WHERE job_id = p_job AND kind = 'delivery' AND status = 'delivered' UNION SELECT drop_hub_id FROM logistics.work_rig WHERE job_id = p_job AND mode = 'drop')),
  p AS (SELECT t.*, c.charge_id, c.fee_amount, COALESCE((SELECT percent FROM logistics.share_rule s WHERE s.active AND s.kind = t.kind AND s.target_id = t.id), (SELECT percent FROM logistics.share_rule s WHERE s.active AND s.kind = t.kind AND s.target_id IS NULL), 0) AS pct
          FROM t, c WHERE t.org IS NOT NULL AND t.org <> c.carrier_org_id),
  z AS (SELECT p.*, round(p.pct * LEAST(1, 100 / NULLIF(sum(p.pct) OVER (), 0)), 2) AS use FROM p WHERE p.pct > 0)
  INSERT INTO logistics.fee_share (charge_id, job_id, kind, target_id, target_name, org_id, percent, amount)
  SELECT charge_id, p_job, kind, id, name, org, use, trunc(fee_amount * use / 100, 2) FROM z WHERE trunc(fee_amount * use / 100, 2) > 0 ON CONFLICT DO NOTHING;
$$;
CREATE OR REPLACE FUNCTION procurement.trg_transport_job_fee() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'procurement', 'public' AS $$
DECLARE v_days integer;
BEGIN
  IF NEW.status IS DISTINCT FROM 'delivered' OR OLD.status = 'delivered' OR NEW.carrier_org_id IS NULL OR COALESCE(NEW.fee_amount, 0) <= 0 OR COALESCE(NEW.agreed_price, 0) <= 0
     OR procurement.is_demo_org(NEW.requester_org_id) THEN   -- งานตัวอย่าง [DEMO] ไม่เกิดค่าธรรมเนียม
    RETURN NEW;
  END IF;
  SELECT due_days INTO v_days FROM procurement.seller_fee_config WHERE id;
  INSERT INTO procurement.transport_fee_charge (charge_no, job_id, carrier_org_id, base_amount, fee_percent, fee_amount, due_date)
  VALUES ('TF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
          NEW.job_id, NEW.carrier_org_id, COALESCE(NULLIF(NEW.fee_base_amount, 0), NEW.agreed_price), GREATEST(NEW.fee_percent, 0.01), NEW.fee_amount, (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE(v_days, 15))
  ON CONFLICT DO NOTHING;
  BEGIN PERFORM logistics.accrue_share(NEW.job_id); EXCEPTION WHEN OTHERS THEN RAISE WARNING 'accrue_share %: %', NEW.job_no, SQLERRM; END;   -- ส่วนแบ่งขัดข้องไม่ทำให้ส่งงานไม่ได้
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 8. พนักงานการเงิน และสิทธิ์
INSERT INTO identity.role (role_code, description) VALUES ('logistics.finance', 'การเงินขนส่ง — ดูยอด บันทึกและยืนยันรับเงิน ขอค่าใช้จ่ายเพิ่ม ดูรายงาน') ON CONFLICT (role_code) DO NOTHING;
CREATE OR REPLACE FUNCTION identity.set_logistics_staff_role(p_member_id uuid, p_role_code text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('logistics.fleet', 'logistics.dispatcher', 'logistics.queue', 'logistics.viewer', 'logistics.hub', 'logistics.finance') THEN
    RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของทีมขนส่ง: %', p_role_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member WHERE member_id = p_member_id) THEN
    RAISE EXCEPTION 'ไม่พบพนักงาน %', p_member_id;
  END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'logistics.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;

GRANT SELECT, INSERT, UPDATE ON logistics.rate_contract, logistics.work_extra, logistics.cargo_claim, logistics.settlement_payment, logistics.share_rule, logistics.finance_request TO agrolink_app;
GRANT SELECT ON logistics.settlement, logistics.settlement_line, logistics.v_settlement, logistics.fee_share TO agrolink_app;
GRANT UPDATE (request_id) ON logistics.fee_share TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.rate_contract_seq, logistics.cargo_claim_seq, logistics.finance_request_seq TO agrolink_app;
REVOKE ALL ON FUNCTION logistics.settle_sync(uuid, boolean), logistics.apply_adjustment(uuid), logistics.accrue_share(uuid), logistics.trg_settle_sync(), logistics.trg_incident_claim() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION logistics.settle_sync(uuid, boolean), logistics.apply_adjustment(uuid) TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: การเงินขนส่ง · ครบกำหนดจ่าย % วัน · เคลมภายใน % วัน · ส่วนแบ่งเริ่มต้น %', (SELECT default_pay_days FROM logistics.transport_settings), (SELECT claim_days FROM logistics.transport_settings), (SELECT string_agg(kind || ' ' || percent || '%', ', ' ORDER BY kind) FROM logistics.share_rule WHERE active AND target_id IS NULL); END $$;
