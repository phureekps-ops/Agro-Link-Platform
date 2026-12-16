const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { txn } = require('./ricetrade');
const MP = require('../lib/riceMasterPo');
const NG = require('../lib/riceNegotiation');
const RL = require('../lib/riceLots');

/**
 * ใบสั่งซื้อหลัก + การแก้ไขแบบมีเวอร์ชัน (Rice Procurement SDS R2 — db/grant_rice_master_po_r2.sql) · mount ที่ /ricetrade
 * ฝั่งผู้ซื้อ (ผู้ซื้อของรอบ/หยง) เห็นทุกรายการ · ผู้ขายเห็นเฉพาะรายการของตน (ไม่เห็นราคาผู้ขายรายอื่น)
 *
 *   GET  /master-pos                         ใบหลักของฉัน (ผู้ซื้อ: ทั้งใบ · ผู้ขาย: ใบที่มีรายการของตน)
 *   GET  /master-pos/:id                     รายละเอียด: รายการ (ใบสั่งซื้อรายผู้ขาย) ยอดส่ง การจอง เวอร์ชัน คำขอแก้ไข
 *   GET  /master-pos/:id/versions/:v         สำเนาเวอร์ชันนั้น (ผู้ขายเห็นเฉพาะรายการของตน)
 *   POST /master-pos/:id/amendments          { allocation_id, kind: change|cancel, changes?, reason } — อีกฝ่ายต้องอนุมัติ
 *   POST /po-amendments/:id/respond          อีกฝ่าย: { action: approve|reject, note? } — อนุมัติ = แก้ใบสั่งซื้อ + เวอร์ชันใหม่
 *   POST /po-amendments/:id/withdraw         ผู้ขอ: ถอนคำขอที่ยังรอ
 * changes: { quantity, unit_price, delivery_from, delivery_to, packaging, transport_terms, quality_terms }
 * กติกา: ลดปริมาณต่ำกว่าที่ส่งแล้วไม่ได้ · ออกใบแจ้งหนี้ค่าสินค้าแล้วแก้ราคาไม่ได้ · ยกเลิกรายการได้เมื่อยังไม่ส่งและไม่มีใบแจ้งหนี้
 *        เพิ่มปริมาณ/ขยายช่วงส่งมอบ = จองสต็อกล็อตเพิ่ม/ใหม่ (สต็อกไม่พอ = อนุมัติไม่ได้) · ลด/ยกเลิก = ปล่อยยอดจองคืน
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
const orgName = async (c, id) => ((await c.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [id])).rows[0] || {}).org_name || null;

/** ใบหลัก + รอบ + ฝั่งของผู้เรียก (ไม่เกี่ยวข้อง = ไม่พบ) */
async function masterCtx(c, masterId, me, { lock = false } = {}) {
  needUuid(masterId, 'master_po_not_found');
  const m = (await c.query(`SELECT * FROM procurement.master_po WHERE master_id = $1${lock ? ' FOR UPDATE' : ''}`, [masterId])).rows[0];
  if (!m) fail(404, 'master_po_not_found');
  const r = (await c.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1', [m.round_id])).rows[0];
  let side = null;
  if (r.exporter_org_id === me || (r.broker_org_id && r.broker_org_id === me)) side = 'buyer';
  else if ((await c.query('SELECT 1 FROM procurement.sourcing_allocation WHERE round_id = $1 AND mill_org_id = $2 AND po_id IS NOT NULL LIMIT 1', [r.round_id, me])).rows[0]) side = 'supplier';
  if (!side) fail(404, 'master_po_not_found');
  return { m, r, side };
}

const filterSnap = (snap, side, me) => {
  if (side === 'buyer') return snap;
  const lines = snap.lines.filter((l) => l.supplier_org_id === me);
  const live = lines.filter((l) => l.po_status !== 'cancelled');
  return { ...snap, lines, totals: { quantity: NG.r2(live.reduce((s, l) => s + l.quantity, 0)), amount: NG.r2(live.reduce((s, l) => s + l.amount, 0)), suppliers: live.length, own_only: true } };
};

/** เงื่อนไขปัจจุบันของรายการ (ใช้เทียบ/บันทึกค่าเดิม) */
const currentLine = (a, r) => ({ quantity: NG.r2(a.quantity), unit_price: NG.r2(a.unit_price), ...MP.termsOf(a, r) });

async function shippedOf(c, allocationId) {
  const x = (await c.query(
    `SELECT COALESCE(SUM(quantity) FILTER (WHERE status NOT IN ('disputed', 'rejected')), 0) AS shipped,
            (SELECT count(*)::int FROM procurement.rice_invoice i WHERE i.allocation_id = $1 AND i.kind = 'rice' AND i.status <> 'cancelled') AS invoices
       FROM procurement.sourcing_delivery WHERE allocation_id = $1`, [allocationId],
  )).rows[0];
  return { shipped: NG.r2(x.shipped), invoices: x.invoices };
}

// ---------------------------------------------------------------- รายการ / รายละเอียด

router.get('/master-pos', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    await MP.backfillMasters(c, 20, me);
    const rows = (await c.query(
      `SELECT m.master_id, m.master_no, m.version, m.status, m.created_at, m.updated_at, r.round_id, r.round_no, r.product_description,
              r.quantity AS required_quantity, r.quantity_unit, b.org_name AS buyer_name,
              CASE WHEN r.exporter_org_id = $1 OR r.broker_org_id = $1 THEN 'buyer' ELSE 'supplier' END AS my_side,
              (SELECT count(*)::int FROM procurement.sourcing_allocation a JOIN procurement.purchase_order po ON po.po_id = a.po_id
                WHERE a.round_id = r.round_id AND po.status <> 'cancelled'
                  AND (r.exporter_org_id = $1 OR r.broker_org_id = $1 OR a.mill_org_id = $1)) AS line_count,
              (SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a JOIN procurement.purchase_order po ON po.po_id = a.po_id
                WHERE a.round_id = r.round_id AND po.status <> 'cancelled'
                  AND (r.exporter_org_id = $1 OR r.broker_org_id = $1 OR a.mill_org_id = $1)) AS ordered_qty,
              (SELECT COALESCE(SUM(a.quantity * a.unit_price), 0) FROM procurement.sourcing_allocation a JOIN procurement.purchase_order po ON po.po_id = a.po_id
                WHERE a.round_id = r.round_id AND po.status <> 'cancelled'
                  AND (r.exporter_org_id = $1 OR r.broker_org_id = $1 OR a.mill_org_id = $1)) AS ordered_amount,
              (SELECT count(*)::int FROM procurement.po_amendment x JOIN procurement.sourcing_allocation a ON a.allocation_id = x.allocation_id
                WHERE x.master_id = m.master_id AND x.status = 'pending'
                  AND (r.exporter_org_id = $1 OR r.broker_org_id = $1 OR a.mill_org_id = $1)
                  AND x.proposer_side <> CASE WHEN r.exporter_org_id = $1 OR r.broker_org_id = $1 THEN 'buyer' ELSE 'supplier' END) AS awaiting_me
         FROM procurement.master_po m
         JOIN procurement.sourcing_round r ON r.round_id = m.round_id
         JOIN identity.organization b ON b.org_id = r.exporter_org_id
        WHERE r.exporter_org_id = $1 OR r.broker_org_id = $1
           OR EXISTS (SELECT 1 FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id AND a.mill_org_id = $1 AND a.po_id IS NOT NULL)
        ORDER BY m.created_at DESC LIMIT 200`, [me],
    )).rows;
    return rows;
  });
  res.json(out);
}));

router.get('/master-pos/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const { m, r, side } = await masterCtx(c, req.params.id, me);
    const lines = (await MP.lineRows(c, r.round_id))
      .filter((a) => side === 'buyer' || a.supplier_org_id === me)
      .map((a) => ({
        allocation_id: a.allocation_id, po_number: a.po_number, po_status: a.po_status, supplier_name: a.supplier_name,
        supplier_type: a.supplier_type, mine: a.supplier_org_id === me, quantity: NG.r2(a.quantity), unit_price: NG.r2(a.unit_price),
        price_basis: a.price_basis, transport_per_unit: a.transport_per_unit, landed_per_unit: a.landed_per_unit,
        amount: NG.r2(Number(a.quantity) * Number(a.unit_price)), lot_no: a.lot_no, terms: MP.termsOf(a, r),
        shipped_qty: NG.r2(a.shipped_qty), received_qty: NG.r2(a.received_qty), invoice_count: a.invoice_count,
        reservation: a.lot_id ? {
          reserved_qty: NG.r2(a.lot_reserved), reserved_until: MP.dateStr(a.reserved_until),
          released_at: a.reservation_released_at, expired: !!a.reservation_released_at,
        } : null,
      }));
    const amendments = (await c.query(
      `SELECT x.amendment_id, x.amendment_no, x.allocation_id, x.proposer_side, x.proposer_label, x.kind, x.changes, x.previous, x.reason,
              x.status, x.responded_label, x.responded_at, x.response_note, x.result_version, x.created_at, po.po_number, s.org_name AS supplier_name
         FROM procurement.po_amendment x
         JOIN procurement.sourcing_allocation a ON a.allocation_id = x.allocation_id
         JOIN procurement.purchase_order po ON po.po_id = a.po_id
         JOIN identity.organization s ON s.org_id = a.mill_org_id
        WHERE x.master_id = $1 AND ($2 = 'buyer' OR a.mill_org_id = $3)
        ORDER BY x.created_at DESC`, [m.master_id, side, me],
    )).rows.map((x) => ({ ...x, awaiting_me: x.status === 'pending' && x.proposer_side !== side, mine: x.proposer_side === side }));
    const versions = (await c.query(
      `SELECT v.version, v.change_note, v.created_at, x.amendment_no FROM procurement.master_po_version v
         LEFT JOIN procurement.po_amendment x ON x.amendment_id = v.amendment_id
        WHERE v.master_id = $1 ORDER BY v.version DESC`, [m.master_id],
    )).rows;
    await logAccess(c, 'read', 'procurement.master_po', m.master_id);
    const live = lines.filter((l) => l.po_status !== 'cancelled');
    return {
      master_id: m.master_id, master_no: m.master_no, version: m.version, status: m.status, created_at: m.created_at, updated_at: m.updated_at,
      my_side: side,
      round: {
        round_id: r.round_id, round_no: r.round_no, product_description: r.product_description, quantity: r.quantity, quantity_unit: r.quantity_unit,
        delivery_address: r.delivery_address, delivery_province: r.delivery_province, payment_terms: r.payment_terms,
      },
      buyer_name: await orgName(c, r.exporter_org_id),
      lines,
      totals: { quantity: NG.r2(live.reduce((s, l) => s + l.quantity, 0)), amount: NG.r2(live.reduce((s, l) => s + l.amount, 0)), suppliers: live.length, own_only: side !== 'buyer' },
      amendments,
      versions,
      reservation_grace_days: MP.GRACE_DAYS,
    };
  });
  res.json(out);
}));

router.get('/master-pos/:id/versions/:v', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = Number(req.params.v);
  if (!Number.isInteger(v) || v < 1) fail(404, 'version_not_found');
  const out = await db(req, async (c) => {
    const { m, side } = await masterCtx(c, req.params.id, me);
    const row = (await c.query('SELECT * FROM procurement.master_po_version WHERE master_id = $1 AND version = $2', [m.master_id, v])).rows[0];
    if (!row) fail(404, 'version_not_found');
    return { version: row.version, change_note: row.change_note, created_at: row.created_at, snapshot: filterSnap(row.snapshot, side, me) };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ขอแก้ไข

function readAmendment(b) {
  const kind = str(b.kind) || 'change';
  if (!['change', 'cancel'].includes(kind)) fail(400, 'invalid_kind');
  const reason = str(b.reason);
  if (reason.length < 5 || reason.length > 1000) fail(400, 'reason_required');
  const allocationId = str(b.allocation_id);
  if (!UUID_RE.test(allocationId)) fail(400, 'allocation_required');
  const changes = kind === 'change' ? NG.readChanges(b.changes) : {};
  return { kind, reason, allocationId, changes };
}

/** ตรวจว่าค่าที่ขอแก้ทำได้ (ใช้ทั้งตอนเสนอและตอนอนุมัติ) */
function checkFeasible(kind, proposed, usage) {
  if (kind === 'cancel') {
    if (usage.shipped > 0) fail(409, 'cannot_cancel_shipped', { shipped: usage.shipped });
    if (usage.invoices > 0) fail(409, 'cannot_cancel_invoiced');
    return;
  }
  if (proposed.quantity !== undefined && proposed.quantity < usage.shipped - 1e-9) fail(409, 'quantity_below_shipped', { shipped: usage.shipped });
  if (proposed.unit_price !== undefined && usage.invoices > 0) fail(409, 'price_locked_invoiced');
}

router.post('/master-pos/:id/amendments', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = readAmendment(req.body || {});
  const out = await db(req, async (c) => txn(c, async () => {
    const { m, r, side } = await masterCtx(c, req.params.id, me, { lock: true });
    if (m.status !== 'active') fail(409, 'master_po_not_active');
    const a = (await c.query(
      `SELECT a.*, o.negotiated_terms, po.status AS po_status FROM procurement.sourcing_allocation a
         JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE a.allocation_id = $1 AND a.round_id = $2 FOR UPDATE OF a`, [v.allocationId, r.round_id],
    )).rows[0];
    if (!a || (side === 'supplier' && a.mill_org_id !== me)) fail(404, 'allocation_not_found');
    if (a.po_status === 'cancelled') fail(409, 'po_cancelled');
    const pend = (await c.query(`SELECT amendment_id FROM procurement.po_amendment WHERE allocation_id = $1 AND status = 'pending'`, [a.allocation_id])).rows[0];
    if (pend) fail(409, 'amendment_already_pending', { amendment_id: pend.amendment_id });
    const cur = currentLine(a, r);
    let proposed = {};
    let previous = {};
    if (v.kind === 'change') {
      ({ proposed, previous } = NG.diffTerms(cur, v.changes));
      NG.checkMerged(cur, proposed, MP.todayBkk());
    } else {
      previous = cur;
    }
    checkFeasible(v.kind, proposed, await shippedOf(c, a.allocation_id));
    const row = (await c.query(
      `INSERT INTO procurement.po_amendment
         (amendment_no, master_id, allocation_id, proposer_org_id, proposer_side, proposer_label, kind, changes, previous, reason)
       VALUES ('AMD-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || lpad(nextval('procurement.po_amendment_seq')::text, 5, '0'),
               $1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING amendment_id, amendment_no, status`,
      [m.master_id, a.allocation_id, me, side, await orgName(c, me), v.kind, JSON.stringify(proposed), JSON.stringify(previous), v.reason],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.po_amendment', row.amendment_id);
    return row;
  }));
  res.status(201).json(out);
}));

async function amendmentCtx(c, id, me) {
  needUuid(id, 'amendment_not_found');
  const x = (await c.query('SELECT master_id FROM procurement.po_amendment WHERE amendment_id = $1', [id])).rows[0];
  if (!x) fail(404, 'amendment_not_found');
  const ctx = await masterCtx(c, x.master_id, me, { lock: true });
  const e = (await c.query('SELECT * FROM procurement.po_amendment WHERE amendment_id = $1 FOR UPDATE', [id])).rows[0];
  const a = (await c.query(
    `SELECT a.*, o.negotiated_terms, po.status AS po_status FROM procurement.sourcing_allocation a
       JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id JOIN procurement.purchase_order po ON po.po_id = a.po_id
      WHERE a.allocation_id = $1 FOR UPDATE OF a`, [e.allocation_id],
  )).rows[0];
  if (ctx.side === 'supplier' && a.mill_org_id !== me) fail(404, 'amendment_not_found');
  return { ...ctx, e, a };
}

/** อนุมัติ: ปรับการจองล็อต → แก้รายการ (ผลจัดสรร + ใบสั่งซื้อรายผู้ขาย) → เวอร์ชันใหม่ของใบหลัก */
async function applyAmendment(c, { m, r, e, a }, me) {
  const usage = await shippedOf(c, a.allocation_id);
  checkFeasible(e.kind, e.changes, usage);
  const cur = currentLine(a, r);
  if (e.kind === 'change') {
    const stale = Object.keys(e.previous).find((k) => String(cur[k]) !== String(e.previous[k]));
    if (stale) fail(409, 'terms_changed_since_request', { field: stale });
  }
  const today = MP.todayBkk();
  if (e.kind === 'cancel') {
    if (a.lot_id && Number(a.lot_reserved) > 0) {
      await RL.move(c, a.lot_id, 'release', { qty: Number(a.lot_reserved), refType: 'sourcing_allocation', refId: a.allocation_id, actorId: me, reason: `ยกเลิกรายการใบสั่งซื้อ (${e.amendment_no})` });
    }
    await c.query('UPDATE procurement.sourcing_allocation SET lot_reserved = 0, reservation_released_at = COALESCE(reservation_released_at, now()) WHERE allocation_id = $1', [a.allocation_id]);
    await c.query(`UPDATE procurement.purchase_order SET status = 'cancelled', updated_at = now() WHERE po_id = $1`, [a.po_id]);
    return;
  }
  const p = e.changes;
  const newQty = p.quantity !== undefined ? p.quantity : NG.r2(a.quantity);
  const price = p.unit_price !== undefined ? p.unit_price : NG.r2(a.unit_price);
  const terms = { ...MP.termsOf(a, r) };
  NG.TERM_KEYS.forEach((k) => { if (p[k] !== undefined) terms[k] = p[k]; });
  const until = MP.reservedUntil(terms.delivery_to);
  let lotReserved = Number(a.lot_reserved);
  let releasedAt = a.reservation_released_at;
  if (a.lot_id) {
    const need = Math.max(0, NG.r2(newQty - usage.shipped));
    if (!releasedAt || (until && until >= today)) {
      // ยังจองอยู่: ปรับยอดจองให้เท่าส่วนที่ยังต้องส่ง · หมดอายุแล้วแต่ขยายช่วงส่งมอบ = จองใหม่
      const base = releasedAt ? 0 : lotReserved;
      const delta = NG.r2(need - base);
      const why = `แก้ไขใบสั่งซื้อ ${e.amendment_no}`;
      if (delta > 0) await RL.move(c, a.lot_id, 'reserve', { qty: delta, refType: 'sourcing_allocation', refId: a.allocation_id, actorId: me, reason: why });
      if (delta < 0) await RL.move(c, a.lot_id, 'release', { qty: -delta, refType: 'sourcing_allocation', refId: a.allocation_id, actorId: me, reason: why });
      lotReserved = need;
      releasedAt = null;
    }
  }
  await c.query(
    `UPDATE procurement.sourcing_allocation
        SET quantity = $2::numeric, unit_price = $3::numeric,
            landed_per_unit = CASE WHEN price_basis = 'delivered' THEN $3::numeric ELSE $3::numeric + COALESCE(transport_per_unit, 0) END,
            agreed_terms = $4, reserved_until = $5, lot_reserved = $6, reservation_released_at = $7
      WHERE allocation_id = $1`,
    [a.allocation_id, newQty, price, JSON.stringify(terms), until, lotReserved, releasedAt],
  );
  await c.query(
    `UPDATE procurement.purchase_order SET quantity = $2::numeric, unit_price = $3::numeric, total_amount = round($2::numeric * $3::numeric, 2), needed_by_date = $4::date, updated_at = now()
      WHERE po_id = $1`, [a.po_id, newQty, price, terms.delivery_to],
  );
}

const FIELD_TH = { quantity: 'ปริมาณ', unit_price: 'ราคา', delivery_from: 'ส่งตั้งแต่', delivery_to: 'ส่งถึง', packaging: 'บรรจุ', transport_terms: 'ขนส่ง', quality_terms: 'คุณภาพ' };
const changeNote = (e, poNumber) => `${e.amendment_no} · ${poNumber} · ${e.kind === 'cancel' ? 'ยกเลิกรายการ'
  : Object.keys(e.changes).map((k) => `${FIELD_TH[k] || k} ${e.previous[k] == null ? '-' : e.previous[k]} → ${e.changes[k]}`).join(' · ')} · เหตุผล: ${e.reason}`;

router.post('/po-amendments/:id/respond', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const action = str(b.action);
  if (!['approve', 'reject'].includes(action)) fail(400, 'invalid_action');
  const note = str(b.note);
  if (note.length > 1000) fail(400, 'invalid_note');
  if (action === 'reject' && note.length < 2) fail(400, 'reject_reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const ctx = await amendmentCtx(c, req.params.id, me);
    const { e, side, m } = ctx;
    if (e.status !== 'pending') fail(409, 'amendment_not_pending', { status: e.status });
    if (e.proposer_side === side) fail(403, 'cannot_respond_own_amendment');
    if (m.status !== 'active') fail(409, 'master_po_not_active');
    ctx.label = await orgName(c, me);
    const close = (status, version = null) => c.query(
      `UPDATE procurement.po_amendment SET status = $2, responded_org_id = $3, responded_label = $4, responded_at = now(), response_note = $5, result_version = $6
        WHERE amendment_id = $1`, [e.amendment_id, status, me, ctx.label, note || null, version],
    );
    if (action === 'reject') { await close('rejected'); return { status: 'rejected' }; }
    if (ctx.a.po_status === 'cancelled') fail(409, 'po_cancelled');
    await applyAmendment(c, ctx, me);
    const poNo = (await c.query('SELECT po_number FROM procurement.purchase_order WHERE po_id = $1', [ctx.a.po_id])).rows[0].po_number;
    const nm = await MP.addVersion(c, m, changeNote(e, poNo), e.amendment_id);
    await close('approved', nm.version);
    const live = (await c.query(
      `SELECT count(*)::int AS n FROM procurement.sourcing_allocation a JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE a.round_id = $1 AND po.status <> 'cancelled'`, [m.round_id],
    )).rows[0].n;
    if (!live) await c.query(`UPDATE procurement.master_po SET status = 'cancelled', updated_at = now() WHERE master_id = $1`, [m.master_id]);
    await logAccess(c, 'write', 'procurement.po_amendment', e.amendment_id);
    return { status: 'approved', version: nm.version, master_status: live ? 'active' : 'cancelled' };
  }));
  res.json(out);
}));

router.post('/po-amendments/:id/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { e, side } = await amendmentCtx(c, req.params.id, me);
    if (e.status !== 'pending') fail(409, 'amendment_not_pending', { status: e.status });
    if (e.proposer_side !== side) fail(403, 'only_proposer_can_withdraw');
    await c.query(
      `UPDATE procurement.po_amendment SET status = 'withdrawn', responded_org_id = $2, responded_label = $3, responded_at = now() WHERE amendment_id = $1`,
      [e.amendment_id, me, await orgName(c, me)],
    );
    return { status: 'withdrawn' };
  }));
  res.json(out);
}));

module.exports = router;
