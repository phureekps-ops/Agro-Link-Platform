-- ============================================================
-- AgroLink รถประจำ / รถทั่วไป: ค่าสมาชิกและค่าบริหารที่ทีมงานกำหนดเอง + รถประจำเสนอราคาก่อน — 2026-12
--   1. logistics.truck_tier()          รถประจำ = อยู่ในคิวหรือเส้นทางประจำที่ใช้งานอยู่ (ไม่นับสมาชิกคิวชั่วคราว) · ทีมงานกำหนดเองรายคันได้
--   2. carrier_membership_rate         เพิ่มอัตราของรถประจำ (ว่าง = เท่ารถทั่วไป)
--   3. transport_fee_rule.truck_tier   ค่าบริหารเที่ยวแยก รถประจำ / รถทั่วไป (ไม่ตั้ง = อัตราเดิมเท่ากันทุกคัน)
--   4. transport_job                   ล็อกอัตราทั้งสองแบบตอนได้งาน แล้วใช้ตามรถที่วิ่งจริง · เวลาที่รถประจำเสนอราคาก่อน
--   5. share_rule 'member'             ส่วนแบ่งค่าสมาชิกรถให้เจ้าของคิว (เริ่ม 0%) · logistics.member_share
--   6. accrue_share()                  งานเสนอราคาที่รถจากคิว/เส้นทางได้ไป แบ่งให้เจ้าของคิว/เส้นทางเหมือนงานราคาระบบ
--   ไฟล์นี้ไม่เปลี่ยนอัตราเงินใด · เปลี่ยนอย่างเดียวคืองานเสนอราคาใหม่ รถประจำเสนอก่อน 15 นาที (แก้หรือปิดได้ในหน้าแอดมิน)
-- รันหลัง grant_logistics_lock_lg11.sql และ grant_national_member_m7.sql · รันซ้ำได้ ไม่ทับค่าที่ตั้งเอง
-- หลังรันไฟล์นี้แล้ว ห้ามรัน grant_logistics_finance_lg9.sql และ grant_national_member_m7.sql ซ้ำ (จะทับข้อ 6)
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('procurement.carrier_membership_rate') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_carrier_membership.sql ก่อน'; END IF;
  IF to_regclass('logistics.dispatch_offer') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_dispatch_lg4.sql ก่อน'; END IF;
  IF to_regclass('logistics.fee_share') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_finance_lg9.sql ก่อน'; END IF;
  IF to_regprocedure('provincial.share_cap(text, timestamptz)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m7.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ประเภทรถ
-- ทีมงานกำหนดเอง (ไม่มีแถว = ให้ระบบดูจากคิวและเส้นทาง)
CREATE TABLE IF NOT EXISTS logistics.truck_tier_set (
  carrier_vehicle_id uuid PRIMARY KEY REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  tier               text NOT NULL CHECK (tier IN ('regular', 'general')),
  reason             text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  set_by             text NOT NULL,
  set_at             timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION logistics.truck_tier(p_vehicle uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT COALESCE((SELECT s.tier FROM logistics.truck_tier_set s WHERE s.carrier_vehicle_id = p_vehicle),
    CASE WHEN EXISTS (SELECT 1 FROM logistics.truck_queue_member m JOIN logistics.truck_queue q ON q.queue_id = m.queue_id
                       WHERE m.carrier_vehicle_id = p_vehicle AND m.status = 'active' AND m.member_type <> 'temporary' AND q.status = 'active'
                         AND (m.effective_from IS NULL OR m.effective_from <= (now() AT TIME ZONE 'Asia/Bangkok')::date) AND (m.effective_until IS NULL OR m.effective_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date))
           OR EXISTS (SELECT 1 FROM logistics.route_truck t JOIN logistics.transport_route r ON r.route_id = t.route_id
                       WHERE t.carrier_vehicle_id = p_vehicle AND t.status = 'active' AND r.status = 'active'
                         AND (t.effective_from IS NULL OR t.effective_from <= (now() AT TIME ZONE 'Asia/Bangkok')::date) AND (t.effective_until IS NULL OR t.effective_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date))
         THEN 'regular' ELSE 'general' END);
$$;
-- ยังไม่รู้ว่าใช้รถคันใด: มีรถประจำอย่างน้อย 1 คัน = ใช้อัตรารถประจำไปก่อน (งานเรียกรถปรับตามรถจริงตอนกำหนดรถ)
CREATE OR REPLACE FUNCTION logistics.org_truck_tier(p_org uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM logistics.carrier_vehicle v WHERE v.org_id = p_org AND v.status = 'active' AND logistics.truck_tier(v.carrier_vehicle_id) = 'regular') THEN 'regular' ELSE 'general' END;
$$;

-- ---------------------------------------------------------------- 2. ค่าสมาชิกรถ
ALTER TABLE procurement.carrier_membership_rate ADD COLUMN IF NOT EXISTS regular_monthly_fee numeric(12,2) CHECK (regular_monthly_fee >= 0);   -- ว่าง = เท่ารถทั่วไป (monthly_fee)
ALTER TABLE procurement.carrier_membership_rate ADD COLUMN IF NOT EXISTS regular_yearly_fee numeric(12,2) CHECK (regular_yearly_fee >= 0);
ALTER TABLE procurement.carrier_membership_payment_vehicle ADD COLUMN IF NOT EXISTS truck_tier text CHECK (truck_tier IS NULL OR truck_tier IN ('regular', 'general'));

/** เหมือน grant_carrier_membership.sql ยกเว้น "ประเภทฟรี" ดูอัตราตามประเภทรถประจำ/ทั่วไป */
CREATE OR REPLACE FUNCTION procurement.vehicle_membership_ok(p_vehicle_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT NOT COALESCE((SELECT required FROM procurement.carrier_membership_config WHERE id), false)
      OR COALESCE((SELECT m.waived FROM procurement.carrier_membership m WHERE m.org_id = v.org_id), false)
      OR COALESCE((SELECT CASE WHEN logistics.truck_tier(v.carrier_vehicle_id) = 'regular' THEN COALESCE(r.regular_monthly_fee, r.monthly_fee) = 0 AND COALESCE(r.regular_yearly_fee, r.yearly_fee) = 0
                               ELSE r.monthly_fee = 0 AND r.yearly_fee = 0 END FROM procurement.carrier_membership_rate r WHERE r.wheel_class = v.wheel_class), false)
      OR COALESCE((SELECT vm.paid_until + (SELECT grace_days FROM procurement.carrier_membership_config WHERE id)
                          >= (now() AT TIME ZONE 'Asia/Bangkok')::date
                     FROM procurement.carrier_vehicle_membership vm WHERE vm.carrier_vehicle_id = v.carrier_vehicle_id), false)
    FROM logistics.carrier_vehicle v WHERE v.carrier_vehicle_id = p_vehicle_id;
$$;

-- ---------------------------------------------------------------- 3. ค่าบริหารเที่ยว
ALTER TABLE procurement.transport_fee_rule ADD COLUMN IF NOT EXISTS truck_tier text NOT NULL DEFAULT 'all' CHECK (truck_tier IN ('all', 'regular', 'general'));

-- ---------------------------------------------------------------- 4. งานเรียกรถ
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS bid_regular_minutes smallint NOT NULL DEFAULT 15 CHECK (bid_regular_minutes BETWEEN 0 AND 1440);
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS bid_regular_until timestamptz;   -- ก่อนเวลานี้เสนอราคาได้เฉพาะรถประจำของพื้นที่ · ว่าง = เปิดทุกราย
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS truck_tier text CHECK (truck_tier IS NULL OR truck_tier IN ('regular', 'general'));
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS fee_quotes jsonb;                -- ค่าบริหารของรถทั้งสองแบบ ล็อกตอนได้งาน
ALTER TABLE procurement.transport_job_bid ADD COLUMN IF NOT EXISTS is_regular boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.transport_job_bid ADD COLUMN IF NOT EXISTS queue_id uuid REFERENCES logistics.truck_queue(queue_id);
ALTER TABLE procurement.transport_job_bid ADD COLUMN IF NOT EXISTS route_id uuid REFERENCES logistics.transport_route(route_id);

-- ---------------------------------------------------------------- 5. ส่วนแบ่งค่าสมาชิกรถ
ALTER TABLE logistics.share_rule DROP CONSTRAINT IF EXISTS share_rule_kind_check;
ALTER TABLE logistics.share_rule ADD CONSTRAINT share_rule_kind_check CHECK (kind IN ('queue', 'route', 'hub', 'member'));   -- member = ร้อยละของค่าสมาชิกรถ ให้เจ้าของคิว
INSERT INTO logistics.share_rule (kind, percent, created_by) SELECT 'member', 0, 'system' WHERE NOT EXISTS (SELECT 1 FROM logistics.share_rule WHERE kind = 'member' AND target_id IS NULL);
CREATE TABLE IF NOT EXISTS logistics.member_share (
  share_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL REFERENCES procurement.carrier_membership_payment(payment_id),
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  license_plate      text NOT NULL,
  queue_id           uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  queue_name         text NOT NULL,
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  base_amount        numeric(12,2) NOT NULL,
  percent            numeric(5,2) NOT NULL,
  amount             numeric(12,2) NOT NULL CHECK (amount > 0),
  request_id         uuid REFERENCES logistics.finance_request(request_id),   -- จองไว้กับคำขอจ่าย · อนุมัติแล้ว = จ่ายแล้ว
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, carrier_vehicle_id)                                     -- รถหนึ่งคันแบ่งครั้งเดียว แม้อยู่หลายคิว
);
CREATE INDEX IF NOT EXISTS member_share_org_idx ON logistics.member_share (org_id, created_at DESC);
/** ยืนยันรับค่าสมาชิกแล้ว → แบ่งให้เจ้าของคิวแรกที่รับรถคันนั้น · คิวของผู้จ่ายเองหรือคิวที่ AgroLink ดูแลเอง = ไม่แบ่ง */
CREATE OR REPLACE FUNCTION logistics.trg_member_share() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO logistics.member_share (payment_id, carrier_vehicle_id, license_plate, queue_id, queue_name, org_id, base_amount, percent, amount)
  SELECT NEW.payment_id, x.carrier_vehicle_id, x.license_plate, x.queue_id, x.name, x.owner_org_id, x.amount, x.pct, trunc(x.amount * x.pct / 100, 2)
    FROM (SELECT v.carrier_vehicle_id, v.license_plate, v.amount, q.queue_id, q.name, q.owner_org_id,
                 LEAST(COALESCE((SELECT s.percent FROM logistics.share_rule s WHERE s.active AND s.kind = 'member' AND s.target_id = q.queue_id),
                                (SELECT s.percent FROM logistics.share_rule s WHERE s.active AND s.kind = 'member' AND s.target_id IS NULL), 0), provincial.share_cap('carrier_membership', now())) AS pct
            FROM procurement.carrier_membership_payment_vehicle v
            CROSS JOIN LATERAL (SELECT k.queue_id, k.name, k.owner_org_id FROM logistics.truck_queue_member m JOIN logistics.truck_queue k ON k.queue_id = m.queue_id
                                 WHERE m.carrier_vehicle_id = v.carrier_vehicle_id AND m.status = 'active' AND m.member_type <> 'temporary' AND k.status = 'active' AND k.owner_org_id IS NOT NULL AND k.owner_org_id <> NEW.org_id
                                   AND (m.effective_until IS NULL OR m.effective_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date)
                                 ORDER BY COALESCE(m.decided_at, m.created_at), m.member_id LIMIT 1) q
           WHERE v.payment_id = NEW.payment_id) x
   WHERE trunc(x.amount * x.pct / 100, 2) > 0
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS member_share ON procurement.carrier_membership_payment;
CREATE TRIGGER member_share AFTER UPDATE OF status ON procurement.carrier_membership_payment FOR EACH ROW WHEN (NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION logistics.trg_member_share();

-- ---------------------------------------------------------------- 6. ส่วนแบ่งค่าบริหารของงานเสนอราคา
-- เหมือน grant_national_member_m7.sql ทุกอย่าง เพิ่มเฉพาะงานเสนอราคา: คิว/เส้นทางที่ทำให้ได้สิทธิ์รถประจำ และรถที่วิ่งจริงอยู่ในคิว/เส้นทางนั้น
CREATE OR REPLACE FUNCTION logistics.accrue_share(p_job uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
  WITH c AS (SELECT charge_id, carrier_org_id, fee_amount FROM procurement.transport_fee_charge WHERE job_id = p_job),
  win AS (SELECT w.queue_id, w.route_id FROM (
      SELECT 0 AS o, f.responded_at AS at, (SELECT m.queue_id FROM logistics.truck_queue_member m WHERE m.member_id = f.queue_member_id) AS queue_id, (SELECT x.route_id FROM logistics.route_truck x WHERE x.route_truck_id = f.route_truck_id) AS route_id
        FROM logistics.dispatch_offer f, c WHERE f.job_id = p_job AND f.status = 'accepted' AND f.org_id = c.carrier_org_id
      UNION ALL
      SELECT 1, b.updated_at, (SELECT m.queue_id FROM logistics.truck_queue_member m WHERE m.queue_id = b.queue_id AND m.carrier_vehicle_id = j.carrier_vehicle_id AND m.status = 'active' LIMIT 1),
             (SELECT x.route_id FROM logistics.route_truck x WHERE x.route_id = b.route_id AND x.carrier_vehicle_id = j.carrier_vehicle_id AND x.status = 'active' LIMIT 1)
        FROM procurement.transport_job j JOIN procurement.transport_job_bid b ON b.bid_id = j.awarded_bid_id, c WHERE j.job_id = p_job AND b.carrier_org_id = c.carrier_org_id) w ORDER BY w.o, w.at DESC LIMIT 1),
  t AS (
    SELECT 'queue' AS kind, q.queue_id AS id, q.name, q.owner_org_id AS org FROM win JOIN logistics.truck_queue q ON q.queue_id = win.queue_id
    UNION ALL SELECT 'route', r.route_id, r.name, r.owner_org_id FROM win JOIN logistics.transport_route r ON r.route_id = win.route_id
    UNION ALL SELECT 'hub', h.hub_id, h.name, h.owner_org_id FROM logistics.hub h WHERE h.hub_id IN (SELECT hub_id FROM logistics.work_stop WHERE job_id = p_job AND kind = 'delivery' AND status = 'delivered' UNION SELECT drop_hub_id FROM logistics.work_rig WHERE job_id = p_job AND mode = 'drop')),
  p AS (SELECT t.*, c.charge_id, c.fee_amount, COALESCE((SELECT percent FROM logistics.share_rule s WHERE s.active AND s.kind = t.kind AND s.target_id = t.id), (SELECT percent FROM logistics.share_rule s WHERE s.active AND s.kind = t.kind AND s.target_id IS NULL), 0) AS pct
          FROM t, c WHERE t.org IS NOT NULL AND t.org <> c.carrier_org_id),
  z AS (SELECT p.*, trunc(p.pct * LEAST(1, provincial.share_cap('transport_fee', now()) / NULLIF(sum(p.pct) OVER (), 0)), 2) AS use FROM p WHERE p.pct > 0)
  INSERT INTO logistics.fee_share (charge_id, job_id, kind, target_id, target_name, org_id, percent, amount)
  SELECT charge_id, p_job, kind, id, name, org, use, trunc(fee_amount * use / 100, 2) FROM z WHERE trunc(fee_amount * use / 100, 2) > 0 ON CONFLICT DO NOTHING;
$f$;

-- ---------------------------------------------------------------- 7. สิทธิ์
REVOKE ALL ON FUNCTION logistics.accrue_share(uuid), logistics.trg_member_share() FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.truck_tier_set TO agrolink_app;
GRANT SELECT ON logistics.member_share TO agrolink_app;
GRANT UPDATE (request_id) ON logistics.member_share TO agrolink_app;
GRANT EXECUTE ON FUNCTION logistics.truck_tier(uuid), logistics.org_truck_tier(uuid) TO agrolink_app;

SELECT 'พร้อมใช้: รถประจำ / รถทั่วไป' AS result, (SELECT count(*) FROM logistics.carrier_vehicle WHERE status = 'active' AND logistics.truck_tier(carrier_vehicle_id) = 'regular') AS regular_trucks,
       (SELECT count(*) FROM procurement.transport_fee_rule WHERE active AND truck_tier <> 'all') AS fee_rates_set, (SELECT count(*) FROM procurement.carrier_membership_rate WHERE regular_monthly_fee IS NOT NULL OR regular_yearly_fee IS NOT NULL) AS member_rates_set,
       (SELECT bid_regular_minutes FROM logistics.transport_settings) AS bid_first_minutes;
