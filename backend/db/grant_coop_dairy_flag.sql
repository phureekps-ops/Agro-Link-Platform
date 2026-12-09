-- แพ็กเกจพอร์ทัลสหกรณ์ — เมนู "แพลตฟอร์มบริหารโคนมแห่งชาติ" เฉพาะสหกรณ์โคนมที่ทีมงานกำหนด
-- รันหลัง grant_coop_plans_t1.sql · รันซ้ำได้
--
-- เดิม: ระบบเดาว่าเป็นสหกรณ์โคนมจากข้อมูล (มีสมาชิก/ศูนย์รวบรวม/รอบรับนมในระบบโคนม ฯลฯ) — สหกรณ์การเกษตรทั่วไปที่เคยเปิดหน้าโคนม
--       แล้วบันทึกข้อมูลไว้ จึงเห็นเมนูโคนมด้วย
-- ใหม่: saas.coop_dairy (ทีมงานเปิด/ปิดที่หน้า "แพ็กเกจสหกรณ์" · ไม่มีแถว = ปิด) — ปิด = ไม่มีเมนู และหลังบ้าน /dairy ตอบ 402 dairy_not_enabled
--       ข้อมูลโคนมเดิมไม่ถูกลบ (เปิดกลับได้ทุกเมื่อ)
-- ตั้งต้นครั้งแรกครั้งเดียว: เปิดให้สหกรณ์ที่ทีมงานผูกไว้ในทะเบียนตลาดน้ำนม (ประเภทสหกรณ์/ศูนย์รวบรวม) หรือแจ้งประเภท "สหกรณ์โคนม"
--       ในข้อมูลผู้ขอกู้ · สหกรณ์ที่มีแค่ข้อมูลในระบบโคนมแต่ไม่เข้าเงื่อนไข จะแสดงรายชื่อด้านล่างให้ทีมงานตรวจ (ยังปิดไว้)
SET client_min_messages = notice;

CREATE TABLE IF NOT EXISTS saas.coop_dairy (
  org_id      uuid PRIMARY KEY REFERENCES identity.organization(org_id),
  enabled     boolean NOT NULL DEFAULT false,
  note        text CHECK (note IS NULL OR char_length(note) <= 500),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON saas.coop_dairy TO agrolink_app;
ALTER TABLE saas.plan_setting ADD COLUMN IF NOT EXISTS dairy_seeded_at timestamptz;

DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  IF (SELECT dairy_seeded_at FROM saas.plan_setting WHERE id = 1) IS NOT NULL THEN
    RAISE NOTICE 'ตั้งต้นสหกรณ์โคนมไปแล้วเมื่อ % — ไม่เปลี่ยนค่าที่ทีมงานตั้ง', (SELECT dairy_seeded_at FROM saas.plan_setting WHERE id = 1);
    RETURN;
  END IF;
  FOR r IN
    SELECT o.org_id, o.org_name FROM identity.organization o
     WHERE EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = o.org_id AND x.role_type = 'Cooperative')
       AND (
         (to_regclass('dairy.market_directory') IS NOT NULL AND EXISTS (
            SELECT 1 FROM dairy.market_directory d WHERE d.linked_org_id = o.org_id AND d.entry_kind IN ('cooperative', 'collection_center')))
         OR (to_regclass('coop_lending.borrower_profile') IS NOT NULL AND EXISTS (
            SELECT 1 FROM coop_lending.borrower_profile b WHERE b.org_id = o.org_id AND b.coop_kind = 'dairy'))
       )
  LOOP
    INSERT INTO saas.coop_dairy (org_id, enabled, note, updated_by) VALUES (r.org_id, true, 'ตั้งต้นจากทะเบียนตลาดน้ำนม/ข้อมูลผู้ขอกู้', 'seed')
      ON CONFLICT (org_id) DO NOTHING;
    n := n + 1;
    RAISE NOTICE 'เปิดเมนูโคนม: %', r.org_name;
  END LOOP;
  RAISE NOTICE 'เปิดเมนูโคนมให้ % สหกรณ์', n;
  -- สหกรณ์ที่มีข้อมูลในระบบโคนมแต่ไม่เข้าเงื่อนไข (ปิดไว้ — ทีมงานเปิดเองได้ถ้าเป็นสหกรณ์โคนมจริง)
  FOR r IN
    SELECT o.org_name FROM identity.organization o
     WHERE EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = o.org_id AND x.role_type = 'Cooperative')
       AND NOT EXISTS (SELECT 1 FROM saas.coop_dairy p WHERE p.org_id = o.org_id AND p.enabled)
       AND (
         (to_regclass('dairy.member') IS NOT NULL AND EXISTS (SELECT 1 FROM dairy.member m WHERE m.coop_org_id = o.org_id))
         OR (to_regclass('dairy.milk_round') IS NOT NULL AND EXISTS (SELECT 1 FROM dairy.milk_round m WHERE m.coop_org_id = o.org_id))
         OR (to_regclass('dairy.collection_center') IS NOT NULL AND EXISTS (SELECT 1 FROM dairy.collection_center m WHERE m.coop_org_id = o.org_id))
       )
     ORDER BY o.org_name LIMIT 50
  LOOP
    RAISE NOTICE 'มีข้อมูลโคนมแต่ปิดเมนูไว้ (ตรวจสอบ): %', r.org_name;
  END LOOP;
  UPDATE saas.plan_setting SET dairy_seeded_at = now() WHERE id = 1;
END $$;
