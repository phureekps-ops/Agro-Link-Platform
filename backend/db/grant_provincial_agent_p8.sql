-- ============================================================
-- AgroLink Provincial Portal ระยะ 4 ส่วนที่ 4 — โดเมนย่อยรายจังหวัด (เช่น https://khon-kaen.agrolinkthai.com) — 2026-12
--   ข้อตัดสินใจข้อ 8: ใช้แบบ path (/province/<ชื่อจังหวัด>) ก่อน · โดเมนย่อยเปิดเมื่อจังหวัดต้องการแบรนด์ของตน
--   subdomain: ส่วนกลางเปิด/ปิดโดเมนย่อยรายจังหวัด (ปิด = โดเมนย่อยพาไปหน้าแบบ path บน www)
--   ต้องตั้ง DNS แบบ wildcard (*.agrolinkthai.com) และเพิ่มโดเมนใน Render ก่อน — ดู DEPLOY.md ข้อ 68
-- รันหลัง grant_provincial_agent_p7.sql · รันซ้ำได้
-- ============================================================
CREATE TABLE IF NOT EXISTS provincial.subdomain (
  province_code  text PRIMARY KEY REFERENCES registry.province(province_code),
  enabled        boolean NOT NULL DEFAULT false,
  updated_by     text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON provincial.subdomain TO agrolink_app;
