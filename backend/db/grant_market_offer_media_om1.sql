-- หน้าร้านของสด: เวลาเปิดตู้ขาย · ราคาท้ายตู้ที่ต่อรองได้ · น้ำหนักรวมกล่องและน้ำหนักเนื้อ · แหล่งปลูก · ขนาดหรือเบอร์ · เกรดและสภาพ · รูปและคลิปสินค้า · ลูกค้าเสนอซื้อแล้วกันของทันทีเมื่อร้านตกลง
-- รันหลัง grant_media_storage.sql, grant_market_tail_mk4.sql และ grant_market_sourcing_sp2.sql · รันซ้ำได้ · ไม่แก้ข้อมูลเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('storage.media_object') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_media_storage.sql ก่อน'; END IF;
  IF to_regclass('market.tail') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_tail_mk4.sql ก่อน'; END IF;
  IF to_regclass('market.deal') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp2.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. เวลาเปิดตู้ขาย (แยกจากเวลาที่ตู้ถึง)
ALTER TABLE market.tail ADD COLUMN IF NOT EXISTS open_at timestamptz;
ALTER TABLE market.tail ADD COLUMN IF NOT EXISTS nego boolean NOT NULL DEFAULT true;                    -- ราคาท้ายตู้ต่อรองได้

-- ---------------------------------------------------------------- ข้อมูลของรอบนั้นที่ร้านแจ้ง: น้ำหนักต่อหน่วยขาย (รวมกล่อง และเฉพาะเนื้อ) แหล่งปลูก (ประเทศ เมือง) ขนาดหรือเบอร์ และสภาพ (เกรด A B C พร้อมคำอธิบาย)
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS gross_kg numeric(10,3);
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS net_kg numeric(10,3);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS gross_kg numeric(10,3);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS net_kg numeric(10,3);
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS grown_country text CHECK (char_length(grown_country) BETWEEN 2 AND 60);
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS grown_city text CHECK (char_length(grown_city) BETWEEN 2 AND 100);
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS size_no text CHECK (char_length(size_no) <= 60);
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS grade text CHECK (grade IN ('A', 'B', 'C'));
ALTER TABLE market.lot ADD COLUMN IF NOT EXISTS cond_note text CHECK (char_length(cond_note) <= 300);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS grown_country text CHECK (char_length(grown_country) BETWEEN 2 AND 60);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS grown_city text CHECK (char_length(grown_city) BETWEEN 2 AND 100);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS size_no text CHECK (char_length(size_no) <= 60);
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS grade text CHECK (grade IN ('A', 'B', 'C'));
ALTER TABLE market.tail_line ADD COLUMN IF NOT EXISTS cond_note text CHECK (char_length(cond_note) <= 300);
ALTER TABLE market.lot DROP CONSTRAINT IF EXISTS lot_weights;
ALTER TABLE market.lot ADD CONSTRAINT lot_weights CHECK (gross_kg > 0 AND net_kg > 0 AND net_kg <= gross_kg);
ALTER TABLE market.tail_line DROP CONSTRAINT IF EXISTS tail_line_weights;
ALTER TABLE market.tail_line ADD CONSTRAINT tail_line_weights CHECK (gross_kg > 0 AND net_kg > 0 AND net_kg <= gross_kg);

-- ---------------------------------------------------------------- 2. คลิป: ที่เก็บไฟล์สาธารณะรับวิดีโอไม่เกิน 25 MB (รูปคงเดิมไม่เกิน 5 MB)
ALTER TABLE storage.media_object DROP CONSTRAINT IF EXISTS media_object_content_type_check;
ALTER TABLE storage.media_object ADD CONSTRAINT media_object_content_type_check CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'));
ALTER TABLE storage.media_object DROP CONSTRAINT IF EXISTS media_object_byte_size_check;
ALTER TABLE storage.media_object ADD CONSTRAINT media_object_byte_size_check CHECK (byte_size > 0 AND byte_size <= CASE WHEN content_type LIKE 'video/%' THEN 26214400 ELSE 5242880 END);

CREATE TABLE IF NOT EXISTS market.product_media (
  media_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL REFERENCES market.product(product_id),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  kind        text NOT NULL CHECK (kind IN ('photo', 'clip')),
  url         text NOT NULL,
  seconds     smallint CHECK (seconds BETWEEN 1 AND 60),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  removed_at  timestamptz
);
CREATE INDEX IF NOT EXISTS product_media_live ON market.product_media (product_id, created_at DESC) WHERE removed_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON market.product_media TO agrolink_app;

-- ---------------------------------------------------------------- 3. ข้อเสนอซื้อ: วิธีรับของที่ผู้ซื้อเลือกไว้ (มีค่า = ตกลงแล้วเปิดคำสั่งซื้อและกันของให้ทันที)
ALTER TABLE market.deal ADD COLUMN IF NOT EXISTS ship jsonb;

SELECT 'พร้อมใช้: เวลาเปิดตู้ รูป คลิป และข้อเสนอซื้อ' AS result, (SELECT count(*) FROM market.product_media) AS media, (SELECT count(*) FROM market.deal WHERE ship IS NOT NULL) AS offers;
