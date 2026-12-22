-- ============================================================
-- ระบบขนส่งรวม ช่วง 10 (LG10) — เชื่อมระบบคู่ค้า /api/v1/logistics — 2026-12
--   1. api_partner · api_application      บริษัทที่ขอเชื่อมระบบ: ทดลองกับข้อมูลตัวอย่างได้ทันที · ใช้งานจริงเมื่อทีมงานอนุมัติ
--   2. api_key                            กุญแจ (เก็บเฉพาะค่าแฮช) ขอบเขตสิทธิ์ รายการ IP วันหมดอายุ ลายเซ็นคำขอ
--   3. api_idempotency · api_log          คำสั่งซ้ำคืนผลเดิม · ประวัติการเรียกใช้
--   4. api_status_map · api_ref · api_quote   ตารางเทียบสถานะ · เลขอ้างอิงของคู่ค้า · ใบเสนอราคา
--   5. webhook_endpoint · webhook_event · webhook_delivery   เหตุการณ์บันทึกในธุรกรรมเดียวกับงาน แล้วส่งแบบลองซ้ำเว้นช่วง ส่งไม่ได้ = เข้าคิวตรวจ
-- องค์กรที่ไม่มีกุญแจหรือ webhook ไม่เกิดรายการใด ๆ · รันหลัง grant_logistics_finance_lg9.sql · รันซ้ำได้
-- ============================================================
DO $$ BEGIN
  IF to_regclass('logistics.settlement') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_logistics_finance_lg9.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. คู่ค้า
CREATE TABLE IF NOT EXISTS logistics.api_partner (
  org_id         uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  sandbox_org_id uuid NOT NULL UNIQUE REFERENCES identity.organization(org_id),   -- องค์กรตัวอย่าง [DEMO] ของคู่ค้ารายนี้
  system_name    text NOT NULL CHECK (char_length(system_name) BETWEEN 2 AND 120),
  contact_name   text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_email  text NOT NULL CHECK (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND char_length(contact_email) <= 160),
  contact_phone  text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  status         text NOT NULL DEFAULT 'testing' CHECK (status IN ('testing', 'requested', 'live', 'suspended')),
  rate_per_min   integer NOT NULL DEFAULT 1200 CHECK (rate_per_min BETWEEN 60 AND 12000),
  requested_at   timestamptz,
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT api_partner_decided CHECK (status NOT IN ('live', 'suspended') OR decided_at IS NOT NULL)
);
/** คำขอเชื่อมระบบจากบริษัทที่ยังไม่มีบัญชี (POST /partners/register) */
CREATE SEQUENCE IF NOT EXISTS logistics.api_application_seq;
CREATE TABLE IF NOT EXISTS logistics.api_application (
  application_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_no text NOT NULL UNIQUE DEFAULT 'AP-' || lpad(nextval('logistics.api_application_seq')::text, 5, '0'),
  company_name   text NOT NULL CHECK (char_length(company_name) BETWEEN 2 AND 200),
  tax_id         text NOT NULL CHECK (tax_id ~ '^[0-9]{13}$'),
  contact_name   text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  contact_email  text NOT NULL CHECK (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND char_length(contact_email) <= 160),
  contact_phone  text NOT NULL CHECK (contact_phone ~ '^\+?[0-9]{9,12}$'),
  system_name    text CHECK (system_name IS NULL OR char_length(system_name) <= 120),
  service_note   text CHECK (service_note IS NULL OR char_length(service_note) <= 1000),
  status         text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'closed')),
  closed_by      text,
  closed_at      timestamptz,
  close_note     text CHECK (close_note IS NULL OR char_length(close_note) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS api_application_open_once ON logistics.api_application (tax_id) WHERE status = 'new';

-- ---------------------------------------------------------------- 2. กุญแจ
CREATE TABLE IF NOT EXISTS logistics.api_key (
  key_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES logistics.api_partner(org_id),
  act_org_id         uuid NOT NULL REFERENCES identity.organization(org_id),   -- กุญแจทดสอบทำงานในนามองค์กรตัวอย่าง
  livemode           boolean NOT NULL,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  prefix             text NOT NULL UNIQUE,
  key_hash           text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes             text[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['quotes', 'shipments.read', 'shipments.create', 'jobs.respond', 'jobs.update', 'settlements.read', 'webhooks']),
  ip_allow           cidr[] NOT NULL DEFAULT '{}',
  signing_secret_enc text,                                                     -- มีค่า = คำขอเขียนทุกคำสั่งต้องมีลายเซ็น
  expires_at         timestamptz,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_used_at       timestamptz,
  last_ip            text,
  revoked_at         timestamptz,
  revoked_by         text,
  CONSTRAINT api_key_world CHECK (livemode = (act_org_id = org_id))
);
CREATE INDEX IF NOT EXISTS api_key_act_idx ON logistics.api_key (act_org_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS api_key_org_idx ON logistics.api_key (org_id);

-- ---------------------------------------------------------------- 3. คำสั่งซ้ำ และประวัติ
CREATE TABLE IF NOT EXISTS logistics.api_idempotency (
  key_id      uuid NOT NULL REFERENCES logistics.api_key(key_id),
  idem_key    text NOT NULL CHECK (char_length(idem_key) BETWEEN 8 AND 128),
  body_hash   text NOT NULL,
  status_code integer,                                  -- ว่าง = กำลังทำ
  response    jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, idem_key)
);
CREATE INDEX IF NOT EXISTS api_idempotency_age_idx ON logistics.api_idempotency (created_at);
CREATE TABLE IF NOT EXISTS logistics.api_log (
  log_id      bigserial PRIMARY KEY,
  key_id      uuid REFERENCES logistics.api_key(key_id),
  org_id      uuid NOT NULL,
  livemode    boolean NOT NULL,
  method      text NOT NULL,
  path        text NOT NULL,
  status_code integer NOT NULL,
  error_code  text,
  ms          integer NOT NULL,
  ip          text,
  trace_id    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_log_org_idx ON logistics.api_log (org_id, log_id DESC);
CREATE INDEX IF NOT EXISTS api_log_age_idx ON logistics.api_log (created_at);

-- ---------------------------------------------------------------- 4. เทียบสถานะ เลขอ้างอิง ใบเสนอราคา
CREATE TABLE IF NOT EXISTS logistics.api_status_map (
  org_id       uuid NOT NULL REFERENCES logistics.api_partner(org_id) ON DELETE CASCADE,
  partner_code text NOT NULL CHECK (char_length(partner_code) BETWEEN 1 AND 60),
  status       text NOT NULL CHECK (status IN ('open', 'accepted', 'assigned', 'picked_up', 'in_transit', 'delivered', 'completed', 'cancelled')),
  outbound     boolean NOT NULL DEFAULT false             -- รหัสที่ส่งกลับไปหาคู่ค้า (สถานะละหนึ่งรหัส)
);
CREATE UNIQUE INDEX IF NOT EXISTS api_status_map_code ON logistics.api_status_map (org_id, upper(partner_code));
CREATE UNIQUE INDEX IF NOT EXISTS api_status_map_out ON logistics.api_status_map (org_id, status) WHERE outbound;
CREATE TABLE IF NOT EXISTS logistics.api_ref (
  org_id       uuid NOT NULL REFERENCES identity.organization(org_id),
  work_id      uuid NOT NULL,
  external_ref text NOT NULL CHECK (char_length(external_ref) BETWEEN 1 AND 100),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, work_id),
  CONSTRAINT api_ref_once UNIQUE (org_id, external_ref)
);
CREATE TABLE IF NOT EXISTS logistics.api_quote (
  quote_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  request     jsonb NOT NULL,
  result      jsonb NOT NULL,
  price       numeric(12,2) NOT NULL CHECK (price > 0),
  valid_until timestamptz NOT NULL,
  job_id      uuid REFERENCES procurement.transport_job(job_id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_quote_org_idx ON logistics.api_quote (org_id, created_at DESC);

-- ---------------------------------------------------------------- 5. webhook
CREATE TABLE IF NOT EXISTS logistics.webhook_endpoint (
  endpoint_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES logistics.api_partner(org_id),
  act_org_id    uuid NOT NULL REFERENCES identity.organization(org_id),
  livemode      boolean NOT NULL,
  url           text NOT NULL CHECK (char_length(url) BETWEEN 10 AND 500),
  secret_enc    text NOT NULL,
  events        text[] NOT NULL CHECK (cardinality(events) > 0),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'removed')),   -- pending = รอตอบรับข้อความทดสอบ
  paused_reason text,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  verified_at   timestamptz,
  last_ok_at    timestamptz,
  CONSTRAINT webhook_endpoint_world CHECK (livemode = (act_org_id = org_id))
);
CREATE UNIQUE INDEX IF NOT EXISTS webhook_endpoint_once ON logistics.webhook_endpoint (act_org_id, url) WHERE status <> 'removed';
CREATE TABLE IF NOT EXISTS logistics.webhook_event (
  seq         bigserial PRIMARY KEY,
  event_id    uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,                              -- องค์กรผู้รับ (act_org_id)
  type        text NOT NULL,
  work_kind   text,
  work_id     uuid,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  tx          xid8 NOT NULL DEFAULT pg_current_xact_id(), -- อ่านไล่ลำดับโดยไม่ข้ามธุรกรรมที่ยังไม่จบ
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS webhook_event_org_idx ON logistics.webhook_event (org_id, seq);
CREATE INDEX IF NOT EXISTS webhook_event_age_idx ON logistics.webhook_event (created_at);
CREATE TABLE IF NOT EXISTS logistics.webhook_delivery (
  delivery_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES logistics.webhook_event(event_id) ON DELETE CASCADE,
  endpoint_id uuid NOT NULL REFERENCES logistics.webhook_endpoint(endpoint_id),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  attempts    smallint NOT NULL DEFAULT 0,
  next_at     timestamptz DEFAULT clock_timestamp(),
  last_code   integer,
  last_error  text,
  last_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT webhook_delivery_once UNIQUE (event_id, endpoint_id)
);
CREATE INDEX IF NOT EXISTS webhook_delivery_due_idx ON logistics.webhook_delivery (next_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS webhook_delivery_endpoint_idx ON logistics.webhook_delivery (endpoint_id, created_at DESC);

/** บันทึกเหตุการณ์ให้องค์กรที่เชื่อมระบบไว้ · ขัดข้องไม่ทำให้งานหลักล้ม */
CREATE OR REPLACE FUNCTION logistics.emit_event(p_org uuid, p_type text, p_kind text, p_id uuid, p_data jsonb DEFAULT '{}'::jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_event uuid;
BEGIN
  IF p_org IS NULL OR NOT (EXISTS (SELECT 1 FROM logistics.api_key k WHERE k.act_org_id = p_org AND k.revoked_at IS NULL)
                        OR EXISTS (SELECT 1 FROM logistics.webhook_endpoint e WHERE e.act_org_id = p_org AND e.status = 'active')) THEN RETURN; END IF;
  INSERT INTO logistics.webhook_event (org_id, type, work_kind, work_id, data) VALUES (p_org, p_type, p_kind, p_id, COALESCE(p_data, '{}'::jsonb)) RETURNING event_id INTO v_event;
  INSERT INTO logistics.webhook_delivery (event_id, endpoint_id)
  SELECT v_event, e.endpoint_id FROM logistics.webhook_endpoint e JOIN logistics.api_partner p ON p.org_id = e.org_id
   WHERE e.act_org_id = p_org AND e.status = 'active' AND (p_type = ANY (e.events) OR '*' = ANY (e.events)) AND CASE WHEN e.livemode THEN p.status = 'live' ELSE p.status <> 'suspended' END;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'emit_event % %: %', p_type, p_id, SQLERRM;
END $$;

/** งานเรียกรถ */
CREATE OR REPLACE FUNCTION logistics.trg_api_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v jsonb; t text; o uuid;
BEGIN
  v := jsonb_build_object('ref_no', NEW.job_no, 'status', CASE WHEN NEW.status = 'assigned' AND NEW.carrier_vehicle_id IS NULL THEN 'accepted' ELSE NEW.status END);
  IF TG_OP = 'INSERT' THEN PERFORM logistics.emit_event(NEW.requester_org_id, 'shipment.created', 'transport_job', NEW.job_id, v); RETURN NEW; END IF;
  IF NEW.carrier_org_id IS NOT NULL AND NEW.carrier_org_id IS DISTINCT FROM OLD.carrier_org_id THEN
    FOREACH o IN ARRAY ARRAY[NEW.requester_org_id, NEW.carrier_org_id] LOOP PERFORM logistics.emit_event(o, 'shipment.accepted', 'transport_job', NEW.job_id, v || jsonb_build_object('price', NEW.agreed_price)); END LOOP;
  END IF;
  IF NEW.carrier_vehicle_id IS NOT NULL AND (NEW.carrier_vehicle_id, NEW.driver_id) IS DISTINCT FROM (OLD.carrier_vehicle_id, OLD.driver_id) THEN
    FOREACH o IN ARRAY ARRAY[NEW.requester_org_id, NEW.carrier_org_id] LOOP
      PERFORM logistics.emit_event(o, 'shipment.assigned', 'transport_job', NEW.job_id, v || jsonb_build_object('license_plate', NEW.vehicle_snapshot->>'license_plate', 'plan_start_at', NEW.plan_start_at, 'plan_end_at', NEW.plan_end_at));
    END LOOP;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('picked_up', 'in_transit', 'delivered', 'completed', 'cancelled') THEN
    t := 'shipment.' || NEW.status;
    v := v || jsonb_strip_nulls(jsonb_build_object('occurred_at', CASE NEW.status WHEN 'picked_up' THEN NEW.picked_up_at WHEN 'in_transit' THEN NEW.departed_at WHEN 'delivered' THEN NEW.delivered_at WHEN 'completed' THEN NEW.completed_at ELSE NEW.cancelled_at END,
      'eta_at', CASE WHEN NEW.status = 'in_transit' THEN NEW.eta_at END, 'reason', CASE WHEN NEW.status = 'cancelled' THEN NEW.cancel_reason END, 'received_by', CASE WHEN NEW.status = 'completed' THEN NEW.received_by END));
    FOREACH o IN ARRAY ARRAY[NEW.requester_org_id, NEW.carrier_org_id] LOOP PERFORM logistics.emit_event(o, t, 'transport_job', NEW.job_id, v); END LOOP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_api_job ON procurement.transport_job;   -- zz_ = ทำหลัง trigger อื่น
CREATE TRIGGER zz_api_job AFTER INSERT OR UPDATE OF status, carrier_org_id, carrier_vehicle_id, driver_id ON procurement.transport_job FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_job();

/** เที่ยวจัดซื้อและเที่ยวประมูลรวม — แปลงเป็นสถานะเดียวกัน */
CREATE OR REPLACE FUNCTION logistics.trg_api_trip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE k text := TG_ARGV[0]; s text; w record; o uuid;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  s := CASE NEW.status WHEN 'assigned' THEN 'assigned' WHEN 'loading' THEN 'picked_up' WHEN 'in_transit' THEN 'in_transit' WHEN 'arrived' THEN 'delivered' WHEN 'completed' THEN 'delivered' WHEN 'cancelled' THEN 'cancelled' END;
  IF s IS NULL THEN RETURN NEW; END IF;
  SELECT carrier_org_id, shipper_org_id, ref_no, plate INTO w FROM logistics.v_transport_work WHERE source_kind = k AND source_id = NEW.trip_id;
  FOREACH o IN ARRAY ARRAY[w.shipper_org_id, w.carrier_org_id] LOOP
    PERFORM logistics.emit_event(o, 'shipment.' || s, k, NEW.trip_id, jsonb_build_object('ref_no', w.ref_no, 'status', s, 'license_plate', w.plate));
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_api_trip ON procurement.transport_trip;
CREATE TRIGGER zz_api_trip AFTER UPDATE OF status ON procurement.transport_trip FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_trip('procurement_trip');
DROP TRIGGER IF EXISTS zz_api_trip ON procurement.shipment_trip;
CREATE TRIGGER zz_api_trip AFTER UPDATE OF status ON procurement.shipment_trip FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_trip('group_buy_trip');

/** ข้อเสนองานถึงผู้ขนส่ง และราคาที่ผู้ขนส่งเสนอถึงผู้เรียกรถ */
CREATE OR REPLACE FUNCTION logistics.trg_api_offer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t text;
BEGIN
  t := CASE WHEN TG_OP = 'INSERT' AND NEW.status = 'offered' THEN 'offer.created' WHEN TG_OP = 'UPDATE' AND OLD.status = 'offered' AND NEW.status = 'expired' THEN 'offer.expired' WHEN TG_OP = 'UPDATE' AND OLD.status = 'offered' AND NEW.status = 'withdrawn' THEN 'offer.withdrawn' END;
  IF t IS NOT NULL THEN
    PERFORM logistics.emit_event(NEW.org_id, t, 'transport_job', NEW.job_id, (SELECT jsonb_build_object('ref_no', j.job_no, 'offer_id', NEW.offer_id, 'price', NEW.price, 'expires_at', NEW.expires_at, 'license_plate', v.license_plate, 'origin_province', j.origin_province,
      'dest_province', j.dest_province, 'weight_tons', j.weight_tons, 'pickup_date', j.pickup_date) FROM procurement.transport_job j, logistics.carrier_vehicle v WHERE j.job_id = NEW.job_id AND v.carrier_vehicle_id = NEW.carrier_vehicle_id));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_api_offer ON logistics.dispatch_offer;
CREATE TRIGGER zz_api_offer AFTER INSERT OR UPDATE OF status ON logistics.dispatch_offer FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_offer();
CREATE OR REPLACE FUNCTION logistics.trg_api_bid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR (NEW.price, NEW.status) IS DISTINCT FROM (OLD.price, OLD.status)) THEN
    PERFORM logistics.emit_event(j.requester_org_id, 'shipment.quoted', 'transport_job', j.job_id, jsonb_build_object('ref_no', j.job_no, 'status', j.status, 'bid_id', NEW.bid_id, 'price', NEW.price, 'carrier_name', o.org_name))
       FROM procurement.transport_job j, identity.organization o WHERE j.job_id = NEW.job_id AND o.org_id = NEW.carrier_org_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_api_bid ON procurement.transport_job_bid;
CREATE TRIGGER zz_api_bid AFTER INSERT OR UPDATE OF status, price ON procurement.transport_job_bid FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_bid();

/** ล่าช้า/เหตุขัดข้อง · จุดรับส่ง · ส่งมอบหางหรือตู้ */
CREATE OR REPLACE FUNCTION logistics.trg_api_work() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE w record; o uuid; t text; v jsonb; k text := 'transport_job'; i uuid;
BEGIN
  IF TG_TABLE_NAME = 'work_incident' THEN k := NEW.work_kind; i := NEW.work_id; t := CASE NEW.code WHEN 'late' THEN 'shipment.delayed' ELSE 'shipment.exception' END;
    v := jsonb_build_object('incident_no', NEW.incident_no, 'code', NEW.code, 'detail', NEW.detail, 'occurred_at', NEW.occurred_at);
  ELSIF TG_TABLE_NAME = 'work_stop' THEN IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status = 'pending' THEN RETURN NEW; END IF;
    i := NEW.job_id; t := 'shipment.stop_updated'; v := jsonb_build_object('stop_id', NEW.stop_id, 'seq', NEW.seq, 'stop_status', NEW.status, 'province', NEW.province);
  ELSE IF NEW.status <> 'confirmed' OR OLD.status = 'confirmed' THEN RETURN NEW; END IF;
    i := NEW.job_id; t := 'custody.changed'; v := jsonb_build_object('transfer_no', NEW.transfer_no, 'transfer_kind', NEW.kind, 'occurred_at', NEW.keeper_at);
  END IF;
  SELECT carrier_org_id, shipper_org_id, ref_no INTO w FROM logistics.v_transport_work WHERE source_kind = k AND source_id = i;
  FOREACH o IN ARRAY ARRAY[w.shipper_org_id, w.carrier_org_id] LOOP PERFORM logistics.emit_event(o, t, k, i, v || jsonb_build_object('ref_no', w.ref_no)); END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_api_incident ON logistics.work_incident;
CREATE TRIGGER zz_api_incident AFTER INSERT ON logistics.work_incident FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_work();
DROP TRIGGER IF EXISTS zz_api_stop ON logistics.work_stop;
CREATE TRIGGER zz_api_stop AFTER UPDATE OF status ON logistics.work_stop FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_work();
DROP TRIGGER IF EXISTS zz_api_custody ON logistics.custody_transfer;
CREATE TRIGGER zz_api_custody AFTER UPDATE OF status ON logistics.custody_transfer FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_work();

/** จ่ายครบ — แจ้งครั้งเดียวต่อยอด */
CREATE OR REPLACE FUNCTION logistics.trg_api_settled() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE s record; o uuid;
BEGIN
  IF TG_TABLE_NAME = 'settlement_payment' THEN IF NEW.status <> 'confirmed' THEN RETURN NEW; END IF; END IF;
  SELECT v.*, j.job_no INTO s FROM logistics.v_settlement v JOIN procurement.transport_job j ON j.job_id = v.job_id WHERE v.settlement_id = NEW.settlement_id;
  IF NOT FOUND OR s.state <> 'paid' OR s.paid <= 0 THEN RETURN NEW; END IF;
  FOREACH o IN ARRAY ARRAY[s.payer_org_id, s.payee_org_id] LOOP
    IF o IS NOT NULL AND NOT EXISTS (SELECT 1 FROM logistics.webhook_event e WHERE e.org_id = o AND e.type = 'settlement.completed' AND e.work_id = s.job_id AND e.data->>'settlement_id' = s.settlement_id::text) THEN
      PERFORM logistics.emit_event(o, 'settlement.completed', 'transport_job', s.job_id, jsonb_build_object('ref_no', s.job_no, 'settlement_id', s.settlement_id, 'settlement_no', s.settlement_no, 'amount', s.total, 'paid', s.paid));
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_api_settled ON logistics.settlement_payment;
CREATE TRIGGER zz_api_settled AFTER INSERT OR UPDATE OF status ON logistics.settlement_payment FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_settled();
DROP TRIGGER IF EXISTS zz_api_settled ON logistics.settlement_line;
CREATE TRIGGER zz_api_settled AFTER INSERT ON logistics.settlement_line FOR EACH ROW EXECUTE FUNCTION logistics.trg_api_settled();

-- ---------------------------------------------------------------- 6. สิทธิ์
GRANT SELECT, INSERT, UPDATE ON logistics.api_partner, logistics.api_application, logistics.api_key, logistics.api_ref, logistics.webhook_endpoint TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON logistics.api_quote, logistics.api_idempotency, logistics.api_status_map, logistics.webhook_event, logistics.webhook_delivery TO agrolink_app;
GRANT SELECT, INSERT, DELETE ON logistics.api_log TO agrolink_app;
GRANT USAGE ON SEQUENCE logistics.api_application_seq, logistics.api_log_log_id_seq, logistics.webhook_event_seq_seq TO agrolink_app;
REVOKE ALL ON FUNCTION logistics.emit_event(uuid, text, text, uuid, jsonb), logistics.trg_api_job(), logistics.trg_api_trip(), logistics.trg_api_offer(), logistics.trg_api_bid(), logistics.trg_api_work(), logistics.trg_api_settled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION logistics.emit_event(uuid, text, text, uuid, jsonb) TO agrolink_app;

DO $$ BEGIN RAISE NOTICE 'พร้อมใช้: เชื่อมระบบคู่ค้า · คู่ค้า % ราย · กุญแจที่ใช้ได้ %', (SELECT count(*) FROM logistics.api_partner), (SELECT count(*) FROM logistics.api_key WHERE revoked_at IS NULL); END $$;
