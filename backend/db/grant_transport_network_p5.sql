-- ============================================================
-- AgroLink Transport Network ระยะ 1 ส่วนที่ 5 — ตัวเลือกการจัดส่งตอนสั่งซื้อสินค้า — 2026-12
--   ใช้กับคำสั่งซื้อในตลาดสินค้า (marketplace.product_order) ทั้งเกษตรกรซื้อจากผู้จำหน่ายปัจจัยการผลิต
--   และผู้ซื้อ (ร้านอาหาร ตลาด โรงงาน) ซื้อจากสหกรณ์
--   1. ผู้ซื้อเลือกตอนสั่งซื้อ: รับเอง · ผู้ขายจัดส่ง (ค่าส่งรวมในยอดที่จ่ายผู้ขาย) · เรียกรถเอง (จ่ายค่าส่งให้ผู้ขนส่งตรง)
--      ปักหมุดที่อยู่จัดส่ง → ระบบประเมินค่าขนส่งจากจุดรับสินค้าของผู้ขาย (ระยะทางถนน + ตารางราคา)
--   2. ผู้ขายตั้ง "จุดรับสินค้า" ของร้าน/สหกรณ์ไว้ครั้งเดียว (ต้นทางของงานเรียกรถ)
--   3. ผู้ขายจัดส่ง: ผู้ขายระบุค่าส่งก่อนยืนยันคำสั่งซื้อ → เรียกรถจากคำสั่งซื้อ (ผู้ขายเป็นผู้เรียกรถและจ่ายค่าขนส่ง)
--      เรียกรถเอง: ผู้ซื้อเรียกรถจากคำสั่งซื้อที่ยืนยันแล้ว (ต้นทาง = จุดรับสินค้าของผู้ขาย) และจ่ายค่าขนส่งเอง
--   4. งานเรียกรถผูกกับคำสั่งซื้อ (source_type 'marketplace' + source_ref) — 1 งานที่ยังไม่ยกเลิกต่อคำสั่งซื้อ · ผู้ซื้อเห็นลิงก์ติดตามรถ
-- รันหลัง grant_transport_network_p4.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS marketplace.seller_pickup_point (
  org_id         uuid PRIMARY KEY REFERENCES identity.organization(org_id) ON DELETE CASCADE,
  name           text CHECK (name IS NULL OR char_length(name) <= 150),
  address        text NOT NULL CHECK (char_length(address) BETWEEN 2 AND 500),
  province       text NOT NULL CHECK (char_length(province) BETWEEN 2 AND 100),
  lat            numeric(9,6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng            numeric(9,6) NOT NULL CHECK (lng BETWEEN -180 AND 180),
  contact_name   text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_phone  text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON marketplace.seller_pickup_point TO agrolink_app;

ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'pickup';
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_name text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_address text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_province text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_lat numeric(9,6);
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_lng numeric(9,6);
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_contact_name text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_contact_phone text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS delivery_note text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS est_freight numeric(12,2);
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS est_distance_km numeric(9,2);
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS est_vehicle_class text;
ALTER TABLE marketplace.product_order ADD COLUMN IF NOT EXISTS shipping_fee numeric(12,2);

DO $$ BEGIN
  ALTER TABLE marketplace.product_order ADD CONSTRAINT product_order_delivery_mode
    CHECK (delivery_mode IN ('pickup', 'seller_delivers', 'buyer_arranges'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE marketplace.product_order ADD CONSTRAINT product_order_delivery_address
    CHECK (delivery_mode = 'pickup' OR (delivery_address IS NOT NULL AND delivery_province IS NOT NULL AND delivery_lat IS NOT NULL
           AND delivery_lng IS NOT NULL AND delivery_contact_name IS NOT NULL AND delivery_contact_phone IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE marketplace.product_order ADD CONSTRAINT product_order_shipping_fee
    CHECK (shipping_fee IS NULL OR (shipping_fee >= 0 AND delivery_mode = 'seller_delivers'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- งานเรียกรถที่มาจากคำสั่งซื้อ: ใช้ source_type = 'marketplace' + source_ref = order_id (คอลัมน์เดิมจาก grant_transport_network_p2.sql)
DO $$ BEGIN
  ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_marketplace_ref
    CHECK (source_type <> 'marketplace' OR source_ref IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS transport_job_marketplace_active ON procurement.transport_job (source_ref)
  WHERE source_type = 'marketplace' AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS transport_job_marketplace_ref ON procurement.transport_job (source_ref) WHERE source_type = 'marketplace';
