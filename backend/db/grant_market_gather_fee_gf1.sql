-- ค่ารวบรวมสินค้า: ผู้ซื้อจ่ายเป็น % ของค่าสินค้า เมื่อหารถเองและรถไปรับของที่ร้านหรือที่ตู้ · เงินเป็นของผู้ขนส่ง รวมกับค่าขนส่งแล้วจึงคิดค่าธรรมเนียมของระบบ
-- ส่วนกลางตั้งอัตราที่ แอดมิน › ราคาค่าขนส่ง & ค่าธรรมเนียมขนส่ง · ยังไม่ตั้ง = ไม่คิด · ร้านที่นำของมาส่งที่คิวรถเอง ไม่คิดส่วนของร้านนั้น
-- รันหลัง grant_transport_service_fee_sf1.sql และ grant_ceo_dispatch_cb2.sql · รันซ้ำได้ · ไม่แก้งานและคำสั่งซื้อเดิม · รันแล้วห้ามรัน grant_logistics_finance_lg9.sql ซ้ำ
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('logistics.settlement_line') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_finance_lg9.sql ก่อน'; END IF;
  IF to_regclass('procurement.transport_service_fee') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_transport_service_fee_sf1.sql ก่อน'; END IF;
  IF to_regclass('market.freight_ask') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp2.sql ก่อน'; END IF;
END $$;

-- อัตรา: แก้ทุกครั้งปิดแถวเดิมและเพิ่มแถวใหม่ (เก็บประวัติ) · ไม่มีแถวที่ใช้อยู่ หรือ 0 = ไม่คิด
CREATE TABLE IF NOT EXISTS market.gather_rate (
  rate_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  percent     numeric(5,2) NOT NULL CHECK (percent BETWEEN 0 AND 20),
  active      boolean NOT NULL DEFAULT true,
  note        text CHECK (char_length(note) <= 500),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS gather_rate_one ON market.gather_rate ((true)) WHERE active;
GRANT SELECT, INSERT, UPDATE ON market.gather_rate TO agrolink_app;

-- ร้านแจ้งว่านำของคำสั่งซื้อนี้ไปส่งที่คิวรถเอง
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS self_drop_at timestamptz;
-- งานรถ: { percent, amount, sales: [{ sale_id, sale_no, seller, goods, full, amount, self, locked }] } อัตราล็อกตอนเรียกรถ
ALTER TABLE procurement.transport_job ADD COLUMN IF NOT EXISTS gather jsonb;

-- ใบแจ้งค่าขนส่งแยกบรรทัดค่ารวบรวม
ALTER TABLE logistics.settlement_line DROP CONSTRAINT IF EXISTS settlement_line_kind_check;
ALTER TABLE logistics.settlement_line ADD CONSTRAINT settlement_line_kind_check CHECK (kind IN ('trip', 'service', 'gather', 'extra', 'backup_pay', 'prior_leg', 'penalty', 'penalty_share', 'claim', 'adjustment'));
CREATE OR REPLACE FUNCTION logistics.settle_sync(p_job uuid, p_force boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  j procurement.transport_job%ROWTYPE; s uuid; s0 uuid; x record; v_due date; v_name text; v_service numeric; v_gather numeric; v_days int;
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
    v_gather := LEAST(GREATEST(COALESCE((j.gather->>'amount')::numeric, 0), 0), j.agreed_price - v_service);   -- ค่ารวบรวมสินค้า แยกบรรทัดให้ผู้จ่ายเห็น
    IF EXISTS (SELECT 1 FROM logistics.backup_request b WHERE b.job_id = p_job AND b.after_pickup AND b.status NOT IN ('pending', 'rejected', 'cancelled')) THEN v_gather := 0; END IF;   -- เปลี่ยนรถกลางทาง: คนละราคากับตอนเรียก ไม่แยกบรรทัด
    IF j.agreed_price - v_service - v_gather > 0 THEN INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) VALUES (s0, 'trip', p_job, 'ค่าเที่ยว ' || j.origin_province || ' → ' || j.dest_province, j.agreed_price - v_service - v_gather); END IF;
    IF v_gather > 0 THEN INSERT INTO logistics.settlement_line (settlement_id, kind, ref_id, label, amount) VALUES (s0, 'gather', p_job, 'ค่ารวบรวมสินค้า', v_gather); END IF;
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
END $function$;

SELECT 'พร้อมใช้: ค่ารวบรวมสินค้า' AS result, (SELECT count(*) FROM market.gather_rate) AS rates, COALESCE((SELECT percent FROM market.gather_rate WHERE active), 0) AS percent_now;
