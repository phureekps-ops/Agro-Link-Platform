-- ชนิดข้าวสารที่ตลาดซื้อขาย สำหรับ "ราคารับซื้อข้าวประจำวัน" ของพอร์ทัลผู้รับซื้อผลผลิตการเกษตร + มาตรฐานสินค้าข้าวส่งออกตามประกาศกระทรวงพาณิชย์
-- — 2026-12-09 · รันหลัง grant_market_terms.sql · รันซ้ำได้
--   registry.rice_grade_ref เดิมมีเฉพาะข้าวเปลือก 7 ชนิด → เพิ่ม product_form (paddy/milled) + กลุ่ม และข้าวสาร 26 ชนิด
--   รายชื่ออ้างอิงตารางราคาข้าวของสมาคมโรงสีข้าวไทย (ข้าวมาตรฐานส่งออก + ข้าวคัดขายบริโภคภายใน) ตัดปีการผลิตออก
--   + ข้าวขาวพื้นนุ่ม ข้าวกล้องหอมมะลิ ข้าวไรซ์เบอร์รี่ ข้าวหอมนิล ที่ซื้อขายทั่วไป · ราคาเป็น บาท/ตัน เหมือนเดิม
SET client_min_messages = warning;

ALTER TABLE registry.rice_grade_ref ADD COLUMN IF NOT EXISTS product_form text NOT NULL DEFAULT 'paddy';
ALTER TABLE registry.rice_grade_ref ADD COLUMN IF NOT EXISTS group_th text;
-- มาตรฐานที่ใช้อ้างอิงของชนิดข้าวนั้น (แสดงใต้ช่องราคา) — ข้อความสั้น
ALTER TABLE registry.rice_grade_ref ADD COLUMN IF NOT EXISTS standard_ref text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rice_grade_ref_product_form_check') THEN
    ALTER TABLE registry.rice_grade_ref ADD CONSTRAINT rice_grade_ref_product_form_check CHECK (product_form IN ('paddy', 'milled'));
  END IF;
END $$;

UPDATE registry.rice_grade_ref SET group_th = CASE
    WHEN grade_code IN ('HOMMALI105', 'PATHUMTHANI1') THEN 'ข้าวเปลือกหอม'
    WHEN grade_code LIKE 'WHITE_RICE_%' THEN 'ข้าวเปลือกเจ้า'
    WHEN grade_code LIKE 'GLUTINOUS_%' THEN 'ข้าวเปลือกเหนียว'
    ELSE 'ข้าวเปลือก' END
 WHERE product_form = 'paddy' AND group_th IS NULL;

INSERT INTO registry.rice_grade_ref (grade_code, name_th, sort_order, product_form, group_th) VALUES
  ('M_HM100_2',      'ข้าวหอมมะลิ 100% ชั้น 2',        101, 'milled', 'ข้าวหอมมะลิ'),
  ('M_HM_PROV',      'ข้าวหอมมะลิจังหวัด',              102, 'milled', 'ข้าวหอมมะลิ'),
  ('M_HM_BROKEN',    'ปลายข้าวหอมมะลิ',                103, 'milled', 'ข้าวหอมมะลิ'),
  ('M_HM_YIJO',      'ยี่จ๊อ (ข้าวหอมมะลิ)',             104, 'milled', 'ข้าวหอมมะลิ'),
  ('M_HM_SAHO',      'ซาห่อ (ข้าวหอมมะลิ)',             105, 'milled', 'ข้าวหอมมะลิ'),
  ('M_PT100',        'ข้าวหอมปทุมธานี',                 111, 'milled', 'ข้าวหอมปทุมธานี'),
  ('M_PT_BROKEN',    'ปลายข้าวหอมปทุมธานี',             112, 'milled', 'ข้าวหอมปทุมธานี'),
  ('M_W100_1',       'ข้าวขาว 100% ชั้น 1',             121, 'milled', 'ข้าวขาว'),
  ('M_W100_2',       'ข้าวขาว 100% ชั้น 2',             122, 'milled', 'ข้าวขาว'),
  ('M_W5',           'ข้าวขาว 5%',                      123, 'milled', 'ข้าวขาว'),
  ('M_W_SOFT',       'ข้าวขาวพื้นนุ่ม',                   124, 'milled', 'ข้าวขาว'),
  ('M_W_A1',         'ปลายข้าวขาวเอวันเลิศ',             125, 'milled', 'ข้าวขาว'),
  ('M_W_C1',         'ปลายข้าวขาวซีวัน',                 126, 'milled', 'ข้าวขาว'),
  ('M_W_NOODLE',     'ข้าวท่อนทำก๋วยเตี๋ยว',             127, 'milled', 'ข้าวขาว'),
  ('M_PB100_DARK',   'ข้าวนึ่ง 100% สีเข้ม',              131, 'milled', 'ข้าวนึ่ง'),
  ('M_PB100_LIGHT',  'ข้าวนึ่ง 100% สีอ่อน',              132, 'milled', 'ข้าวนึ่ง'),
  ('M_PB5',          'ข้าวนึ่ง 5%',                      133, 'milled', 'ข้าวนึ่ง'),
  ('M_PB_BROKEN',    'ปลายข้าวนึ่ง',                     134, 'milled', 'ข้าวนึ่ง'),
  ('M_GL_RD6',       'ข้าวเหนียว กข6',                   141, 'milled', 'ข้าวเหนียว'),
  ('M_GL_LONG',      'ข้าวเหนียวเมล็ดยาว',               142, 'milled', 'ข้าวเหนียว'),
  ('M_GL_SANPATONG', 'ข้าวเหนียวสันป่าตอง',              143, 'milled', 'ข้าวเหนียว'),
  ('M_GL_BROKEN',    'ปลายข้าวเหนียว',                  144, 'milled', 'ข้าวเหนียว'),
  ('M_GL_A1',        'ปลายข้าวเหนียวเอวันเลิศ',          145, 'milled', 'ข้าวเหนียว'),
  ('M_BROWN_HM',     'ข้าวกล้องหอมมะลิ',                151, 'milled', 'ข้าวกล้องและข้าวสี'),
  ('M_RICEBERRY',    'ข้าวไรซ์เบอร์รี่',                  152, 'milled', 'ข้าวกล้องและข้าวสี'),
  ('M_HOMNIN',       'ข้าวหอมนิล',                      153, 'milled', 'ข้าวกล้องและข้าวสี')
ON CONFLICT (grade_code) DO NOTHING;

UPDATE registry.rice_grade_ref SET standard_ref = 'มาตรฐานสินค้าข้าวหอมมะลิไทย (ฉบับที่ 3) พ.ศ. 2559 — ข้าวหอมมะลิไม่น้อยกว่า 92%'
 WHERE grade_code IN ('HOMMALI105', 'M_HM100_2', 'M_HM_PROV', 'M_HM_BROKEN', 'M_HM_YIJO', 'M_HM_SAHO', 'M_BROWN_HM') AND standard_ref IS NULL;
UPDATE registry.rice_grade_ref SET standard_ref = 'มาตรฐานสินค้าข้าวหอมไทย พ.ศ. 2559 — ข้าวหอมไทยไม่น้อยกว่า 80%'
 WHERE grade_code IN ('PATHUMTHANI1', 'M_PT100', 'M_PT_BROKEN') AND standard_ref IS NULL;
UPDATE registry.rice_grade_ref SET standard_ref = 'มาตรฐานสินค้าข้าว พ.ศ. 2559'
 WHERE (grade_code LIKE 'M\_W%' OR grade_code LIKE 'M\_PB%' OR grade_code LIKE 'M\_GL%') AND standard_ref IS NULL;
UPDATE registry.rice_grade_ref SET standard_ref = 'มาตรฐานข้าวสีไทย พ.ศ. 2562'
 WHERE grade_code IN ('M_RICEBERRY', 'M_HOMNIN') AND standard_ref IS NULL;

-- มาตรฐานสินค้าข้าวส่งออกตามประกาศกระทรวงพาณิชย์ → คลังมาตรฐานสินค้า (grant_market_terms.sql) · ระบบแนบให้ตลาดข้าวที่ตรงกันอัตโนมัติ
--   ที่มา: เว็บไซต์กรมการค้าต่างประเทศ (dft.go.th) หน้าประกาศ · ทีมงานควรแนบไฟล์ประกาศฉบับเต็ม (PDF) จากเว็บไซต์กรมฯ ที่หน้า "คลังมาตรฐานสินค้า"
INSERT INTO procurement.market_standard (code, title, issuer, kind, summary, url, domains, rfq_categories, keywords)
SELECT v.code, v.title, v.issuer, 'commercial', v.summary, v.url, v.domains, v.cats, v.kw
  FROM (VALUES
    ('มาตรฐานสินค้าข้าว พ.ศ. 2559', 'ประกาศกระทรวงพาณิชย์ เรื่อง มาตรฐานสินค้าข้าว พ.ศ. 2559',
     'กรมการค้าต่างประเทศ (กองมาตรฐานสินค้านำเข้าส่งออก) กระทรวงพาณิชย์',
     'ลงนาม 30 ก.ย. 2559 มีผล 20 ธ.ค. 2559 · ออกตาม พ.ร.บ.มาตรฐานสินค้าขาออก พ.ศ. 2503 · กำหนดประเภทข้าว ชนิดข้าว (ชั้นคุณภาพ/เปอร์เซ็นต์ข้าวหัก) และเกณฑ์คุณภาพข้าวไทยที่ซื้อขายและส่งออก — ดูตารางชนิดข้าวและเกณฑ์ในประกาศฉบับเต็ม',
     'https://www.dft.go.th/th-th/Detail-Law/ArticleId/8077/2112559102', ARRAY['rice'], ARRAY['produce', 'processed_good'], ARRAY['ข้าว']),
    ('มาตรฐานสินค้าข้าวหอมมะลิไทย (ฉบับที่ 3) พ.ศ. 2559', 'ประกาศกระทรวงพาณิชย์ เรื่อง กำหนดให้ข้าวหอมมะลิไทยเป็นสินค้ามาตรฐานและมาตรฐานสินค้าข้าวหอมมะลิไทย (ฉบับที่ 3) พ.ศ. 2559',
     'กรมการค้าต่างประเทศ (กองมาตรฐานสินค้านำเข้าส่งออก) กระทรวงพาณิชย์',
     'ลงนาม 30 ก.ย. 2559 มีผล 20 ธ.ค. 2559 · ข้าวหอมมะลิไทยเป็นสินค้ามาตรฐาน — การส่งออกต้องเป็นไปตามมาตรฐานนี้ · ข้าวหอมมะลิทุกประเภทและชนิดต้องมีข้าวหอมมะลิไม่น้อยกว่าร้อยละ 92 โดยปริมาตร — ดูเกณฑ์ครบถ้วนในประกาศฉบับเต็ม',
     'https://www.dft.go.th/th-th/Detail-Law/ArticleId/8072/rice-3-2559', ARRAY['rice'], ARRAY['produce', 'processed_good'], ARRAY['หอมมะลิ', 'hom_mali']),
    ('มาตรฐานสินค้าข้าวหอมไทย พ.ศ. 2559', 'ประกาศกระทรวงพาณิชย์ เรื่อง มาตรฐานสินค้าข้าวหอมไทย พ.ศ. 2559',
     'กรมการค้าต่างประเทศ (กองมาตรฐานสินค้านำเข้าส่งออก) กระทรวงพาณิชย์',
     'มีผล 20 ธ.ค. 2559 · ข้าวหอมไทย (ข้าวหอมพันธุ์อื่นที่ไม่ใช่หอมมะลิ เช่น หอมปทุมธานี) ต้องมีข้าวหอมไทยไม่น้อยกว่าร้อยละ 80 โดยปริมาตร · ไม่ได้กำหนดเป็นสินค้ามาตรฐานบังคับในการส่งออก — ดูเกณฑ์ในประกาศฉบับเต็ม',
     'https://www.dft.go.th/', ARRAY['rice'], ARRAY['produce', 'processed_good'], ARRAY['ปทุมธานี', 'หอมปทุม', 'หอมไทย', 'pathum_thani']),
    ('มาตรฐานข้าวสีไทย พ.ศ. 2562', 'ประกาศกระทรวงพาณิชย์ เรื่อง มาตรฐานข้าวสีไทย พ.ศ. 2562',
     'กรมการค้าต่างประเทศ กระทรวงพาณิชย์',
     'มีผล 6 มิ.ย. 2562 · มาตรฐานข้าวสีของไทย เช่น ข้าวไรซ์เบอร์รี่ ข้าวหอมนิล — ตรวจชื่อฉบับเต็มและเกณฑ์ในประกาศก่อนใช้อ้างอิง',
     'https://www.dft.go.th/', ARRAY['rice'], ARRAY['produce', 'processed_good'], ARRAY['ข้าวสี', 'ไรซ์เบอร์รี่', 'หอมนิล', 'colored']),
    ('พ.ร.บ.มาตรฐานสินค้าขาออก พ.ศ. 2503', 'พระราชบัญญัติมาตรฐานสินค้าขาออก พ.ศ. 2503 และที่แก้ไขเพิ่มเติม', 'กรมการค้าต่างประเทศ กระทรวงพาณิชย์',
     'กฎหมายที่ใช้ออกประกาศมาตรฐานสินค้าข้าว — สินค้ามาตรฐาน (เช่น ข้าวหอมมะลิไทย) ต้องตรวจสอบมาตรฐานก่อนส่งออก',
     'https://www.dft.go.th/', ARRAY['rice'], ARRAY[]::text[], ARRAY['ส่งออก', 'export'])
  ) AS v(code, title, issuer, summary, url, domains, cats, kw)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.market_standard s WHERE lower(s.code) = lower(v.code));
UPDATE procurement.market_standard SET kind = 'legal' WHERE code = 'พ.ร.บ.มาตรฐานสินค้าขาออก พ.ศ. 2503' AND kind <> 'legal';

-- รายการเดิมแบบไม่ระบุฉบับ (grant_market_terms.sql) แทนด้วยฉบับ พ.ศ. 2559 — ปิดเฉพาะถ้าทีมงานยังไม่ได้แก้ไข
UPDATE procurement.market_standard SET active = false, updated_at = now()
 WHERE code = 'มาตรฐานสินค้าข้าว (กระทรวงพาณิชย์)' AND title = 'ประกาศกระทรวงพาณิชย์ เรื่อง มาตรฐานสินค้าข้าว (ฉบับที่มีผลบังคับใช้)' AND file_id IS NULL AND active;
