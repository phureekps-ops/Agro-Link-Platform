-- ============================================================
-- AgroLink ระบบสมาชิกระดับประเทศ ช่วง 7 — ส่วนแบ่งสองฝั่ง — 2026-12
--   1. share_policy      วิธีแบ่งต่อบริการ เป็นรุ่น: ฝั่งผู้จ่ายฝั่งเดียว (แบบเดิม) หรือสองฝั่ง (ผู้ซื้อ + ผู้ขาย) · สัดส่วนฝั่งผู้ซื้อ · เพดานรวมต่อรายการ
--                        ทุกบริการเริ่มที่ "ฝั่งเดียว" เพดาน 100% = ผลเท่าเดิมทุกบาท · อัตรา % ยังใช้ share_rule เดิม (เริ่ม 0%)
--   2. statement_line    เพิ่มฝั่ง (side) รุ่นที่ใช้ ค่าธรรมเนียมเต็ม และธงติดเพดาน · บรรทัดเดิมทั้งหมด = side 'payer'
--   3. กันจ่ายซ้ำ         ค่าธรรมเนียมหนึ่งรายการ × ฝั่ง เข้าใบได้ครั้งเดียว · ห้ามปนแบบเดิมกับสองฝั่ง · รวมทุกฝั่งไม่เกินค่าธรรมเนียม
--   4. ล็อกใบเดิม         ใบที่อนุมัติหรือโอนแล้วแก้ยอดและบรรทัดไม่ได้ในระดับฐานข้อมูล (ยกเลิกใบที่ยังไม่โอนได้เหมือนเดิม)
--   5. accrue_share      ส่วนแบ่งขนส่ง (คิว/เส้นทาง/ศูนย์) อยู่ใต้เพดานเดียวกัน และจองก่อนส่วนของพันธมิตรจังหวัด
-- รันหลัง grant_national_member_m5.sql · รันซ้ำได้ · ถ้ารัน grant_logistics_finance_lg9.sql ซ้ำ ให้รันไฟล์นี้ซ้ำด้วย
-- ============================================================
SET client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('provincial.invite_visit') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m5.sql ก่อน'; END IF;
  IF to_regprocedure('provincial.region_at(text,uuid,timestamptz)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_provincial_agent_p5.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. วิธีแบ่งต่อบริการ (เป็นรุ่น)
CREATE TABLE IF NOT EXISTS provincial.share_policy (
  policy_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revenue_type   text NOT NULL,                                  -- รายการประเภทอยู่ใน lib/provincialShare.js
  version_no     integer NOT NULL CHECK (version_no > 0),
  mode           text NOT NULL CHECK (mode IN ('payer', 'two_sided')),
  buyer_portion  numeric(5,2) CHECK (buyer_portion BETWEEN 0 AND 100),   -- % ของส่วนแบ่งที่เป็นของฝั่งผู้ซื้อ (ที่เหลือ = ฝั่งผู้ขาย)
  cap_percent    numeric(5,2) NOT NULL DEFAULT 100 CHECK (cap_percent BETWEEN 0 AND 100),  -- เพดานรวมทุกผู้รับ (จังหวัด + ขนส่ง) ต่อค่าธรรมเนียมหนึ่งรายการ
  effective_from date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  active         boolean NOT NULL DEFAULT true,
  replaced_by    uuid REFERENCES provincial.share_policy(policy_id),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT share_policy_portion CHECK ((mode = 'two_sided') = (buyer_portion IS NOT NULL)),
  UNIQUE (revenue_type, version_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS share_policy_active ON provincial.share_policy (revenue_type, effective_from) WHERE active;
INSERT INTO provincial.share_policy (revenue_type, version_no, mode, effective_from, created_by, note)
SELECT t, 1, 'payer', DATE '2020-01-01', 'migration', 'แบบเดิม — ฝั่งผู้จ่ายค่าธรรมเนียมฝั่งเดียว'
  FROM (SELECT DISTINCT revenue_type AS t FROM provincial.share_rule) x
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_policy p WHERE p.revenue_type = x.t);

/** รุ่นที่ประกาศแล้วแก้เนื้อหาไม่ได้ — เปลี่ยนกติกา = เพิ่มรุ่นใหม่ */
CREATE OR REPLACE FUNCTION provincial.trg_share_policy_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ลบรุ่นของกติกาส่วนแบ่งไม่ได้' USING ERRCODE = 'check_violation'; END IF;
  IF (NEW.revenue_type, NEW.version_no, NEW.mode, NEW.buyer_portion, NEW.cap_percent, NEW.effective_from) IS DISTINCT FROM
     (OLD.revenue_type, OLD.version_no, OLD.mode, OLD.buyer_portion, OLD.cap_percent, OLD.effective_from) OR (NEW.active AND NOT OLD.active) THEN
    RAISE EXCEPTION 'แก้รุ่นของกติกาส่วนแบ่งไม่ได้ — เพิ่มรุ่นใหม่แทน' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS share_policy_frozen ON provincial.share_policy;
CREATE TRIGGER share_policy_frozen BEFORE UPDATE OR DELETE ON provincial.share_policy FOR EACH ROW EXECUTE FUNCTION provincial.trg_share_policy_frozen();

-- ---------------------------------------------------------------- 2. บรรทัดในใบแจ้งยอด
ALTER TABLE provincial.statement_line ADD COLUMN IF NOT EXISTS side text NOT NULL DEFAULT 'payer' CHECK (side IN ('payer', 'buyer', 'seller'));
ALTER TABLE provincial.statement_line ADD COLUMN IF NOT EXISTS policy_id uuid REFERENCES provincial.share_policy(policy_id);
ALTER TABLE provincial.statement_line ADD COLUMN IF NOT EXISTS fee_amount numeric(14,2);     -- ค่าธรรมเนียมเต็มของรายการ (สองฝั่ง: base_amount = ส่วนของฝั่งนี้ บวกสองฝั่ง = ค่าธรรมเนียมเต็ม)
ALTER TABLE provincial.statement_line ADD COLUMN IF NOT EXISTS capped boolean NOT NULL DEFAULT false;
ALTER TABLE provincial.statement_line ADD COLUMN IF NOT EXISTS party_type text CHECK (party_type IN ('farmer', 'organization'));
ALTER TABLE provincial.statement_line ADD COLUMN IF NOT EXISTS party_id uuid;                 -- ผู้ซื้อหรือผู้ขายที่ใช้หาจังหวัดของฝั่งนี้
DO $$
BEGIN
  IF (SELECT pg_get_indexdef(to_regclass('provincial.statement_line_once'))) NOT LIKE '%side%' THEN
    DROP INDEX provincial.statement_line_once;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS statement_line_once ON provincial.statement_line (revenue_type, source_id, kind, side) WHERE source_id IS NOT NULL AND NOT voided;

-- ---------------------------------------------------------------- 3 + 4. กันจ่ายซ้ำ และล็อกใบที่อนุมัติแล้ว
CREATE OR REPLACE FUNCTION provincial.trg_statement_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text; v_sum numeric; v_mix boolean;
BEGIN
  SELECT status INTO v_status FROM provincial.statement WHERE statement_id = COALESCE(NEW.statement_id, OLD.statement_id);
  IF v_status IS DISTINCT FROM 'draft' THEN
    -- ใบที่ไม่ใช่ร่าง: ทำได้อย่างเดียวคือทำเครื่องหมายยกเลิกบรรทัด (ตอนยกเลิกใบที่อนุมัติแล้วแต่ยังไม่โอน)
    IF NOT (TG_OP = 'UPDATE' AND v_status = 'approved' AND NEW.voided AND (to_jsonb(NEW) - 'voided') = (to_jsonb(OLD) - 'voided')) THEN
      RAISE EXCEPTION 'ใบแจ้งยอดสถานะ % แก้บรรทัดไม่ได้', COALESCE(v_status, '-') USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.kind = 'share' AND NOT NEW.voided THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.revenue_type || NEW.source_id::text, 7));
    SELECT COALESCE(sum(share_amount), 0), COALESCE(bool_or((side = 'payer') <> (NEW.side = 'payer')), false) INTO v_sum, v_mix
      FROM provincial.statement_line WHERE revenue_type = NEW.revenue_type AND source_id = NEW.source_id AND kind = 'share' AND NOT voided AND line_id <> NEW.line_id;
    IF v_mix THEN RAISE EXCEPTION 'รายการนี้แบ่งด้วยวิธีอื่นไปแล้ว' USING ERRCODE = 'check_violation'; END IF;
    IF v_sum + NEW.share_amount > COALESCE(NEW.fee_amount, NEW.base_amount) THEN RAISE EXCEPTION 'ส่วนแบ่งรวมเกินค่าธรรมเนียม' USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS statement_line_guard ON provincial.statement_line;
CREATE TRIGGER statement_line_guard BEFORE INSERT OR UPDATE OR DELETE ON provincial.statement_line FOR EACH ROW EXECUTE FUNCTION provincial.trg_statement_line_guard();

CREATE OR REPLACE FUNCTION provincial.trg_statement_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (TG_OP = 'DELETE' OR (NEW.statement_no, NEW.agent_org_id, NEW.period, NEW.base_total, NEW.share_total) IS DISTINCT FROM (OLD.statement_no, OLD.agent_org_id, OLD.period, OLD.base_total, OLD.share_total)
     OR (OLD.status = 'paid' AND NEW.status <> 'paid') OR OLD.status = 'void' OR NEW.status = 'draft') THEN
    RAISE EXCEPTION 'ใบแจ้งยอด % สถานะ % แก้ไม่ได้', OLD.statement_no, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DROP TRIGGER IF EXISTS statement_frozen ON provincial.statement;
CREATE TRIGGER statement_frozen BEFORE UPDATE OR DELETE ON provincial.statement FOR EACH ROW EXECUTE FUNCTION provincial.trg_statement_frozen();

-- ---------------------------------------------------------------- 5. ส่วนแบ่งขนส่งอยู่ใต้เพดานเดียวกัน
/** เพดานรวม (%) ของบริการ ณ เวลา — รุ่นที่มีผล ณ ต้นเดือนนั้น · ไม่มีรุ่น = 100 */
CREATE OR REPLACE FUNCTION provincial.share_cap(p_type text, p_at timestamptz) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT COALESCE((SELECT cap_percent FROM provincial.share_policy WHERE active AND revenue_type = p_type AND effective_from <= date_trunc('month', p_at AT TIME ZONE 'Asia/Bangkok')::date
                    ORDER BY effective_from DESC LIMIT 1), 100);
$$;
DO $$
BEGIN
  IF to_regclass('logistics.fee_share') IS NULL THEN RETURN; END IF;
  -- เหมือน grant_logistics_finance_lg9.sql ทุกอย่าง ยกเว้นเพดานรวม: เดิม 100% → เพดานของบริการค่าธรรมเนียมขนส่ง
  CREATE OR REPLACE FUNCTION logistics.accrue_share(p_job uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
  WITH c AS (SELECT charge_id, carrier_org_id, fee_amount FROM procurement.transport_fee_charge WHERE job_id = p_job),
  win AS (SELECT f.queue_member_id, f.route_truck_id FROM logistics.dispatch_offer f, c WHERE f.job_id = p_job AND f.status = 'accepted' AND f.org_id = c.carrier_org_id ORDER BY f.responded_at DESC LIMIT 1),
  t AS (
    SELECT 'queue' AS kind, q.queue_id AS id, q.name, q.owner_org_id AS org FROM win JOIN logistics.truck_queue_member m ON m.member_id = win.queue_member_id JOIN logistics.truck_queue q ON q.queue_id = m.queue_id
    UNION ALL SELECT 'route', r.route_id, r.name, r.owner_org_id FROM win JOIN logistics.route_truck x ON x.route_truck_id = win.route_truck_id JOIN logistics.transport_route r ON r.route_id = x.route_id
    UNION ALL SELECT 'hub', h.hub_id, h.name, h.owner_org_id FROM logistics.hub h WHERE h.hub_id IN (SELECT hub_id FROM logistics.work_stop WHERE job_id = p_job AND kind = 'delivery' AND status = 'delivered' UNION SELECT drop_hub_id FROM logistics.work_rig WHERE job_id = p_job AND mode = 'drop')),
  p AS (SELECT t.*, c.charge_id, c.fee_amount, COALESCE((SELECT percent FROM logistics.share_rule s WHERE s.active AND s.kind = t.kind AND s.target_id = t.id), (SELECT percent FROM logistics.share_rule s WHERE s.active AND s.kind = t.kind AND s.target_id IS NULL), 0) AS pct
          FROM t, c WHERE t.org IS NOT NULL AND t.org <> c.carrier_org_id),
  z AS (SELECT p.*, trunc(p.pct * LEAST(1, provincial.share_cap('transport_fee', now()) / NULLIF(sum(p.pct) OVER (), 0)), 2) AS use FROM p WHERE p.pct > 0)
  INSERT INTO logistics.fee_share (charge_id, job_id, kind, target_id, target_name, org_id, percent, amount)
  SELECT charge_id, p_job, kind, id, name, org, use, trunc(fee_amount * use / 100, 2) FROM z WHERE trunc(fee_amount * use / 100, 2) > 0 ON CONFLICT DO NOTHING;
  $f$;
  REVOKE ALL ON FUNCTION logistics.accrue_share(uuid) FROM PUBLIC;
END $$;

REVOKE ALL ON FUNCTION provincial.share_cap(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provincial.share_cap(text, timestamptz) TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON provincial.share_policy TO agrolink_app;

SELECT 'พร้อมใช้: ส่วนแบ่งสองฝั่ง' AS result, (SELECT count(*) FROM provincial.share_policy WHERE active AND mode = 'two_sided') AS two_sided_services,
       (SELECT count(*) FROM provincial.share_policy WHERE active) AS policies, (SELECT count(*) FROM provincial.statement_line) AS lines_unchanged;
