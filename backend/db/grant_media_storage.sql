-- AgroLink -- รูปสินค้า/บริการเก็บที่ object storage (Cloudflare R2) แทน base64 ในฐานข้อมูล
--
--   storage.media_object  ทะเบียนรูปสาธารณะ (รูปเครื่องจักร/บริการ รูปสินค้า รูปปกผู้ผลิตชีวมวล)
--                         เปิดดูได้ที่ GET /media/<media_id>.<ext> โดยไม่ต้อง login (เหมือนเดิมที่รูปแสดงในตลาดอยู่แล้ว)
--                         media_id เป็น UUID สุ่ม เดาไม่ได้ · เก็บเฉพาะ image/jpeg, image/png, image/webp
--   คอลัมน์เดิม (photo_data_url / cover_photo_data_url) เก็บ URL ของรูปแทน data: URL
--   backend แปลงรูป base64 เดิมให้เองตอนเริ่มระบบ เมื่อตั้งค่า S3_* แล้ว (src/lib/media.js)
--
-- รันหลัง grant_object_storage.sql · รันซ้ำได้
-- ============================================================================
SET client_min_messages = warning;

CREATE TABLE IF NOT EXISTS storage.media_object (
  media_id      uuid PRIMARY KEY DEFAULT public.uuid_generate_v4(),
  storage_path  text NOT NULL UNIQUE,
  content_type  text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size     int NOT NULL CHECK (byte_size > 0 AND byte_size <= 5242880),
  sha256_hash   text NOT NULL,
  owner_org_id  uuid,
  source        text NOT NULL CHECK (length(source) <= 60),
  created_at    timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON storage.media_object TO agrolink_app;
-- ย้ายรูป base64 เดิมออก: เปลี่ยนค่าในคอลัมน์รูปเป็น URL (ไม่แตะคอลัมน์อื่น)
GRANT UPDATE (photo_data_url) ON marketplace.vendor_photo, marketplace.product_photo TO agrolink_app;
