const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform, requireOrganizationOrStaff } = require('../middleware/auth');
const AC = require('../lib/provincialAccess');
const K = require('../lib/provincialContract');
const AP = require('../lib/ceoAppointment');

/**
 * สัญญาแต่งตั้งตัวแทนจังหวัด (db/grant_provincial_contract_ct1.sql · lib/provincialContract.js)
 * ผู้ได้รับคัดเลือก (เจ้าของบัญชี CEO จังหวัดเท่านั้น) — mount ที่ /agent
 *   GET  /agent/contracts                     สัญญาของตน (ว่าง = ยังไม่ผ่านการคัดเลือก) · GET /agent/contracts/:id ข้อความสัญญา
 *   PUT  /agent/contracts/:id/party           กรอกข้อมูลฝ่ายตน · POST /:id/files · /:id/files/:file/remove · GET /:id/files/:file
 *   POST /agent/contracts/:id/submit { code, ack } ส่งฉบับเซ็น · /:id/decline { reason? }
 * ส่วนกลาง — mount ที่ /admin
 *   GET  /admin/provincial/contract-form · PUT { body?, vals? } · POST /approve { lawyer_name, lawyer_checked_on, ack }
 *   GET  /admin/provincial/contracts · POST { province_code, agent_org_id, starts_on, target_members, target_gmv, respond_by? } = บันทึกผู้ผ่านการคัดเลือก
 *   GET  /admin/provincial/contracts/:id · /:id/files/:file · POST /:id/confirm { signed_on, ack } · /return { reason } · /cancel { reason } · /extend { respond_by }
 */
const txn = async (c, fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
const sendFile = (load) => async (req, res, next) => {
  try { const f = await load(req); res.set({ 'Content-Type': f.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }); res.send(f.buf); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body); return next(err);
  } return undefined;
};

const agent = express.Router(); agent.use('/contracts', requireAuth, requireOrganizationOrStaff);
const own = (fn, write) => (req) => AC.db(req, async (c) => { const org = await AC.agent(c, req, 'contract'); if (!(await K.isReady(c))) return fn(c, null, req); return write ? txn(c, () => fn(c, org, req)) : fn(c, org, req); });
const need = (fn) => (c, org, req) => { if (!org) AC.fail(503, 'contract_not_ready'); return fn(c, org, req); };
agent.get('/contracts', AC.route(own(async (c, org) => ({ contracts: org ? await K.list(c, { agentOrgId: org.org_id }) : [] }))));
agent.get('/contracts/:id', AC.route(own(need(async (c, org, req) => { const k = await K.view(c, await K.find(c, req.params.id, { agentOrgId: org.org_id })); await logAccess(c, 'read', 'provincial.contract', k.contract_id); return { contract: k }; }))));
agent.put('/contracts/:id/party', AC.route(own(need(async (c, org, req) => ({ contract: await K.saveParty(c, req.params.id, org, req.body || {}) })), true)));
agent.post('/contracts/:id/files', AC.route(own(need((c, org, req) => K.addFile(c, req.params.id, org, req.body || {}, req.subject)), true), 201));
agent.post('/contracts/:id/files/:file/remove', AC.route(own(need((c, org, req) => K.removeFile(c, req.params.id, org, req.params.file)), true)));
agent.get('/contracts/:id/files/:file', sendFile(own(need((c, org, req) => K.readFile(c, req.params.id, req.params.file, { agentOrgId: org.org_id })))));
agent.post('/contracts/:id/submit', AC.route(own(need(async (c, org, req) => ({ contract: await K.submit(c, req.params.id, org, req.body || {}) })), true)));
agent.post('/contracts/:id/decline', AC.route(own(need(async (c, org, req) => ({ contract: await K.decline(c, req.params.id, org, req.body || {}) })), true)));

const admin = express.Router(); admin.use(['/provincial/contracts', '/provincial/contract-form'], requireAuth, requirePlatform);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const hq = (fn, write) => (req) => withSessionContext('platform', req.subject.subjectId, async (c) => { if (!(await K.isReady(c))) { if (write !== undefined) AC.fail(503, 'contract_not_ready'); return { ready: false }; } return write ? txn(c, () => fn(c, req)) : fn(c, req); });
admin.get('/provincial/contract-form', AC.route(hq(async (c) => ({ ready: true, ...(await K.form(c)) }))));
admin.put('/provincial/contract-form', AC.route(hq((c, req) => K.saveForm(c, req.body || {}, by(req)), true)));
admin.post('/provincial/contract-form/approve', AC.route(hq((c, req) => K.approveForm(c, req.body || {}, by(req)), true)));
/** from_application = สัญญาที่มาจากใบสมัคร CEO: เปิดเขตด้วยคำสั่งแต่งตั้ง ไม่ใช่ปุ่มมอบเขต (lib/ceoAppointment.js) */
const fromApp = async (c, list) => { const ids = await AP.linkedIds(c, list.map((k) => k.contract_id)); return list.map((k) => ({ ...k, from_application: ids.has(k.contract_id) })); };
admin.get('/provincial/contracts', AC.route(hq(async (c) => ({ ready: true, form_ready: Boolean((await K.form(c)).live), contracts: await fromApp(c, await K.list(c)),
  shares_set: (await c.query('SELECT EXISTS (SELECT 1 FROM provincial.share_rule WHERE active AND share_percent > 0) AS ok')).rows[0].ok }))));
admin.post('/provincial/contracts', AC.route(hq(async (c, req) => { const k = await K.select(c, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.contract', k.contract_id); return { contract: k }; }, true), 201));
admin.get('/provincial/contracts/:id', AC.route(hq(async (c, req) => { const k = await K.view(c, await K.find(c, req.params.id), { events: true }); await logAccess(c, 'read', 'provincial.contract', k.contract_id); return { contract: (await fromApp(c, [k]))[0] }; }, false)));
admin.get('/provincial/contracts/:id/files/:file', sendFile(hq(async (c, req) => { const f = await K.readFile(c, req.params.id, req.params.file); await logAccess(c, 'read', 'provincial.contract_file', req.params.file); return f; }, false)));
for (const act of ['confirm', 'return', 'cancel', 'extend']) admin.post(`/provincial/contracts/:id/${act}`, AC.route(hq(async (c, req) => { const k = await K.admin(c, req.params.id, act, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.contract', k.contract_id); return { contract: (await fromApp(c, [k]))[0] }; }, true)));

module.exports = { agent, admin };
