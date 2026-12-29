const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const MM = require('../lib/multimodal');
const MW = require('../lib/multimodalWork');
const TK = require('../lib/multimodalTrack');
const ST = require('../lib/multimodalSettle');
const { txn } = require('../lib/logisticsCommon');

/**
 * ขนส่งหลายรูปแบบ ช่วง 1 (db/grant_multimodal_quote_mm1.sql · lib/multimodal.js)
 * สมาชิก (บัญชีเกษตรกรหรือบัญชีองค์กร) — mount ที่ /api/v1/multimodal · คำสั่งสร้าง ส่งขอราคา เสนอราคา และเลือก ต้องส่งหัวข้อ Idempotency-Key
 *   GET  /status · /options
 *   ผู้ขอราคา: GET|POST /shipments · GET|PUT /shipments/:id · GET /shipments/:id/forwarders · POST /shipments/:id/rfqs { version, expires_at, org_ids? } · /extend { expires_at } · /reopen { version } · /cancel { reason }
 *              GET /shipments/:id/compare?currency= · POST /quotes/:id/accept { revision } · POST /shipments/:id/documents { kind, access, filename, content_type, file_base64 } · GET /shipments/:id/documents/:doc · POST …/remove
 *   Forwarder: GET|PUT /forwarder · POST /forwarder/files · /forwarder/files/:doc/remove · GET /forwarder/files/:doc · POST /forwarder/submit
 *              GET /rfqs · /rfqs/:id · POST /rfqs/:id/quotes · /rfqs/:id/decline { reason } · /quotes/:id/withdraw { reason }
 *   ช่วง 2 (db/grant_multimodal_work_mm2.sql · lib/multimodalWork.js) ผู้ว่าจ้างและ Forwarder ที่ถูกเลือก: GET /shipments/:id/work
 *              POST /shipments/:id/bookings (Idempotency-Key) · /rebook · /legs แผนแรก · /changes { kind: route|price|cancel } · /customs · /received · /files · /containers · /changes/:id/decision { action }
 *              POST /legs/:id/status · /legs/:id/time · /legs/:id/assign (Idempotency-Key) เรียกรถจากระบบเดิม · /containers/:id/move · /containers/:id/due
 *   ช่วง 3 (db/grant_multimodal_close_mm3.sql · lib/multimodalTrack.js lib/multimodalSettle.js): GET|POST /shipments/:id/tracking · POST /shipments/:id/temps · /payments · /claims (Idempotency-Key) · /close
 *              POST /payments/:id/decision · /claims/:id/answer · /tracking/csv { source, csv, commit } · GET /fees · POST /fees/:id/report · ระบบของ Forwarder ส่งเหตุการณ์ที่ POST /api/v1/logistics/multimodal/tracking
 * ส่วนกลาง (หน้าที่ขนส่ง) — mount ที่ /admin/multimodal
 *   GET / · PUT /setting · POST /lanes · PUT /lanes/:id · GET /accounts?q= · POST /access · POST /rates · GET /forwarders/:org · POST /forwarders/:org/decision · GET /forwarders/:org/files/:doc
 */
const send = (fn, code = 200) => async (req, res, next) => { try { const r = await fn(req, res); if (!res.headersSent) res.status(res.locals.code || code).json(r); } catch (err) { if (err && err.body && Number.isInteger(err.status)) { res.status(err.status).json(err.body); return; } next(err); } };
const file = (load) => async (req, res, next) => { try { const f = await load(req); res.set({ 'Content-Type': f.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }); res.send(f.buf); } catch (err) { if (err && err.body && Number.isInteger(err.status)) { res.status(err.status).json(err.body); return; } next(err); } };

const member = express.Router();
member.use(requireAuth, (req, res, next) => (['farmer', 'organization'].includes(req.subject.subjectType) && req.subject.subjectId && !req.demoToken && !req.apiCall && !req.actingStaff ? next() : res.status(403).json({ error: 'owner_account_required' })));
const db = (fn, { write = false, open = false } = {}) => (req, res) => { const me = { type: req.subject.subjectType, id: req.subject.subjectId, actor: `${req.subject.subjectType}:${req.subject.subjectId}` }; return withSessionContext(me.type, me.id, async (c) => { if (!open) await MM.need(c); const run = () => fn(c, me, req, res); return write ? txn(c, run) : run(); }); };
const get = (p, fn, opt) => member.get(p, send(db(fn, opt))); const post = (p, fn, code) => member.post(p, send(db(fn, { write: true }), code)); const key = (req) => req.get('idempotency-key');
/** สร้างใหม่ = 201 · คีย์เดิมส่งซ้ำ = 200 พร้อมรายการเดิม */
const made = (res, r) => { res.locals.code = r.again ? 200 : 201; const { again: _a, ...x } = r; return x; };
get('/status', (c, me) => MM.status(c, me), { open: true }); get('/options', (c) => MM.options(c));
get('/shipments', async (c, me) => ({ shipments: await MM.list(c, me) })); get('/shipments/:id', (c, me, req) => MM.view(c, me, req.params.id)); get('/shipments/:id/forwarders', async (c, me, req) => ({ forwarders: await MM.eligible(c, await MM.mine(c, me, req.params.id)) })); get('/shipments/:id/compare', (c, me, req) => MM.compare(c, me, req.params.id, req.query.currency));
post('/shipments', async (c, me, req, res) => made(res, await MM.create(c, me, key(req), req.body || {}))); member.put('/shipments/:id', send(db((c, me, req) => MM.save(c, me, req.params.id, req.body || {}), { write: true })));
for (const [p, fn] of [['extend', MM.extend], ['reopen', MM.reopen], ['cancel', MM.cancel]]) post(`/shipments/:id/${p}`, (c, me, req) => fn(c, me, req.params.id, req.body || {})); post('/shipments/:id/rfqs', (c, me, req) => MM.ask(c, me, req.params.id, key(req), req.body || {}));
post('/shipments/:id/documents', (c, me, req) => MM.addFile(c, me, req.params.id, req.body || {}), 201); post('/shipments/:id/documents/:doc/remove', (c, me, req) => MM.dropFile(c, me, req.params.id, req.params.doc));
member.get('/shipments/:id/documents/:doc', file(db(async (c, me, req) => { const f = await MM.readFile(c, me, req.params.id, req.params.doc); await logAccess(c, 'read', 'multimodal.shipment_file', req.params.doc); return f; })));
post('/quotes/:id/accept', (c, me, req, res) => MM.choose(c, me, req.params.id, key(req), req.body || {}).then((r) => { made(res, r); res.locals.code = 200; const { again: _a, ...x } = r; return x; }));
const org = (fn) => (c, me, req, res) => { if (me.type !== 'organization') { const e = new Error('organization_required'); e.status = 403; e.body = { error: 'organization_required' }; throw e; } return fn(c, me, req, res); };
get('/forwarder', org((c, me) => MM.forwarder(c, me))); member.put('/forwarder', send(db(org((c, me, req) => MM.saveForwarder(c, me, req.body || {})), { write: true }))); post('/forwarder/submit', org((c, me) => MM.submitForwarder(c, me))); post('/forwarder/files', org((c, me, req) => MM.addForwarderFile(c, me, req.body || {})), 201); post('/forwarder/files/:doc/remove', org((c, me, req) => MM.dropForwarderFile(c, me, req.params.doc)));
member.get('/forwarder/files/:doc', file(db(org((c, me, req) => MM.readForwarderFile(c, me.id, req.params.doc)))));
get('/rfqs', org(async (c, me) => ({ rfqs: await MM.inbox(c, me) }))); get('/rfqs/:id', org((c, me, req) => MM.rfqView(c, me, req.params.id))); post('/rfqs/:id/quotes', org(async (c, me, req, res) => made(res, await MM.offer(c, me, req.params.id, key(req), req.body || {})))); post('/rfqs/:id/decline', org((c, me, req) => MM.declineRfq(c, me, req.params.id, req.body || {}))); post('/quotes/:id/withdraw', org((c, me, req) => MM.withdraw(c, me, req.params.id, req.body || {})));

// ช่วง 2
member.get('/shipments/:id/work', send(db((c, me, req) => MW.open(c, me, req.params.id), { write: true })));
post('/shipments/:id/bookings', async (c, me, req, res) => made(res, await MW.confirm(c, me, req.params.id, key(req), req.body || {}))); post('/legs/:id/assign', async (c, me, req, res) => made(res, await MW.callTruck(c, me, req.params.id, key(req), req.body || {}, req)));
for (const [p, fn] of [['rebook', MW.rebook], ['legs', MW.plan], ['changes', MW.propose], ['customs', MW.customs], ['received', MW.received], ['files', MW.addFile], ['containers', MW.saveContainer]]) post(`/shipments/:id/${p}`, (c, me, req) => fn(c, me, req.params.id, req.body || {}));
for (const [p, fn] of [['/legs/:id/status', MW.step], ['/legs/:id/time', MW.retime], ['/changes/:id/decision', MW.decide], ['/containers/:id/move', MW.moveContainer], ['/containers/:id/due', MW.setDue]]) post(p, (c, me, req) => fn(c, me, req.params.id, req.body || {}));

// ช่วง 3
for (const [p, fn] of [['tracking', TK.add], ['temps', TK.temps], ['close', ST.close]]) post(`/shipments/:id/${p}`, (c, me, req) => fn(c, me, req.params.id, req.body || {}));
get('/shipments/:id/tracking', async (c, me, req) => { const w = await MW.work(c, me, req.params.id); if (!w.plus) await TK.need(c); return { shipment_no: w.shipment_no, status: w.status, eta: w.plus.eta, last_update: w.plus.last_update, timeline: w.plus.timeline, temps: w.plus.temps, watches: w.plus.watches }; }, { write: true });
for (const [p, fn] of [['payments', ST.pay], ['claims', ST.claim]]) post(`/shipments/:id/${p}`, async (c, me, req, res) => made(res, await fn(c, me, req.params.id, key(req), req.body || {})));
post('/payments/:id/decision', (c, me, req) => ST.decidePay(c, me, req.params.id, req.body || {})); post('/claims/:id/answer', (c, me, req) => ST.answerClaim(c, me, req.params.id, req.body || {}));
post('/tracking/csv', org((c, me, req) => TK.csvEvents(c, me, req.body || {}))); get('/fees', org((c, me) => ST.myFees(c, me))); post('/fees/:id/report', org((c, me, req) => ST.reportFee(c, me, req.params.id, req.body || {})));

const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const hq = (fn, write) => (req) => withSessionContext('platform', null, async (c) => { await MM.need(c); const run = async () => { const r = await fn(c, req, req.body || {}, `admin:${(req.admin && req.admin.adminId) || 'platform'}`); await logAccess(c, write ? 'write' : 'read', 'multimodal.admin', null); return r; }; return write ? txn(c, run) : run(); });
admin.get('/', send(hq((c) => MM.overview(c)))); admin.put('/setting', send(hq((c, req, b, who) => MM.saveSetting(c, b, who), true))); admin.post('/lanes', send(hq((c, req, b, who) => MM.saveLane(c, null, b, who), true), 201)); admin.put('/lanes/:id', send(hq((c, req, b, who) => MM.saveLane(c, req.params.id, b, who), true)));
admin.get('/accounts', send(hq(async (c, req) => ({ accounts: await MM.findAccount(c, req.query.q) })))); admin.post('/access', send(hq((c, req, b, who) => MM.setAccess(c, b, who), true))); admin.post('/rates', send(hq((c, req, b, who) => MM.addRate(c, b, who), true), 201));
admin.get('/forwarders/:org', send(hq((c, req) => MM.adminForwarder(c, req.params.org)))); admin.post('/forwarders/:org/decision', send(hq((c, req, b, who) => MM.decide(c, req.params.org, b, who), true))); admin.get('/forwarders/:org/files/:doc', file(hq((c, req) => MM.readForwarderFile(c, req.params.org, req.params.doc))));
admin.post('/claims/:id/decision', send(hq((c, req, b, who) => ST.rule(c, req.params.id, b, who).then((claims) => ({ claims })), true))); admin.get('/claims/:id/files/:doc', file(hq((c, req) => ST.claimFile(c, req.params.id, req.params.doc))));
// ค่าบริการ (หน้าที่การเงิน) — mount ที่ /admin/multimodal-fees
const fees = express.Router(); fees.use(requireAuth, requirePlatform); fees.get('/', send(hq((c) => ST.feeAdmin(c)))); fees.post('/rates', send(hq((c, req, b, who) => ST.setRate(c, b, who), true), 201)); fees.post('/:id/:act', send(hq((c, req, b, who) => ST.decideFee(c, req.params.id, req.params.act, b, who), true)));
module.exports = { member, admin, fees };
