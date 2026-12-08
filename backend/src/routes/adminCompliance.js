const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const SC = require('../lib/supplierCompliance');
const objectStorage = require('../lib/storage');

const router = express.Router();

/**
 * ระบบจัดซื้อปุ๋ย P2 (db/grant_fertilizer_procurement_p2.sql) — ทีมงาน AgroLink · mount ที่ /admin ต่อจาก routes/admin.js
 *
 *   GET  /admin/supplier-compliance?status=pending|verified|rejected|revoked|expiring|all   เอกสารกำกับของผู้ขาย
 *   POST /admin/supplier-compliance/:id/review   { decision: verify | reject | revoke, note } — ตรวจกับต้นฉบับ/หน่วยงานที่ออกก่อนยืนยัน
 *   GET  /admin/supplier-compliance/files/:fileId
 *   GET  /admin/delivery-lots?q=เลขล็อต          ค้นย้อนกลับเที่ยวส่งมอบตามเลขล็อต/แบตช์ (ผู้ขาย · ผู้ซื้อ · ใบสั่งซื้อ · ผลการรับ)
 */
router.use('/supplier-compliance', requireAuth, requirePlatform);
router.use('/delivery-lots', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const STATUS = ['pending', 'verified', 'rejected', 'revoked', 'expiring', 'all'];

router.get('/supplier-compliance', async (req, res, next) => {
  const status = String(req.query.status || 'pending');
  if (!STATUS.includes(status)) return res.status(400).json({ error: 'invalid_status', valid: STATUS });
  try {
    const out = await db(req, async (c) => {
      let where = 'd.status = $1';
      if (status === 'all') where = "d.status <> 'withdrawn' AND $1::text IS NOT NULL";
      // ใกล้หมดอายุ: ยืนยันแล้วและหมดอายุภายใน 60 วัน (หรือหมดแล้ว)
      if (status === 'expiring') where = "d.status = 'verified' AND d.expires_on IS NOT NULL AND d.expires_on <= (now() AT TIME ZONE 'Asia/Bangkok')::date + 60 AND $1::text IS NOT NULL";
      return (await c.query(
        `SELECT ${SC.DOC_COLS}, o.org_name, o.tax_id,
                (SELECT string_agg(r.role_type, ',') FROM identity.organization_role r WHERE r.org_id = d.org_id AND r.status = 'Verified') AS roles
           FROM ${SC.DOC_FROM} JOIN identity.organization o ON o.org_id = d.org_id
          WHERE ${where} ORDER BY ${status === 'expiring' ? 'd.expires_on' : 'd.created_at'} LIMIT 500`, [status],
      )).rows;
    });
    return res.json(out);
  } catch (err) { return next(err); }
});

router.post('/supplier-compliance/:id/review', async (req, res, next) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'doc_not_found' });
  const b = req.body || {};
  const decision = String(b.decision || '');
  const note = String(b.note || '').trim().slice(0, 500) || null;
  if (!['verify', 'reject', 'revoke'].includes(decision)) return res.status(400).json({ error: 'invalid_decision' });
  if (decision !== 'verify' && (!note || note.length < 2)) return res.status(400).json({ error: 'reason_required' });
  try {
    const out = await db(req, async (c) => {
      const d = (await c.query('SELECT status FROM procurement.supplier_compliance_doc WHERE doc_id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!d) return { status: 404, body: { error: 'doc_not_found' } };
      const from = decision === 'revoke' ? 'verified' : 'pending';
      if (d.status !== from) return { status: 409, body: { error: 'doc_status_conflict', status: d.status } };
      const to = { verify: 'verified', reject: 'rejected', revoke: 'revoked' }[decision];
      await c.query(
        `UPDATE procurement.supplier_compliance_doc SET status = $2, review_note = $3, reviewed_at = now(), updated_at = now() WHERE doc_id = $1`,
        [req.params.id, to, note],
      );
      await logAccess(c, 'write', 'procurement.supplier_compliance_doc', req.params.id);
      return { status: 200, body: (await c.query(`SELECT ${SC.DOC_COLS} FROM ${SC.DOC_FROM} WHERE d.doc_id = $1`, [req.params.id])).rows[0] };
    });
    return res.status(out.status).json(out.body);
  } catch (err) { return next(err); }
});

router.get('/supplier-compliance/files/:fileId', async (req, res, next) => {
  if (!UUID_RE.test(req.params.fileId)) return res.status(404).json({ error: 'file_not_found' });
  try {
    const f = await db(req, async (c) => (await c.query(
      `SELECT o.storage_path, o.content_type, o.original_filename FROM procurement.supplier_compliance_file sf
         JOIN storage.file_object o ON o.file_id = sf.file_id WHERE sf.file_id = $1`, [req.params.fileId],
    )).rows[0]);
    if (!f) return res.status(404).json({ error: 'file_not_found' });
    const buf = await objectStorage.readFile(f.storage_path);
    res.setHeader('Content-Type', f.content_type);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.original_filename)}"`);
    return res.send(buf);
  } catch (err) { return next(err); }
});

router.get('/delivery-lots', async (req, res, next) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2 || q.length > 80) return res.status(400).json({ error: 'query_too_short' });
  try {
    const out = await db(req, async (c) => (await c.query(
      `SELECT d.delivery_id, d.lot_no, to_char(d.manufactured_on, 'YYYY-MM-DD') AS manufactured_on, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on,
              d.quantity, d.status, d.acceptance, d.quality_deduction_percent, d.vehicle_plate, r.round_no, cm.name_th AS commodity_name,
              s.org_name AS supplier_name, e.org_name AS buyer_name, po.po_number, reg.doc_no AS registration_no
         FROM procurement.sourcing_delivery d
         JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
         JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
         JOIN procurement.sourcing_round r ON r.round_id = d.round_id
         LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
         JOIN identity.organization s ON s.org_id = a.mill_org_id
         JOIN identity.organization e ON e.org_id = r.exporter_org_id
         LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
         LEFT JOIN procurement.supplier_compliance_doc reg ON reg.doc_id = o.registration_doc_id
        WHERE lower(d.lot_no) LIKE lower($1) || '%'
        ORDER BY d.delivered_on DESC LIMIT 200`, [q.replace(/[%_\\]/g, (m) => `\\${m}`)],
    )).rows);
    return res.json(out);
  } catch (err) { return next(err); }
});

module.exports = router;
