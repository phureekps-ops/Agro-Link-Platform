-- ============================================================
-- AgroLink Provincial Portal ระยะ 4 ส่วนที่ 2 — ความยินยอมแสดงชื่อบนหน้าเว็บจังหวัด + สมาชิกเด่น — 2026-12
--   listing_consent: องค์กรเลือกเองว่าจะแสดงชื่อ ประเภท อำเภอ และคำแนะนำสั้น ๆ บนหน้าเว็บจังหวัดหรือไม่ (ถอนได้ทุกเมื่อ มีผลทันที)
--   เฉพาะบัญชีองค์กร (ผู้ดูแลบัญชีองค์กรเป็นผู้ให้ความยินยอม) — ไม่แสดงข้อมูลเกษตรกรรายบุคคล
--   สมาชิกเด่น: ตัวแทนเลือกจากองค์กรที่ยินยอม เก็บใน provincial.page.draft.featured (ส่วนกลางอนุมัติพร้อมหน้าเว็บ)
--     หน้าเว็บแสดงเฉพาะรายที่ยังยินยอม ยังอยู่ในจังหวัด และผ่าน KYB ณ เวลาที่เปิดดู
-- รันหลัง grant_provincial_agent_p5.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS provincial.listing_consent (
  org_id        uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  consented     boolean NOT NULL,
  tagline       text CHECK (tagline IS NULL OR char_length(tagline) <= 120),
  consented_at  timestamptz,
  withdrawn_at  timestamptz,
  updated_by    text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT listing_consent_time CHECK (NOT consented OR consented_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS listing_consent_on ON provincial.listing_consent (org_id) WHERE consented;

-- ประวัติการให้/ถอนความยินยอม (หลักฐานตาม PDPA)
CREATE TABLE IF NOT EXISTS provincial.listing_consent_log (
  log_id      bigserial PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES identity.organization(org_id),
  consented   boolean NOT NULL,
  tagline     text,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listing_consent_log_org ON provincial.listing_consent_log (org_id, created_at);

GRANT SELECT, INSERT, UPDATE ON provincial.listing_consent TO agrolink_app;
GRANT SELECT, INSERT ON provincial.listing_consent_log TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE provincial.listing_consent_log_log_id_seq TO agrolink_app;
