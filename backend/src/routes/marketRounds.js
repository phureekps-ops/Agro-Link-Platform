const express = require('express');

const { requireAuth, requireOrganization } = require('../middleware/auth');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const R = require('../lib/marketRound');
const Q = require('../lib/marketQuality');
const PP = require('../lib/promptpay');
const FP = require('../lib/freightPricing');
const objectStorage = require('../lib/storage');
const { needOwner, db, read, write, branchOf } = require('../lib/marketSession');
const TJ = require('./transportJobs');
const TP = require('../lib/storeTrip');

/**
 * ร้านค้า ช่วง 3 (grant_market_fresh_mk3.sql) · mount ที่ /market-seller ต่อจาก routes/marketSales.js (ผ่าน marketStaff.gate แล้ว)
 *   รอบส่ง   GET /rounds?state= · /rounds/waiting · /rounds/:id · /rounds/:id/labels?load= · POST /rounds · PUT /rounds/:id · POST /rounds/:id/close|reopen|cancel
 *            POST /rounds/:id/sales { sale_ids } · /rounds/:id/sales/:sale/remove|ready · /rounds/:id/assign { sale_ids, load_id } · /rounds/:id/suggest
 *            POST /rounds/:id/loads · PUT /rounds/:id/loads/:load · POST …/remove|preview|call|depart
 *   กลุ่มร่วมส่ง (เจ้าของร้าน)  GET/POST /ship-groups · POST /ship-groups/join { code } · /ship-groups/:id/members/:org/approve|remove
 *   คุณภาพ   GET /quality · /lots/:id/qc · /lots/:id/trace · /lots/:id/label · /lots/:id/qc-files/:file · POST /lots/:id/qc · /lots/:id/process
 *   เรียกคืน  GET /recalls · /recalls/:id · POST /recalls { lot_id, reason, advice } · /recalls/:id/ask-close · /recalls/:id/items/:line/follow
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, bad, str, isUuid } = M;
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');

// ------------------------------------------------------------------ รอบส่ง
router.get('/rounds', read(async (c, me, x, req) => ({ rounds: await R.list(c, me, x, str(req.query.state)), groups: await R.groups(c, me) })));
router.get('/rounds/waiting', read(async (c, me, x) => ({ sales: await R.waiting(c, me, x) })));
// รอบที่เปิดให้ลูกค้าจอง (lib/storeTrip.js): PUT /rounds/:id/offer { provinces, capacity_kg, temp_min_c?, temp_max_c?, price_by, price, min_charge?, arrive_from, arrive_to, sure } หรือ { live: false }
const withOffer = async (c, me, x, id) => { const v = await R.view(c, me, x, id); return { ...v, trip: await TP.offerOf(c, v) }; };
router.get('/rounds/:id', read((c, me, x, req) => withOffer(c, me, x, req.params.id)));
router.put('/rounds/:id/offer', write(async (c, me, x, req, b) => { await TP.save(c, me, x, await R.roundOf(c, me, x, req.params.id, { lock: true, owner: true }), b); return withOffer(c, me, x, req.params.id); }));
router.post('/rounds', write(async (c, me, x, req, b) => R.view(c, me, x, await R.newRound(c, me, x, b, { branchOf })), 201));
router.put('/rounds/:id', write(async (c, me, x, req, b) => { await R.editRound(c, me, x, req.params.id, b, { branchOf }); return R.view(c, me, x, req.params.id); }));
const act = (path, fn) => router.post(`/rounds/:id${path}`, write(async (c, me, x, req, b) => { const extra = await fn(c, me, x, req.params.id, b, req); return { ...(await withOffer(c, me, x, req.params.id)), ...(extra && typeof extra === 'object' ? extra : {}) }; }));
for (const v of ['close', 'reopen', 'cancel']) act(`/${v}`, (c, me, x, id) => R.setRound(c, me, x, id, v));
act('/sales', (c, me, x, id, b) => R.addSales(c, me, x, id, b));
act('/sales/:sale/remove', (c, me, x, id, b, req) => R.removeSale(c, me, x, id, req.params.sale));
act('/sales/:sale/ready', (c, me, x, id, b, req) => R.ready(c, me, x, id, req.params.sale, b));
act('/assign', (c, me, x, id, b) => R.assign(c, me, x, id, b));
act('/suggest', async (c, me, x, id) => ({ placed: await R.suggest(c, me, x, id) }));
act('/loads', async (c, me, x, id, b) => ({ load_id: await R.saveLoad(c, me, x, id, null, b) }));
router.put('/rounds/:id/loads/:load', write(async (c, me, x, req, b) => { await R.saveLoad(c, me, x, req.params.id, req.params.load, b); return R.view(c, me, x, req.params.id); }));
act('/loads/:load/remove', (c, me, x, id, b, req) => R.dropLoad(c, me, x, id, req.params.load));
act('/loads/:load/depart', (c, me, x, id, b, req) => R.depart(c, me, x, id, req.params.load, b));
act('/loads/:load/call', async (c, me, x, id, b, req) => ({ job: await R.call(c, me, x, id, req.params.load, b, TJ.requesterOf(req)) }));
router.post('/rounds/:id/loads/:load/preview', write((c, me, x, req) => R.preview(c, me, x, req.params.id, req.params.load)));
/** ป้ายติดกล่อง: คำสั่งซื้อ + ล็อต + ปลายทาง + QR ข้อมูลล็อต · ร้านร่วมได้เฉพาะของตน */
router.get('/rounds/:id/labels', read(async (c, me, x, req) => {
  const v = await R.view(c, me, x, req.params.id); const only = str(req.query.load); const out = []; const qr = new Map();
  for (const s of v.sales) { const l = v.loads.find((z) => z.load_id === s.load_id); if (!l || (only && l.load_id !== only)) continue; // eslint-disable-line no-continue
    for (const i of s.items) { const n = ['กล่อง', 'ลัง', 'แพ็ก'].includes(i.unit) ? Math.ceil(i.qty) : 1; if (!qr.has(i.qr_token)) qr.set(i.qr_token, PP.svg(`${site()}/market-lot.html?t=${i.qr_token}`)); for (let k = 1; k <= n && out.length < 600; k += 1) out.push({ truck: l.seq, slot_from: l.slot_from, sale_no: s.sale_no, seller: s.seller, buyer: s.deliver_to.name || s.buyer_name, province: s.deliver_to.province, name: i.name, lot_no: i.lot_no, expires_on: i.expires_on, no: k, of: n, qty: n > 1 || ['กล่อง', 'ลัง', 'แพ็ก'].includes(i.unit) ? null : `${i.qty} ${i.unit}`, qr: i.qr_token }); } }
  return { round_no: v.round_no, labels: out, qr: Object.fromEntries(qr) };
}));

// ------------------------------------------------------------------ กลุ่มร่วมส่ง
router.get('/ship-groups', read(async (c, me, x, req) => { needOwner(req); return { groups: await R.groups(c, me) }; }));
router.post('/ship-groups', write(async (c, me, x, req, b) => { needOwner(req); await R.newGroup(c, me, b); return { groups: await R.groups(c, me) }; }, 201));
router.post('/ship-groups/join', write(async (c, me, x, req, b) => { needOwner(req); await R.joinGroup(c, me, b, x.orgName); return { groups: await R.groups(c, me) }; }));
for (const v of ['approve', 'remove']) router.post(`/ship-groups/:id/members/:org/${v}`, write(async (c, me, x, req) => { needOwner(req); await R.member(c, me, req.params.id, req.params.org === 'me' ? me : req.params.org, v); return { groups: await R.groups(c, me) }; }));

// ------------------------------------------------------------------ คุณภาพและย้อนกลับ
const lotOf = async (c, me, x, id, lock) => (isUuid(id) ? (await c.query(`SELECT l.*, p.org_id, p.category_code, p.temp_min_c, p.temp_max_c, p.name AS product, p.unit FROM market.lot l JOIN market.product p USING (product_id) WHERE l.lot_id = $1 AND p.org_id = $2 AND ($3::uuid[] IS NULL OR l.branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE OF l' : ''}`, [id, me, x.branches])).rows[0] : null) || fail(404, 'lot_not_found');
const lotQc = async (c, l) => { const p = await Q.profileOf(c, l.category_code); const now = (await c.query('SELECT status, hold_by, hold_reason FROM market.lot WHERE lot_id = $1', [l.lot_id])).rows[0]; return { lot_id: l.lot_id, lot_no: l.lot_no, product: l.product, ...now, temp_min_c: l.temp_min_c === null ? null : Number(l.temp_min_c), temp_max_c: l.temp_max_c === null ? null : Number(l.temp_max_c), points: Q.POINTS, profile: p && { revision: p.revision, checks: p.checks, before_sale: p.before_sale }, results: await Q.results(c, l.lot_id) }; };
router.get('/quality', read(async (c, me, x) => ({
  lots: (await c.query(`SELECT l.lot_id, l.lot_no, p.name AS product, p.unit, b.name AS branch, l.on_hand::float8 AS on_hand, l.status, l.hold_by, l.hold_reason, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on, r.result, r.checkpoint, r.created_at AS checked_at, q.profile_id IS NOT NULL AS has_profile FROM market.lot l JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = l.branch_id LEFT JOIN market.qc_profile q ON q.category_code = p.category_code AND q.active
      LEFT JOIN LATERAL (SELECT result, checkpoint, created_at FROM market.qc_result z WHERE z.lot_id = l.lot_id ORDER BY created_at DESC LIMIT 1) r ON true WHERE p.org_id = $1 AND ($2::uuid[] IS NULL OR l.branch_id = ANY($2::uuid[])) AND l.on_hand > 0 AND l.lot_no <> '-' ORDER BY (l.status = 'hold') DESC, (r.result IS NULL) DESC, l.expires_on NULLS LAST LIMIT 300`, [me, x.branches])).rows,
  recalls: await Q.recallList(c, { org: me }),
})));
router.get('/lots/:id/qc', read(async (c, me, x, req) => lotQc(c, await lotOf(c, me, x, req.params.id))));
router.post('/lots/:id/qc', write(async (c, me, x, req, b) => {
  const l = await lotOf(c, me, x, req.params.id, true); const ids = Array.isArray(b.file_ids) ? [...new Set(b.file_ids.map(str))] : []; if (ids.length > 6 || ids.some((i) => !isUuid(i))) bad('file_ids');
  if (ids.length && (await c.query(`SELECT count(*)::int AS n FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND ((owner_subject_type = 'organization' AND owner_subject_id = $2) OR (owner_subject_type = 'organization_member' AND owner_subject_id = $3))`, [ids, me, req.actingStaff ? req.actingStaff.memberId : null])).rows[0].n !== ids.length) bad('file_ids');
  const r = await Q.check(c, l, b, x.actor, ids); return { ...(await lotQc(c, l)), last: r };
}));
router.get('/lots/:id/qc-files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => { const l = await lotOf(c, me, x, req.params.id); return (isUuid(req.params.file) ? (await c.query('SELECT o.original_filename, o.content_type, o.storage_path FROM market.qc_result r JOIN storage.file_object o ON o.file_id = $2 WHERE r.lot_id = $1 AND $2 = ANY(r.file_ids) LIMIT 1', [l.lot_id, req.params.file])).rows[0] : null) || fail(404, 'file_not_found'); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});
router.post('/lots/:id/process', write(async (c, me, x, req, b) => { const l = await lotOf(c, me, x, req.params.id, true); const r = await Q.process(c, l, b, { org: me, actor: x.actor }); return { ...r, trace: await Q.trace(c, l.lot_id) }; }));
/** ข้อมูลผู้ซื้อในทางย้อนกลับ: พนักงานเห็นเฉพาะล็อตของสาขาตน (lotOf) */
router.get('/lots/:id/trace', read(async (c, me, x, req) => { const l = await lotOf(c, me, x, req.params.id); const t = await Q.trace(c, l.lot_id); return { ...t, qc: await Q.results(c, l.lot_id), buyers: t.buyers.map(({ buyer_id: _b, buyer_type: _t, ...z }) => z) }; }));
router.get('/lots/:id/label', read(async (c, me, x, req) => { const l = await lotOf(c, me, x, req.params.id); return { lot_no: l.lot_no, product: l.product, url: `${site()}/market-lot.html?t=${l.qr_token}`, qr: PP.svg(`${site()}/market-lot.html?t=${l.qr_token}`) }; }));

// ------------------------------------------------------------------ เรียกคืน (เปิดได้เฉพาะเจ้าของร้าน เพราะแจ้งผู้ซื้อทุกราย)
router.get('/recalls/:id', read((c, me, x, req) => Q.recallView(c, req.params.id, { org: me })));
router.post('/recalls', write(async (c, me, x, req, b) => { needOwner(req); const l = await lotOf(c, me, x, b.lot_id, true); return Q.recallView(c, await Q.openRecall(c, l, b, x.actor), { org: me }); }, 201));
router.post('/recalls/:id/ask-close', write(async (c, me, x, req, b) => { needOwner(req); await Q.askClose(c, await Q.lockRecall(c, req.params.id, me), b, x.actor); return Q.recallView(c, req.params.id, { org: me }); }));
router.post('/recalls/:id/items/:line/follow', write(async (c, me, x, req, b) => { needOwner(req); await Q.follow(c, await Q.lockRecall(c, req.params.id, me), req.params.line, b); return Q.recallView(c, req.params.id, { org: me }); }));
router.get('/vehicle-classes', read(async () => ({ classes: FP.VEHICLE_CLASSES.map((k) => [k, FP.VEHICLE_TH[k]]) })));
module.exports = router;
