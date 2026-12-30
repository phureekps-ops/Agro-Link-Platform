const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

/**
 * Object storage adapter (see backend/db/grant_object_storage.sql for the
 * storage.file_object metadata table this writes alongside). Every function
 * here is deliberately the ONLY place that touches file bytes for uploads —
 * nothing in routes/storage.js or any other route needs to know where the
 * bytes live.
 *
 * ที่เก็บไฟล์ (2026-11-30):
 *   - ตั้ง S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY (Cloudflare R2 หรือ S3) → เก็บที่ bucket
 *     ไฟล์ไม่หายเมื่อ deploy/รีสตาร์ต (ดิสก์ของ Render แบบไม่มี persistent disk ถูกล้างทุกครั้ง)
 *   - ไม่ตั้ง → ดิสก์เครื่อง (STORAGE_ROOT) แบบเดิม ใช้ตอนพัฒนา/ทดสอบ
 *   - ไฟล์เก่าที่อยู่บนดิสก์: อ่านจาก bucket ไม่เจอจะลองดิสก์แล้วอัปโหลดขึ้น bucket ให้เอง (migrateLocalFiles()
 *     ตอนเริ่มระบบก็อัปโหลดให้ทั้งหมด) · storage_path รูปแบบเดิม (uuid.ext) ไม่ต้องแก้ข้อมูลในฐานข้อมูล
 *
 * STORAGE_ROOT defaults to backend/storage_data/ (sibling of src/).
 */
const s3 = require('./s3');

const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(__dirname, '..', '..', 'storage_data');

function remote() {
  return s3.config();
}
function driverName() {
  return remote() ? 's3' : 'local';
}

const MAX_BYTES = 5 * 1024 * 1024; // 5MB — matches the file_object_byte_size_check DB constraint and express.json's own 5mb body limit (server.js).

// Small allowlist rather than accepting any content_type — this sandbox
// only ever needs scanned documents/photos, not arbitrary file types.
const ALLOWED_CONTENT_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
]);

function ensureStorageRoot() {
  if (!fs.existsSync(STORAGE_ROOT)) {
    fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  }
}

/**
 * Decodes a data: URL or bare base64 string into a Buffer, validating size
 * and (if a data: URL) the declared MIME type against ALLOWED_CONTENT_TYPES.
 * Throws a plain Error with a short machine-readable message — routes map
 * these to 400 responses, same shape as every other validation error in
 * this codebase.
 */
function decodeBase64Payload(fileBase64, contentType) {
  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    throw new Error('unsupported_content_type');
  }
  let raw = fileBase64;
  const dataUrlMatch = /^data:([^;]+);base64,(.*)$/s.exec(fileBase64);
  if (dataUrlMatch) {
    if (dataUrlMatch[1] !== contentType) {
      throw new Error('content_type_mismatch');
    }
    raw = dataUrlMatch[2];
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) {
    throw new Error('empty_file');
  }
  if (buffer.length > MAX_BYTES) {
    throw new Error('file_too_large');
  }
  return buffer;
}

/**
 * Writes `buffer` to disk under a content-addressed-ish filename (random
 * UUID, not the sha256 itself — two different uploads of the same bytes
 * get two distinct file_object rows/files, matching the "files are
 * immutable, never deduplicated" design decision in the migration's header
 * comment) and returns everything the caller needs to INSERT a storage.
 * file_object row.
 */
async function saveFile(buffer, { originalFilename, contentType, timeoutMs }) {
  const sha256Hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const ext = path.extname(originalFilename || '').slice(0, 10).replace(/[^a-zA-Z0-9.]/g, '');
  const storagePath = `${crypto.randomUUID()}${ext}`;
  const cfg = remote();
  if (cfg) {
    await s3.putObject(cfg, storagePath, buffer, contentType || 'application/octet-stream', timeoutMs ? { timeoutMs } : {});
  } else {
    ensureStorageRoot();
    await fsp.writeFile(path.join(STORAGE_ROOT, storagePath), buffer);
  }
  return { storagePath, sha256Hash, byteSize: buffer.length };
}

function localPath(storagePath) {
  const p = path.join(STORAGE_ROOT, path.basename(String(storagePath)));
  return p;
}

async function readFile(storagePath) {
  const cfg = remote();
  if (cfg) {
    const buf = await s3.getObject(cfg, storagePath);
    if (buf) return buf;
    // ไฟล์ที่อัปโหลดก่อนย้ายไป bucket และยังอยู่บนดิสก์เครื่องนี้ → ย้ายขึ้น bucket แล้วส่งให้
    const local = await fsp.readFile(localPath(storagePath)).catch(() => null);
    if (local) {
      await s3.putObject(cfg, storagePath, local, 'application/octet-stream').catch((e) => console.error('[storage] lazy upload failed', e.message));
      return local;
    }
    const e = new Error('file_bytes_missing');
    e.code = 'ENOENT';
    throw e;
  }
  return fsp.readFile(localPath(storagePath));
}

/** อ่านไฟล์ช่วงเดียว (คลิป: เบราว์เซอร์ขอทีละช่วง) · start–end รวมปลายทั้งสองข้าง */
async function readRange(storagePath, start, end) {
  const cfg = remote();
  if (cfg) { const buf = await s3.getObject(cfg, storagePath, { range: `bytes=${start}-${end}` }); if (buf) return buf.length > end - start + 1 ? buf.subarray(start, end + 1) : buf; const e = new Error('file_bytes_missing'); e.code = 'ENOENT'; throw e; }
  const h = await fsp.open(localPath(storagePath), 'r'); try { const b = Buffer.alloc(end - start + 1); const { bytesRead } = await h.read(b, 0, b.length, start); return b.subarray(0, bytesRead); } finally { await h.close(); }
}

/** ลบตัวไฟล์ตามระยะเก็บ (ทั้ง bucket และดิสก์เครื่อง) · แถวใน storage.file_object ยังอยู่เป็นประวัติ */
async function deleteFile(storagePath) {
  const cfg = remote();
  if (cfg) await s3.deleteObject(cfg, storagePath);
  await fsp.rm(localPath(storagePath), { force: true });
}

/** อัปโหลดไฟล์บนดิสก์เครื่องนี้ที่ยังไม่มีใน bucket (ทำซ้ำได้) · คืนจำนวนไฟล์ที่อัปโหลด */
async function migrateLocalFiles(log = console) {
  const cfg = remote();
  if (!cfg || !fs.existsSync(STORAGE_ROOT)) return 0;
  let n = 0;
  for (const name of await fsp.readdir(STORAGE_ROOT)) {
    const full = path.join(STORAGE_ROOT, name);
    // eslint-disable-next-line no-await-in-loop
    if (!(await fsp.stat(full)).isFile()) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await s3.headObject(cfg, name)) continue;
    // eslint-disable-next-line no-await-in-loop
    await s3.putObject(cfg, name, await fsp.readFile(full), 'application/octet-stream');
    n += 1;
  }
  if (n) log.log(`[storage] uploaded ${n} local file(s) to the bucket`);
  return n;
}

module.exports = {
  STORAGE_ROOT,
  driverName,
  migrateLocalFiles,
  MAX_BYTES,
  ALLOWED_CONTENT_TYPES,
  decodeBase64Payload,
  saveFile,
  readFile,
  readRange,
  deleteFile,
};
