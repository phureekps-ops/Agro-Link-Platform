-- ============================================================
-- AgroLink Provincial Portal ระยะ 3 ส่วนที่ 2 — เป้าหมายจังหวัด + KPI · เทียบผลรายจังหวัด (แอดมิน/WorkOS) · ภาพปกและข่าวในหน้าเว็บจังหวัด — 2026-12
--   1. target: เป้ารายเดือนต่อจังหวัดที่ส่วนกลางตั้ง (ผูกกับจังหวัด ไม่ใช่ตัวแทน — เปลี่ยนตัวแทนแล้วเป้าของจังหวัดยังอยู่)
--      ตัวชี้วัด: new_orgs องค์กรใหม่ · new_farmers เกษตรกรใหม่ · active_orgs องค์กรที่มีธุรกรรม · gmv มูลค่าธุรกรรมสำเร็จ
--               fee_revenue ค่าธรรมเนียมที่ได้รับ · activations ผู้มุ่งหวังที่เปิดใช้งาน
--      ผลจริงคำนวณสดจากข้อมูลแพลตฟอร์ม (lib/provincialKpi.js) ตามนิยาม GMV/Active เดียวกับ WorkOS (Administration → นิยามตัวชี้วัด)
--   2. หน้าเว็บจังหวัด: ภาพปก (storage.file_object) + ข่าว เก็บใน provincial.page.draft/published (jsonb เดิม) — ไม่มีตารางใหม่
-- รันหลัง grant_provincial_agent_p3.sql · รันซ้ำได้
-- ============================================================

CREATE TABLE IF NOT EXISTS provincial.target (
  target_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  province_code  text NOT NULL REFERENCES registry.province(province_code),
  period         text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  metric         text NOT NULL CHECK (metric IN ('new_orgs', 'new_farmers', 'active_orgs', 'gmv', 'fee_revenue', 'activations')),
  target_value   numeric(16,2) NOT NULL CHECK (target_value >= 0),
  note           text CHECK (note IS NULL OR char_length(note) <= 300),
  set_by         text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (province_code, period, metric)
);
CREATE INDEX IF NOT EXISTS target_period ON provincial.target (period);

GRANT SELECT, INSERT, UPDATE, DELETE ON provincial.target TO agrolink_app;
