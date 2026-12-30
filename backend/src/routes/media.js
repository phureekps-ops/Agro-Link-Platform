/**
 * GET /media/<uuid>.<jpg|png|webp> — รูปสาธารณะที่เก็บใน object storage (src/lib/media.js, grant_media_storage.sql)
 *   <uuid>.<mp4|webm> — คลิปสินค้า (lib/marketShow.js) ส่งเป็นช่วงตาม Range ครั้งละไม่เกิน 4 MB ให้มือถือเล่นได้โดยไม่ต้องโหลดทั้งไฟล์
 * ไม่ต้อง login (รูปสินค้า/บริการที่แสดงในตลาดอยู่แล้ว) · media_id เป็น UUID สุ่ม เดาไม่ได้ · cache ได้ 1 ปี (ไฟล์ไม่เปลี่ยน)
 */
const express = require('express');

const { withServiceRole } = require('../db/pool');
const media = require('../lib/media');
const storage = require('../lib/storage');

const router = express.Router();
const FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp|mp4|webm)$/;
const CHUNK = 4 * 1024 * 1024;
const HEAD = { 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff' };
async function sendClip(req, res, f) {
  const size = Number(f.byte_size); const h = { ...HEAD, 'Content-Type': f.content_type, 'Accept-Ranges': 'bytes' }; const r = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
  if (!r || (!r[1] && !r[2])) { res.set({ ...h, 'Content-Length': String(size) }); if (req.method === 'HEAD') return res.end(); return res.send(await storage.readFile(f.storage_path)); }
  const start = r[1] ? Number(r[1]) : Math.max(size - Number(r[2]), 0); const want = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
  if (!(start < size) || want < start) return res.status(416).set({ ...h, 'Content-Range': `bytes */${size}` }).end();
  const end = Math.min(want, start + CHUNK - 1); const buf = await storage.readRange(f.storage_path, start, end); return res.status(206).set({ ...h, 'Content-Range': `bytes ${start}-${end}/${size}` }).send(buf);
}

router.get('/:file', async (req, res, next) => {
  const m = FILE_RE.exec(req.params.file || '');
  if (!m) return res.status(404).json({ error: 'not_found' });
  try {
    if (['mp4', 'webm'].includes(m[2])) { const f = await withServiceRole((c) => media.mediaInfo(c, m[1], m[2])); return f ? await sendClip(req, res, f) : res.status(404).json({ error: 'not_found' }); }
    const out = await withServiceRole((c) => media.loadMedia(c, m[1], m[2]));
    if (!out) return res.status(404).json({ error: 'not_found' });
    res.set({
      'Content-Type': out.contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    return res.send(out.buffer);
  } catch (err) {
    if (err.code === 'ENOENT') return res.status(404).json({ error: 'not_found' });
    if (['42P01', '3F000'].includes(err.code)) return res.status(404).json({ error: 'not_found' });
    return next(err);
  }
});

module.exports = router;
