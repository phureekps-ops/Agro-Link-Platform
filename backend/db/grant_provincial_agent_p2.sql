-- ============================================================
-- AgroLink Provincial Portal ระยะ 2 — ส่วนแบ่งรายได้ตัวแทนจังหวัด — 2026-12
--   ข้อตัดสินใจ (15 ธ.ค. 2569): คิดจากสมาชิกทุกรายในจังหวัด · ฐาน = % ของค่าธรรมเนียมที่ AgroLink ได้รับแล้วเท่านั้น
--     · ใบแจ้งยอดรายเดือน ส่วนกลางอนุมัติแล้วโอนนอกระบบพร้อมหลักฐาน · สิทธิ์สิ้นสุดเมื่อตัวแทนพ้นสภาพ
--   แหล่งรายได้ที่มียอดเงินในระบบ (นับเฉพาะสถานะชำระแล้ว/ยืนยันแล้ว ผู้จ่ายอยู่ในจังหวัด ช่วงที่ตัวแทนถือเขต):
--     seller_fee          procurement.seller_fee_charge          ค่าธรรมเนียมการขาย (ประมูลรวมออเดอร์)
--     transport_fee       procurement.transport_fee_charge       ค่าธรรมเนียมขนส่ง (ประมูลรวมออเดอร์ + งานเรียกรถ)
--     coop_sale_fee       procurement.coop_sale_fee_charge       ค่าธรรมเนียมการขายข้าวของสหกรณ์
--     machinery_fee       procurement.machinery_fee_charge       ค่าธรรมเนียมเครื่องจักรกล (สุทธิหลังส่วนแบ่งสหกรณ์)
--     carrier_membership  procurement.carrier_membership_payment ค่าสมาชิกผู้ขนส่ง
--     (แพ็กเกจสหกรณ์ยังไม่มีบันทึกยอดเงินในระบบ — ยังไม่นับ)
--   1. share_rule: อัตรา % ต่อประเภทรายได้ (ค่าเริ่มต้น 0%) + อัตราเฉพาะตัวแทนตามสัญญา · เปลี่ยนอัตรา = เพิ่มแถวที่มีผลตั้งแต่ต้นเดือน
--      ค่าธรรมเนียมแต่ละรายการใช้อัตราที่มีผล ณ ต้นเดือนที่ AgroLink ได้รับเงิน (เปลี่ยนอัตราไม่กระทบเดือนก่อน)
--   2. statement + statement_line: ใบแจ้งยอดรายเดือน (ร่าง → อนุมัติ → จ่ายแล้ว · ยกเลิกได้ก่อนจ่าย)
--      ยอดที่ยืนยันย้อนหลังเข้ารอบถัดไป · ยอดที่ถูกยกเลิกภายหลังหักคืนในรอบถัดไป · ส่วนกลางปรับยอดเองได้พร้อมเหตุผล
-- รันหลัง grant_provincial_agent_p1.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS provincial.share_rule (
  rule_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revenue_type    text NOT NULL CHECK (revenue_type IN ('seller_fee', 'transport_fee', 'coop_sale_fee', 'machinery_fee', 'carrier_membership')),
  agent_org_id    uuid REFERENCES identity.organization(org_id),
  share_percent   numeric(5,2) NOT NULL CHECK (share_percent >= 0 AND share_percent <= 100),
  effective_from  date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  active          boolean NOT NULL DEFAULT true,
  replaced_by     uuid REFERENCES provincial.share_rule(rule_id),
  note            text CHECK (note IS NULL OR char_length(note) <= 300),
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- แถวที่ใช้งาน: ประเภทรายได้ × (ทั่วไป | ตัวแทนรายนั้น) × วันเริ่มใช้ ไม่ซ้ำ
CREATE UNIQUE INDEX IF NOT EXISTS share_rule_active ON provincial.share_rule
  (revenue_type, COALESCE(agent_org_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from) WHERE active;

INSERT INTO provincial.share_rule (revenue_type, share_percent, effective_from, created_by, note)
SELECT t, 0, DATE '2020-01-01', 'migration', 'ค่าเริ่มต้น — ทีมงานตั้งอัตราจริงในหน้าแอดมิน'
  FROM unnest(ARRAY['seller_fee', 'transport_fee', 'coop_sale_fee', 'machinery_fee', 'carrier_membership']) t
 WHERE NOT EXISTS (SELECT 1 FROM provincial.share_rule r WHERE r.revenue_type = t AND r.agent_org_id IS NULL);

CREATE SEQUENCE IF NOT EXISTS provincial.statement_seq;
CREATE TABLE IF NOT EXISTS provincial.statement (
  statement_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_no   text NOT NULL UNIQUE,
  agent_org_id   uuid NOT NULL REFERENCES identity.organization(org_id),
  period         text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'paid', 'void')),
  base_total     numeric(14,2) NOT NULL DEFAULT 0,
  share_total    numeric(14,2) NOT NULL DEFAULT 0,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  computed_at    timestamptz NOT NULL DEFAULT now(),
  approved_at    timestamptz,
  approved_by    text,
  paid_on        date,
  bank_ref       text CHECK (bank_ref IS NULL OR char_length(bank_ref) BETWEEN 2 AND 120),
  evidence_url   text CHECK (evidence_url IS NULL OR (char_length(evidence_url) <= 500 AND evidence_url ~ '^https://')),
  paid_recorded_at timestamptz,
  paid_recorded_by text,
  void_reason    text CHECK (void_reason IS NULL OR char_length(void_reason) <= 300),
  voided_at      timestamptz,
  note           text CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT statement_paid CHECK (status <> 'paid' OR (paid_on IS NOT NULL AND bank_ref IS NOT NULL)),
  CONSTRAINT statement_void CHECK ((status = 'void') = (voided_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS statement_one_per_period ON provincial.statement (agent_org_id, period) WHERE status <> 'void';

CREATE TABLE IF NOT EXISTS provincial.statement_line (
  line_id        bigserial PRIMARY KEY,
  statement_id   uuid NOT NULL REFERENCES provincial.statement(statement_id),
  kind           text NOT NULL CHECK (kind IN ('share', 'reversal', 'manual')),
  revenue_type   text CHECK (revenue_type IS NULL OR revenue_type IN ('seller_fee', 'transport_fee', 'coop_sale_fee', 'machinery_fee', 'carrier_membership')),
  source_id      uuid,
  source_no      text,
  payer_org_id   uuid REFERENCES identity.organization(org_id),
  payer_name     text,
  province_code  text REFERENCES registry.province(province_code),
  recognized_at  timestamptz,
  base_amount    numeric(14,2) NOT NULL DEFAULT 0,
  share_percent  numeric(5,2),
  rule_id        uuid REFERENCES provincial.share_rule(rule_id),
  share_amount   numeric(14,2) NOT NULL,
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  voided         boolean NOT NULL DEFAULT false,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT statement_line_source CHECK ((kind = 'manual') = (source_id IS NULL) AND (kind = 'manual' OR revenue_type IS NOT NULL)),
  CONSTRAINT statement_line_manual CHECK (kind <> 'manual' OR note IS NOT NULL)
);
-- ค่าธรรมเนียมแต่ละรายการเข้าใบแจ้งยอดได้ครั้งเดียว (และหักคืนได้ครั้งเดียว) จนกว่าใบนั้นจะถูกยกเลิก
CREATE UNIQUE INDEX IF NOT EXISTS statement_line_once ON provincial.statement_line (revenue_type, source_id, kind) WHERE source_id IS NOT NULL AND NOT voided;
CREATE INDEX IF NOT EXISTS statement_line_stmt ON provincial.statement_line (statement_id);

GRANT SELECT, INSERT, UPDATE ON provincial.share_rule, provincial.statement TO agrolink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provincial.statement_line TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.statement_seq, provincial.statement_line_line_id_seq TO agrolink_app;
