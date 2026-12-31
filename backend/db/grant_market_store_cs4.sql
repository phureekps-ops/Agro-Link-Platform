-- ห้องเย็นและร้านสมาชิก รอบ 4 (Smart Cold Storage LINE Commerce SDS v1.0 · CS08 CS09 CS10 · T05 T07): จับคู่เงินเข้ากับสลิป และรอบส่งรายจังหวัดที่ลูกค้าจองได้
-- รันหลัง grant_market_store_cs3.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่แก้การจ่ายเงิน คำสั่งซื้อ หรือรอบส่งเดิม
--   AgroLink ไม่ถือเงิน ไม่โอนและไม่ตัดเงินเอง: ร้านใส่รายการเงินเข้าจากบัญชีของตัวเอง ระบบช่วยเทียบและกันใช้ซ้ำ
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.pick_event') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_store_cs3.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. รายการเงินเข้าจริงในบัญชีของร้าน · เลขอ้างอิงเดียวกันในบัญชีเดียวกันมีได้ครั้งเดียว
CREATE TABLE IF NOT EXISTS market.money_rule (
  org_id     uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  match_only boolean NOT NULL DEFAULT false,                        -- เงินโอนต้องเทียบกับรายการเงินเข้าก่อนจึงนับว่าจ่ายแล้ว
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS market.receipt (
  receipt_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  account     text NOT NULL CHECK (char_length(account) BETWEEN 1 AND 60),
  received_on date NOT NULL,
  received_at time,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  bank_ref    text NOT NULL CHECK (char_length(bank_ref) BETWEEN 3 AND 80),
  payer       text CHECK (char_length(payer) <= 200),
  source      text NOT NULL CHECK (source IN ('manual', 'file')),
  kind        text NOT NULL DEFAULT 'unknown' CHECK (kind IN ('unknown', 'excess', 'late')), -- ส่วนที่เหลือคืออะไร
  about_sale  uuid REFERENCES market.sale(sale_id),
  void_reason text CHECK (char_length(void_reason) BETWEEN 3 AND 300),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_once ON market.receipt (org_id, account, upper(bank_ref)) WHERE void_reason IS NULL;
CREATE INDEX IF NOT EXISTS receipt_day ON market.receipt (org_id, received_on DESC);
-- เงินเข้ารายการหนึ่งใช้กับการจ่ายของคำสั่งซื้อใดเท่าไร · การจ่ายหนึ่งครั้งใช้เงินเข้าได้รายการเดียว
CREATE TABLE IF NOT EXISTS market.receipt_use (
  payment_id uuid PRIMARY KEY REFERENCES market.payment(payment_id),
  receipt_id uuid NOT NULL REFERENCES market.receipt(receipt_id),
  sale_id    uuid NOT NULL REFERENCES market.sale(sale_id),
  amount     numeric(18,2) NOT NULL CHECK (amount > 0),
  claimed    numeric(18,2),                                         -- ยอดที่ลูกค้าแจ้ง ถ้าต่างจากที่เข้าจริง
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS receipt_use_receipt ON market.receipt_use (receipt_id);
-- คืนเงินส่วนที่ไม่ได้ใช้: ผู้ขอกับผู้อนุมัติคนละคน (ร้านที่มีเจ้าของคนเดียว บันทึกว่าอนุมัติเอง)
CREATE TABLE IF NOT EXISTS market.receipt_out (
  out_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES market.receipt(receipt_id),
  amount     numeric(18,2) NOT NULL CHECK (amount > 0),
  pay_to     text NOT NULL CHECK (char_length(pay_to) BETWEEN 3 AND 200),
  reason     text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  status     text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'approved', 'paid', 'rejected')),
  request_id text,
  asked_by   text NOT NULL,
  asked_at   timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  decided_at timestamptz,
  self_ok    boolean NOT NULL DEFAULT false,
  answer     text CHECK (char_length(answer) <= 300),
  out_ref    text CHECK (char_length(out_ref) BETWEEN 3 AND 80),
  out_on     date,
  paid_by    text,
  CHECK ((status = 'paid') = (out_ref IS NOT NULL AND out_on IS NOT NULL)),
  CHECK ((status = 'asked') = (decided_by IS NULL)),
  CHECK (status NOT IN ('approved', 'paid') OR decided_by <> asked_by OR self_ok)
);
CREATE INDEX IF NOT EXISTS receipt_out_receipt ON market.receipt_out (receipt_id);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_out_once ON market.receipt_out (receipt_id, request_id) WHERE request_id IS NOT NULL;
-- ลูกค้าโอนแล้วแต่คำสั่งซื้อปิดไปก่อน: เข้าคิวตรวจ ไม่เปิดคำสั่งซื้อหรือกันของให้ใหม่เอง
CREATE TABLE IF NOT EXISTS market.late_claim (
  claim_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id    uuid NOT NULL REFERENCES market.sale(sale_id),
  amount     numeric(18,2) NOT NULL CHECK (amount > 0),
  bank_ref   text NOT NULL CHECK (char_length(bank_ref) BETWEEN 3 AND 80),
  paid_on    date NOT NULL,
  pay_to     text NOT NULL CHECK (char_length(pay_to) BETWEEN 3 AND 200), -- บัญชีที่ให้คืนเงิน
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'found', 'rejected')),
  receipt_id uuid REFERENCES market.receipt(receipt_id),
  reason     text CHECK (char_length(reason) <= 300),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'found') = (receipt_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS late_claim_open ON market.late_claim (sale_id) WHERE status = 'open';

-- ---------------------------------------------------------------- 2. รอบส่งที่เปิดให้ลูกค้าจอง (ต่อจาก market.ship_round เดิม): เฉพาะเที่ยวที่ร้านยืนยันว่าออกแน่นอน
CREATE TABLE IF NOT EXISTS market.ship_offer (
  round_id    uuid PRIMARY KEY REFERENCES market.ship_round(round_id),
  provinces   text[] NOT NULL CHECK (cardinality(provinces) BETWEEN 1 AND 77),
  capacity_kg numeric(12,3) NOT NULL CHECK (capacity_kg > 0),
  temp_min_c  numeric(4,1),
  temp_max_c  numeric(4,1),                                         -- ว่างทั้งคู่ = รถไม่ควบคุมอุณหภูมิ
  price_by    text NOT NULL CHECK (price_by IN ('order', 'kg')),
  price       numeric(12,2) NOT NULL CHECK (price >= 0),
  min_charge  numeric(12,2) NOT NULL DEFAULT 0 CHECK (min_charge >= 0),
  arrive_from timestamptz NOT NULL,
  arrive_to   timestamptz NOT NULL,
  live        boolean NOT NULL DEFAULT true,
  updated_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((temp_min_c IS NULL) = (temp_max_c IS NULL) AND (temp_min_c IS NULL OR temp_min_c <= temp_max_c)),
  CHECK (arrive_from < arrive_to)
);
CREATE INDEX IF NOT EXISTS sale_trip ON market.sale ((ship_quote->>'round_id')) WHERE ship_quote->>'via' = 'trip';
-- อุณหภูมิตู้ตอนรถออกจากคลัง (รถของร้านเอง)
ALTER TABLE market.ship_load ADD COLUMN IF NOT EXISTS temp_out numeric(4,1);
COMMIT;

GRANT SELECT, INSERT, UPDATE ON market.money_rule, market.receipt, market.receipt_out, market.late_claim, market.ship_offer TO agrolink_app;
GRANT SELECT, INSERT ON market.receipt_use TO agrolink_app;
SELECT 'พร้อมใช้: ห้องเย็นและร้านสมาชิก รอบ 4' AS result, (SELECT count(*) FROM market.ship_offer) AS offers;
