-- เรียกรถไถและเครื่องจักรจากมือถือ: ผูกแปลง จำนวนงาน ยอดประมาณ ตำแหน่งแปลง และเบอร์เจ้าของรถ + AI คัดรถมาให้พิจารณา (เริ่มปิด)
-- รันหลัง grant_coop_machinery_t2.sql · รันซ้ำได้ · เพิ่มคอลัมน์อย่างเดียว คำขอจองเดิมไม่เปลี่ยน
SET client_min_messages = warning;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'marketplace' AND table_name = 'machinery_booking' AND column_name = 'completed_amount') THEN
    RAISE EXCEPTION 'ต้องรัน grant_coop_machinery_t2.sql ก่อน'; END IF;
  IF to_regclass('market.ai_setting') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_ai_mk11.sql ก่อน'; END IF;
END $$;

ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS unit_id uuid REFERENCES registry.production_unit(unit_id);              -- แปลงที่ลงทะเบียนไว้ (ถ้าเลือก)
ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS quantity numeric(12,2) CHECK (quantity > 0);                             -- จำนวนตามหน่วยราคา เช่น ไร่
ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS est_total numeric(18,2) CHECK (est_total >= 0);                          -- ราคาต่อหน่วย x จำนวน ณ ตอนเรียก (ยอดจริงดู completed_amount)
ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS place_lat numeric(9,6) CHECK (place_lat BETWEEN 5 AND 21);
ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS place_lng numeric(9,6) CHECK (place_lng BETWEEN 97 AND 106);
ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS place_note text CHECK (char_length(place_note) <= 300);                  -- จุดสังเกต/ทางเข้า
ALTER TABLE marketplace.machinery_booking ADD COLUMN IF NOT EXISTS provider_phone text CHECK (provider_phone ~ '^\+?[0-9]{9,12}$');         -- เบอร์ที่เจ้าของรถให้ไว้ตอนรับงาน
ALTER TABLE partner.vendor_profile ADD COLUMN IF NOT EXISTS farmer_phone text CHECK (farmer_phone ~ '^\+?[0-9]{9,12}$');                    -- เบอร์ล่าสุดที่ใช้ (เติมให้งานถัดไป)

-- ---------------------------------------------------------------- AI คัดรถ: เริ่มปิด ทีมงานเปิดเองพร้อมเพดานค่าใช้จ่ายต่อเดือน
ALTER TABLE procurement.machinery_fee_setting ADD COLUMN IF NOT EXISTS ai_open boolean NOT NULL DEFAULT false;
ALTER TABLE procurement.machinery_fee_setting ADD COLUMN IF NOT EXISTS ai_daily smallint NOT NULL DEFAULT 10 CHECK (ai_daily BETWEEN 1 AND 100);                 -- ครั้งต่อเกษตรกรต่อวัน
ALTER TABLE procurement.machinery_fee_setting ADD COLUMN IF NOT EXISTS ai_budget_usd numeric(8,2) NOT NULL DEFAULT 5 CHECK (ai_budget_usd BETWEEN 0 AND 1000);  -- ทั้งระบบต่อเดือน
CREATE TABLE IF NOT EXISTS marketplace.machinery_pick (
  pick_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farmer_id   uuid NOT NULL REFERENCES identity.farmer(farmer_id) ON DELETE CASCADE,
  service_key text NOT NULL,
  asked_ai    boolean NOT NULL,                      -- เรียกค่าย AI หรือไม่
  by_ai       boolean NOT NULL DEFAULT false,        -- ผลที่แสดงมาจาก AI จริง
  listing_ids uuid[] NOT NULL DEFAULT '{}',          -- รายที่แสดงตามลำดับ
  booking_id  uuid REFERENCES marketplace.machinery_booking(booking_id) ON DELETE SET NULL,
  tokens_in   integer NOT NULL DEFAULT 0, tokens_out integer NOT NULL DEFAULT 0, cost_usd numeric(12,6) NOT NULL DEFAULT 0,
  error       text CHECK (char_length(error) <= 60),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS machinery_pick_farmer ON marketplace.machinery_pick (farmer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS machinery_pick_month ON marketplace.machinery_pick (created_at);
GRANT SELECT, INSERT, UPDATE ON marketplace.machinery_pick TO agrolink_app;

SELECT 'พร้อมใช้: เรียกรถไถจากมือถือ' AS result, count(*) AS bookings_kept, (SELECT ai_open FROM procurement.machinery_fee_setting WHERE id = 1) AS ai_on FROM marketplace.machinery_booking;
