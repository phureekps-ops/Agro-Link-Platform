-- ============================================================
-- ตลาดกลางหลายหมวดสินค้า ช่วง 5 (MK5) — น้ำดื่มและน้ำแข็ง — 2026-12
--   1. หมวดน้ำถังและน้ำแข็ง 3 หมวด (ปิดไว้ก่อน) · ประเภทสินค้าขนส่งใหม่ 2 ประเภท และข้อห้ามขนร่วมกับปุ๋ย/สารเคมี · เวลาเดินทางสูงสุดของหมวด
--   2. market.slot / day_off        ช่วงเวลาส่งของสาขา: วันทำการ เวลาตัดรอบ จำนวนที่รับได้ วันหยุด
--   3. market.plan / plan_line / plan_round   รอบส่งประจำ: ทุกวัน รายสัปดาห์ รายเดือน · หนึ่งแผน × หนึ่งวัน = หนึ่งคำสั่งซื้อเท่านั้น
--   4. market.tank_type / tank_account / tank_event / tank_layer   บัญชีถังหมุนเวียนแยกตามร้าน ผู้ซื้อ จุดรับ และชนิดถัง
--   5. market.tank_pay / tank_claim   เงินมัดจำที่จ่ายจริง (ร้านเป็นผู้ถือ) และเรื่องที่รอตรวจ — แยกจากยอดขาย ค่าธรรมเนียม และส่วนแบ่ง
-- รันหลัง grant_market_tail_mk4.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.tail') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_tail_mk4.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. หมวดและประเภทสินค้าขนส่ง
ALTER TABLE procurement.transport_job DROP CONSTRAINT IF EXISTS transport_job_cargo_type_check;
ALTER TABLE procurement.transport_job ADD CONSTRAINT transport_job_cargo_type_check CHECK (cargo_type IN ('chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'));
ALTER TABLE market.category DROP CONSTRAINT IF EXISTS category_cargo_type_check;
ALTER TABLE market.category ADD CONSTRAINT category_cargo_type_check CHECK (cargo_type IN ('chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'));
INSERT INTO logistics.cargo_conflict (cargo_a, cargo_b, reason) VALUES
  ('drinking_water', 'fertilizer_input', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับน้ำดื่ม'), ('fertilizer_input', 'ice', 'ปุ๋ย/สารเคมีห้ามขนร่วมกับน้ำแข็ง'),
  ('chicken', 'ice', 'เนื้อสัตว์สดปนเปื้อนน้ำแข็งบริโภคได้'), ('ice', 'pork', 'เนื้อสัตว์สดปนเปื้อนน้ำแข็งบริโภคได้')
ON CONFLICT DO NOTHING;
ALTER TABLE market.category ADD COLUMN IF NOT EXISTS max_hours smallint CHECK (max_hours IS NULL OR max_hours BETWEEN 1 AND 72);   -- ออกจากร้านแล้วต้องถึงผู้รับภายใน (ว่าง = ไม่กำหนด)
UPDATE market.category SET cargo_type = 'drinking_water' WHERE category_code = 'packed_water' AND cargo_type = 'other';
INSERT INTO market.category (category_code, group_code, name_th, description, cargo_type, sort_order, created_by) VALUES
  ('tank_water', 'water', 'น้ำดื่มถัง', 'น้ำดื่มในถังหมุนเวียน มีบัญชีถังและมัดจำแยกจากค่าน้ำ', 'drinking_water', 11, 'system'),
  ('ice_food', 'ice', 'น้ำแข็งบริโภค', 'น้ำแข็งสำหรับดื่มและประกอบอาหาร', 'ice', 12, 'system'),
  ('ice_industry', 'ice', 'น้ำแข็งใช้งาน', 'น้ำแข็งสำหรับแช่สินค้าหรืองานอุตสาหกรรม ห้ามบริโภค', 'ice', 13, 'system')
ON CONFLICT (category_code) DO NOTHING;
INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, status, note, created_by, published_at)
SELECT v.code, 1, v.fields::jsonb, v.units, v.lots, v.expiry, 'published', 'รุ่นตั้งต้น', 'system', now()
  FROM (VALUES
    ('tank_water', '[{"key":"volume_l","label":"ปริมาตรต่อถัง","type":"number","unit":"ลิตร","required":true,"min":1,"max":100},{"key":"water_type","label":"ชนิดน้ำ","type":"select","options":["น้ำดื่ม","น้ำแร่"],"required":true},{"key":"fda_no","label":"เลขสารบบอาหาร (อย.)","type":"text","required":true,"max":30,"help":"ดูจากฉลากข้างถัง"}]', ARRAY['ถัง'], false, false),
    ('ice_food', '[{"key":"shape","label":"ชนิดน้ำแข็ง","type":"select","options":["หลอดเล็ก","หลอดใหญ่","ยูนิต","บดหรือเกล็ด","ก้อนใหญ่"],"required":true},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.5,"max":200},{"key":"fda_no","label":"เลขสารบบอาหาร (อย.)","type":"text","required":true,"max":30}]', ARRAY['กระสอบ', 'ถุง', 'ก้อน'], true, true),
    ('ice_industry', '[{"key":"shape","label":"ชนิดน้ำแข็ง","type":"select","options":["ก้อนใหญ่","บดหรือเกล็ด","หลอด"],"required":true},{"key":"net_kg","label":"น้ำหนักสุทธิต่อหน่วยขาย","type":"number","unit":"กก.","required":true,"min":0.5,"max":200}]', ARRAY['กระสอบ', 'ก้อน'], true, false)
  ) v(code, fields, units, lots, expiry)
 WHERE NOT EXISTS (SELECT 1 FROM market.category_schema s WHERE s.category_code = v.code);

-- ---------------------------------------------------------------- 2. ช่วงเวลาส่ง
CREATE TABLE IF NOT EXISTS market.slot (
  slot_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id    uuid NOT NULL REFERENCES market.branch(branch_id),
  time_from    time NOT NULL,
  time_to      time NOT NULL,
  days         smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}' CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ '{0,1,2,3,4,5,6}'::smallint[]),
  cutoff_min   smallint NOT NULL DEFAULT 720 CHECK (cutoff_min BETWEEN 0 AND 10080),   -- ตัดรอบก่อนเริ่มส่งกี่นาที
  capacity     integer CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 100000),      -- จำนวนคำสั่งซื้อต่อวัน (ว่าง = ไม่จำกัด)
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT slot_time CHECK (time_from < time_to)
);
CREATE INDEX IF NOT EXISTS slot_branch ON market.slot (branch_id) WHERE active;
CREATE TABLE IF NOT EXISTS market.day_off (
  branch_id   uuid NOT NULL REFERENCES market.branch(branch_id),
  off_date    date NOT NULL,
  reason      text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 200),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, off_date)
);

-- ---------------------------------------------------------------- 3. รอบส่งประจำ
CREATE SEQUENCE IF NOT EXISTS market.plan_seq;
CREATE TABLE IF NOT EXISTS market.plan (
  plan_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_no        text NOT NULL UNIQUE DEFAULT 'DP-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('market.plan_seq')::text, 5, '0'),
  buyer_type     text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id       uuid NOT NULL,
  buyer_name     text NOT NULL,
  seller_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id      uuid NOT NULL REFERENCES market.branch(branch_id),
  slot_id        uuid NOT NULL REFERENCES market.slot(slot_id),
  mode           text NOT NULL CHECK (mode IN ('pickup', 'seller_delivers')),
  deliver_to     jsonb,
  freq           text NOT NULL CHECK (freq IN ('daily', 'weekly', 'monthly')),
  weekdays       smallint[] NOT NULL DEFAULT '{}',
  month_day      smallint CHECK (month_day IS NULL OR month_day BETWEEN 1 AND 31),
  short_month    text NOT NULL DEFAULT 'last' CHECK (short_month IN ('skip', 'last')),   -- เดือนที่ไม่มีวันนั้น: ข้าม / ใช้วันสุดท้ายของเดือน
  starts_on      date NOT NULL,
  ends_on        date,
  -- asked รอร้านรับ · priced ร้านแจ้งค่าส่งต่อรอบ รอผู้ซื้อยืนยัน · active · ended · declined
  status         text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'priced', 'active', 'ended', 'declined')),
  shipping_fee   numeric(18,2) CHECK (shipping_fee IS NULL OR shipping_fee >= 0),
  pause_from     date,
  pause_until    date,                                              -- ว่าง = จนกว่าจะเปิดเอง
  next_date      date,                                              -- รอบถัดไปที่ยังไม่ได้สร้างคำสั่งซื้อ
  next_cut       timestamptz,                                       -- เวลาตัดรอบของรอบนั้น
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  closed_reason  text CHECK (closed_reason IS NULL OR char_length(closed_reason) <= 300),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_rule CHECK ((freq = 'weekly') = (cardinality(weekdays) > 0) AND (freq = 'monthly') = (month_day IS NOT NULL)),
  CONSTRAINT plan_days CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT plan_pause CHECK (pause_until IS NULL OR (pause_from IS NOT NULL AND pause_until >= pause_from)),
  CONSTRAINT plan_address CHECK (mode = 'pickup' OR deliver_to IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS plan_due ON market.plan (next_cut) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS plan_buyer ON market.plan (buyer_type, buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS plan_seller ON market.plan (seller_org_id, status);
CREATE INDEX IF NOT EXISTS plan_slot ON market.plan (slot_id) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS market.plan_line (
  plan_id     uuid NOT NULL REFERENCES market.plan(plan_id),
  product_id  uuid NOT NULL REFERENCES market.product(product_id),
  qty         numeric(18,3) NOT NULL CHECK (qty > 0),
  ceiling     numeric(18,2) NOT NULL CHECK (ceiling > 0),           -- ราคาต่อหน่วยสูงสุดที่ผู้ซื้อยอมให้สร้างคำสั่งซื้อเอง
  PRIMARY KEY (plan_id, product_id)
);
CREATE TABLE IF NOT EXISTS market.plan_round (
  plan_id     uuid NOT NULL REFERENCES market.plan(plan_id),
  round_date  date NOT NULL,
  -- planned แก้จำนวนเฉพาะรอบนี้ไว้ · skipped · waiting ตัดรอบแล้วแต่ยังสั่งไม่ได้ (ราคาเกินเพดาน ของไม่พอ) · ordered · missed เลยเวลาส่งโดยไม่มีคำสั่งซื้อ
  status      text NOT NULL CHECK (status IN ('planned', 'skipped', 'waiting', 'ordered', 'missed')),
  qty         jsonb,                                                -- { product_id: จำนวนเฉพาะรอบนี้ }
  ok_price    jsonb,                                                -- { product_id: ราคาที่ผู้ซื้อยอมเฉพาะรอบนี้ }
  why         text,
  detail      jsonb,
  sale_id     uuid REFERENCES market.sale(sale_id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id, round_date),
  CONSTRAINT plan_round_sale CHECK ((status = 'ordered') = (sale_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_round_sale_once ON market.plan_round (sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS plan_round_waiting ON market.plan_round (round_date) WHERE status = 'waiting';

ALTER TABLE market.quote ADD COLUMN IF NOT EXISTS slots jsonb;                       -- { branch_id: { slot_id, date } }
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES market.plan(plan_id);
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS slot_id uuid REFERENCES market.slot(slot_id);
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS deliver_date date;
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS slot_from timestamptz;
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS slot_to timestamptz;
ALTER TABLE market.sale ADD COLUMN IF NOT EXISTS ask_slot jsonb;                      -- วันและช่วงเวลาที่ร้านขอนัดใหม่
ALTER TABLE market.sale DROP CONSTRAINT IF EXISTS sale_ask_check;
ALTER TABLE market.sale ADD CONSTRAINT sale_ask_check CHECK (ask IS NULL OR ask IN ('eta', 'count', 'slot'));
CREATE UNIQUE INDEX IF NOT EXISTS sale_plan_day ON market.sale (plan_id, quote_id) WHERE plan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sale_slot ON market.sale (slot_id, deliver_date) WHERE slot_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sale_day ON market.sale (seller_org_id, deliver_date) WHERE deliver_date IS NOT NULL;

-- ---------------------------------------------------------------- 4. บัญชีถัง
CREATE TABLE IF NOT EXISTS market.tank_type (
  type_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  rate        numeric(18,2) NOT NULL CHECK (rate >= 0),             -- มัดจำต่อใบ ใช้กับคำสั่งซื้อใหม่ ของเดิมใช้อัตราเดิม
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS tank_type_id uuid REFERENCES market.tank_type(type_id);
ALTER TABLE market.product ADD COLUMN IF NOT EXISTS tank_per_unit smallint NOT NULL DEFAULT 1 CHECK (tank_per_unit BETWEEN 1 AND 100);
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS tank_type_id uuid REFERENCES market.tank_type(type_id);
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS tank_per_unit smallint;
ALTER TABLE market.sale_line ADD COLUMN IF NOT EXISTS tank_rate numeric(18,2);
ALTER TABLE market.delivery ADD COLUMN IF NOT EXISTS tank_back jsonb;                 -- { type_id: { qty, bad, note } } ถังเปล่าที่ร้านนับได้ในเที่ยวนี้
CREATE TABLE IF NOT EXISTS market.tank_account (
  account_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  buyer_type  text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id    uuid NOT NULL,
  buyer_name  text NOT NULL,
  site_key    text NOT NULL CHECK (char_length(site_key) BETWEEN 3 AND 80),
  site_name   text NOT NULL,
  type_id     uuid NOT NULL REFERENCES market.tank_type(type_id),
  qty         integer NOT NULL DEFAULT 0 CHECK (qty >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, buyer_type, buyer_id, site_key, type_id)
);
CREATE INDEX IF NOT EXISTS tank_account_buyer ON market.tank_account (buyer_type, buyer_id);
CREATE TABLE IF NOT EXISTS market.tank_event (
  event_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES market.tank_account(account_id),
  kind         text NOT NULL CHECK (kind IN ('opening', 'issue', 'return', 'lost', 'reversal')),
  qty          integer NOT NULL CHECK (qty <> 0),                   -- + ผู้ซื้อถือเพิ่ม · − ลดลง
  amount       numeric(18,2) NOT NULL,                              -- มัดจำที่ต้องมีเปลี่ยนไปเท่าไร (ตามอัตราของชุดที่ใช้)
  sale_id      uuid REFERENCES market.sale(sale_id),
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  source_id    text NOT NULL CHECK (char_length(source_id) BETWEEN 3 AND 120),
  detail       jsonb NOT NULL DEFAULT '[]',                         -- ชุดถังที่ใช้ [{ layer_id, rate, qty }]
  reversal_of  uuid REFERENCES market.tank_event(event_id),
  note         text CHECK (note IS NULL OR char_length(note) <= 300),
  actor        text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, kind, source_id),
  CONSTRAINT tank_event_reversal CHECK ((kind = 'reversal') = (reversal_of IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS tank_event_reversed ON market.tank_event (reversal_of) WHERE reversal_of IS NOT NULL;
DROP TRIGGER IF EXISTS tank_event_frozen ON market.tank_event;
CREATE TRIGGER tank_event_frozen BEFORE UPDATE OR DELETE ON market.tank_event FOR EACH ROW EXECUTE FUNCTION market.append_only();
-- ชุดถังตามอัตรามัดจำ: คืนหักชุดเก่าสุดก่อนด้วยอัตราเดิมของชุดนั้น
CREATE TABLE IF NOT EXISTS market.tank_layer (
  layer_id    bigserial PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES market.tank_account(account_id),
  event_id    uuid NOT NULL REFERENCES market.tank_event(event_id),
  rate        numeric(18,2) NOT NULL CHECK (rate >= 0),
  qty         integer NOT NULL CHECK (qty > 0),
  left_qty    integer NOT NULL CHECK (left_qty >= 0),
  CONSTRAINT tank_layer_left CHECK (left_qty <= qty)
);
CREATE INDEX IF NOT EXISTS tank_layer_open ON market.tank_layer (account_id, layer_id) WHERE left_qty > 0;

-- ---------------------------------------------------------------- 5. เงินมัดจำและเรื่องที่รอตรวจ
CREATE TABLE IF NOT EXISTS market.tank_pay (
  pay_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES market.tank_account(account_id),
  kind        text NOT NULL CHECK (kind IN ('opening', 'pay', 'refund')),   -- opening = ยอดยกมาที่ทั้งสองฝ่ายตกลง · pay ผู้ซื้อ→ร้าน · refund ร้าน→ผู้ซื้อ
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  method      text NOT NULL DEFAULT 'transfer' CHECK (method IN ('transfer', 'cash', 'opening')),
  paid_on     date NOT NULL,
  bank_ref    text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 3 AND 80),
  status      text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'confirmed', 'rejected')),
  sale_id     uuid REFERENCES market.sale(sale_id),
  payment_id  uuid REFERENCES market.payment(payment_id),            -- โอนรวมกับค่าสินค้าในสลิปเดียว ตัดสินพร้อมกัน
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_by  text,
  decided_at  timestamptz,
  CONSTRAINT tank_pay_ref CHECK (method <> 'transfer' OR bank_ref IS NOT NULL),
  CONSTRAINT tank_pay_decided CHECK ((status = 'reported') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS tank_pay_once ON market.tank_pay (account_id, kind, bank_ref) WHERE bank_ref IS NOT NULL AND status <> 'rejected';
CREATE INDEX IF NOT EXISTS tank_pay_payment ON market.tank_pay (payment_id) WHERE payment_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS market.tank_claim (
  claim_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES market.tank_account(account_id),
  -- return ผู้ซื้อว่าคืนแล้ว ร้านยังไม่นับ (รวมถังชำรุดหรือคนละยี่ห้อ) · over คืนเกินยอดค้าง · opening ยอดยกมา · lost ถังหาย ยึดมัดจำ
  kind         text NOT NULL CHECK (kind IN ('return', 'over', 'opening', 'lost')),
  side         text NOT NULL CHECK (side IN ('buyer', 'seller')),    -- ผู้แจ้ง — อีกฝ่ายเป็นผู้ตอบ
  qty          integer NOT NULL CHECK (qty > 0),
  rate         numeric(18,2) CHECK (rate IS NULL OR rate >= 0),
  held         numeric(18,2) CHECK (held IS NULL OR held >= 0),       -- opening: มัดจำที่ร้านรับไว้แล้ว
  delivery_id  uuid REFERENCES market.delivery(delivery_id),
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  file_ids     uuid[] NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn', 'escalated')),
  ok_qty       integer CHECK (ok_qty IS NULL OR ok_qty >= 0),
  answer       text CHECK (answer IS NULL OR char_length(answer) <= 500),
  decided_by   text,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  CONSTRAINT tank_claim_ok CHECK (ok_qty IS NULL OR ok_qty <= qty)
);
CREATE INDEX IF NOT EXISTS tank_claim_open ON market.tank_claim (account_id) WHERE status IN ('open', 'escalated');
CREATE INDEX IF NOT EXISTS tank_claim_team ON market.tank_claim (created_at) WHERE status = 'escalated';
CREATE UNIQUE INDEX IF NOT EXISTS tank_claim_opening ON market.tank_claim (account_id) WHERE kind = 'opening' AND status IN ('open', 'accepted');

/** ยอดเงินของบัญชีถัง: required มัดจำที่ควรมี · held เงินที่ร้านถืออยู่จริง · due บวก = ผู้ซื้อต้องจ่ายเพิ่ม ลบ = ร้านต้องคืน */
CREATE OR REPLACE VIEW market.v_tank_money AS
SELECT a.account_id, a.qty, l.required, p.got - p.back - e.lost AS held, l.required - (p.got - p.back - e.lost) AS due, p.wait_pay, p.wait_refund
  FROM market.tank_account a
  CROSS JOIN LATERAL (SELECT COALESCE(sum(x.left_qty * x.rate), 0)::numeric(18,2) AS required FROM market.tank_layer x WHERE x.account_id = a.account_id) l
  CROSS JOIN LATERAL (SELECT COALESCE(-sum(x.amount), 0)::numeric(18,2) AS lost FROM market.tank_event x WHERE x.account_id = a.account_id AND x.kind = 'lost') e
  CROSS JOIN LATERAL (SELECT COALESCE(sum(y.amount) FILTER (WHERE y.kind IN ('opening', 'pay') AND y.status = 'confirmed'), 0)::numeric(18,2) AS got, COALESCE(sum(y.amount) FILTER (WHERE y.kind = 'refund' AND y.status = 'confirmed'), 0)::numeric(18,2) AS back,
      COALESCE(sum(y.amount) FILTER (WHERE y.kind = 'pay' AND y.status = 'reported'), 0)::numeric(18,2) AS wait_pay, COALESCE(sum(y.amount) FILTER (WHERE y.kind = 'refund' AND y.status = 'reported'), 0)::numeric(18,2) AS wait_refund FROM market.tank_pay y WHERE y.account_id = a.account_id) p;

GRANT SELECT, INSERT, UPDATE ON market.slot, market.plan, market.plan_round, market.tank_type, market.tank_account, market.tank_layer, market.tank_pay, market.tank_claim TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON market.plan_line TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.day_off TO agrolink_app;
GRANT DELETE ON market.plan_round TO agrolink_app;
GRANT SELECT, INSERT ON market.tank_event TO agrolink_app;
GRANT SELECT ON market.v_tank_money TO agrolink_app;
GRANT USAGE ON SEQUENCE market.plan_seq, market.tank_layer_layer_id_seq TO agrolink_app;

SELECT 'พร้อมใช้: ตลาดหลายหมวด ช่วง 5 (น้ำดื่มและน้ำแข็ง)' AS result, (SELECT count(*) FROM market.category WHERE category_code IN ('tank_water', 'ice_food', 'ice_industry')) AS new_categories, (SELECT count(*) FROM market.plan) AS plans,
  (SELECT count(*) FROM market.tank_account) AS tank_accounts, (SELECT count(*) FROM market.switch WHERE category_code IN ('tank_water', 'ice_food', 'ice_industry') AND enabled) AS new_switches_on;
