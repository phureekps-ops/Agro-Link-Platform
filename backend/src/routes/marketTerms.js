const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const MT = require('../lib/marketTerms');

/**
 * เอกสารประกอบตลาดประมูล: สเปค มาตรฐานสินค้า เงื่อนไขเพิ่มเติมของผู้ซื้อ (db/grant_market_terms.sql · lib/marketTerms.js) · mount ที่ /market-terms
 *   GET    /market-terms/standards?q=&request_id=|rfq_id=|commodity_id=&text=&buyer_type=   คลังมาตรฐาน (suggested = ตรงกับสินค้า)
 *          ผู้ซื้อใช้เลือกมาตรฐานตอนขอเปิดตลาด (ต้องแนบ — market_standard_ids / market_standard_files)
 *   GET    /market-terms/:requestId                    ผู้ซื้อ · ทีมงาน · ผู้ขายที่เห็นตลาด (หลังตั้งตลาด)
 *   PUT    /market-terms/:requestId                    { spec?, conditions?, standard_ids? } ผู้ซื้อ/ทีมงาน จนกว่าจะตั้งตลาด
 *   POST   /market-terms/:requestId/files              { filename, content_type, file_base64, label? } PDF/รูป ≤ 5 MB ไม่เกิน 10 ไฟล์
 *   DELETE /market-terms/:requestId/files/:fileId
 *   GET    /market-terms/:requestId/files/:fileId      ดาวน์โหลดไฟล์แนบ/ไฟล์มาตรฐาน
 *   GET    /market-terms/:requestId/pdf                PDF ข้อกำหนดสินค้าและเงื่อนไขตลาด
 */
const router = express.Router();
router.use(requireAuth, (req, res, next) => {
  if (req.subject.subjectType === 'platform') return requirePlatform(req, res, next);
  if (req.subject.subjectType !== 'organization') return res.status(403).json({ error: 'organization_or_platform_required' });
  return next();
});

const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const by = (req) => (req.subject.subjectType === 'platform' ? `admin:${req.subject.adminId || 'platform'}` : `org:${req.subject.subjectId}`);
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));
const asciiName = (n) => String(n || 'file').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
const disposition = (n) => `attachment; filename="${asciiName(n)}"; filename*=UTF-8''${encodeURIComponent(n)}`;

router.get('/standards', async (req, res, next) => {
  try {
    const g = (k) => String(req.query[k] || '');
    res.json(await db(req, (c) => MT.listStandards(c, {
      q: req.query.q, requestId: g('request_id'), rfqId: g('rfq_id'), commodityId: g('commodity_id'), text: g('text'), buyerType: g('buyer_type'), domain: g('domain'), category: g('category'),
    })));
  } catch (err) { send(res, next, err); }
});

router.get('/:requestId', async (req, res, next) => {
  try {
    const out = await db(req, async (c) => {
      const a = await MT.access(c, req.params.requestId, req.subject);
      await logAccess(c, 'read', 'procurement.market_terms', a.q.request_id);
      return MT.view(c, a.q, a.role);
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

async function edit(req, fn) {
  return db(req, async (c) => {
    await c.query('BEGIN');
    try {
      const a = await MT.access(c, req.params.requestId, req.subject);
      if (a.role === 'seller') throw MT.httpErr(404, 'request_not_found');
      const out = await fn(c, a);
      await logAccess(c, 'write', 'procurement.market_terms', a.q.request_id);
      const v = await MT.view(c, a.q, a.role);
      await c.query('COMMIT');
      return out === undefined ? v : { ...v, added: out };
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  });
}

router.put('/:requestId', async (req, res, next) => {
  try { res.json(await edit(req, (c, a) => MT.update(c, a.q, req.body || {}, by(req)))); } catch (err) { send(res, next, err); }
});
router.post('/:requestId/files', async (req, res, next) => {
  try {
    res.status(201).json(await edit(req, (c, a) => MT.addFile(c, a.q, req.body || {}, { subjectType: req.subject.subjectType, subjectId: req.subject.subjectId, by: by(req) })));
  } catch (err) { send(res, next, err); }
});
router.delete('/:requestId/files/:fileId', async (req, res, next) => {
  try { res.json(await edit(req, (c, a) => MT.removeFile(c, a.q, req.params.fileId, by(req)))); } catch (err) { send(res, next, err); }
});

router.get('/:requestId/files/:fileId', async (req, res, next) => {
  try {
    const f = await db(req, async (c) => {
      const a = await MT.access(c, req.params.requestId, req.subject);
      const row = await MT.fileOf(c, a.q, req.params.fileId);
      await logAccess(c, 'read', 'storage.file_object', req.params.fileId);
      return row;
    });
    // eslint-disable-next-line global-require
    const buf = await require('../lib/storage').readFile(f.storage_path);
    res.set('Content-Type', f.content_type).set('Content-Disposition', disposition(f.original_filename)).send(buf);
  } catch (err) { send(res, next, err); }
});

router.get('/:requestId/pdf', async (req, res, next) => {
  try {
    const v = await db(req, async (c) => {
      const a = await MT.access(c, req.params.requestId, req.subject);
      return MT.view(c, a.q, a.role);
    });
    // eslint-disable-next-line global-require
    const pdf = await require('../lib/marketTermsPdf').render(v);
    res.set('Content-Type', 'application/pdf').set('Content-Disposition', disposition(`market-terms-${v.request_id.slice(0, 8)}.pdf`)).send(pdf);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
