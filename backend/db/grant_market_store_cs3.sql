-- ห้องเย็นและร้านสมาชิก รอบ 3 (Smart Cold Storage LINE Commerce SDS v1.0 · CS06 CS07 · T06): ตำแหน่งเก็บ · ใบหยิบ · สแกนล็อต · ของที่จัดไว้แล้วรอคืน
-- รันหลัง grant_market_store_cs2.sql · รันซ้ำได้ · เพิ่มอย่างเดียว ไม่เปลี่ยนยอดล็อต ยอดกันไว้ หรือคำสั่งซื้อเดิม
--   ยอดขายได้คิดจากล็อตเหมือนเดิม (on_hand - reserved) · ของที่หยิบมาจัดไว้แล้วยังนับอยู่ในยอดกันไว้ ไม่หักซ้ำ
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.store_draft') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_store_cs2.sql ก่อน'; END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '10s';
-- ---------------------------------------------------------------- 1. ช่องเก็บของสาขา และของในแต่ละช่อง (ของที่เหลือจากยอดล็อต = ยังไม่ระบุช่อง)
CREATE TABLE IF NOT EXISTS market.bin (
  bin_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES identity.organization(org_id),
  branch_id  uuid NOT NULL REFERENCES market.branch(branch_id),
  code       text NOT NULL CHECK (code ~ '^[A-Z0-9ก-๙][A-Z0-9ก-๙.-]{0,19}$'),
  room       text CHECK (char_length(room) BETWEEN 1 AND 60),
  temp_c     numeric(4,1) CHECK (temp_c BETWEEN -60 AND 40),          -- อุณหภูมิที่ตั้งไว้ของช่องหรือห้อง
  active     boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, code)
);
CREATE TABLE IF NOT EXISTS market.lot_bin (
  lot_id uuid NOT NULL REFERENCES market.lot(lot_id),
  bin_id uuid NOT NULL REFERENCES market.bin(bin_id),
  qty    numeric(18,3) NOT NULL CHECK (qty >= 0),
  PRIMARY KEY (lot_id, bin_id)
);
CREATE INDEX IF NOT EXISTS lot_bin_bin ON market.lot_bin (bin_id) WHERE qty > 0;
CREATE TABLE IF NOT EXISTS market.bin_move (
  move_id    bigserial PRIMARY KEY,
  lot_id     uuid NOT NULL REFERENCES market.lot(lot_id),
  from_bin   uuid REFERENCES market.bin(bin_id),
  to_bin     uuid REFERENCES market.bin(bin_id),
  qty        numeric(18,3) NOT NULL CHECK (qty > 0),
  request_id text,
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_bin IS DISTINCT FROM to_bin)
);
CREATE UNIQUE INDEX IF NOT EXISTS bin_move_once ON market.bin_move (lot_id, request_id) WHERE request_id IS NOT NULL;
-- สาขาที่บังคับหยิบและสแกนให้ครบก่อนส่ง (เริ่มที่ไม่บังคับ)
CREATE TABLE IF NOT EXISTS market.pick_rule (
  branch_id  uuid PRIMARY KEY REFERENCES market.branch(branch_id),
  required   boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 2. ของที่หยิบแล้ว: qty = จัดไว้รอส่ง · back_qty = คำสั่งซื้อไม่ใช้แล้ว รอตรวจสภาพก่อนกลับเข้าช่อง (ยังกันไว้ ไม่กลับไปขายเอง)
CREATE TABLE IF NOT EXISTS market.pick_stage (
  line_id   uuid NOT NULL REFERENCES market.sale_line(line_id),
  lot_id    uuid NOT NULL REFERENCES market.lot(lot_id),
  qty       numeric(18,3) NOT NULL DEFAULT 0 CHECK (qty >= 0),
  back_qty  numeric(18,3) NOT NULL DEFAULT 0 CHECK (back_qty >= 0),
  picked_by text NOT NULL,
  picked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, lot_id)
);
CREATE INDEX IF NOT EXISTS pick_stage_lot ON market.pick_stage (lot_id) WHERE qty > 0 OR back_qty > 0;
-- ประวัติการหยิบ: ใคร ล็อตไหน จากช่องไหน เปลี่ยนล็อตเพราะอะไร · แก้และลบไม่ได้
CREATE TABLE IF NOT EXISTS market.pick_event (
  event_id   bigserial PRIMARY KEY,
  sale_id    uuid NOT NULL REFERENCES market.sale(sale_id),
  line_id    uuid NOT NULL REFERENCES market.sale_line(line_id),
  lot_id     uuid NOT NULL REFERENCES market.lot(lot_id),
  bin_id     uuid REFERENCES market.bin(bin_id),
  kind       text NOT NULL CHECK (kind IN ('pick', 'undo', 'swap', 'short', 'refill', 'back_ok', 'back_bad')),
  qty        numeric(18,3) NOT NULL CHECK (qty > 0),
  reason     text CHECK (char_length(reason) <= 300),
  request_id text,
  actor      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pick_event_sale ON market.pick_event (sale_id, event_id);
CREATE UNIQUE INDEX IF NOT EXISTS pick_event_once ON market.pick_event (sale_id, request_id) WHERE request_id IS NOT NULL;
CREATE OR REPLACE FUNCTION market.pick_event_frozen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'pick_event is append only'; END $$;
DROP TRIGGER IF EXISTS pick_event_frozen ON market.pick_event;
CREATE TRIGGER pick_event_frozen BEFORE UPDATE OR DELETE ON market.pick_event FOR EACH ROW EXECUTE FUNCTION market.pick_event_frozen();

-- ---------------------------------------------------------------- 3. ยอดล็อตลดจากทางอื่น (ส่งโดยไม่ใช้ใบหยิบ ขายหน้าแผง ของเสีย นับใหม่): ของในช่องรวมกันต้องไม่เกินที่มีจริง
CREATE OR REPLACE FUNCTION market.lot_bin_fit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE over numeric; b record;
BEGIN
  SELECT COALESCE((SELECT sum(qty) FROM market.lot_bin WHERE lot_id = NEW.lot_id), 0) + COALESCE((SELECT sum(qty + back_qty) FROM market.pick_stage WHERE lot_id = NEW.lot_id), 0) - NEW.on_hand INTO over;
  IF over <= 0 THEN RETURN NULL; END IF;
  FOR b IN SELECT x.bin_id, x.qty FROM market.lot_bin x JOIN market.bin n USING (bin_id) WHERE x.lot_id = NEW.lot_id AND x.qty > 0 ORDER BY n.code LOOP
    EXIT WHEN over <= 0;
    UPDATE market.lot_bin SET qty = qty - LEAST(b.qty, over) WHERE lot_id = NEW.lot_id AND bin_id = b.bin_id;
    over := over - LEAST(b.qty, over);
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS lot_bin_fit ON market.lot;
CREATE TRIGGER lot_bin_fit AFTER UPDATE OF on_hand ON market.lot FOR EACH ROW WHEN (NEW.on_hand < OLD.on_hand) EXECUTE FUNCTION market.lot_bin_fit();

-- ---------------------------------------------------------------- 4. ลูกค้าที่ต้องการอายุคงเหลือขั้นต่ำ ณ วันส่ง (วัน) · ว่าง = ไม่กำหนด
ALTER TABLE market.store_member ADD COLUMN IF NOT EXISTS min_days integer CHECK (min_days BETWEEN 1 AND 730);
COMMIT;

GRANT SELECT, INSERT, UPDATE ON market.bin, market.lot_bin, market.pick_rule, market.pick_stage TO agrolink_app;
GRANT SELECT, INSERT ON market.bin_move, market.pick_event TO agrolink_app;
GRANT USAGE ON SEQUENCE market.bin_move_move_id_seq, market.pick_event_event_id_seq TO agrolink_app;
SELECT 'พร้อมใช้: ห้องเย็นและร้านสมาชิก รอบ 3' AS result, (SELECT count(*) FROM market.bin) AS bins;
