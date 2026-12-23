const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const L = require('../lib/marketLoad');
const J = require('../lib/marketJob');
const U = require('../lib/marketUnit');
const BU = require('./marketBuyer');
const { read, write } = require('../lib/marketSession');

/**
 * เลขเครื่อง งานช่าง ประกัน และเคลม ช่วง 7 (grant_market_appliance_mk7.sql · lib/marketUnit.js · lib/marketJob.js)
 *   ผู้ซื้อ (/market): GET /units (เครื่องและประกันของฉัน) · GET /orders/:id/jobs/:j/times · POST /orders/:id/jobs/:j/book { date, time } | accept | rework { reason } | cancel { reason }
 *        POST /orders/:id/claims { unit_id, coverage, problem, want, file_ids } · /claims/:k/confirm { ok, reason } | withdraw | escalate
 *   ร้าน (/market-seller): GET /techs · POST /techs · PUT /techs/:t · POST /techs/:t/link · GET /jobs?state= · GET /claims?state= · GET /units?q=&state= · GET /units/:u
 *        POST /units/:u/got-back | inspect { ok, note } | fix { serial, reason }
 *        POST /orders/:id/units { line_id, serials } · GET /orders/:id/jobs/:j/times?tech= · POST /orders/:id/jobs/:j/book { date, time, tech_id } | start | ask | photos | submit | stop | resume | close | cancel
 *        POST /orders/:id/claims/:k/take | decide { approve, remedy, answer } | swap { serial, swap } | fixed { result } | close
 *   ช่าง (/market-tech · header X-Driver-Token = ลิงก์ของช่าง): GET / · POST /jobs/:j/start | ask | photos | submit | stop | resume
 *   ทีมงาน (/admin/market/service): GET /claims?state= · POST /claims/:k/decide · GET /units?q= · GET /units/:u · POST /units/:u/fix
 */
const { fail, str, text, isUuid } = M;
const like = (v) => str(v).slice(0, 80).replace(/[\\%_]/g, '\\$&');
const unitLog = async (c, id) => (await c.query(`SELECT l.action, l.detail, l.created_at, CASE WHEN l.actor LIKE 'team:%' THEN 'ทีมงาน AgroLink' WHEN l.actor LIKE 'staff:%' THEN COALESCE(m.full_name, 'พนักงาน') WHEN l.actor LIKE 'buyer:%' THEN 'ผู้ซื้อ' WHEN l.actor = 'system' THEN 'ระบบ' ELSE 'ร้าน' END AS by FROM market.log l LEFT JOIN identity.organization_member m ON l.actor = 'staff:' || m.member_id::text WHERE l.subject = 'unit' AND l.subject_id = $1 ORDER BY l.log_id`, [id])).rows;
const trail = async (c, id) => ({ log: await unitLog(c, id), trips: (await c.query('SELECT d.sent_at, d.trip_no, x.serial_no, x.result, s.sale_no, s.sale_id, s.buyer_name FROM market.delivery_unit x JOIN market.delivery d USING (delivery_id) JOIN market.sale s ON s.sale_id = d.sale_id WHERE x.unit_id = $1 ORDER BY d.sent_at', [id])).rows, claims: (await c.query('SELECT claim_no, problem, status, remedy, created_at FROM market.claim WHERE unit_id = $1 ORDER BY created_at', [id])).rows });

// ------------------------------------------------------------------ ผู้ซื้อ
const buyer = express.Router(); buyer.use(requireAuth);
const bought = async (c, me, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 AND buyer_type = $2 AND buyer_id = $3 ${lock ? 'FOR UPDATE' : ''}`, [str(id), me.type, me.id])).rows[0] : null) || fail(404, 'order_not_found');
buyer.get('/units', BU.read(async (c, me) => {
  const rows = (await c.query(`${U.UNIT} JOIN market.sale s ON s.sale_id = u.sale_id WHERE s.buyer_type = $1 AND s.buyer_id = $2 AND u.status = 'owned' ORDER BY u.owned_on DESC, p.name, u.serial_no LIMIT 500`, [me.type, me.id])).rows; await logAccess(c, 'read', 'market.unit', null);
  const shop = new Map((await c.query(`SELECT s.sale_id, s.sale_no, s.deliver_to->>'name' AS site, o.org_name FROM market.sale s JOIN identity.organization o ON o.org_id = s.seller_org_id WHERE s.sale_id = ANY($1::uuid[])`, [[...new Set(rows.map((u) => u.sale_id))]])).rows.map((x) => [x.sale_id, x]));
  return { units: rows.map((u) => ({ ...u, warranties: u.warranties || [], can_claim: U.canClaim(u), seller: shop.get(u.sale_id).org_name, sale_no: shop.get(u.sale_id).sale_no, site: shop.get(u.sale_id).site })) };
}));
buyer.get('/orders/:id/jobs/:j/times', BU.read(async (c, me, req) => { const s = await bought(c, me, req.params.id); const j = isUuid(req.params.j) ? (await c.query('SELECT * FROM market.job WHERE job_id = $1 AND sale_id = $2', [req.params.j, s.sale_id])).rows[0] : null; return J.board(c, s, j || fail(404, 'job_not_found')); }));
const act = (path, fn) => buyer.post(`/orders/:id${path}`, BU.write(async (c, me, req, b) => { const s = await bought(c, me, req.params.id, true); await fn(c, s, req, b, S.buyerActor(me), me); return S.view(c, s, 'buyer'); }));
const job = (path, fn) => act(`/jobs/:j${path}`, async (c, s, req, b, a) => fn(c, s, await J.jobOf(c, s, req.params.j), b, a));
job('/book', (c, s, j, b, a) => J.book(c, s, j, 'buyer', b, a));
job('/accept', (c, s, j, b, a) => J.accept(c, s, j, 'buyer', a));
job('/rework', (c, s, j, b, a) => J.rework(c, s, j, b, a));
job('/cancel', (c, s, j, b, a) => J.cancel(c, s, j, 'buyer', text(b.reason, 'reason', 3, 300), a));
act('/claims', async (c, s, req, b, a, me) => { const id = await U.claim(c, s, b, a); await S.attach(c, s, 'claim', id, b.file_ids, [me]); });
const claim = (path, fn) => act(`/claims/:k${path}`, async (c, s, req, b, a) => fn(c, s, await U.claimOf(c, s, req.params.k), b, a));
claim('/confirm', (c, s, k, b, a) => U.confirm(c, s, k, 'buyer', b, a));
claim('/withdraw', (c, s, k, b, a) => U.withdraw(c, s, k, a));
claim('/escalate', (c, s, k, b, a) => U.escalate(c, s, k, a));

// ------------------------------------------------------------------ ร้าน
const seller = express.Router(); seller.use(requireAuth, requireOrganization);
const sold = async (c, me, x, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE' : ''}`, [str(id), me, x.branches])).rows[0] : null) || fail(404, 'order_not_found');
const team = async (c, me) => ({ techs: await J.techs(c, me), skills: J.SKILLS });
seller.get('/techs', read((c, me) => team(c, me)));
seller.post('/techs', write(async (c, me, x, req, b) => { await J.saveTech(c, me, null, b, x.actor); return team(c, me); }, 201));
seller.put('/techs/:t', write(async (c, me, x, req, b) => { if (!isUuid(req.params.t)) fail(404, 'tech_not_found'); await J.saveTech(c, me, req.params.t, b, x.actor); return team(c, me); }));
seller.post('/techs/:t/link', write(async (c, me, x, req) => ({ token: await J.newLink(c, me, req.params.t, x.actor) })));
const JOBS = { todo: `j.status IN ('waiting', 'rework') OR (j.status = 'hold' AND j.hold_why <> 'extra')`, plan: `j.status IN ('booked', 'working', 'hold')`, review: `j.status = 'review'`, done: `j.status IN ('accepted', 'cancelled')` };
seller.get('/jobs', read(async (c, me, x, req) => {
  const st = JOBS[str(req.query.state)] ? str(req.query.state) : 'plan'; const mine = 'j.org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[]))'; const rows = (await c.query(`${J.JOB} WHERE ${mine} AND (${JOBS[st]}) ORDER BY ${st === 'done' ? 'j.updated_at DESC' : 'j.starts_at NULLS FIRST, j.created_at'} LIMIT 200`, [me, x.branches])).rows;
  const n = (await c.query(`SELECT ${Object.entries(JOBS).map(([k, w]) => `count(*) FILTER (WHERE ${w})::int AS ${k}`).join(', ')} FROM market.job j JOIN market.sale s USING (sale_id) WHERE ${mine}`, [me, x.branches])).rows[0]; return { jobs: rows.map((j) => ({ ...j, unit_ids: undefined, skill_th: J.SKILLS[j.skill] })), counts: n, state: st };
}));
const CLAIMS = { todo: `(k.status IN ('open', 'review') OR (k.status = 'approved' AND k.remedy IN ('shop', 'replace')))`, live: `k.status IN ('open', 'review', 'approved', 'fixed', 'escalated')`, done: `k.status IN ('rejected', 'closed', 'withdrawn')` };
seller.get('/claims', read(async (c, me, x, req) => ({ claims: (await c.query(`${U.CLAIM} WHERE s.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND ${CLAIMS[str(req.query.state)] || CLAIMS.live} ORDER BY k.updated_at DESC LIMIT 200`, [me, x.branches])).rows })));
const UNITS = { check: `u.status IN ('back', 'checking')`, owned: `u.status = 'owned'`, stock: `u.status IN ('stock', 'scrap', 'lost')` };
const UNIT_SCOPE = 'u.org_id = $1 AND ($2::uuid[] IS NULL OR EXISTS (SELECT 1 FROM market.sale z WHERE z.sale_id = u.sale_id AND z.branch_id = ANY($2::uuid[])) OR EXISTS (SELECT 1 FROM market.lot z WHERE z.lot_id = u.lot_id AND z.branch_id = ANY($2::uuid[])))';
seller.get('/units', read(async (c, me, x, req) => { const k = U.key(req.query.q).slice(0, 60); const rows = (await c.query(`${U.UNIT} WHERE ${UNIT_SCOPE} AND ($3 = '' OR u.serial_key LIKE '%' || $3 || '%' OR p.name ILIKE '%' || $4 || '%') AND ${UNITS[str(req.query.state)] || 'true'} ORDER BY u.updated_at DESC LIMIT 200`, [me, x.branches, k, like(req.query.q)])).rows; return { units: rows, checking: (await c.query(`SELECT count(*)::int AS n FROM market.unit u WHERE ${UNIT_SCOPE} AND ${UNITS.check}`, [me, x.branches])).rows[0].n }; }));
const unitView = async (c, me, x, id) => { const u = isUuid(id) ? (await c.query(`${U.UNIT} WHERE ${UNIT_SCOPE} AND u.unit_id = $3`, [me, x.branches, id])).rows[0] : null; return { ...(u || fail(404, 'unit_not_found')), ...(await trail(c, id)) }; };
seller.get('/units/:u', read((c, me, x, req) => unitView(c, me, x, req.params.u)));
/** ล็อกคำสั่งซื้อก่อนเครื่องเสมอ */
const unitAct = (path, fn) => seller.post(`/units/:u${path}`, write(async (c, me, x, req, b) => { const v = await unitView(c, me, x, req.params.u); if (v.sale_id) await c.query('SELECT 1 FROM market.sale WHERE sale_id = $1 FOR UPDATE', [v.sale_id]); await fn(c, await U.unitOf(c, req.params.u), b, x.actor); return unitView(c, me, { ...x, branches: null }, req.params.u); }));
unitAct('/got-back', (c, u, b, a) => U.gotBack(c, u, a));
unitAct('/inspect', (c, u, b, a) => U.inspect(c, u, b, a));
unitAct('/fix', (c, u, b, a) => U.fix(c, u, b, a));
seller.get('/orders/:id/jobs/:j/times', read(async (c, me, x, req) => { const s = await sold(c, me, x, req.params.id); const j = isUuid(req.params.j) ? (await c.query('SELECT * FROM market.job WHERE job_id = $1 AND sale_id = $2', [req.params.j, s.sale_id])).rows[0] : null; const t = str(req.query.tech); return J.board(c, s, j || fail(404, 'job_not_found'), { side: 'seller', techId: isUuid(t) ? t : null }); }));
const run = (path, fn) => seller.post(`/orders/:id${path}`, write(async (c, me, x, req, b) => { const s = await sold(c, me, x, req.params.id, true); await fn(c, s, req, b, x.actor, me); const v = await S.view(c, s, 'seller'); if (x.branches) { delete v.fee; v.lines.forEach((l) => { delete l.fee_percent; }); } return v; }));
run('/units', (c, s, req, b, a) => U.prep(c, s, b.line_id, b.serials, a));
const WORK = { book: (c, s, j, b, a) => J.book(c, s, j, 'seller', b, a), start: (c, s, j, b, a) => J.start(c, s, j, a), ask: (c, s, j, b, a) => J.ask(c, s, j, b, a), photos: (c, s, j, b, a) => J.photo(c, j, b, a), submit: (c, s, j, b, a) => J.submit(c, s, j, b, a), stop: (c, s, j, b, a) => J.stop(c, s, j, b, a), resume: (c, s, j, b, a) => J.resume(c, s, j, a),
  close: (c, s, j, b, a) => J.accept(c, s, j, 'seller', a), cancel: (c, s, j, b, a) => J.cancel(c, s, j, 'seller', text(b.reason, 'reason', 3, 300), a) };
for (const [k, fn] of Object.entries(WORK)) run(`/jobs/:j/${k}`, async (c, s, req, b, a) => fn(c, s, await J.jobOf(c, s, req.params.j), b, a));
const CASE = { take: (c, s, k, b, a) => U.take(c, s, k, a), decide: (c, s, k, b, a) => U.decide(c, s, k, 'seller', b, a), swap: (c, s, k, b, a) => U.swap(c, s, k, b, a), fixed: (c, s, k, b, a) => U.fixed(c, s, k, b, a), close: (c, s, k, b, a) => U.confirm(c, s, k, 'seller', b, a) };
for (const [v, fn] of Object.entries(CASE)) run(`/claims/:k/${v}`, async (c, s, req, b, a) => fn(c, s, await U.claimOf(c, s, req.params.k), b, a));

// ------------------------------------------------------------------ ช่าง (ไม่ต้องมีบัญชี)
const tech = express.Router();
const byLink = (req, fn, tx) => withSessionContext('platform', null, async (c) => { const go = async () => fn(c, await J.byToken(c, str(req.get('x-driver-token')))); return tx ? txn(c, go) : go(); });
tech.get('/', wrap((req) => byLink(req, (c, t) => J.forTech(c, t))));
for (const k of ['start', 'ask', 'photos', 'submit', 'stop', 'resume']) tech.post(`/jobs/:j/${k}`, wrap((req) => S.again(() => byLink(req, async (c, t) => {
  const r = isUuid(req.params.j) ? (await c.query('SELECT sale_id FROM market.job WHERE job_id = $1 AND tech_id = $2', [req.params.j, t.tech_id])).rows[0] : null; if (!r) fail(404, 'job_not_found'); const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [r.sale_id])).rows[0]; const j = await J.jobOf(c, s, req.params.j); if (j.tech_id !== t.tech_id) fail(404, 'job_not_found');
  await WORK[k](c, s, j, req.body || {}, `tech:${t.tech_id}`); return J.forTech(c, t);
}, true))));
tech.post('/extras/:e/withdraw', wrap((req) => S.again(() => byLink(req, async (c, t) => {
  const r = isUuid(req.params.e) ? (await c.query('SELECT x.sale_id FROM market.sale_extra x JOIN market.job j USING (job_id) WHERE x.extra_id = $1 AND j.tech_id = $2', [req.params.e, t.tech_id])).rows[0] : null; if (!r) fail(404, 'extra_not_found'); const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [r.sale_id])).rows[0]; await L.decide(c, s, 'seller', req.params.e, 'withdraw', {}, `tech:${t.tech_id}`); return J.forTech(c, t);
}, true))));

// ------------------------------------------------------------------ ทีมงาน
const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const by = (req) => `team:${req.admin ? req.admin.displayName || req.admin.email : 'platform'}`;
const staff = (fn, tx) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c, req, req.body || {})) : fn(c, req))));
const TEAM = { todo: `k.status = 'escalated'`, live: CLAIMS.live, done: CLAIMS.done };
const claims = async (c, req) => { const st = TEAM[str(req.query.state)] ? str(req.query.state) : 'todo'; return { state: st, claims: (await c.query(`${U.CLAIM} WHERE ${TEAM[st]} ORDER BY k.updated_at DESC LIMIT 200`)).rows, todo: (await c.query(`SELECT count(*)::int AS n FROM market.claim k WHERE ${TEAM.todo}`)).rows[0].n, remedies: U.REMEDY, skills: J.SKILLS }; };
admin.get('/claims', staff(claims));
admin.post('/claims/:k/decide', staff(async (c, req, b) => { const r = isUuid(req.params.k) ? (await c.query('SELECT sale_id FROM market.claim WHERE claim_id = $1', [req.params.k])).rows[0] : null; if (!r) fail(404, 'claim_not_found'); const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [r.sale_id])).rows[0]; await U.decide(c, s, await U.claimOf(c, s, req.params.k), 'team', b, by(req)); await logAccess(c, 'write', 'market.claim', req.params.k); return claims(c, req); }, true));
admin.get('/units', staff(async (c, req) => { const k = U.key(req.query.q).slice(0, 60); if (k.length < 3) return { units: [] }; await logAccess(c, 'read', 'market.unit', null); return { units: (await c.query(`${U.UNIT.replace('SELECT u.unit_id,', 'SELECT u.unit_id, (SELECT o.org_name FROM identity.organization o WHERE o.org_id = u.org_id) AS seller,')} WHERE u.serial_key LIKE '%' || $1 || '%' ORDER BY u.updated_at DESC LIMIT 50`, [k])).rows }; }));
admin.get('/units/:u', staff(async (c, req) => { const u = isUuid(req.params.u) ? (await c.query(`${U.UNIT} WHERE u.unit_id = $1`, [req.params.u])).rows[0] : null; if (!u) fail(404, 'unit_not_found'); await logAccess(c, 'read', 'market.unit', u.unit_id); return { ...u, ...(await trail(c, u.unit_id)) }; }));
admin.post('/units/:u/fix', staff(async (c, req, b) => { await U.fix(c, await U.unitOf(c, req.params.u), b, by(req)); await logAccess(c, 'write', 'market.unit', req.params.u); return { ok: true }; }, true));
module.exports = { buyer, seller, tech, admin };
