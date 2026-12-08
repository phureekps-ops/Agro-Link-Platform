-- ============================================================
-- ระบบจัดซื้อปุ๋ย P1 — 2026-12 : ใช้ engine จัดซื้อเดียวกับข้าวและวัตถุดิบอาหารสัตว์ (ความต้องการซื้อ → ข้อเสนอ → จัดสรร →
-- ใบสั่งซื้อ → ส่งมอบ/ตรวจรับรายเที่ยว → ใบแจ้งหนี้) — ไม่สร้างระบบประมูลใหม่
--   1. ทะเบียนสินค้ากลุ่มใหม่ "ปุ๋ย" (domain fertilizer) + หมวดปุ๋ยเคมี / ปุ๋ยอินทรีย์
--   2. แม่แบบคุณภาพปุ๋ยรายสูตร: ธาตุอาหารหลักตั้งค่าต่ำสุดตามเกรดที่ระบุบนฉลาก (เช่น 46-0-0 → N ≥ 46%) ·
--      ค่าอื่น (ความชื้น ขนาดเม็ด ไบยูเรต ฯลฯ) เว้นว่างให้ผู้ซื้อกำหนดตามข้อกำหนดของตนและมาตรฐานที่เกี่ยวข้อง
--   3. ผู้จำหน่ายปัจจัยการผลิต (InputSupplier — บทบาทเดิมของแพลตฟอร์ม) เสนอขายในความต้องการซื้อได้
--   4. หน่วย: กระสอบ 50 กก. · ถุงจัมโบ้ 1 ตัน (นอกเหนือจาก ตัน / กก. ที่ใช้ได้ทุกสินค้า)
-- การจัดสรร: คงเดิม — ผู้ขายอันดับแรกได้ทั้งหมดถ้ากำลังพอ แบ่งให้รายถัดไปเฉพาะเมื่อไม่พอ
-- การซื้อรวมหลายสหกรณ์ยังใช้ระบบจัดซื้อรวม (group buy) เดิม
-- รันหลัง grant_feed_procurement_f3.sql · รันซ้ำได้
-- ============================================================

-- 1. กลุ่ม/หมวดสินค้า
ALTER TABLE procurement.commodity DROP CONSTRAINT IF EXISTS commodity_domain_check;
ALTER TABLE procurement.commodity ADD CONSTRAINT commodity_domain_check CHECK (domain IN ('rice', 'feed', 'fertilizer', 'other'));
ALTER TABLE procurement.commodity DROP CONSTRAINT IF EXISTS commodity_category_check;
ALTER TABLE procurement.commodity ADD CONSTRAINT commodity_category_check
  CHECK (category IN ('grain', 'energy', 'protein', 'protein_energy', 'by_product', 'fat', 'mineral', 'chemical_fertilizer', 'organic_fertilizer', 'other'));

-- 2. ผู้จำหน่ายปัจจัยการผลิตเสนอขายได้ (ผู้ซื้อเลือกเปิดรับเอง)
ALTER TABLE procurement.sourcing_round DROP CONSTRAINT IF EXISTS sourcing_round_supplier_types_check;
ALTER TABLE procurement.sourcing_round ADD CONSTRAINT sourcing_round_supplier_types_check
  CHECK (cardinality(supplier_types) >= 1 AND supplier_types <@ ARRAY['Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier', 'InputSupplier']::text[]);
ALTER TABLE procurement.sourcing_offer DROP CONSTRAINT IF EXISTS sourcing_offer_supplier_type_check;
ALTER TABLE procurement.sourcing_offer ADD CONSTRAINT sourcing_offer_supplier_type_check
  CHECK (supplier_type IN ('Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier', 'InputSupplier'));

-- 3. แม่แบบคุณภาพปุ๋ย (เพิ่มเมื่อยังไม่มี — แอดมินออกเวอร์ชันใหม่ได้ตามกลไกคลังสเปกเดิม)
INSERT INTO procurement.product_spec (spec_code, version, name, category, unit, pack_size, description, parameters, status, activated_at)
SELECT v.code, 1, v.name, 'input_product', 'ตัน', v.pack,
       'แม่แบบตรวจรับปุ๋ยในระบบจัดซื้อ — ธาตุอาหารหลักตั้งค่าต่ำสุดตามเกรดบนฉลาก ค่าอื่นเว้นว่างให้ผู้ซื้อกำหนดตามข้อกำหนดของตนและมาตรฐานที่เกี่ยวข้อง',
       v.params::jsonb, 'active', now()
  FROM (VALUES
    ('FERT-46-0-0-Q', 'ปุ๋ยยูเรีย 46-0-0', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":46,"max":null,"required":true},{"key":"BIURET","name":"ไบยูเรต","unit":"%","min":null,"max":null,"required":false},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false},{"key":"SIZE","name":"เม็ดขนาด 2–4 มม.","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-21-0-0-Q', 'ปุ๋ยแอมโมเนียมซัลเฟต 21-0-0', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":21,"max":null,"required":true},{"key":"S","name":"กำมะถัน (S)","unit":"%","min":null,"max":null,"required":false},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-18-46-0-Q', 'ปุ๋ยไดแอมโมเนียมฟอสเฟต 18-46-0', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":18,"max":null,"required":true},{"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P₂O₅)","unit":"%","min":46,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false},{"key":"SIZE","name":"เม็ดขนาด 2–4 มม.","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-0-0-60-Q', 'ปุ๋ยโพแทสเซียมคลอไรด์ 0-0-60', 'กระสอบ 50 กก.', '[{"key":"K2O","name":"โพแทชที่ละลายน้ำ (K₂O)","unit":"%","min":60,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-15-15-15-Q', 'ปุ๋ยเคมีสูตร 15-15-15', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":15,"max":null,"required":true},{"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P₂O₅)","unit":"%","min":15,"max":null,"required":true},{"key":"K2O","name":"โพแทชที่ละลายน้ำ (K₂O)","unit":"%","min":15,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false},{"key":"SIZE","name":"เม็ดขนาด 2–4 มม.","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-16-20-0-Q', 'ปุ๋ยเคมีสูตร 16-20-0', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":16,"max":null,"required":true},{"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P₂O₅)","unit":"%","min":20,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false},{"key":"SIZE","name":"เม็ดขนาด 2–4 มม.","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-16-16-8-Q', 'ปุ๋ยเคมีสูตร 16-16-8', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":16,"max":null,"required":true},{"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P₂O₅)","unit":"%","min":16,"max":null,"required":true},{"key":"K2O","name":"โพแทชที่ละลายน้ำ (K₂O)","unit":"%","min":8,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false},{"key":"SIZE","name":"เม็ดขนาด 2–4 มม.","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-13-13-21-Q', 'ปุ๋ยเคมีสูตร 13-13-21', 'กระสอบ 50 กก.', '[{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":13,"max":null,"required":true},{"key":"P2O5","name":"ฟอสเฟตที่เป็นประโยชน์ (P₂O₅)","unit":"%","min":13,"max":null,"required":true},{"key":"K2O","name":"โพแทชที่ละลายน้ำ (K₂O)","unit":"%","min":21,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":false},{"key":"SIZE","name":"เม็ดขนาด 2–4 มม.","unit":"%","min":null,"max":null,"required":false}]'),
    ('FERT-ORGANIC-Q', 'ปุ๋ยอินทรีย์', 'กระสอบ 25/50 กก.', '[{"key":"OM","name":"อินทรียวัตถุ","unit":"%","min":null,"max":null,"required":true},{"key":"MOIST","name":"ความชื้น","unit":"%","min":null,"max":null,"required":true},{"key":"PH","name":"ความเป็นกรด-ด่าง (pH)","unit":"","min":null,"max":null,"required":false},{"key":"EC","name":"ค่าการนำไฟฟ้า (EC)","unit":"dS/m","min":null,"max":null,"required":false},{"key":"CN","name":"อัตราส่วนคาร์บอนต่อไนโตรเจน (C/N)","unit":"","min":null,"max":null,"required":false},{"key":"N","name":"ไนโตรเจนทั้งหมด (N)","unit":"%","min":null,"max":null,"required":false},{"key":"P2O5","name":"ฟอสเฟตทั้งหมด (P₂O₅)","unit":"%","min":null,"max":null,"required":false},{"key":"K2O","name":"โพแทชทั้งหมด (K₂O)","unit":"%","min":null,"max":null,"required":false}]')
  ) AS v(code, name, pack, params)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.product_spec s WHERE s.spec_code = v.code);

-- 4. สินค้าปุ๋ย (รหัสสินค้า = รหัสแม่แบบ ตัด -Q)
INSERT INTO procurement.commodity (code, name_th, name_en, domain, category, forms, default_unit, standard_packaging, storage_requirements, sort_order, spec_id)
SELECT v.code, v.th, v.en, 'fertilizer', v.cat, '{}', 'ton', v.pack, v.storage, v.sort,
       (SELECT s.spec_id FROM procurement.product_spec s WHERE s.spec_code = v.code || '-Q' AND s.version = 1)
  FROM (VALUES
    ('FERT-46-0-0', 'ปุ๋ยยูเรีย 46-0-0', 'Urea 46-0-0', 'chemical_fertilizer', 'กระสอบ 50 กก. / ถุงจัมโบ้', 'แห้ง ยกพื้น ป้องกันความชื้น (ดูดความชื้นง่าย)', 200),
    ('FERT-21-0-0', 'ปุ๋ยแอมโมเนียมซัลเฟต 21-0-0', 'Ammonium sulphate 21-0-0', 'chemical_fertilizer', 'กระสอบ 50 กก.', 'แห้ง ยกพื้น', 205),
    ('FERT-18-46-0', 'ปุ๋ยไดแอมโมเนียมฟอสเฟต 18-46-0', 'DAP 18-46-0', 'chemical_fertilizer', 'กระสอบ 50 กก. / ถุงจัมโบ้', 'แห้ง ยกพื้น', 210),
    ('FERT-0-0-60', 'ปุ๋ยโพแทสเซียมคลอไรด์ 0-0-60', 'MOP 0-0-60', 'chemical_fertilizer', 'กระสอบ 50 กก. / ถุงจัมโบ้', 'แห้ง ยกพื้น', 215),
    ('FERT-15-15-15', 'ปุ๋ยเคมีสูตร 15-15-15', 'NPK 15-15-15', 'chemical_fertilizer', 'กระสอบ 50 กก.', 'แห้ง ยกพื้น ไม่วางซ้อนสูงเกินไป', 220),
    ('FERT-16-20-0', 'ปุ๋ยเคมีสูตร 16-20-0', 'NP 16-20-0', 'chemical_fertilizer', 'กระสอบ 50 กก.', 'แห้ง ยกพื้น', 225),
    ('FERT-16-16-8', 'ปุ๋ยเคมีสูตร 16-16-8', 'NPK 16-16-8', 'chemical_fertilizer', 'กระสอบ 50 กก.', 'แห้ง ยกพื้น', 230),
    ('FERT-13-13-21', 'ปุ๋ยเคมีสูตร 13-13-21', 'NPK 13-13-21', 'chemical_fertilizer', 'กระสอบ 50 กก.', 'แห้ง ยกพื้น', 235),
    ('FERT-ORGANIC', 'ปุ๋ยอินทรีย์', 'Organic fertilizer', 'organic_fertilizer', 'กระสอบ 25/50 กก. / เทกอง', 'ร่ม ระบายอากาศ ป้องกันฝน', 240)
  ) AS v(code, th, en, cat, pack, storage, sort)
ON CONFLICT (code) DO NOTHING;

INSERT INTO procurement.commodity_unit (commodity_id, unit_code, name_th, tons_per_unit)
SELECT c.commodity_id, v.code, v.th, v.f FROM procurement.commodity c,
       (VALUES ('bag50', 'กระสอบ 50 กก.', 0.05::numeric), ('bigbag', 'ถุงจัมโบ้ 1 ตัน', 1::numeric)) AS v(code, th, f)
 WHERE c.domain = 'fertilizer' AND NOT (c.code = 'FERT-ORGANIC' AND v.code = 'bigbag')
ON CONFLICT DO NOTHING;
INSERT INTO procurement.commodity_unit (commodity_id, unit_code, name_th, tons_per_unit)
SELECT c.commodity_id, 'bag25', 'กระสอบ 25 กก.', 0.025 FROM procurement.commodity c WHERE c.code = 'FERT-ORGANIC'
ON CONFLICT DO NOTHING;
