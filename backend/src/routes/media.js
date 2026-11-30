/**
 * GET /media/<uuid>.<jpg|png|webp> — รูปสาธารณะที่เก็บใน object storage (src/lib/media.js, grant_media_storage.sql)
 * ไม่ต้อง login (รูปสินค้า/บริการที่แสดงในตลาดอยู่แล้ว) · media_id เป็น UUID สุ่ม เดาไม่ได้ · cache ได้ 1 ปี (ไฟล์ไม่เปลี่ยน)
 */
const express = require('express');

const { withServiceRole } = require('../db/pool');
const media = require('../lib/media');

const router = express.Router();
const FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp)$/;

router.get('/:file', async (req, res, next) => {
  const m = FILE_RE.exec(req.params.file || '');
  if (!m) return res.status(404).json({ error: 'not_found' });
  try {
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
