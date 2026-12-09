-- สเปค มาตรฐานสินค้า และเงื่อนไขเพิ่มเติมของผู้ซื้อ ประกอบการตั้งตลาดประมูล (ต่อจาก grant_market_open_schedule.sql) — 2026-12-09
-- รันหลัง grant_market_open_schedule.sql · รันซ้ำได้
--   procurement.market_standard  คลังมาตรฐานสินค้า (มอก./มกษ./ประกาศกระทรวง/กฎหมาย) ที่ทีมงานดูแล + ไฟล์เอกสาร (PDF)
--                                ระบบแนบให้อัตโนมัติเมื่อสินค้าตรงกับรหัสสินค้า/กลุ่มสินค้า/หมวด RFQ + คำค้น
--   procurement.market_terms     เอกสารประกอบตลาด 1 ชุดต่อคำขอเปิดตลาด: สเปค (ค่าคุณภาพต่ำสุด/สูงสุด/วิธีทดสอบ) ·
--                                มาตรฐานที่ใช้ · เงื่อนไขเพิ่มเติมของผู้ซื้อ · ไฟล์แนบ — ผู้ซื้อแก้ได้จนทีมงานอนุมัติ ·
--                                ตอนตั้งตลาดบันทึกภาพนิ่งของมาตรฐาน (standards_snapshot) ให้ทุกฝ่ายเห็นชุดเดียวกัน
--   ส่งแนบอีเมลแจ้งเปิดตลาด (PDF ข้อกำหนด + ไฟล์มาตรฐาน + ไฟล์ผู้ซื้อ) และแสดงในพอร์ทัลผู้ซื้อ/ผู้ขาย
SET client_min_messages = warning;

CREATE TABLE IF NOT EXISTS procurement.market_standard (
  standard_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL CHECK (char_length(code) BETWEEN 2 AND 80),
  title           text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 300),
  issuer          text CHECK (issuer IS NULL OR char_length(issuer) <= 200),
  kind            text NOT NULL DEFAULT 'industrial' CHECK (kind IN ('industrial', 'agricultural', 'commercial', 'legal', 'other')),
  summary         text CHECK (summary IS NULL OR char_length(summary) <= 4000),
  url             text CHECK (url IS NULL OR (char_length(url) <= 1000 AND url ~ '^https://')),
  file_id         uuid REFERENCES storage.file_object(file_id),
  commodity_codes text[] NOT NULL DEFAULT '{}',
  domains         text[] NOT NULL DEFAULT '{}',
  rfq_categories  text[] NOT NULL DEFAULT '{}',
  keywords        text[] NOT NULL DEFAULT '{}',
  active          boolean NOT NULL DEFAULT true,
  created_by      text NOT NULL DEFAULT 'system',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS market_standard_code ON procurement.market_standard (lower(code));

CREATE TABLE IF NOT EXISTS procurement.market_terms (
  request_id          uuid PRIMARY KEY REFERENCES procurement.market_open_request(request_id),
  spec                jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(spec) = 'object'),
  conditions          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(conditions) = 'array'),
  standard_ids        uuid[] NOT NULL DEFAULT '{}',
  attachments         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attachments) = 'array'),
  standards_snapshot  jsonb,
  content_sha256      text,
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  finalized_at        timestamptz,
  finalized_by        text
);

GRANT SELECT, INSERT, UPDATE ON procurement.market_standard TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.market_terms TO agrolink_app;

-- คลังเริ่มต้น: กฎหมาย/มาตรฐานหลักที่ใช้กับสินค้าในตลาด (ทีมงานแก้ไข แนบไฟล์ฉบับล่าสุด หรือเพิ่ม มอก./มกษ. ได้ที่หน้า "อนุมัติเปิดตลาดประมูล")
INSERT INTO procurement.market_standard (code, title, issuer, kind, summary, url, domains, rfq_categories, keywords)
SELECT v.code, v.title, v.issuer, v.kind, v.summary, v.url, v.domains, v.cats, v.kw
  FROM (VALUES
    ('พ.ร.บ.ปุ๋ย พ.ศ. 2518', 'พระราชบัญญัติปุ๋ย พ.ศ. 2518 และที่แก้ไขเพิ่มเติม', 'กรมวิชาการเกษตร', 'legal',
     'ปุ๋ยเคมี ปุ๋ยอินทรีย์ และปุ๋ยชีวภาพที่ขายต้องขึ้นทะเบียนกับกรมวิชาการเกษตร ธาตุอาหารต้องตรงตามทะเบียนและฉลาก · ผู้ขายต้องมีใบอนุญาตขายปุ๋ย · ผู้ขายต้องแสดงเลขทะเบียนปุ๋ยของสินค้าที่เสนอ',
     'https://www.doa.go.th/', ARRAY['fertilizer'], ARRAY['input_product'], ARRAY['ปุ๋ย']),
    ('พ.ร.บ.ควบคุมคุณภาพอาหารสัตว์ พ.ศ. 2558', 'พระราชบัญญัติควบคุมคุณภาพอาหารสัตว์ พ.ศ. 2558 และประกาศที่ออกตามความ', 'กรมปศุสัตว์', 'legal',
     'อาหารสัตว์ควบคุมเฉพาะ (รวมวัตถุดิบอาหารสัตว์ที่ประกาศกำหนด) ต้องมีคุณภาพตามประกาศกระทรวงเกษตรและสหกรณ์ · ผู้ผลิต/ผู้ขายต้องได้รับอนุญาต · ห้ามขายอาหารสัตว์เสื่อมคุณภาพหรือปลอมปน',
     'https://www.dld.go.th/', ARRAY['feed'], ARRAY[]::text[], ARRAY[]::text[]),
    ('มาตรฐานสินค้าข้าว (กระทรวงพาณิชย์)', 'ประกาศกระทรวงพาณิชย์ เรื่อง มาตรฐานสินค้าข้าว (ฉบับที่มีผลบังคับใช้)', 'กรมการค้าต่างประเทศ กระทรวงพาณิชย์', 'commercial',
     'กำหนดชนิดข้าว ชั้นคุณภาพ ส่วนประกอบของข้าว (ข้าวเต็มเมล็ด ต้นข้าว ข้าวหัก) ความชื้น เมล็ดเสีย สิ่งเจือปน และวิธีตรวจสอบ — ใช้ประกอบการซื้อขายข้าวสารและการส่งออก',
     'https://www.dft.go.th/', ARRAY['rice'], ARRAY['produce'], ARRAY['ข้าว'])
  ) AS v(code, title, issuer, kind, summary, url, domains, cats, kw)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.market_standard s WHERE lower(s.code) = lower(v.code));

-- รายการสินค้าให้ผู้ซื้อเลือกตอนประกาศความต้องการซื้อ (RFQ) — ปุ๋ยสูตรต่าง ๆ แม่ปุ๋ย ปุ๋ยอินทรีย์ เมล็ดพันธุ์ สารเคมีเกษตร ฯลฯ
--   ผูกกับรหัสสินค้าตลาดข้าว/วัตถุดิบ/ปุ๋ย (commodity_code) เพื่อดึงแม่แบบสเปค + มาตรฐาน + หาผู้ขายที่มีสินค้า · เกรดปุ๋ย (npk_grade) ใช้จับคู่แค็ตตาล็อกผู้ขาย
CREATE TABLE IF NOT EXISTS procurement.rfq_product (
  product_code   text PRIMARY KEY CHECK (product_code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  group_code     text NOT NULL CHECK (group_code ~ '^[a-z_]{2,30}$'),
  group_name_th  text NOT NULL,
  name_th        text NOT NULL CHECK (char_length(name_th) BETWEEN 2 AND 150),
  rfq_category   text NOT NULL CHECK (rfq_category IN ('input_product', 'produce', 'processed_good', 'machinery_service', 'logistics_transport', 'other')),
  domain         text CHECK (domain IS NULL OR domain IN ('rice', 'feed', 'fertilizer', 'other')),
  default_unit   text,
  npk_grade      text CHECK (npk_grade IS NULL OR npk_grade ~ '^\d{1,2}-\d{1,2}-\d{1,2}$'),
  commodity_code text,
  keywords       text[] NOT NULL DEFAULT '{}',
  sort_order     integer NOT NULL DEFAULT 100,
  active         boolean NOT NULL DEFAULT true
);
GRANT SELECT ON procurement.rfq_product TO agrolink_app;
ALTER TABLE procurement.rfq ADD COLUMN IF NOT EXISTS product_code text REFERENCES procurement.rfq_product(product_code);

INSERT INTO procurement.rfq_product (product_code, group_code, group_name_th, name_th, rfq_category, domain, default_unit, npk_grade, commodity_code, keywords, sort_order)
SELECT v.* FROM (VALUES
  -- ปุ๋ยเคมีสูตรผสม
  ('F-15-15-15', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 15-15-15', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '15-15-15', 'FERT-15-15-15', ARRAY['ปุ๋ย'], 10),
  ('F-16-16-8', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 16-16-8', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '16-16-8', 'FERT-16-16-8', ARRAY['ปุ๋ย'], 11),
  ('F-16-20-0', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 16-20-0', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '16-20-0', 'FERT-16-20-0', ARRAY['ปุ๋ย'], 12),
  ('F-16-8-8', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 16-8-8', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '16-8-8', NULL, ARRAY['ปุ๋ย'], 13),
  ('F-13-13-21', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 13-13-21', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '13-13-21', 'FERT-13-13-21', ARRAY['ปุ๋ย'], 14),
  ('F-8-24-24', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 8-24-24', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '8-24-24', NULL, ARRAY['ปุ๋ย'], 15),
  ('F-20-8-20', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 20-8-20', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '20-8-20', NULL, ARRAY['ปุ๋ย'], 16),
  ('F-25-7-7', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 25-7-7', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '25-7-7', NULL, ARRAY['ปุ๋ย'], 17),
  ('F-12-24-12', 'fert_compound', 'ปุ๋ยเคมีสูตรผสม', 'ปุ๋ยเคมีสูตร 12-24-12', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '12-24-12', NULL, ARRAY['ปุ๋ย'], 18),
  -- แม่ปุ๋ย
  ('F-46-0-0', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'ปุ๋ยยูเรีย 46-0-0', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '46-0-0', 'FERT-46-0-0', ARRAY['ยูเรีย', 'ปุ๋ย'], 20),
  ('F-21-0-0', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'แอมโมเนียมซัลเฟต 21-0-0', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '21-0-0', 'FERT-21-0-0', ARRAY['แอมโมเนียมซัลเฟต', 'ปุ๋ย'], 21),
  ('F-18-46-0', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'ไดแอมโมเนียมฟอสเฟต (DAP) 18-46-0', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '18-46-0', 'FERT-18-46-0', ARRAY['ไดแอมโมเนียมฟอสเฟต', 'DAP', 'ปุ๋ย'], 22),
  ('F-11-52-0', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'โมโนแอมโมเนียมฟอสเฟต (MAP) 11-52-0', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '11-52-0', NULL, ARRAY['โมโนแอมโมเนียมฟอสเฟต', 'MAP', 'ปุ๋ย'], 23),
  ('F-0-46-0', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'ทริปเปิลซูเปอร์ฟอสเฟต 0-46-0', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '0-46-0', NULL, ARRAY['ซูเปอร์ฟอสเฟต', 'ปุ๋ย'], 24),
  ('F-0-0-60', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'โพแทสเซียมคลอไรด์ 0-0-60', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '0-0-60', 'FERT-0-0-60', ARRAY['โพแทสเซียมคลอไรด์', 'ปุ๋ย'], 25),
  ('F-0-0-50', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'โพแทสเซียมซัลเฟต 0-0-50', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', '0-0-50', NULL, ARRAY['โพแทสเซียมซัลเฟต', 'ปุ๋ย'], 26),
  ('F-13-0-46', 'fert_straight', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'โพแทสเซียมไนเตรต 13-0-46', 'input_product', 'fertilizer', 'กระสอบ 25 กก.', '13-0-46', NULL, ARRAY['โพแทสเซียมไนเตรต', 'ปุ๋ย'], 27),
  -- ปุ๋ยอินทรีย์และวัสดุปรับปรุงดิน
  ('F-ORGANIC', 'fert_organic', 'ปุ๋ยอินทรีย์และวัสดุปรับปรุงดิน', 'ปุ๋ยอินทรีย์', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', NULL, 'FERT-ORGANIC', ARRAY['ปุ๋ยอินทรีย์'], 30),
  ('F-ORGCHEM', 'fert_organic', 'ปุ๋ยอินทรีย์และวัสดุปรับปรุงดิน', 'ปุ๋ยอินทรีย์เคมี', 'input_product', 'fertilizer', 'กระสอบ 50 กก.', NULL, NULL, ARRAY['ปุ๋ยอินทรีย์เคมี', 'ปุ๋ย'], 31),
  ('F-BIO', 'fert_organic', 'ปุ๋ยอินทรีย์และวัสดุปรับปรุงดิน', 'ปุ๋ยชีวภาพ', 'input_product', 'fertilizer', 'ถุง', NULL, NULL, ARRAY['ปุ๋ยชีวภาพ'], 32),
  ('F-MANURE', 'fert_organic', 'ปุ๋ยอินทรีย์และวัสดุปรับปรุงดิน', 'ปุ๋ยคอก/มูลสัตว์', 'input_product', 'fertilizer', 'กระสอบ', NULL, NULL, ARRAY['มูล', 'ปุ๋ยคอก'], 33),
  ('S-LIME', 'fert_organic', 'ปุ๋ยอินทรีย์และวัสดุปรับปรุงดิน', 'โดโลไมท์/ปูนปรับปรุงดิน', 'input_product', NULL, 'กระสอบ 50 กก.', NULL, NULL, ARRAY['โดโลไมท์', 'ปูน'], 34),
  -- เมล็ดพันธุ์พืช
  ('SEED-RICE', 'seed', 'เมล็ดพันธุ์พืช', 'เมล็ดพันธุ์ข้าว', 'input_product', NULL, 'กระสอบ 25 กก.', NULL, NULL, ARRAY['เมล็ดพันธุ์ข้าว', 'พันธุ์ข้าว'], 40),
  ('SEED-CORN', 'seed', 'เมล็ดพันธุ์พืช', 'เมล็ดพันธุ์ข้าวโพดเลี้ยงสัตว์', 'input_product', NULL, 'ถุง 10 กก.', NULL, NULL, ARRAY['เมล็ดพันธุ์ข้าวโพด', 'ข้าวโพด'], 41),
  ('SEED-SOY', 'seed', 'เมล็ดพันธุ์พืช', 'เมล็ดพันธุ์ถั่วเหลือง', 'input_product', NULL, 'กก.', NULL, NULL, ARRAY['ถั่วเหลือง'], 42),
  ('SEED-MUNG', 'seed', 'เมล็ดพันธุ์พืช', 'เมล็ดพันธุ์ถั่วเขียว', 'input_product', NULL, 'กก.', NULL, NULL, ARRAY['ถั่วเขียว'], 43),
  ('SEED-VEG', 'seed', 'เมล็ดพันธุ์พืช', 'เมล็ดพันธุ์ผัก', 'input_product', NULL, 'ซอง', NULL, NULL, ARRAY['เมล็ดพันธุ์ผัก', 'ผัก'], 44),
  ('SEED-CASSAVA', 'seed', 'เมล็ดพันธุ์พืช', 'ท่อนพันธุ์มันสำปะหลัง', 'input_product', NULL, 'มัด', NULL, NULL, ARRAY['ท่อนพันธุ์', 'มันสำปะหลัง'], 45),
  ('SEED-CANE', 'seed', 'เมล็ดพันธุ์พืช', 'ท่อนพันธุ์อ้อย', 'input_product', NULL, 'ตัน', NULL, NULL, ARRAY['พันธุ์อ้อย', 'อ้อย'], 46),
  -- สารเคมีเกษตรและชีวภัณฑ์
  ('CHEM-HERB', 'agchem', 'สารเคมีเกษตรและชีวภัณฑ์', 'สารกำจัดวัชพืช', 'input_product', NULL, 'ลิตร', NULL, NULL, ARRAY['กำจัดวัชพืช', 'ยาฆ่าหญ้า'], 50),
  ('CHEM-INSECT', 'agchem', 'สารเคมีเกษตรและชีวภัณฑ์', 'สารกำจัดแมลง', 'input_product', NULL, 'ลิตร', NULL, NULL, ARRAY['กำจัดแมลง', 'ยาฆ่าแมลง'], 51),
  ('CHEM-FUNG', 'agchem', 'สารเคมีเกษตรและชีวภัณฑ์', 'สารป้องกันกำจัดโรคพืช (เชื้อรา)', 'input_product', NULL, 'ลิตร', NULL, NULL, ARRAY['เชื้อรา', 'โรคพืช'], 52),
  ('CHEM-HORMONE', 'agchem', 'สารเคมีเกษตรและชีวภัณฑ์', 'ฮอร์โมนและธาตุอาหารเสริม', 'input_product', NULL, 'ลิตร', NULL, NULL, ARRAY['ฮอร์โมน', 'ธาตุอาหารเสริม'], 53),
  ('CHEM-BIO', 'agchem', 'สารเคมีเกษตรและชีวภัณฑ์', 'ชีวภัณฑ์ (ไตรโคเดอร์มา บิวเวอเรีย ฯลฯ)', 'input_product', NULL, 'กก.', NULL, NULL, ARRAY['ไตรโคเดอร์มา', 'บิวเวอเรีย', 'ชีวภัณฑ์'], 54),
  -- อาหารสัตว์และวัตถุดิบ
  ('FEED-READY', 'feed', 'อาหารสัตว์และวัตถุดิบ', 'อาหารสัตว์สำเร็จรูป', 'input_product', 'feed', 'กระสอบ 30 กก.', NULL, NULL, ARRAY['อาหารสัตว์'], 60),
  ('FEED-CORN', 'feed', 'อาหารสัตว์และวัตถุดิบ', 'ข้าวโพดเลี้ยงสัตว์', 'input_product', 'feed', 'ตัน', NULL, 'FEED-CORN', ARRAY['ข้าวโพดเลี้ยงสัตว์'], 61),
  ('FEED-SBM', 'feed', 'อาหารสัตว์และวัตถุดิบ', 'กากถั่วเหลือง', 'input_product', 'feed', 'ตัน', NULL, 'FEED-SBM', ARRAY['กากถั่วเหลือง'], 62),
  ('FEED-RICEBRAN', 'feed', 'อาหารสัตว์และวัตถุดิบ', 'รำข้าว', 'input_product', 'feed', 'ตัน', NULL, 'FEED-RICEBRAN', ARRAY['รำข้าว'], 63),
  -- วัสดุและอุปกรณ์
  ('EQ-BAG', 'equipment', 'วัสดุและอุปกรณ์การเกษตร', 'กระสอบ/บรรจุภัณฑ์', 'input_product', NULL, 'ใบ', NULL, NULL, ARRAY['กระสอบ', 'บรรจุภัณฑ์'], 70),
  ('EQ-IRRIG', 'equipment', 'วัสดุและอุปกรณ์การเกษตร', 'อุปกรณ์ระบบน้ำ (ท่อ สปริงเกอร์ น้ำหยด)', 'input_product', NULL, 'ชุด', NULL, NULL, ARRAY['ระบบน้ำ', 'สปริงเกอร์', 'น้ำหยด'], 71),
  ('EQ-PARTS', 'equipment', 'วัสดุและอุปกรณ์การเกษตร', 'อะไหล่เครื่องจักรกลเกษตร', 'input_product', NULL, 'ชิ้น', NULL, NULL, ARRAY['อะไหล่'], 72),
  ('SVC-MACHINERY', 'service', 'บริการ', 'บริการเครื่องจักรกลเกษตร', 'machinery_service', NULL, 'ไร่', NULL, NULL, ARRAY['รถไถ', 'รถเกี่ยว', 'โดรน'], 80),
  ('SVC-TRANSPORT', 'service', 'บริการ', 'บริการขนส่ง', 'logistics_transport', NULL, 'เที่ยว', NULL, NULL, ARRAY['ขนส่ง'], 81)
) AS v(product_code, group_code, group_name_th, name_th, rfq_category, domain, default_unit, npk_grade, commodity_code, keywords, sort_order)
ON CONFLICT (product_code) DO NOTHING;
