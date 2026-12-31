const express = require('express');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const S = require('../lib/marketSale');
const BD = require('../lib/stallBundle');
const M = require('../lib/marketCore');

/**
 * ผู้รวบรวมของหลายแผง (lib/stallBundle.js · db/grant_market_smart_stall_ss3.sql)
 *   เจ้าของบริการ  mount ที่ /bundler  GET / ข้อมูลบริการและงาน · PUT / · GET /jobs/:id · /jobs/:id/files/:file
 *                POST /jobs/:id/link { worker } | pick { code, boxes, files } | issue { sale_id, note, files } | out { vehicle, driver, driver_phone, temps: { chilled, frozen }, split_ok } | deliver { receiver_name, files } | move { arrive_from, arrive_to, reason } | cancel { reason }
 *                POST /jobs/:id/payments { kind: pay | refund, amount, method, bank_ref, paid_on } · /payments/:p/confirm|reject
 *   คนเดินรับ     mount ที่ /bundle-work ใช้ token จากลิงก์ ไม่ต้องมีบัญชี  POST /view | pick | issue | out | deliver | file
 */
const { fail, str } = M; const send = (e, res, next) => (e && e.body && Number.isInteger(e.status) ? res.status(e.status).json(e.body) : next(e));
const owner = express.Router(); owner.use(requireAuth);
const db = (req, fn, tx) => { const { subjectType: t, subjectId: id } = req.subject || {}; if (t !== 'organization' || req.actingStaff) fail(403, 'owner_only'); return withSessionContext(t, id, (c) => (tx ? txn(c, () => fn(c, id)) : fn(c, id))); }; const actor = (me) => `org:${me}`;
owner.get('/', wrap((req) => db(req, async (c, me) => ({ ...(await BD.profile(c, me)), jobs: await BD.ofOrg(c, me) }))));
owner.put('/', wrap((req) => db(req, async (c, me) => { await BD.saveProfile(c, me, req.body || {}, actor(me)); await logAccess(c, 'write', 'market.bundler', me); return { ...(await BD.profile(c, me)), jobs: await BD.ofOrg(c, me) }; }, true)));
owner.get('/jobs/:id', wrap((req) => db(req, async (c, me) => BD.view(c, await BD.ours(c, me, req.params.id), 'org'))));
owner.get('/jobs/:id/files/:file', async (req, res, next) => { try { const f = await db(req, async (c, me) => BD.fileOf(c, await BD.ours(c, me, req.params.id), req.params.file)); return S.sendFile(res, f, f.buffer); } catch (e) { return send(e, res, next); } });
owner.post('/jobs/:id/payments', wrap((req) => S.again(() => db(req, async (c, me) => { const z = await BD.ours(c, me, req.params.id); await BD.pay(c, z, 'org', req.body || {}, actor(me)); return BD.view(c, z, 'org'); }, true))));
for (const v of ['confirm', 'reject']) owner.post(`/jobs/:id/payments/:p/${v}`, wrap((req) => S.again(() => db(req, async (c, me) => { const z = await BD.ours(c, me, req.params.id); await BD.decidePay(c, z, 'org', req.params.p, v === 'confirm', req.body || {}, actor(me)); return BD.view(c, z, 'org'); }, true))));
const bad = (p) => { throw Object.assign(new Error(p.error), { status: 409, body: p }); };
for (const v of ['link', 'pick', 'issue', 'out', 'deliver', 'move', 'cancel']) {
  owner.post(`/jobs/:id/${v}`, wrap(async (req) => {
    const b = req.body || {}; if (v === 'pick') { const p = await db(req, async (c, me) => BD.tryCode(c, (await BD.ours(c, me, req.params.id)).bundle_id, b.code), true); if (p) bad(p); }
    return S.again(() => db(req, async (c, me) => { const z = await BD.ours(c, me, req.params.id); const r = await BD.byOrg(c, me, z.bundle_id, v, b, actor(me)); await logAccess(c, 'write', 'market.bundle', z.bundle_id); return { ...(await BD.view(c, z, 'org')), result: r }; }, true));
  }));
}

const guest = express.Router(); const pub = (fn) => S.again(() => withServiceRole((c) => txn(c, () => fn(c)))); guest.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const tok = (req) => str((req.body || {}).token);
guest.post('/view', wrap((req) => pub(async (c) => BD.view(c, await BD.byToken(c, tok(req)), 'work'))));
guest.post('/file', async (req, res, next) => { try { const f = await pub(async (c) => BD.fileOf(c, await BD.byToken(c, tok(req)), str((req.body || {}).file_id))); return S.sendFile(res, f, f.buffer); } catch (e) { return send(e, res, next); } });
for (const v of ['pick', 'issue', 'out', 'deliver']) {
  guest.post(`/${v}`, wrap(async (req) => {
    const b = req.body || {}; if (v === 'pick') { const p = await pub(async (c) => BD.tryCode(c, (await BD.byToken(c, tok(req))).bundle_id, b.code)); if (p) bad(p); }
    return pub(async (c) => { const z = await BD.byToken(c, tok(req)); const r = await BD.byWorker(c, z.bundle_id, v, b, { actor: `worker:${z.bundle_id}`, name: z.worker }); return { ...(await BD.view(c, z, 'work')), result: r }; });
  }));
}
module.exports = { owner, guest };
