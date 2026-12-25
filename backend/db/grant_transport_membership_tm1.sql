-- ============================================================
-- AgroLink สมาชิกรถขนส่ง รอบ 1 — 2026-12
--   1. ค่าแรกเข้ารถ            เก็บครั้งเดียวต่อคัน เปิดหรือปิดเมื่อใดก็ได้ แยกจากค่าสมาชิกรายเดือน/รายปี · เริ่มต้น "ปิด"
--                              รถที่อยู่ในระบบก่อนวันที่เริ่มเก็บ ไม่ต้องจ่าย
--   2. รถ                      ช่วงอุณหภูมิที่ทำได้ · วันหมดอายุใบอนุญาตขนส่ง
--   3. งานเรียกรถ              ปริมาตรสินค้า (ลูกบาศก์เมตร) ใช้ตรวจว่าใส่รถได้
--   4. transport_settings      require_doc_dates: รถต้องกรอกวันหมดประกันและภาษีก่อนรับงาน · เริ่มต้น "ปิด"
--   5. logistics.expiry_notice กันแจ้งเตือนเอกสารใกล้หมดอายุซ้ำ
--   ไฟล์นี้ไม่เก็บเงินใครเพิ่มและไม่กันรถคันใดออก จนกว่าทีมงานจะเปิดเองในหน้าแอดมิน
-- รันหลัง grant_truck_tier_tq1.sql · รันซ้ำได้ ไม่ทับค่าที่ตั้งเอง
-- หลังรันไฟล์นี้แล้ว ห้ามรัน grant_carrier_membership.sql และ grant_truck_tier_tq1.sql ซ้ำ (จะทับข้อ 1)
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regprocedure('logistics.truck_tier(uuid)') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_truck_tier_tq1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ค่าแรกเข้ารถ
ALTER TABLE procurement.carrier_membership_config ADD COLUMN IF NOT EXISTS entry_required boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.carrier_membership_config ADD COLUMN IF NOT EXISTS entry_from date;                -- เก็บเฉพาะรถที่เพิ่มเข้าระบบตั้งแต่วันนี้
ALTER TABLE procurement.carrier_membership_rate ADD COLUMN IF NOT EXISTS entry_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (entry_fee >= 0);
ALTER TABLE procurement.carrier_membership_rate ADD COLUMN IF NOT EXISTS regular_entry_fee numeric(12,2) CHECK (regular_entry_fee >= 0);   -- ว่าง = เท่ารถทั่วไป
ALTER TABLE procurement.carrier_vehicle_membership ADD COLUMN IF NOT EXISTS entry_paid_on date;            -- จ่ายค่าแรกเข้าแล้ว (หรือทีมงานยกเว้นให้)
ALTER TABLE procurement.carrier_vehicle_membership ALTER COLUMN plan DROP NOT NULL;                        -- จ่ายเฉพาะค่าแรกเข้า ยังไม่มีแผน
ALTER TABLE procurement.carrier_membership_payment DROP CONSTRAINT IF EXISTS carrier_membership_payment_plan_check;
ALTER TABLE procurement.carrier_membership_payment ADD CONSTRAINT carrier_membership_payment_plan_check CHECK (plan IN ('monthly', 'yearly', 'entry'));   -- entry = เฉพาะค่าแรกเข้า
ALTER TABLE procurement.carrier_membership_payment_vehicle ADD COLUMN IF NOT EXISTS entry_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (entry_amount >= 0);   -- ส่วนที่เป็นค่าแรกเข้า (รวมอยู่ใน amount แล้ว)

/** ค่าแรกเข้าที่รถคันนี้ยังต้องจ่าย · 0 = ไม่ต้องจ่าย */
CREATE OR REPLACE FUNCTION procurement.vehicle_entry_due(p_vehicle_id uuid) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE WHEN NOT k.entry_required
                OR (v.created_at AT TIME ZONE 'Asia/Bangkok')::date < k.entry_from
                OR COALESCE((SELECT m.waived FROM procurement.carrier_membership m WHERE m.org_id = v.org_id), false)
                OR EXISTS (SELECT 1 FROM procurement.carrier_vehicle_membership vm WHERE vm.carrier_vehicle_id = v.carrier_vehicle_id AND vm.entry_paid_on IS NOT NULL) THEN 0
              ELSE COALESCE((SELECT CASE WHEN logistics.truck_tier(v.carrier_vehicle_id) = 'regular' THEN COALESCE(r.regular_entry_fee, r.entry_fee) ELSE r.entry_fee END
                               FROM procurement.carrier_membership_rate r WHERE r.wheel_class = v.wheel_class), 0) END
    FROM logistics.carrier_vehicle v CROSS JOIN procurement.carrier_membership_config k WHERE v.carrier_vehicle_id = p_vehicle_id AND k.id;
$$;

/** เหมือน grant_truck_tier_tq1.sql เพิ่มเฉพาะเงื่อนไขค่าแรกเข้า · รถที่ยังไม่ระบุขนาดคิดค่าแรกเข้าไม่ได้ = ยังใช้ไม่ได้เมื่อเปิดเก็บ */
CREATE OR REPLACE FUNCTION procurement.vehicle_membership_ok(p_vehicle_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT COALESCE((SELECT m.waived FROM procurement.carrier_membership m WHERE m.org_id = v.org_id), false)
      OR (procurement.vehicle_entry_due(v.carrier_vehicle_id) = 0
          AND (v.wheel_class IS NOT NULL OR NOT COALESCE((SELECT k.entry_required AND (v.created_at AT TIME ZONE 'Asia/Bangkok')::date >= k.entry_from FROM procurement.carrier_membership_config k WHERE k.id), false))
          AND (NOT COALESCE((SELECT required FROM procurement.carrier_membership_config WHERE id), false)
            OR COALESCE((SELECT CASE WHEN logistics.truck_tier(v.carrier_vehicle_id) = 'regular' THEN COALESCE(r.regular_monthly_fee, r.monthly_fee) = 0 AND COALESCE(r.regular_yearly_fee, r.yearly_fee) = 0
                                     ELSE r.monthly_fee = 0 AND r.yearly_fee = 0 END FROM procurement.carrier_membership_rate r WHERE r.wheel_class = v.wheel_class), false)
            OR COALESCE((SELECT vm.paid_until + (SELECT grace_days FROM procurement.carrier_membership_config WHERE id)
                                >= (now() AT TIME ZONE 'Asia/Bangkok')::date
                           FROM procurement.carrier_vehicle_membership vm WHERE vm.carrier_vehicle_id = v.carrier_vehicle_id), false)))
    FROM logistics.carrier_vehicle v WHERE v.carrier_vehicle_id = p_vehicle_id;
$$;

-- เหมือน grant_carrier_membership.sql · ปิดเก็บทั้งค่าแรกเข้าและค่าสมาชิก = สมาชิกทันที
CREATE OR REPLACE FUNCTION procurement.transport_member_status(p_org_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
DECLARE
  v_m procurement.carrier_membership%ROWTYPE;
BEGIN
  IF NOT procurement.is_transport_provider(p_org_id) THEN RETURN 'not_provider'; END IF;
  SELECT * INTO v_m FROM procurement.carrier_membership WHERE org_id = p_org_id;
  IF FOUND AND v_m.status = 'suspended' THEN RETURN 'membership_required'; END IF;
  IF NOT COALESCE((SELECT required OR entry_required FROM procurement.carrier_membership_config WHERE id), false) THEN RETURN 'member'; END IF;
  IF v_m.waived THEN RETURN 'member'; END IF;
  -- เก็บเฉพาะค่าแรกเข้า: บริษัทที่ยังไม่มีรถในทะเบียนดูงานได้ตามเดิม (จ่ายเมื่อเพิ่มรถ)
  IF NOT (SELECT required FROM procurement.carrier_membership_config WHERE id)
     AND NOT EXISTS (SELECT 1 FROM logistics.carrier_vehicle v WHERE v.org_id = p_org_id AND v.status = 'active') THEN RETURN 'member'; END IF;
  IF EXISTS (SELECT 1 FROM logistics.carrier_vehicle v
              WHERE v.org_id = p_org_id AND v.status = 'active'
                AND (v.wheel_class IS NOT NULL OR NOT (SELECT required FROM procurement.carrier_membership_config WHERE id))
                AND procurement.vehicle_membership_ok(v.carrier_vehicle_id)) THEN
    RETURN 'member';
  END IF;
  RETURN 'membership_required';
END;
$$;

-- เหมือน grant_carrier_membership.sql เพิ่มการบันทึกค่าแรกเข้า · แผน entry ไม่ต่ออายุ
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
    v_from := NULL; v_to := NULL;
    IF v_p.plan <> 'entry' THEN
      v_cur := NULL;
      SELECT paid_until INTO v_cur FROM procurement.carrier_vehicle_membership WHERE carrier_vehicle_id = l.carrier_vehicle_id FOR UPDATE;
      v_from := GREATEST(v_today, COALESCE(v_cur + 1, v_today));
      v_to := (v_from + CASE WHEN v_p.plan = 'yearly' THEN make_interval(years => v_p.periods) ELSE make_interval(months => v_p.periods) END)::date - 1;
      INSERT INTO procurement.carrier_vehicle_membership (carrier_vehicle_id, org_id, plan, paid_until)
      VALUES (l.carrier_vehicle_id, v_p.org_id, v_p.plan, v_to)
      ON CONFLICT (carrier_vehicle_id) DO UPDATE SET plan = EXCLUDED.plan, paid_until = EXCLUDED.paid_until, updated_at = now();
      UPDATE procurement.carrier_membership_payment_vehicle SET period_from = v_from, period_to = v_to
       WHERE payment_id = p_payment_id AND carrier_vehicle_id = l.carrier_vehicle_id;
    END IF;
    IF l.entry_amount > 0 THEN
      INSERT INTO procurement.carrier_vehicle_membership (carrier_vehicle_id, org_id, entry_paid_on) VALUES (l.carrier_vehicle_id, v_p.org_id, v_p.paid_on)
      ON CONFLICT (carrier_vehicle_id) DO UPDATE SET entry_paid_on = COALESCE(procurement.carrier_vehicle_membership.entry_paid_on, EXCLUDED.entry_paid_on), updated_at = now();
    END IF;
    v_out := v_out || jsonb_build_object('carrier_vehicle_id', l.carrier_vehicle_id, 'license_plate', l.license_plate,
                                         'period_from', v_from, 'period_to', v_to, 'entry_amount', l.entry_amount);
  END LOOP;
  UPDATE procurement.carrier_membership_payment
     SET status = 'confirmed', decided_at = now(), decided_by_subject_id = p_admin, decision_note = p_note
   WHERE payment_id = p_payment_id;
  RETURN jsonb_build_object('payment_id', p_payment_id, 'vehicles', v_out);
END;
$$;

-- ---------------------------------------------------------------- 2. รถ
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS temp_min_c numeric(4,1) CHECK (temp_min_c BETWEEN -40 AND 40);   -- อุณหภูมิต่ำสุด/สูงสุดที่ตู้ทำได้
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS temp_max_c numeric(4,1) CHECK (temp_max_c BETWEEN -40 AND 40);
ALTER TABLE logistics.carrier_vehicle DROP CONSTRAINT IF EXISTS carrier_vehicle_temp_range;
ALTER TABLE logistics.carrier_vehicle ADD CONSTRAINT carrier_vehicle_temp_range CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR temp_min_c <= temp_max_c));
ALTER TABLE logistics.carrier_vehicle ADD COLUMN IF NOT EXISTS permit_expires_on date;   -- ใบอนุญาตประกอบการขนส่ง (รถที่ต้องมี)
CREATE INDEX IF NOT EXISTS carrier_vehicle_org_idx ON logistics.carrier_vehicle (org_id);

-- ---------------------------------------------------------------- 3. งานเรียกรถ
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS volume_cbm numeric(8,2) CHECK (volume_cbm > 0 AND volume_cbm <= 200);

-- ---------------------------------------------------------------- 4. ค่าตั้ง
ALTER TABLE logistics.transport_settings ADD COLUMN IF NOT EXISTS require_doc_dates boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------- 5. เตือนเอกสารใกล้หมดอายุ
CREATE TABLE IF NOT EXISTS logistics.expiry_notice (
  resource_type text NOT NULL CHECK (resource_type IN ('vehicle', 'driver')),
  resource_id   uuid NOT NULL,
  doc           text NOT NULL CHECK (doc IN ('insurance', 'registration', 'permit', 'license')),
  expires_on    date NOT NULL,
  stage         text NOT NULL CHECK (stage IN ('30', '7', 'expired')),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resource_type, resource_id, doc, expires_on, stage)
);

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT ON logistics.expiry_notice TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.vehicle_entry_due(uuid) TO agrolink_app;

SELECT 'พร้อมใช้: สมาชิกรถขนส่ง รอบ 1' AS result, k.entry_required AS entry_fee_on, k.required AS monthly_fee_on, (SELECT require_doc_dates FROM logistics.transport_settings) AS doc_dates_on,
       (SELECT count(*) FROM (SELECT 1 FROM logistics.carrier_vehicle v WHERE v.status = 'active' GROUP BY v.org_id, logistics.vehicle_key(v.license_plate, v.plate_province, v.carrier_vehicle_id) HAVING count(*) > 1) x) AS duplicate_plates
  FROM procurement.carrier_membership_config k WHERE k.id;
