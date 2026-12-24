const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const FN = require('../lib/finance');
const FR = require('../lib/financeReports');
const LS = require('../lib/logisticsStaff');
const { fail, str, needUuid, wrap, txn } = require('../lib/logisticsCommon');

/**
 * การเงินขนส่ง (ระบบขนส่งรวม ช่วง 9 · db/grant_logistics_finance_lg9.sql) · mount ที่ /transport-finance
 *   GET  /settlements?side=payer|payee&state=open|due|overdue|held|paid|refund_due&month=   ยอดของตน + ยอดรวม · GET /settlements/:id รายการ การจ่าย เคลม หลักฐาน
 *   POST /settlements/:id/payments { amount?, txn_ref, paid_on?, method?, files? }  ผู้จ่ายแจ้ง → POST /payments/:id/confirm | /reject { reason } (ผู้รับ)
 *   POST /settlements/:id/received { amount?, txn_ref?, paid_on?, method?, files? } ผู้รับบันทึกว่าได้รับแล้ว · เลขอ้างอิงเดิม = รายการเดิม
 *   GET  /jobs/:id · POST /jobs/:id/extras { code, qty, rate, detail?, files } (ผู้ขนส่ง) · POST /extras/:id/decision { approve, amount?, note? } | { withdraw: true }
 *   POST /jobs/:id/claims { lines: [{ lot_no, kind, qty, unit_price }], reason, files? } · POST /claims/:id/respond { accept, statement?, files? } · /claims/:id/withdraw
 *   GET/POST /contracts · POST /contracts/:id/accept | reject | end · GET /partners?side=   คู่ค้าที่เคยทำงานด้วยกัน
 *   GET  /shares ส่วนแบ่งของคิว เส้นทาง และศูนย์ที่ตนดูแล · GET /reports?scope=carrier|requester|owner&by=&from=&to= · /reports.xlsx
 * ทีมงาน · mount ที่ /admin/transport-finance
 *   GET / · PUT /settings · PUT /share-rules · GET /settlements · GET /settlements/:id · POST /settlements/:id/adjust { direction, amount, reason } · POST /payouts { org_id, bank_ref }
 *   POST /requests/:id/decision { approve, note? } (ผู้อนุมัติต้องไม่ใช่ผู้เตรียม) · POST /claims/:id/decision { approve, amount?, note } · POST /jobs/:id/open { reason } · GET /reports · /reports.xlsx
 */
const router = express.Router(); const admin = express.Router();
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn); const run = (fn, code) => wrap((req) => db(req, (c) => txn(c, () => fn(req, c, meOf(req)))), code); const read = (fn) => wrap((req) => db(req, (c) => fn(req, c, meOf(req))));
const meOf = (req) => { const t = req.subject.subjectType; if (t === 'platform') return { type: t, id: null, actor: `admin:${req.subject.adminId || 'platform'}` }; if (!['organization', 'farmer'].includes(t)) fail(403, 'account_not_supported'); return { type: t, id: req.subject.subjectId, actor: t === 'farmer' ? `farmer:${req.subject.subjectId}` : LS.actor(req) }; };
const xlsx = (fn) => async (req, res, next) => { try { const r = await db(req, (c) => fn(req, c, meOf(req))); const b = FR.workbook(r); res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="transport-${r.by}-${r.from}-${r.to}.xlsx"` }); return res.send(b); } catch (e) { return e.body ? res.status(e.status).json(e.body) : next(e); } };
router.use(requireAuth);

router.get('/settlements', read(async (req, c, me) => { const q = req.query; const side = str(q.side); if (side && !['payer', 'payee'].includes(side)) fail(400, 'invalid_side'); const all = await FN.settlements(c, me, { month: str(q.month) }); const st = str(q.state); await logAccess(c, 'read', 'logistics.settlement', me.id); return { totals: FN.totals(all), settlements: all.filter((s) => (!side || s.side === side) && (!st || (st === 'open' ? s.state !== 'paid' : s.state === st))), settings: await FN.settings(c) }; }));
router.get('/settlements/:id', read(async (req, c, me) => { const s = await FN.detail(c, req.params.id, me); await logAccess(c, 'read', 'logistics.settlement', s.settlement_id); return s; }));
router.post('/settlements/:id/payments', run((req, c, me) => FN.pay(c, req.params.id, me, req.body || {}), 201));
router.post('/settlements/:id/received', run((req, c, me) => FN.pay(c, req.params.id, me, req.body || {}, { received: true }), 201));
router.post('/payments/:id/confirm', run((req, c, me) => FN.confirm(c, req.params.id, me)));
router.post('/payments/:id/reject', run((req, c, me) => FN.reject(c, req.params.id, me, req.body || {})));
router.get('/jobs/:id', read(async (req, c, me) => { const { j, role } = await FN.jobOf(c, req.params.id, me, false); const cfg = await FN.settings(c); return { job_no: j.job_no, status: j.status, role, extra_codes: FN.EXTRA, extras: await FN.extras(c, [j.job_id]), claims: await FN.claims(c, { jobIds: [j.job_id] }), claim_until: j.delivered_at ? new Date(new Date(j.delivered_at).getTime() + cfg.claim_days * 864e5) : null, lots: role === 'requester' && j.delivered_at ? await FN.claimable(c, j) : [], settlements: (await FN.settlements(c, me)).filter((s) => s.job_id === j.job_id) }; }));
router.post('/jobs/:id/extras', run((req, c, me) => FN.proposeExtra(c, req.params.id, me, req.body || {}), 201));
router.post('/extras/:id/decision', run((req, c, me) => FN.decideExtra(c, req.params.id, me, req.body || {})));
/** ค่าใช้จ่ายเพิ่มและเคลมที่ยังไม่จบ ของงานที่ตนเกี่ยวข้อง */
router.get('/pending', read(async (req, c, me) => { const ids = (await c.query(`SELECT j.job_id FROM procurement.transport_job j WHERE ${me.type === 'farmer' ? 'j.requester_farmer_id = $1' : '$1 IN (j.requester_org_id, j.carrier_org_id)'} AND (EXISTS (SELECT 1 FROM logistics.work_extra e WHERE e.job_id = j.job_id AND e.status = 'proposed') OR EXISTS (SELECT 1 FROM logistics.cargo_claim k WHERE k.job_id = j.job_id AND k.status IN ('open', 'disputed')))`, [me.id])).rows.map((r) => r.job_id); const mine = new Set((await c.query(`SELECT job_id FROM procurement.transport_job WHERE job_id = ANY($1::uuid[]) AND ${FN.requesterCol(me)} = $2`, [ids, me.id])).rows.map((r) => r.job_id)); const role = (x) => ({ ...x, role: mine.has(x.job_id) ? 'requester' : 'carrier' }); return { extras: (await FN.extras(c, ids)).filter((e) => e.status === 'proposed').map(role), claims: (await FN.claims(c, { jobIds: ids, open: true })).map(role) }; }));
router.post('/jobs/:id/claims', run((req, c, me) => FN.openClaim(c, req.params.id, me, req.body || {}), 201));
router.post('/claims/:id/respond', run((req, c, me) => FN.respondClaim(c, req.params.id, me, req.body || {})));
router.post('/claims/:id/withdraw', run((req, c, me) => FN.withdrawClaim(c, req.params.id, me)));

const orgOnly = (me) => (me.type === 'organization' ? me.id : fail(403, 'organization_required'));
router.get('/contracts', read(async (req, c, me) => ({ contracts: await FN.contracts(c, orgOnly(me)) })));
router.get('/partners', read(async (req, c, me) => { const id = orgOnly(me); const side = str(req.query.side); if (!['requester', 'carrier'].includes(side)) fail(400, 'invalid_side'); const [mine, other] = side === 'requester' ? ['requester_org_id', 'carrier_org_id'] : ['carrier_org_id', 'requester_org_id']; return { partners: (await c.query(`SELECT o.org_id, o.org_name, count(*)::int AS jobs FROM procurement.transport_job j JOIN identity.organization o ON o.org_id = j.${other} WHERE j.${mine} = $1 AND j.${other} <> $1 GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 100`, [id])).rows }; }));
router.post('/contracts', run((req, c, me) => FN.proposeContract(c, me, req.body || {}), 201));
router.post('/contracts/:id/accept', run((req, c, me) => FN.answerContract(c, req.params.id, me, true)));
router.post('/contracts/:id/reject', run((req, c, me) => FN.answerContract(c, req.params.id, me, false)));
router.post('/contracts/:id/end', run((req, c, me) => FN.endContract(c, req.params.id, me)));
router.get('/shares', read(async (req, c, me) => { const l = await FN.shares(c, orgOnly(me)); const add = (s) => Math.round(l.filter((x) => x.state === s).reduce((a, x) => a + x.amount, 0) * 100) / 100; return { shares: l, totals: { waiting_fee: add('waiting_fee'), payable: Math.round((add('payable') + add('preparing')) * 100) / 100, paid: add('paid') } }; }));
const demoOf = async (c, me) => (await c.query('SELECT procurement.is_demo_org($1) AS d', [me.id])).rows[0].d;
const ownReport = async (req, c, me) => { orgOnly(me); const scope = str(req.query.scope) || 'carrier'; if (!['carrier', 'requester', 'owner'].includes(scope)) fail(400, 'invalid_scope'); return FR.report(c, { scope, org: me.id, by: str(req.query.by) || 'lane', q: req.query, demo: await demoOf(c, me) }); };
router.get('/reports', read(async (req, c, me) => FR.view(await ownReport(req, c, me))));
router.get('/reports.xlsx', xlsx(ownReport));

// ---------------------------------------------------------------- ทีมงาน
admin.use(requireAuth, requirePlatform);
const demo = (req) => str(req.query.demo) === '1';
admin.get('/', read(async (req, c, me) => {
  const d = demo(req); const all = await FN.settlements(c, me, { demo: d, limit: 2000 }); const add = (f) => Math.round(all.reduce((a, s) => a + f(s), 0) * 100) / 100; const share = (await FN.shares(c)); const due = new Map(); for (const s of share.filter((x) => x.state === 'payable')) { const o = due.get(s.org_id) || { org_id: s.org_id, org_name: s.org_name, amount: 0, jobs: 0 }; o.amount = Math.round((o.amount + s.amount) * 100) / 100; o.jobs += 1; due.set(s.org_id, o); }
  const fee = (await c.query(`SELECT COALESCE(sum(fee_amount), 0)::float8 AS total, COALESCE(sum(fee_amount) FILTER (WHERE status = 'paid'), 0)::float8 AS paid, COALESCE(sum(fee_amount) FILTER (WHERE status = 'due'), 0)::float8 AS due, COALESCE(sum(fee_amount) FILTER (WHERE status = 'reported'), 0)::float8 AS reported FROM procurement.transport_fee_charge WHERE job_id IS NOT NULL`)).rows[0];
  const waiting = (await c.query(`SELECT j.job_id, j.job_no, j.delivered_at, j.agreed_price::float8 AS amount, o.org_name AS carrier_name FROM procurement.transport_job j JOIN identity.organization o ON o.org_id = j.carrier_org_id WHERE j.status = 'delivered' AND j.delivered_at < now() - interval '1 day' AND procurement.is_demo_org(j.requester_org_id) = $1 AND NOT EXISTS (SELECT 1 FROM logistics.settlement s WHERE s.job_id = j.job_id AND s.kind = 'freight') ORDER BY j.delivered_at LIMIT 100`, [d])).rows;
  return { me: me.actor, settings: await FN.settings(c), totals: { payable: add((s) => s.payable), overdue: add((s) => (s.state === 'overdue' ? s.payable : 0)), held: add((s) => s.held), paid: add((s) => s.paid), refund_due: add((s) => s.refund_due) }, fee, waiting, claims: await FN.claims(c, { open: true, demo: d }), requests: await FN.requests(c, { demo: d }), share_rules: await FN.shareRules(c), share_due: d ? [] : [...due.values()], shares: share.slice(0, 200),
    targets: (await c.query(`SELECT 'queue' AS kind, queue_id AS id, queue_no || ' ' || name AS name FROM logistics.truck_queue WHERE status = 'active' AND owner_org_id IS NOT NULL AND NOT procurement.is_demo_org(owner_org_id) UNION ALL SELECT 'member', queue_id, 'ค่าสมาชิกรถ · ' || queue_no || ' ' || name FROM logistics.truck_queue WHERE status = 'active' AND owner_org_id IS NOT NULL AND NOT procurement.is_demo_org(owner_org_id) UNION ALL SELECT 'route', route_id, route_no || ' ' || name FROM logistics.transport_route WHERE status = 'active' AND owner_org_id IS NOT NULL AND NOT procurement.is_demo_org(owner_org_id) UNION ALL SELECT 'hub', hub_id, hub_no || ' ' || name FROM logistics.hub WHERE status = 'active' AND NOT procurement.is_demo_org(owner_org_id) ORDER BY 1, 3`)).rows };
}));
admin.put('/settings', run(async (req, c, me) => { const b = req.body || {}; const int = (k, lo, hi) => { const x = Number(b[k]); if (str(b[k]) === '' || !Number.isInteger(x) || x < lo || x > hi) fail(400, 'invalid_input', { field: k }); return x; }; await c.query('UPDATE logistics.transport_settings SET default_pay_days = $1, claim_days = $2, updated_by = $3, updated_at = now()', [int('default_pay_days', 0, 120), int('claim_days', 1, 60), me.actor]); return FN.settings(c); }));
admin.put('/share-rules', run((req, c, me) => FN.setShareRule(c, me, req.body || {})));
admin.get('/settlements', read(async (req, c, me) => ({ settlements: await FN.settlements(c, me, { state: str(req.query.state), month: str(req.query.month), demo: demo(req) }) })));
admin.get('/settlements/:id', read((req, c, me) => FN.detail(c, req.params.id, me)));
admin.post('/settlements/:id/adjust', run((req, c, me) => FN.prepareAdjustment(c, req.params.id, me, req.body || {}), 201));
admin.post('/payouts', run((req, c, me) => FN.preparePayout(c, me, req.body || {}), 201));
admin.post('/requests/:id/decision', run((req, c, me) => FN.decideRequest(c, req.params.id, me, req.body || {})));
admin.post('/claims/:id/decision', run((req, c, me) => FN.decideClaim(c, req.params.id, me, req.body || {})));
/** ผู้รับไม่กดยืนยันรับสินค้า: ทีมงานเปิดยอดให้เมื่อมีหลักฐานส่งมอบ */
admin.post('/jobs/:id/open', run(async (req, c, me) => { needUuid(req.params.id, 'job_not_found'); const why = str(req.body && req.body.reason); if (why.length < 3) fail(400, 'reason_required'); const { j } = await FN.jobOf(c, req.params.id, me); if (j.status !== 'delivered') fail(409, 'not_delivered'); if (!(await c.query(`SELECT 1 FROM logistics.work_proof WHERE work_kind = 'transport_job' AND work_id = $1 AND stage = 'delivery'`, [j.job_id])).rowCount) fail(409, 'delivery_proof_required'); await c.query('SELECT logistics.settle_sync($1, true)', [j.job_id]); await c.query('INSERT INTO procurement.transport_job_event (job_id, status, note, actor) VALUES ($1, $2, $3, $4)', [j.job_id, 'settlement_opened', why.slice(0, 300), me.actor]); return { ok: true }; }));
const allReport = (req, c) => FR.report(c, { scope: 'platform', by: str(req.query.by) || 'lane', q: req.query, demo: demo(req) });
admin.get('/reports', read(async (req, c) => FR.view(await allReport(req, c))));
admin.get('/reports.xlsx', xlsx(allReport));

module.exports = router;
module.exports.admin = admin;
