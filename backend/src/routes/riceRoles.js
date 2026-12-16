const crypto = require('crypto');
const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { txn, loadMe } = require('./ricetrade');
const RS = require('../lib/riceSourcing');
const RL = require('../lib/riceLots');
const RO = require('../lib/riceOps');
const DQ = require('../lib/deliveryQuality');
const SF = require('../lib/riceStaff');
const NG = require('../lib/riceNegotiation');
const nationalIdLib = require('../lib/nationalId');

/**
 * Rice Procurement SDS R4 — บทบาท (db/grant_rice_roles_r4.sql)
 *
 * ระบบจัดซื้อ (mount /ricetrade)
 *   ทีม (บัญชีองค์กรเท่านั้น): GET /team · POST /team { full_name, national_id, role_code } → login_code
 *                             POST /team/:id/role { role_code } · POST /team/:id/deactivate
 *   ผลจัดสรรแนะนำจากเจ้าหน้าที่จัดซื้อ AgroLink: GET /rounds/:id/recommendation (ผู้ซื้อ/หยง)
 *                             POST /rounds/:id/recommendation/:recId/apply · /dismiss { note } (ผู้ซื้อ) — ใช้แล้วยังต้องยืนยันผลจัดสรรตามปกติ
 *   ผู้ตรวจคุณภาพภายนอก:   GET /inspectors · GET /inspection-targets (ล็อต/เที่ยวที่ฉันขอตรวจได้) · GET /inspection-requests (ที่ฉันขอ / ที่ส่งถึงฉัน)
 *                             POST /inspection-requests { inspector_org_id, lot_id | delivery_id, scope, inspection_location? }
 *                             POST /inspection-requests/:id/cancel (ผู้ขอ · ก่อนผู้ตรวจรับงาน)
 *                             POST /inspection-requests/:id/respond { accept, note? } (ผู้ตรวจ)
 *                             POST /inspection-requests/:id/result { result, measurements, equipment, calibration, sample_ref, sample_qty?, lab_name?,
 *                                                                    inspector_name, inspected_at, note?, file_ids? } (ผู้ตรวจ)
 *   Quality Passport:      GET /lots/:id/passport (เจ้าของล็อต · ผู้ซื้อที่มีผลจัดสรรจากล็อต · ผู้ตรวจที่ได้รับงาน)
 *
 * ทีมงาน (mount /admin) — เจ้าหน้าที่จัดซื้อ AgroLink
 *   GET  /admin/procurement-desk/rounds?status=&q=   ·   GET /admin/procurement-desk/rounds/:id
 *   POST /admin/procurement-desk/rounds/:id/recommendation { lines: [{ offer_id, quantity }], note }
 */
const router = express.Router();
router.use(['/team', '/rounds/:id/recommendation', '/inspectors', '/inspection-requests', '/inspection-targets', '/lots/:id/passport'], requireAuth, requireOrganization);
const admin = express.Router();
admin.use('/procurement-desk', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class RoleError extends Error { constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; } }
const fail = (status, error, extra) => { throw new RoleError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const MAX_STAFF = 30;
const RESULTS = ['PASS', 'CONDITIONAL_PASS', 'FAIL', 'RETEST_REQUIRED'];

// ---------------------------------------------------------------- ทีม
const ownerOnly = (req) => { if (req.actingStaff) fail(403, 'owner_only'); };
async function staffOf(c, orgId, id) {
  if (!UUID_RE.test(String(id || ''))) return null;
  return (await c.query(
    `SELECT m.member_id, m.full_name, m.status,
            (SELECT sr.role_code FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'rice.%' LIMIT 1) AS role_code
       FROM identity.organization_member m WHERE m.member_id = $1 AND m.org_id = $2 AND m.auth_subject_id IS NOT NULL`, [id, orgId],
  )).rows[0] || null;
}

router.get('/team', wrap(async (req, res) => {
  ownerOnly(req);
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const team = (await c.query(
      `SELECT m.member_id, m.full_name, m.status, m.created_at, sr.role_code
         FROM identity.organization_member m
         JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'rice.%'
        WHERE m.org_id = $1 AND m.auth_subject_id IS NOT NULL ORDER BY (m.status = 'Active') DESC, m.created_at`, [me],
    )).rows.map((r) => ({ ...r, role_th: SF.ROLE_TH[r.role_code] || r.role_code }));
    await logAccess(c, 'read', 'identity.organization_member', null);
    return { team, roles: SF.ROLES.map((r) => ({ role_code: r, role_th: SF.ROLE_TH[r] })), max: MAX_STAFF };
  });
  res.json(out);
}));

router.post('/team', wrap(async (req, res) => {
  ownerOnly(req);
  const me = req.subject.subjectId;
  const b = req.body || {};
  const name = str(b.full_name);
  if (name.length < 3 || name.length > 120) fail(400, 'invalid_full_name');
  const nid = String(b.national_id || '').replace(/\D/g, '');
  if (nid.length !== 13) fail(400, 'invalid_national_id');
  const role = str(b.role_code);
  if (!SF.ROLES.includes(role)) fail(400, 'invalid_role_code');
  const out = await db(req, async (c) => txn(c, async () => {
    const who = await loadMe(c, me);
    if (!who.kyb_verified) fail(403, 'kyb_not_verified');
    const n = (await c.query(
      `SELECT count(*)::int AS n FROM identity.organization_member m JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'rice.%'
        WHERE m.org_id = $1 AND m.status = 'Active'`, [me],
    )).rows[0].n;
    if (n >= MAX_STAFF) fail(409, 'team_limit', { max: MAX_STAFF });
    const h = nationalIdLib.hash(nid);
    const dup = (await c.query(
      `SELECT 1 FROM identity.organization_member WHERE org_id = $1 AND national_id_hash = ANY($2::text[]) AND status = 'Active' AND auth_subject_id IS NOT NULL`,
      [me, nationalIdLib.candidates(nid)],
    )).rows[0];
    if (dup) fail(409, 'staff_exists');
    const login = `oidc|staff-${crypto.randomUUID()}`;
    const m = (await c.query(
      `INSERT INTO identity.organization_member (org_id, full_name, national_id_hash, role_in_org, auth_subject_id, status)
       VALUES ($1, $2, $3, 'Staff', $4, 'Active') RETURNING member_id`, [me, name, h.hash, login],
    )).rows[0];
    await nationalIdLib.markVersion(c, 'identity.organization_member', m.member_id, h.v);
    await c.query('SELECT identity.set_rice_staff_role($1, $2)', [m.member_id, role]);
    await logAccess(c, 'write', 'identity.organization_member', m.member_id);
    return { member_id: m.member_id, login_code: login, role_code: role };
  }));
  res.status(201).json(out);
}));

router.post('/team/:id/role', wrap(async (req, res) => {
  ownerOnly(req);
  const role = str(req.body && req.body.role_code);
  if (!SF.ROLES.includes(role)) fail(400, 'invalid_role_code');
  const out = await db(req, async (c) => txn(c, async () => {
    const s = await staffOf(c, req.subject.subjectId, req.params.id);
    if (!s || !s.role_code) fail(404, 'staff_not_found');
    if (s.status !== 'Active') fail(409, 'staff_inactive');
    await c.query('SELECT identity.set_rice_staff_role($1, $2)', [s.member_id, role]);
    await logAccess(c, 'write', 'identity.organization_member', s.member_id);
    return { ok: true, role_code: role };
  }));
  res.json(out);
}));

router.post('/team/:id/deactivate', wrap(async (req, res) => {
  ownerOnly(req);
  const out = await db(req, async (c) => txn(c, async () => {
    const s = await staffOf(c, req.subject.subjectId, req.params.id);
    if (!s || !s.role_code) fail(404, 'staff_not_found');
    await c.query('SELECT identity.deactivate_staff_member($1)', [s.member_id]);
    await logAccess(c, 'write', 'identity.organization_member', s.member_id);
    return { ok: true, status: 'Inactive' };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- ผลจัดสรรแนะนำ (ฝั่งผู้ซื้อ)
async function pendingRec(c, roundId) {
  return (await c.query(
    `SELECT * FROM procurement.allocation_recommendation WHERE round_id = $1 AND status = 'pending'`, [roundId],
  )).rows[0] || null;
}
async function recLines(c, rec) {
  const ids = rec.lines.map((l) => l.offer_id);
  const offers = (await c.query(
    `SELECT o.offer_id, m.org_name AS supplier_name, o.unit_price, o.price_basis, o.max_qty FROM procurement.sourcing_offer o
       JOIN identity.organization m ON m.org_id = o.mill_org_id WHERE o.offer_id = ANY($1::uuid[])`, [ids],
  )).rows;
  return rec.lines.map((l) => ({ ...l, ...(offers.find((o) => o.offer_id === l.offer_id) || {}) }));
}

router.get('/rounds/:id/recommendation', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'round_not_found');
  const out = await db(req, async (c) => {
    const r = (await c.query('SELECT round_id, exporter_org_id, broker_org_id, status FROM procurement.sourcing_round WHERE round_id = $1', [req.params.id])).rows[0];
    if (!r || (r.exporter_org_id !== me && r.broker_org_id !== me)) fail(404, 'round_not_found');
    const rec = r.status === 'allocating' ? await pendingRec(c, r.round_id) : null;
    return { recommendation: rec ? { ...rec, lines: await recLines(c, rec) } : null, can_apply: !!rec && r.exporter_org_id === me };
  });
  res.json(out);
}));

router.post('/rounds/:id/recommendation/:recId/:action', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const { action } = req.params;
  if (!['apply', 'dismiss'].includes(action)) fail(404, 'not_found');
  needUuid(req.params.id, 'round_not_found');
  needUuid(req.params.recId, 'recommendation_not_found');
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  const out = await db(req, async (c) => txn(c, async () => {
    const r = (await c.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!r || r.exporter_org_id !== me) fail(404, 'round_not_found');
    const rec = (await c.query('SELECT * FROM procurement.allocation_recommendation WHERE rec_id = $1 AND round_id = $2 FOR UPDATE', [req.params.recId, r.round_id])).rows[0];
    if (!rec) fail(404, 'recommendation_not_found');
    if (rec.status !== 'pending') fail(409, 'recommendation_not_pending', { status: rec.status });
    if (action === 'dismiss') {
      await c.query(`UPDATE procurement.allocation_recommendation SET status = 'dismissed', decided_at = now(), decision_note = $2 WHERE rec_id = $1`, [rec.rec_id, note]);
      return { status: 'dismissed' };
    }
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    // ตรวจกับข้อเสนอปัจจุบัน (ราคา/ปริมาณอาจเปลี่ยนจากการต่อรอง) แล้วเขียนเป็นผลจัดสรรแบบปรับเอง — ผู้ซื้อยังต้องกดยืนยันผลจัดสรร
    const offers = await RS.loadOffers(c, r.round_id);
    const chk = RS.checkManual({ ...RS.roundParams(r), offers, lines: rec.lines.map((l) => ({ offerId: l.offer_id, quantity: Number(l.quantity) })) });
    if (chk.errors.length) fail(400, 'allocation_invalid', { errors: chk.errors });
    await c.query(`DELETE FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id]);
    await RS.insertLines(c, r.round_id, chk.lines, { source: 'manual', state: 'proposed' });
    await c.query(`UPDATE procurement.allocation_recommendation SET status = 'applied', decided_at = now(), decision_note = $2 WHERE rec_id = $1`, [rec.rec_id, note]);
    await logAccess(c, 'write', 'procurement.sourcing_round', r.round_id);
    return { status: 'applied', total: chk.total, shortfall: chk.shortfall };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ตรวจคุณภาพภายนอก
router.get('/inspectors', wrap(async (req, res) => {
  const out = await db(req, async (c) => (await c.query(
    `SELECT o.org_id, o.org_name, o.region_code FROM identity.organization o
       JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'QualityInspector' AND r.status = 'Verified'
      WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND procurement.is_demo_org(o.org_id) = procurement.is_demo_org($1)
      ORDER BY o.org_name LIMIT 200`, [req.subject.subjectId],
  )).rows);
  res.json(out);
}));

const isInspector = async (c, orgId) => !!(await c.query(
  `SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'QualityInspector' AND r.status = 'Verified'
    WHERE o.org_id = $1 AND o.kyb_status = 'Verified'`, [orgId],
)).rows[0];

/** ฝั่งของผู้เรียกต่อเป้าหมาย: ล็อต (เจ้าของ = ผู้ขาย · ผู้ซื้อที่มีผลจัดสรรจากล็อต) · เที่ยว (ผู้ขาย/ผู้ซื้อของเที่ยว) */
async function targetSide(c, me, { lotId, deliveryId }) {
  if (lotId) {
    const l = (await c.query('SELECT lot_id, supplier_org_id FROM procurement.rice_lot WHERE lot_id = $1', [lotId])).rows[0];
    if (!l) return null;
    if (l.supplier_org_id === me) return { side: 'supplier', roundId: null };
    const b = (await c.query(
      `SELECT a.round_id FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
        WHERE a.lot_id = $1 AND a.state IN ('proposed', 'pending_mill', 'accepted') AND r.exporter_org_id = $2 LIMIT 1`, [lotId, me],
    )).rows[0];
    return b ? { side: 'buyer', roundId: b.round_id } : null;
  }
  const d = (await c.query(
    `SELECT d.delivery_id, d.round_id, a.mill_org_id, r.exporter_org_id FROM procurement.sourcing_delivery d
       JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id JOIN procurement.sourcing_round r ON r.round_id = d.round_id
      WHERE d.delivery_id = $1`, [deliveryId],
  )).rows[0];
  if (!d) return null;
  if (d.mill_org_id === me) return { side: 'supplier', roundId: d.round_id };
  if (d.exporter_org_id === me) return { side: 'buyer', roundId: d.round_id };
  return null;
}

router.get('/inspection-targets', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const lots = (await c.query(
      `SELECT DISTINCT ON (l.lot_id) l.lot_id, l.lot_no, l.product_form, l.rice_type, l.variety, l.province, l.on_hand, l.quality_status,
              CASE WHEN l.supplier_org_id = $1 THEN 'supplier' ELSE 'buyer' END AS side, s.org_name AS supplier_name
         FROM procurement.rice_lot l JOIN identity.organization s ON s.org_id = l.supplier_org_id
         LEFT JOIN procurement.sourcing_allocation a ON a.lot_id = l.lot_id AND a.state IN ('proposed', 'pending_mill', 'accepted')
         LEFT JOIN procurement.sourcing_round r ON r.round_id = a.round_id
        WHERE l.status = 'active' AND (l.supplier_org_id = $1 OR r.exporter_org_id = $1)
        ORDER BY l.lot_id, l.created_at DESC LIMIT 300`, [me],
    )).rows;
    const deliveries = (await c.query(
      `SELECT d.delivery_id, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, d.quantity, d.status, r.round_no, r.quantity_unit, po.po_number,
              CASE WHEN a.mill_org_id = $1 THEN 'supplier' ELSE 'buyer' END AS side, m.org_name AS supplier_name, b.org_name AS buyer_name
         FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
         JOIN procurement.sourcing_round r ON r.round_id = d.round_id JOIN identity.organization m ON m.org_id = a.mill_org_id
         JOIN identity.organization b ON b.org_id = r.exporter_org_id LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE (a.mill_org_id = $1 OR r.exporter_org_id = $1) AND d.status IN ('recorded', 'confirmed', 'disputed')
          AND d.delivered_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date - 120
        ORDER BY d.delivered_on DESC LIMIT 300`, [me],
    )).rows;
    return { lots, deliveries };
  });
  res.json(out);
}));

const REQ_COLS = `q.request_id, q.request_no, q.requester_side, q.status, q.scope, q.inspection_location, q.response_note, q.accepted_at,
  q.result, q.measurements, q.evaluation, q.equipment, q.calibration, q.sample_ref, q.sample_qty, q.lab_name, q.inspector_name, q.inspected_at,
  q.result_note, q.file_ids, q.completed_at, q.created_at, q.lot_id, q.delivery_id, q.round_id,
  ro.org_name AS requester_name, io.org_name AS inspector_org_name, l.lot_no, l.product_form, l.rice_type, l.variety, l.warehouse_name, l.province AS lot_province,
  d.delivered_on, d.quantity AS delivery_qty, d.vehicle_plate, rr.round_no, rr.product_description, rr.quality_requirements`;
const REQ_FROM = `procurement.inspection_request q
  JOIN identity.organization ro ON ro.org_id = q.requester_org_id JOIN identity.organization io ON io.org_id = q.inspector_org_id
  LEFT JOIN procurement.rice_lot l ON l.lot_id = q.lot_id LEFT JOIN procurement.sourcing_delivery d ON d.delivery_id = q.delivery_id
  LEFT JOIN procurement.sourcing_round rr ON rr.round_id = COALESCE(q.round_id, d.round_id)`;

router.get('/inspection-requests', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const rows = (await c.query(
      `SELECT ${REQ_COLS}, (q.inspector_org_id = $1) AS to_me, (q.requester_org_id = $1) AS by_me FROM ${REQ_FROM}
        WHERE q.inspector_org_id = $1 OR q.requester_org_id = $1
           OR (q.lot_id IS NOT NULL AND l.supplier_org_id = $1)
        ORDER BY (q.status IN ('requested', 'accepted')) DESC, q.created_at DESC LIMIT 300`, [me],
    )).rows;
    return { requests: rows, is_inspector: await isInspector(c, me) };
  });
  res.json(out);
}));

router.post('/inspection-requests', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const inspector = str(b.inspector_org_id);
  const lotId = str(b.lot_id) || null;
  const deliveryId = str(b.delivery_id) || null;
  const scope = str(b.scope);
  const loc = str(b.inspection_location) || null;
  if (!UUID_RE.test(inspector)) fail(400, 'inspector_required');
  if (!!lotId === !!deliveryId) fail(400, 'target_required');
  if ((lotId && !UUID_RE.test(lotId)) || (deliveryId && !UUID_RE.test(deliveryId))) fail(400, 'target_required');
  if (scope.length < 5 || scope.length > 1000) fail(400, 'scope_required');
  if (loc && loc.length > 300) fail(400, 'invalid_location');
  const out = await db(req, async (c) => txn(c, async () => {
    if (inspector === me) fail(400, 'cannot_inspect_own_request');
    if (!(await isInspector(c, inspector))) fail(400, 'inspector_not_verified');
    const t = await targetSide(c, me, { lotId, deliveryId });
    if (!t) fail(404, 'target_not_found');
    const open = (await c.query(
      `SELECT request_id FROM procurement.inspection_request WHERE status IN ('requested', 'accepted')
          AND (lot_id = $1 OR delivery_id = $2) AND requester_org_id = $3`, [lotId, deliveryId, me],
    )).rows[0];
    if (open) fail(409, 'inspection_request_open', { request_id: open.request_id });
    const row = (await c.query(
      `INSERT INTO procurement.inspection_request (request_no, requester_org_id, requester_side, inspector_org_id, lot_id, delivery_id, round_id, scope, inspection_location)
       VALUES ('INSP-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || lpad(nextval('procurement.inspection_request_seq')::text, 5, '0'),
               $1, $2, $3, $4, $5, $6, $7, $8) RETURNING request_id, request_no, status`,
      [me, t.side, inspector, lotId, deliveryId, t.roundId, scope, loc],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.inspection_request', row.request_id);
    return row;
  }));
  res.status(201).json(out);
}));

async function lockReq(c, id) {
  needUuid(id, 'request_not_found');
  const q = (await c.query('SELECT * FROM procurement.inspection_request WHERE request_id = $1 FOR UPDATE', [id])).rows[0];
  if (!q) fail(404, 'request_not_found');
  return q;
}

router.post('/inspection-requests/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const q = await lockReq(c, req.params.id);
    if (q.requester_org_id !== me) fail(404, 'request_not_found');
    if (q.status !== 'requested') fail(409, 'request_not_cancellable', { status: q.status });
    await c.query(`UPDATE procurement.inspection_request SET status = 'cancelled', updated_at = now() WHERE request_id = $1`, [q.request_id]);
    return { status: 'cancelled' };
  }));
  res.json(out);
}));

router.post('/inspection-requests/:id/respond', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const accept = req.body && req.body.accept === true;
  const note = str(req.body && req.body.note);
  if (note.length > 500) fail(400, 'invalid_note');
  if (!accept && note.length < 2) fail(400, 'reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const q = await lockReq(c, req.params.id);
    if (q.inspector_org_id !== me) fail(404, 'request_not_found');
    if (q.status !== 'requested') fail(409, 'request_not_open', { status: q.status });
    await c.query(
      `UPDATE procurement.inspection_request SET status = $2, response_note = $3, accepted_at = CASE WHEN $2 = 'accepted' THEN now() END, updated_at = now()
        WHERE request_id = $1`, [q.request_id, accept ? 'accepted' : 'declined', note || null],
    );
    return { status: accept ? 'accepted' : 'declined' };
  }));
  res.json(out);
}));

const LOT_PARAMS = ['moisture', 'foreign_matter', 'whole_kernel', 'broken', 'yellow', 'damaged', 'chalky', 'red', 'whiteness', 'purity'];
function readResult(b, reqs) {
  const result = str(b.result);
  if (!RESULTS.includes(result)) fail(400, 'invalid_result', { allowed: RESULTS });
  const m = b.measurements && typeof b.measurements === 'object' ? b.measurements : {};
  const allowedKeys = reqs.length ? reqs.map((r) => r.key) : LOT_PARAMS;
  const measured = {};
  Object.entries(m).forEach(([k, v]) => {
    if (v === '' || v === null || v === undefined) return;
    if (!allowedKeys.includes(k)) fail(400, 'invalid_measurement_key', { key: k, allowed: allowedKeys });
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 100000) fail(400, 'invalid_measurement', { key: k });
    measured[k] = n;
  });
  if (!Object.keys(measured).length) fail(400, 'measurements_required');
  const txt = (k, max, need = false) => {
    const v = str(b[k]);
    if (need && v.length < 2) fail(400, `${k}_required`);
    if (v.length > max) fail(400, `invalid_${k}`);
    return v || null;
  };
  const at = str(b.inspected_at);
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || when.getTime() > Date.now() + 5 * 60e3) fail(400, 'invalid_inspected_at');
  const files = Array.isArray(b.file_ids) ? [...new Set(b.file_ids.map(String))] : [];
  if (files.length > 8 || !files.every((f) => UUID_RE.test(f))) fail(400, 'invalid_file_ids');
  return {
    result, measured, files, when,
    equipment: txt('equipment', 300, true), calibration: txt('calibration', 300, true), sampleRef: txt('sample_ref', 120, true),
    sampleQty: txt('sample_qty', 60), lab: txt('lab_name', 200), inspector: txt('inspector_name', 200, true), note: txt('note', 1000),
  };
}

router.post('/inspection-requests/:id/result', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const q = await lockReq(c, req.params.id);
    if (q.inspector_org_id !== me) fail(404, 'request_not_found');
    if (q.status !== 'accepted') fail(409, 'request_not_accepted', { status: q.status });
    const round = q.delivery_id ? (await c.query(
      'SELECT r.round_id, r.quality_requirements FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id WHERE d.delivery_id = $1', [q.delivery_id],
    )).rows[0] : null;
    const reqs = round && Array.isArray(round.quality_requirements) ? round.quality_requirements : [];
    const v = readResult(req.body || {}, reqs);
    // ข้อกำหนดของผู้ซื้อ (ถ้ามี) ใช้ประเมินค่าที่วัด — ไม่ใช้เกณฑ์ตายตัว
    const ev = reqs.length ? DQ.evaluate(reqs, v.measured) : null;
    if (v.files.length) {
      const lotRound = q.lot_id ? { lotId: q.lot_id } : { roundId: round.round_id };
      await RO.attachFiles(c, me, v.files, { ...lotRound, kind: 'inspection_evidence' });
    }
    await c.query(
      `UPDATE procurement.inspection_request SET status = 'completed', result = $2, measurements = $3, evaluation = $4, equipment = $5, calibration = $6,
              sample_ref = $7, sample_qty = $8, lab_name = $9, inspector_name = $10, inspected_at = $11, result_note = $12, file_ids = $13::uuid[],
              completed_at = now(), updated_at = now() WHERE request_id = $1`,
      [q.request_id, v.result, JSON.stringify(v.measured), ev ? JSON.stringify(ev) : null, v.equipment, v.calibration, v.sampleRef, v.sampleQty,
        v.lab, v.inspector, v.when.toISOString(), v.note, v.files],
    );
    if (q.lot_id) {
      // ผลกับล็อต: เก็บเป็นผลตรวจของล็อต + PASS/FAIL เปลี่ยนสถานะคุณภาพ (FAIL = เสนอขาย/จอง/ส่งไม่ได้)
      const lot = (await c.query('SELECT * FROM procurement.rice_lot WHERE lot_id = $1 FOR UPDATE', [q.lot_id])).rows[0];
      const t = (await c.query(
        `INSERT INTO procurement.rice_quality_test (lot_id, level, parameters, result, inspector_role, inspector_org_id, inspector_name, instrument, lab_name, tested_at, note)
         VALUES ($1, $2, $3, $4, 'inspector', $5, $6, $7, $8, $9, $10) RETURNING test_id`,
        [q.lot_id, lot.product_form === 'paddy' ? 'paddy' : 'milled', JSON.stringify(v.measured), v.result === 'FAIL' ? 'fail' : 'pass', me, v.inspector,
          `${v.equipment} · สอบเทียบ: ${v.calibration}`.slice(0, 200), v.lab, v.when.toISOString(), `${q.request_no} · ${v.result}${v.note ? ` · ${v.note}` : ''}`.slice(0, 500)],
      )).rows[0];
      const status = { PASS: 'passed', FAIL: 'failed' }[v.result];
      if (status && status !== lot.quality_status) {
        const nl = (await c.query('UPDATE procurement.rice_lot SET quality_status = $2, updated_at = now() WHERE lot_id = $1 RETURNING *', [q.lot_id, status])).rows[0];
        await RL.record(c, nl, 'quality', 0, { actorId: me, refType: 'rice_quality_test', refId: t.test_id, reason: `ผู้ตรวจภายนอก ${q.request_no}: ${v.result}` });
      }
    } else {
      await DQ.addEvent(c, q.delivery_id, 'inspection', {
        orgId: me, name: v.inspector, detail: { request_no: q.request_no, third_party: true, result: v.result, quality_class: ev ? ev.quality_class : null },
      });
    }
    await logAccess(c, 'write', 'procurement.inspection_request', q.request_id);
    return { status: 'completed', result: v.result, evaluation: ev };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- Quality Passport
router.get('/lots/:id/passport', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'lot_not_found');
  const out = await db(req, async (c) => {
    const lot = (await c.query(
      `SELECT l.*, s.org_name AS supplier_name, cc.name AS center_name FROM procurement.rice_lot l JOIN identity.organization s ON s.org_id = l.supplier_org_id
         LEFT JOIN procurement.rice_collection_center cc ON cc.center_id = l.center_id WHERE l.lot_id = $1`, [req.params.id],
    )).rows[0];
    if (!lot) fail(404, 'lot_not_found');
    const viaBuyer = (await c.query(
      `SELECT 1 FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
        WHERE a.lot_id = $1 AND r.exporter_org_id = $2 LIMIT 1`, [lot.lot_id, me],
    )).rows[0];
    const viaInspector = (await c.query(
      `SELECT 1 FROM procurement.inspection_request WHERE lot_id = $1 AND inspector_org_id = $2 AND status IN ('accepted', 'completed') LIMIT 1`, [lot.lot_id, me],
    )).rows[0];
    if (lot.supplier_org_id !== me && !viaBuyer && !viaInspector) fail(404, 'lot_not_found');
    const tests = (await c.query(
      `SELECT t.test_id, t.level, t.parameters, t.result, t.inspector_role, t.inspector_name, o.org_name AS inspector_org, t.instrument, t.lab_name, t.tested_at, t.note
         FROM procurement.rice_quality_test t LEFT JOIN identity.organization o ON o.org_id = t.inspector_org_id WHERE t.lot_id = $1 ORDER BY t.tested_at`, [lot.lot_id],
    )).rows;
    const inspections = (await c.query(
      `SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE q.lot_id = $1 AND q.status = 'completed' ORDER BY q.completed_at`, [lot.lot_id],
    )).rows;
    // เที่ยวที่ส่งจากล็อตนี้ + การรับของผู้ซื้อ (เจ้าของล็อตเห็นทุกเที่ยว · ผู้ซื้อเห็นเฉพาะของตน)
    const deliveries = (await c.query(
      `SELECT d.delivery_id, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, d.quantity, d.status, d.acceptance, d.quality_deduction_percent, d.reject_reason,
              d.buyer_note, d.received_at, r.round_no, b.org_name AS buyer_name, po.po_number,
              (SELECT COALESCE(json_agg(json_build_object('side', i.side, 'quality_class', i.quality_class, 'deduction_percent', i.deduction_percent,
                       'inspector_name', i.inspector_name, 'tested_at', i.tested_at, 'measured', i.measured) ORDER BY i.created_at), '[]'::json)
                 FROM procurement.delivery_inspection i WHERE i.delivery_id = d.delivery_id) AS inspections,
              (SELECT COALESCE(json_agg(json_build_object('request_no', x.request_no, 'result', x.result, 'inspector', io.org_name, 'inspected_at', x.inspected_at) ORDER BY x.completed_at), '[]'::json)
                 FROM procurement.inspection_request x JOIN identity.organization io ON io.org_id = x.inspector_org_id
                WHERE x.delivery_id = d.delivery_id AND x.status = 'completed') AS third_party
         FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
         JOIN procurement.sourcing_round r ON r.round_id = d.round_id JOIN identity.organization b ON b.org_id = r.exporter_org_id
         LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE a.lot_id = $1 AND ($2 OR r.exporter_org_id = $3) ORDER BY d.delivered_on, d.recorded_at`, [lot.lot_id, lot.supplier_org_id === me, me],
    )).rows;
    const lineage = (await c.query(
      `SELECT kind, qty_delta, reason, at FROM procurement.rice_lot_movement WHERE lot_id = $1 AND kind IN ('open', 'verify', 'quality', 'consume', 'close') ORDER BY at`, [lot.lot_id],
    )).rows;
    await logAccess(c, 'read', 'procurement.rice_lot', lot.lot_id);
    return {
      lot: {
        lot_id: lot.lot_id, lot_no: lot.lot_no, supplier_name: lot.supplier_name, product_form: lot.product_form, rice_type: lot.rice_type, rice_type_th: RL.RICE_TYPE_TH[lot.rice_type],
        variety: lot.variety, harvest_season: lot.harvest_season, warehouse_name: lot.warehouse_name, warehouse_address: lot.warehouse_address, province: lot.province,
        center_name: lot.center_name, on_hand: lot.on_hand, reserved: lot.reserved, moisture_percent: lot.moisture_percent, declared_quality: lot.quality,
        quality_status: lot.quality_status, verification: lot.verification, status: lot.status, created_at: lot.created_at,
      },
      tests, inspections, deliveries, events: lineage, generated_at: new Date().toISOString(),
    };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- เจ้าหน้าที่จัดซื้อ AgroLink (แอดมิน)
admin.get('/procurement-desk/rounds', wrap(async (req, res) => {
  const status = str(req.query.status);
  const q = str(req.query.q).slice(0, 80);
  const out = await adb(req, async (c) => (await c.query(
    `SELECT r.round_id, r.round_no, r.product_description, r.status, r.quantity, r.quantity_unit, r.procurement_method, r.created_at, r.closes_at,
            b.org_name AS buyer_name, m.master_no, m.master_id,
            (SELECT count(*)::int FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active') AS offers,
            (SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id AND a.state IN ('proposed', 'pending_mill', 'accepted')) AS allocated_qty,
            (SELECT count(*)::int FROM procurement.offer_negotiation n WHERE n.round_id = r.round_id AND n.status = 'pending') AS pending_proposals,
            EXISTS (SELECT 1 FROM procurement.allocation_recommendation x WHERE x.round_id = r.round_id AND x.status = 'pending') AS has_recommendation
       FROM procurement.sourcing_round r JOIN identity.organization b ON b.org_id = r.exporter_org_id
       LEFT JOIN procurement.master_po m ON m.round_id = r.round_id
      WHERE ($1 = '' OR r.status = $1) AND ($2 = '' OR r.round_no ILIKE '%' || $2 || '%' OR r.product_description ILIKE '%' || $2 || '%' OR b.org_name ILIKE '%' || $2 || '%')
      ORDER BY (r.status = 'allocating') DESC, r.created_at DESC LIMIT 200`, [status, q],
  )).rows);
  res.json(out);
}));

admin.get('/procurement-desk/rounds/:id', wrap(async (req, res) => {
  needUuid(req.params.id, 'round_not_found');
  const out = await adb(req, async (c) => {
    const r = (await c.query(
      `SELECT r.*, b.org_name AS buyer_name, br.org_name AS broker_name FROM procurement.sourcing_round r JOIN identity.organization b ON b.org_id = r.exporter_org_id
         LEFT JOIN identity.organization br ON br.org_id = r.broker_org_id WHERE r.round_id = $1`, [req.params.id],
    )).rows[0];
    if (!r) fail(404, 'round_not_found');
    const offers = (await c.query(
      `SELECT o.offer_id, m.org_name AS supplier_name, o.supplier_type, o.price_basis, o.unit_price, o.max_qty, o.min_qty, o.origin_province, o.status,
              o.negotiated_terms, o.technical_status,
              (SELECT min(t.price_per_unit) FROM procurement.sourcing_transport_quote t WHERE t.offer_id = o.offer_id AND t.status = 'active') AS best_transport
         FROM procurement.sourcing_offer o JOIN identity.organization m ON m.org_id = o.mill_org_id WHERE o.round_id = $1 ORDER BY o.unit_price`, [r.round_id],
    )).rows.map((o) => ({ ...o, terms: NG.currentTerms(o, r) }));
    const allocations = (await c.query(
      `SELECT a.allocation_id, a.offer_id, m.org_name AS supplier_name, a.quantity, a.unit_price, a.landed_per_unit, a.state, a.source, po.po_number
         FROM procurement.sourcing_allocation a JOIN identity.organization m ON m.org_id = a.mill_org_id LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE a.round_id = $1 ORDER BY a.landed_per_unit`, [r.round_id],
    )).rows;
    const negotiations = (await c.query(
      `SELECT n.entry_id, n.offer_id, n.author_side, n.author_label, n.kind, n.message, n.proposed, n.previous, n.status, n.created_at
         FROM procurement.offer_negotiation n WHERE n.round_id = $1 ORDER BY n.created_at`, [r.round_id],
    )).rows;
    const recommendations = (await c.query(
      `SELECT rec_id, lines, total, note, prepared_by, status, decided_at, decision_note, created_at FROM procurement.allocation_recommendation WHERE round_id = $1 ORDER BY created_at DESC`, [r.round_id],
    )).rows;
    const master = (await c.query(
      `SELECT m.master_id, m.master_no, m.version, m.status,
              (SELECT count(*)::int FROM procurement.po_amendment x WHERE x.master_id = m.master_id AND x.status = 'pending') AS pending_amendments,
              (SELECT json_agg(json_build_object('settlement_no', s.settlement_no, 'status', s.status, 'net_payable', s.net_payable, 'outstanding', s.outstanding) ORDER BY s.created_at)
                 FROM procurement.settlement_statement s WHERE s.master_id = m.master_id) AS settlements
         FROM procurement.master_po m WHERE m.round_id = $1`, [r.round_id],
    )).rows[0] || null;
    await logAccess(c, 'read', 'procurement.sourcing_round', r.round_id);
    return {
      round: {
        round_id: r.round_id, round_no: r.round_no, product_description: r.product_description, status: r.status, quantity: r.quantity, quantity_unit: r.quantity_unit,
        buyer_name: r.buyer_name, broker_name: r.broker_name, procurement_method: r.procurement_method, allocation_method: r.allocation_method,
        delivery_from: NG.dateStr(r.delivery_from), delivery_to: NG.dateStr(r.delivery_to), target_price: r.target_price, min_lot: r.min_lot, max_mills: r.max_mills,
        max_share_percent: r.max_share_percent, closes_at: r.closes_at,
      },
      offers, allocations, negotiations, recommendations, master,
    };
  });
  res.json(out);
}));

admin.post('/procurement-desk/rounds/:id/recommendation', wrap(async (req, res) => {
  needUuid(req.params.id, 'round_not_found');
  const b = req.body || {};
  const lines = Array.isArray(b.lines) ? b.lines.filter((l) => l && Number(l.quantity) > 0) : [];
  if (!lines.length || lines.length > 100) fail(400, 'lines_required');
  const note = str(b.note);
  if (note.length > 1000) fail(400, 'invalid_note');
  const by = req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform';
  const out = await adb(req, async (c) => txn(c, async () => {
    const r = (await c.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!r) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const offers = await RS.loadOffers(c, r.round_id);
    const chk = RS.checkManual({ ...RS.roundParams(r), offers, lines: lines.map((l) => ({ offerId: String(l.offer_id), quantity: Number(l.quantity) })) });
    if (chk.errors.length) fail(400, 'allocation_invalid', { errors: chk.errors });
    await c.query(`UPDATE procurement.allocation_recommendation SET status = 'superseded', decided_at = now() WHERE round_id = $1 AND status = 'pending'`, [r.round_id]);
    const row = (await c.query(
      `INSERT INTO procurement.allocation_recommendation (round_id, lines, total, note, prepared_by) VALUES ($1, $2, $3, $4, $5) RETURNING rec_id, status, total`,
      [r.round_id, JSON.stringify(chk.lines.map((l) => ({ offer_id: l.offerId, quantity: l.quantity, landed: l.landed }))), chk.total, note || null, by],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.allocation_recommendation', row.rec_id);
    return { ...row, shortfall: chk.shortfall };
  }));
  res.status(201).json(out);
}));

module.exports = router;
module.exports.admin = admin;
