-- ============================================================
-- AgroLink CEO หลายจังหวัด หลายหมวด หลายฝั่ง (Mahachai Seafood Network SDS V1.2 ข้อ 26-30 · FR-12) — 2026-12
--   1. provincial.right_setting    สวิตช์ (เริ่มที่ปิด)
--   2. provincial.right_category   หมวดธุรกิจของสิทธิ CEO และตารางจับคู่กับหมวดสินค้าในตลาดหรือประเภทค่าธรรมเนียม
--   3. provincial.ceo_right        ขอบเขตที่ขอหรือได้รับอนุมัติ: CEO + จังหวัด + หมวด + ฝั่ง (ผู้ซื้อ/ผู้ขาย) + ช่วงเวลา · ประวัติทุกครั้งใน ceo_right_event
--   4. provincial.member_right     ผู้ดูแลลูกค้าในบริบทเดียว (สมาชิก + จังหวัด + ฝั่ง + หมวด) มีได้รายเดียว · แก้ย้อนหลังไม่ได้
--   5. provincial.right_claim      คำขอพิจารณาเมื่อสิทธิซ้อน · ส่วนกลางพักส่วนแบ่งของขานั้นได้จนกว่าจะตัดสิน
--   6. provincial.ceo_for()        CEO ที่มีสิทธิของฝั่งหนึ่งในหมวดหนึ่ง ณ เวลาหนึ่ง (ต่อยอดจาก ceo_on เดิม)
--   7. provincial.fee_split        เก็บหมวด ขอบเขต และผู้ดูแลที่ใช้ตัดสิน และยอดที่พักไว้
--   ไม่เปลี่ยนอัตราใด ไม่ให้สิทธิใหม่กับใคร · CEO เดิมที่ไม่ได้จำกัดขอบเขตยังดูแลทุกหมวดทั้งสองฝั่งของสมาชิกที่ส่วนกลางยืนยันให้เหมือนเดิม
-- รันหลัง grant_provincial_multi_ceo_mc1.sql และ grant_longevity_family_lv1.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('provincial.fee_split') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_multi_ceo_mc1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. สวิตช์
CREATE TABLE IF NOT EXISTS provincial.right_setting (
  only_one    boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  open        boolean NOT NULL DEFAULT false,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO provincial.right_setting (only_one) VALUES (true) ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- 2. หมวดธุรกิจ
CREATE TABLE IF NOT EXISTS provincial.right_category (
  code     text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{1,29}$'),
  name_th  text NOT NULL,
  sort     smallint NOT NULL
);
INSERT INTO provincial.right_category (code, name_th, sort) VALUES
  ('seafood', 'อาหารทะเล', 10), ('fish', 'ปลาน้ำจืด', 20), ('pork', 'เนื้อหมู', 30), ('poultry', 'ไก่และไข่', 40), ('fruit', 'ผลไม้', 50), ('vegetable', 'ผัก', 60), ('rice', 'ข้าวและธัญพืช', 70), ('dairy', 'นม', 80), ('food', 'อาหารสำเร็จรูป', 90),
  ('water_ice', 'น้ำดื่มและน้ำแข็ง', 100), ('inputs', 'ปัจจัยการผลิต', 110), ('machinery', 'เครื่องจักรกลการเกษตร', 120), ('logistics', 'ขนส่ง', 130), ('build', 'วัสดุก่อสร้าง', 140), ('appliance', 'เครื่องใช้ไฟฟ้า', 150), ('fuel', 'เชื้อเพลิง', 160), ('travel', 'ที่พักและรถเช่า', 170), ('insurance', 'ประกันภัย', 180), ('other', 'อื่น ๆ', 990)
ON CONFLICT (code) DO UPDATE SET name_th = EXCLUDED.name_th, sort = EXCLUDED.sort;
CREATE TABLE IF NOT EXISTS provincial.right_category_map (
  kind  text NOT NULL CHECK (kind IN ('market', 'fee')),             -- หมวดสินค้าในตลาด · ประเภทค่าธรรมเนียม
  key   text NOT NULL,
  code  text NOT NULL REFERENCES provincial.right_category(code),
  PRIMARY KEY (kind, key)
);
INSERT INTO provincial.right_category_map (kind, key, code) VALUES
  ('market', 'fresh_seafood', 'seafood'), ('market', 'fresh_fish', 'fish'), ('market', 'fresh_pork', 'pork'), ('market', 'fresh_chicken', 'poultry'), ('market', 'food_egg', 'poultry'), ('market', 'fresh_fruit', 'fruit'), ('market', 'fresh_vegetable', 'vegetable'), ('market', 'food_rice', 'rice'), ('market', 'food_dairy', 'dairy'), ('market', 'food_ready', 'food'),
  ('market', 'packed_water', 'water_ice'), ('market', 'tank_water', 'water_ice'), ('market', 'ice_food', 'water_ice'), ('market', 'ice_industry', 'water_ice'), ('market', 'aggregate', 'build'), ('market', 'brick_block', 'build'), ('market', 'cement', 'build'), ('market', 'sheet_wood', 'build'), ('market', 'steel', 'build'),
  ('market', 'aircon', 'appliance'), ('market', 'fridge', 'appliance'), ('market', 'home_electric', 'appliance'), ('market', 'pump_motor', 'appliance'), ('market', 'washer', 'appliance'), ('market', 'fuel_lpg', 'fuel'), ('market', 'fuel_oil', 'fuel'), ('market', 'fuel_vehicle_gas', 'fuel'),
  ('market', 'rental_car', 'travel'), ('market', 'rental_motorcycle', 'travel'), ('market', 'stay_community', 'travel'), ('market', 'stay_hotel', 'travel'),
  ('fee', 'seller_fee', 'inputs'), ('fee', 'coop_sale_fee', 'rice'), ('fee', 'procurement_fee', 'rice'), ('fee', 'machinery_fee', 'machinery'), ('fee', 'transport_fee', 'logistics'), ('fee', 'carrier_membership', 'logistics'), ('fee', 'multimodal_fee', 'logistics'), ('fee', 'insurance_fee', 'insurance'), ('fee', 'booking_fee', 'travel')
ON CONFLICT (kind, key) DO NOTHING;
/** หมวดของค่าธรรมเนียมหนึ่งรายการ · ค่าธรรมเนียมตลาด = หมวดของสินค้าที่มีมูลค่ามากที่สุดในคำสั่งซื้อ */
CREATE OR REPLACE FUNCTION provincial.fee_category(p_type text, p_source uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE r text;
BEGIN
  IF p_type = 'market_fee' THEN
    SELECT m.code INTO r FROM market.fee_charge f JOIN market.sale_line l ON l.sale_id = f.sale_id JOIN provincial.right_category_map m ON m.kind = 'market' AND m.key = l.category_code
     WHERE f.charge_id = p_source GROUP BY m.code ORDER BY sum(l.qty * l.unit_price) DESC, m.code LIMIT 1;
  ELSE SELECT m.code INTO r FROM provincial.right_category_map m WHERE m.kind = 'fee' AND m.key = p_type; END IF;
  RETURN COALESCE(r, 'other');
END $$;

-- ---------------------------------------------------------------- 3. ขอบเขตของ CEO
-- NULL = ดูแลทุกหมวดทั้งสองฝั่ง (แบบเดิม) · มีค่า = ตั้งแต่เวลานั้นได้สิทธิเฉพาะขอบเขตที่อนุมัติ
ALTER TABLE provincial.territory ADD COLUMN IF NOT EXISTS limited_from timestamptz;
CREATE SEQUENCE IF NOT EXISTS provincial.right_request_seq;
CREATE TABLE IF NOT EXISTS provincial.ceo_right_request (
  request_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no     text NOT NULL UNIQUE DEFAULT 'SR-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('provincial.right_request_seq')::text, 4, '0'),
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  network_note   text NOT NULL CHECK (char_length(network_note) BETWEEN 10 AND 1000),       -- เครือข่ายและแผนงานในพื้นที่
  client_key     text NOT NULL CHECK (char_length(client_key) BETWEEN 8 AND 64),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_org_id, client_key)
);
CREATE TABLE IF NOT EXISTS provincial.ceo_right (
  right_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id     uuid REFERENCES provincial.ceo_right_request(request_id),                 -- NULL = ส่วนกลางกำหนดเอง
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  territory_id   uuid REFERENCES provincial.territory(territory_id),                       -- มีเมื่ออนุมัติแล้ว
  category_code  text NOT NULL REFERENCES provincial.right_category(code),
  side           text NOT NULL CHECK (side IN ('buyer', 'seller')),
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'review', 'approved', 'suspended', 'rejected', 'revoked', 'cancelled')),
  starts_on      date,
  ends_on        date,
  approval_ref   text CHECK (approval_ref IS NULL OR char_length(approval_ref) <= 80),     -- เลขที่สัญญาหรือบันทึกอนุมัติ
  end_ask        text CHECK (end_ask IS NULL OR char_length(end_ask) <= 300),              -- CEO ขอคืนขอบเขตนี้
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 300),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ceo_right_dates CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT ceo_right_given CHECK (status NOT IN ('approved', 'suspended') OR (territory_id IS NOT NULL AND starts_on IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ceo_right_once ON provincial.ceo_right (agent_org_id, province_code, category_code, side) WHERE status IN ('requested', 'review', 'approved', 'suspended');
CREATE INDEX IF NOT EXISTS ceo_right_territory ON provincial.ceo_right (territory_id, side, category_code);
CREATE TABLE IF NOT EXISTS provincial.ceo_right_event (
  event_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  right_id    uuid NOT NULL REFERENCES provincial.ceo_right(right_id),
  status      text NOT NULL,
  before      text,
  note        text,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS ceo_right_event_list ON provincial.ceo_right_event (right_id, event_id);
/** ขอบเขตนี้ใช้ได้ ณ เวลาหนึ่งหรือไม่ (สถานะล่าสุดก่อนเวลานั้นต้องเป็นอนุมัติ และอยู่ในช่วงวันที่) */
CREATE OR REPLACE FUNCTION provincial.right_live(p_right uuid, p_at timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT p_at >= r.starts_on::timestamp AT TIME ZONE 'Asia/Bangkok' AND p_at < COALESCE((r.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Bangkok', 'infinity')
     AND (SELECT e.status FROM provincial.ceo_right_event e WHERE e.right_id = r.right_id AND e.created_at <= p_at ORDER BY e.event_id DESC LIMIT 1) = 'approved' FROM provincial.ceo_right r WHERE r.right_id = p_right), false)
$$;

-- ---------------------------------------------------------------- 4. ผู้ดูแลลูกค้าในแต่ละบริบท
CREATE TABLE IF NOT EXISTS provincial.member_right (
  assign_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id       uuid NOT NULL REFERENCES membership.member(member_id),
  province_code   text NOT NULL REFERENCES registry.province(province_code),
  side            text NOT NULL CHECK (side IN ('buyer', 'seller')),
  category_code   text NOT NULL REFERENCES provincial.right_category(code),
  right_id        uuid REFERENCES provincial.ceo_right(right_id),
  territory_id    uuid REFERENCES provincial.territory(territory_id),
  central_direct  boolean NOT NULL DEFAULT false,                                          -- ส่วนกลางดูแลเอง
  evidence        text NOT NULL CHECK (char_length(evidence) BETWEEN 3 AND 500),
  valid_from      timestamptz NOT NULL DEFAULT clock_timestamp(),
  valid_to        timestamptz,
  confirmed_by    text NOT NULL,
  ended_by        text,
  end_note        text CHECK (end_note IS NULL OR char_length(end_note) <= 300),
  CONSTRAINT member_right_who CHECK (central_direct = (right_id IS NULL) AND central_direct = (territory_id IS NULL)),
  CONSTRAINT member_right_period CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT member_right_ended CHECK ((valid_to IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS member_right_now ON provincial.member_right (member_id, province_code, side, category_code) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS member_right_territory ON provincial.member_right (territory_id) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS member_right_member ON provincial.member_right (member_id, valid_from);
CREATE OR REPLACE FUNCTION provincial.trg_member_right_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ลบประวัติผู้ดูแลลูกค้าไม่ได้' USING ERRCODE = 'check_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.valid_from < now() - interval '5 minutes' THEN RAISE EXCEPTION 'กำหนดผู้ดูแลย้อนหลังไม่ได้' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.right_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM provincial.ceo_right r JOIN provincial.territory t USING (territory_id) WHERE r.right_id = NEW.right_id AND r.territory_id = NEW.territory_id AND r.status = 'approved' AND r.side = NEW.side AND r.category_code = NEW.category_code AND r.province_code = NEW.province_code AND t.status IN ('pilot', 'active')) THEN
      RAISE EXCEPTION 'ขอบเขตของ CEO ไม่ตรงกับบริบทนี้' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.valid_to IS NOT NULL OR (to_jsonb(NEW) - ARRAY['valid_to', 'ended_by', 'end_note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['valid_to', 'ended_by', 'end_note'])
     OR (NEW.valid_to IS NOT NULL AND NEW.valid_to < now() - interval '5 minutes' AND NEW.valid_to <> NEW.valid_from) THEN RAISE EXCEPTION 'แก้ประวัติผู้ดูแลลูกค้าไม่ได้' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS member_right_guard ON provincial.member_right;
CREATE TRIGGER member_right_guard BEFORE INSERT OR UPDATE OR DELETE ON provincial.member_right FOR EACH ROW EXECUTE FUNCTION provincial.trg_member_right_guard();

-- ---------------------------------------------------------------- 5. สิทธิซ้อนและข้อขัดแย้ง
CREATE SEQUENCE IF NOT EXISTS provincial.right_claim_seq;
CREATE TABLE IF NOT EXISTS provincial.right_claim (
  claim_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_no          text NOT NULL UNIQUE DEFAULT 'CL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('provincial.right_claim_seq')::text, 4, '0'),
  member_id         uuid NOT NULL REFERENCES membership.member(member_id),
  province_code     text NOT NULL REFERENCES registry.province(province_code),
  side              text NOT NULL CHECK (side IN ('buyer', 'seller')),
  category_code     text NOT NULL REFERENCES provincial.right_category(code),
  right_id          uuid NOT NULL REFERENCES provincial.ceo_right(right_id),
  claimant_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  evidence          text NOT NULL CHECK (char_length(evidence) BETWEEN 10 AND 1000),
  consent           boolean NOT NULL CHECK (consent),                                       -- CEO ยืนยันว่าลูกค้าทราบและยินยอม
  state             text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'review', 'resolved', 'rejected', 'cancelled')),
  hold_from         timestamptz,                                                            -- พักส่วนแบ่งของขานี้ตั้งแต่
  hold_to           timestamptz,
  held_by           text,
  winner            text CHECK (winner IN ('claimant', 'keep', 'central')),
  winner_territory  uuid REFERENCES provincial.territory(territory_id),
  winner_right      uuid REFERENCES provincial.ceo_right(right_id),
  decided_by        text,
  decided_at        timestamptz,
  decision_note     text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  version           integer NOT NULL DEFAULT 1,
  created_by        text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT right_claim_done CHECK ((state IN ('resolved', 'rejected')) = (winner IS NOT NULL) AND (winner IS NULL OR decided_by IS NOT NULL)),
  CONSTRAINT right_claim_hold CHECK ((hold_from IS NULL) = (held_by IS NULL) AND (hold_to IS NULL OR hold_to >= hold_from) AND (state <> 'review' OR hold_to IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS right_claim_once ON provincial.right_claim (member_id, province_code, side, category_code, claimant_org_id) WHERE state IN ('open', 'review');
CREATE UNIQUE INDEX IF NOT EXISTS right_claim_one_hold ON provincial.right_claim (member_id, province_code, side, category_code) WHERE hold_from IS NOT NULL AND hold_to IS NULL;
CREATE INDEX IF NOT EXISTS right_claim_held ON provincial.right_claim (member_id, hold_from) WHERE hold_from IS NOT NULL;

/** เขตสิ้นสุด = ขอบเขตของเขตนั้นสิ้นสุด และลูกค้าในบริบทกลับไปรอส่วนกลาง */
CREATE OR REPLACE FUNCTION provincial.trg_territory_rights_end() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE provincial.member_right SET valid_to = GREATEST(valid_from, clock_timestamp()), ended_by = 'system', end_note = 'เขตของ CEO สิ้นสุด' WHERE territory_id = NEW.territory_id AND valid_to IS NULL;
  INSERT INTO provincial.ceo_right_event (right_id, status, before, note, actor) SELECT right_id, 'revoked', status, 'เขตของ CEO สิ้นสุด', 'system' FROM provincial.ceo_right WHERE territory_id = NEW.territory_id AND status IN ('approved', 'suspended');
  UPDATE provincial.ceo_right SET status = 'revoked', decision_note = 'เขตของ CEO สิ้นสุด', updated_at = now(), version = version + 1 WHERE territory_id = NEW.territory_id AND status IN ('approved', 'suspended');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS territory_rights_end ON provincial.territory;
CREATE TRIGGER territory_rights_end AFTER UPDATE OF status ON provincial.territory FOR EACH ROW WHEN (NEW.status = 'ended' AND OLD.status <> 'ended') EXECUTE FUNCTION provincial.trg_territory_rights_end();

-- ---------------------------------------------------------------- 6. ใครมีสิทธิ ณ เวลาหนึ่ง ในฝั่งและหมวดนี้
/**
 * reason เพิ่มจาก ceo_on: central_direct ส่วนกลางดูแลเอง · hold พักไว้รอตัดสิน · out_of_scope CEO ที่ดูแลสมาชิกไม่มีขอบเขตนี้
 * ลำดับ: ข้อขัดแย้งที่พักไว้หรือตัดสินแล้ว → ผู้ดูแลเฉพาะบริบท → ผู้ดูแลทั่วไปของสมาชิก (แบบเดิม แต่ CEO ที่จำกัดขอบเขตต้องมีขอบเขตตรง)
 * ปิดสวิตช์ = ไม่ใช้ผู้ดูแลเฉพาะบริบท กลับไปใช้ผู้ดูแลทั่วไป แต่ขอบเขตที่จำกัดไว้ยังจำกัดเหมือนเดิม
 */
CREATE OR REPLACE FUNCTION provincial.ceo_for(p_type text, p_id uuid, p_iso text, p_at timestamptz, p_side text, p_cat text)
RETURNS TABLE (territory_id uuid, agent_org_id uuid, province_code text, reason text, right_id uuid, assign_id uuid, claim_id uuid) LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
DECLARE pc text; ids uuid[]; k provincial.right_claim%ROWTYPE; m provincial.member_right%ROWTYPE; b record; rid uuid; st text; tr provincial.territory%ROWTYPE;
BEGIN
  SELECT p.province_code INTO pc FROM registry.province p WHERE p.iso_code = p_iso;
  IF pc IS NOT NULL AND p_at IS NOT NULL AND p_type <> 'territory' AND (SELECT s.open FROM provincial.right_setting s) THEN
    IF p_type = 'member' THEN ids := ARRAY[p_id]; ELSE SELECT array_agg(DISTINCT z.v) INTO ids FROM membership.member_account a CROSS JOIN LATERAL (VALUES (a.member_id), (a.origin_member_id)) z(v) WHERE a.subject_type = p_type AND a.subject_id = p_id AND a.relation = 'self' AND a.ended_at IS NULL AND z.v IS NOT NULL; END IF;
    SELECT x.* INTO k FROM provincial.right_claim x WHERE x.member_id = ANY(ids) AND x.province_code = pc AND x.side = p_side AND x.category_code = p_cat AND x.hold_from <= p_at AND p_at < COALESCE(x.hold_to, 'infinity') ORDER BY x.hold_from DESC LIMIT 1;
    IF FOUND THEN
      IF k.state NOT IN ('resolved', 'rejected') THEN RETURN QUERY SELECT NULL::uuid, NULL::uuid, pc, 'hold', NULL::uuid, NULL::uuid, k.claim_id; RETURN; END IF;
      IF k.winner_territory IS NULL THEN RETURN QUERY SELECT NULL::uuid, NULL::uuid, pc, CASE WHEN k.winner = 'central' THEN 'central_direct' ELSE 'unassigned' END, NULL::uuid, NULL::uuid, k.claim_id; RETURN; END IF;
      RETURN QUERY SELECT t.territory_id, t.agent_org_id, pc, 'ok', k.winner_right, NULL::uuid, k.claim_id FROM provincial.territory t WHERE t.territory_id = k.winner_territory; RETURN;
    END IF;
    SELECT x.* INTO m FROM provincial.member_right x WHERE x.member_id = ANY(ids) AND x.province_code = pc AND x.side = p_side AND x.category_code = p_cat AND x.valid_from <= p_at AND p_at < COALESCE(x.valid_to, 'infinity') ORDER BY x.valid_from DESC LIMIT 1;
    IF FOUND THEN
      IF m.central_direct THEN RETURN QUERY SELECT NULL::uuid, NULL::uuid, pc, 'central_direct', NULL::uuid, m.assign_id, NULL::uuid; RETURN; END IF;
      SELECT t.* INTO tr FROM provincial.territory t WHERE t.territory_id = m.territory_id;
      st := COALESCE((SELECT e.status FROM provincial.territory_event e WHERE e.territory_id = m.territory_id AND e.created_at <= p_at ORDER BY e.created_at DESC, e.event_id DESC LIMIT 1), tr.status);
      RETURN QUERY SELECT tr.territory_id, tr.agent_org_id, pc, CASE WHEN st IN ('pilot', 'active') AND provincial.right_live(m.right_id, p_at) AND p_at < COALESCE((tr.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Bangkok', 'infinity') THEN 'ok' ELSE 'suspended' END, m.right_id, m.assign_id, NULL::uuid; RETURN;
    END IF;
  END IF;
  SELECT o.* INTO b FROM provincial.ceo_on(p_type, p_id, p_iso, p_at) o;
  IF b.reason = 'ok' AND EXISTS (SELECT 1 FROM provincial.territory t WHERE t.territory_id = b.territory_id AND t.limited_from <= p_at) THEN
    SELECT r.right_id INTO rid FROM provincial.ceo_right r WHERE r.territory_id = b.territory_id AND r.side = p_side AND r.category_code = p_cat AND provincial.right_live(r.right_id, p_at) ORDER BY r.created_at LIMIT 1;
    IF rid IS NULL THEN RETURN QUERY SELECT NULL::uuid, NULL::uuid, b.province_code, 'out_of_scope', NULL::uuid, NULL::uuid, NULL::uuid; RETURN; END IF;
  END IF;
  RETURN QUERY SELECT b.territory_id, b.agent_org_id, b.province_code, b.reason, rid, NULL::uuid, NULL::uuid;
END $$;

-- ---------------------------------------------------------------- 7. บันทึกการแบ่ง: หลักฐานที่ใช้ตัดสิน และยอดที่พักไว้
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS category_code text REFERENCES provincial.right_category(code);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS buyer_right_id uuid REFERENCES provincial.ceo_right(right_id);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS seller_right_id uuid REFERENCES provincial.ceo_right(right_id);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS buyer_assign_id uuid REFERENCES provincial.member_right(assign_id);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS seller_assign_id uuid REFERENCES provincial.member_right(assign_id);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS buyer_claim_id uuid REFERENCES provincial.right_claim(claim_id);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS seller_claim_id uuid REFERENCES provincial.right_claim(claim_id);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS buyer_held numeric(14,2) NOT NULL DEFAULT 0 CHECK (buyer_held >= 0);
ALTER TABLE provincial.fee_split ADD COLUMN IF NOT EXISTS seller_held numeric(14,2) NOT NULL DEFAULT 0 CHECK (seller_held >= 0);
ALTER TABLE provincial.fee_split DROP CONSTRAINT IF EXISTS fee_split_total;
ALTER TABLE provincial.fee_split ADD CONSTRAINT fee_split_total CHECK (logistics_amount + buyer_amount + seller_amount + buyer_held + seller_held + reward_amount + marketing_amount + hq_amount = fee_amount);
ALTER TABLE provincial.fee_split DROP CONSTRAINT IF EXISTS fee_split_buyer_reason_check;
ALTER TABLE provincial.fee_split ADD CONSTRAINT fee_split_buyer_reason_check CHECK (buyer_reason IN ('ok', 'suspended', 'unassigned', 'no_ceo', 'no_province', 'central_direct', 'hold', 'out_of_scope'));
ALTER TABLE provincial.fee_split DROP CONSTRAINT IF EXISTS fee_split_seller_reason_check;
ALTER TABLE provincial.fee_split ADD CONSTRAINT fee_split_seller_reason_check CHECK (seller_reason IN ('ok', 'suspended', 'unassigned', 'no_ceo', 'no_province', 'central_direct', 'hold', 'out_of_scope'));
ALTER TABLE provincial.fee_split DROP CONSTRAINT IF EXISTS fee_split_held;
ALTER TABLE provincial.fee_split ADD CONSTRAINT fee_split_held CHECK ((buyer_held = 0 OR buyer_reason = 'hold') AND (seller_held = 0 OR seller_reason = 'hold'));

-- ---------------------------------------------------------------- 8. สิทธิ์
GRANT SELECT, UPDATE ON provincial.right_setting TO agrolink_app;
GRANT SELECT ON provincial.right_category, provincial.right_category_map TO agrolink_app;
GRANT SELECT, INSERT ON provincial.ceo_right_request, provincial.ceo_right_event TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON provincial.ceo_right, provincial.member_right, provincial.right_claim TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.right_request_seq, provincial.right_claim_seq TO agrolink_app;
REVOKE ALL ON FUNCTION provincial.trg_member_right_guard(), provincial.trg_territory_rights_end() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provincial.fee_category(text, uuid), provincial.right_live(uuid, timestamptz), provincial.ceo_for(text, uuid, text, timestamptz, text, text) TO agrolink_app;

SELECT 'พร้อมใช้: CEO หลายจังหวัด หลายหมวด หลายฝั่ง' AS result, (SELECT open FROM provincial.right_setting) AS open, (SELECT count(*) FROM provincial.right_category) AS categories, (SELECT count(*) FROM provincial.ceo_right WHERE status = 'approved') AS scopes;
