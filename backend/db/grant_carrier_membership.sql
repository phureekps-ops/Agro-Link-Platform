-- ============================================================
-- Collective Procurement ระยะ 2 ส่วน C (3/3) — ค่าสมาชิกผู้ขนส่ง "รายคัน" — 2026-12
--
-- ข้อตัดสินใจที่ 6: ฟรีช่วงนำร่อง (นับผู้ผ่าน KYB) เก็บ 5% จากงานจริงก่อน แล้วกำหนดค่าสมาชิกเมื่อมีปริมาณงาน
-- ตัดสินเพิ่ม (5 ธ.ค. 2569): ค่าสมาชิกคิดเป็นรายคัน แยกตามประเภทรถ ปิกอัพ / 6 ล้อ / 10 ล้อ / รถพ่วง
--   (logistics.carrier_vehicle.wheel_class = pickup | 6w | 10w | trailer)
-- → ระบบพร้อมเก็บ แต่ "ปิด" ไว้เป็นค่าเริ่มต้น (carrier_membership_config.required = false)
--   ทีมงานตั้งอัตรารายเดือน/รายปีต่อประเภทรถ + วันผ่อนผัน แล้วเปิดใช้เมื่อพร้อม · ประเภทที่อัตราเป็น 0 ทั้งสองแผน = ฟรี
--
-- ผู้ให้บริการขนส่ง (is_transport_provider) = ผ่าน KYB + บทบาท Logistics ยืนยันแล้ว (นิยามเดิม)
-- สมาชิกผู้ขนส่ง (is_transport_member) = ผู้ให้บริการ + (ไม่บังคับ / ยกเว้นรายองค์กร / มีรถใช้งานอย่างน้อย 1 คันที่ชำระแล้ว
--   หรือเป็นประเภทฟรี โดยนับวันผ่อนผัน) · ถูกระงับ = ไม่ใช่สมาชิก
--   ใช้กับ "งานใหม่": เห็นประกาศ เสนอค่าขนส่ง (ประมูลรวมออเดอร์ + ตลาดข้าว)
--   งานที่ได้รับแล้ว (รายการงาน เปลี่ยนสถานะ แผนเที่ยวรถ) ใช้ is_transport_provider — ไม่ตัดงานที่กำลังทำ
--   แผนเที่ยวรถที่ใช้รถยังไม่ชำระ → คำเตือน vehicle_membership_unpaid (ไม่บล็อก)
--
-- ชำระ: ผู้ขนส่งเลือกรถ + แผน (เดือน/ปี) × จำนวนงวด → ระบบคำนวณยอด = Σ อัตราตามประเภทรถ × งวด → แจ้งโอน
--   → ทีมงานยืนยัน → ต่ออายุรายคันจากวันหมดอายุเดิม (หรือวันนี้ถ้าหมดแล้ว)
--
-- รันหลัง grant_platform_fee_auto.sql และ grant_group_buy_shipment.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS procurement.carrier_membership_config (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  required             boolean NOT NULL DEFAULT false,
  grace_days           integer NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 60),
  payment_instructions text CHECK (payment_instructions IS NULL OR char_length(payment_instructions) <= 1000),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO procurement.carrier_membership_config (id) VALUES (true) ON CONFLICT DO NOTHING;

-- อัตรารายคันตามประเภทรถ
CREATE TABLE IF NOT EXISTS procurement.carrier_membership_rate (
  wheel_class  text PRIMARY KEY CHECK (wheel_class IN ('pickup', '6w', '10w', 'trailer')),
  monthly_fee  numeric(12,2) NOT NULL DEFAULT 0 CHECK (monthly_fee >= 0),
  yearly_fee   numeric(12,2) NOT NULL DEFAULT 0 CHECK (yearly_fee >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO procurement.carrier_membership_rate (wheel_class) VALUES ('pickup'), ('6w'), ('10w'), ('trailer') ON CONFLICT DO NOTHING;

-- รายองค์กร: ระงับ / ยกเว้นค่าสมาชิก
CREATE TABLE IF NOT EXISTS procurement.carrier_membership (
  org_id      uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  waived      boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  note        text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- รายคัน: ชำระถึงวันไหน
CREATE TABLE IF NOT EXISTS procurement.carrier_vehicle_membership (
  carrier_vehicle_id uuid PRIMARY KEY REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  org_id             uuid NOT NULL REFERENCES identity.organization(org_id),
  plan               text NOT NULL CHECK (plan IN ('monthly', 'yearly')),
  paid_until         date,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS carrier_vehicle_membership_org_idx ON procurement.carrier_vehicle_membership (org_id);

CREATE TABLE IF NOT EXISTS procurement.carrier_membership_payment (
  payment_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no            text NOT NULL UNIQUE,
  org_id                uuid NOT NULL REFERENCES identity.organization(org_id),
  plan                  text NOT NULL CHECK (plan IN ('monthly', 'yearly')),
  periods               integer NOT NULL CHECK (periods BETWEEN 1 AND 12),
  amount                numeric(12,2) NOT NULL CHECK (amount > 0),
  paid_on               date NOT NULL,
  bank_ref              text NOT NULL CHECK (char_length(bank_ref) BETWEEN 2 AND 120),
  evidence_url          text CHECK (evidence_url IS NULL OR evidence_url ~* '^https://'),
  note                  text CHECK (note IS NULL OR char_length(note) <= 500),
  status                text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected')),
  decided_at            timestamptz,
  decided_by_subject_id uuid,
  decision_note         text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_at            timestamptz NOT NULL DEFAULT now()
);
-- แจ้งโอนที่รอตรวจได้ครั้งละ 1 รายการต่อองค์กร
CREATE UNIQUE INDEX IF NOT EXISTS carrier_membership_payment_one_pending
  ON procurement.carrier_membership_payment (org_id) WHERE status = 'reported';
CREATE INDEX IF NOT EXISTS carrier_membership_payment_status_idx ON procurement.carrier_membership_payment (status, created_at);

-- รถในการแจ้งโอน (สำเนาประเภท/ทะเบียน/อัตรา ณ วันแจ้ง) + ช่วงสมาชิกที่ได้เมื่อยืนยัน
CREATE TABLE IF NOT EXISTS procurement.carrier_membership_payment_vehicle (
  payment_id         uuid NOT NULL REFERENCES procurement.carrier_membership_payment(payment_id) ON DELETE CASCADE,
  carrier_vehicle_id uuid NOT NULL REFERENCES logistics.carrier_vehicle(carrier_vehicle_id),
  wheel_class        text NOT NULL CHECK (wheel_class IN ('pickup', '6w', '10w', 'trailer')),
  license_plate      text NOT NULL,
  unit_fee           numeric(12,2) NOT NULL CHECK (unit_fee > 0),
  amount             numeric(12,2) NOT NULL CHECK (amount > 0),
  period_from        date,
  period_to          date,
  PRIMARY KEY (payment_id, carrier_vehicle_id)
);

-- ผู้ให้บริการขนส่ง (นิยามเดิมของ is_transport_member)
CREATE OR REPLACE FUNCTION procurement.is_transport_provider(p_org_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.organization o
      JOIN identity.organization_role r ON r.org_id = o.org_id
     WHERE o.org_id = p_org_id AND o.kyb_status = 'Verified'
       AND r.role_type = 'Logistics' AND r.status = 'Verified'
  );
$$;

-- รถคันนี้ใช้รับงานใหม่ได้ตามเงื่อนไขค่าสมาชิกหรือไม่ (ไม่บังคับ / ยกเว้น / ประเภทฟรี / ชำระแล้วรวมวันผ่อนผัน)
CREATE OR REPLACE FUNCTION procurement.vehicle_membership_ok(p_vehicle_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT NOT COALESCE((SELECT required FROM procurement.carrier_membership_config WHERE id), false)
      OR COALESCE((SELECT m.waived FROM procurement.carrier_membership m WHERE m.org_id = v.org_id), false)
      OR COALESCE((SELECT r.monthly_fee = 0 AND r.yearly_fee = 0 FROM procurement.carrier_membership_rate r WHERE r.wheel_class = v.wheel_class), false)
      OR COALESCE((SELECT vm.paid_until + (SELECT grace_days FROM procurement.carrier_membership_config WHERE id)
                          >= (now() AT TIME ZONE 'Asia/Bangkok')::date
                     FROM procurement.carrier_vehicle_membership vm WHERE vm.carrier_vehicle_id = v.carrier_vehicle_id), false)
    FROM logistics.carrier_vehicle v WHERE v.carrier_vehicle_id = p_vehicle_id;
$$;

-- สถานะสมาชิก: not_provider | member | membership_required
CREATE OR REPLACE FUNCTION procurement.transport_member_status(p_org_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
DECLARE
  v_m procurement.carrier_membership%ROWTYPE;
BEGIN
  IF NOT procurement.is_transport_provider(p_org_id) THEN RETURN 'not_provider'; END IF;
  SELECT * INTO v_m FROM procurement.carrier_membership WHERE org_id = p_org_id;
  IF FOUND AND v_m.status = 'suspended' THEN RETURN 'membership_required'; END IF;
  IF NOT COALESCE((SELECT required FROM procurement.carrier_membership_config WHERE id), false) THEN RETURN 'member'; END IF;
  IF FOUND AND v_m.waived THEN RETURN 'member'; END IF;
  IF EXISTS (SELECT 1 FROM logistics.carrier_vehicle v
              WHERE v.org_id = p_org_id AND v.status = 'active' AND v.wheel_class IS NOT NULL
                AND procurement.vehicle_membership_ok(v.carrier_vehicle_id)) THEN
    RETURN 'member';
  END IF;
  RETURN 'membership_required';
END;
$$;

CREATE OR REPLACE FUNCTION procurement.is_transport_member(p_org_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT procurement.transport_member_status(p_org_id) = 'member';
$$;

-- ทีมงานยืนยันการชำระ → ต่ออายุรถแต่ละคันจากวันหมดอายุเดิม (ยังไม่หมด) หรือจากวันนี้
CREATE OR REPLACE FUNCTION procurement.confirm_carrier_membership_payment(p_payment_id uuid, p_admin uuid, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_p procurement.carrier_membership_payment%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'Asia/Bangkok')::date;
  v_cur date;
  v_from date;
  v_to date;
  l record;
  v_out jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_p FROM procurement.carrier_membership_payment WHERE payment_id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'payment_not_found'; END IF;
  IF v_p.status <> 'reported' THEN RAISE EXCEPTION 'payment_status_conflict'; END IF;
  FOR l IN SELECT * FROM procurement.carrier_membership_payment_vehicle WHERE payment_id = p_payment_id ORDER BY license_plate LOOP
    SELECT paid_until INTO v_cur FROM procurement.carrier_vehicle_membership WHERE carrier_vehicle_id = l.carrier_vehicle_id FOR UPDATE;
    v_from := GREATEST(v_today, COALESCE(v_cur + 1, v_today));
    v_to := (v_from + CASE WHEN v_p.plan = 'yearly' THEN make_interval(years => v_p.periods) ELSE make_interval(months => v_p.periods) END)::date - 1;
    INSERT INTO procurement.carrier_vehicle_membership (carrier_vehicle_id, org_id, plan, paid_until)
    VALUES (l.carrier_vehicle_id, v_p.org_id, v_p.plan, v_to)
    ON CONFLICT (carrier_vehicle_id) DO UPDATE SET plan = EXCLUDED.plan, paid_until = EXCLUDED.paid_until, updated_at = now();
    UPDATE procurement.carrier_membership_payment_vehicle SET period_from = v_from, period_to = v_to
     WHERE payment_id = p_payment_id AND carrier_vehicle_id = l.carrier_vehicle_id;
    v_out := v_out || jsonb_build_object('carrier_vehicle_id', l.carrier_vehicle_id, 'license_plate', l.license_plate,
                                         'period_from', v_from, 'period_to', v_to);
  END LOOP;
  UPDATE procurement.carrier_membership_payment
     SET status = 'confirmed', decided_at = now(), decided_by_subject_id = p_admin, decision_note = p_note
   WHERE payment_id = p_payment_id;
  RETURN jsonb_build_object('payment_id', p_payment_id, 'vehicles', v_out);
END;
$$;

GRANT SELECT, UPDATE ON procurement.carrier_membership_config TO agrolink_app;
GRANT SELECT, UPDATE ON procurement.carrier_membership_rate TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.carrier_membership TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.carrier_vehicle_membership TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.carrier_membership_payment TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.carrier_membership_payment_vehicle TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.is_transport_provider(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.vehicle_membership_ok(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.transport_member_status(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.is_transport_member(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.confirm_carrier_membership_payment(uuid, uuid, text) TO agrolink_app;
