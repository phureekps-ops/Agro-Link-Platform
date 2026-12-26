const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const R = require('../lib/ceoRecruit');
const A = require('../lib/ceoAppointment');

/**
 * คัดเลือก CEO จังหวัด ช่วง 1 (db/grant_ceo_recruitment_rc1.sql · lib/ceoRecruit.js)
 * ผู้สมัคร = เจ้าของบัญชีที่ผ่าน Academy — mount ที่ /ceo
 *   GET  /ceo/me · /ceo/options · POST /ceo/applications { round_id, province_code, kind } → 201 ใบใหม่ · 200 มีใบเปิดอยู่แล้ว
 *   GET  /ceo/applications/:id · PUT { version, data: { profile, scope, experience, plan } } · POST /:id/submit { version, ack, notice_version } · /:id/withdraw { version, reason }
 *   POST /:id/files { kind, filename, content_type, file_base64 } · /:id/files/:doc/remove · GET /:id/files/:doc · POST /:id/meeting { version, action: confirm|ask, at, note }
 * ส่วนกลาง — mount ที่ /admin/provincial (หน้าที่ members · ลงมติและตั้งระยะเก็บเฉพาะ owner)
 *   GET  /ceo-applications · /:id · /:id/files/:doc · POST /:id/{take|file|ask|invite|meeting|reopen|hold|note} { version, … } · POST /ceo-decisions/:id { version, outcome, reason, message, scope }
 *   GET|POST /ceo-rounds · PUT /ceo-rounds/:id · POST /ceo-rounds/:id/{open|close} · PUT /ceo-setting { keep_days, contact }
 */
const txn = async (c, fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
const send = (fn, code = 200) => async (req, res, next) => { try { const r = await fn(req, res); if (!res.headersSent) res.status(res.locals.code || code).json(r); } catch (err) { if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body); return next(err); } return undefined; };
const sendFile = (load) => async (req, res, next) => { try { const f = await load(req); res.set({ 'Content-Type': f.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }); res.send(f.buf); } catch (err) { if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body); return next(err); } return undefined; };

const applicant = express.Router(); applicant.use(requireAuth, (req, res, next) => (req.demoToken || req.apiCall ? res.status(403).json({ error: 'applicant_account_required' }) : next()));
const me = (req) => ({ type: req.subject.subjectType, id: req.subject.subjectId }); const own = (fn, write) => (req, res) => { const m = me(req); if (!['farmer', 'organization', 'organization_member'].includes(m.type) || !m.id) { const e = new Error('applicant_account_required'); e.status = 403; e.body = { error: 'applicant_account_required' }; throw e; } return withSessionContext(m.type, m.id, async (c) => { await R.need(c); const run = () => fn(c, m, req, res); return write ? txn(c, run) : run(); }); };
const get = (p, fn) => applicant.get(p, send(own(fn))); const post = (p, fn, code) => applicant.post(p, send(own(fn, true), code));
get('/me', (c, m) => R.mine(c, m)); get('/options', (c) => R.options(c)); get('/applications/:id', (c, m, req) => R.view(c, req.params.id, { me: m }));
post('/applications', async (c, m, req, res) => { const r = await R.create(c, m, req.body || {}); res.locals.code = r.existing ? 200 : 201; return R.view(c, r.id, { me: m }); });
applicant.put('/applications/:id', send(own((c, m, req) => R.save(c, m, req.params.id, req.body || {}), true)));
for (const [path, fn] of [['submit', R.submit], ['withdraw', R.withdraw], ['files', R.addFile], ['meeting', R.answer]]) post(`/applications/:id/${path}`, (c, m, req) => fn(c, m, req.params.id, req.body || {}));
post('/applications/:id/files/:doc/remove', (c, m, req) => R.dropFile(c, m, req.params.id, req.params.doc)); applicant.get('/applications/:id/files/:doc', sendFile(own((c, m, req) => R.readFile(c, req.params.id, req.params.doc, { me: m }))));

/** ช่วง 2 · แผน 30/60/90 วันของบัญชีนี้ นับผลใน session ส่วนกลาง (เห็นเฉพาะจำนวน) · คำสั่งแต่งตั้งเป็น PDF */
applicant.get('/plans', send(async (req) => { const m = me(req); if (!m.id) return { plans: [] }; return withSessionContext('platform', null, (c) => A.plans(c, m)); })); applicant.get('/applications/:id/order.pdf', sendFile(own((c, m, req) => A.orderPdf(c, req.params.id, m))));

const admin = express.Router(); admin.use(['/ceo-applications', '/ceo-decisions', '/ceo-orders', '/ceo-rounds', '/ceo-setting'], requireAuth, requirePlatform);
/** ผู้ทำรายการ · รหัสกลางเดิมที่ยังไม่มีผู้ดูแลรายบุคคล = เจ้าของระบบ */
const by = (req) => (req.admin ? { id: req.admin.adminId, name: req.admin.displayName || req.admin.email, email: req.admin.email, owner: (req.admin.duties || []).includes('owner'), actor: `admin:${req.admin.adminId}` } : { id: 'platform', name: 'ผู้ดูแลระบบ', email: null, owner: true, actor: 'platform' });
const hq = (fn, write) => (req) => withSessionContext('platform', null, async (c) => { await R.need(c); const run = () => fn(c, by(req), req, req.body || {}); return write ? txn(c, run) : run(); });
const admins = async (c) => (await c.query(`SELECT admin_id::text AS id, display_name AS name, email FROM authn.platform_admin WHERE active AND duties && ARRAY['owner', 'members'] ORDER BY display_name`).catch(() => ({ rows: [] }))).rows;
admin.get('/ceo-applications', send(hq(async (c, x, req) => { await logAccess(c, 'read', 'provincial.ceo_application', null); return { ...(await R.list(c, x, req.query)), ...(await R.overview(c)), me: { id: x.id, owner: x.owner }, reviewers: x.owner ? (await admins(c)).map(({ email, ...a }) => a) : [] }; }))); // eslint-disable-line no-unused-vars
admin.get('/ceo-applications/:id', send(hq(async (c, x, req) => { const r = await R.view(c, req.params.id, { x }); await logAccess(c, 'read', 'provincial.ceo_application', r.id); return r; })));
admin.get('/ceo-applications/:id/files/:doc', sendFile(hq(async (c, x, req) => { const a = await R.find(c, req.params.id); R.mineOnly(a, x); const f = await R.readFile(c, req.params.id, req.params.doc); await logAccess(c, 'read', 'provincial.ceo_app_file', req.params.doc); return f; })));
const act = (path, fn) => admin.post(path, send(hq(async (c, x, req, b) => { await fn(c, req.params.id, x, b); await logAccess(c, 'write', 'provincial.ceo_application', req.params.id); return R.view(c, req.params.id, { x }); }, true)));
act('/ceo-applications/:id/take', async (c, id, x, b) => R.take(c, id, x, b, await admins(c))); act('/ceo-applications/:id/file', R.reviewFile); act('/ceo-applications/:id/ask', R.askInfo); act('/ceo-applications/:id/invite', R.invite); act('/ceo-applications/:id/meeting', R.meetingResult); act('/ceo-applications/:id/reopen', R.reopen); act('/ceo-applications/:id/hold', R.hold); act('/ceo-applications/:id/note', R.note); act('/ceo-decisions/:id', R.decide);
// ช่วง 2 (db/grant_ceo_appointment_rc2.sql): สัญญา · คำสั่งแต่งตั้ง พัก คืน ยุติสิทธิ์ (owner) · ทบทวนแผน
act('/ceo-applications/:id/contract', A.issueContract); act('/ceo-applications/:id/review', A.review); act('/ceo-orders/:id/cancel', A.cancelOrder); act('/ceo-orders/:id/change', A.change);
/** ออกคำสั่ง หรือลองเปิดสิทธิ์อีกครั้ง → เปิดทันทีเมื่อถึงวันมีผล · เปิดไม่สำเร็จ = คำสั่งยังอยู่ และบอกว่าติดอะไร */
const order = (path, fn) => admin.post(path, send((req) => withSessionContext('platform', null, async (c) => { await R.need(c); await A.need(c); const x = by(req); await txn(c, () => fn(c, req.params.id, x, req.body || {})); await A.tryActivate(c, req.params.id, x.actor); await logAccess(c, 'write', 'provincial.ceo_appointment', req.params.id); return R.view(c, req.params.id, { x }); })));
order('/ceo-orders/:id', A.issueOrder); order('/ceo-orders/:id/retry', async (c, id, x, b) => { A.owner(x); await R.hq(c, id, x, b); });
admin.get('/ceo-applications/:id/order.pdf', sendFile(hq(async (c, x, req) => { R.mineOnly(await R.find(c, req.params.id), x); return A.orderPdf(c, req.params.id); }))); admin.get('/ceo-applications/:id/progress', send(hq(async (c, x, req) => { R.mineOnly(await R.find(c, req.params.id), x); const z = await A.byApp(c, req.params.id); return z && z.territory_id ? A.progress(c, z, true) : { now: null, reviews: [] }; })));
const change = (verb, path, fn) => admin[verb](path, send(hq(async (c, x, req, b) => { await fn(c, req.params.id, b, x, req); await logAccess(c, 'write', 'provincial.ceo_round', req.params.id || null); return R.overview(c); }, true)));
admin.get('/ceo-rounds', send(hq((c) => R.overview(c)))); change('post', '/ceo-rounds', (c, id, b, x) => R.saveRound(c, null, b, x)); change('put', '/ceo-rounds/:id', (c, id, b, x) => R.saveRound(c, id, b, x)); for (const s of ['open', 'close']) change('post', `/ceo-rounds/:id/${s}`, (c, id) => R.stepRound(c, id, s)); change('put', '/ceo-setting', (c, id, b, x) => R.saveSetting(c, b, x));
module.exports = { applicant, admin };
