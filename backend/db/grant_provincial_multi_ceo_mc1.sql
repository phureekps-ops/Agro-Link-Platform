-- ============================================================
-- AgroLink หลาย CEO ต่อจังหวัด + ส่วนแบ่งแยกขา 35/20/5/5 (V.8) — 2026-12
--   1. provincial.multi_ceo      จังหวัดที่มี CEO ได้หลายราย (เริ่มที่กรุงเทพฯ และปริมณฑล 5 จังหวัด) จังหวัดอื่นยังเป็นจังหวัดละ 1 ราย
--   2. territory                 เพิ่มรหัส CEO (เช่น PTE-CEO-01) ขอบเขตที่ดูแล และเวลาที่เริ่มใช้แบบหลายราย
--   3. provincial.ceo_scope      ตลาด อำเภอ หรือประเภทธุรกิจที่ CEO แต่ละรายดูแล (ใช้เสนอชื่อ CEO ให้ส่วนกลางยืนยัน)
--   4. provincial.member_ceo     CEO ที่ดูแลสมาชิกแต่ละราย ส่วนกลางยืนยัน · เก็บทุกช่วงเวลา แก้ย้อนหลังไม่ได้
--   5. provincial.ceo_on()       CEO ที่มีสิทธิ์ของสมาชิก ณ เวลาหนึ่ง พร้อมเหตุผลเมื่อไม่มี
--   6. share_policy              วิธีแบ่งใหม่ 'legs' = ร้อยละของค่าธรรมเนียมเต็ม: ฝั่งผู้ซื้อ ฝั่งผู้ขาย Reward Marketing ที่เหลือเป็นของส่วนกลาง
--   7. provincial.fee_split      บันทึกการแบ่งค่าธรรมเนียมทุกรายการ ทุกส่วนรวมกันเท่ากับค่าธรรมเนียมพอดี
--   8. provincial.pool_request   ขอใช้เงิน Reward Pool และ Marketing Pool: คนขอกับคนอนุมัติต้องเป็นคนละคน
--   ไฟล์นี้ไม่เปิดใช้อัตราใด ทุกบริการยังแบ่งแบบเดิมที่ 0% จนกว่าจะตั้งในหน้าแอดมิน
-- รันหลัง grant_national_member_m7.sql grant_provincial_contract_ct1.sql และ grant_market_landing_ld1.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('provincial.share_policy') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m7.sql ก่อน'; END IF;
  IF to_regclass('provincial.contract') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_contract_ct1.sql ก่อน'; END IF;
  IF to_regclass('market.landing_site_member') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_landing_ld1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. จังหวัดที่มี CEO ได้หลายราย
CREATE TABLE IF NOT EXISTS provincial.multi_ceo (
  province_code  text PRIMARY KEY REFERENCES registry.province(province_code),
  since          timestamptz NOT NULL DEFAULT now(),
  set_by         text NOT NULL
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM provincial.multi_ceo) THEN
    INSERT INTO provincial.multi_ceo (province_code, set_by) SELECT province_code, 'migration' FROM registry.province WHERE iso_code IN ('TH-10', 'TH-11', 'TH-12', 'TH-13', 'TH-73', 'TH-74');
  END IF;
END $$;

-- ---------------------------------------------------------------- 2. เขตของ CEO
ALTER TABLE provincial.territory ADD COLUMN IF NOT EXISTS ceo_code text;
ALTER TABLE provincial.territory ADD COLUMN IF NOT EXISTS scope_label text CHECK (scope_label IS NULL OR char_length(scope_label) <= 200);
-- NULL = ดูแลสมาชิกทั้งจังหวัดรายเดียว · มีค่า = ตั้งแต่เวลานั้นดูแลเฉพาะสมาชิกที่ส่วนกลางยืนยันให้ (-infinity = เป็นแบบนี้ตั้งแต่เริ่มเขต)
ALTER TABLE provincial.territory ADD COLUMN IF NOT EXISTS shared_from timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS territory_ceo_code ON provincial.territory (ceo_code);

CREATE OR REPLACE FUNCTION provincial.trg_territory_ceo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('territory:' || NEW.province_code, 0));
  IF NEW.ceo_code IS NULL THEN
    SELECT COALESCE(abbr, iso_code, province_code) INTO a FROM registry.province WHERE province_code = NEW.province_code;
    NEW.ceo_code := a || '-CEO-' || lpad((COALESCE((SELECT max(substring(t.ceo_code FROM '([0-9]+)$')::int) FROM provincial.territory t WHERE t.province_code = NEW.province_code), 0) + 1)::text, 2, '0');
  END IF;
  IF NEW.shared_from IS NULL AND EXISTS (SELECT 1 FROM provincial.multi_ceo m WHERE m.province_code = NEW.province_code) THEN NEW.shared_from := '-infinity'; END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE r record; a text; BEGIN
  FOR r IN SELECT territory_id, province_code FROM provincial.territory WHERE ceo_code IS NULL ORDER BY province_code, created_at, territory_id LOOP
    SELECT COALESCE(abbr, iso_code, province_code) INTO a FROM registry.province WHERE province_code = r.province_code;
    UPDATE provincial.territory t SET ceo_code = a || '-CEO-' || lpad((COALESCE((SELECT max(substring(x.ceo_code FROM '([0-9]+)$')::int) FROM provincial.territory x WHERE x.province_code = r.province_code), 0) + 1)::text, 2, '0') WHERE t.territory_id = r.territory_id;
  END LOOP;
END $$;
ALTER TABLE provincial.territory ALTER COLUMN ceo_code SET NOT NULL;
DROP TRIGGER IF EXISTS territory_ceo ON provincial.territory;
CREATE TRIGGER territory_ceo BEFORE INSERT ON provincial.territory FOR EACH ROW EXECUTE FUNCTION provincial.trg_territory_ceo();

-- จังหวัดละ 1 รายใช้เฉพาะเขตที่ดูแลทั้งจังหวัด · รายเดียวกันถือจังหวัดเดียวกันซ้ำไม่ได้
DO $$ BEGIN
  IF (SELECT pg_get_indexdef(to_regclass('provincial.territory_one_agent'))) NOT LIKE '%shared_from%' THEN DROP INDEX provincial.territory_one_agent; END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS territory_one_agent ON provincial.territory (province_code) WHERE status <> 'ended' AND shared_from IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS territory_agent_once ON provincial.territory (province_code, agent_org_id) WHERE status <> 'ended';

-- ---------------------------------------------------------------- 3. ขอบเขตที่ใช้เสนอชื่อ CEO
CREATE TABLE IF NOT EXISTS provincial.ceo_scope (
  scope_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  territory_id  uuid NOT NULL REFERENCES provincial.territory(territory_id),
  kind          text NOT NULL CHECK (kind IN ('market', 'district', 'business')),
  value         text NOT NULL CHECK (char_length(value) BETWEEN 2 AND 120),      -- ชื่อตลาด · รหัสอำเภอ TH-13-01 · รหัสประเภทธุรกิจ M01
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (territory_id, kind, value)
);
/** ตลาดที่สมาชิกบอกว่าค้าขายประจำ (ไม่บังคับ) */
CREATE TABLE IF NOT EXISTS provincial.member_market (
  member_id   uuid PRIMARY KEY REFERENCES membership.member(member_id),
  market      text NOT NULL CHECK (char_length(market) BETWEEN 2 AND 120),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 4. CEO ที่ดูแลสมาชิกแต่ละราย
CREATE TABLE IF NOT EXISTS provincial.member_ceo (
  assign_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id      uuid NOT NULL REFERENCES membership.member(member_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  territory_id   uuid NOT NULL REFERENCES provincial.territory(territory_id),
  basis          text NOT NULL CHECK (basis IN ('market', 'district', 'business', 'manual', 'existing')),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  valid_from     timestamptz NOT NULL DEFAULT clock_timestamp(),
  valid_to       timestamptz,
  confirmed_by   text NOT NULL,
  ended_by       text,
  end_note       text CHECK (end_note IS NULL OR char_length(end_note) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_ceo_period CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT member_ceo_ended CHECK ((valid_to IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS member_ceo_now ON provincial.member_ceo (member_id, province_code) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS member_ceo_territory ON provincial.member_ceo (territory_id) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS member_ceo_member ON provincial.member_ceo (member_id, valid_from);

/** ประวัติแก้ไม่ได้: เพิ่มช่วงใหม่ตั้งแต่ตอนนี้ และปิดช่วงเดิมได้ครั้งเดียว */
CREATE OR REPLACE FUNCTION provincial.trg_member_ceo_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ลบประวัติผู้ดูแลสมาชิกไม่ได้' USING ERRCODE = 'check_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.basis <> 'existing' AND NEW.valid_from < now() - interval '5 minutes' THEN RAISE EXCEPTION 'กำหนดผู้ดูแลย้อนหลังไม่ได้' USING ERRCODE = 'check_violation'; END IF;
    IF NOT EXISTS (SELECT 1 FROM provincial.territory t WHERE t.territory_id = NEW.territory_id AND t.province_code = NEW.province_code AND t.status <> 'ended' AND t.shared_from IS NOT NULL) THEN
      RAISE EXCEPTION 'CEO รายนี้ไม่ได้ดูแลจังหวัดนี้' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.valid_to IS NOT NULL OR (to_jsonb(NEW) - ARRAY['valid_to', 'ended_by', 'end_note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['valid_to', 'ended_by', 'end_note'])
     OR (NEW.valid_to IS NOT NULL AND NEW.valid_to < now() - interval '5 minutes' AND NEW.valid_to <> NEW.valid_from) THEN
    RAISE EXCEPTION 'แก้ประวัติผู้ดูแลสมาชิกไม่ได้' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS member_ceo_guard ON provincial.member_ceo;
CREATE TRIGGER member_ceo_guard BEFORE INSERT OR UPDATE OR DELETE ON provincial.member_ceo FOR EACH ROW EXECUTE FUNCTION provincial.trg_member_ceo_guard();

/** จังหวัดที่สมาชิกมีกิจการอยู่ (ตามบัญชีที่เปิดแล้ว · ยังไม่เปิดบัญชี = จังหวัดที่สมัคร) · ไม่รวม CEO จังหวัด */
CREATE OR REPLACE VIEW provincial.v_member_province AS
  SELECT a.member_id, COALESCE(f.region_code, o.region_code) AS iso_code, min(COALESCE(f.district_code, o.district_code)) AS district_code
    FROM membership.member_account a
    LEFT JOIN identity.farmer f ON a.subject_type = 'farmer' AND f.farmer_id = a.subject_id AND f.status <> 'closed'
    LEFT JOIN identity.organization o ON a.subject_type = 'organization' AND o.org_id = a.subject_id AND o.org_type <> 'ProvincialAgent'
   WHERE a.relation = 'self' AND a.ended_at IS NULL AND COALESCE(f.region_code, o.region_code) IS NOT NULL GROUP BY 1, 2
  UNION ALL
  SELECT m.member_id, m.region_code, m.district_code FROM membership.member m
   WHERE m.status = 'active' AND m.region_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.member_id = m.member_id AND a.relation = 'self' AND a.ended_at IS NULL);

/** จังหวัดเปลี่ยนเป็นหลาย CEO: สมาชิกเดิมอยู่กับ CEO เดิมต่อ จนกว่าส่วนกลางจะย้าย */
CREATE OR REPLACE FUNCTION provincial.share_province(p_province text, p_by text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t record; n integer := 0; at timestamptz := clock_timestamp();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('territory:' || p_province, 0));
  INSERT INTO provincial.multi_ceo (province_code, since, set_by) VALUES (p_province, at, p_by) ON CONFLICT DO NOTHING;
  SELECT x.territory_id INTO t FROM provincial.territory x WHERE x.province_code = p_province AND x.status <> 'ended' AND x.shared_from IS NULL;
  IF NOT FOUND THEN RETURN 0; END IF;
  UPDATE provincial.territory SET shared_from = at, updated_at = now() WHERE territory_id = t.territory_id;
  UPDATE market.landing_site SET territory_id = t.territory_id WHERE province_code = p_province AND territory_id IS NULL;
  INSERT INTO provincial.member_ceo (member_id, province_code, territory_id, basis, valid_from, confirmed_by)
    SELECT v.member_id, p_province, t.territory_id, 'existing', at, p_by FROM provincial.v_member_province v JOIN registry.province p ON p.iso_code = v.iso_code WHERE p.province_code = p_province ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

/** เขตสิ้นสุด = ปิดช่วงที่ดูแลสมาชิก สมาชิกกลับไปรอส่วนกลางเลือก CEO */
CREATE OR REPLACE FUNCTION provincial.trg_territory_end() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE provincial.member_ceo SET valid_to = GREATEST(valid_from, COALESCE(NEW.ended_at, now())), ended_by = 'system', end_note = 'เขตของ CEO สิ้นสุด' WHERE territory_id = NEW.territory_id AND valid_to IS NULL;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS territory_end ON provincial.territory;
CREATE TRIGGER territory_end AFTER UPDATE OF status ON provincial.territory FOR EACH ROW WHEN (NEW.status = 'ended' AND OLD.status <> 'ended') EXECUTE FUNCTION provincial.trg_territory_end();

-- จุดลงสินค้าเป็นของ CEO รายใด (จังหวัดหลาย CEO) · NULL = CEO ของจังหวัด
ALTER TABLE market.landing_site ADD COLUMN IF NOT EXISTS territory_id uuid REFERENCES provincial.territory(territory_id);
SELECT provincial.share_province(m.province_code, 'migration') FROM provincial.multi_ceo m;

-- เป้าของ CEO แต่ละราย (จังหวัดหลาย CEO)
CREATE TABLE IF NOT EXISTS provincial.ceo_target (
  territory_id  uuid NOT NULL REFERENCES provincial.territory(territory_id),
  period        text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  metric        text NOT NULL CHECK (metric IN ('new_orgs', 'new_farmers', 'active_orgs', 'gmv', 'fee_revenue', 'activations')),
  target_value  numeric(14,2) NOT NULL CHECK (target_value >= 0),
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  set_by        text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (territory_id, period, metric)
);

-- ---------------------------------------------------------------- 5. ใครมีสิทธิ์ ณ เวลาหนึ่ง
/** สมาชิกของบัญชีนี้ได้รับยืนยันให้อยู่กับเขตใด ณ เวลา (เลขสมาชิกที่รวมกันแล้วใช้ประวัติของเลขเดิมได้) */
CREATE OR REPLACE FUNCTION provincial.assigned_at(p_type text, p_id uuid, p_province text, p_at timestamptz) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT x.territory_id FROM membership.member_account a JOIN provincial.member_ceo x ON x.member_id IN (a.member_id, a.origin_member_id)
   WHERE a.subject_type = p_type AND a.subject_id = p_id AND a.relation = 'self' AND a.ended_at IS NULL
     AND x.province_code = p_province AND x.valid_from <= p_at AND (x.valid_to IS NULL OR x.valid_to > p_at)
   ORDER BY (x.member_id = a.member_id) DESC, x.valid_from DESC LIMIT 1
$$;
/**
 * CEO ของฝั่งหนึ่ง ณ เวลา · reason: ok ได้ส่วนแบ่ง · suspended เขตถูกระงับ · unassigned ยังไม่ได้ยืนยัน CEO · no_ceo จังหวัดไม่มี CEO · no_province ไม่รู้จังหวัด
 * จังหวัดละ 1 ราย: ช่วงถือเขตไม่ซ้อนกับรายก่อน (รายใหม่เริ่มหลังรายเดิมสิ้นสุด แม้วันเริ่มเป็นวันเดียวกัน)
 */
CREATE OR REPLACE FUNCTION provincial.ceo_on(p_type text, p_id uuid, p_iso text, p_at timestamptz)
RETURNS TABLE (territory_id uuid, agent_org_id uuid, province_code text, reason text) LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
DECLARE pc text; t provincial.territory%ROWTYPE; st text;
BEGIN
  SELECT p.province_code INTO pc FROM registry.province p WHERE p.iso_code = p_iso;
  IF pc IS NULL OR p_at IS NULL THEN RETURN QUERY SELECT NULL::uuid, NULL::uuid, pc, 'no_province'; RETURN; END IF;
  SELECT x.* INTO t FROM provincial.territory x
   WHERE x.province_code = pc AND x.shared_from IS DISTINCT FROM '-infinity' AND p_at < COALESCE(x.shared_from, 'infinity') AND p_at < COALESCE(x.ended_at, 'infinity')
     AND p_at < COALESCE((x.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Bangkok', 'infinity')
     AND p_at >= GREATEST(x.starts_on::timestamp AT TIME ZONE 'Asia/Bangkok', COALESCE((SELECT max(y.ended_at) FROM provincial.territory y WHERE y.province_code = pc AND y.territory_id <> x.territory_id
                 AND y.shared_from IS DISTINCT FROM '-infinity' AND y.ended_at IS NOT NULL AND y.created_at < x.created_at), '-infinity'))
   ORDER BY x.created_at LIMIT 1;
  IF NOT FOUND THEN
    SELECT x.* INTO t FROM provincial.territory x WHERE x.territory_id = provincial.assigned_at(p_type, p_id, pc, p_at) AND p_at >= x.starts_on::timestamp AT TIME ZONE 'Asia/Bangkok'
       AND p_at < COALESCE(x.ended_at, 'infinity') AND p_at < COALESCE((x.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Bangkok', 'infinity');
  END IF;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, pc, CASE WHEN EXISTS (SELECT 1 FROM provincial.territory x WHERE x.province_code = pc AND x.shared_from <= p_at AND p_at >= x.starts_on::timestamp AT TIME ZONE 'Asia/Bangkok'
        AND p_at < COALESCE(x.ended_at, 'infinity') AND p_at < COALESCE((x.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Bangkok', 'infinity')) THEN 'unassigned' ELSE 'no_ceo' END; RETURN;
  END IF;
  -- สถานะของเขต ณ เวลานั้น (ก่อนเหตุการณ์ใด ๆ = สถานะตอนมอบเขต)
  st := COALESCE((SELECT e.status FROM provincial.territory_event e WHERE e.territory_id = t.territory_id AND e.created_at <= p_at ORDER BY e.created_at DESC, e.event_id DESC LIMIT 1),
                 (SELECT e.status FROM provincial.territory_event e WHERE e.territory_id = t.territory_id ORDER BY e.event_id LIMIT 1), t.status);
  RETURN QUERY SELECT t.territory_id, t.agent_org_id, pc, CASE WHEN st = 'suspended' THEN 'suspended' ELSE 'ok' END;
END $$;

-- ---------------------------------------------------------------- 6. วิธีแบ่งแบบแยกขา
ALTER TABLE provincial.share_policy ADD COLUMN IF NOT EXISTS buyer_percent numeric(5,2) CHECK (buyer_percent BETWEEN 0 AND 100);
ALTER TABLE provincial.share_policy ADD COLUMN IF NOT EXISTS seller_percent numeric(5,2) CHECK (seller_percent BETWEEN 0 AND 100);
ALTER TABLE provincial.share_policy ADD COLUMN IF NOT EXISTS reward_percent numeric(5,2) CHECK (reward_percent BETWEEN 0 AND 100);
ALTER TABLE provincial.share_policy ADD COLUMN IF NOT EXISTS marketing_percent numeric(5,2) CHECK (marketing_percent BETWEEN 0 AND 100);
ALTER TABLE provincial.share_policy DROP CONSTRAINT IF EXISTS share_policy_mode_check;
ALTER TABLE provincial.share_policy ADD CONSTRAINT share_policy_mode_check CHECK (mode IN ('payer', 'two_sided', 'legs'));
ALTER TABLE provincial.share_policy DROP CONSTRAINT IF EXISTS share_policy_legs;
ALTER TABLE provincial.share_policy ADD CONSTRAINT share_policy_legs CHECK (
  (mode = 'legs') = (buyer_percent IS NOT NULL) AND (mode = 'legs') = (seller_percent IS NOT NULL) AND (mode = 'legs') = (reward_percent IS NOT NULL) AND (mode = 'legs') = (marketing_percent IS NOT NULL)
  AND COALESCE(buyer_percent + seller_percent + reward_percent + marketing_percent, 0) <= cap_percent);
CREATE OR REPLACE FUNCTION provincial.trg_share_legs_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.buyer_percent, NEW.seller_percent, NEW.reward_percent, NEW.marketing_percent) IS DISTINCT FROM (OLD.buyer_percent, OLD.seller_percent, OLD.reward_percent, OLD.marketing_percent) THEN
    RAISE EXCEPTION 'แก้รุ่นของกติกาส่วนแบ่งไม่ได้ — เพิ่มรุ่นใหม่แทน' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS share_legs_frozen ON provincial.share_policy;
CREATE TRIGGER share_legs_frozen BEFORE UPDATE ON provincial.share_policy FOR EACH ROW EXECUTE FUNCTION provincial.trg_share_legs_frozen();

-- ---------------------------------------------------------------- 7. บันทึกการแบ่งทุกรายการ
CREATE TABLE IF NOT EXISTS provincial.fee_split (
  split_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revenue_type         text NOT NULL,
  source_id            uuid NOT NULL,
  source_no            text,
  policy_id            uuid NOT NULL REFERENCES provincial.share_policy(policy_id),
  order_at             timestamptz NOT NULL,                      -- วันที่ยืนยันคำสั่งซื้อ = วันที่ใช้ดูว่า CEO รายใดมีสิทธิ์
  paid_at              timestamptz NOT NULL,                      -- วันที่ AgroLink ได้รับค่าธรรมเนียม
  fee_amount           numeric(14,2) NOT NULL CHECK (fee_amount > 0),
  logistics_amount     numeric(14,2) NOT NULL DEFAULT 0 CHECK (logistics_amount >= 0),   -- ส่วนแบ่งคิว เส้นทาง ศูนย์ขนส่ง
  buyer_amount         numeric(14,2) NOT NULL CHECK (buyer_amount >= 0),
  seller_amount        numeric(14,2) NOT NULL CHECK (seller_amount >= 0),
  reward_amount        numeric(14,2) NOT NULL CHECK (reward_amount >= 0),
  marketing_amount     numeric(14,2) NOT NULL CHECK (marketing_amount >= 0),
  hq_amount            numeric(14,2) NOT NULL CHECK (hq_amount >= 0),
  buyer_territory_id   uuid REFERENCES provincial.territory(territory_id),
  seller_territory_id  uuid REFERENCES provincial.territory(territory_id),
  buyer_province       text REFERENCES registry.province(province_code),
  seller_province      text REFERENCES registry.province(province_code),
  buyer_reason         text NOT NULL CHECK (buyer_reason IN ('ok', 'suspended', 'unassigned', 'no_ceo', 'no_province')),
  seller_reason        text NOT NULL CHECK (seller_reason IN ('ok', 'suspended', 'unassigned', 'no_ceo', 'no_province')),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  reversed_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (revenue_type, source_id),
  CONSTRAINT fee_split_total CHECK (logistics_amount + buyer_amount + seller_amount + reward_amount + marketing_amount + hq_amount = fee_amount),
  CONSTRAINT fee_split_buyer CHECK (buyer_reason = 'ok' OR buyer_amount = 0),
  CONSTRAINT fee_split_seller CHECK (seller_reason = 'ok' OR seller_amount = 0),
  CONSTRAINT fee_split_reversed CHECK ((status = 'reversed') = (reversed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS fee_split_paid ON provincial.fee_split (paid_at DESC);

-- ---------------------------------------------------------------- 8. ใช้เงิน Reward Pool และ Marketing Pool
CREATE SEQUENCE IF NOT EXISTS provincial.pool_request_seq;
CREATE TABLE IF NOT EXISTS provincial.pool_request (
  request_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no     text NOT NULL UNIQUE DEFAULT 'PL-' || lpad(nextval('provincial.pool_request_seq')::text, 5, '0'),
  pool           text NOT NULL CHECK (pool IN ('reward', 'marketing')),
  category       text NOT NULL,
  amount         numeric(14,2) NOT NULL CHECK (amount > 0),
  purpose        text NOT NULL CHECK (char_length(purpose) BETWEEN 5 AND 500),
  payee          text NOT NULL CHECK (char_length(payee) BETWEEN 2 AND 200),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'paid')),
  requested_by   text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  paid_on        date,
  bank_ref       text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 120),
  evidence_url   text CHECK (evidence_url IS NULL OR (char_length(evidence_url) <= 500 AND evidence_url ~ '^https://')),
  paid_by        text,
  CONSTRAINT pool_request_two_people CHECK (status NOT IN ('approved', 'paid') OR (decided_by IS NOT NULL AND decided_by <> requested_by)),
  CONSTRAINT pool_request_paid CHECK ((status = 'paid') = (paid_on IS NOT NULL AND bank_ref IS NOT NULL AND evidence_url IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS pool_request_list ON provincial.pool_request (pool, created_at DESC);

-- ---------------------------------------------------------------- 9. สัญญา: จังหวัดหลาย CEO เสนอได้หลายราย และระบุขอบเขตในเอกสารแนบ 1
ALTER TABLE provincial.contract ADD COLUMN IF NOT EXISTS scope_label text CHECK (scope_label IS NULL OR char_length(scope_label) <= 200);
ALTER TABLE provincial.contract ADD COLUMN IF NOT EXISTS shared boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  IF (SELECT pg_get_indexdef(to_regclass('provincial.contract_one_open'))) NOT LIKE '%shared%' THEN DROP INDEX provincial.contract_one_open; END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS contract_one_open ON provincial.contract (province_code) WHERE NOT shared AND (status IN ('offered', 'submitted') OR (status = 'signed' AND territory_id IS NULL));
CREATE UNIQUE INDEX IF NOT EXISTS contract_agent_open ON provincial.contract (province_code, agent_org_id) WHERE status IN ('offered', 'submitted') OR (status = 'signed' AND territory_id IS NULL);

-- ---------------------------------------------------------------- 10. สิทธิ์
GRANT SELECT ON provincial.multi_ceo, provincial.v_member_province TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON provincial.ceo_scope, provincial.ceo_target TO agrolink_app;
GRANT UPDATE ON provincial.ceo_target TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON provincial.member_ceo, provincial.member_market, provincial.pool_request TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provincial.fee_split TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.pool_request_seq TO agrolink_app;
REVOKE ALL ON FUNCTION provincial.share_province(text, text), provincial.trg_territory_ceo(), provincial.trg_territory_end(), provincial.trg_member_ceo_guard(), provincial.trg_share_legs_frozen() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provincial.share_province(text, text) TO agrolink_app;
GRANT EXECUTE ON FUNCTION provincial.assigned_at(text, uuid, text, timestamptz), provincial.ceo_on(text, uuid, text, timestamptz) TO agrolink_app;

SELECT 'พร้อมใช้: หลาย CEO ต่อจังหวัด และส่วนแบ่งแยกขา' AS result, (SELECT count(*) FROM provincial.multi_ceo) AS multi_ceo_provinces,
       (SELECT count(*) FROM provincial.share_policy WHERE active AND mode = 'legs') AS services_on, (SELECT count(*) FROM provincial.member_ceo WHERE valid_to IS NULL) AS members_with_ceo;
