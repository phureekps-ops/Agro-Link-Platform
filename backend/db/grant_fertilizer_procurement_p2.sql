-- ============================================================
-- ระบบจัดซื้อปุ๋ย P2 — 2026-12 : เอกสารกำกับของผู้ขาย (ทะเบียนผลิตภัณฑ์ / ใบอนุญาต) + เลขล็อต/วันผลิตรายเที่ยว
--   1. สินค้าที่ "ต้องมีเอกสารกำกับ" (commodity.compliance_required — แอดมินเปิด/ปิดได้ในทะเบียนสินค้า · ปุ๋ยเปิดไว้)
--      ผู้ขายต้องมี (ก) ใบอนุญาตที่ทีมงานตรวจแล้วและยังไม่หมดอายุ อย่างน้อย 1 ใบ (ขาย / ผลิต / นำเข้า) และ
--      (ข) ทะเบียนผลิตภัณฑ์ของสินค้านั้นที่ตรวจแล้วและยังไม่หมดอายุ — ข้อเสนอต้องอ้างทะเบียน · ตรวจซ้ำตอนผู้ขายยืนยันใบสั่งซื้อ
--   2. เอกสาร (supplier_compliance_doc): ผู้ขายยื่น → ทีมงาน AgroLink ตรวจกับต้นฉบับ/หน่วยงานที่ออก → ยืนยัน / ไม่ผ่าน / เพิกถอน
--      ระบบไม่ตัดสินแทนหน่วยงานรัฐ — เก็บเลขที่ วันออก วันหมดอายุ หน่วยงานที่ออก และไฟล์ ให้ผู้ซื้อตรวจสอบได้
--   3. เที่ยวส่งมอบ: เลขล็อต/แบตช์ วันผลิต (บังคับสำหรับสินค้าที่ต้องมีเอกสารกำกับ) — ทีมงานค้นย้อนกลับตามเลขล็อตได้
-- รันหลัง grant_fertilizer_procurement_p1.sql · รันซ้ำได้
-- ============================================================

-- เพิ่มคอลัมน์ครั้งแรก = เปิดให้สินค้ากลุ่มปุ๋ยทั้งหมด · รันซ้ำไม่แตะค่าที่แอดมินปรับภายหลัง
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'procurement' AND table_name = 'commodity' AND column_name = 'compliance_required') THEN
    ALTER TABLE procurement.commodity ADD COLUMN compliance_required boolean NOT NULL DEFAULT false;
    UPDATE procurement.commodity SET compliance_required = true WHERE domain = 'fertilizer';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS procurement.supplier_compliance_doc (
  doc_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES identity.organization(org_id),
  kind          text NOT NULL CHECK (kind IN ('product_registration', 'sales_license', 'production_license', 'import_license')),
  doc_no        text NOT NULL CHECK (char_length(doc_no) BETWEEN 2 AND 60),
  commodity_id  uuid REFERENCES procurement.commodity(commodity_id),
  product_name  text CHECK (product_name IS NULL OR char_length(product_name) <= 200),
  issuer        text CHECK (issuer IS NULL OR char_length(issuer) <= 200),
  issued_on     date,
  expires_on    date,
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected', 'revoked', 'withdrawn')),
  review_note   text CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  reviewed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supplier_compliance_doc_commodity CHECK ((kind = 'product_registration') = (commodity_id IS NOT NULL)),
  CONSTRAINT supplier_compliance_doc_dates CHECK (issued_on IS NULL OR expires_on IS NULL OR expires_on >= issued_on),
  CONSTRAINT supplier_compliance_doc_review CHECK (status NOT IN ('rejected', 'revoked') OR review_note IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_compliance_doc_once
  ON procurement.supplier_compliance_doc (org_id, kind, doc_no) WHERE status NOT IN ('withdrawn', 'rejected', 'revoked');
CREATE INDEX IF NOT EXISTS supplier_compliance_doc_status ON procurement.supplier_compliance_doc (status, created_at);
CREATE TABLE IF NOT EXISTS procurement.supplier_compliance_file (
  doc_id  uuid NOT NULL REFERENCES procurement.supplier_compliance_doc(doc_id),
  file_id uuid NOT NULL REFERENCES storage.file_object(file_id),
  PRIMARY KEY (doc_id, file_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_compliance_file_once ON procurement.supplier_compliance_file (file_id);

-- ข้อเสนออ้างทะเบียนผลิตภัณฑ์
ALTER TABLE procurement.sourcing_offer ADD COLUMN IF NOT EXISTS registration_doc_id uuid REFERENCES procurement.supplier_compliance_doc(doc_id);

-- เที่ยวส่งมอบ: ล็อต/แบตช์ + วันผลิต
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS lot_no text;
ALTER TABLE procurement.sourcing_delivery ADD COLUMN IF NOT EXISTS manufactured_on date;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_delivery_lot_check') THEN
    ALTER TABLE procurement.sourcing_delivery ADD CONSTRAINT sourcing_delivery_lot_check
      CHECK ((lot_no IS NULL OR char_length(lot_no) BETWEEN 1 AND 80) AND (manufactured_on IS NULL OR manufactured_on <= delivered_on));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS sourcing_delivery_lot_no ON procurement.sourcing_delivery (lower(lot_no)) WHERE lot_no IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON procurement.supplier_compliance_doc TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON procurement.supplier_compliance_file TO agrolink_app;
