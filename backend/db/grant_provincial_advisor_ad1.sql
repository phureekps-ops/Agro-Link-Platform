-- ============================================================
-- AgroLink สำนักงานจังหวัด — ที่ปรึกษา AgroLink — 2026-12
--   1. ฝ่ายบัญชี          บทบาทใหม่ในทีมของ CEO จังหวัด (agent.finance): เห็นเฉพาะรายได้ ใบแจ้งยอด และการจ่ายที่ปรึกษา
--   2. advisor_cap        เพดานอัตราที่ส่วนกลางกำหนด (% ของส่วนแบ่งที่จังหวัดได้รับ) เป็นรุ่นตามเดือน เริ่มที่ 50%
--   3. advisor            ที่ปรึกษาที่ CEO แต่งตั้ง · อายุ (term) · อัตรา (rate) · ประวัติ (event)
--                         อัตราใหม่มีผลเดือนถัดจากเดือนที่ที่ปรึกษากดรับทราบ ไม่ย้อนหลัง
--   4. advisor_split      คิดส่วนของที่ปรึกษาจากส่วนแบ่งของจังหวัด เฉพาะรายการของสมาชิกที่ตนแนะนำ (สูตรเดียวทั้งใบจริงและประมาณการ)
--   5. ใบแจ้งยอดที่ปรึกษา   ออกเองเมื่อส่วนกลางอนุมัติใบของจังหวัด · ยกเลิกตามใบของจังหวัด · ออกแล้วแก้ยอดไม่ได้
--                         จ่ายได้เมื่อจังหวัดได้รับเงินจากส่วนกลางแล้ว · CEO จ่ายให้ที่ปรึกษาโดยตรง ระบบบันทึกหลักฐาน ไม่ตัดเงิน
-- ส่วนแบ่งของส่วนกลาง กองทุน และจังหวัดไม่เปลี่ยน · ยังไม่มีที่ปรึกษา = ทุกอย่างเหมือนเดิม
-- รันหลัง grant_national_member_m9.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('membership.v_invitee') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m5.sql ก่อน'; END IF;
  IF to_regclass('provincial.share_policy') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m7.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ฝ่ายบัญชี
INSERT INTO identity.role (role_code, description) VALUES
  ('agent.finance', 'ฝ่ายบัญชีของ CEO จังหวัด — ดูส่วนแบ่งรายได้ ใบแจ้งยอด และบันทึกการจ่ายที่ปรึกษา ไม่เห็นข้อมูลสมาชิก')
ON CONFLICT (role_code) DO NOTHING;

CREATE OR REPLACE FUNCTION identity.set_agent_staff_role(p_member_id uuid, p_role_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = identity, pg_temp AS $$
BEGIN
  IF p_role_code NOT IN ('agent.manager', 'agent.sales', 'agent.finance', 'agent.dock', 'agent.viewer') THEN
    RAISE EXCEPTION 'role_code ไม่ใช่บทบาทของทีมตัวแทน: %', p_role_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.organization_member m JOIN identity.organization o ON o.org_id = m.org_id
                  WHERE m.member_id = p_member_id AND o.org_type = 'ProvincialAgent') THEN
    RAISE EXCEPTION 'ไม่พบพนักงานของตัวแทน %', p_member_id;
  END IF;
  DELETE FROM identity.subject_role WHERE subject_type = 'organization_member' AND subject_id = p_member_id AND role_code LIKE 'agent.%';
  INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', p_member_id, p_role_code);
END $$;
REVOKE ALL ON FUNCTION identity.set_agent_staff_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.set_agent_staff_role(uuid, text) TO agrolink_app;

-- ---------------------------------------------------------------- 2. เพดานอัตรา
CREATE TABLE IF NOT EXISTS provincial.advisor_cap (
  cap_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cap_percent    numeric(5,2) NOT NULL CHECK (cap_percent BETWEEN 0 AND 100),
  effective_from date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  active         boolean NOT NULL DEFAULT true,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS advisor_cap_active ON provincial.advisor_cap (effective_from) WHERE active;
INSERT INTO provincial.advisor_cap (cap_percent, effective_from, created_by, note)
SELECT 50, DATE '2020-01-01', 'migration', 'ค่าเริ่มต้น' WHERE NOT EXISTS (SELECT 1 FROM provincial.advisor_cap);

-- ---------------------------------------------------------------- 3. ที่ปรึกษา
CREATE SEQUENCE IF NOT EXISTS provincial.advisor_seq;
CREATE TABLE IF NOT EXISTS provincial.advisor (
  advisor_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  advisor_no      text NOT NULL UNIQUE,
  agent_org_id    uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code   text NOT NULL REFERENCES registry.province(province_code),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  kind            text NOT NULL CHECK (kind IN ('paid', 'honorary')),               -- honorary = กิตติมศักดิ์ ไม่รับส่วนแบ่ง
  status          text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'ended')),
  member_id       uuid REFERENCES membership.member(member_id),
  invite_id       uuid UNIQUE REFERENCES provincial.invite(invite_id),
  code_hmac       text UNIQUE,                                                      -- รหัสเชิญ (เก็บเฉพาะค่าแฮช ใช้ครั้งเดียว)
  code_expires_at timestamptz,
  accepted_at     timestamptz,
  terms_version   integer,
  identity_checked_at timestamptz,                                                  -- CEO ตรวจบัตรหรือหนังสือรับรองแล้ว (ไม่เก็บเลขบัตร)
  identity_checked_by text,
  suspended_by    text CHECK (suspended_by IN ('hq', 'agent')),
  status_note     text CHECK (status_note IS NULL OR char_length(status_note) <= 300),
  note            text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  ended_at        timestamptz,
  CONSTRAINT advisor_accepted CHECK (status NOT IN ('active', 'suspended') OR (member_id IS NOT NULL AND invite_id IS NOT NULL AND accepted_at IS NOT NULL)),
  CONSTRAINT advisor_ended CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
  CONSTRAINT advisor_suspended CHECK ((status = 'suspended') = (suspended_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS advisor_agent ON provincial.advisor (agent_org_id, status);
CREATE INDEX IF NOT EXISTS advisor_member ON provincial.advisor (member_id) WHERE member_id IS NOT NULL;
-- สมาชิกคนหนึ่งเป็นที่ปรึกษาของ CEO รายเดียวกันได้ครั้งละหนึ่งตำแหน่ง
CREATE UNIQUE INDEX IF NOT EXISTS advisor_one ON provincial.advisor (agent_org_id, member_id) WHERE status IN ('active', 'suspended');

CREATE TABLE IF NOT EXISTS provincial.advisor_term (
  advisor_id  uuid NOT NULL REFERENCES provincial.advisor(advisor_id),
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (advisor_id, starts_on),
  CHECK (ends_on >= starts_on)
);
CREATE TABLE IF NOT EXISTS provincial.advisor_rate (
  rate_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  advisor_id      uuid NOT NULL REFERENCES provincial.advisor(advisor_id),
  percent         numeric(5,2) NOT NULL CHECK (percent BETWEEN 0 AND 100),           -- % ของส่วนแบ่งที่จังหวัดได้รับจากรายการนั้น
  status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'cancelled')),
  effective_from  date CHECK (effective_from IS NULL OR extract(day FROM effective_from) = 1),
  acknowledged_at timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'active' OR (effective_from IS NOT NULL AND acknowledged_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS advisor_rate_proposed ON provincial.advisor_rate (advisor_id) WHERE status = 'proposed';
CREATE INDEX IF NOT EXISTS advisor_rate_at ON provincial.advisor_rate (advisor_id, effective_from) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS provincial.advisor_event (
  event_id    bigserial PRIMARY KEY,
  advisor_id  uuid NOT NULL REFERENCES provincial.advisor(advisor_id),
  kind        text NOT NULL,
  status      text NOT NULL,                                                        -- สถานะหลังเหตุการณ์ (ใช้หาว่าช่วงใดถูกระงับ)
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS advisor_event_a ON provincial.advisor_event (advisor_id, created_at);

-- รวมเลขสมาชิก → ตำแหน่งที่ปรึกษาตามไปเลขที่ใช้ต่อ
CREATE OR REPLACE FUNCTION provincial.trg_advisor_member_merge() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE provincial.advisor a SET member_id = NEW.merged_into, updated_at = now() WHERE a.member_id = NEW.member_id
     AND NOT (a.status IN ('active', 'suspended') AND EXISTS (SELECT 1 FROM provincial.advisor x WHERE x.agent_org_id = a.agent_org_id AND x.member_id = NEW.merged_into AND x.status IN ('active', 'suspended')));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS advisor_member_merge ON membership.member;
CREATE TRIGGER advisor_member_merge AFTER UPDATE OF merged_into ON membership.member FOR EACH ROW WHEN (NEW.merged_into IS NOT NULL) EXECUTE FUNCTION provincial.trg_advisor_member_merge();

-- ---------------------------------------------------------------- 5ก. ตารางใบแจ้งยอดและการจ่ายของที่ปรึกษา
CREATE TABLE IF NOT EXISTS provincial.advisor_payment (
  payment_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  advisor_id  uuid NOT NULL REFERENCES provincial.advisor(advisor_id),
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),                             -- ยอดก่อนหักภาษี = ผลรวมใบที่จ่ายครั้งนี้
  withheld    numeric(14,2) NOT NULL DEFAULT 0 CHECK (withheld >= 0 AND withheld < amount),   -- ภาษีหัก ณ ที่จ่ายที่ CEO หักไว้
  paid_on     date NOT NULL,
  bank_ref    text NOT NULL CHECK (char_length(bank_ref) BETWEEN 2 AND 120),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS provincial.advisor_statement_seq;
CREATE TABLE IF NOT EXISTS provincial.advisor_statement (
  statement_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_no   text NOT NULL UNIQUE,
  advisor_id     uuid NOT NULL REFERENCES provincial.advisor(advisor_id),
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  source_statement_id uuid NOT NULL REFERENCES provincial.statement(statement_id),
  period         text NOT NULL,
  status         text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'paid', 'void')),
  total          numeric(14,2) NOT NULL,                                             -- ติดลบได้เมื่อมีแต่รายการหักคืน (นำไปหักในการจ่ายครั้งถัดไป)
  payment_id     uuid REFERENCES provincial.advisor_payment(payment_id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (payment_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS advisor_statement_once ON provincial.advisor_statement (advisor_id, source_statement_id) WHERE status <> 'void';
CREATE INDEX IF NOT EXISTS advisor_statement_agent ON provincial.advisor_statement (agent_org_id, period);
CREATE TABLE IF NOT EXISTS provincial.advisor_statement_line (
  line_id        bigserial PRIMARY KEY,
  statement_id   uuid NOT NULL REFERENCES provincial.advisor_statement(statement_id),
  source_line_id bigint NOT NULL REFERENCES provincial.statement_line(line_id),
  kind           text NOT NULL CHECK (kind IN ('share', 'reversal')),
  revenue_type   text NOT NULL,
  side           text NOT NULL,
  member_id      uuid NOT NULL REFERENCES membership.member(member_id),
  recognized_at  timestamptz,
  province_share numeric(14,2) NOT NULL,
  percent        numeric(5,2) NOT NULL,
  amount         numeric(14,2) NOT NULL,
  voided         boolean NOT NULL DEFAULT false
);
-- ส่วนแบ่งของจังหวัดหนึ่งบรรทัดให้ที่ปรึกษาได้คนเดียวครั้งเดียว
CREATE UNIQUE INDEX IF NOT EXISTS advisor_statement_line_once ON provincial.advisor_statement_line (source_line_id) WHERE NOT voided;
CREATE INDEX IF NOT EXISTS advisor_statement_line_s ON provincial.advisor_statement_line (statement_id);

-- ---------------------------------------------------------------- 4. สูตร
/** เป็นธุรกิจของที่ปรึกษาเองหรือไม่: เลขสมาชิกเดียวกัน ดูแลกันอยู่ หรือใช้เบอร์/LINE เดียวกัน */
CREATE OR REPLACE FUNCTION provincial.advisor_own(p_advisor uuid, p_member uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH s AS (SELECT member_id, subject_type AS t, subject_id AS id FROM membership.member_account WHERE member_id IN (p_advisor, p_member) AND relation = 'self' AND ended_at IS NULL
             UNION ALL SELECT x, 'member', x FROM unnest(ARRAY[p_advisor, p_member]) x),
       g AS (SELECT member_id, subject_type AS t, subject_id AS id FROM membership.member_account WHERE member_id IN (p_advisor, p_member) AND relation = 'manages' AND ended_at IS NULL),
       l AS (SELECT s.member_id, li.kind, li.value FROM s JOIN authn.login_identity li ON li.subject_type = s.t AND li.subject_id = s.id AND li.revoked_at IS NULL)
  SELECT p_advisor = p_member
      OR EXISTS (SELECT 1 FROM g JOIN s ON s.t = g.t AND s.id = g.id AND s.member_id <> g.member_id)
      OR EXISTS (SELECT 1 FROM l a JOIN l b ON a.kind = b.kind AND a.value = b.value WHERE a.member_id = p_advisor AND b.member_id = p_member);
$$;

/** สมาชิกที่ที่ปรึกษาแนะนำ (มาจากลิงก์ของตน และไม่ได้เป็นสมาชิกอยู่ก่อน) · own = ธุรกิจของตนเอง ไม่นับส่วนแบ่ง */
CREATE OR REPLACE FUNCTION provincial.advisor_members(p_advisor uuid) RETURNS TABLE (member_id uuid, joined_at timestamptz, own boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT i.member_id, i.joined_at, provincial.advisor_own(a.member_id, i.member_id)
    FROM provincial.advisor a JOIN membership.v_invitee i ON i.invite_id = a.invite_id JOIN membership.member m ON m.member_id = i.member_id
   WHERE a.advisor_id = p_advisor AND m.created_at >= i.joined_at - interval '1 hour';
$$;

/**
 * ส่วนของที่ปรึกษาจากบรรทัดส่วนแบ่งของจังหวัด (p_lines: ref kind revenue_type source_id side party_type party_id payer_org_id recognized_at share_amount)
 *   share    = ส่วนแบ่งจังหวัดของรายการ × อัตราที่มีผล ณ เดือนที่ได้รับเงิน (ไม่เกินเพดาน ณ เดือนนั้น) ปัดเศษสตางค์ลง
 *   reversal = หักคืนเท่าที่เคยให้จริง แม้อัตราหรือสถานะเปลี่ยนไปแล้ว
 *   ไม่นับ: ประกันภัย (ค่าแนะนำอาจต้องมีใบอนุญาต) · ธุรกิจของที่ปรึกษาเอง · นอกอายุตำแหน่ง · ช่วงที่ถูกระงับ
 */
CREATE OR REPLACE FUNCTION provincial.advisor_split(p_agent uuid, p_lines jsonb)
RETURNS TABLE (ref text, advisor_id uuid, member_id uuid, percent numeric, province_share numeric, amount numeric) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH l AS MATERIALIZED (
         SELECT x.*, (x.recognized_at AT TIME ZONE 'Asia/Bangkok')::date AS day, date_trunc('month', x.recognized_at AT TIME ZONE 'Asia/Bangkok')::date AS month
           FROM jsonb_to_recordset(p_lines) x(ref text, kind text, revenue_type text, source_id uuid, side text, party_type text, party_id uuid, payer_org_id uuid, recognized_at timestamptz, share_amount numeric)),
       pay AS (
         SELECT l.ref, a.advisor_id, i.member_id, LEAST(r.percent, COALESCE(k.cap_percent, 100)) AS pct, l.share_amount
           FROM l
           JOIN membership.member_account ma ON ma.subject_type = CASE WHEN l.party_id IS NULL THEN 'organization' ELSE l.party_type END AND ma.subject_id = COALESCE(l.party_id, l.payer_org_id) AND ma.relation = 'self' AND ma.ended_at IS NULL
           JOIN membership.v_invitee i ON i.member_id = ma.member_id
           JOIN membership.member m ON m.member_id = i.member_id AND m.created_at >= i.joined_at - interval '1 hour'
           JOIN provincial.advisor a ON a.invite_id = i.invite_id AND a.agent_org_id = p_agent AND a.kind = 'paid' AND l.recognized_at >= a.accepted_at AND (a.ended_at IS NULL OR l.recognized_at < a.ended_at)
           JOIN LATERAL (SELECT z.percent FROM provincial.advisor_rate z WHERE z.advisor_id = a.advisor_id AND z.status = 'active' AND z.effective_from <= l.month ORDER BY z.effective_from DESC, z.acknowledged_at DESC LIMIT 1) r ON true
           LEFT JOIN LATERAL (SELECT z.cap_percent FROM provincial.advisor_cap z WHERE z.active AND z.effective_from <= l.month ORDER BY z.effective_from DESC LIMIT 1) k ON true
          WHERE l.kind = 'share' AND l.share_amount > 0 AND l.revenue_type NOT IN ('insurance_fee')
            AND EXISTS (SELECT 1 FROM provincial.advisor_term t WHERE t.advisor_id = a.advisor_id AND l.day BETWEEN t.starts_on AND t.ends_on)
            AND COALESCE((SELECT e.status FROM provincial.advisor_event e WHERE e.advisor_id = a.advisor_id AND e.created_at <= l.recognized_at ORDER BY e.created_at DESC, e.event_id DESC LIMIT 1), 'active') <> 'suspended'
            AND NOT provincial.advisor_own(a.member_id, i.member_id))
  SELECT pay.ref, pay.advisor_id, pay.member_id, pay.pct, pay.share_amount, trunc(pay.share_amount * pay.pct / 100, 2) FROM pay WHERE trunc(pay.share_amount * pay.pct / 100, 2) > 0
  UNION ALL
  SELECT l.ref, o.advisor_id, o.member_id, o.percent, -o.province_share, -o.amount
    FROM l JOIN LATERAL (SELECT s.advisor_id, d.member_id, d.percent, d.province_share, d.amount
                           FROM provincial.statement_line p JOIN provincial.advisor_statement_line d ON d.source_line_id = p.line_id AND d.kind = 'share' AND NOT d.voided
                           JOIN provincial.advisor_statement s ON s.statement_id = d.statement_id AND s.agent_org_id = p_agent
                          WHERE p.revenue_type = l.revenue_type AND p.source_id = l.source_id AND p.side = COALESCE(l.side, 'payer') AND p.kind = 'share' AND NOT p.voided ORDER BY d.line_id DESC LIMIT 1) o ON true
   WHERE l.kind = 'reversal';
$$;

-- ---------------------------------------------------------------- 5ข. ออกใบเมื่อใบของจังหวัดอนุมัติ · ยกเลิกตามกัน
CREATE OR REPLACE FUNCTION provincial.issue_advisor_statements(p_statement uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_s provincial.statement; v_n integer := 0; v_a record; v_id uuid;
BEGIN
  SELECT * INTO v_s FROM provincial.statement WHERE statement_id = p_statement;
  IF v_s.status NOT IN ('approved', 'paid') OR NOT EXISTS (SELECT 1 FROM provincial.advisor WHERE agent_org_id = v_s.agent_org_id) THEN RETURN 0; END IF;
  FOR v_a IN
    WITH x AS MATERIALIZED (SELECT z.* FROM provincial.advisor_split(v_s.agent_org_id,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object('ref', l.line_id, 'kind', l.kind, 'revenue_type', l.revenue_type, 'source_id', l.source_id, 'side', l.side, 'party_type', l.party_type, 'party_id', l.party_id,
                     'payer_org_id', l.payer_org_id, 'recognized_at', l.recognized_at, 'share_amount', l.share_amount)), '[]'::jsonb)
               FROM provincial.statement_line l WHERE l.statement_id = p_statement AND NOT l.voided AND l.kind IN ('share', 'reversal'))) z
            WHERE NOT EXISTS (SELECT 1 FROM provincial.advisor_statement_line d WHERE d.source_line_id = z.ref::bigint AND NOT d.voided))
    SELECT advisor_id, sum(amount) AS total, array_agg(ref::bigint) AS refs, jsonb_object_agg(ref, to_jsonb(x)) AS body FROM x GROUP BY advisor_id
  LOOP
    INSERT INTO provincial.advisor_statement (statement_no, advisor_id, agent_org_id, source_statement_id, period, total)
    VALUES ('AS-' || replace(v_s.period, '-', '') || '-' || lpad(nextval('provincial.advisor_statement_seq')::text, 5, '0'), v_a.advisor_id, v_s.agent_org_id, p_statement, v_s.period, v_a.total) RETURNING statement_id INTO v_id;
    INSERT INTO provincial.advisor_statement_line (statement_id, source_line_id, kind, revenue_type, side, member_id, recognized_at, province_share, percent, amount)
    SELECT v_id, l.line_id, l.kind, l.revenue_type, l.side, (b ->> 'member_id')::uuid, l.recognized_at, (b ->> 'province_share')::numeric, (b ->> 'percent')::numeric, (b ->> 'amount')::numeric
      FROM provincial.statement_line l, LATERAL (SELECT v_a.body -> l.line_id::text AS b) q WHERE l.line_id = ANY (v_a.refs);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION provincial.trg_statement_advisor() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.status = 'approved' THEN PERFORM provincial.issue_advisor_statements(NEW.statement_id);
  ELSIF NEW.status = 'void' THEN
    UPDATE provincial.advisor_statement_line d SET voided = true FROM provincial.advisor_statement s WHERE s.statement_id = d.statement_id AND s.source_statement_id = NEW.statement_id AND s.status = 'issued';
    UPDATE provincial.advisor_statement SET status = 'void' WHERE source_statement_id = NEW.statement_id AND status = 'issued';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS statement_advisor ON provincial.statement;
CREATE TRIGGER statement_advisor AFTER UPDATE OF status ON provincial.statement FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION provincial.trg_statement_advisor();

/** ใบที่ออกแล้วแก้ยอดไม่ได้ · จ่ายได้เมื่อจังหวัดได้รับเงินจากส่วนกลางแล้ว · จ่ายแล้วเปลี่ยนไม่ได้ */
CREATE OR REPLACE FUNCTION provincial.trg_advisor_statement_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'status' - 'payment_id') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'payment_id') OR OLD.status <> 'issued' THEN
    RAISE EXCEPTION 'ใบแจ้งยอดที่ปรึกษา % แก้ไม่ได้', OLD.statement_no USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND NOT EXISTS (SELECT 1 FROM provincial.statement s WHERE s.statement_id = NEW.source_statement_id AND s.status = 'paid') THEN
    RAISE EXCEPTION 'จังหวัดยังไม่ได้รับเงินของใบ %', OLD.statement_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS advisor_statement_guard ON provincial.advisor_statement;
CREATE TRIGGER advisor_statement_guard BEFORE UPDATE OR DELETE ON provincial.advisor_statement FOR EACH ROW EXECUTE FUNCTION provincial.trg_advisor_statement_guard();
CREATE OR REPLACE FUNCTION provincial.trg_advisor_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'voided') IS DISTINCT FROM (to_jsonb(OLD) - 'voided') OR OLD.voided THEN
    RAISE EXCEPTION 'บรรทัดในใบแจ้งยอดที่ปรึกษาแก้ไม่ได้' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS advisor_line_guard ON provincial.advisor_statement_line;
CREATE TRIGGER advisor_line_guard BEFORE UPDATE OR DELETE ON provincial.advisor_statement_line FOR EACH ROW EXECUTE FUNCTION provincial.trg_advisor_line_guard();

-- ---------------------------------------------------------------- 6. สิทธิ์
REVOKE ALL ON FUNCTION provincial.advisor_own(uuid, uuid), provincial.advisor_members(uuid), provincial.advisor_split(uuid, jsonb), provincial.issue_advisor_statements(uuid),
  provincial.trg_statement_advisor(), provincial.trg_advisor_member_merge(), provincial.trg_advisor_statement_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provincial.advisor_own(uuid, uuid), provincial.advisor_members(uuid), provincial.advisor_split(uuid, jsonb) TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON provincial.advisor, provincial.advisor_cap, provincial.advisor_rate TO agrolink_app;
GRANT SELECT, INSERT ON provincial.advisor_term, provincial.advisor_event, provincial.advisor_payment TO agrolink_app;
GRANT SELECT ON provincial.advisor_statement, provincial.advisor_statement_line TO agrolink_app;
GRANT UPDATE (status, payment_id) ON provincial.advisor_statement TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.advisor_seq, provincial.advisor_event_event_id_seq TO agrolink_app;

SELECT 'พร้อมใช้: ที่ปรึกษา AgroLink' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'provincial' AND tablename LIKE 'advisor%') AS advisor_tables,
       (SELECT cap_percent FROM provincial.advisor_cap WHERE active ORDER BY effective_from DESC LIMIT 1) AS cap_percent, (SELECT count(*) FROM provincial.advisor) AS advisors;
