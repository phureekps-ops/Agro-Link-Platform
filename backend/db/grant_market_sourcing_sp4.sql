-- จัดซื้ออัจฉริยะ ช่วง 4: นำร่องทีละกลุ่ม (Smart Procurement & Logistics SDS V1.1 · Phase 4)
-- รันหลัง grant_market_sourcing_sp3.sql · รันซ้ำได้ · ไม่เปลี่ยนสถานะเปิดปิดเดิม: sourcing_pilot เริ่มที่ false = เปิดแล้วทุกคนใช้ได้เหมือนเดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('market.tail_group') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp3.sql ก่อน'; END IF;
END $$;

ALTER TABLE market.setting ADD COLUMN IF NOT EXISTS sourcing_pilot boolean NOT NULL DEFAULT false;   -- true = ใช้รายการซื้อได้เฉพาะผู้ซื้อในกลุ่มนำร่องที่เปิดอยู่

CREATE TABLE IF NOT EXISTS market.pilot (
  pilot_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE,                                                       -- กลุ่มตั้งต้นจาก SDS (ใช้กันสร้างซ้ำตอนรันไฟล์อีกครั้ง)
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  origins     text[] NOT NULL DEFAULT '{}',                                      -- จังหวัดของร้านและตู้ (รหัส TH-xx) ว่าง = ทุกจังหวัด
  dests       text[] NOT NULL DEFAULT '{}',                                      -- จังหวัดที่ส่งของได้ ว่าง = ทุกจังหวัด
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'paused', 'ended')),
  note        text CHECK (note IS NULL OR char_length(note) <= 500),
  opened_at   timestamptz,
  ended_at    timestamptz,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS market.pilot_buyer (
  pilot_id    uuid NOT NULL REFERENCES market.pilot(pilot_id) ON DELETE CASCADE,
  buyer_type  text NOT NULL CHECK (buyer_type IN ('farmer', 'organization')),
  buyer_id    uuid NOT NULL,
  buyer_name  text NOT NULL,
  added_by    text NOT NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pilot_id, buyer_type, buyer_id)
);
CREATE INDEX IF NOT EXISTS pilot_buyer_who ON market.pilot_buyer (buyer_type, buyer_id);
-- สิ่งที่คนต้องอนุมัติหรือทดลองเอง (รายการอยู่ใน lib/marketPilot.js) ไม่มีแถว = ยังไม่ได้ทำ
CREATE TABLE IF NOT EXISTS market.pilot_check (
  pilot_id    uuid NOT NULL REFERENCES market.pilot(pilot_id) ON DELETE CASCADE,
  key         text NOT NULL,
  state       text NOT NULL CHECK (state IN ('ok', 'fail')),
  note        text CHECK (note IS NULL OR char_length(note) <= 500),
  decided_by  text NOT NULL,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pilot_id, key)
);
ALTER TABLE market.buy_list ADD COLUMN IF NOT EXISTS pilot_id uuid REFERENCES market.pilot(pilot_id);
CREATE INDEX IF NOT EXISTS buy_list_pilot ON market.buy_list (pilot_id) WHERE pilot_id IS NOT NULL;

-- กลุ่มตั้งต้นตามเอกสาร เป็นร่างทั้งหมด แก้จังหวัดและชื่อได้ในแอดมิน
INSERT INTO market.pilot (code, name, origins, dests, created_by) VALUES
  ('talaad-thai', 'ตลาดไท', ARRAY['TH-13'], '{}', 'system'),
  ('mahachai', 'มหาชัย', ARRAY['TH-74'], '{}', 'system'),
  ('isan', 'เส้นทางอีสาน', '{}', ARRAY['TH-30','TH-31','TH-32','TH-33','TH-34','TH-35','TH-36','TH-37','TH-38','TH-39','TH-40','TH-41','TH-42','TH-43','TH-44','TH-45','TH-46','TH-47','TH-48','TH-49'], 'system')
ON CONFLICT (code) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON market.pilot, market.pilot_check TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON market.pilot_buyer TO agrolink_app;
GRANT DELETE ON market.pilot_check TO agrolink_app;

SELECT 'พร้อมใช้: จัดซื้ออัจฉริยะ ช่วง 4' AS result, (SELECT sourcing_open FROM market.setting WHERE id = 1) AS sourcing_open, (SELECT sourcing_pilot FROM market.setting WHERE id = 1) AS sourcing_pilot, (SELECT count(*) FROM market.pilot) AS pilots;
