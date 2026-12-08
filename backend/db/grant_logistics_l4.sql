-- ============================================================
-- ระบบขนส่งกลาง L4 — คะแนนผู้ขนส่ง (Carrier Scorecard) — 2026-12
--   คะแนนคำนวณจากข้อมูลจริงของ L1–L3 (ไม่ต้องกรอกเพิ่ม) ย้อนหลัง 180 วัน:
--     ถึงตรงคิวลงสินค้า / ไม่มาตามนัด · ออกรับสินค้าภายในช่วงรับ · จัดรถทันก่อนหมดช่วงรับ · น้ำหนักขาดเกินเกณฑ์ (ใบชั่งต้นทาง/ปลายทาง) ·
--     มีตำแหน่ง GPS ระหว่างขนส่ง · คะแนนความพึงพอใจจากผู้จ่ายค่าขนส่งและผู้รับสินค้า (ตารางนี้)
--   ผู้จ่าย/ผู้ซื้อเห็นเฉพาะคะแนนรวมและองค์ประกอบ (ไม่เห็นความเห็นรายเที่ยว) · ผู้ขนส่งเห็นความเห็นของตนและตอบกลับได้ · ทีมงานเห็นทั้งหมด
-- รันหลัง grant_logistics_l3.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;

CREATE TABLE IF NOT EXISTS procurement.transport_trip_rating (
  rating_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id       uuid NOT NULL REFERENCES procurement.transport_trip(trip_id),
  carrier_org_id uuid NOT NULL REFERENCES identity.organization(org_id),
  rater_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  rater_role    text NOT NULL CHECK (rater_role IN ('shipper', 'receiver')),
  stars         smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  tags          text[] NOT NULL DEFAULT '{}' CHECK (tags <@ ARRAY['on_time', 'late', 'good_driver', 'rude_driver', 'clean_truck', 'dirty_truck',
                  'cargo_damage', 'shortage', 'no_cover', 'good_communication', 'poor_communication']::text[] AND cardinality(tags) <= 11),
  comment       text CHECK (comment IS NULL OR char_length(comment) <= 500),
  carrier_reply text CHECK (carrier_reply IS NULL OR char_length(carrier_reply) <= 500),
  replied_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transport_trip_rating_once UNIQUE (trip_id, rater_org_id)
);
CREATE INDEX IF NOT EXISTS transport_trip_rating_carrier ON procurement.transport_trip_rating (carrier_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS transport_order_carrier_awarded ON procurement.transport_order (carrier_org_id, awarded_at) WHERE status = 'awarded';

GRANT SELECT, INSERT, UPDATE ON procurement.transport_trip_rating TO agrolink_app;
