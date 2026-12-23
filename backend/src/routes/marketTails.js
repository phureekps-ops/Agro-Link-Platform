const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap } = require('../lib/logisticsCommon');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const T = require('../lib/marketTail');
const { needOwner, db, read, write, branchOf } = require('../lib/marketSession');

/**
 * เปิดท้ายตู้ ช่วง 4 (grant_market_tail_mk4.sql) · ฝั่งร้าน mount ที่ /market-seller ต่อจาก routes/marketRounds.js (ผ่าน marketStaff.gate แล้ว)
 *   GET  /tails?state=done · /tails/jobs (งานรถตู้ที่ผูกได้) · /tails/:id · /tails/:id/files/:file
 *   POST /tails · PUT /tails/:id · POST /tails/:id/publish | remove | eta { eta, reason } | arrive { temp_c, power_ok, plug }
 *        | open { seal_found, temp_c, file_ids, lines: [{ tail_line_id, actual_qty, damaged_qty, expires_on }], note } | lines/:line/recount
 *        | temp { temp_c } | pause { reason } | resume { temp_c, note } | close { lines: [{ tail_line_id, to: stock|waste, note }] } | returned { receipt_no, file_ids }
 *   เฉพาะเจ้าของร้าน: extend { hours, reason, temp_c } · cancel { reason }
 *   admin (/admin/market/tails): GET /?state= · GET /:id  ดูอย่างเดียว
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, str, isUuid } = M;
const view = async (c, me, x, id) => T.view(c, await T.tailOf(c, me, x, id, false));
const owners = (me, req) => [{ type: 'organization', id: me }, ...(req.actingStaff ? [{ type: 'organization_member', id: req.actingStaff.memberId }] : [])];

router.get('/tails', read(async (c, me, x, req) => ({ tails: await T.list(c, me, x, str(req.query.state)) })));
router.get('/tails/jobs', read(async (c, me) => ({ jobs: await T.jobs(c, me) })));
router.get('/tails/:id', read(async (c, me, x, req) => { const v = await view(c, me, x, req.params.id); await logAccess(c, 'read', 'market.tail', v.tail_id); return v; }));
router.post('/tails', write(async (c, me, x, req, b) => view(c, me, x, await T.create(c, me, x, b, { branchOf })), 201));
router.put('/tails/:id', write(async (c, me, x, req, b) => { await T.edit(c, me, x, req.params.id, b, { branchOf }); return view(c, me, x, req.params.id); }));
const act = (path, fn, { owner = false } = {}) => router.post(`/tails/:id/${path}`, write(async (c, me, x, req, b) => { if (owner) needOwner(req); const extra = await fn(c, me, x, req.params.id, b, req); return { ...(await view(c, me, x, req.params.id)), ...(extra && typeof extra === 'object' ? extra : {}) }; }));
act('publish', (c, me, x, id) => T.publish(c, me, x, id));
act('remove', (c, me, x, id) => T.remove(c, me, x, id));
act('eta', (c, me, x, id, b) => T.setEta(c, me, x, id, b));
act('arrive', (c, me, x, id, b) => T.arrive(c, me, x, id, b));
act('open', (c, me, x, id, b, req) => T.openUp(c, me, x, id, b, owners(me, req)));
act('lines/:line/recount', (c, me, x, id, b, req) => T.recount(c, me, x, id, req.params.line, b, owners(me, req)));
act('temp', (c, me, x, id, b) => T.reading(c, me, x, id, b));
act('pause', (c, me, x, id, b) => T.pause(c, me, x, id, b));
act('resume', (c, me, x, id, b) => T.resume(c, me, x, id, b));
act('close', (c, me, x, id, b) => T.close(c, me, x, id, b));
act('returned', (c, me, x, id, b, req) => T.returned(c, me, x, id, b, owners(me, req)));
act('extend', (c, me, x, id, b) => T.extend(c, me, x, id, b), { owner: true });
act('cancel', (c, me, x, id, b) => T.cancel(c, me, x, id, b), { owner: true });
router.get('/tails/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => { await T.tailOf(c, me, x, req.params.id, false); return T.fileOf(c, req.params.id, req.params.file, ['open', 'recount', 'return']); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const team = (fn) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => fn(c, req)));
admin.get('/', team(async (c, req) => ({ tails: await T.listAll(c, str(req.query.state)) })));
admin.get('/:id', team(async (c, req) => { const t = isUuid(req.params.id) ? (await c.query(`SELECT * FROM market.tail WHERE tail_id = $1 AND status <> 'draft'`, [req.params.id])).rows[0] : null; if (!t) fail(404, 'tail_not_found'); await logAccess(c, 'read', 'market.tail', t.tail_id); return { ...(await T.view(c, t)), can: {} }; }));
module.exports = { router, admin };
