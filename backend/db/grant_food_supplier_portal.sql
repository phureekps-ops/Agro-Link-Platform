-- ============================================================
-- ผู้จำหน่ายอาหารทะเล / เนื้อสัตว์ (ไก่ หมู) / ผักผลไม้ → ใช้พอร์ทัลผู้จำหน่ายปัจจัยการผลิต — 2026-12
--   เดิม (grant_provincial_agent_p7.sql) อนุมัติ KYB แล้วได้บทบาท Buyer (พอร์ทัลผู้รับซื้อ)
--   ใหม่: อนุมัติ KYB แล้วได้บทบาท InputSupplier (พอร์ทัลผู้จำหน่ายปัจจัยการผลิต) — แก้ในโค้ด admin.js / portals.js
--   สคริปต์นี้เพิ่มบทบาท InputSupplier ให้องค์กร 3 ประเภทนี้ที่สมัครไว้ก่อนแล้ว (สถานะเดียวกับ KYB ขององค์กร)
--   บทบาท Buyer เดิมไม่ลบ — ถ้าต้องการปิดพอร์ทัลผู้รับซื้อขององค์กรเดิม ให้ทีมงานจัดการในหน้า KYC / KYB
-- รันหลัง grant_provincial_agent_p7.sql · รันซ้ำได้
-- ============================================================
INSERT INTO identity.organization_role (org_id, role_type, status, decided_at, decided_reason)
SELECT o.org_id, 'InputSupplier', o.kyb_status, CASE WHEN o.kyb_status <> 'Pending' THEN now() END, 'ผู้จำหน่ายอาหารสดใช้พอร์ทัลผู้จำหน่ายปัจจัยการผลิต'
  FROM identity.organization o
 WHERE o.org_type IN ('SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier')
   AND o.kyb_status IN ('Pending', 'Verified', 'Rejected')
ON CONFLICT (org_id, role_type) DO NOTHING;
