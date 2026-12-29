const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const Y = require('../lib/stay');
const K = require('../lib/booking');
const C = require('../lib/rental');
const WN = require('../lib/workNotify');

/**
 * ทีมงาน: ที่พักรออนุมัติ การจอง และเรื่องที่ส่งให้ตัดสิน ช่วง 8 (grant_market_stay_mk8.sql) · mount ที่ /admin/market/stays (หน้าที่ market)
 *   GET /places?tab=asked|approved|other&q= · POST /places/:id/approve|reject|suspend|resume { note }
 *   GET /bookings?tab=cases|deposits|open|done&q= · GET /bookings/:id · POST /bookings/:id/cases/:k/decide { amount, answer }
 */
const router = express.Router();
router.use(requireAuth, requirePlatform);
const { fail, str, text, isUuid } = M;
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const db = (req, fn, tx) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c)) : fn(c)));
const read = (fn) => wrap((req) => db(req, (c) => fn(c, req)));
const save = (fn) => wrap((req) => S.again(() => db(req, async (c) => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }, true)));
const like = (req) => str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const pageOf = (req) => Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000);

const PTABS = { asked: 'p.ask IS NOT NULL', approved: `p.status = 'approved'`, other: `p.status IN ('draft', 'rejected', 'suspended')` };
async function list(c, req) {
  const page = pageOf(req); const tab = PTABS[str(req.query.tab)] || PTABS.asked;
  const rows = (await c.query(`SELECT p.branch_id, b.name, b.address, b.province_code, b.contact_name, b.contact_phone, o.org_name, k.name_th AS category_name, p.status, p.license_kind, p.license_no, to_char(p.license_until, 'YYYY-MM-DD') AS license_until, p.license_file, p.ask, p.asked_at, p.decided_note, p.decided_by, p.decided_at, b.kind, CASE WHEN b.kind = 'rental' THEN ${C.WHY_SQL} ELSE ${Y.WHY_SQL} END AS why, (SELECT COALESCE(sum(r.rooms), 0)::int FROM market.room_type r WHERE r.branch_id = p.branch_id AND r.status = 'active') AS rooms, (SELECT count(*)::int FROM market.car z WHERE z.branch_id = p.branch_id AND z.status <> 'off') AS cars, count(*) OVER ()::int AS n
     FROM market.stay_place p JOIN market.branch b USING (branch_id) LEFT JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id WHERE ${tab} AND ($1 = '' OR b.name ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') ORDER BY p.asked_at NULLS LAST, b.name LIMIT 30 OFFSET $2`, [like(req), (page - 1) * 30])).rows;
  const n = (await c.query(`SELECT count(*) FILTER (WHERE ask IS NOT NULL)::int AS asked, count(*) FILTER (WHERE status = 'approved')::int AS approved, count(*)::int AS places FROM market.stay_place`)).rows[0]; const k = (await c.query(`SELECT (SELECT count(*)::int FROM market.booking_case WHERE status = 'escalated') AS cases, (SELECT count(*)::int FROM market.booking WHERE status IN ('held', 'confirmed', 'in_service')) AS live`)).rows[0];
  return { places: rows.map(({ n: _n, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30, counts: { ...n, ...k } };
}
router.get('/places', read(list));
const MOVE = {
  approve: async (c, p, b, me) => { const a = p.ask; if (!a) fail(409, 'nothing_asked'); const v = { kind: a.license_kind || p.license_kind, no: a.license_no || p.license_no, until: a.license_no ? a.license_until : p.license_until, file: a.license_file || p.license_file }; if (!v.kind || !v.no) fail(409, 'nothing_asked'); if (v.until && v.until < Y.today()) fail(409, 'license_expired');
    await c.query(`UPDATE market.stay_place SET status = CASE WHEN status = 'suspended' THEN status ELSE 'approved' END, license_kind = $2, license_no = $3, license_until = $4, license_file = $5, ask = NULL, asked_at = NULL, decided_by = $6, decided_at = now(), decided_note = $7 WHERE branch_id = $1`, [p.branch_id, v.kind, v.no, v.until, v.file, me, text(b.note, 'note', 0, 500)]); return 'เอกสารผ่านการอนุมัติแล้ว'; },
  // ไม่ผ่าน: ที่พักที่อนุมัติไว้แล้วยังใช้เอกสารเดิมต่อ (จะหยุดรับจองให้ใช้ระงับ)
  reject: async (c, p, b, me) => { if (!p.ask) fail(409, 'nothing_asked'); await c.query(`UPDATE market.stay_place SET status = CASE WHEN status = 'asked' THEN 'rejected' ELSE status END, ask = NULL, asked_at = NULL, decided_by = $2, decided_at = now(), decided_note = $3 WHERE branch_id = $1`, [p.branch_id, me, text(b.note, 'note', 5, 500)]); return 'เอกสารยังไม่ผ่าน'; },
  suspend: async (c, p, b, me) => { if (p.status !== 'approved') fail(409, 'wrong_status', { status: p.status }); await c.query(`UPDATE market.stay_place SET status = 'suspended', decided_by = $2, decided_at = now(), decided_note = $3 WHERE branch_id = $1`, [p.branch_id, me, text(b.note, 'note', 5, 500)]); return 'ถูกระงับการรับจองใหม่'; },
  resume: async (c, p, b, me) => { if (p.status !== 'suspended') fail(409, 'wrong_status', { status: p.status }); await c.query(`UPDATE market.stay_place SET status = 'approved', decided_by = $2, decided_at = now(), decided_note = $3 WHERE branch_id = $1`, [p.branch_id, me, text(b.note, 'note', 0, 500)]); return 'กลับมารับจองได้แล้ว'; },
};
for (const [act, fn] of Object.entries(MOVE)) router.post(`/places/:id/${act}`, save(async (c, req, b) => {
  const p = isUuid(req.params.id) ? (await c.query(`SELECT p.*, to_char(p.license_until, 'YYYY-MM-DD') AS license_until, b.name, b.kind AS place_kind FROM market.stay_place p JOIN market.branch b USING (branch_id) WHERE p.branch_id = $1 FOR UPDATE OF p`, [req.params.id])).rows[0] : null; if (!p) fail(404, 'place_not_found'); const title = await fn(c, p, b, by(req));
  await M.log(c, { org: p.org_id, branch: p.branch_id, subject: 'place', id: p.branch_id, action: `team_${act}`, detail: { name: p.name, reason: str(b.note) || null }, actor: `team:${by(req)}` }); await WN.add(c, { org: p.org_id }, { kind: 'market_place', id: p.branch_id }, title, `${p.name}${str(b.note) ? ` — ${str(b.note)}` : ''}`, p.place_kind === 'rental' ? '/rental/dashboard.html#pickups' : '/booking/dashboard.html#places'); return list(c, req);
}));

const LATE = `b.status = 'completed' AND m.balance < -0.004 AND b.finished_at < now() - make_interval(days => (SELECT deposit_days FROM market.setting WHERE id = 1))`;
const BTABS = { cases: `EXISTS (SELECT 1 FROM market.booking_case z WHERE z.booking_id = b.booking_id AND z.status = 'escalated')`, deposits: LATE, open: `b.status IN ('held', 'confirmed', 'in_service')`, done: `b.status IN ('completed', 'cancelled', 'no_show', 'expired')` };
router.get('/bookings', read(async (c, req) => {
  const page = pageOf(req); const tab = BTABS[str(req.query.tab)]; const rows = (await c.query(`SELECT ${K.LIST_COLS}, count(*) OVER ()::int AS n FROM ${K.LIST_FROM} WHERE ($1 = '' OR b.booking_no ILIKE '%' || $1 || '%' OR b.buyer_name ILIKE '%' || $1 || '%' OR h.name ILIKE '%' || $1 || '%') ${tab ? `AND ${tab}` : ''} ORDER BY b.created_at DESC, b.booking_no DESC LIMIT 30 OFFSET $2`, [like(req), (page - 1) * 30])).rows;
  const n = (await c.query(`SELECT count(*) FILTER (WHERE ${BTABS.cases})::int AS cases, count(*) FILTER (WHERE ${LATE})::int AS deposits, count(*) FILTER (WHERE ${BTABS.open})::int AS live FROM ${K.LIST_FROM}`)).rows[0];
  return { bookings: rows.map(({ n: _n, guest_name: _g, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30, counts: n };
}));
const bookingOf = async (c, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.booking WHERE booking_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0] : null) || fail(404, 'booking_not_found');
router.get('/bookings/:id', read(async (c, req) => { const b = await bookingOf(c, req.params.id); await logAccess(c, 'read', 'market.booking', b.booking_id); return K.view(c, b, 'team'); }));
router.post('/bookings/:id/cases/:k/decide', save(async (c, req, b) => { const k = await bookingOf(c, req.params.id, true); await K.judge(c, k, req.params.k, b, `team:${by(req)}`); return K.view(c, k, 'team'); }));
module.exports = router;
