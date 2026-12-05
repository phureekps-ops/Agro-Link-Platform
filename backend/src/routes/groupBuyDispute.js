const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const D = require('../lib/groupBuyDispute');
const { loadNote } = require('./groupBuyQuality');

const router = express.Router();

/**
 * ข้อโต้แย้งการตรวจรับ · แล็บอิสระ · คืนสินค้า · เคลม · คะแนนความเป็นธรรม — ระยะ 2 ส่วน B (backend/db/grant_group_buy_dispute.sql)
 *
 *   POST /delivery-notes/:id/dispute/events        ห้องเจรจา: { kind: message | price_proposal | return_proposal | lab_proposal, ... }
 *        price_proposal   { unit_price, quantity }          ราคาต่อหน่วยและปริมาณที่จ่าย
 *        return_proposal  { return_quantity, unit_price? }  คืนสินค้าบางส่วน/ทั้งหมด ที่เหลือจ่ายราคาที่เสนอ (ค่าเริ่มต้น = ข้อเสนอปัจจุบัน)
 *        lab_proposal     { lab_name, lab_contact? }        แล็บอิสระ (ตกลงแล้ว ผลของแล็บนั้นผูกพัน)
 *   POST /dispute-events/:id/respond               อีกฝ่าย: { accept: true|false, note }
 *   POST /delivery-notes/:id/dispute/escalate      ส่งทีมงาน AgroLink ชี้ขาด { note } (เลย 30 วัน ระบบส่งเอง)
 *   POST /delivery-notes/:id/claims                ผู้ซื้อ: เคลมหลังตรวจรับ (ภายใน 30 วัน) { claim_type, reason, amount, evidence_url? }
 *   POST /quality-claims/:id/respond               ผู้ขาย: { action: accept | partial | reject, amount?, note }
 *   POST /quality-claims/:id/escalate              ผู้ซื้อ: ส่งทีมงานชี้ขาด (หลังผู้ขายปฏิเสธ/ยอมรับบางส่วน) { note }
 *   POST /quality-claims/:id/close                 ผู้ซื้อ: ได้รับเงินคืน/ลดหนี้นอกระบบแล้ว
 *   GET  /fairness?org_ids=a,b                     คะแนนความเป็นธรรม (ผู้ขาย/ผู้ซื้อ) — องค์กรที่ผ่าน KYB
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
    // HttpError ของไฟล์นี้หรือของ routes/groupBuyQuality.js (loadNote)
    if (err && err.status && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
// ทั้งคำขอในธุรกรรมเดียว — เขียนหลายตารางแล้วผิดพลาดกลางทาง = ย้อนทั้งหมด (และ FOR UPDATE มีผลจริง)
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, async (client) => {
  await client.query('BEGIN');
  try {
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
});
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const optUrl = (v) => {
  const u = str(v);
  if (!u) return null;
  if (!/^https:\/\//i.test(u) || u.length > 1000) fail(400, 'invalid_evidence_url');
  return u;
};
const other = (side) => (side === 'buyer' ? 'seller' : 'buyer');

async function openDispute(client, n) {
  const d = (await client.query('SELECT * FROM procurement.quality_dispute WHERE delivery_note_id = $1 FOR UPDATE', [n.delivery_note_id])).rows[0];
  if (!d) fail(409, 'no_dispute');
  if (d.status === 'resolved') fail(409, 'dispute_resolved');
  return d;
}

router.post('/delivery-notes/:id/dispute/events', wrap(async (req, res) => {
  const b = req.body || {};
  const kind = str(b.kind);
  if (!['message', 'price_proposal', 'return_proposal', 'lab_proposal'].includes(kind)) fail(400, 'invalid_kind');
  const message = str(b.message) || null;
  if (message && message.length > 1000) fail(400, 'invalid_message');
  if (kind === 'message' && !message) fail(400, 'message_required');
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    const d = await openDispute(client, n);
    if (d.status === 'escalated' && kind !== 'message') fail(409, 'dispute_escalated');
    const s = (await client.query('SELECT * FROM procurement.quality_settlement WHERE delivery_note_id = $1', [n.delivery_note_id])).rows[0];
    let unitPrice = null; let quantity = null; let ret = null; let labName = null; let labContact = null;
    if (kind === 'price_proposal') {
      unitPrice = num(b.unit_price);
      quantity = num(b.quantity);
      if (!(unitPrice >= 0) || unitPrice > Number(s.unit_price)) fail(400, 'invalid_unit_price', { max: Number(s.unit_price) });
      if (!(quantity > 0) || quantity > Number(s.ordered_quantity)) fail(400, 'invalid_quantity', { max: Number(s.ordered_quantity) });
    } else if (kind === 'return_proposal') {
      ret = num(b.return_quantity);
      const base = Number(s.payable_quantity);
      if (!(ret > 0) || ret > base) fail(400, 'invalid_return_quantity', { max: base });
      unitPrice = num(b.unit_price) === null ? Number(s.adjusted_unit_price) : num(b.unit_price);
      if (!(unitPrice >= 0) || unitPrice > Number(s.unit_price)) fail(400, 'invalid_unit_price', { max: Number(s.unit_price) });
      quantity = Math.round((base - ret) * 1000) / 1000;
    } else if (kind === 'lab_proposal') {
      if (d.status === 'lab_pending') fail(409, 'lab_already_agreed');
      labName = str(b.lab_name);
      labContact = str(b.lab_contact) || null;
      if (labName.length < 2 || labName.length > 200) fail(400, 'lab_name_required');
      if (labContact && labContact.length > 300) fail(400, 'invalid_lab_contact');
    }
    const isProposal = kind !== 'message';
    if (isProposal) {
      // ข้อเสนอใหม่แทนข้อเสนอที่ยังค้าง (ทั้งสองฝ่าย) — เจรจาทีละข้อเสนอ
      await client.query(
        `UPDATE procurement.quality_dispute_event SET proposal_status = 'superseded' WHERE dispute_id = $1 AND proposal_status = 'open'`, [d.dispute_id],
      );
    }
    const e = (await client.query(
      `INSERT INTO procurement.quality_dispute_event
         (dispute_id, side, kind, message, unit_price, quantity, return_quantity, lab_name, lab_contact, proposal_status, org_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [d.dispute_id, n.side, kind, message, unitPrice, quantity, ret, labName, labContact, isProposal ? 'open' : null, req.subject.subjectId],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.quality_dispute', d.dispute_id);
    return e;
  });
  res.status(201).json(out);
}));

router.post('/dispute-events/:id/respond', wrap(async (req, res) => {
  needUuid(req.params.id, 'event_not_found');
  const accept = req.body && req.body.accept === true;
  const note = str(req.body && req.body.note) || null;
  if (note && note.length > 1000) fail(400, 'invalid_message');
  if (!accept && !note) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    const e = (await client.query(
      `SELECT e.*, d.delivery_note_id, d.status AS dispute_status FROM procurement.quality_dispute_event e
         JOIN procurement.quality_dispute d ON d.dispute_id = e.dispute_id WHERE e.event_id = $1 FOR UPDATE OF e`, [req.params.id],
    )).rows[0];
    if (!e) fail(404, 'event_not_found');
    const n = await loadNote(client, e.delivery_note_id, req.subject.subjectId);
    if (e.proposal_status !== 'open') fail(409, 'proposal_not_open');
    if (e.side !== other(n.side)) fail(403, 'cannot_respond_own_proposal');
    if (e.dispute_status === 'escalated') fail(409, 'dispute_escalated');
    await client.query('UPDATE procurement.quality_dispute_event SET proposal_status = $2 WHERE event_id = $1', [e.event_id, accept ? 'accepted' : 'rejected']);
    await client.query(
      `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message, responds_to, org_id) VALUES ($1, $2, 'response', $3, $4, $5)`,
      [e.dispute_id, n.side, note || (accept ? 'ยอมรับข้อเสนอ' : 'ไม่ยอมรับข้อเสนอ'), e.event_id, req.subject.subjectId],
    );
    let result = { accepted: accept };
    if (accept && e.kind === 'lab_proposal') {
      await client.query(
        `UPDATE procurement.quality_dispute SET status = 'lab_pending', lab_name = $2, lab_contact = $3, lab_agreed_at = now() WHERE dispute_id = $1`,
        [e.dispute_id, e.lab_name, e.lab_contact],
      );
      result = { accepted: true, lab_name: e.lab_name };
    } else if (accept) {
      const r = await D.applyOutcome(client, n.delivery_note_id, {
        unitPrice: e.unit_price, quantity: e.quantity, returnQuantity: e.return_quantity || 0,
        how: e.kind === 'return_proposal' ? 'returned' : 'negotiated', resolution: e.kind === 'return_proposal' ? 'returned' : 'negotiated',
        side: n.side, message: e.kind === 'return_proposal' ? `ตกลงคืนสินค้า ${Number(e.return_quantity)} ที่เหลือ ${Number(e.quantity)} × ${Number(e.unit_price)} บาท`
          : `ตกลง ${Number(e.quantity)} × ${Number(e.unit_price)} บาท`,
      });
      if (r.error) fail(409, r.error, r);
      result = { accepted: true, settlement: r.settlement };
    }
    await logAccess(client, 'write', 'procurement.quality_dispute', e.dispute_id);
    return result;
  });
  res.json(out);
}));

router.post('/delivery-notes/:id/dispute/escalate', wrap(async (req, res) => {
  const note = str(req.body && req.body.note);
  if (note.length < 5 || note.length > 1000) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    const d = await openDispute(client, n);
    if (d.status === 'escalated') fail(409, 'dispute_escalated');
    await client.query(
      `UPDATE procurement.quality_dispute SET status = 'escalated', escalated_at = now(), escalated_by = $2 WHERE dispute_id = $1`, [d.dispute_id, n.side],
    );
    await client.query(
      `UPDATE procurement.quality_dispute_event SET proposal_status = 'superseded' WHERE dispute_id = $1 AND proposal_status = 'open'`, [d.dispute_id],
    );
    await client.query(
      `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message, org_id) VALUES ($1, $2, 'escalate', $3, $4)`,
      [d.dispute_id, n.side, note, req.subject.subjectId],
    );
    await logAccess(client, 'write', 'procurement.quality_dispute', d.dispute_id);
    return { status: 'escalated' };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- เคลม

const CLAIM_WINDOW_DAYS = 30;

router.post('/delivery-notes/:id/claims', wrap(async (req, res) => {
  const b = req.body || {};
  const type = str(b.claim_type) || 'other';
  if (!['hidden_defect', 'shortage', 'damage', 'other'].includes(type)) fail(400, 'invalid_claim_type');
  const reason = str(b.reason);
  if (reason.length < 5 || reason.length > 1000) fail(400, 'reason_required');
  const amount = num(b.amount);
  const url = optUrl(b.evidence_url);
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    if (n.side !== 'buyer') fail(403, 'buyer_only');
    const s = (await client.query('SELECT status, accepted_at, adjusted_amount FROM procurement.quality_settlement WHERE delivery_note_id = $1', [n.delivery_note_id])).rows[0];
    if (!s || s.status !== 'accepted') fail(409, 'quality_not_settled');
    if (Date.now() - new Date(s.accepted_at).getTime() > CLAIM_WINDOW_DAYS * 864e5) fail(409, 'claim_window_closed', { days: CLAIM_WINDOW_DAYS });
    const claimed = Number((await client.query(
      `SELECT COALESCE(sum(COALESCE(amount_agreed, amount_requested)), 0) AS t FROM procurement.quality_claim
        WHERE delivery_note_id = $1 AND status NOT IN ('rejected')`, [n.delivery_note_id],
    )).rows[0].t);
    const max = D.r2(Number(s.adjusted_amount) - claimed);
    if (!(amount > 0) || amount > max) fail(400, 'invalid_claim_amount', { max });
    const open = (await client.query(`SELECT 1 FROM procurement.quality_claim WHERE delivery_note_id = $1 AND status IN ('open', 'escalated')`, [n.delivery_note_id])).rows[0];
    if (open) fail(409, 'claim_already_open');
    const c = (await client.query(
      `INSERT INTO procurement.quality_claim
         (claim_no, delivery_note_id, buyer_org_id, seller_org_id, claim_type, reason, amount_requested, evidence_url)
       VALUES ('CL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
               $1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [n.delivery_note_id, n.buyer_org_id, n.seller_org_id, type, reason, D.r2(amount), url],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.quality_claim', c.claim_id);
    return c;
  });
  res.status(201).json(out);
}));

async function loadClaim(client, id, me) {
  needUuid(id, 'claim_not_found');
  const c = (await client.query('SELECT * FROM procurement.quality_claim WHERE claim_id = $1 FOR UPDATE', [id])).rows[0];
  if (!c || (c.buyer_org_id !== me && c.seller_org_id !== me)) fail(404, 'claim_not_found');
  c.side = c.buyer_org_id === me ? 'buyer' : 'seller';
  return c;
}

router.post('/quality-claims/:id/respond', wrap(async (req, res) => {
  const action = str(req.body && req.body.action);
  const note = str(req.body && req.body.note) || null;
  if (!['accept', 'partial', 'reject'].includes(action)) fail(400, 'invalid_action');
  if (note && note.length > 1000) fail(400, 'invalid_message');
  if (action !== 'accept' && !note) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    const c = await loadClaim(client, req.params.id, req.subject.subjectId);
    if (c.side !== 'seller') fail(403, 'seller_only');
    if (c.status !== 'open') fail(409, 'claim_not_open', { current_status: c.status });
    let amount = Number(c.amount_requested);
    if (action === 'partial') {
      amount = num(req.body.amount);
      if (!(amount > 0) || amount >= Number(c.amount_requested)) fail(400, 'invalid_claim_amount', { max: Number(c.amount_requested) });
    }
    if (action === 'reject') amount = 0;
    const r = (await client.query(
      `UPDATE procurement.quality_claim SET status = $2, amount_agreed = $3, seller_note = $4, responded_at = now()
        WHERE claim_id = $1 RETURNING *`,
      [c.claim_id, { accept: 'accepted', partial: 'partially_accepted', reject: 'rejected' }[action], D.r2(amount), note],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.quality_claim', c.claim_id);
    return r;
  });
  res.json(out);
}));

router.post('/quality-claims/:id/escalate', wrap(async (req, res) => {
  const note = str(req.body && req.body.note);
  if (note.length < 5 || note.length > 1000) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    const c = await loadClaim(client, req.params.id, req.subject.subjectId);
    if (c.side !== 'buyer') fail(403, 'buyer_only');
    if (!['rejected', 'partially_accepted'].includes(c.status)) fail(409, 'claim_not_escalatable', { current_status: c.status });
    const r = (await client.query(
      `UPDATE procurement.quality_claim SET status = 'escalated', escalated_at = now(),
              admin_note = CASE WHEN admin_note IS NULL THEN $2 ELSE admin_note END
        WHERE claim_id = $1 RETURNING *`, [c.claim_id, `ผู้ซื้อ: ${note}`],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.quality_claim', c.claim_id);
    return r;
  });
  res.json(out);
}));

router.post('/quality-claims/:id/close', wrap(async (req, res) => {
  const out = await db(req, async (client) => {
    const c = await loadClaim(client, req.params.id, req.subject.subjectId);
    if (c.side !== 'buyer') fail(403, 'buyer_only');
    if (!['accepted', 'partially_accepted', 'decided', 'rejected'].includes(c.status)) fail(409, 'claim_not_closable', { current_status: c.status });
    const r = (await client.query(`UPDATE procurement.quality_claim SET status = 'closed', closed_at = now() WHERE claim_id = $1 RETURNING *`, [c.claim_id])).rows[0];
    await logAccess(client, 'write', 'procurement.quality_claim', c.claim_id);
    return r;
  });
  res.json(out);
}));

router.get('/fairness', wrap(async (req, res) => {
  const ids = str(req.query.org_ids).split(',').map((x) => x.trim()).filter((x) => UUID_RE.test(x)).slice(0, 50);
  const out = await db(req, (client) => D.fairness(client, ids));
  res.json(out);
}));

module.exports = router;
