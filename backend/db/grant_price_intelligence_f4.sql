-- ============================================================
-- ระบบจัดซื้อ F4 — ข้อมูลราคาตลาด (Price Intelligence) + Control Tower รายสินค้า — 2026-12
--   ราคาส่วนใหญ่คำนวณจากธุรกรรมในระบบ (ไม่ต้องกรอกเพิ่ม):
--     ราคาซื้อขายสำเร็จ (ผลจัดสรรที่ผู้ขายยืนยัน — ราคาส่งถึงเทียบเท่า = ราคาหน้าคลัง + ค่าขนส่งที่ตกลง · ราคาสุทธิหลังหักคุณภาพจาก F3)
--     ราคาเสนอขาย (ข้อเสนอของรอบที่ปิดรับแล้วเท่านั้น — ไม่เปิดเผยระหว่างประมูล) · ราคาเป้าหมายของผู้ซื้อ · ราคาชี้นำของสินค้าพร้อมขาย · ค่าขนส่ง
--   สมาชิกที่ผ่าน KYB เห็นเฉพาะค่าสรุป และต้องมีแหล่งข้อมูลอย่างน้อย 3 องค์กร (ซื้อขายสำเร็จ: ผู้ขาย ≥ 3 และผู้ซื้อ ≥ 3) — ไม่เปิดเผยราคารายองค์กร
--   ตารางนี้: ราคาอ้างอิงที่ทีมงานบันทึกจากแหล่งภายนอก (ราคานำเข้า ราคาตลาด ราคาหน้าแหล่งผลิต ฯลฯ) พร้อมแหล่งที่มา
-- รันหลัง grant_framework_agreement_p3.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS procurement.price_reference (
  ref_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  commodity_id    uuid NOT NULL REFERENCES procurement.commodity(commodity_id),
  grade           text CHECK (grade IS NULL OR char_length(grade) <= 80),
  province        text CHECK (province IS NULL OR char_length(province) BETWEEN 2 AND 100),
  price_type      text NOT NULL CHECK (price_type IN ('import', 'market', 'farm_gate', 'factory', 'export', 'other')),
  delivery_terms  text NOT NULL CHECK (delivery_terms IN ('delivered', 'ex_source', 'cif', 'fob')),
  unit_price      numeric(18,2) NOT NULL CHECK (unit_price > 0),          -- บาท/ตัน (แปลงจากสกุลเงินต้นทางแล้ว)
  original_currency text CHECK (original_currency IS NULL OR original_currency ~ '^[A-Z]{3}$'),
  original_price  numeric(18,4) CHECK (original_price IS NULL OR original_price > 0),
  original_unit   text CHECK (original_unit IS NULL OR char_length(original_unit) <= 40),
  price_date      date NOT NULL,
  source          text NOT NULL CHECK (char_length(source) BETWEEN 2 AND 300),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT price_reference_original CHECK ((original_currency IS NULL) = (original_price IS NULL))
);
CREATE INDEX IF NOT EXISTS price_reference_commodity ON procurement.price_reference (commodity_id, price_date DESC) WHERE status = 'active';

-- ดัชนีช่วยค้นราคาตามสินค้า/ช่วงเวลา
CREATE INDEX IF NOT EXISTS sourcing_round_commodity_created ON procurement.sourcing_round (commodity_id, created_at);
CREATE INDEX IF NOT EXISTS supply_listing_price ON procurement.supply_listing (commodity_id, updated_at) WHERE price_indication IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON procurement.price_reference TO agrolink_app;
