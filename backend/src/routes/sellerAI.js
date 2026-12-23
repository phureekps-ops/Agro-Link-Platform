const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const AI = require('../lib/sellerAI');
const { needOwner, db } = require('../lib/marketSession');

/**
 * ผู้ช่วย AI ของผู้ขาย ช่วง 11 (grant_market_ai_mk11.sql) · ฝั่งร้าน mount ที่ /market-seller (ผ่าน marketStaff.gate แล้ว)
 *   GET /ai · POST /ai/agree { ok } (เจ้าของร้าน) · POST /ai/ask { text, thread_id?, request_id } · GET /ai/threads/:id · POST /ai/threads/:id/delete
 *   POST /ai/actions/:id/approve { hash } | reject   ทำด้วยสิทธิ์ของผู้กด ไม่ใช่สิทธิ์ของ AI
 * admin (/admin/market/ai): GET /?q= · PUT /setting · PUT /shops/:org { enabled, daily_limit } · POST /test
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const run = (req, fn, tx = true) => db(req, (c, me, x) => fn(c, me, { ...x, role: req.actingStaff ? req.actingStaff.roleCode : null }), { tx });
const status = (req) => run(req, (c, me, x) => AI.status(c, me, x), false);
router.get('/ai', wrap(status));
router.post('/ai/agree', wrap(async (req) => { needOwner(req); await run(req, (c, me, x) => AI.agree(c, me, x, (req.body || {}).ok === true)); return status(req); }));
router.post('/ai/ask', wrap(async (req) => { const id = await AI.ask((fn) => run(req, fn), req.body || {}); return { ...(id ? { thread: await run(req, (c, me, x) => AI.thread(c, me, x, id), false) } : {}), status: await status(req) }; }));
router.get('/ai/threads/:id', wrap((req) => run(req, (c, me, x) => AI.thread(c, me, x, req.params.id), false)));
router.post('/ai/threads/:id/delete', wrap(async (req) => { await run(req, (c, me, x) => AI.remove(c, me, x, req.params.id)); return status(req); }));
for (const act of ['approve', 'reject']) router.post(`/ai/actions/:id/${act}`, wrap(async (req) => { const r = await run(req, async (c, me, x) => { const v = await AI.decide(c, me, x, req.params.id, act, req.body || {}); await logAccess(c, 'write', 'market', me); return v; }); return { ...r, thread: await run(req, (c, me, x) => AI.thread(c, me, x, r.thread_id), false) }; }));

const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const view = (req) => withSessionContext('platform', req.subject.subjectId, (c) => AI.team(c, String(req.query.q || '').trim().slice(0, 80).replace(/[\\%_]/g, '\\$&'), Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000)));
const save = (fn) => wrap(async (req) => { await withSessionContext('platform', req.subject.subjectId, (c) => txn(c, async () => { await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); })); return view(req); });
admin.get('/', wrap(view));
admin.put('/setting', save((c, req, b) => AI.saveSetting(c, b, by(req))));
admin.put('/shops/:org', save((c, req, b) => AI.saveShop(c, req.params.org, b, by(req))));
admin.post('/test', wrap(() => AI.test()));
module.exports = { router, admin };
