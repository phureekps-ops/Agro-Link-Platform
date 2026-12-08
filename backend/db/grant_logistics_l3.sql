-- ============================================================
-- ระบบขนส่งกลาง L3 — ชำระค่าขนส่งในระบบ (ราคาส่งถึง: ผู้ขนส่งออกใบแจ้งหนี้ให้ผู้ขาย) · ค่ารอลงสินค้า (detention) · จับคู่เที่ยวกลับ (backhaul) — 2026-12
--   1. ราคาส่งถึง (ผู้ขายเป็นผู้จ่ายค่าขนส่ง): ผู้ขนส่งที่ได้งานออกใบแจ้งหนี้ค่าขนส่งให้ผู้ขาย จากเที่ยวที่ถึงปลายทางและผูกการส่งมอบแล้ว
--      (ปริมาณตามการส่งมอบของเที่ยวนั้น · ไม่ขึ้นกับผลตรวจรับคุณภาพของผู้ซื้อ เพราะขนส่งเสร็จแล้ว) → ผู้ขายบันทึกจ่าย → ผู้ขนส่งยืนยันรับเงิน
--      ราคาหน้าคลัง: ใช้ใบแจ้งหนี้ค่าขนส่งเดิม (ผู้ขนส่งออกให้ผู้ซื้อ จากเที่ยวที่ผู้ซื้อรับแล้ว)
--   2. ค่ารอลงสินค้า: ผู้จ่ายค่าขนส่งกำหนดตอนเปิดคำสั่งขนส่ง (ฟรีกี่นาที · บาท/ชั่วโมงหลังจากนั้น)
--      คิดจากคิวลงสินค้า L2: เวลาลงเสร็จ − max(เวลารถเข้า, เวลาเริ่มคิว) เกินเวลาฟรี (ปัดขึ้นทีละครึ่งชั่วโมง) → บวกในใบแจ้งหนี้ค่าขนส่งอัตโนมัติ
--   3. เที่ยวกลับ: จับคู่งานขนส่งที่เปิดรับข้อเสนอ กับรถที่ว่างที่ปลายทางของเที่ยวเดิม (จังหวัดเดียวกัน/ภาคเดียวกัน) หรือรถเที่ยวเปล่าที่ประกาศไว้
--      ผู้จ่ายเห็นว่าผู้ขนส่งรายใดมีรถเที่ยวกลับผ่านต้นทาง (แนะนำให้เชิญ · ป้ายในตารางข้อเสนอ)
-- รันหลัง grant_logistics_l2.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;

-- 1. เงื่อนไขค่ารอลงสินค้าต่อคำสั่งขนส่ง (0 บาท/ชั่วโมง = ไม่คิด)
ALTER TABLE procurement.transport_order
  ADD COLUMN IF NOT EXISTS detention_free_minutes integer NOT NULL DEFAULT 120 CHECK (detention_free_minutes BETWEEN 0 AND 1440),
  ADD COLUMN IF NOT EXISTS detention_per_hour numeric(12,2) NOT NULL DEFAULT 0 CHECK (detention_per_hour BETWEEN 0 AND 100000);

-- 2. ใบแจ้งหนี้: อ้างคำสั่งขนส่ง · ค่าใช้จ่ายเพิ่ม (ค่ารอลงสินค้า)
ALTER TABLE procurement.rice_invoice
  ADD COLUMN IF NOT EXISTS transport_order_id uuid REFERENCES procurement.transport_order(order_id),
  ADD COLUMN IF NOT EXISTS surcharge_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (surcharge_amount >= 0),
  ADD COLUMN IF NOT EXISTS surcharge_note text CHECK (surcharge_note IS NULL OR char_length(surcharge_note) <= 500);
ALTER TABLE procurement.rice_invoice DROP CONSTRAINT IF EXISTS rice_invoice_amounts;
ALTER TABLE procurement.rice_invoice ADD CONSTRAINT rice_invoice_amounts CHECK (net_amount = gross_amount + surcharge_amount - deduction_amount);
CREATE INDEX IF NOT EXISTS rice_invoice_transport_order ON procurement.rice_invoice (transport_order_id) WHERE transport_order_id IS NOT NULL;

ALTER TABLE procurement.rice_invoice_delivery
  ADD COLUMN IF NOT EXISTS detention_minutes integer CHECK (detention_minutes IS NULL OR detention_minutes >= 0),
  ADD COLUMN IF NOT EXISTS detention_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (detention_amount >= 0);

-- 3. ชื่อจังหวัดมาตรฐาน (ตัด "จ." / "จังหวัด" · กรุงเทพฯ) สำหรับจับคู่เที่ยวกลับ
CREATE OR REPLACE FUNCTION procurement.norm_province(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN x IN ('กรุงเทพฯ', 'กทม', 'กทม.', 'กรุงเทพ') THEN 'กรุงเทพมหานคร' ELSE x END
    FROM (SELECT regexp_replace(btrim(COALESCE(p, '')), '^(จังหวัด|จ\.)\s*', '') AS x) s
$$;
GRANT EXECUTE ON FUNCTION procurement.norm_province(text) TO agrolink_app;
CREATE INDEX IF NOT EXISTS transport_order_open_origin ON procurement.transport_order (procurement.norm_province(origin_province)) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS transport_trip_free ON procurement.transport_trip (status, planned_date) WHERE status IN ('assigned', 'in_transit', 'arrived');
