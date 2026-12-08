const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const SC = require('../lib/supplierCompliance');
const objectStorage = require('../lib/storage');
const { loadMe, need, txn } = require('./ricetrade');

const router = express.Router();

/**
 * ระบบจัดซื้อปุ๋ย P2 (db/grant_fertilizer_procurement_p2.sql) — เอกสารกำกับของผู้ขาย (ทะเบียนผลิตภัณฑ์ / ใบอนุญาต)
 * mount ที่ /ricetrade ต่อจาก routes/ricetrade.js (การบังคับใช้ตอนเสนอราคา/ซื้อตรง/ยืนยันใบสั่งซื้ออยู่ในไฟล์นั้น · ทีมงานตรวจที่ routes/adminCompliance.js)
 *
 *   GET  /compliance/mine                  ผู้ขาย: เอกสารของตน + ใช้ได้หรือไม่ + เหลือกี่วันหมดอายุ
 *   POST /compliance                       ผู้ขาย: ยื่นเอกสาร (รอทีมงานตรวจ) { kind, doc_no, commodity_id?, product_name?, issuer?, issued_on?, expires_on?, note?, file_ids[] }
 *   PUT  /compliance/:id                   ผู้ขาย: แก้เอกสารที่รอตรวจ/ไม่ผ่าน → ส่งตรวจใหม่ (ไฟล์ใหม่แทนไฟล์เดิมถ้าส่งมา)
 *   POST /compliance/:id/withdraw          ผู้ขาย: ถอนเอกสาร (ข้อเสนอที่อ้างทะเบียนนี้จะยืนยันใบสั่งซื้อไม่ได้)
 *   GET  /compliance/files/:fileId         ไฟล์เอกสาร: เจ้าของ · ผู้ซื้อที่ผู้ขายรายนี้เคยเสนอขายให้ (ความต้องการที่ต้องมีเอกสารกำกับ)
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const docOut = async (c, id) => (await c.query(`SELECT ${SC.DOC_COLS} FROM ${SC.DOC_FROM} WHERE d.doc_id = $1`, [id])).rows[0];

async function checkCommodity(c, id) {
  if (!id) return;
  const x = (await c.query('SELECT 1 FROM procurement.commodity WHERE commodity_id = $1 AND active', [id])).rows[0];
  if (!x) fail(400, 'commodity_not_found');
}
const dup = (e) => { if (e && e.code === '23505') fail(409, 'doc_exists'); throw e; };

router.get('/compliance/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return (await c.query(
      `SELECT ${SC.DOC_COLS} FROM ${SC.DOC_FROM} WHERE d.org_id = $1 AND d.status <> 'withdrawn' ORDER BY d.kind, d.created_at DESC`, [me],
    )).rows;
  });
  res.json(out);
}));

router.post('/compliance', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = SC.readDoc(req.body || {});
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return txn(c, async () => {
      await checkCommodity(c, v.commodityId);
      const row = (await c.query(
        `INSERT INTO procurement.supplier_compliance_doc (org_id, kind, doc_no, commodity_id, product_name, issuer, issued_on, expires_on, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING doc_id`,
        [me, v.kind, v.docNo, v.commodityId, v.productName, v.issuer, v.issuedOn, v.expiresOn, v.note],
      ).catch(dup)).rows[0];
      await SC.attachFiles(c, me, row.doc_id, v.files);
      await logAccess(c, 'write', 'procurement.supplier_compliance_doc', row.doc_id);
      return docOut(c, row.doc_id);
    });
  });
  res.status(201).json(out);
}));

router.put('/compliance/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  if (!UUID_RE.test(req.params.id)) fail(404, 'doc_not_found');
  const v = SC.readDoc(req.body || {}, { requireFiles: false });
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return txn(c, async () => {
      const d = (await c.query('SELECT * FROM procurement.supplier_compliance_doc WHERE doc_id = $1 AND org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
      if (!d) fail(404, 'doc_not_found');
      if (!['pending', 'rejected'].includes(d.status)) fail(409, 'doc_not_editable', { status: d.status });
      await checkCommodity(c, v.commodityId);
      await c.query(
        `UPDATE procurement.supplier_compliance_doc SET kind = $2, doc_no = $3, commodity_id = $4, product_name = $5, issuer = $6, issued_on = $7,
                expires_on = $8, note = $9, status = 'pending', review_note = NULL, reviewed_at = NULL, updated_at = now() WHERE doc_id = $1`,
        [d.doc_id, v.kind, v.docNo, v.commodityId, v.productName, v.issuer, v.issuedOn, v.expiresOn, v.note],
      ).catch(dup);
      if (v.files.length) {
        await c.query('DELETE FROM procurement.supplier_compliance_file WHERE doc_id = $1', [d.doc_id]);
        await SC.attachFiles(c, me, d.doc_id, v.files);
      }
      const n = (await c.query('SELECT count(*)::int AS n FROM procurement.supplier_compliance_file WHERE doc_id = $1', [d.doc_id])).rows[0].n;
      if (!n) fail(400, 'doc_file_required');
      await logAccess(c, 'write', 'procurement.supplier_compliance_doc', d.doc_id);
      return docOut(c, d.doc_id);
    });
  });
  res.json(out);
}));

router.post('/compliance/:id/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  if (!UUID_RE.test(req.params.id)) fail(404, 'doc_not_found');
  await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    const x = await c.query(
      `UPDATE procurement.supplier_compliance_doc SET status = 'withdrawn', updated_at = now()
        WHERE doc_id = $1 AND org_id = $2 AND status IN ('pending', 'verified', 'rejected')`, [req.params.id, me],
    );
    if (!x.rowCount) fail(404, 'doc_not_found');
    await logAccess(c, 'write', 'procurement.supplier_compliance_doc', req.params.id);
  });
  res.json({ status: 'withdrawn' });
}));

router.get('/compliance/files/:fileId', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  if (!UUID_RE.test(req.params.fileId)) fail(404, 'file_not_found');
  const f = await db(req, async (c) => {
    const x = (await c.query(
      `SELECT o.storage_path, o.content_type, o.original_filename, d.doc_id
         FROM procurement.supplier_compliance_file sf
         JOIN procurement.supplier_compliance_doc d ON d.doc_id = sf.doc_id
         JOIN storage.file_object o ON o.file_id = sf.file_id
        WHERE sf.file_id = $1 AND (d.org_id = $2 OR EXISTS (
              SELECT 1 FROM procurement.sourcing_offer so JOIN procurement.sourcing_round r ON r.round_id = so.round_id
                JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
               WHERE so.mill_org_id = d.org_id AND r.exporter_org_id = $2 AND cm.compliance_required))`, [req.params.fileId, me],
    )).rows[0];
    if (x) await logAccess(c, 'read', 'procurement.supplier_compliance_doc', x.doc_id);
    return x;
  });
  if (!f) fail(404, 'file_not_found');
  const buf = await objectStorage.readFile(f.storage_path);
  res.setHeader('Content-Type', f.content_type);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.original_filename)}"`);
  res.send(buf);
}));

module.exports = router;
