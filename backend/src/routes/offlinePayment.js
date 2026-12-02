const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const storage = require('../lib/storage');

const router = express.Router();

/**
 * บันทึกการจ่ายเงินนอกระบบ (backend/db/grant_offline_payment.sql) — mounted at
 * '/procurement' ร่วมกับ procurement.js และ groupbuy.js
 *
 * ใช้เมื่อโอนเงินจริงผ่านธนาคารนอกแพลตฟอร์ม (บัญชี ledger ในระบบยังไม่มีเงินจริง):
 *   1. ผู้จ่าย "แจ้งโอน" พร้อมหลักฐาน (วันที่โอน, เลขอ้างอิง, ลิงก์ https หรือไฟล์สลิป)
 *   2. ผู้รับเงิน "ยืนยันรับเงิน" → ระบบปิดสถานะเหมือนจ่ายผ่าน ledger
 *      (procurement.confirm_offline_payment) หรือ "ไม่พบยอดโอน" → ผู้จ่ายแจ้งใหม่ได้
 *
 * ใช้กับ 2 อย่าง:
 *   - ใบแจ้งหนี้: ผู้จ่าย = ผู้ออก PO, ผู้รับ = ผู้ออกใบแจ้งหนี้ (ผู้ขาย)
 *   - ส่วนแบ่งต้นทุนรวมออเดอร์: ผู้จ่าย = สหกรณ์ผู้ร่วมรอบ, ผู้รับ = สหกรณ์หัวขบวน
 */
router.use(requireAuth);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isEligible = (t) => t === 'farmer' || t === 'organization';

class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };

function wrap(fn) {
  return async (req, res, next) => {
    try {
      if (!isEligible(req.subject.subjectType)) fail(403, 'farmer_or_organization_subject_required');
      await fn(req, res);
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json(err.body);
      if (err && err.code === '23505') return res.status(409).json({ error: 'offline_payment_already_reported' });
      return next(err);
    }
  };
}

function bangkokToday() {
  return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
}

/** ตรวจข้อมูลแจ้งโอน + บันทึกไฟล์หลักฐาน (ถ้ามี) — คืนค่าคอลัมน์สำหรับ INSERT */
async function readReport(body) {
  const b = body || {};
  const paidOn = String(b.paid_on || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(`${paidOn}T00:00:00Z`))) fail(400, 'invalid_paid_on');
  const today = bangkokToday();
  if (paidOn > today) fail(400, 'paid_on_in_future');
  const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - 366 * 864e5).toISOString().slice(0, 10);
  if (paidOn < oldest) fail(400, 'paid_on_too_old');

  const bankRef = String(b.bank_ref || '').trim();
  if (bankRef.length < 2 || bankRef.length > 120) fail(400, 'invalid_bank_ref');

  const note = b.note == null ? null : String(b.note).trim().slice(0, 1000) || null;

  let evidenceUrl = b.evidence_url == null ? '' : String(b.evidence_url).trim();
  if (evidenceUrl) {
    if (evidenceUrl.length > 500 || !/^https:\/\/[^\s]+$/i.test(evidenceUrl)) fail(400, 'invalid_evidence_url');
  } else evidenceUrl = null;

  let file = null;
  if (b.file_base64) {
    const contentType = String(b.content_type || '');
    let buffer;
    try { buffer = storage.decodeBase64Payload(String(b.file_base64), contentType); } catch (e) { fail(400, e.message); }
    const name = String(b.file_name || 'slip').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200); // eslint-disable-line no-control-regex
    const saved = await storage.saveFile(buffer, { originalFilename: name, contentType });
    file = { path: saved.storagePath, name, contentType };
  }
  if (!evidenceUrl && !file) fail(400, 'evidence_required');
  return { paidOn, bankRef, note, evidenceUrl, file };
}

/** มีรายการรอตรวจ/ยืนยันแล้วอยู่ → 409 ก่อนบันทึกไฟล์ (ไม่ให้เหลือไฟล์ค้าง) */
async function assertNoOpenReport(client, column, id) {
  const open = (await client.query(
    `SELECT status FROM procurement.offline_payment WHERE ${column} = $1 AND status IN ('reported', 'confirmed') LIMIT 1`, [id],
  )).rows[0];
  if (open) fail(409, 'offline_payment_already_reported', { current_status: open.status });
}

async function insertReport(client, target, payer, payee, amount, r) {
  const { rows } = await client.query(
    `INSERT INTO procurement.offline_payment
       (invoice_id, settlement_line_id, payer_subject_type, payer_subject_id, payee_subject_type, payee_subject_id,
        amount, paid_on, bank_ref, evidence_url, evidence_storage_path, evidence_file_name, evidence_content_type, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING payment_id, status, amount, paid_on, bank_ref, reported_at`,
    [target.invoiceId || null, target.lineId || null, payer.type, payer.id, payee.type, payee.id, amount,
      r.paidOn, r.bankRef, r.evidenceUrl, r.file && r.file.path, r.file && r.file.name, r.file && r.file.contentType, r.note],
  );
  await logAccess(client, 'write', 'procurement.offline_payment', rows[0].payment_id);
  return rows[0];
}

/**
 * POST /procurement/invoices/:id/offline-payments — ผู้ออก PO แจ้งว่าโอนเงินตามใบแจ้งหนี้แล้ว
 * Body: { paid_on, bank_ref, evidence_url? | file_base64 + content_type + file_name?, note? }
 */
router.post('/invoices/:id/offline-payments', wrap(async (req, res) => {
  const s = req.subject;
  if (!UUID_RE.test(req.params.id)) fail(404, 'invoice_not_found');
  const out = await withSessionContext(s.subjectType, s.subjectId, async (client) => {
    const inv = (await client.query(
      `SELECT inv.invoice_id, inv.status, inv.amount, inv.issued_by_subject_type, inv.issued_by_subject_id,
              po.issued_by_subject_type AS po_type, po.issued_by_subject_id AS po_id
         FROM procurement.invoice inv JOIN procurement.purchase_order po ON po.po_id = inv.po_id
        WHERE inv.invoice_id = $1`, [req.params.id],
    )).rows[0];
    if (!inv) fail(404, 'invoice_not_found');
    if (inv.po_type !== s.subjectType || inv.po_id !== s.subjectId) fail(403, 'payer_must_be_po_issuer');
    if (inv.status !== 'issued') fail(409, 'invoice_not_payable', { current_status: inv.status });
    await assertNoOpenReport(client, 'invoice_id', inv.invoice_id);
    const r = await readReport(req.body);
    return insertReport(client, { invoiceId: inv.invoice_id }, { type: s.subjectType, id: s.subjectId },
      { type: inv.issued_by_subject_type, id: inv.issued_by_subject_id }, inv.amount, r);
  });
  res.status(201).json(out);
}));

/**
 * POST /procurement/group-buys/:id/settlement/lines/:lineId/offline-payments
 * สหกรณ์ผู้ร่วมรอบแจ้งว่าโอนส่วนแบ่งต้นทุนให้หัวขบวนแล้ว (บรรทัดสถานะ pending หรือ failed)
 */
router.post('/group-buys/:id/settlement/lines/:lineId/offline-payments', wrap(async (req, res) => {
  const s = req.subject;
  if (s.subjectType !== 'organization') fail(403, 'organization_subject_required');
  if (!UUID_RE.test(req.params.id) || !UUID_RE.test(req.params.lineId)) fail(404, 'settlement_line_not_found');
  const out = await withSessionContext(s.subjectType, s.subjectId, async (client) => {
    const line = (await client.query(
      `SELECT l.line_id, l.status, l.amount, l.participant_org_id, p.lead_org_id
         FROM procurement.group_buy_settlement_line l
         JOIN procurement.group_buy_settlement_plan p ON p.plan_id = l.plan_id
        WHERE l.line_id = $1 AND p.group_buy_id = $2`, [req.params.lineId, req.params.id],
    )).rows[0];
    if (!line) fail(404, 'settlement_line_not_found');
    if (line.participant_org_id !== s.subjectId) fail(403, 'payer_must_be_participant');
    if (!['pending', 'failed'].includes(line.status)) fail(409, 'settlement_line_not_payable', { current_status: line.status });
    await assertNoOpenReport(client, 'settlement_line_id', line.line_id);
    const r = await readReport(req.body);
    return insertReport(client, { lineId: line.line_id }, { type: 'organization', id: s.subjectId },
      { type: 'organization', id: line.lead_org_id }, line.amount, r);
  });
  res.status(201).json(out);
}));

/**
 * GET /procurement/offline-payments/mine — รายการแจ้งโอนที่ผู้เรียกเป็นผู้จ่ายหรือผู้รับ (ล่าสุดก่อน)
 */
router.get('/offline-payments/mine', wrap(async (req, res) => {
  const s = req.subject;
  const rows = await withSessionContext(s.subjectType, s.subjectId, async (client) => (await client.query(
    `SELECT op.payment_id, op.invoice_id, op.settlement_line_id, op.amount, op.paid_on, op.bank_ref,
            op.evidence_url, op.evidence_file_name, (op.evidence_storage_path IS NOT NULL) AS has_file,
            op.note, op.status, op.reported_at, op.decided_at, op.decision_note,
            inv.invoice_no, p.group_buy_id,
            (op.payer_subject_type = $1 AND op.payer_subject_id = $2) AS is_payer,
            (op.payee_subject_type = $1 AND op.payee_subject_id = $2) AS is_payee,
            COALESCE(payer_org.org_name, op.payer_subject_type) AS payer_name,
            COALESCE(payee_org.org_name, op.payee_subject_type) AS payee_name
       FROM procurement.offline_payment op
       LEFT JOIN procurement.invoice inv ON inv.invoice_id = op.invoice_id
       LEFT JOIN procurement.group_buy_settlement_line l ON l.line_id = op.settlement_line_id
       LEFT JOIN procurement.group_buy_settlement_plan p ON p.plan_id = l.plan_id
       LEFT JOIN identity.organization payer_org ON op.payer_subject_type = 'organization' AND payer_org.org_id = op.payer_subject_id
       LEFT JOIN identity.organization payee_org ON op.payee_subject_type = 'organization' AND payee_org.org_id = op.payee_subject_id
      WHERE (op.payer_subject_type = $1 AND op.payer_subject_id = $2)
         OR (op.payee_subject_type = $1 AND op.payee_subject_id = $2)
      ORDER BY op.reported_at DESC
      LIMIT 500`, [s.subjectType, s.subjectId],
  )).rows);
  res.json(rows);
}));

async function loadForParty(client, s, id, { lock = false } = {}) {
  if (!UUID_RE.test(id)) fail(404, 'offline_payment_not_found');
  const p = (await client.query(
    `SELECT * FROM procurement.offline_payment WHERE payment_id = $1${lock ? ' FOR UPDATE' : ''}`, [id],
  )).rows[0];
  if (!p) fail(404, 'offline_payment_not_found');
  const isPayer = p.payer_subject_type === s.subjectType && p.payer_subject_id === s.subjectId;
  const isPayee = p.payee_subject_type === s.subjectType && p.payee_subject_id === s.subjectId;
  if (!isPayer && !isPayee) fail(404, 'offline_payment_not_found');
  return { p, isPayer, isPayee };
}

/** POST /procurement/offline-payments/:id/confirm — ผู้รับเงินยืนยันว่าได้รับเงินแล้ว */
router.post('/offline-payments/:id/confirm', wrap(async (req, res) => {
  const s = req.subject;
  const note = (req.body && req.body.note) ? String(req.body.note).trim().slice(0, 1000) : null;
  const out = await withSessionContext(s.subjectType, s.subjectId, async (client) => {
    const { isPayee } = await loadForParty(client, s, req.params.id);
    if (!isPayee) fail(403, 'payee_required');
    let kind;
    try {
      kind = (await client.query('SELECT procurement.confirm_offline_payment($1, $2, $3, $4) AS kind',
        [req.params.id, s.subjectType, s.subjectId, note])).rows[0].kind;
    } catch (e) {
      if (e.code === 'P0001') fail(409, 'cannot_confirm_offline_payment', { detail: e.message });
      throw e;
    }
    await logAccess(client, 'write', 'procurement.offline_payment', req.params.id);
    return { status: 'confirmed', target: kind };
  });
  res.json(out);
}));

/** POST /procurement/offline-payments/:id/reject { reason } — ผู้รับเงินแจ้งว่าไม่พบยอดโอน */
router.post('/offline-payments/:id/reject', wrap(async (req, res) => {
  const s = req.subject;
  const reason = String((req.body && req.body.reason) || '').trim();
  if (reason.length < 2) fail(400, 'reason_required');
  const out = await withSessionContext(s.subjectType, s.subjectId, async (client) => {
    const { p, isPayee } = await loadForParty(client, s, req.params.id);
    if (!isPayee) fail(403, 'payee_required');
    if (p.status !== 'reported') fail(409, 'offline_payment_already_decided', { current_status: p.status });
    const { rowCount } = await client.query(
      `UPDATE procurement.offline_payment SET status = 'rejected', decided_at = now(), decision_note = $2
        WHERE payment_id = $1 AND status = 'reported'`, [p.payment_id, reason.slice(0, 1000)],
    );
    if (!rowCount) fail(409, 'offline_payment_already_decided');
    await logAccess(client, 'write', 'procurement.offline_payment', p.payment_id);
    return { status: 'rejected' };
  });
  res.json(out);
}));

/** GET /procurement/offline-payments/:id/evidence — ไฟล์สลิป (ผู้จ่ายหรือผู้รับเท่านั้น) */
router.get('/offline-payments/:id/evidence', wrap(async (req, res) => {
  const s = req.subject;
  const out = await withSessionContext(s.subjectType, s.subjectId, async (client) => {
    const { p } = await loadForParty(client, s, req.params.id);
    if (!p.evidence_storage_path) fail(404, 'no_evidence_file');
    await logAccess(client, 'read', 'procurement.offline_payment', p.payment_id);
    return { p, buf: await storage.readFile(p.evidence_storage_path) };
  });
  res.set({
    'Content-Type': out.p.evidence_content_type || 'application/octet-stream',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(out.p.evidence_file_name || 'slip')}`,
  });
  res.send(out.buf);
}));

module.exports = router;
