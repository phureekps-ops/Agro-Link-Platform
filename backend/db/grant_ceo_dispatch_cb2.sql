-- เมนูบริหารธุรกิจจังหวัดในพอร์ทัล CEO ช่วง 2: ผูกคิวรถกับจุดลงสินค้า และเสนอเที่ยวรถให้ผู้จ่ายค่ารถยืนยัน
-- รันหลัง grant_ceo_business_cb1.sql และ grant_market_sourcing_sp2.sql · รันซ้ำได้ · ไม่แก้งานเรียกรถ คิว คำสั่งซื้อ สต๊อก หรือราคาเดิม
-- งานรถสร้างในระบบเดิม (procurement.transport_job) เมื่อผู้จ่ายค่ารถกดยืนยันเท่านั้น · ของที่กันไว้ใช้ market.sale_alloc เดิม
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('provincial.biz_org') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_ceo_business_cb1.sql ก่อน'; END IF;
  IF to_regclass('logistics.queue_tariff') IS NULL OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'logistics' AND table_name = 'dispatch_run' AND column_name = 'queue_id') THEN RAISE EXCEPTION 'ต้องรัน grant_market_sourcing_sp2.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. ผูกคิวกับจุดลงสินค้า
-- คิวขององค์กรตนเอง: ใช้ได้ทันที · คิวของคนอื่น: เจ้าของคิวและส่วนกลางต้องอนุมัติทั้งคู่ · คิวที่ AgroLink ดูแลเอง: ส่วนกลางอนุมัติ
CREATE TABLE IF NOT EXISTS provincial.biz_queue_link (
  link_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_no       text NOT NULL UNIQUE DEFAULT 'BQ-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)),
  site_id       uuid NOT NULL REFERENCES market.landing_site(site_id),
  queue_id      uuid NOT NULL REFERENCES logistics.truck_queue(queue_id),
  agent_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  owner_org_id  uuid REFERENCES identity.organization(org_id),                   -- ว่าง = คิวที่ AgroLink ดูแลเอง
  reason        text CHECK (reason IS NULL OR char_length(reason) <= 500),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'rejected', 'cancelled', 'ended')),
  owner_ok_by   text,
  owner_ok_at   timestamptz,
  hq_ok_by      text,
  hq_ok_at      timestamptz,
  note          text CHECK (note IS NULL OR char_length(note) <= 500),
  requested_by  text NOT NULL,
  closed_by     text,
  closed_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'active' OR owner_org_id = agent_org_id OR (hq_ok_at IS NOT NULL AND (owner_org_id IS NULL OR owner_ok_at IS NOT NULL))),
  CHECK (status IN ('pending', 'active') OR (closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS biz_queue_link_one_live ON provincial.biz_queue_link (site_id, queue_id, agent_org_id) WHERE status IN ('pending', 'active');
CREATE INDEX IF NOT EXISTS biz_queue_link_agent ON provincial.biz_queue_link (agent_org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS biz_queue_link_queue ON provincial.biz_queue_link (queue_id);

-- ---------------------------------------------------------------- 2. เที่ยวรถที่ทีม CEO เสนอ
-- ราคามาจากราคาที่เจ้าของคิวตั้งไว้ หรือราคากลางของระบบ ทีม CEO แก้ไม่ได้ · ผู้จ่ายค่ารถจ่ายผู้ขนส่งโดยตรง
CREATE TABLE IF NOT EXISTS provincial.biz_truck_offer (
  offer_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_no      text NOT NULL UNIQUE DEFAULT 'BT-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)),
  link_id       uuid NOT NULL REFERENCES provincial.biz_queue_link(link_id),
  sale_id       uuid NOT NULL REFERENCES market.sale(sale_id),
  agent_org_id  uuid NOT NULL REFERENCES identity.organization(org_id),
  payer_type    text NOT NULL CHECK (payer_type IN ('organization', 'farmer')),
  payer_id      uuid NOT NULL,
  payer_side    text NOT NULL CHECK (payer_side IN ('buyer', 'seller')),
  vehicle_class text NOT NULL,
  pickup_at     timestamptz NOT NULL,
  pickup_to     timestamptz NOT NULL,
  km            numeric(8,1) NOT NULL,
  estimate      boolean NOT NULL DEFAULT false,                                  -- ระยะทางประมาณ
  freight       numeric(12,2) NOT NULL CHECK (freight > 0),
  basis         text NOT NULL CHECK (basis IN ('queue', 'system')),              -- ราคาเจ้าของคิว หรือราคากลาง
  goods         jsonb NOT NULL,                                                  -- ยอดของแต่ละรายการตอนเสนอ เปลี่ยนแล้วต้องเสนอใหม่
  note          text CHECK (note IS NULL OR char_length(note) <= 300),
  status        text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'accepted', 'declined', 'expired', 'withdrawn')),
  valid_until   timestamptz NOT NULL,
  request_key   text NOT NULL CHECK (char_length(request_key) BETWEEN 8 AND 80),
  request_hash  text NOT NULL,
  created_by    text NOT NULL,
  answered_by   text,
  answered_at   timestamptz,
  answer        text CHECK (answer IS NULL OR char_length(answer) <= 300),
  job_id        uuid UNIQUE REFERENCES procurement.transport_job(job_id),
  opened_at     timestamptz,                                                     -- ผู้จ่ายค่ารถเปิดให้รถนอกคิวรับ
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (pickup_to >= pickup_at),
  CHECK ((status = 'accepted') = (job_id IS NOT NULL)),
  UNIQUE (agent_org_id, request_key)
);
-- คำสั่งซื้อหนึ่งใบมีข้อเสนอที่รอตอบได้ใบเดียว
CREATE UNIQUE INDEX IF NOT EXISTS biz_truck_offer_one_open ON provincial.biz_truck_offer (sale_id) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS biz_truck_offer_sale ON provincial.biz_truck_offer (sale_id, created_at DESC);
CREATE INDEX IF NOT EXISTS biz_truck_offer_link ON provincial.biz_truck_offer (link_id);
CREATE INDEX IF NOT EXISTS biz_truck_offer_due ON provincial.biz_truck_offer (valid_until) WHERE status = 'sent';

GRANT SELECT, INSERT, UPDATE ON provincial.biz_queue_link, provincial.biz_truck_offer TO agrolink_app;

SELECT 'พร้อมใช้: บริหารธุรกิจจังหวัด ช่วง 2' AS result, (SELECT count(*) FROM pg_tables WHERE schemaname = 'provincial' AND tablename IN ('biz_queue_link', 'biz_truck_offer')) AS new_tables,
       (SELECT count(*) FROM provincial.biz_queue_link) AS links, (SELECT count(*) FROM provincial.biz_truck_offer) AS offers;
