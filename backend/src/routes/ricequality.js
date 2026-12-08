const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const DQ = require('../lib/deliveryQuality');
const RO = require('../lib/riceOps');
const RL = require('../lib/riceLots');
const { loadMe, need, txn } = require('./ricetrade');

const router = express.Router();

/**
 * ระบบจัดซื้อสินค้าเกษตร F3 (db/grant_feed_procurement_f3.sql) — คุณภาพและการรับสินค้ารายเที่ยว (ทุกสินค้า)
 * mount ที่ /ricetrade ต่อจาก routes/ricetrade.js (การตัดสินรับ/ปฏิเสธอยู่ที่ POST /deliveries/:id/decision ในไฟล์นั้น)
 *
 *   POST /deliveries/:id/inspections            ผลตรวจตามข้อกำหนดของผู้ซื้อ: ผู้ขาย = ต้นทาง (ก่อนส่ง/COA) · ผู้ซื้อ = ปลายทาง (ตรวจรับ)
 *   POST /deliveries/:id/conditional-response   ผู้ขาย: ยอมรับ/ไม่ยอมรับข้อเสนอหักราคาของผู้ซื้อ { accept, note }
 *   POST /deliveries/:id/return                 ผู้ขาย: รับคืนสินค้าที่ถูกปฏิเสธ { note?, to_lot? } (ข้าวจากล็อต = คืนเข้าล็อตได้)
 *   GET  /deliveries/:id/quality-report         ผู้ซื้อ/ผู้ขาย: รายงานคุณภาพของเที่ยว (ข้อกำหนด · ผลตรวจ · ใบชั่ง · ประวัติผู้อนุมัติ)
 *   GET  /stock-status                          สินค้าตามสถานะ แยกตามสินค้า: ผู้ขาย (พร้อมขาย · ผูกพันรอส่ง · ระหว่างขนส่ง · ส่งมอบแล้ว · ถูกปฏิเสธ)
 *                                               และผู้ซื้อ (รอรับ · ระหว่างขนส่ง · รับแล้ว · ปฏิเสธ)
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
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const r2 = (n) => Math.round(Number(n) * 100) / 100;

/** เที่ยวส่งมอบ + ข้อมูลรอบ + บทบาทของผู้เรียก (supplier = ผู้ขายของเที่ยว · buyer = ผู้ซื้อของรอบ) */
async function loadDelivery(c, me, id, { lock = false } = {}) {
  if (!UUID_RE.test(String(id || ''))) fail(404, 'delivery_not_found');
  const d = (await c.query(
    `SELECT d.*, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on_text, to_char(d.manufactured_on, 'YYYY-MM-DD') AS manufactured_on_text, a.mill_org_id, a.lot_id, a.unit_price, a.price_basis,
            a.quantity AS allocation_qty, r.exporter_org_id, r.round_no, r.product_description, r.quality_requirements, r.product_form,
            r.grade, r.commodity_id, cm.code AS commodity_code, cm.name_th AS commodity_name, po.po_number,
            m.org_name AS supplier_name, e.org_name AS buyer_name
       FROM procurement.sourcing_delivery d
       JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
       JOIN procurement.sourcing_round r ON r.round_id = d.round_id
       JOIN identity.organization m ON m.org_id = a.mill_org_id
       JOIN identity.organization e ON e.org_id = r.exporter_org_id
       LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
      WHERE d.delivery_id = $1 ${lock ? 'FOR UPDATE OF d' : ''}`, [id],
  )).rows[0];
  if (!d) fail(404, 'delivery_not_found');
  const role = d.mill_org_id === me ? 'supplier' : (d.exporter_org_id === me ? 'buyer' : null);
  if (!role) fail(404, 'delivery_not_found');
  return { d, role };
}

// ---------------------------------------------------------------- ผลตรวจรายเที่ยว
router.post('/deliveries/:id/inspections', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { d, role } = await loadDelivery(c, me, req.params.id, { lock: true });
    const reqs = Array.isArray(d.quality_requirements) ? d.quality_requirements : [];
    if (!reqs.length) fail(409, 'no_quality_requirements');
    if (d.status !== 'recorded') fail(409, 'delivery_already_decided', { status: d.status });
    const v = DQ.readInspection(req.body || {}, reqs);
    const ev = DQ.evaluate(reqs, v.measured);
    const side = role === 'supplier' ? 'origin' : 'destination';
    const row = (await c.query(
      `INSERT INTO procurement.delivery_inspection (delivery_id, side, sample_id, lot_ref, measured, evaluation, quality_class, deduction_percent,
         suggestion, missing, inspector_org_id, inspector_name, lab_name, sampled_at, tested_at, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING inspection_id, side, sample_id, quality_class, deduction_percent, suggestion, missing, evaluation`,
      [d.delivery_id, side, v.sampleId, v.lotRef, JSON.stringify(v.measured), JSON.stringify(ev.lines), ev.quality_class, ev.deduction_percent,
        ev.suggestion, ev.missing, me, v.name, v.lab, v.sampledAt && v.sampledAt.toISOString(), v.testedAt.toISOString(), v.note],
    )).rows[0];
    for (const [files, kind] of [[v.photos, 'quality_photo'], [v.labFiles, 'lab_report']]) {
      if (!files.length) continue; // eslint-disable-line no-continue
      // eslint-disable-next-line no-await-in-loop
      await RO.attachFiles(c, me, files, { roundId: d.round_id, kind });
      for (const f of files) {
        // eslint-disable-next-line no-await-in-loop
        await c.query('INSERT INTO procurement.delivery_inspection_file (inspection_id, file_id) VALUES ($1, $2)', [row.inspection_id, f]);
      }
    }
    await DQ.addEvent(c, d.delivery_id, 'inspection', {
      orgId: me, name: v.name,
      detail: { inspection_id: row.inspection_id, side, sample_id: v.sampleId, quality_class: ev.quality_class, deduction_percent: ev.deduction_percent, suggestion: ev.suggestion },
    });
    await logAccess(c, 'write', 'procurement.delivery_inspection', row.inspection_id);
    return { ...row, deduction_percent: Number(row.deduction_percent) };
  }));
  res.status(201).json(out);
}));

// ---------------------------------------------------------------- ผู้ขายตอบข้อเสนอหักราคา
router.post('/deliveries/:id/conditional-response', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  if (typeof b.accept !== 'boolean') fail(400, 'accept_required');
  const note = str(b.note).slice(0, 500) || null;
  if (!b.accept && !note) fail(400, 'reason_required');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return txn(c, async () => {
      const { d, role } = await loadDelivery(c, me, req.params.id, { lock: true });
      if (role !== 'supplier') fail(403, 'supplier_only');
      if (d.status !== 'recorded' || d.conditional_percent === null) fail(409, 'no_conditional_pending', { status: d.status });
      const pct = Number(d.conditional_percent);
      if (b.accept) {
        await c.query(
          `UPDATE procurement.sourcing_delivery SET status = 'confirmed', acceptance = 'conditional', quality_deduction_percent = conditional_percent,
                  buyer_decided_at = now(), buyer_note = conditional_note WHERE delivery_id = $1`, [d.delivery_id],
        );
        await DQ.addEvent(c, d.delivery_id, 'conditional_accepted', { orgId: me, detail: { percent: pct, note } });
      } else {
        await c.query(
          'UPDATE procurement.sourcing_delivery SET conditional_percent = NULL, conditional_note = NULL, conditional_at = NULL WHERE delivery_id = $1',
          [d.delivery_id],
        );
        await DQ.addEvent(c, d.delivery_id, 'conditional_declined', { orgId: me, detail: { percent: pct, note } });
      }
      await logAccess(c, 'write', 'procurement.sourcing_delivery', d.delivery_id);
      return b.accept ? { status: 'confirmed', acceptance: 'conditional', quality_deduction_percent: pct } : { status: 'recorded', declined_percent: pct };
    });
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ขายรับคืนสินค้าที่ถูกปฏิเสธ
router.post('/deliveries/:id/return', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const note = str(b.note).slice(0, 500) || null;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return txn(c, async () => {
      const { d, role } = await loadDelivery(c, me, req.params.id, { lock: true });
      if (role !== 'supplier') fail(403, 'supplier_only');
      if (d.status !== 'rejected' || d.returned_at) fail(409, 'not_awaiting_return', { status: d.status });
      let toLot = false;
      if (b.to_lot === true) {
        if (!d.lot_id) fail(400, 'no_lot');
        await RL.move(c, d.lot_id, 'adjust', {
          qty: Number(d.quantity), refType: 'sourcing_delivery', refId: d.delivery_id, actorId: me, reason: 'รับคืนสินค้าที่ผู้ซื้อปฏิเสธคุณภาพ',
        });
        toLot = true;
      }
      await c.query('UPDATE procurement.sourcing_delivery SET returned_at = now(), return_note = $2 WHERE delivery_id = $1', [d.delivery_id, note]);
      await DQ.addEvent(c, d.delivery_id, 'returned', { orgId: me, detail: { note, to_lot: toLot } });
      await logAccess(c, 'write', 'procurement.sourcing_delivery', d.delivery_id);
      return { status: 'rejected', returned: true, to_lot: toLot };
    });
  });
  res.json(out);
}));

// ---------------------------------------------------------------- รายงานคุณภาพ
router.get('/deliveries/:id/quality-report', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const { d, role } = await loadDelivery(c, me, req.params.id);
    const inspections = (await c.query(
      `SELECT i.inspection_id, i.side, i.sample_id, i.lot_ref, i.measured, i.evaluation, i.quality_class, i.deduction_percent, i.suggestion,
              i.missing, i.inspector_name, o.org_name AS inspector_org, i.lab_name, i.sampled_at, i.tested_at, i.note, i.created_at
         FROM procurement.delivery_inspection i JOIN identity.organization o ON o.org_id = i.inspector_org_id
        WHERE i.delivery_id = $1 ORDER BY i.created_at`, [d.delivery_id],
    )).rows.map((i) => ({ ...i, deduction_percent: Number(i.deduction_percent) }));
    const events = (await c.query(
      `SELECT e.kind, e.actor_name, o.org_name AS actor_org, e.detail, e.at
         FROM procurement.delivery_quality_event e LEFT JOIN identity.organization o ON o.org_id = e.actor_org_id
        WHERE e.delivery_id = $1 ORDER BY e.event_id`, [d.delivery_id],
    )).rows;
    const tickets = (await c.query(
      `SELECT side, ticket_no, weighbridge, net_kg, weighed_at FROM procurement.rice_weigh_ticket WHERE delivery_id = $1 ORDER BY side DESC`, [d.delivery_id],
    )).rows;
    await logAccess(c, 'read', 'procurement.sourcing_delivery', d.delivery_id);
    return {
      my_role: role,
      delivery: {
        delivery_id: d.delivery_id, delivered_on: d.delivered_on_text, quantity: Number(d.quantity), vehicle_plate: d.vehicle_plate, ticket_ref: d.ticket_ref,
        lot_no: d.lot_no, manufactured_on: d.manufactured_on_text,
        status: d.status, acceptance: d.acceptance, quality_deduction_percent: Number(d.quality_deduction_percent),
        conditional_percent: d.conditional_percent === null ? null : Number(d.conditional_percent), conditional_note: d.conditional_note,
        reject_reason: d.reject_reason, rejected_at: d.rejected_at, returned_at: d.returned_at, return_note: d.return_note,
        received_by: d.received_by, received_at: d.received_at, buyer_note: d.buyer_note, weight_diff_percent: d.weight_diff_percent,
      },
      round: {
        round_no: d.round_no, product_description: d.product_description, commodity_code: d.commodity_code, commodity_name: d.commodity_name,
        grade: d.grade, po_number: d.po_number, supplier_name: d.supplier_name, buyer_name: d.buyer_name,
        unit_price: Number(d.unit_price), price_basis: d.price_basis,
      },
      requirements: d.quality_requirements || [],
      inspections,
      tickets,
      events,
      generated_at: new Date().toISOString(),
    };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- สินค้าตามสถานะ
const FLOW_SQL = `
  WITH al AS (
    SELECT r.commodity_id, a.allocation_id, a.quantity FROM procurement.sourcing_allocation a
      JOIN procurement.sourcing_round r ON r.round_id = a.round_id
     WHERE a.state = 'accepted' AND r.commodity_id IS NOT NULL AND (CASE WHEN $2 = 'supplier' THEN a.mill_org_id ELSE r.exporter_org_id END) = $1
  ), dl AS (
    SELECT al.commodity_id, d.quantity, d.status, d.acceptance, d.quality_deduction_percent, d.conditional_percent, d.returned_at
      FROM procurement.sourcing_delivery d JOIN al ON al.allocation_id = d.allocation_id
  )
  SELECT c.commodity_id, c.code, c.name_th,
         (SELECT COALESCE(SUM(al.quantity), 0) FROM al WHERE al.commodity_id = c.commodity_id) AS contracted,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'recorded'), 0) AS in_transit,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'recorded' AND dl.conditional_percent IS NOT NULL), 0) AS conditional_pending,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'confirmed'), 0) AS delivered,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'confirmed' AND dl.acceptance = 'conditional'), 0) AS delivered_conditional,
         round(COALESCE(SUM(dl.quantity * dl.quality_deduction_percent) FILTER (WHERE dl.status = 'confirmed'), 0)
               / NULLIF(SUM(dl.quantity) FILTER (WHERE dl.status = 'confirmed'), 0), 2) AS avg_deduction_percent,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'rejected' AND dl.returned_at IS NULL), 0) AS rejected_unreturned,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'rejected' AND dl.returned_at IS NOT NULL), 0) AS rejected_returned,
         COALESCE(SUM(dl.quantity) FILTER (WHERE dl.status = 'disputed'), 0) AS disputed
    FROM procurement.commodity c LEFT JOIN dl ON dl.commodity_id = c.commodity_id
   WHERE c.commodity_id IN (SELECT commodity_id FROM al)
   GROUP BY c.commodity_id ORDER BY c.sort_order`;
const flowOut = (x) => {
  const n = (k) => Number(x[k] || 0);
  return {
    commodity_id: x.commodity_id, code: x.code, name_th: x.name_th, contracted: n('contracted'),
    // ยังไม่ได้ส่ง = สัญญา − ระหว่างขนส่ง − ส่งมอบแล้ว (ยอดที่ถูกปฏิเสธ/โต้แย้งต้องส่งใหม่)
    open: r2(Math.max(0, n('contracted') - n('in_transit') - n('delivered'))),
    in_transit: n('in_transit'), conditional_pending: n('conditional_pending'), delivered: n('delivered'), delivered_conditional: n('delivered_conditional'),
    avg_deduction_percent: x.avg_deduction_percent === null ? null : Number(x.avg_deduction_percent),
    rejected_unreturned: n('rejected_unreturned'), rejected_returned: n('rejected_returned'), disputed: n('disputed'),
  };
};
router.get('/stock-status', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const m = await loadMe(c, me);
    const res2 = { supplier: null, buyer: null };
    if (m.roles.supplier) {
      const flows = (await c.query(FLOW_SQL, [me, 'supplier'])).rows.map(flowOut);
      const listed = (await c.query(
        `SELECT c.commodity_id, c.code, c.name_th, COALESCE(SUM(l.available_tons), 0) AS available, COALESCE(SUM(l.expected_tons), 0) AS expected
           FROM procurement.supply_listing l JOIN procurement.commodity c ON c.commodity_id = l.commodity_id
          WHERE l.org_id = $1 AND l.status = 'active' GROUP BY c.commodity_id ORDER BY c.sort_order`, [me],
      )).rows;
      const lots = (await c.query(
        `SELECT COALESCE(SUM(on_hand - reserved - blocked), 0) AS free, COALESCE(SUM(reserved), 0) AS reserved, COALESCE(SUM(blocked), 0) AS blocked
           FROM procurement.rice_lot WHERE supplier_org_id = $1 AND status = 'active'`, [me],
      )).rows[0];
      const byId = new Map();
      for (const f of flows) byId.set(f.commodity_id, { ...f, available: 0, expected: 0 });
      for (const l of listed) {
        const x = byId.get(l.commodity_id) || { ...flowOut({ ...l }), available: 0, expected: 0 };
        x.available = Number(l.available);
        x.expected = Number(l.expected);
        byId.set(l.commodity_id, x);
      }
      res2.supplier = {
        commodities: [...byId.values()],
        rice_lots: { free: Number(lots.free), reserved: Number(lots.reserved), blocked: Number(lots.blocked) },
      };
    }
    if (m.roles.exporter) res2.buyer = { commodities: (await c.query(FLOW_SQL, [me, 'buyer'])).rows.map(flowOut) };
    return res2;
  });
  res.json(out);
}));

module.exports = router;
