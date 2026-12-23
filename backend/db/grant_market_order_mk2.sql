-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 2 (MK2) — ใบเสนอราคา คำสั่งซื้อ กันสต๊อก ส่งและรับของ เงิน และค่าธรรมเนียม — 2026-12
--   1. market.setting / seller_account / fee_rate   เวลาของขั้นตอน บัญชีรับเงินของร้าน และอัตราค่าธรรมเนียมรายหมวด (เริ่ม 0%)
--   2. market.quote / quote_line                    ใบเสนอราคามีเวลาหมด เก็บราคาและอัตราค่าธรรมเนียม ณ ตอนนั้น
--   3. market.sale / sale_line / sale_charge        คำสั่งซื้อแยกตามสาขา ยอดของแต่ละบรรทัดปิดเองเมื่อครบ
--   4. market.sale_alloc                            ของที่กันไว้รายล็อต
--   5. market.delivery / delivery_line              ส่งได้หลายเที่ยว รับดี ปฏิเสธ ขาด แยกจำนวน
--   6. market.sale_change                           ขอไม่ส่งส่วนที่เหลือ · คืนสินค้า · ยกเลิก — อีกฝ่ายตอบ หรือส่งทีมงานชี้ขาด
--   7. market.payment                               แจ้งโอน/คืนเงิน ผู้รับเงินเป็นผู้ยืนยัน (AgroLink ไม่รับเงินแทนใคร)
--   8. market.fee_charge                            ค่าธรรมเนียมจากผู้ขายเมื่อคำสั่งซื้อเสร็จ คืนสินค้าแล้วกลับรายการ
--   9. ส่วนแบ่งพันธมิตรจังหวัด: เพิ่มประเภท market_fee (เริ่มที่ 0%)
-- รันหลัง grant_market_core_mk1.sql และ grant_national_member_m7.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.price_set') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_core_mk1.sql ก่อน'; END IF;
  IF to_regclass('provincial.share_policy') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_national_member_m7.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ค่ากลาง
CREATE TABLE IF NOT EXISTS market.setting (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  quote_minutes  smallint NOT NULL DEFAULT 30 CHECK (quote_minutes BETWEEN 5 AND 1440),
  confirm_hours  smallint NOT NULL DEFAULT 24 CHECK (confirm_hours BETWEEN 1 AND 168),   -- ร้านต้องตอบ (และผู้ซื้อต้องยืนยันค่าส่ง) ภายใน
  pay_hours      smallint NOT NULL DEFAULT 48 CHECK (pay_hours BETWEEN 1 AND 336),       -- คำสั่งซื้อแบบจ่ายก่อนส่ง
  accept_days    smallint NOT NULL DEFAULT 3 CHECK (accept_days BETWEEN 1 AND 30),       -- ส่งถึงแล้วผู้ซื้อไม่บันทึกรับ ร้านปิดตามจำนวนที่ส่งได้
  return_days    smallint NOT NULL DEFAULT 7 CHECK (return_days BETWEEN 0 AND 60),       -- ขอคืนสินค้าได้หลังรับของ
  answer_days    smallint NOT NULL DEFAULT 2 CHECK (answer_days BETWEEN 1 AND 30),       -- คำขอไม่มีคำตอบ ส่งทีมงานได้
  fee_due_days   smallint NOT NULL DEFAULT 15 CHECK (fee_due_days BETWEEN 1 AND 90),
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO market.setting (id) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE market.branch ADD COLUMN IF NOT EXISTS pay_when text NOT NULL DEFAULT 'after' CHECK (pay_when IN ('before', 'after'));   -- จ่ายก่อนส่ง / จ่ายเมื่อรับของ

CREATE TABLE IF NOT EXISTS market.seller_account (
  org_id         uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  promptpay_id   text CHECK (promptpay_id IS NULL OR promptpay_id ~ '^(0[0-9]{9}|[0-9]{13})$'),
  bank_name      text CHECK (bank_name IS NULL OR char_length(bank_name) BETWEEN 2 AND 80),
  account_no     text CHECK (account_no IS NULL OR account_no ~ '^[0-9-]{8,20}$'),
  account_name   text NOT NULL CHECK (char_length(account_name) BETWEEN 2 AND 120),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT seller_account_any CHECK (promptpay_id IS NOT NULL OR (bank_name IS NOT NULL AND account_no IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS market.fee_rate (
  rate_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_code  text NOT NULL REFERENCES market.category(category_code),
  fee_percent    numeric(5,2) NOT NULL CHECK (fee_percent BETWEEN 0 AND 20),
  effective_from timestamptz NOT NULL DEFAULT now(),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fee_rate_now ON market.fee_rate (category_code, effective_from DESC);
DROP TRIGGER IF EXISTS fee_rate_frozen ON market.fee_rate;
CREATE TRIGGER fee_rate_frozen BEFORE UPDATE OR DELETE ON market.fee_rate FOR EACH ROW EXECUTE FUNCTION market.append_only();
CREATE OR REPLACE FUNCTION market.fee_now(p_category text) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT fee_percent FROM market.fee_rate WHERE category_code = p_category AND effective_from <= now() ORDER BY effective_from DESC, created_at DESC LIMIT 1), 0)
$$;

-- ---------------------------------------------------------------- 2. ใบเสนอราคา
CREATE TABLE IF NOT EXISTS market.quote (
  quote_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_type  text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id    uuid NOT NULL,
  deliver_to  jsonb,                                            -- ที่อยู่ส่ง (ว่างเมื่อรับเองทุกสาขา)
  modes       jsonb NOT NULL,                                   -- { branch_id: pickup | seller_delivers | buyer_arranges }
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quote_buyer ON market.quote (buyer_type, buyer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS market.quote_line (
  quote_id      uuid NOT NULL REFERENCES market.quote(quote_id) ON DELETE CASCADE,
  product_id    uuid NOT NULL REFERENCES market.product(product_id),
  branch_id     uuid NOT NULL REFERENCES market.branch(branch_id),
  qty           numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_price    numeric(18,2) NOT NULL CHECK (unit_price > 0),
  amount        numeric(18,2) NOT NULL CHECK (amount > 0),
  fee_percent   numeric(5,2) NOT NULL,
  price_set_id  uuid NOT NULL REFERENCES market.price_set(price_set_id),
  PRIMARY KEY (quote_id, product_id, branch_id)
);

-- ---------------------------------------------------------------- 3. คำสั่งซื้อ
CREATE SEQUENCE IF NOT EXISTS market.sale_seq;
CREATE TABLE IF NOT EXISTS market.sale (
  sale_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_no        text NOT NULL UNIQUE DEFAULT 'MO-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.sale_seq')::text, 5, '0'),
  quote_id       uuid NOT NULL REFERENCES market.quote(quote_id),
  seller_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id      uuid NOT NULL REFERENCES market.branch(branch_id),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id       uuid NOT NULL,
  buyer_name     text NOT NULL,
  mode           text NOT NULL CHECK (mode IN ('pickup', 'seller_delivers', 'buyer_arranges')),
  deliver_to     jsonb,
  pay_when       text NOT NULL CHECK (pay_when IN ('before', 'after')),
  -- placed รอร้านยืนยัน · priced ร้านแจ้งค่าส่งแล้วรอผู้ซื้อยืนยัน · confirmed · completed · rejected/cancelled/expired
  status         text NOT NULL DEFAULT 'placed' CHECK (status IN ('placed', 'priced', 'confirmed', 'completed', 'rejected', 'cancelled', 'expired')),
  hold_until     timestamptz,                                   -- placed/priced: เลยเวลานี้คืนของอัตโนมัติ
  pay_by         timestamptz,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  closed_reason  text CHECK (closed_reason IS NULL OR char_length(closed_reason) <= 300),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  confirmed_at   timestamptz,
  completed_at   timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (quote_id, branch_id),
  CONSTRAINT sale_hold CHECK ((status IN ('placed', 'priced')) = (hold_until IS NOT NULL)),
  CONSTRAINT sale_address CHECK (mode = 'pickup' OR deliver_to IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS sale_seller ON market.sale (seller_org_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS sale_buyer ON market.sale (buyer_type, buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sale_hold_idx ON market.sale (hold_until) WHERE hold_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.sale_line (
  line_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id       uuid NOT NULL REFERENCES market.sale(sale_id),
  product_id    uuid NOT NULL REFERENCES market.product(product_id),
  category_code text NOT NULL,
  sku           text NOT NULL,
  name          text NOT NULL,
  unit          text NOT NULL,
  weight_kg     numeric(18,3),
  spec          jsonb NOT NULL,                                 -- ข้อมูลสินค้า ณ ตอนสั่ง พร้อมชื่อช่อง
  qty           numeric(18,3) NOT NULL CHECK (qty > 0),
  unit_price    numeric(18,2) NOT NULL CHECK (unit_price > 0),
  fee_percent   numeric(5,2) NOT NULL,
  moving_qty    numeric(18,3) NOT NULL DEFAULT 0 CHECK (moving_qty >= 0),      -- ส่งออกแล้วยังไม่บันทึกรับ
  accepted_qty  numeric(18,3) NOT NULL DEFAULT 0 CHECK (accepted_qty >= 0),
  dropped_qty   numeric(18,3) NOT NULL DEFAULT 0 CHECK (dropped_qty >= 0),     -- ตกลงกันว่าไม่ส่งแล้ว
  returned_qty  numeric(18,3) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  UNIQUE (sale_id, product_id),
  CONSTRAINT sale_line_sum CHECK (moving_qty + accepted_qty + dropped_qty <= qty),
  CONSTRAINT sale_line_return CHECK (returned_qty <= accepted_qty)
);
CREATE TABLE IF NOT EXISTS market.sale_charge (
  charge_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id     uuid NOT NULL REFERENCES market.sale(sale_id),
  kind        text NOT NULL CHECK (kind IN ('shipping', 'deposit', 'install', 'other')),     -- ไม่อยู่ในฐานค่าธรรมเนียม · deposit = มัดจำที่ผู้ขายถือไว้
  label       text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 120),
  amount      numeric(18,2) NOT NULL CHECK (amount >= 0),
  waived      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sale_charge_shipping ON market.sale_charge (sale_id) WHERE kind = 'shipping';
CREATE INDEX IF NOT EXISTS sale_charge_sale ON market.sale_charge (sale_id);

-- ---------------------------------------------------------------- 4. ของที่กันไว้
CREATE TABLE IF NOT EXISTS market.sale_alloc (
  line_id  uuid NOT NULL REFERENCES market.sale_line(line_id),
  lot_id   uuid NOT NULL REFERENCES market.lot(lot_id),
  qty      numeric(18,3) NOT NULL CHECK (qty >= 0),
  PRIMARY KEY (line_id, lot_id)
);
CREATE INDEX IF NOT EXISTS sale_alloc_lot ON market.sale_alloc (lot_id) WHERE qty > 0;

-- ---------------------------------------------------------------- 5. การส่งและรับของ
CREATE TABLE IF NOT EXISTS market.delivery (
  delivery_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id        uuid NOT NULL REFERENCES market.sale(sale_id),
  trip_no        smallint NOT NULL,
  status         text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'arrived', 'received')),
  vehicle        text CHECK (vehicle IS NULL OR char_length(vehicle) <= 60),
  driver         text CHECK (driver IS NULL OR char_length(driver) <= 120),
  driver_phone   text CHECK (driver_phone IS NULL OR driver_phone ~ '^\+?[0-9]{9,12}$'),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  receiver_name  text CHECK (receiver_name IS NULL OR char_length(receiver_name) BETWEEN 2 AND 120),
  request_id     text,
  sent_by        text NOT NULL,
  sent_at        timestamptz NOT NULL DEFAULT now(),
  arrived_at     timestamptz,
  received_at    timestamptz,
  received_by    text,                                          -- buyer = ผู้ซื้อบันทึก · seller = ร้านปิดตามที่ส่งหลังครบเวลา
  UNIQUE (sale_id, trip_no),
  CONSTRAINT delivery_received CHECK ((status = 'received') = (received_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS delivery_once ON market.delivery (sale_id, request_id) WHERE request_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.delivery_line (
  delivery_id   uuid NOT NULL REFERENCES market.delivery(delivery_id),
  line_id       uuid NOT NULL REFERENCES market.sale_line(line_id),
  lot_id        uuid NOT NULL REFERENCES market.lot(lot_id),
  qty_sent      numeric(18,3) NOT NULL CHECK (qty_sent > 0),
  qty_accepted  numeric(18,3) CHECK (qty_accepted >= 0),
  qty_rejected  numeric(18,3) CHECK (qty_rejected >= 0),
  qty_missing   numeric(18,3) CHECK (qty_missing >= 0),
  qty_restocked numeric(18,3) NOT NULL DEFAULT 0 CHECK (qty_restocked >= 0),   -- ของที่ถูกปฏิเสธแล้วร้านรับกลับเข้าสต๊อก
  qty_back      numeric(18,3) NOT NULL DEFAULT 0 CHECK (qty_back >= 0),         -- ของที่คืนหลังรับแล้วเข้าสต๊อก
  reason        text CHECK (reason IS NULL OR char_length(reason) <= 300),
  PRIMARY KEY (delivery_id, line_id, lot_id),
  CONSTRAINT delivery_line_sum CHECK (qty_accepted IS NULL OR qty_accepted + qty_rejected + qty_missing = qty_sent),
  CONSTRAINT delivery_line_back CHECK (qty_restocked <= COALESCE(qty_rejected, 0) AND qty_back <= COALESCE(qty_accepted, 0))
);

-- ---------------------------------------------------------------- 6. คำขอเปลี่ยนแปลง
CREATE TABLE IF NOT EXISTS market.sale_change (
  change_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id       uuid NOT NULL REFERENCES market.sale(sale_id),
  kind          text NOT NULL CHECK (kind IN ('drop', 'return', 'cancel')),
  side          text NOT NULL CHECK (side IN ('buyer', 'seller')),
  lines         jsonb NOT NULL DEFAULT '[]',                    -- [{ line_id, qty }] ที่ขอ
  agreed        jsonb,                                          -- ที่ตกลงหรือทีมงานตัดสิน
  waive_shipping boolean NOT NULL DEFAULT false,
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn', 'escalated')),
  answer        text CHECK (answer IS NULL OR char_length(answer) <= 500),
  decided_by    text,                                           -- buyer · seller · team:<ชื่อ>
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  escalated_at  timestamptz,
  decided_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS sale_change_one ON market.sale_change (sale_id) WHERE status IN ('open', 'escalated');
CREATE INDEX IF NOT EXISTS sale_change_team ON market.sale_change (escalated_at) WHERE status = 'escalated';

-- ---------------------------------------------------------------- 7. เงิน
CREATE TABLE IF NOT EXISTS market.payment (
  payment_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id     uuid NOT NULL REFERENCES market.sale(sale_id),
  kind        text NOT NULL CHECK (kind IN ('pay', 'refund')),  -- pay ผู้ซื้อ→ผู้ขาย · refund ผู้ขาย→ผู้ซื้อ
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  method      text NOT NULL DEFAULT 'transfer' CHECK (method IN ('transfer', 'cash')),
  paid_on     date NOT NULL,
  bank_ref    text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  status      text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected')),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_by  text,
  decided_at  timestamptz,
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 300),
  CONSTRAINT payment_ref CHECK (method = 'cash' OR bank_ref IS NOT NULL),
  CONSTRAINT payment_decided CHECK ((status = 'reported') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_ref_once ON market.payment (sale_id, kind, bank_ref) WHERE bank_ref IS NOT NULL AND status <> 'rejected';
CREATE INDEX IF NOT EXISTS payment_ref_idx ON market.payment (bank_ref) WHERE bank_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.sale_file (
  sale_id     uuid NOT NULL REFERENCES market.sale(sale_id),
  file_id     uuid NOT NULL REFERENCES storage.file_object(file_id),
  purpose     text NOT NULL CHECK (purpose IN ('payment', 'delivery', 'receive', 'change')),
  ref_id      uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sale_id, file_id)
);
-- ยอดของคำสั่งซื้อ: สินค้า = (สั่ง − ตกลงไม่ส่ง − คืน) × ราคา ปัดครึ่งขึ้นต่อบรรทัด
CREATE OR REPLACE VIEW market.v_sale_money AS
SELECT s.sale_id, g.goods, c.charges, c.deposit, g.goods + c.charges AS total, p.paid, p.pending, g.goods + c.charges - p.paid AS balance
  FROM market.sale s
  CROSS JOIN LATERAL (SELECT COALESCE(sum(round((l.qty - l.dropped_qty - l.returned_qty) * l.unit_price, 2)), 0) AS goods FROM market.sale_line l WHERE l.sale_id = s.sale_id) g
  CROSS JOIN LATERAL (SELECT COALESCE(sum(amount) FILTER (WHERE NOT waived), 0) AS charges, COALESCE(sum(amount) FILTER (WHERE NOT waived AND kind = 'deposit'), 0) AS deposit FROM market.sale_charge x WHERE x.sale_id = s.sale_id) c
  CROSS JOIN LATERAL (SELECT COALESCE(sum(CASE WHEN y.kind = 'pay' THEN amount ELSE -amount END) FILTER (WHERE y.status = 'confirmed'), 0) AS paid, count(*) FILTER (WHERE y.status = 'reported') AS pending FROM market.payment y WHERE y.sale_id = s.sale_id) p;

-- ---------------------------------------------------------------- 8. ค่าธรรมเนียม
CREATE SEQUENCE IF NOT EXISTS market.fee_seq;
CREATE TABLE IF NOT EXISTS market.fee_charge (
  charge_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_no      text NOT NULL UNIQUE DEFAULT 'MF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.fee_seq')::text, 5, '0'),
  sale_id        uuid NOT NULL REFERENCES market.sale(sale_id),
  seller_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  base_amount    numeric(18,2) NOT NULL CHECK (base_amount > 0),
  fee_amount     numeric(18,2) NOT NULL CHECK (fee_amount > 0),
  status         text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'reported', 'paid', 'waived', 'reversed')),
  due_date       date NOT NULL,
  paid_on        date,
  bank_ref       text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  reported_at    timestamptz,
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  credit_amount  numeric(18,2) CHECK (credit_amount IS NULL OR credit_amount > 0),      -- เก็บไปแล้วต้องคืนร้าน (คืนสินค้าภายหลัง)
  credit_ref     text,
  credited_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fee_charge_one ON market.fee_charge (sale_id) WHERE status <> 'reversed';
CREATE INDEX IF NOT EXISTS fee_charge_seller ON market.fee_charge (seller_org_id, status);

GRANT SELECT, UPDATE ON market.setting TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON market.seller_account, market.quote, market.sale, market.sale_line, market.sale_charge, market.sale_alloc, market.delivery, market.delivery_line, market.sale_change, market.payment, market.fee_charge TO agrolink_app;
GRANT SELECT, INSERT ON market.fee_rate, market.quote_line, market.sale_file TO agrolink_app;
GRANT DELETE ON market.quote TO agrolink_app;
GRANT SELECT ON market.v_sale_money TO agrolink_app;
GRANT USAGE ON SEQUENCE market.sale_seq, market.fee_seq TO agrolink_app;
GRANT EXECUTE ON FUNCTION market.fee_now(text) TO agrolink_app;

-- งานเรียกรถที่มาจากเที่ยวส่งของตลาดใหม่
ALTER TABLE procurement.transport_job DROP CONSTRAINT IF EXISTS transport_job_source_type_check;
ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_source_type_check CHECK (source_type IN ('direct', 'marketplace', 'market'));
CREATE UNIQUE INDEX IF NOT EXISTS transport_job_market_active ON procurement.transport_job (source_ref) WHERE source_type = 'market' AND status <> 'cancelled';

-- ---------------------------------------------------------------- 9. ส่วนแบ่งพันธมิตรจังหวัด
ALTER TABLE provincial.share_rule DROP CONSTRAINT IF EXISTS share_rule_revenue_type_check;
ALTER TABLE provincial.share_rule ADD CONSTRAINT share_rule_revenue_type_check CHECK (revenue_type IN ('procurement_fee', 'insurance_fee', 'seller_fee', 'transport_fee', 'coop_sale_fee', 'machinery_fee', 'carrier_membership', 'market_fee', 'booking_fee'));
ALTER TABLE provincial.statement_line DROP CONSTRAINT IF EXISTS statement_line_revenue_type_check;
ALTER TABLE provincial.statement_line ADD CONSTRAINT statement_line_revenue_type_check CHECK (revenue_type IS NULL OR revenue_type IN ('procurement_fee', 'insurance_fee', 'seller_fee', 'transport_fee', 'coop_sale_fee', 'machinery_fee', 'carrier_membership', 'market_fee', 'booking_fee'));
INSERT INTO provincial.share_rule (revenue_type, share_percent, effective_from, created_by, note)
SELECT 'market_fee', 0, DATE '2020-01-01', 'migration', 'ค่าเริ่มต้น — ทีมงานตั้งอัตราจริงในหน้าแอดมิน'
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_rule WHERE revenue_type = 'market_fee' AND agent_org_id IS NULL);
INSERT INTO provincial.share_policy (revenue_type, version_no, mode, effective_from, created_by, note)
SELECT 'market_fee', 1, 'payer', DATE '2020-01-01', 'migration', 'ตั้งต้น — ฝั่งผู้ขายฝั่งเดียว'
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_policy WHERE revenue_type = 'market_fee');

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 2' AS result, (SELECT count(*) FROM market.sale) AS sales, (SELECT count(*) FROM market.fee_rate WHERE fee_percent > 0) AS fee_rates_over_zero,
  (SELECT count(*) FROM market.switch WHERE enabled) AS switches_on;
