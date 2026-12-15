-- ============================================================
-- AgroLink Transport Network ระยะ 1 ส่วนที่ 1 — ระยะทางถนน (OSRM) · ตารางราคาค่าขนส่ง · ค่าธรรมเนียมขนส่งที่ทีมงานปรับได้ — 2026-12
--   1. ตารางราคาค่าขนส่งตามระยะทาง แยกประเภทรถ (รวมรถตู้เย็น): ราคา = ราคาตั้งต้นของช่วงระยะทาง + ราคาต่อ กม. × ระยะทาง
--      + ค่าบริการเพิ่มเติม (ห้องเย็น ค่ารอ ค่าขึ้นลงสินค้า ทางด่วน ฯลฯ) · ทีมงานแก้ราคาได้ — แก้ = ปิดแถวเดิม + เพิ่มแถวใหม่ (เก็บประวัติ)
--   2. ค่าธรรมเนียมขนส่ง: ทีมงานตั้งอัตรา % + ขั้นต่ำ/สูงสุด แยกตามประเภทงาน หรือเฉพาะผู้ขนส่ง (อัตราพิเศษตามสัญญา)
--      ระบบล็อกอัตรา ณ วันยืนยันงาน (งานเดิมไม่เปลี่ยนย้อนหลัง) · เริ่มต้น 5% ทุกงาน = เท่าเดิม
--   3. แคชระยะทางถนนจาก OSRM (คู่พิกัดปัด 5 ตำแหน่ง) — ลดการเรียกเซิร์ฟเวอร์ OSRM ซ้ำ
-- ผู้ว่าจ้างจ่ายค่าขนส่งตรงให้ผู้ขนส่ง · ผู้ขนส่งชำระค่าธรรมเนียมให้ AgroLink (AgroLink ไม่ถือเงินค่าขนส่ง)
-- รันหลัง grant_market_standard_all_buyers.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS procurement.freight_pricing_rule (
  rule_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_class  text NOT NULL CHECK (vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer')),
  min_km         numeric(8,1) NOT NULL DEFAULT 0 CHECK (min_km >= 0),
  max_km         numeric(8,1) CHECK (max_km IS NULL OR max_km > min_km),
  base_price     numeric(12,2) NOT NULL DEFAULT 0 CHECK (base_price >= 0),
  price_per_km   numeric(10,2) NOT NULL DEFAULT 0 CHECK (price_per_km >= 0),
  effective_from date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Bangkok')::date),
  effective_to   date CHECK (effective_to IS NULL OR effective_to >= effective_from),
  active         boolean NOT NULL DEFAULT true,
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  replaced_by    uuid REFERENCES procurement.freight_pricing_rule(rule_id),
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT freight_rule_has_price CHECK (base_price > 0 OR price_per_km > 0)
);
CREATE INDEX IF NOT EXISTS freight_pricing_rule_lookup ON procurement.freight_pricing_rule (vehicle_class, min_km) WHERE active;

CREATE TABLE IF NOT EXISTS procurement.freight_surcharge (
  surcharge_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name_th        text NOT NULL CHECK (char_length(name_th) BETWEEN 2 AND 120),
  unit           text NOT NULL CHECK (unit IN ('per_trip', 'per_hour', 'per_ton', 'per_stop')),
  amount         numeric(12,2) NOT NULL CHECK (amount >= 0),
  vehicle_class  text CHECK (vehicle_class IS NULL OR vehicle_class IN ('pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer')),
  active         boolean NOT NULL DEFAULT true,
  replaced_by    uuid REFERENCES procurement.freight_surcharge(surcharge_id),
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- รหัสเดียวกันใช้งานได้ครั้งละ 1 แถวต่อประเภทรถ (NULL = ทุกประเภท)
CREATE UNIQUE INDEX IF NOT EXISTS freight_surcharge_active_code ON procurement.freight_surcharge (code, COALESCE(vehicle_class, '*')) WHERE active;

CREATE TABLE IF NOT EXISTS procurement.transport_fee_rule (
  rule_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type       text NOT NULL DEFAULT 'all' CHECK (job_type IN ('all', 'direct', 'procurement', 'group_buy')),
  carrier_org_id uuid REFERENCES identity.organization(org_id),
  fee_percent    numeric(5,2) NOT NULL CHECK (fee_percent >= 0 AND fee_percent <= 20),
  min_fee        numeric(12,2) CHECK (min_fee IS NULL OR min_fee >= 0),
  max_fee        numeric(12,2) CHECK (max_fee IS NULL OR max_fee >= 0),
  effective_from date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Bangkok')::date),
  effective_to   date CHECK (effective_to IS NULL OR effective_to >= effective_from),
  active         boolean NOT NULL DEFAULT true,
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  replaced_by    uuid REFERENCES procurement.transport_fee_rule(rule_id),
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_fee_rule_minmax CHECK (min_fee IS NULL OR max_fee IS NULL OR max_fee >= min_fee)
);
CREATE INDEX IF NOT EXISTS transport_fee_rule_lookup ON procurement.transport_fee_rule (job_type, carrier_org_id) WHERE active;

-- ค่าเริ่มต้น = ระบบเดิม (5% ทุกงาน) — เพิ่มเฉพาะครั้งแรก
INSERT INTO procurement.transport_fee_rule (job_type, fee_percent, note, created_by)
SELECT 'all', 5, 'ค่าเริ่มต้นเท่าระบบเดิม', 'migration'
 WHERE NOT EXISTS (SELECT 1 FROM procurement.transport_fee_rule);

-- ตารางราคาตัวอย่างตาม SDS Addendum v1.2 ข้อ 4.2 (รถ 6 ล้อ) + ค่าบริการเพิ่มเติม — เพิ่มเฉพาะครั้งแรก ทีมงานแก้ได้จากหน้าผู้ดูแล
INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, max_km, base_price, price_per_km, note, created_by)
SELECT v.vc, v.lo, v.hi, v.base, v.perkm, 'ตัวอย่างตาม SDS Addendum v1.2 — ทีมงานต้องปรับให้ตรงตลาด', 'migration'
  FROM (VALUES ('6w', 0, 20, 800, 0), ('6w', 20, 50, 1500, 0), ('6w', 50, 100, 2500, 0), ('6w', 100, 150, 3500, 0),
               ('6w', 150, 200, 4500, 0), ('6w', 200, 300, 6000, 0), ('6w', 300, NULL, 6000, 18)) AS v(vc, lo, hi, base, perkm)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule);

INSERT INTO procurement.freight_surcharge (code, name_th, unit, amount, created_by)
SELECT v.code, v.name_th, v.unit, v.amount, 'migration'
  FROM (VALUES ('cold_room', 'ห้องเย็น/ควบคุมอุณหภูมิ', 'per_trip', 500), ('waiting', 'ค่ารอ (ต่อชั่วโมง)', 'per_hour', 200),
               ('loading', 'ค่าขึ้น-ลงสินค้า (ต่อตัน)', 'per_ton', 100), ('extra_stop', 'จุดส่งเพิ่ม (ต่อจุด)', 'per_stop', 200)) AS v(code, name_th, unit, amount)
 WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_surcharge);

CREATE TABLE IF NOT EXISTS procurement.road_distance_cache (
  from_lat     numeric(8,5) NOT NULL,
  from_lng     numeric(8,5) NOT NULL,
  to_lat       numeric(8,5) NOT NULL,
  to_lng       numeric(8,5) NOT NULL,
  distance_km  numeric(9,2) NOT NULL CHECK (distance_km >= 0),
  duration_min numeric(9,1) NOT NULL CHECK (duration_min >= 0),
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_lat, from_lng, to_lat, to_lng)
);

GRANT SELECT, INSERT, UPDATE ON procurement.freight_pricing_rule TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.freight_surcharge TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.transport_fee_rule TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON procurement.road_distance_cache TO agrolink_app;
