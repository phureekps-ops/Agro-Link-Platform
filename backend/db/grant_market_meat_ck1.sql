-- แผงเนื้อสัตว์: โรงเชือดของรอบนั้น (วันเชือดใช้ช่องวันผลิตของล็อตเดิม) และหน่วยขาย "ตัว" ของหมวดไก่สด
-- รันหลัง grant_market_offer_media_om1.sql · รันซ้ำได้ · ไม่แก้ข้อมูลที่ร้านกรอก ล็อต ราคา หรือคำสั่งซื้อเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'lot' AND column_name = 'cond_note') THEN RAISE EXCEPTION 'ต้องรัน grant_market_offer_media_om1.sql ก่อน'; END IF;
  IF NOT EXISTS (SELECT 1 FROM market.category WHERE category_code = 'fresh_chicken') THEN RAISE EXCEPTION 'ต้องรัน grant_market_fresh_mk3.sql ก่อน'; END IF;
END $$;

BEGIN;
-- ---------------------------------------------------------------- 1. โรงเชือด
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS made_at text CHECK (char_length(made_at) BETWEEN 2 AND 120);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS made_at text CHECK (char_length(made_at) BETWEEN 2 AND 120);

-- ---------------------------------------------------------------- 2. ไก่สดขายเป็นตัวได้: แบบฟอร์มรุ่นใหม่ที่เหมือนรุ่นที่ใช้อยู่ทุกช่อง เพิ่มหน่วย "ตัว" อย่างเดียว
DO $$
DECLARE s market.category_schema%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('market.category_schema:fresh_chicken', 0));
  SELECT * INTO s FROM market.category_schema WHERE category_code = 'fresh_chicken' AND status = 'published';
  IF NOT FOUND OR 'ตัว' = ANY(s.units) OR cardinality(s.units) >= 20 THEN RETURN; END IF;
  UPDATE market.category_schema SET status = 'retired', retired_at = now() WHERE schema_id = s.schema_id;
  INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
    SELECT 'fresh_chicken', (SELECT max(revision) + 1 FROM market.category_schema WHERE category_code = 'fresh_chicken'), s.fields, s.units || ARRAY['ตัว'], s.track_lots, s.track_expiry, 'published', 'เพิ่มหน่วยขาย ตัว', 'migration', now();
  -- สินค้าไก่ย้ายไปใช้รุ่นใหม่ เพราะช่องข้อมูลเหมือนกันทุกช่อง ร้านจึงไม่ต้องกรอกซ้ำ
  UPDATE market.product p SET schema_id = n.schema_id FROM market.category_schema n WHERE p.schema_id = s.schema_id AND n.category_code = 'fresh_chicken' AND n.status = 'published';
END $$;
COMMIT;

SELECT 'พร้อมใช้: โรงเชือด วันเชือด และหน่วยตัว' AS result, (SELECT units FROM market.category_schema WHERE category_code = 'fresh_chicken' AND status = 'published') AS chicken_units;
