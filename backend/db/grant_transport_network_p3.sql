-- ============================================================
-- AgroLink Transport Network ระยะ 1 ส่วนที่ 3 — ค่าธรรมเนียมที่ผู้ขนส่งชำระให้ AgroLink — 2026-12
--   1. ยอดค่าธรรมเนียมขนส่ง (procurement.transport_fee_charge เดิมของประมูลรวมออเดอร์) ขยายให้ครอบคลุมงานเรียกรถ (transport_job):
--      ส่งถึงปลายทาง → เกิดยอด = ค่าธรรมเนียมที่ล็อกไว้ตอนได้งาน · ครบกำหนดตามวันชำระเดิม (seller_fee_config.due_days)
--   2. ตั้งค่าการชำระ (ทีมงาน): พร้อมเพย์ของ AgroLink (เลขผู้เสียภาษี 13 หลัก หรือเบอร์มือถือ) สำหรับ QR ในใบแจ้งยอดรายเดือน
--      · ผ่อนผันหลังครบกำหนดกี่วัน · ระงับการรับงานใหม่เมื่อค้างชำระเกินกำหนดหรือไม่
--   3. procurement.transport_fee_overdue(org) = ยอดค้างชำระที่เกินกำหนด + วันผ่อนผัน (0 = ไม่ค้าง)
--      ผู้ขนส่งที่ค้างเกินกำหนดรับงานใหม่/เสนอราคาไม่ได้ (งานเรียกรถ + ประมูลรวมออเดอร์) — งานที่ได้รับแล้วทำต่อได้
-- รันหลัง grant_transport_network_p2.sql · รันซ้ำได้
-- ============================================================

ALTER TABLE procurement.transport_fee_charge ALTER COLUMN booking_id DROP NOT NULL;
ALTER TABLE procurement.transport_fee_charge ALTER COLUMN group_buy_id DROP NOT NULL;
ALTER TABLE procurement.transport_fee_charge ADD COLUMN IF NOT EXISTS job_id uuid REFERENCES procurement.transport_job(job_id);
CREATE UNIQUE INDEX IF NOT EXISTS transport_fee_charge_job_once ON procurement.transport_fee_charge (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS transport_fee_charge_carrier_due ON procurement.transport_fee_charge (carrier_org_id, status, due_date);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transport_fee_charge_source') THEN
    ALTER TABLE procurement.transport_fee_charge ADD CONSTRAINT transport_fee_charge_source CHECK (
      (job_id IS NULL AND booking_id IS NOT NULL AND group_buy_id IS NOT NULL)
      OR (job_id IS NOT NULL AND booking_id IS NULL));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS procurement.transport_fee_config (
  id                 boolean PRIMARY KEY DEFAULT true CHECK (id),
  promptpay_id       text CHECK (promptpay_id IS NULL OR promptpay_id ~ '^(0[0-9]{9}|[0-9]{13})$'),
  promptpay_name     text CHECK (promptpay_name IS NULL OR char_length(promptpay_name) <= 200),
  overdue_grace_days integer NOT NULL DEFAULT 7 CHECK (overdue_grace_days BETWEEN 0 AND 90),
  block_on_overdue   boolean NOT NULL DEFAULT true,
  updated_by         text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO procurement.transport_fee_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- งานเรียกรถส่งถึงปลายทาง → ยอดค่าธรรมเนียมของผู้ขนส่ง
CREATE OR REPLACE FUNCTION procurement.trg_transport_job_fee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = procurement, public AS $$
DECLARE
  v_days integer;
BEGIN
  IF NEW.status IS DISTINCT FROM 'delivered' OR OLD.status = 'delivered' OR NEW.carrier_org_id IS NULL
     OR COALESCE(NEW.fee_amount, 0) <= 0 OR COALESCE(NEW.agreed_price, 0) <= 0 THEN
    RETURN NEW;
  END IF;
  SELECT due_days INTO v_days FROM procurement.seller_fee_config WHERE id;
  INSERT INTO procurement.transport_fee_charge
    (charge_no, job_id, carrier_org_id, base_amount, fee_percent, fee_amount, due_date)
  VALUES ('TF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-'
            || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
          NEW.job_id, NEW.carrier_org_id, NEW.agreed_price, GREATEST(NEW.fee_percent, 0.01), NEW.fee_amount,
          (now() AT TIME ZONE 'Asia/Bangkok')::date + COALESCE(v_days, 15))
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS transport_job_fee ON procurement.transport_job;
CREATE TRIGGER transport_job_fee AFTER UPDATE OF status ON procurement.transport_job
  FOR EACH ROW EXECUTE FUNCTION procurement.trg_transport_job_fee();

-- ยอดค้างชำระที่เกินกำหนด + วันผ่อนผัน (ใช้ระงับงานใหม่)
CREATE OR REPLACE FUNCTION procurement.transport_fee_overdue(p_org_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT COALESCE(sum(c.fee_amount), 0)
    FROM procurement.transport_fee_charge c, procurement.transport_fee_config f
   WHERE f.id AND c.carrier_org_id = p_org_id AND c.status = 'due'
     AND c.due_date + f.overdue_grace_days < (now() AT TIME ZONE 'Asia/Bangkok')::date;
$$;
CREATE OR REPLACE FUNCTION procurement.transport_fee_blocked(p_org_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT COALESCE((SELECT block_on_overdue FROM procurement.transport_fee_config WHERE id), true)
         AND procurement.transport_fee_overdue(p_org_id) > 0;
$$;

GRANT SELECT, INSERT, UPDATE ON procurement.transport_fee_config TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.transport_fee_overdue(uuid) TO agrolink_app;
GRANT EXECUTE ON FUNCTION procurement.transport_fee_blocked(uuid) TO agrolink_app;
