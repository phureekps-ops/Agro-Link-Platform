const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { readReceivingPoint, POINT_COLUMNS } = require('../lib/collectiveMasterData');
const RS = require('../lib/riceSourcing');

const router = express.Router();

/**
 * หยงดิจิทัล — รอบจัดหาข้าวสารจากหลายโรงสีส่งผู้ส่งออก (backend/db/grant_rice_sourcing.sql) · mounted at '/ricetrade'
 * พอร์ทัลเดียวใช้ร่วม 4 บทบาท (frontend/ricetrade/): หยง (RiceBroker) · ผู้ส่งออก (Buyer) · โรงสี (Mill) · ผู้ขนส่งสมาชิก
 *
 *   GET  /me                                    องค์กร บทบาท สถานะค่าสมาชิกหยง
 *   GET  /exporters?q=                          หยง: ค้นหาผู้ส่งออก (ผู้ซื้อที่ผ่าน KYB)
 *   POST /rounds                                หยง: เปิดรอบ (ต้องมีสมาชิกภาพที่ยังไม่หมดอายุ)
 *   GET  /rounds/mine                           หยง/ผู้ส่งออก: รอบของตน
 *   GET  /rounds/:id                            รายละเอียดตามบทบาท (ผู้ส่งออกไม่เห็นค่านายหน้า · ราคาโรงสีปิดจนปิดรับ)
 *   POST /rounds/:id/accept|decline             ผู้ส่งออก: ตอบรับ (เลือกจุดรับข้าว) / ปฏิเสธ
 *   POST /rounds/:id/cancel                     หยง: ยกเลิก (ก่อนผู้ส่งออกยืนยันผลจัดสรร)
 *   PUT  /rounds/:id/allocation                 ผู้ส่งออก: ปรับผลจัดสรร { lines: [{ offer_id, quantity }] }
 *   POST /rounds/:id/allocation/auto            ผู้ส่งออก/หยง: คำนวณผลจัดสรรอัตโนมัติใหม่ (เช่น มีค่าขนส่งเพิ่ม)
 *   POST /rounds/:id/allocation/confirm         ผู้ส่งออก: ยืนยัน → ส่งให้โรงสียืนยันปริมาณ
 *   GET/POST /receiving-points, PUT /receiving-points/:id, POST /receiving-points/:id/deactivate   ผู้ส่งออก
 *   GET  /market                                โรงสี: รอบที่เปิดรับข้อเสนอ (รวมประกาศล่วงหน้า)
 *   PUT  /rounds/:id/offer · POST /rounds/:id/offer/withdraw   โรงสี
 *   GET  /allocations/mine · POST /allocations/:id/decision     โรงสี: ยืนยัน/ปฏิเสธปริมาณที่ได้รับจัดสรร
 *   GET  /transport/rounds · PUT /offers/:id/transport-quote · POST /offers/:id/transport-quote/withdraw   ผู้ขนส่ง
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const optNum = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

/** องค์กร + บทบาทที่ยืนยันแล้ว + ผู้ขนส่งสมาชิก + ค่าสมาชิกหยง */
async function loadMe(client, orgId) {
  const org = (await client.query(
    'SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1', [orgId],
  )).rows[0];
  if (!org) fail(403, 'organization_subject_required');
  const roles = (await client.query(
    `SELECT role_type FROM identity.organization_role WHERE org_id = $1 AND status = 'Verified'`, [orgId],
  )).rows.map((r) => r.role_type);
  const verified = org.kyb_status === 'Verified';
  const carrier = verified && (await client.query('SELECT procurement.is_transport_member($1) AS ok', [orgId])).rows[0].ok;
  const m = (await client.query(
    `SELECT monthly_fee, to_char(paid_until, 'YYYY-MM-DD') AS paid_until, status, note FROM procurement.broker_membership WHERE org_id = $1`,
    [orgId],
  )).rows[0] || null;
  const membershipActive = !!(m && m.status === 'active' && m.paid_until && m.paid_until >= todayBkk());
  return {
    org,
    kyb_verified: verified,
    roles: {
      broker: verified && roles.includes('RiceBroker'),
      exporter: verified && roles.includes('Buyer'),
      mill: verified && roles.includes('Mill'),
      carrier: !!carrier,
    },
    membership: m ? { ...m, active: membershipActive } : null,
  };
}
const need = (me, role) => {
  if (!me.kyb_verified) fail(403, 'kyb_not_verified');
  if (!me.roles[role]) fail(403, `not_${role}`);
};

const ROUND_COLS = `r.round_id, r.round_no, r.broker_org_id, r.exporter_org_id, r.spec_id, r.product_description, r.quantity,
  r.quantity_unit, to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
  r.vessel_note, r.packaging, r.payment_terms, r.deduction_terms, r.commission_type, r.commission_value, r.min_lot,
  r.max_mills, r.max_share_percent, r.duration_minutes, r.mill_confirm_hours, r.receiving_point_id, r.receiving_snapshot,
  r.delivery_address, r.delivery_province, r.status, r.starts_at, r.closes_at, r.exporter_accepted_at,
  r.allocation_proposed_at, r.exporter_confirmed_at, r.completed_at, r.cancelled_at, r.cancel_reason, r.created_at,
  b.org_name AS broker_name, e.org_name AS exporter_name, ps.spec_code, ps.version AS spec_version, ps.name AS spec_name,
  ps.parameters AS spec_parameters, r.parent_round_id, r.opened_by, pr.round_no AS parent_round_no`;
const ROUND_FROM = `procurement.sourcing_round r
  JOIN identity.organization b ON b.org_id = r.broker_org_id
  JOIN identity.organization e ON e.org_id = r.exporter_org_id
  LEFT JOIN procurement.product_spec ps ON ps.spec_id = r.spec_id
  LEFT JOIN procurement.sourcing_round pr ON pr.round_id = r.parent_round_id`;

const commissionOf = (r, qty, price) => (r.commission_type === 'percent'
  ? RS.r2((Number(qty) * Number(price) * Number(r.commission_value)) / 100)
  : RS.r2(Number(qty) * Number(r.commission_value)));

/** ซ่อนข้อมูลตามบทบาท: ผู้ส่งออกไม่เห็นค่านายหน้า · โรงสี/ผู้ขนส่งไม่เห็นชื่อผู้ส่งออกจนได้รับจัดสรร */
function shape(r, view) {
  const out = { ...r, is_scheduled: r.status === 'open' && r.starts_at && new Date(r.starts_at).getTime() > Date.now() };
  if (view === 'exporter') { delete out.commission_type; delete out.commission_value; }
  if (view === 'mill' || view === 'carrier') { out.exporter_name = null; out.exporter_org_id = null; }
  if (view === 'carrier') { delete out.commission_type; delete out.commission_value; }
  return out;
}

async function loadRound(client, id) {
  needUuid(id, 'round_not_found');
  const r = (await client.query(`SELECT ${ROUND_COLS} FROM ${ROUND_FROM} WHERE r.round_id = $1`, [id])).rows[0];
  if (!r) fail(404, 'round_not_found');
  return r;
}

/** ข้อเสนอโรงสี + ค่าขนส่งต่ำสุด + จำนวนผู้เสนอค่าขนส่ง */
async function offerRows(client, roundId) {
  return (await client.query(
    `SELECT o.offer_id, o.mill_org_id, m.org_name AS mill_name, o.price_basis, o.unit_price, o.max_qty, o.min_qty,
            o.origin_address, o.origin_province, o.note, o.status, o.submitted_at, o.updated_at,
            q.price_per_unit AS best_transport, q.carrier_name AS best_carrier,
            (SELECT count(*)::int FROM procurement.sourcing_transport_quote x WHERE x.offer_id = o.offer_id AND x.status = 'active') AS transport_quotes
       FROM procurement.sourcing_offer o
       JOIN identity.organization m ON m.org_id = o.mill_org_id
       LEFT JOIN LATERAL (SELECT t.price_per_unit, c.org_name AS carrier_name FROM procurement.sourcing_transport_quote t
                            JOIN identity.organization c ON c.org_id = t.carrier_org_id
                           WHERE t.offer_id = o.offer_id AND t.status = 'active' ORDER BY t.price_per_unit LIMIT 1) q ON true
      WHERE o.round_id = $1 ORDER BY o.submitted_at`, [roundId],
  )).rows;
}

async function allocationRows(client, roundId, millOrgId = null) {
  return (await client.query(
    `SELECT a.allocation_id, a.offer_id, a.mill_org_id, m.org_name AS mill_name, a.quantity, a.price_basis, a.unit_price,
            a.transport_per_unit, a.landed_per_unit, a.source, a.state, a.mill_deadline, a.mill_decided_at, a.decision_note,
            a.contract_id, po.po_number, a.po_id, o.origin_province, c.org_name AS transport_carrier
       FROM procurement.sourcing_allocation a
       JOIN identity.organization m ON m.org_id = a.mill_org_id
       JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
       LEFT JOIN procurement.sourcing_transport_quote tq ON tq.quote_id = a.transport_quote_id
       LEFT JOIN identity.organization c ON c.org_id = tq.carrier_org_id
      WHERE a.round_id = $1 AND ($2::uuid IS NULL OR a.mill_org_id = $2)
      ORDER BY a.landed_per_unit, a.created_at`, [roundId, millOrgId],
  )).rows;
}

const sealed = (r) => ['pending_exporter', 'open'].includes(r.status);

/** ปริมาณที่โรงสียืนยันแล้ว + รอบเพิ่มที่ยังไม่ยกเลิก (ใช้กับรายการรอบของหยง/ผู้ส่งออก) */
const FOLLOW_UP_COLS = `(SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a
                         WHERE a.round_id = r.round_id AND a.state = 'accepted') AS accepted_qty,
              (SELECT c.round_no FROM procurement.sourcing_round c
                WHERE c.parent_round_id = r.round_id AND c.status <> 'cancelled' LIMIT 1) AS follow_up_round_no`;
/** รอบที่เปิดรอบเพิ่มได้: ออกเอกสารแล้วแต่ไม่ครบ หรือยกเลิกเพราะไม่มีโรงสียืนยันเลย (ผู้ส่งออกยืนยันผลจัดสรรไปแล้ว) */
const followUpEligible = (r) => r.status === 'completed' || (r.status === 'cancelled' && !!r.exporter_confirmed_at);
function withShortfall(r) {
  if (r.accepted_qty === undefined) return r;
  const shortfall = followUpEligible(r) ? Math.max(0, RS.r2(Number(r.quantity) - Number(r.accepted_qty))) : 0;
  return { ...r, shortfall, can_follow_up: r.my_role === 'exporter' && shortfall > 0 && !r.follow_up_round_no };
}

// ---------------------------------------------------------------- ทั่วไป

router.get('/me', wrap(async (req, res) => {
  const out = await db(req, (client) => loadMe(client, req.subject.subjectId));
  res.json(out);
}));

router.get('/exporters', wrap(async (req, res) => {
  const q = str(req.query.q);
  const out = await db(req, async (client) => {
    need(await loadMe(client, req.subject.subjectId), 'broker');
    return (await client.query(
      `SELECT o.org_id, o.org_name FROM identity.organization o
         JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'Buyer' AND r.status = 'Verified'
        WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND ($2 = '' OR o.org_name ILIKE '%' || $2 || '%')
        ORDER BY o.org_name LIMIT 30`, [req.subject.subjectId, q],
    )).rows;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- หยง: เปิดรอบ

function readRound(b) {
  const v = {
    exporterOrgId: str(b.exporter_org_id), specId: str(b.spec_id) || null, product: str(b.product_description),
    quantity: Number(b.quantity), from: str(b.delivery_from), to: str(b.delivery_to),
    vessel: str(b.vessel_note) || null, packaging: str(b.packaging) || null, payment: str(b.payment_terms) || null,
    deduction: str(b.deduction_terms) || null, commissionType: str(b.commission_type) || 'per_ton',
    commissionValue: Number(b.commission_value || 0), minLot: Number(b.min_lot || 0), maxMills: optNum(b.max_mills),
    maxShare: optNum(b.max_share_percent), duration: Number(b.duration_minutes), confirmHours: Number(b.mill_confirm_hours || 24),
    startsAt: b.starts_at ? new Date(b.starts_at) : null,
  };
  if (!UUID_RE.test(v.exporterOrgId)) fail(400, 'exporter_required');
  if (v.specId && !UUID_RE.test(v.specId)) fail(400, 'spec_not_found');
  if (v.product.length < 2 || v.product.length > 300) fail(400, 'invalid_product_description');
  if (!(v.quantity > 0) || v.quantity > 1e7) fail(400, 'invalid_quantity');
  if (!DATE_RE.test(v.from) || !DATE_RE.test(v.to) || v.from > v.to || v.from < todayBkk()) fail(400, 'invalid_delivery_window');
  if (!['per_ton', 'percent'].includes(v.commissionType) || !(v.commissionValue >= 0)
    || (v.commissionType === 'percent' && v.commissionValue > 20)) fail(400, 'invalid_commission');
  if (!(v.minLot >= 0) || v.minLot > v.quantity) fail(400, 'invalid_min_lot');
  if (v.maxMills !== null && (!Number.isInteger(v.maxMills) || v.maxMills < 1 || v.maxMills > 100)) fail(400, 'invalid_max_mills');
  if (v.maxShare !== null && (!(v.maxShare > 0) || v.maxShare > 100)) fail(400, 'invalid_max_share_percent');
  if (!Number.isInteger(v.duration) || v.duration < 5 || v.duration > 43200) fail(400, 'invalid_duration_minutes', { min: 5, max: 43200 });
  if (!Number.isInteger(v.confirmHours) || v.confirmHours < 1 || v.confirmHours > 336) fail(400, 'invalid_mill_confirm_hours');
  if (v.startsAt && (Number.isNaN(v.startsAt.getTime()) || v.startsAt.getTime() > Date.now() + 90 * 864e5)) fail(400, 'invalid_starts_at');
  [['vessel', 500], ['packaging', 300], ['payment', 500], ['deduction', 1000]].forEach(([k, n]) => {
    if (v[k] && v[k].length > n) fail(400, `invalid_${k}`);
  });
  return v;
}

router.post('/rounds', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = readRound(req.body || {});
  const out = await db(req, async (client) => {
    const who = await loadMe(client, me);
    need(who, 'broker');
    if (!who.membership || !who.membership.active) fail(403, 'broker_membership_inactive', { membership: who.membership });
    if (v.exporterOrgId === me) fail(400, 'exporter_must_be_another_org');
    const ex = (await client.query(
      `SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id
        WHERE o.org_id = $1 AND o.kyb_status = 'Verified' AND r.role_type = 'Buyer' AND r.status = 'Verified'`, [v.exporterOrgId],
    )).rows[0];
    if (!ex) fail(400, 'exporter_not_verified');
    if (v.specId) {
      const sp = (await client.query(`SELECT 1 FROM procurement.product_spec WHERE spec_id = $1 AND status = 'active'`, [v.specId])).rows[0];
      if (!sp) fail(400, 'spec_not_active');
    }
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_round
         (round_no, broker_org_id, exporter_org_id, spec_id, product_description, quantity, delivery_from, delivery_to,
          vessel_note, packaging, payment_terms, deduction_terms, commission_type, commission_value, min_lot, max_mills,
          max_share_percent, duration_minutes, mill_confirm_hours, starts_at)
       VALUES ('RS-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING round_id, round_no, status`,
      [me, v.exporterOrgId, v.specId, v.product, v.quantity, v.from, v.to, v.vessel, v.packaging, v.payment, v.deduction,
        v.commissionType, v.commissionValue, v.minLot, v.maxMills, v.maxShare, v.duration, v.confirmHours,
        v.startsAt ? v.startsAt.toISOString() : null],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.sourcing_round', row.round_id);
    return row;
  });
  res.status(201).json(out);
}));

router.get('/rounds/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const ids = (await client.query(
      'SELECT round_id FROM procurement.sourcing_round WHERE broker_org_id = $1 OR exporter_org_id = $1', [me],
    )).rows.map((x) => x.round_id);
    if (ids.length) await RS.sweep(client, { roundIds: ids });
    const rows = (await client.query(
      `SELECT ${ROUND_COLS},
              (SELECT count(*)::int FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active') AS offer_count,
              ${FOLLOW_UP_COLS}
         FROM ${ROUND_FROM} WHERE r.broker_org_id = $1 OR r.exporter_org_id = $1 ORDER BY r.created_at DESC LIMIT 200`, [me],
    )).rows;
    return rows.map((r) => withShortfall({ ...shape(r, r.broker_org_id === me ? 'broker' : 'exporter'), my_role: r.broker_org_id === me ? 'broker' : 'exporter' }));
  });
  res.json(out);
}));

router.get('/rounds/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    needUuid(req.params.id, 'round_not_found');
    await RS.sweep(client, { roundIds: [req.params.id] });
    const r = await loadRound(client, req.params.id);
    const who = await loadMe(client, me);
    const myOffer = (await client.query(
      'SELECT * FROM procurement.sourcing_offer WHERE round_id = $1 AND mill_org_id = $2', [r.round_id, me],
    )).rows[0] || null;
    let view;
    if (r.broker_org_id === me) view = 'broker';
    else if (r.exporter_org_id === me) view = 'exporter';
    else if (myOffer || (who.roles.mill && r.status === 'open')) view = 'mill';
    else if (who.roles.carrier && ['open', 'allocating'].includes(r.status)) view = 'carrier';
    else fail(404, 'round_not_found');
    const out2 = { ...shape(r, view), my_role: view };
    if (view === 'broker' || view === 'exporter') {
      const offers = await offerRows(client, r.round_id);
      out2.offer_count = offers.filter((o) => o.status === 'active').length;
      // ราคาโรงสีปิดจนปิดรับข้อเสนอ
      out2.offers = sealed(r) ? offers.map((o) => ({ offer_id: o.offer_id, mill_name: o.mill_name, origin_province: o.origin_province, status: o.status }))
        : offers;
      Object.assign(out2, (await client.query(`SELECT ${FOLLOW_UP_COLS} FROM procurement.sourcing_round r WHERE r.round_id = $1`, [r.round_id])).rows[0]);
      Object.assign(out2, withShortfall(out2));
      const allocs = await allocationRows(client, r.round_id);
      out2.allocations = allocs.map((a) => (view === 'broker' ? { ...a, commission_amount: commissionOf(r, a.quantity, a.unit_price) } : a));
    }
    if (view === 'mill') {
      out2.my_offer = myOffer;
      out2.my_allocations = (await allocationRows(client, r.round_id, me))
        .map((a) => ({ ...a, commission_amount: commissionOf(r, a.quantity, a.unit_price) }));
    }
    await logAccess(client, 'read', 'procurement.sourcing_round', r.round_id);
    return out2;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ส่งออก: ตอบรับ / ปฏิเสธ / ผลจัดสรร

async function lockRound(client, id) {
  needUuid(id, 'round_not_found');
  const r = (await client.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [id])).rows[0];
  if (!r) fail(404, 'round_not_found');
  return r;
}

router.post('/rounds/:id/accept', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const pointId = str(req.body && req.body.receiving_point_id);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'pending_exporter') fail(409, 'round_not_pending_exporter', { current_status: r.status });
    if (!UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
    const pt = (await client.query(
      'SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me],
    )).rows[0];
    if (!pt) fail(400, 'receiving_point_not_found');
    const startsAt = r.starts_at && new Date(r.starts_at).getTime() > Date.now() ? new Date(r.starts_at) : new Date();
    const closesAt = new Date(startsAt.getTime() + Number(r.duration_minutes) * 60e3);
    await client.query(
      `UPDATE procurement.sourcing_round
          SET status = 'open', receiving_point_id = $2, receiving_snapshot = procurement.receiving_point_snapshot($2),
              delivery_address = $3, delivery_province = $4, starts_at = $5, closes_at = $6, exporter_accepted_at = now(),
              updated_at = now()
        WHERE round_id = $1`, [r.round_id, pt.point_id, pt.address, pt.province, startsAt.toISOString(), closesAt.toISOString()],
    );
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
    return { status: 'open', starts_at: startsAt, closes_at: closesAt };
  });
  res.json(out);
}));

router.post('/rounds/:id/decline', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const note = str(req.body && req.body.note).slice(0, 500) || 'ผู้ส่งออกปฏิเสธรอบนี้';
  await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'pending_exporter') fail(409, 'round_not_pending_exporter', { current_status: r.status });
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now()
        WHERE round_id = $1`, [r.round_id, note],
    );
  });
  res.json({ status: 'cancelled' });
}));

router.post('/rounds/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const note = str(req.body && req.body.note).slice(0, 500) || 'หยงยกเลิกรอบ';
  await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.broker_org_id !== me) fail(404, 'round_not_found');
    if (!['pending_exporter', 'open', 'allocating'].includes(r.status)) fail(409, 'round_not_cancellable', { current_status: r.status });
    await client.query(`DELETE FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id]);
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now()
        WHERE round_id = $1`, [r.round_id, note],
    );
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
  });
  res.json({ status: 'cancelled' });
}));

router.put('/rounds/:id/allocation', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const lines = Array.isArray(req.body && req.body.lines) ? req.body.lines : null;
  if (!lines || !lines.length || lines.length > 100) fail(400, 'lines_required');
  const out = await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const offers = await RS.loadOffers(client, r.round_id);
    const chk = RS.checkManual({
      ...RS.roundParams(r), offers, lines: lines.map((l) => ({ offerId: String(l && l.offer_id), quantity: Number(l && l.quantity) })),
    });
    if (chk.errors.length) fail(400, 'allocation_invalid', { errors: chk.errors });
    await client.query(`DELETE FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id]);
    await RS.insertLines(client, r.round_id, chk.lines, { source: 'manual', state: 'proposed' });
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
    return { total: chk.total, shortfall: chk.shortfall, no_transport_quote: chk.lines.filter((l) => l.noTransportQuote).map((l) => l.offerId) };
  });
  res.json(out);
}));

router.post('/rounds/:id/allocation/auto', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me && r.broker_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const x = await RS.proposeAllocation(client, r);
    return { lines: x.lines.length, shortfall: x.shortfall, skipped: x.skipped };
  });
  res.json(out);
}));

router.post('/rounds/:id/allocation/confirm', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const n = (await client.query(
      `SELECT count(*)::int AS n FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id],
    )).rows[0].n;
    if (!n) fail(409, 'allocation_empty');
    const deadline = new Date(Date.now() + Number(r.mill_confirm_hours) * 3600e3).toISOString();
    await client.query(
      `UPDATE procurement.sourcing_allocation SET state = 'pending_mill', mill_deadline = $2 WHERE round_id = $1 AND state = 'proposed'`,
      [r.round_id, deadline],
    );
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'awaiting_mills', exporter_confirmed_at = now(), updated_at = now() WHERE round_id = $1`,
      [r.round_id],
    );
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
    return { status: 'awaiting_mills', mills: n, mill_deadline: deadline };
  });
  res.json(out);
}));

/**
 * POST /ricetrade/rounds/:id/follow-up — ผู้ส่งออกเปิดรอบเพิ่มสำหรับส่วนที่ขาด
 * หยงเดิม ค่านายหน้า/บรรจุ/การชำระ/เกณฑ์หักราคาเดิม · เปิดรับข้อเสนอทันที (ผู้ส่งออกเป็นผู้เปิดจึงไม่ต้องตอบรับอีก)
 * body: { quantity? (ไม่เกินส่วนที่ขาด, ค่าเริ่มต้น = ส่วนที่ขาด), delivery_from?, delivery_to?, duration_minutes,
 *         mill_confirm_hours?, receiving_point_id? (ค่าเริ่มต้น = จุดเดิม), vessel_note? }
 */
router.post('/rounds/:id/follow-up', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const out = await db(req, async (client) => {
    const who = await loadMe(client, me);
    need(who, 'exporter');
    const p = await lockRound(client, req.params.id);
    if (p.exporter_org_id !== me) fail(404, 'round_not_found');
    if (!followUpEligible(p)) fail(409, 'round_not_follow_up_eligible', { current_status: p.status });
    const dup = (await client.query(
      `SELECT round_no FROM procurement.sourcing_round WHERE parent_round_id = $1 AND status <> 'cancelled' LIMIT 1`, [p.round_id],
    )).rows[0];
    if (dup) fail(409, 'follow_up_exists', { round_no: dup.round_no });
    const accepted = Number((await client.query(
      `SELECT COALESCE(SUM(quantity), 0) AS q FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'accepted'`, [p.round_id],
    )).rows[0].q);
    const shortfall = RS.r2(Number(p.quantity) - accepted);
    if (!(shortfall > 0)) fail(409, 'no_shortfall');
    const qty = b.quantity === undefined || b.quantity === null || b.quantity === '' ? shortfall : Number(b.quantity);
    if (!(qty > 0) || qty > shortfall + 1e-9) fail(400, 'invalid_follow_up_quantity', { max: shortfall });

    const ymd = (d) => (d instanceof Date ? new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10) : String(d).slice(0, 10));
    const today = todayBkk();
    let from = str(b.delivery_from) || ymd(p.delivery_from);
    const to = str(b.delivery_to) || ymd(p.delivery_to);
    if (!b.delivery_from && from < today) from = today;
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to || from < today) fail(400, 'invalid_delivery_window');
    const duration = Number(b.duration_minutes);
    if (!Number.isInteger(duration) || duration < 5 || duration > 43200) fail(400, 'invalid_duration_minutes', { min: 5, max: 43200 });
    const confirmHours = b.mill_confirm_hours === undefined ? Number(p.mill_confirm_hours) : Number(b.mill_confirm_hours);
    if (!Number.isInteger(confirmHours) || confirmHours < 1 || confirmHours > 336) fail(400, 'invalid_mill_confirm_hours');
    const vessel = b.vessel_note === undefined ? p.vessel_note : (str(b.vessel_note) || null);
    if (vessel && vessel.length > 500) fail(400, 'invalid_vessel');

    const pointId = str(b.receiving_point_id) || p.receiving_point_id;
    if (!pointId || !UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
    const pt = (await client.query(
      'SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me],
    )).rows[0];
    if (!pt) fail(400, 'receiving_point_not_found');

    // หยงต้องยังเป็นสมาชิกที่ใช้งานได้ (รายได้ของแพลตฟอร์มมาจากค่าสมาชิกหยง)
    const broker = await loadMe(client, p.broker_org_id);
    if (!broker.roles.broker) fail(409, 'broker_not_available');
    if (!broker.membership || !broker.membership.active) fail(409, 'broker_membership_inactive_for_exporter');

    const startsAt = new Date();
    const closesAt = new Date(startsAt.getTime() + duration * 60e3);
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_round
         (round_no, broker_org_id, exporter_org_id, spec_id, product_description, quantity, quantity_unit, delivery_from, delivery_to,
          vessel_note, packaging, payment_terms, deduction_terms, commission_type, commission_value, min_lot, max_mills,
          max_share_percent, duration_minutes, mill_confirm_hours, receiving_point_id, receiving_snapshot, delivery_address,
          delivery_province, status, starts_at, closes_at, exporter_accepted_at, parent_round_id, opened_by)
       VALUES ('RS-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, LEAST($15::numeric, $5::numeric), $16, $17, $18, $19,
               $20, procurement.receiving_point_snapshot($20), $21, $22, 'open', $23, $24, now(), $25, 'exporter')
       RETURNING round_id, round_no, status, starts_at, closes_at, quantity`,
      [p.broker_org_id, me, p.spec_id, p.product_description, qty, p.quantity_unit, from, to, vessel, p.packaging,
        p.payment_terms, p.deduction_terms, p.commission_type, p.commission_value, p.min_lot, p.max_mills, p.max_share_percent,
        duration, confirmHours, pt.point_id, pt.address, pt.province, startsAt.toISOString(), closesAt.toISOString(), p.round_id],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.sourcing_round', row.round_id);
    return { ...row, parent_round_no: p.round_no, shortfall };
  });
  res.status(201).json(out);
}));

// ---------------------------------------------------------------- ผู้ส่งออก: จุดรับข้าว (procurement.receiving_point เดียวกับสหกรณ์)

const pointParams = (v) => [v.name, v.address, v.province, v.lat, v.lng, v.days, v.openTime, v.closeTime, v.maxVehicle,
  v.maxGross, v.hasWeighbridge, v.hasForklift, v.unload, v.contactName, v.phone, v.notes, v.isDefault];

router.get('/receiving-points', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    return (await client.query(
      `SELECT ${POINT_COLUMNS} FROM procurement.receiving_point WHERE org_id = $1 AND active ORDER BY is_default DESC, name`, [me],
    )).rows;
  });
  res.json(out);
}));

router.post('/receiving-points', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const p = readReceivingPoint(req.body);
  if (p.error) fail(400, p.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const count = (await client.query('SELECT count(*)::int AS n FROM procurement.receiving_point WHERE org_id = $1 AND active', [me])).rows[0].n;
    const v = { ...p.value, isDefault: p.value.isDefault || count === 0 };
    if (v.isDefault) await client.query('UPDATE procurement.receiving_point SET is_default = false WHERE org_id = $1 AND is_default', [me]);
    const row = (await client.query(
      `INSERT INTO procurement.receiving_point
         (org_id, name, address, province, lat, lng, receiving_days, open_time, close_time, max_vehicle,
          max_gross_tons, has_weighbridge, has_forklift, unload_tons_per_day, contact_name, contact_phone, notes, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING ${POINT_COLUMNS}`,
      [me, ...pointParams(v)],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.receiving_point', row.point_id);
    return row;
  });
  res.status(201).json(out);
}));

router.put('/receiving-points/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'receiving_point_not_found');
  const p = readReceivingPoint(req.body);
  if (p.error) fail(400, p.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const cur = (await client.query(
      'SELECT is_default FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [req.params.id, me],
    )).rows[0];
    if (!cur) fail(404, 'receiving_point_not_found');
    const v = { ...p.value, isDefault: p.value.isDefault || cur.is_default };
    if (v.isDefault && !cur.is_default) await client.query('UPDATE procurement.receiving_point SET is_default = false WHERE org_id = $1 AND is_default', [me]);
    return (await client.query(
      `UPDATE procurement.receiving_point SET
         name = $3, address = $4, province = $5, lat = $6, lng = $7, receiving_days = $8, open_time = $9, close_time = $10,
         max_vehicle = $11, max_gross_tons = $12, has_weighbridge = $13, has_forklift = $14, unload_tons_per_day = $15,
         contact_name = $16, contact_phone = $17, notes = $18, is_default = $19, updated_at = now()
       WHERE point_id = $1 AND org_id = $2 RETURNING ${POINT_COLUMNS}`, [req.params.id, me, ...pointParams(v)],
    )).rows[0];
  });
  res.json(out);
}));

router.post('/receiving-points/:id/deactivate', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'receiving_point_not_found');
  await db(req, async (client) => {
    const r = await client.query(
      `UPDATE procurement.receiving_point SET active = false, is_default = false, updated_at = now()
        WHERE point_id = $1 AND org_id = $2 AND active`, [req.params.id, me],
    );
    if (!r.rowCount) fail(404, 'receiving_point_not_found');
  });
  res.json({ active: false });
}));

// ---------------------------------------------------------------- โรงสี

router.get('/market', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'mill');
    await RS.sweep(client);
    const rows = (await client.query(
      `SELECT ${ROUND_COLS}, o.offer_id AS my_offer_id, o.price_basis AS my_price_basis, o.unit_price AS my_unit_price,
              o.max_qty AS my_max_qty, o.min_qty AS my_min_qty, o.origin_address AS my_origin_address,
              o.origin_province AS my_origin_province, o.note AS my_note, o.status AS my_offer_status
         FROM ${ROUND_FROM}
         LEFT JOIN procurement.sourcing_offer o ON o.round_id = r.round_id AND o.mill_org_id = $1
        WHERE r.status = 'open' ORDER BY r.closes_at`, [me],
    )).rows;
    return rows.map((r) => shape(r, 'mill'));
  });
  res.json(out);
}));

function readOffer(b) {
  const v = {
    basis: str(b.price_basis) || 'ex_mill', price: Number(b.unit_price), maxQty: Number(b.max_qty), minQty: Number(b.min_qty || 0),
    origin: str(b.origin_address), province: str(b.origin_province), note: str(b.note) || null,
  };
  if (!['ex_mill', 'delivered'].includes(v.basis)) fail(400, 'invalid_price_basis');
  if (!(v.price > 0) || v.price > 1e7) fail(400, 'invalid_unit_price');
  if (!(v.maxQty > 0)) fail(400, 'invalid_max_qty');
  if (!(v.minQty >= 0) || v.minQty > v.maxQty) fail(400, 'invalid_min_qty');
  if (v.origin.length < 5 || v.origin.length > 500) fail(400, 'invalid_origin_address');
  if (v.province.length < 2 || v.province.length > 100) fail(400, 'invalid_origin_province');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  return v;
}

router.put('/rounds/:id/offer', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = readOffer(req.body || {});
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'mill');
    const r = await lockRound(client, req.params.id);
    if (r.status !== 'open') fail(409, 'round_not_open', { current_status: r.status });
    if (new Date(r.starts_at).getTime() > Date.now()) fail(409, 'round_not_started', { starts_at: r.starts_at });
    if (new Date(r.closes_at).getTime() <= Date.now()) fail(409, 'round_closed');
    if (r.broker_org_id === me || r.exporter_org_id === me) fail(409, 'cannot_offer_own_round');
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_offer
         (round_id, mill_org_id, price_basis, unit_price, max_qty, min_qty, origin_address, origin_province, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (round_id, mill_org_id) DO UPDATE SET
         price_basis = EXCLUDED.price_basis, unit_price = EXCLUDED.unit_price, max_qty = EXCLUDED.max_qty, min_qty = EXCLUDED.min_qty,
         origin_address = EXCLUDED.origin_address, origin_province = EXCLUDED.origin_province, note = EXCLUDED.note,
         status = 'active', updated_at = now()
       RETURNING offer_id, status`,
      [r.round_id, me, v.basis, v.price, v.maxQty, v.minQty, v.origin, v.province, v.note],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.sourcing_offer', row.offer_id);
    return row;
  });
  res.json(out);
}));

router.post('/rounds/:id/offer/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.status !== 'open' || new Date(r.closes_at).getTime() <= Date.now()) fail(409, 'round_closed');
    const x = await client.query(
      `UPDATE procurement.sourcing_offer SET status = 'withdrawn', updated_at = now() WHERE round_id = $1 AND mill_org_id = $2 AND status = 'active'`,
      [r.round_id, me],
    );
    if (!x.rowCount) fail(404, 'offer_not_found');
  });
  res.json({ status: 'withdrawn' });
}));

router.get('/allocations/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'mill');
    const ids = (await client.query('SELECT DISTINCT round_id FROM procurement.sourcing_allocation WHERE mill_org_id = $1', [me]))
      .rows.map((x) => x.round_id);
    if (ids.length) await RS.sweep(client, { roundIds: ids });
    const rows = (await client.query(
      `SELECT a.allocation_id, a.round_id, a.quantity, a.price_basis, a.unit_price, a.state, a.mill_deadline, a.mill_decided_at,
              a.decision_note, po.po_number, r.round_no, r.product_description, r.quantity_unit, r.status AS round_status,
              to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
              r.delivery_address, r.delivery_province, r.receiving_snapshot, r.packaging, r.payment_terms, r.deduction_terms,
              r.commission_type, r.commission_value, e.org_name AS exporter_name, b.org_name AS broker_name
         FROM procurement.sourcing_allocation a
         JOIN procurement.sourcing_round r ON r.round_id = a.round_id
         JOIN identity.organization e ON e.org_id = r.exporter_org_id
         JOIN identity.organization b ON b.org_id = r.broker_org_id
         LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE a.mill_org_id = $1 AND a.state <> 'proposed'
        ORDER BY a.created_at DESC LIMIT 200`, [me],
    )).rows;
    return rows.map((a) => ({ ...a, commission_amount: commissionOf(a, a.quantity, a.unit_price) }));
  });
  res.json(out);
}));

router.post('/allocations/:id/decision', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'allocation_not_found');
  const accept = req.body && req.body.accept === true;
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  if (!accept && !note) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'mill');
    const a = (await client.query(
      'SELECT allocation_id, round_id FROM procurement.sourcing_allocation WHERE allocation_id = $1 AND mill_org_id = $2', [req.params.id, me],
    )).rows[0];
    if (!a) fail(404, 'allocation_not_found');
    await client.query('BEGIN');
    try {
      await client.query('SELECT 1 FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [a.round_id]);
      const cur = (await client.query(
        'SELECT state, mill_deadline FROM procurement.sourcing_allocation WHERE allocation_id = $1 FOR UPDATE', [a.allocation_id],
      )).rows[0];
      if (cur.state !== 'pending_mill') fail(409, 'allocation_not_pending', { state: cur.state });
      if (new Date(cur.mill_deadline).getTime() <= Date.now()) fail(409, 'decision_deadline_passed');
      await client.query(
        `UPDATE procurement.sourcing_allocation SET state = $2, mill_decided_at = now(), decision_note = $3 WHERE allocation_id = $1`,
        [a.allocation_id, accept ? 'accepted' : 'declined', note],
      );
      const result = accept ? await RS.finalizeIfDone(client, a.round_id) : await RS.afterMillDecline(client, a.round_id);
      await logAccess(client, 'write', 'procurement.sourcing_allocation', a.allocation_id);
      await client.query('COMMIT');
      return { state: accept ? 'accepted' : 'declined', round: result };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    }
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ขนส่ง: ค่าขนส่งต่อต้นทาง (บาท/ตัน)

router.get('/transport/rounds', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'carrier');
    await RS.sweep(client);
    const rounds = (await client.query(
      `SELECT ${ROUND_COLS} FROM ${ROUND_FROM} WHERE r.status IN ('open', 'allocating') ORDER BY r.closes_at`,
    )).rows;
    const list = [];
    for (const r of rounds) {
      // eslint-disable-next-line no-await-in-loop
      const origins = (await client.query(
        `SELECT o.offer_id, m.org_name AS mill_name, o.origin_address, o.origin_province, o.max_qty,
                q.price_per_unit AS my_price, q.note AS my_note, q.status AS my_status
           FROM procurement.sourcing_offer o JOIN identity.organization m ON m.org_id = o.mill_org_id
           LEFT JOIN procurement.sourcing_transport_quote q ON q.offer_id = o.offer_id AND q.carrier_org_id = $2
          WHERE o.round_id = $1 AND o.status = 'active' AND o.price_basis = 'ex_mill' AND o.mill_org_id <> $2
          ORDER BY o.origin_province`, [r.round_id, me],
      )).rows;
      list.push({ ...shape(r, 'carrier'), origins });
    }
    return list;
  });
  res.json(out);
}));

router.put('/offers/:id/transport-quote', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'offer_not_found');
  const price = Number(req.body && req.body.price_per_unit);
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  if (!(price > 0) || price > 1e6) fail(400, 'invalid_price_per_unit');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'carrier');
    const o = (await client.query(
      `SELECT o.offer_id, o.mill_org_id, o.price_basis, r.status FROM procurement.sourcing_offer o
         JOIN procurement.sourcing_round r ON r.round_id = o.round_id WHERE o.offer_id = $1 AND o.status = 'active'`, [req.params.id],
    )).rows[0];
    if (!o) fail(404, 'offer_not_found');
    if (!['open', 'allocating'].includes(o.status)) fail(409, 'round_closed');
    if (o.price_basis !== 'ex_mill') fail(409, 'offer_is_delivered_price');
    if (o.mill_org_id === me) fail(409, 'cannot_quote_own_offer');
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_transport_quote (offer_id, carrier_org_id, price_per_unit, note)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (offer_id, carrier_org_id) DO UPDATE SET price_per_unit = EXCLUDED.price_per_unit, note = EXCLUDED.note,
         status = 'active', updated_at = now()
       RETURNING quote_id, price_per_unit, status`, [o.offer_id, me, price, note],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.sourcing_transport_quote', row.quote_id);
    return row;
  });
  res.json(out);
}));

router.post('/offers/:id/transport-quote/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'offer_not_found');
  await db(req, async (client) => {
    const x = await client.query(
      `UPDATE procurement.sourcing_transport_quote SET status = 'withdrawn', updated_at = now()
        WHERE offer_id = $1 AND carrier_org_id = $2 AND status = 'active'`, [req.params.id, me],
    );
    if (!x.rowCount) fail(404, 'quote_not_found');
  });
  res.json({ status: 'withdrawn' });
}));

module.exports = router;
