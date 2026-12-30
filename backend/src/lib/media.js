/**
 * รูปสาธารณะ (รูปเครื่องจักร/บริการ รูปสินค้า รูปปกผู้ผลิตชีวมวล) — grant_media_storage.sql
 *
 * เดิมหน้าเว็บส่งรูปเป็น data: URL แล้ว backend เก็บ base64 ทั้งก้อนลงฐานข้อมูล (ฐานข้อมูลบวม ดึงรายการช้า)
 * ตอนนี้: เมื่อตั้งค่า S3_* (Cloudflare R2) แล้ว รูปที่ส่งมาจะถูกเก็บใน bucket และคอลัมน์เดิมเก็บ URL
 * `https://<backend>/media/<uuid>.<ext>` แทน — หน้าเว็บแสดงด้วย <img src> เหมือนเดิม ไม่ต้องแก้ frontend
 * ยังไม่ตั้ง S3_* = เก็บ data: URL ในฐานข้อมูลแบบเดิม (ดิสก์ของ Render ถูกล้างทุก deploy จึงไม่เก็บลงดิสก์)
 *
 * ค่าที่รับ: data:image/(jpeg|png|webp);base64,… · URL รูปของระบบนี้เอง (ส่งกลับมาตอนแก้ข้อมูลอื่น) · ว่าง
 * ค่าอื่น (URL ภายนอก, ข้อความแปลก ๆ) ปฏิเสธ — กันการฝังลิงก์/โค้ดลงหน้าตลาด
 * PUBLIC_API_URL = URL ของ backend ที่ใช้สร้างลิงก์รูป (ค่าเริ่มต้นคือ URL บน Render ที่หน้าเว็บใช้อยู่)
 */
const crypto = require('crypto');
const storage = require('./storage');

const DEFAULT_PUBLIC_API = 'https://agrolink-backend-vhv6.onrender.com';
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const EXT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' };
const MEDIA_PATH_RE = /\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp)$/;
const DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/;

function badRequest(error) {
  const e = new Error(error);
  e.status = 400;
  e.expose = { error };
  return e;
}

function publicBase(req, env = process.env) {
  if (env.PUBLIC_API_URL) return env.PUBLIC_API_URL.replace(/\/+$/, '');
  if (env.NODE_ENV === 'production' || !req) return DEFAULT_PUBLIC_API;
  const proto = String(req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
  return `${proto}://${req.get('host')}`;
}
function enabled() {
  return storage.driverName() === 's3';
}
/** URL รูปของระบบนี้เอง (host ต้องเป็นของ backend นี้) → { mediaId, ext } หรือ null */
function parseOwnUrl(value, req) {
  if (typeof value !== 'string') return null;
  const m = MEDIA_PATH_RE.exec(value);
  if (!m) return null;
  let u;
  try { u = new URL(value); } catch (e) { return null; }
  const allowed = new Set([new URL(publicBase(req)).host, new URL(DEFAULT_PUBLIC_API).host]);
  if (req && req.get('host')) allowed.add(req.get('host'));
  return allowed.has(u.host) ? { mediaId: m[1], ext: m[2] } : null;
}
function decodeDataUrl(value) {
  const m = DATA_URL_RE.exec(value);
  if (!m) return null;
  const buffer = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  if (!buffer.length) throw badRequest('empty_file');
  if (buffer.length > storage.MAX_BYTES) throw badRequest('photo_too_large');
  return { contentType: m[1], buffer };
}

/** เก็บรูปลง bucket + ทะเบียน media_object แล้วคืน URL (client = connection ที่ SET ROLE agrolink_app แล้ว) */
async function saveImage(client, { buffer, contentType }, { ownerOrgId = null, source, req = null }) {
  const ext = TYPES[contentType];
  return register(client, await storage.saveFile(buffer, { originalFilename: `photo.${ext}`, contentType }), contentType, ext, { ownerOrgId, source, req });
}
/** ลงทะเบียนไฟล์ที่บันทึกแล้ว (รูปหรือคลิป lib/marketShow.js) แล้วคืน URL สาธารณะ */
async function register(client, saved, contentType, ext, { ownerOrgId = null, source, req = null }) {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO storage.media_object (media_id, storage_path, content_type, byte_size, sha256_hash, owner_org_id, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, saved.storagePath, contentType, saved.byteSize, saved.sha256Hash, ownerOrgId, source],
  );
  return `${publicBase(req)}/media/${id}.${ext}`;
}

/**
 * แปลงค่ารูปที่หน้าเว็บส่งมาเป็นค่าที่จะเก็บ · โยน error (status 400, expose) ถ้าค่าไม่ถูกต้อง
 * opts: { ownerOrgId, source, req, required }
 */
async function acceptImage(client, value, opts = {}) {
  if (value == null || value === '') {
    if (opts.required) throw badRequest('invalid_photo_data_url');
    return null;
  }
  if (typeof value !== 'string') throw badRequest('invalid_photo_data_url');
  if (parseOwnUrl(value, opts.req)) return value;
  const decoded = decodeDataUrl(value);
  if (!decoded) throw badRequest('invalid_photo_data_url');
  if (!enabled()) return value; // ยังไม่ตั้ง bucket: เก็บ data: URL แบบเดิม
  return saveImage(client, decoded, opts);
}

/** ที่อยู่ไฟล์ของ URL ในระบบนี้ (data: URL หรือไม่พบ = null) */
async function pathOf(client, url) {
  const m = /\/media\/([0-9a-f-]{36})\.(jpg|png|webp|mp4|webm)$/.exec(String(url || '').slice(-80)); if (!m) return null;
  const row = (await client.query('SELECT storage_path FROM storage.media_object WHERE media_id = $1', [m[1]])).rows[0]; return row ? row.storage_path : null;
}
/** ทะเบียนไฟล์ (ไม่อ่านเนื้อไฟล์) ใช้กับคลิปที่ส่งทีละช่วง */
async function mediaInfo(client, mediaId, ext) {
  const row = (await client.query('SELECT storage_path, content_type, byte_size FROM storage.media_object WHERE media_id = $1', [mediaId])).rows[0];
  return !row || EXT_TYPES[ext] !== row.content_type ? null : row;
}
/** อ่านรูปสำหรับ GET /media/:file */
async function loadMedia(client, mediaId, ext) {
  const row = await mediaInfo(client, mediaId, ext);
  if (!row) return null;
  return { contentType: row.content_type, buffer: await storage.readFile(row.storage_path) };
}

const LEGACY_COLUMNS = [
  { table: 'marketplace.vendor_photo', key: 'photo_id', col: 'photo_data_url', owner: 'org_id', source: 'marketplace.vendor_photo' },
  { table: 'marketplace.product_photo', key: 'photo_id', col: 'photo_data_url', owner: 'org_id', source: 'marketplace.product_photo' },
  { table: 'biomass.producer_profile', key: 'org_id', col: 'cover_photo_data_url', owner: 'org_id', source: 'biomass.producer_profile' },
];

/**
 * ย้ายรูป base64 เดิมในฐานข้อมูลขึ้น bucket (ทำซ้ำได้ ทีละ 20 แถว) — runAsApp = withServiceRole
 * รูปที่เสียหาย/ไม่ใช่รูปที่รองรับ ข้ามไว้ (นับใน skipped) ไม่ลบข้อมูลเดิม
 */
async function migrateLegacy(runAsApp, log = console) {
  if (!enabled()) return null;
  const done = {};
  for (const t of LEGACY_COLUMNS) {
    let moved = 0; let skipped = 0; const bad = new Set();
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const rows = await runAsApp(async (c) => (await c.query(
        `SELECT ${t.key} AS id, ${t.owner} AS owner, ${t.col} AS v FROM ${t.table}
          WHERE ${t.col} LIKE 'data:%' AND NOT (${t.key}::text = ANY($1::text[])) LIMIT 20`, [[...bad]],
      )).rows);
      if (!rows.length) break;
      for (const r of rows) {
        let decoded = null;
        try { decoded = decodeDataUrl(r.v); } catch (e) { decoded = null; }
        if (!decoded) { bad.add(String(r.id)); skipped += 1; continue; }
        // eslint-disable-next-line no-await-in-loop
        await runAsApp(async (c) => {
          await c.query('BEGIN');
          try {
            const url = await saveImage(c, decoded, { ownerOrgId: r.owner, source: t.source });
            const u = await c.query(`UPDATE ${t.table} SET ${t.col} = $2 WHERE ${t.key} = $1 AND ${t.col} = $3`, [r.id, url, r.v]);
            await c.query('COMMIT');
            if (u.rowCount) moved += 1; else bad.add(String(r.id));
          } catch (e) {
            await c.query('ROLLBACK').catch(() => {});
            throw e;
          }
        });
      }
    }
    done[t.table] = { moved, skipped };
  }
  const total = Object.values(done).reduce((a, b) => a + b.moved, 0);
  if (total) log.log(`[media] moved ${total} base64 photo(s) from the database to object storage`, done);
  return done;
}

module.exports = { acceptImage, loadMedia, mediaInfo, pathOf, register, migrateLegacy, parseOwnUrl, decodeDataUrl, publicBase, enabled, LEGACY_COLUMNS, EXT_TYPES };
