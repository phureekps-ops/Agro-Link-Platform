const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { txn } = require('./ricetrade');
const NG = require('../lib/riceNegotiation');
const RS = require('../lib/riceSourcing');
const RL = require('../lib/riceLots');
const RO = require('../lib/riceOps');

/**
 * ศูนย์ต่อรอง (Rice Procurement SDS R1 — db/grant_rice_negotiation_n1.sql) · mount ที่ /ricetrade
 * คู่ต่อรอง: ฝั่งผู้ซื้อ = ผู้ซื้อของรอบ (หรือหยงของรอบ) · ฝั่งผู้ขาย = ผู้ขายเจ้าของข้อเสนอ
 * เสนอเปลี่ยนเงื่อนไขได้เมื่อรอบปิดรับข้อเสนอแล้วและรอผู้ซื้อยืนยันผลจัดสรร (allocating) — ก่อนออกใบสั่งซื้อ
 *
 *   GET  /negotiations                       รายการข้อเสนอที่ต่อรองได้/เคยต่อรองของฉัน + ข้อเสนอที่รอฉันตอบ
 *   GET  /offers/:id/negotiation             เงื่อนไขปัจจุบัน + ประวัติทั้งหมด (ค่าเดิม → ค่าที่เสนอ ผู้บันทึก เวลา)
 *   POST /offers/:id/negotiation             { kind: message|proposal, message?, changes?, file_ids? }
 *   POST /negotiation/:entryId/respond       อีกฝ่าย: { action: accept|reject|counter, note?, changes? (counter) }
 *   POST /negotiation/:entryId/withdraw      ผู้เสนอ: ถอนข้อเสนอที่ยังค้าง
 * changes: { unit_price, quantity, delivery_from, delivery_to, packaging, transport_terms, quality_terms } — ใส่เฉพาะที่ต้องการเปลี่ยน
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, error, extra) => { throw new NG.NegotiationError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

/** รอบที่ออกจากขั้นจัดสรรแล้ว: ข้อเสนอเปลี่ยนเงื่อนไขที่ค้าง = หมดอายุ */
async function expireStale(client, roundId = null) {
  await client.query(
    `UPDATE procurement.offer_negotiation n SET status = 'expired', responded_at = now()
       FROM procurement.sourcing_round r
      WHERE r.round_id = n.round_id AND n.status = 'pending' AND r.status <> 'allocating' AND ($1::uuid IS NULL OR n.round_id = $1)`,
    [roundId],
  );
}

/** ข้อเสนอขาย + รอบ + ฝั่งของผู้เรียก (ไม่ใช่คู่ต่อรอง = ไม่พบ) */
async function offerCtx(client, offerId, me, { lock = false } = {}) {
  needUuid(offerId, 'offer_not_found');
  const o = (await client.query(`SELECT * FROM procurement.sourcing_offer WHERE offer_id = $1${lock ? ' FOR UPDATE' : ''}`, [offerId])).rows[0];
  if (!o) fail(404, 'offer_not_found');
  const r = (await client.query(`SELECT * FROM procurement.sourcing_round WHERE round_id = $1${lock ? ' FOR UPDATE' : ''}`, [o.round_id])).rows[0];
  let side = null;
  if (r.exporter_org_id === me || (r.broker_org_id && r.broker_org_id === me)) side = 'buyer';
  else if (o.mill_org_id === me) side = 'supplier';
  if (!side) fail(404, 'offer_not_found');
  return { o, r, side };
}

const canPropose = (o, r) => r.status === 'allocating' && o.status === 'active';
const orgName = async (client, id) => ((await client.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [id])).rows[0] || {}).org_name || null;

async function entryRows(client, offerId) {
  return (await client.query(
    `SELECT n.entry_id, n.author_side, n.author_label, n.kind, n.message, n.proposed, n.previous, n.status, n.reply_to,
            n.responded_label, n.responded_at, n.response_note, n.file_ids, n.created_at
       FROM procurement.offer_negotiation n WHERE n.offer_id = $1 ORDER BY n.created_at, n.entry_id`, [offerId],
  )).rows;
}

/** ฝั่งผู้ขายไม่เห็นชื่อผู้ซื้อจนได้รับจัดสรร (เหมือนหน้ารอบเดิม) · ฝั่งผู้ซื้อเห็นชื่อผู้ขาย */
async function counterpart(client, o, r, side) {
  if (side === 'buyer') return orgName(client, o.mill_org_id);
  if (r.broker_org_id) return `หยง ${await orgName(client, r.broker_org_id)}`;
  const accepted = (await client.query(
    `SELECT 1 FROM procurement.sourcing_allocation WHERE offer_id = $1 AND state = 'accepted' LIMIT 1`, [o.offer_id],
  )).rows[0];
  return accepted ? orgName(client, r.exporter_org_id) : null;
}

// ---------------------------------------------------------------- รายการ

router.get('/negotiations', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    // ปิดรอบที่ถึงเวลาเฉพาะรอบที่เกี่ยวกับผู้เรียก (ไม่กวาดรอบขององค์กรอื่นจากคำขอของผู้ใช้)
    const mine = (await client.query(
      `SELECT DISTINCT r.round_id FROM procurement.sourcing_round r LEFT JOIN procurement.sourcing_offer o ON o.round_id = r.round_id AND o.mill_org_id = $1
        WHERE r.status = 'open' AND r.closes_at <= now() AND (r.exporter_org_id = $1 OR r.broker_org_id = $1 OR o.offer_id IS NOT NULL) LIMIT 50`, [me],
    )).rows.map((x) => x.round_id);
    if (mine.length) await RS.sweep(client, { roundIds: mine });
    await expireStale(client);
    const rows = (await client.query(
      `SELECT o.offer_id, o.round_id, r.round_no, r.product_description, r.status AS round_status, r.quantity AS round_quantity,
              r.quantity_unit, o.unit_price, o.max_qty, o.price_basis, o.status AS offer_status, o.negotiated_terms,
              CASE WHEN r.exporter_org_id = $1 OR r.broker_org_id = $1 THEN 'buyer' ELSE 'supplier' END AS my_side,
              CASE WHEN r.exporter_org_id = $1 OR r.broker_org_id = $1 THEN m.org_name END AS supplier_name,
              (SELECT count(*)::int FROM procurement.offer_negotiation n WHERE n.offer_id = o.offer_id) AS entry_count,
              (SELECT max(n.created_at) FROM procurement.offer_negotiation n WHERE n.offer_id = o.offer_id) AS last_at,
              (SELECT json_build_object('entry_id', n.entry_id, 'author_side', n.author_side, 'created_at', n.created_at, 'proposed', n.proposed)
                 FROM procurement.offer_negotiation n WHERE n.offer_id = o.offer_id AND n.status = 'pending') AS pending,
              (SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a
                WHERE a.offer_id = o.offer_id AND a.state IN ('proposed', 'pending_mill', 'accepted')) AS allocated_qty
         FROM procurement.sourcing_offer o
         JOIN procurement.sourcing_round r ON r.round_id = o.round_id
         JOIN identity.organization m ON m.org_id = o.mill_org_id
        WHERE (r.exporter_org_id = $1 OR r.broker_org_id = $1 OR o.mill_org_id = $1)
          AND ((r.status = 'allocating' AND o.status = 'active')
               OR EXISTS (SELECT 1 FROM procurement.offer_negotiation n WHERE n.offer_id = o.offer_id))
        ORDER BY (r.status = 'allocating') DESC, COALESCE((SELECT max(n.created_at) FROM procurement.offer_negotiation n WHERE n.offer_id = o.offer_id), r.updated_at) DESC
        LIMIT 200`, [me],
    )).rows;
    return rows.map((x) => ({
      ...x,
      can_propose: x.round_status === 'allocating' && x.offer_status === 'active',
      awaiting_me: !!(x.pending && x.pending.author_side !== x.my_side),
    }));
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ห้องต่อรองของข้อเสนอขาย

router.get('/offers/:id/negotiation', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    needUuid(req.params.id, 'offer_not_found');
    const pre = (await client.query('SELECT round_id FROM procurement.sourcing_offer WHERE offer_id = $1', [req.params.id])).rows[0];
    if (pre) { await RS.sweep(client, { roundIds: [pre.round_id] }); await expireStale(client, pre.round_id); }
    const { o, r, side } = await offerCtx(client, req.params.id, me);
    const entries = await entryRows(client, o.offer_id);
    const alloc = (await client.query(
      `SELECT state, quantity, unit_price, landed_per_unit FROM procurement.sourcing_allocation WHERE offer_id = $1 AND state <> 'declined' ORDER BY created_at DESC LIMIT 1`,
      [o.offer_id],
    )).rows[0] || null;
    await logAccess(client, 'read', 'procurement.offer_negotiation', o.offer_id);
    const pending = entries.find((e) => e.status === 'pending') || null;
    return {
      offer_id: o.offer_id,
      my_side: side,
      counterpart: await counterpart(client, o, r, side),
      supplier_name: side === 'buyer' ? await orgName(client, o.mill_org_id) : null,
      round: {
        round_id: r.round_id, round_no: r.round_no, product_description: r.product_description, status: r.status,
        quantity: r.quantity, quantity_unit: r.quantity_unit, delivery_from: NG.dateStr(r.delivery_from), delivery_to: NG.dateStr(r.delivery_to),
        packaging: r.packaging, quality_requirements: r.quality_requirements,
      },
      offer: { status: o.status, price_basis: o.price_basis, min_qty: o.min_qty, origin_province: o.origin_province, lot_id: o.lot_id },
      terms: NG.currentTerms(o, r),
      allocation: alloc,
      entries,
      can_propose: canPropose(o, r),
      can_message: canPropose(o, r),
      pending_entry_id: pending ? pending.entry_id : null,
      awaiting_me: !!(pending && pending.author_side !== side),
    };
  });
  res.json(out);
}));

async function insertEntry(client, { o, r, side, me, kind, message, proposed = null, previous = null, fileIds = [], replyTo = null }) {
  if (fileIds.length) await RO.attachFiles(client, me, fileIds, { roundId: r.round_id, kind: 'negotiation_doc' });
  const row = (await client.query(
    `INSERT INTO procurement.offer_negotiation
       (offer_id, round_id, author_org_id, author_side, author_label, kind, message, proposed, previous, status, reply_to, file_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[]) RETURNING entry_id, created_at`,
    [o.offer_id, r.round_id, me, side, await orgName(client, me), kind, message || null,
      proposed ? JSON.stringify(proposed) : null, previous ? JSON.stringify(previous) : null,
      kind === 'proposal' ? 'pending' : null, replyTo, fileIds],
  )).rows[0];
  await logAccess(client, 'write', 'procurement.offer_negotiation', row.entry_id);
  return row;
}

function readFiles(b) {
  const ids = Array.isArray(b.file_ids) ? b.file_ids.map(str).filter(Boolean) : [];
  if (ids.length > 5 || ids.some((x) => !UUID_RE.test(x))) fail(400, 'invalid_file_ids');
  return [...new Set(ids)];
}

router.post('/offers/:id/negotiation', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const kind = str(b.kind) || 'message';
  if (!['message', 'proposal'].includes(kind)) fail(400, 'invalid_kind');
  const message = str(b.message);
  if (message.length > 2000) fail(400, 'invalid_message');
  if (kind === 'message' && message.length < 1) fail(400, 'message_required');
  const fileIds = readFiles(b);
  const changes = kind === 'proposal' ? NG.readChanges(b.changes) : null;
  const out = await db(req, async (client) => txn(client, async () => {
    const { o, r, side } = await offerCtx(client, req.params.id, me, { lock: true });
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    if (o.status !== 'active') fail(409, 'offer_not_active');
    if (kind === 'message') return insertEntry(client, { o, r, side, me, kind, message, fileIds });
    const pend = (await client.query(
      `SELECT entry_id, author_side FROM procurement.offer_negotiation WHERE offer_id = $1 AND status = 'pending'`, [o.offer_id],
    )).rows[0];
    if (pend) fail(409, pend.author_side === side ? 'proposal_already_pending' : 'respond_to_pending_first', { entry_id: pend.entry_id });
    const cur = NG.currentTerms(o, r);
    const { proposed, previous } = NG.diffTerms(cur, changes);
    NG.checkMerged(cur, proposed, todayBkk());
    return insertEntry(client, { o, r, side, me, kind, message, proposed, previous, fileIds });
  }));
  res.status(201).json(out);
}));

// ---------------------------------------------------------------- ตอบข้อเสนอเปลี่ยนเงื่อนไข

async function lockEntry(client, entryId, me) {
  needUuid(entryId, 'entry_not_found');
  const e = (await client.query('SELECT * FROM procurement.offer_negotiation WHERE entry_id = $1', [entryId])).rows[0];
  if (!e || e.kind !== 'proposal') fail(404, 'entry_not_found');
  const ctx = await offerCtx(client, e.offer_id, me, { lock: true });
  const locked = (await client.query('SELECT * FROM procurement.offer_negotiation WHERE entry_id = $1 FOR UPDATE', [entryId])).rows[0];
  return { e: locked, ...ctx };
}

/** ยอมรับ: เขียนเงื่อนไขกลับข้อเสนอขาย + ปรับผลจัดสรรที่ยังเป็นข้อเสนอของรายนี้ */
async function applyAccepted(client, o, r, proposed) {
  const t = NG.applyTerms(o, proposed);
  if (proposed.quantity !== undefined && proposed.quantity > Number(o.max_qty) + 1e-9 && o.lot_id) {
    const lot = (await client.query('SELECT * FROM procurement.rice_lot WHERE lot_id = $1', [o.lot_id])).rows[0];
    if (!lot || lot.status !== 'active') fail(409, 'lot_closed');
    if (t.maxQty > RL.freeOf(lot) + 1e-9) fail(409, 'offer_exceeds_free_stock', { free_stock: RL.freeOf(lot) });
  }
  await client.query(
    `UPDATE procurement.sourcing_offer SET unit_price = $2, max_qty = $3, min_qty = $4, negotiated_terms = $5, updated_at = now()
      WHERE offer_id = $1`, [o.offer_id, t.unitPrice, t.maxQty, t.minQty, JSON.stringify(t.negotiatedTerms)],
  );
  const adj = await client.query(
    `UPDATE procurement.sourcing_allocation
        SET unit_price = $2, quantity = LEAST(quantity, $3),
            landed_per_unit = CASE WHEN price_basis = 'delivered' THEN $2 ELSE $2 + COALESCE(transport_per_unit, 0) END
      WHERE offer_id = $1 AND state = 'proposed'`, [o.offer_id, t.unitPrice, t.maxQty],
  );
  return { terms: NG.currentTerms({ ...o, unit_price: t.unitPrice, max_qty: t.maxQty, min_qty: t.minQty, negotiated_terms: t.negotiatedTerms }, r), allocations_adjusted: adj.rowCount };
}

router.post('/negotiation/:entryId/respond', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const action = str(b.action);
  if (!['accept', 'reject', 'counter'].includes(action)) fail(400, 'invalid_action');
  const note = str(b.note);
  if (note.length > 1000) fail(400, 'invalid_note');
  const changes = action === 'counter' ? NG.readChanges(b.changes) : null;
  const fileIds = action === 'counter' ? readFiles(b) : [];
  const out = await db(req, async (client) => txn(client, async () => {
    const { e, o, r, side } = await lockEntry(client, req.params.entryId, me);
    if (e.status !== 'pending') fail(409, 'proposal_not_pending', { status: e.status });
    if (e.author_side === side) fail(403, 'cannot_respond_own_proposal');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    if (o.status !== 'active') fail(409, 'offer_not_active');
    const label = await orgName(client, me);
    const close = (status) => client.query(
      `UPDATE procurement.offer_negotiation SET status = $2, responded_org_id = $3, responded_label = $4, responded_at = now(), response_note = $5
        WHERE entry_id = $1`, [e.entry_id, status, me, label, note || null],
    );
    if (action === 'accept') {
      // ค่าเดิมที่ผู้เสนออ้างต้องยังเป็นค่าปัจจุบัน (กันยอมรับบนเงื่อนไขที่เปลี่ยนไปแล้ว)
      const cur = NG.currentTerms(o, r);
      const stale = Object.keys(e.previous || {}).find((k) => String(cur[k]) !== String(e.previous[k]));
      if (stale) fail(409, 'terms_changed_since_proposal', { field: stale });
      NG.checkMerged(cur, e.proposed, '0000-00-00');
      const applied = await applyAccepted(client, o, r, e.proposed);
      await close('accepted');
      await logAccess(client, 'write', 'procurement.sourcing_offer', o.offer_id);
      return { status: 'accepted', ...applied };
    }
    if (action === 'reject') { await close('rejected'); return { status: 'rejected' }; }
    // โต้กลับ: ปิดข้อเสนอเดิม แล้วเปิดข้อเสนอใหม่ของฝั่งผู้ตอบ เทียบกับเงื่อนไขปัจจุบัน
    const cur = NG.currentTerms(o, r);
    const { proposed, previous } = NG.diffTerms(cur, changes);
    NG.checkMerged(cur, proposed, todayBkk());
    await close('countered');
    const row = await insertEntry(client, { o, r, side, me, kind: 'proposal', message: note, proposed, previous, fileIds, replyTo: e.entry_id });
    return { status: 'countered', counter_entry_id: row.entry_id };
  }));
  res.json(out);
}));

router.post('/negotiation/:entryId/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => txn(client, async () => {
    const { e, side } = await lockEntry(client, req.params.entryId, me);
    if (e.status !== 'pending') fail(409, 'proposal_not_pending', { status: e.status });
    if (e.author_side !== side) fail(403, 'only_author_can_withdraw');
    await client.query(
      `UPDATE procurement.offer_negotiation SET status = 'withdrawn', responded_org_id = $2, responded_label = $3, responded_at = now()
        WHERE entry_id = $1`, [e.entry_id, me, await orgName(client, me)],
    );
    return { status: 'withdrawn' };
  }));
  res.json(out);
}));

module.exports = router;
module.exports.expireStale = expireStale;
