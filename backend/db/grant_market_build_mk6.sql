-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 6 (MK6) — วัสดุก่อสร้าง — 2026-12
--   1. หมวดวัสดุก่อสร้าง 5 หมวด (ปิดไว้ก่อน) · ประเภทสินค้าขนส่ง building และข้อห้ามขนร่วมกับอาหาร
--   2. สินค้า: ปริมาตรและความยาวต่อหน่วย · คิดเงินตามใบชั่งต้นทางหรือปลายทาง พร้อมเกณฑ์ต่างที่ยอมรับ
--   3. market.ship_rate     ค่าส่งเหมาเที่ยวของสาขา → ราคาส่งถึงที่ในใบเสนอราคาทันที
--   4. market.sale_trip     แผนแบ่งเที่ยวของคำสั่งซื้อ · market.weigh_ticket ใบชั่ง · market.sale_extra ค่าใช้จ่ายเพิ่มที่ผู้ซื้อต้องยืนยันก่อน
--   5. market.rfq + rfq_line / rfq_site / rfq_alloc   ขอราคา และสหกรณ์รวมซื้อ (จำนวนรายสมาชิก)
--   6. market.rfq_bid / rfq_bid_line / rfq_award   ข้อเสนอแยกรุ่น ปิดจนถึงเวลา · ผลเลือกต่อรายการ → หนึ่งผู้ชนะ × หนึ่งจุดส่ง = หนึ่งคำสั่งซื้อเท่านั้น
-- รันหลัง grant_market_water_mk5.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.tank_account') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_water_mk5.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หมวดและประเภทสินค้าขนส่ง
ALTER TABLE procurement.transport_job DROP CONSTRAINT IF EXISTS transport_job_cargo_type_check;
ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_cargo_type_check CHECK (cargo_type IN ('chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'));
ALTER TABLE market.category DROP CONSTRAINT IF EXISTS category_cargo_type_check;
ALTER TABLE market.category ADD CONSTRAINT category_cargo_type_check CHECK (cargo_type IN ('chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'));
INSERT INTO logistics.cargo_conflict (cargo_a, cargo_b, reason) VALUES
  ('building', 'chicken', 'วัสดุก่อสร้างห้ามขนร่วมกับอาหาร'), ('building', 'pork', 'วัสดุก่อสร้างห้ามขนร่วมกับอาหาร'), ('building', 'seafood', 'วัสดุก่อสร้างห้ามขนร่วมกับอาหาร'), ('building', 'vegetable_fruit', 'วัสดุก่อสร้างห้ามขนร่วมกับอาหาร'),
  ('building', 'frozen', 'วัสดุก่อสร้างห้ามขนร่วมกับอาหาร'), ('building', 'rice_produce', 'วัสดุก่อสร้างห้ามขนร่วมกับอาหาร'), ('building', 'drinking_water', 'วัสดุก่อสร้างห้ามขนร่วมกับน้ำดื่ม'), ('building', 'ice', 'วัสดุก่อสร้างห้ามขนร่วมกับน้ำแข็ง')
ON CONFLICT DO NOTHING;
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by) VALUES
  ('cement', 'build', 'ปูนและวัสดุผง', 'ปูนซีเมนต์ ปูนสำเร็จรูป ปูนกาว ยิปซัมผง', 'building', 30, 'system'),
  ('aggregate', 'build', 'หิน ทราย ดิน', 'วัสดุเทกอง ขายตามน้ำหนักหรือปริมาตร', 'building', 31, 'system'),
  ('steel', 'build', 'เหล็กก่อสร้าง', 'เหล็กเส้น เหล็กรูปพรรณ ลวด ตะแกรง', 'building', 32, 'system'),
  ('brick_block', 'build', 'อิฐและบล็อก', 'อิฐมอญ อิฐบล็อก อิฐมวลเบา', 'building', 33, 'system'),
  ('sheet_wood', 'build', 'หลังคา แผ่น และไม้', 'กระเบื้องหลังคา เมทัลชีท ไม้อัด ไม้แปรรูป แผ่นยิปซัม', 'building', 34, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, v.units, false, false, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('cement', '[{"key":"kind","label":"ชนิด","type":"select","options":["ปูนซีเมนต์ปอร์ตแลนด์","ปูนซีเมนต์ผสม","ปูนสำเร็จรูป","ปูนกาว","ยิปซัมผง","อื่น ๆ"],"required":true},{"key":"use","label":"เหมาะกับงาน","type":"text","max":120},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.5,"max":2000},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]', ARRAY['ถุง', 'ตัน', 'พาเลท']),
    ('aggregate', '[{"key":"kind","label":"ชนิด","type":"select","options":["ทรายหยาบ","ทรายละเอียด","ทรายถม","หิน 3/4","หิน 3/8","หินคลุก","หินฝุ่น","ดินถม","ดินลูกรัง","อื่น ๆ"],"required":true},{"key":"source","label":"แหล่ง","type":"text","max":120}]', ARRAY['ตัน', 'ลบ.ม.', 'ถุง']),
    ('steel', '[{"key":"kind","label":"ชนิด","type":"select","options":["เหล็กเส้นกลม","เหล็กข้ออ้อย","เหล็กรูปพรรณ","ลวดผูกเหล็ก","ตะแกรงเหล็ก","อื่น ๆ"],"required":true},{"key":"size","label":"ขนาด","type":"text","required":true,"max":60,"help":"เช่น 12 มม. หรือ 4x2 นิ้ว หนา 2.3 มม."},{"key":"grade","label":"เกรด","type":"text","max":40},{"key":"tis_no","label":"เลข มอก.","type":"text","max":40}]', ARRAY['เส้น', 'ตัน', 'มัด', 'แผ่น', 'ม้วน', 'กก.']),
    ('brick_block', '[{"key":"kind","label":"ชนิด","type":"select","options":["อิฐมอญ","อิฐบล็อก","อิฐมวลเบา","บล็อกปูพื้น","อื่น ๆ"],"required":true},{"key":"size","label":"ขนาด","type":"text","required":true,"max":60,"help":"กว้าง x ยาว x หนา (ซม.)"},{"key":"per_m2","label":"ใช้ต่อ 1 ตร.ม.","type":"number","unit":"ก้อน","min":1,"max":500}]', ARRAY['ก้อน', 'พาเลท', 'พัน']),
    ('sheet_wood', '[{"key":"kind","label":"ชนิด","type":"select","options":["กระเบื้องหลังคา","เมทัลชีท","ไม้อัด","ไม้แปรรูป","แผ่นยิปซัม","แผ่นซีเมนต์","อื่น ๆ"],"required":true},{"key":"size","label":"ขนาด","type":"text","required":true,"max":60},{"key":"thick_mm","label":"ความหนา","type":"number","unit":"มม.","min":0.1,"max":500}]', ARRAY['แผ่น', 'เส้น', 'ท่อน', 'เมตร', 'พาเลท'])
  ) v(code, fields, units)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. สินค้าและคำสั่งซื้อ
ALTER TABLE market.product
  ADD COLUMN IF NOT EXISTS volume_m3   numeric(12,5) CHECK (volume_m3 IS NULL OR volume_m3 > 0),
  ADD COLUMN IF NOT EXISTS length_m    numeric(6,2) CHECK (length_m IS NULL OR length_m > 0),
  ADD COLUMN IF NOT EXISTS weigh_basis text CHECK (weigh_basis IN ('origin', 'destination')),       -- ว่าง = คิดเงินตามจำนวนที่นับ
  ADD COLUMN IF NOT EXISTS weigh_tol   numeric(4,2) NOT NULL DEFAULT 2 CHECK (weigh_tol BETWEEN 0 AND 20);   -- ต่างจากที่ส่งได้กี่ %
ALTER TABLE market.product DROP CONSTRAINT IF EXISTS product_weigh;
ALTER TABLE market.product ADD CONSTRAINT product_weigh CHECK (weigh_basis IS NULL OR weight_kg IS NOT NULL);
ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS ship jsonb;                -- ค่าส่งเหมาเที่ยวที่เสนอไว้ต่อสาขา
ALTER TABLE market.sale
  ADD COLUMN IF NOT EXISTS ship_quote jsonb,
  ADD COLUMN IF NOT EXISTS rfq_id     uuid,
  ADD COLUMN IF NOT EXISTS bid_id     uuid,
  ADD COLUMN IF NOT EXISTS site_id    uuid;
ALTER TABLE market.sale_line
  ADD COLUMN IF NOT EXISTS volume_m3    numeric(12,5),
  ADD COLUMN IF NOT EXISTS length_m     numeric(6,2),
  ADD COLUMN IF NOT EXISTS weigh_basis  text CHECK (weigh_basis IN ('origin', 'destination')),
  ADD COLUMN IF NOT EXISTS weigh_tol    numeric(4,2),
  ADD COLUMN IF NOT EXISTS short_closed numeric(18,3) NOT NULL DEFAULT 0 CHECK (short_closed >= 0),   -- ของขาดที่ผู้ซื้อปิดยอดแล้ว
  ADD COLUMN IF NOT EXISTS rfq_line_id  uuid;
ALTER TABLE market.sale_charge DROP CONSTRAINT IF EXISTS sale_charge_kind_check;
ALTER TABLE market.sale_charge ADD CONSTRAINT sale_charge_kind_check CHECK (kind IN ('shipping', 'deposit', 'install', 'other', 'overweight', 'extra'));
ALTER TABLE market.sale_file DROP CONSTRAINT IF EXISTS sale_file_purpose_check;
ALTER TABLE market.sale_file ADD CONSTRAINT sale_file_purpose_check CHECK (purpose IN ('payment', 'delivery', 'receive', 'change', 'weigh', 'extra', 'claim'));

-- ---------------------------------------------------------------- 3. ค่าส่งเหมาเที่ยว
CREATE TABLE IF NOT EXISTS market.ship_rate (
  rate_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id      uuid NOT NULL REFERENCES market.branch(branch_id),
  vehicle_class  text NOT NULL CHECK (vehicle_class IN ('pickup', '6w', '10w', 'trailer')),
  crane          boolean NOT NULL DEFAULT false,               -- มีเครนหรืออุปกรณ์ยกลง
  max_tons       numeric(6,2) NOT NULL CHECK (max_tons > 0 AND max_tons <= 60),
  max_m3         numeric(6,2) CHECK (max_m3 IS NULL OR max_m3 > 0),
  max_len_m      numeric(6,2) CHECK (max_len_m IS NULL OR max_len_m > 0),
  base_price     numeric(12,2) NOT NULL CHECK (base_price >= 0),      -- ต่อเที่ยว รวมระยะ incl_km
  incl_km        numeric(7,1) NOT NULL DEFAULT 0 CHECK (incl_km >= 0),
  per_km         numeric(10,2) NOT NULL DEFAULT 0 CHECK (per_km >= 0),
  max_km         numeric(7,1) CHECK (max_km IS NULL OR max_km > 0),
  active         boolean NOT NULL DEFAULT true,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, vehicle_class, crane)
);

-- ---------------------------------------------------------------- 4. แบ่งเที่ยว ใบชั่ง ค่าใช้จ่ายเพิ่ม
CREATE TABLE IF NOT EXISTS market.sale_trip (
  trip_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id        uuid NOT NULL REFERENCES market.sale(sale_id),
  seq            integer NOT NULL CHECK (seq > 0),
  vehicle_class  text NOT NULL CHECK (vehicle_class IN ('pickup', '6w', '10w', 'trailer')),
  crane          boolean NOT NULL DEFAULT false,
  max_tons       numeric(6,2) NOT NULL CHECK (max_tons > 0 AND max_tons <= 60),
  lines          jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),      -- [{ line_id, qty }]
  plan_date      date,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  acked          jsonb,                                         -- ข้อมูลที่ขาดซึ่งผู้จัดเที่ยวยืนยันเอง
  status         text NOT NULL DEFAULT 'plan' CHECK (status IN ('plan', 'sent')),
  delivery_id    uuid UNIQUE REFERENCES market.delivery(delivery_id),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sale_id, seq),
  CONSTRAINT sale_trip_sent CHECK ((status = 'sent') = (delivery_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS market.weigh_ticket (
  ticket_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id  uuid NOT NULL REFERENCES market.delivery(delivery_id),
  line_id      uuid NOT NULL REFERENCES market.sale_line(line_id),
  point        text NOT NULL CHECK (point IN ('origin', 'destination')),
  gross_kg     numeric(12,2) NOT NULL CHECK (gross_kg > 0),
  tare_kg      numeric(12,2) NOT NULL CHECK (tare_kg >= 0),
  net_kg       numeric(12,2) GENERATED ALWAYS AS (gross_kg - tare_kg) STORED,
  ticket_no    text CHECK (ticket_no IS NULL OR char_length(ticket_no) <= 60),
  side         text NOT NULL CHECK (side IN ('buyer', 'seller')),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  replaced_at  timestamptz,                                    -- แก้ใบชั่ง = ใบใหม่ ใบเดิมเก็บไว้
  CONSTRAINT weigh_net CHECK (gross_kg > tare_kg)
);
CREATE UNIQUE INDEX IF NOT EXISTS weigh_ticket_now ON market.weigh_ticket (delivery_id, line_id, point) WHERE replaced_at IS NULL;
-- น้ำหนักเกินเกณฑ์ และค่าใช้จ่ายที่เกิดเพิ่มหลังยืนยัน: ไม่อยู่ในยอดจนกว่าผู้ซื้อตกลง
CREATE TABLE IF NOT EXISTS market.sale_extra (
  extra_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id      uuid NOT NULL REFERENCES market.sale(sale_id),
  kind         text NOT NULL CHECK (kind IN ('overweight', 'extra')),
  label        text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 120),
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  amount       numeric(18,2) NOT NULL CHECK (amount > 0),
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  line_id      uuid REFERENCES market.sale_line(line_id),
  qty          numeric(18,3) CHECK (qty IS NULL OR qty > 0),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn')),
  answer       text CHECK (answer IS NULL OR char_length(answer) <= 500),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   text,
  decided_at   timestamptz,
  CONSTRAINT sale_extra_decided CHECK ((status = 'open') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS sale_extra_weight ON market.sale_extra (delivery_id, line_id) WHERE kind = 'overweight';
CREATE INDEX IF NOT EXISTS sale_extra_sale ON market.sale_extra (sale_id);

-- ---------------------------------------------------------------- 5. ขอราคาและรวมซื้อ
CREATE SEQUENCE IF NOT EXISTS market.rfq_seq;
CREATE TABLE IF NOT EXISTS market.rfq (
  rfq_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_no         text NOT NULL UNIQUE DEFAULT 'RQ-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.rfq_seq')::text, 5, '0'),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id       uuid NOT NULL,
  buyer_name     text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('single', 'pool')),
  title          text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 150),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  status         text NOT NULL CHECK (status IN ('collecting', 'open', 'closed', 'awarded', 'ordered', 'cancelled')),
  collect_until  timestamptz,                                  -- รวมซื้อ: ปิดรับยอดสมาชิกแล้วล็อก
  close_at       timestamptz NOT NULL,                         -- ปิดรับข้อเสนอ ก่อนเวลานี้ไม่มีใครเปิดดูราคาได้
  need_by        date,
  pay_when       text NOT NULL DEFAULT 'after' CHECK (pay_when IN ('before', 'after')),
  note           text CHECK (note IS NULL OR char_length(note) <= 1000),
  file_ids       uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(file_ids) <= 5),
  opened_at      timestamptz,                                  -- เปิดซองครั้งแรก
  award_reason   text CHECK (award_reason IS NULL OR char_length(award_reason) <= 500),
  award_note     jsonb,                                        -- ยอดที่เลือกและยอดต่ำสุดตอนเลือก
  closed_reason  text CHECK (closed_reason IS NULL OR char_length(closed_reason) <= 300),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rfq_collect CHECK ((kind = 'pool') = (collect_until IS NOT NULL) AND (collect_until IS NULL OR collect_until < close_at))
);
CREATE INDEX IF NOT EXISTS rfq_buyer ON market.rfq (buyer_type, buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS rfq_live ON market.rfq (status, close_at) WHERE status IN ('collecting', 'open');
CREATE TABLE IF NOT EXISTS market.rfq_line (
  line_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id      uuid NOT NULL REFERENCES market.rfq(rfq_id),
  seq         smallint NOT NULL,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  spec        text CHECK (spec IS NULL OR char_length(spec) <= 1000),
  unit        text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 30),
  unit_kg     numeric(12,3) CHECK (unit_kg IS NULL OR unit_kg > 0),       -- น้ำหนักและปริมาตรต่อหน่วย ใช้เทียบหน่วยของผู้ขาย
  unit_m3     numeric(12,5) CHECK (unit_m3 IS NULL OR unit_m3 > 0),
  member_max  numeric(18,3) CHECK (member_max IS NULL OR member_max > 0), -- โควตาต่อสมาชิก
  UNIQUE (rfq_id, seq)
);
CREATE TABLE IF NOT EXISTS market.rfq_site (
  site_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id      uuid NOT NULL REFERENCES market.rfq(rfq_id),
  seq         smallint NOT NULL,
  deliver_to  jsonb NOT NULL,                                  -- ที่อยู่ + access { max_vehicle, crane, note }
  UNIQUE (rfq_id, seq)
);
CREATE TABLE IF NOT EXISTS market.rfq_alloc (
  alloc_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id      uuid NOT NULL REFERENCES market.rfq(rfq_id),
  line_id     uuid NOT NULL REFERENCES market.rfq_line(line_id),
  site_id     uuid NOT NULL REFERENCES market.rfq_site(site_id),
  farmer_id   uuid REFERENCES identity.farmer(farmer_id),      -- ว่าง = ส่วนของผู้ขอราคาเอง
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  qty         numeric(18,3) NOT NULL CHECK (qty > 0),
  paid_at     timestamptz,                                     -- สหกรณ์บันทึกว่าเก็บเงินสมาชิกแล้ว
  given_qty   numeric(18,3) CHECK (given_qty IS NULL OR given_qty >= 0),   -- ส่งมอบให้สมาชิกแล้ว
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rfq_alloc_farmer ON market.rfq_alloc (line_id, farmer_id) WHERE farmer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS rfq_alloc_own ON market.rfq_alloc (line_id, site_id, name) WHERE farmer_id IS NULL;
CREATE INDEX IF NOT EXISTS rfq_alloc_rfq ON market.rfq_alloc (rfq_id);

-- ---------------------------------------------------------------- 6. ข้อเสนอและผลเลือก
CREATE TABLE IF NOT EXISTS market.rfq_bid (
  bid_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id       uuid NOT NULL REFERENCES market.rfq(rfq_id),
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id    uuid NOT NULL,
  version      integer NOT NULL CHECK (version > 0),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'replaced', 'withdrawn')),
  vat          text NOT NULL CHECK (vat IN ('incl', 'add', 'none')),      -- รวมภาษีแล้ว · บวก 7% · ไม่ได้จดทะเบียน
  freight      jsonb NOT NULL,                                 -- { site_id: ค่าส่งและยกลง ก่อนภาษีตามที่กรอก }
  trips        integer CHECK (trips IS NULL OR trips BETWEEN 1 AND 1000),
  unload       text NOT NULL DEFAULT 'buyer' CHECK (unload IN ('seller', 'buyer')),
  pay_when     text NOT NULL CHECK (pay_when IN ('before', 'after')),
  lead_days    smallint NOT NULL CHECK (lead_days BETWEEN 0 AND 365),
  valid_until  date NOT NULL,
  note         text CHECK (note IS NULL OR char_length(note) <= 1000),
  file_ids     uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(file_ids) <= 5),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, org_id, version),
  FOREIGN KEY (branch_id, org_id) REFERENCES market.branch(branch_id, org_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS rfq_bid_active ON market.rfq_bid (rfq_id, org_id) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS market.rfq_bid_line (
  bid_id      uuid NOT NULL REFERENCES market.rfq_bid(bid_id),
  line_id     uuid NOT NULL REFERENCES market.rfq_line(line_id),
  product_id  uuid NOT NULL REFERENCES market.product(product_id),
  name        text NOT NULL,
  unit        text NOT NULL,
  factor      numeric(18,6) NOT NULL CHECK (factor > 0),       -- 1 หน่วยที่ขอ = กี่หน่วยขายของร้าน
  step_qty    numeric(18,3) NOT NULL CHECK (step_qty > 0),     -- ปัดขึ้นตามหน่วยขาย
  price_in    numeric(18,2) NOT NULL CHECK (price_in > 0),     -- ราคาต่อหน่วยขายตามที่กรอก
  unit_price  numeric(18,2) NOT NULL CHECK (unit_price > 0),   -- รวมภาษีแล้ว ใช้ออกคำสั่งซื้อ
  PRIMARY KEY (bid_id, line_id)
);
-- ข้อเสนอที่ส่งแล้วแก้ไม่ได้ แก้ราคา = รุ่นใหม่
DROP TRIGGER IF EXISTS rfq_bid_line_frozen ON market.rfq_bid_line;
CREATE TRIGGER rfq_bid_line_frozen BEFORE UPDATE OR DELETE ON market.rfq_bid_line FOR EACH ROW EXECUTE FUNCTION market.append_only();
CREATE TABLE IF NOT EXISTS market.rfq_award (
  line_id     uuid PRIMARY KEY REFERENCES market.rfq_line(line_id),
  rfq_id      uuid NOT NULL REFERENCES market.rfq(rfq_id),
  bid_id      uuid NOT NULL REFERENCES market.rfq_bid(bid_id),
  awarded_by  text NOT NULL,
  awarded_at  timestamptz NOT NULL DEFAULT now()
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_rfq_fk') THEN ALTER TABLE market.sale ADD CONSTRAINT sale_rfq_fk FOREIGN KEY (rfq_id) REFERENCES market.rfq(rfq_id), ADD CONSTRAINT sale_bid_fk FOREIGN KEY (bid_id) REFERENCES market.rfq_bid(bid_id), ADD CONSTRAINT sale_site_fk FOREIGN KEY (site_id) REFERENCES market.rfq_site(site_id), ADD CONSTRAINT sale_rfq_all CHECK ((rfq_id IS NULL) = (bid_id IS NULL) AND (rfq_id IS NULL) = (site_id IS NULL)); END IF;
END $$;
-- ผู้ชนะหนึ่งราย × จุดส่งหนึ่งจุด = คำสั่งซื้อเดียว กดออกใบสั่งซ้ำไม่สร้างเพิ่ม
CREATE UNIQUE INDEX IF NOT EXISTS sale_rfq_once ON market.sale (rfq_id, bid_id, site_id) WHERE rfq_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON market.ship_rate, market.weigh_ticket, market.sale_extra, market.rfq, market.rfq_line, market.rfq_site, market.rfq_bid TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.sale_trip, market.rfq_alloc, market.rfq_award TO agrolink_app;
GRANT DELETE ON market.ship_rate TO agrolink_app;
GRANT SELECT, INSERT ON market.rfq_bid_line TO agrolink_app;
GRANT USAGE ON SEQUENCE market.rfq_seq TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 6 (วัสดุก่อสร้าง)' AS result, (SELECT count(*) FROM market.category WHERE group_code = 'build') AS new_categories, (SELECT count(*) FROM market.rfq) AS rfqs,
  (SELECT count(*) FROM market.sale_trip) AS trips, (SELECT count(*) FROM market.switch s JOIN market.category k USING (category_code) WHERE k.group_code = 'build' AND s.enabled) AS new_switches_on;
