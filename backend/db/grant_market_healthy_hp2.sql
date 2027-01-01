-- ตลาดสดอำเภอและสินค้าเพื่อสุขภาพ รอบ 2 (District Fresh Market & Healthy Local Products SDS v1.0)
-- อัตราค่าธรรมเนียมขายและค่าบริหารขนส่งเฉพาะตลาดสดอำเภอ (ส่วนกลางปรับเอง) และกติกาส่งของเย็น
-- รันหลัง grant_market_healthy_hp1.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แทนที่ฟังก์ชันเดิม
--   ไม่ใส่อัตราตั้งต้น: ยังไม่ตั้ง = ใช้อัตราตามหมวดสินค้าและอัตราตามบริการขนส่งเดิมทุกอย่าง
--   อัตราเพิ่มแถวใหม่ทุกครั้งที่แก้ แก้หรือลบแถวเดิมไม่ได้ · คำสั่งซื้อและงานขนส่งเก็บรหัสแถวที่ใช้
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.healthy_area') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_healthy_hp1.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS market.district_fee (
  fee_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version        bigint GENERATED ALWAYS AS IDENTITY,                                     -- เลขรุ่นของนโยบาย
  kind           text NOT NULL CONSTRAINT district_fee_kind CHECK (kind IN ('sale', 'freight')),   -- ขาย: คิดจากค่าสินค้า ร้านจ่าย · ขนส่ง: คิดจากค่าขนส่ง เจ้าของรถจ่าย
  district       text CONSTRAINT district_fee_district CHECK (district ~ '^TH-[0-9]{2}-[0-9]{2}$'),   -- NULL = ทุกอำเภอที่เปิดตลาด
  fee_percent    numeric(5,2) CONSTRAINT district_fee_percent CHECK (fee_percent BETWEEN 0 AND 20),   -- NULL = เลิกใช้อัตราเฉพาะ กลับไปใช้ของเดิม
  note           text CHECK (char_length(note) <= 300),
  effective_from timestamptz NOT NULL DEFAULT now(),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS district_fee_now ON market.district_fee (kind, district, version DESC);
DROP TRIGGER IF EXISTS district_fee_frozen ON market.district_fee;
CREATE TRIGGER district_fee_frozen BEFORE UPDATE OR DELETE ON market.district_fee FOR EACH ROW EXECUTE FUNCTION market.append_only();

ALTER TABLE market.quote_line ADD COLUMN IF NOT EXISTS district_fee_id uuid REFERENCES market.district_fee(fee_id);
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS district_fee_id uuid REFERENCES market.district_fee(fee_id);
-- ของแช่เย็นและแช่แข็งไปกับกล่องเก็บความเย็นของร้านแทนรถห้องเย็นได้ (ค่าเริ่มต้น = ได้ · แอดมินปิดได้)
-- ไฟล์รุ่นแรกเริ่มที่ไม่อนุญาต: ใครรันรุ่นแรกไปแล้ว รันไฟล์นี้ซ้ำจะเปลี่ยนเป็นอนุญาตครั้งเดียว หลังจากนั้นรันซ้ำไม่ทับค่าที่แอดมินตั้ง
ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS district_box_ok boolean NOT NULL DEFAULT true;
DO $$ BEGIN
  IF (SELECT column_default FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'setting' AND column_name = 'district_box_ok') = 'false' THEN
    ALTER TABLE market.setting ALTER COLUMN district_box_ok SET DEFAULT true;
    UPDATE market.setting SET district_box_ok = true;
  END IF;
END $$;
GRANT SELECT, INSERT ON market.district_fee TO agrolink_app;
GRANT UPDATE (district_fee_id) ON market.quote_line, market.sale_line TO agrolink_app;
COMMIT;

SELECT 'พร้อมใช้: ตลาดสดอำเภอ รอบ 2 (อัตราเฉพาะอำเภอ)' AS result, (SELECT count(*) FROM market.district_fee) AS rates_set, (SELECT district_box_ok FROM market.setting WHERE id = 1) AS box_ok;
