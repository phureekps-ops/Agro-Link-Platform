const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const PS = require('../lib/provincialShare');
const SP = require('../lib/sharePolicy');
const PK = require('../lib/provincialKpi');
const K = require('../lib/provincialContract');
const CEO = require('../lib/provincialCeo');
const FS = require('../lib/feeSplit');

/**
 * ส่วนกลาง: ตัวแทนจังหวัด ระยะ 1 (db/grant_provincial_agent_p1.sql) · mount ที่ /admin
 *   GET  /admin/provincial/provinces                 77 จังหวัด + ตัวแทน/สถานะเขต + จำนวนองค์กร/เกษตรกร + สถานะหน้าเว็บ
 *   GET  /admin/provincial/agents                    องค์กรตัวแทน (ผ่าน KYB + บทบาทอนุมัติ) + จังหวัดที่ถืออยู่
 *   POST /admin/provincial/territories               { province_code, agent_org_id, status: pilot|active, starts_on, ends_on?, contract_no?, note? }
 *        รัน grant_provincial_contract_ct1.sql แล้ว = ต้องมีสัญญาที่ลงนามครบก่อน และใช้วันเริ่ม วันสิ้นสุด เลขที่สัญญาจากสัญญา
 *   POST /admin/provincial/territories/:id/status    { status: active|suspended|ended|pilot, note? }
 *   GET  /admin/provincial/pages?status=pending      หน้าเว็บจังหวัดที่รอตรวจ (ร่าง + ฉบับเผยแพร่)
 *   POST /admin/provincial/pages/:province/approve · /reject { note }
 * ระยะ 2 ส่วนแบ่งรายได้ (db/grant_provincial_agent_p2.sql · lib/provincialShare.js)
 *   GET  /admin/provincial/share-rules                        อัตราที่ใช้งาน (ทั่วไป + เฉพาะตัวแทน)
 *   POST /admin/provincial/share-rules                        { revenue_type, share_percent, effective_from: YYYY-MM, agent_org_id?, note? }
 *   POST /admin/provincial/share-rules/:id/deactivate         ปิดอัตรา (อัตราทั่วไปแถวแรกปิดไม่ได้)
 * ระบบสมาชิกระดับประเทศ ช่วง 7 ส่วนแบ่งสองฝั่ง (db/grant_national_member_m7.sql · lib/sharePolicy.js)
 *   GET  /admin/provincial/share-policies                     วิธีแบ่งของแต่ละบริการ ทุกรุ่น
 *   POST /admin/provincial/share-policies                     { revenue_type, mode: payer|two_sided, buyer_portion?, cap_percent, effective_from: YYYY-MM, note? } → รุ่นใหม่
 *   POST /admin/provincial/share-policies/:id/cancel          ยกเลิกรุ่นที่ยังไม่ถูกใช้
 *   POST /admin/provincial/share-simulate                     ตัวอย่างหนึ่งรายการ + จำลองกับค่าธรรมเนียมจริงย้อนหลัง (ไม่บันทึก)
 *   POST /admin/provincial/statements/generate                { period: YYYY-MM, agent_org_id? } สร้าง/คำนวณใบร่างใหม่
 *   GET  /admin/provincial/statements?period=&status=         · GET /admin/provincial/statements/:id (สรุป + รายการ)
 *   POST /admin/provincial/statements/:id/adjust              { amount, note } ปรับยอด (ใบร่าง) · POST .../adjust/:lineId/remove
 *   POST /admin/provincial/statements/:id/approve · /paid { paid_on, bank_ref, evidence_url? } · /void { reason }
 * ระยะ 3 ส่วนที่ 2 (db/grant_provincial_agent_p4.sql · lib/provincialKpi.js)
 *   GET  /admin/provincial/kpi?period=YYYY-MM                 เทียบผล 77 จังหวัด (ผลจริง เป้า % ความสำเร็จ)
 *   PUT  /admin/provincial/targets                            { province_code, period, months?: 1–12, targets: { metric: ค่า | null } }
 *   GET  /admin/provincial/pages/:province/cover?which=draft  ภาพปกที่รอตรวจ
 * ระยะ 4 ส่วนที่ 4 (db/grant_provincial_agent_p8.sql)
 *   หลาย CEO ต่อจังหวัด (db/grant_provincial_multi_ceo_mc1.sql · lib/provincialCeo.js · lib/feeSplit.js)
 *   POST /admin/provincial/provinces/:province/multi           เปิดให้จังหวัดมี CEO ได้หลายราย (สมาชิกเดิมอยู่กับ CEO เดิม)
 *   PUT  /admin/provincial/territories/:id/scope               { scope_label?, markets[], districts[], businesses[] }
 *   GET  /admin/provincial/member-ceo?province=&state=waiting|assigned|all&territory=&q=&page=  · GET .../member-ceo/:member/history
 *   POST /admin/provincial/member-ceo                          { member_id, territory_id, note? } ยืนยันหรือย้าย · POST .../confirm-all { province_code, count }
 *   PUT  /admin/provincial/ceo-targets                         { territory_id, period, months?, targets }
 *   GET  /admin/provincial/fee-splits?period=                  ยอดแบ่งทุกส่วนของเดือน
 *   GET  /admin/provincial/pools · POST .../pools { pool, category, amount, purpose, payee } · POST .../pools/:id/approve|reject|paid
 *   POST /admin/provincial/provinces/:province/subdomain       { enabled } เปิด/ปิดโดเมนย่อย https://<ชื่อจังหวัด>.agrolinkthai.com
 */
const router = express.Router();
router.use('/provincial', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};
const NEXT = { pilot: ['active', 'suspended', 'ended'], active: ['suspended', 'ended'], suspended: ['pilot', 'active', 'ended'] };

router.get('/provincial/provinces', route((req) => db(req, async (c) => {
  const rows = (await c.query(
    `SELECT p.province_code, p.province_name_th, p.region_th, p.iso_code, p.slug,
            t.territory_id, t.status, t.contract_no, to_char(t.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(t.ends_on, 'YYYY-MM-DD') AS ends_on,
            t.agent_org_id, t.agent_name,
            (SELECT count(*)::int FROM identity.organization o WHERE o.region_code = p.iso_code AND o.org_type <> 'ProvincialAgent') AS organizations,
            (SELECT count(*)::int FROM identity.farmer f WHERE f.region_code = p.iso_code) AS farmers,
            (SELECT count(*)::int FROM provincial.referral r WHERE r.province_code = p.province_code AND t.agent_org_id IS NOT NULL AND r.agent_org_id = t.agent_org_id) AS referrals,
            pg.status AS page_status, pg.published_at
       FROM registry.province p
       LEFT JOIN LATERAL (SELECT x.*, a.org_name AS agent_name FROM provincial.territory x JOIN identity.organization a ON a.org_id = x.agent_org_id WHERE x.province_code = p.province_code AND x.status <> 'ended' ORDER BY x.created_at LIMIT 1) t ON true
       LEFT JOIN provincial.page pg ON pg.province_code = p.province_code
      ORDER BY p.region_th, p.province_name_th`,
  )).rows;
  const sub = await PV.subdomains(c); const many = await CEO.multiSet(c); const all = await CEO.ceos(c); const by = new Map(); all.forEach((t) => by.set(t.province_code, [...(by.get(t.province_code) || []), t]));
  return { multi_ready: await CEO.ready(c), provinces: rows.map((r) => ({ ...r, multi_ceo: many.has(r.province_code), ceos: by.get(r.province_code) || [], status_th: r.status ? PV.STATUS_TH[r.status] : null,
    subdomain_enabled: sub.has(r.province_code), subdomain_url: PV.subdomainUrl(r.slug) })) };
})));

router.get('/provincial/agents', route((req) => db(req, async (c) => {
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.region_code, o.kyb_status, r.status AS role_status,
            COALESCE((SELECT json_agg(json_build_object('province_code', t.province_code, 'status', t.status) ORDER BY t.province_code)
                        FROM provincial.territory t WHERE t.agent_org_id = o.org_id AND t.status <> 'ended'), '[]') AS territories
       FROM identity.organization o
       JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent'
      ORDER BY (o.kyb_status = 'Verified' AND r.status = 'Verified') DESC, o.org_name LIMIT 500`,
  )).rows;
  return { agents: rows.map((r) => ({ ...r, ready: r.kyb_status === 'Verified' && r.role_status === 'Verified' })) };
})));

router.post('/provincial/territories', route((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const p = await PV.province(c, PV.str(b.province_code));
  if (!p) fail(400, 'invalid_input', { field: 'province_code' });
  const agentId = PV.str(b.agent_org_id);
  if (!UUID_RE.test(agentId)) fail(400, 'invalid_input', { field: 'agent_org_id' });
  const status = PV.str(b.status) || 'pilot';
  if (!['pilot', 'active'].includes(status)) fail(400, 'invalid_input', { field: 'status' });
  const ok = (await c.query(
    `SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent' AND r.status = 'Verified'
      WHERE o.org_id = $1 AND o.kyb_status = 'Verified'`, [agentId],
  )).rows[0];
  if (!ok) fail(409, 'agent_not_verified');
  const many = await CEO.multi(c, p.province_code);
  if ((await c.query(`SELECT 1 FROM provincial.territory WHERE province_code = $1 AND status <> 'ended' AND (NOT $2 OR agent_org_id = $3)`, [p.province_code, many, agentId])).rows[0]) fail(409, many ? 'agent_has_province' : 'province_taken');
  const deal = await K.signedFor(c, p.province_code, agentId);
  const starts = deal ? deal.starts_on : PV.str(b.starts_on);
  if (!DATE_RE.test(starts)) fail(400, 'invalid_input', { field: 'starts_on' });
  const ends = deal ? deal.ends_on : PV.str(b.ends_on) || null;
  if (ends && (!DATE_RE.test(ends) || ends < starts)) fail(400, 'invalid_input', { field: 'ends_on' });
  const contract = deal ? deal.contract_no : PV.str(b.contract_no).slice(0, 60) || null;
  const note = PV.str(b.note).slice(0, 500) || null;
  let t;
  try {
    t = (await c.query(
      `INSERT INTO provincial.territory (province_code, agent_org_id, status, contract_no, starts_on, ends_on, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [p.province_code, agentId, status, contract, starts, ends, note, by(req)],
    )).rows[0];
  } catch (err) {
    if (err.code === '23505') fail(409, 'province_taken');
    throw err;
  }
  const scope = CEO.label((deal && deal.scope_label) || b.scope_label); if (many && scope) t = (await c.query('UPDATE provincial.territory SET scope_label = $2 WHERE territory_id = $1 RETURNING *', [t.territory_id, scope])).rows[0];
  await c.query('INSERT INTO provincial.territory_event (territory_id, status, note, actor) VALUES ($1, $2, $3, $4)', [t.territory_id, status, note || 'มอบเขต', by(req)]);
  if (deal) await K.useFor(c, deal.contract_id, t.territory_id, by(req));
  await PV.defaultInvite(c, agentId, p.province_code, by(req));
  await logAccess(c, 'write', 'provincial.territory', t.territory_id);
  return { territory: t };
})), 201));

router.post('/provincial/territories/:id/status', route((req) => db(req, (c) => txn(c, async () => {
  const id = PV.str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'territory_not_found');
  const t = (await c.query('SELECT * FROM provincial.territory WHERE territory_id = $1 FOR UPDATE', [id])).rows[0];
  if (!t) fail(404, 'territory_not_found');
  const to = PV.str(req.body && req.body.status);
  if (!(NEXT[t.status] || []).includes(to)) fail(409, 'invalid_transition', { from: t.status, to });
  const note = PV.str(req.body && req.body.note).slice(0, 500) || null; const editor = await CEO.pageEditor(c, t.province_code);
  if (to === 'ended' && !note) fail(400, 'invalid_input', { field: 'note' });
  await c.query(
    `UPDATE provincial.territory SET status = $2, ended_at = CASE WHEN $2 = 'ended' THEN now() ELSE NULL END,
            ends_on = CASE WHEN $2 = 'ended' THEN GREATEST(starts_on, LEAST(COALESCE(ends_on, (now() AT TIME ZONE 'Asia/Bangkok')::date), (now() AT TIME ZONE 'Asia/Bangkok')::date)) ELSE ends_on END,
            updated_at = now() WHERE territory_id = $1`, [id, to],
  );
  // ตัวแทนพ้นสภาพ = ลิงก์ชวนของจังหวัดนั้นปิด (การผูกสมาชิกสิ้นสุดตามข้อตัดสินใจข้อ 6)
  if (to === 'ended') {
    await c.query('UPDATE provincial.invite SET active = false WHERE agent_org_id = $1 AND province_code = $2', [t.agent_org_id, t.province_code]);
    // หน้าเว็บจังหวัดมีชื่อและช่องทางติดต่อของตัวแทนเดิม — ปิดและล้างร่าง ให้ตัวแทนรายใหม่เขียนใหม่
    if (!editor || editor.territory_id === id) await c.query(`UPDATE provincial.page SET published = NULL, draft = '{}'::jsonb, status = 'draft', submitted_at = NULL, review_note = NULL,
                    published_at = NULL, updated_at = now() WHERE province_code = $1`, [t.province_code]);
  }
  await c.query('INSERT INTO provincial.territory_event (territory_id, status, note, actor) VALUES ($1, $2, $3, $4)', [id, to, note, by(req)]);
  await logAccess(c, 'write', 'provincial.territory', id);
  return { ok: true, status: to };
}))));

router.get('/provincial/pages', route((req) => db(req, async (c) => {
  const status = PV.str(req.query.status);
  const rows = (await c.query(
    `SELECT pg.*, p.province_name_th, p.slug, a.org_name AS agent_name
       FROM provincial.page pg JOIN registry.province p ON p.province_code = pg.province_code
       LEFT JOIN LATERAL (SELECT o.org_name FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE t.province_code = pg.province_code AND t.status <> 'ended' ORDER BY t.created_at LIMIT 1) a ON true
      WHERE ($1 = '' OR pg.status = $1) ORDER BY pg.submitted_at DESC NULLS LAST, p.province_name_th`, [status],
  )).rows;
  // ระยะ 4: ชื่อสมาชิกเด่นในร่าง (เฉพาะรายที่ยังยินยอม)
  for (const r of rows) {
    const ids = (r.draft && r.draft.featured) || [];
    // eslint-disable-next-line no-await-in-loop
    r.featured_names = ids.length ? (await PV.consenting(c, (await PV.province(c, r.province_code)).iso_code, { ids })).map((x) => x.org_name) : [];
  }
  return { pages: rows };
})));

async function lockPage(c, code) {
  const p = (await c.query('SELECT * FROM provincial.page WHERE province_code = $1 FOR UPDATE', [PV.str(code)])).rows[0];
  if (!p) fail(404, 'page_not_found');
  if (p.status !== 'pending') fail(409, 'page_not_pending');
  return p;
}
router.post('/provincial/pages/:province/approve', route((req) => db(req, (c) => txn(c, async () => {
  const p = await lockPage(c, req.params.province);
  await c.query(`UPDATE provincial.page SET published = draft, status = 'published', reviewed_at = now(), reviewed_by = $2, review_note = NULL,
                  published_at = now(), updated_at = now() WHERE province_code = $1`, [p.province_code, by(req)]);
  await logAccess(c, 'write', 'provincial.page', null);
  return { ok: true, status: 'published' };
}))));
router.post('/provincial/pages/:province/reject', route((req) => db(req, (c) => txn(c, async () => {
  const note = PV.str(req.body && req.body.note);
  if (note.length < 2 || note.length > 500) fail(400, 'invalid_input', { field: 'note' });
  const p = await lockPage(c, req.params.province);
  await c.query(`UPDATE provincial.page SET status = 'rejected', reviewed_at = now(), reviewed_by = $2, review_note = $3, updated_at = now()
                  WHERE province_code = $1`, [p.province_code, by(req), note]);
  return { ok: true, status: 'rejected' };
}))));


/* ---------------- ระยะ 2: ส่วนแบ่งรายได้ ---------------- */
const AGENT_ORG = `SELECT o.org_id, o.org_name FROM identity.organization o WHERE o.org_id = $1 AND o.org_type = 'ProvincialAgent'`;
const USED_RULE = `SELECT 1 FROM provincial.statement_line l JOIN provincial.statement s ON s.statement_id = l.statement_id
                    WHERE l.rule_id = $1 AND NOT l.voided AND s.status IN ('approved', 'paid') LIMIT 1`;

router.get('/provincial/share-rules', route((req) => db(req, async (c) => {
  const rows = (await c.query(
    `SELECT r.rule_id, r.revenue_type, r.agent_org_id, o.org_name AS agent_name, r.share_percent::float AS share_percent,
            to_char(r.effective_from, 'YYYY-MM') AS effective_from, r.note, r.created_by, r.created_at,
            EXISTS (${USED_RULE.replace('$1', 'r.rule_id')}) AS in_use,
            r.effective_from = (SELECT min(x.effective_from) FROM provincial.share_rule x WHERE x.active AND x.agent_org_id IS NULL AND x.revenue_type = r.revenue_type)
              AND r.agent_org_id IS NULL AS is_base
       FROM provincial.share_rule r LEFT JOIN identity.organization o ON o.org_id = r.agent_org_id
      WHERE r.active ORDER BY (r.agent_org_id IS NOT NULL), o.org_name NULLS FIRST, r.revenue_type, r.effective_from`,
  )).rows;
  const types = (await PS.available(c)).map((k) => ({ revenue_type: k, label: PS.TYPES[k].th }));
  return { rules: rows, types, current_month: PS.bkkMonth() };
})));

router.post('/provincial/share-rules', route((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const type = PV.str(b.revenue_type);
  if (!PS.TYPE_KEYS.includes(type)) fail(400, 'invalid_input', { field: 'revenue_type' });
  const pct = Number(b.share_percent);
  if (b.share_percent === '' || b.share_percent == null || !Number.isFinite(pct) || pct < 0 || pct > 100 || Math.abs(Math.round(pct * 100) - pct * 100) > 1e-6) fail(400, 'invalid_input', { field: 'share_percent' });
  const from = PV.str(b.effective_from).slice(0, 7);
  if (!PS.PERIOD_RE.test(from)) fail(400, 'invalid_input', { field: 'effective_from' });
  const note = PV.str(b.note) || null;
  if (note && note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  let agentId = null;
  if (b.agent_org_id) {
    if (!UUID_RE.test(String(b.agent_org_id))) fail(400, 'invalid_input', { field: 'agent_org_id' });
    if (!(await c.query(AGENT_ORG, [b.agent_org_id])).rows[0]) fail(404, 'agent_not_found');
    agentId = b.agent_org_id;
  }
  const old = (await c.query(
    `SELECT rule_id, share_percent::float AS share_percent FROM provincial.share_rule
      WHERE active AND revenue_type = $1 AND agent_org_id IS NOT DISTINCT FROM $2::uuid AND effective_from = ($3 || '-01')::date FOR UPDATE`,
    [type, agentId, from],
  )).rows[0];
  if (old) {
    if (old.share_percent === pct) return { ok: true, rule_id: old.rule_id, unchanged: true };
    if ((await c.query(USED_RULE, [old.rule_id])).rows[0]) fail(409, 'rule_in_use');
    await c.query('UPDATE provincial.share_rule SET active = false WHERE rule_id = $1', [old.rule_id]);
  }
  const r = (await c.query(
    `INSERT INTO provincial.share_rule (revenue_type, agent_org_id, share_percent, effective_from, note, created_by)
     VALUES ($1, $2, $3, ($4 || '-01')::date, $5, $6) RETURNING rule_id`, [type, agentId, pct, from, note, by(req)],
  )).rows[0];
  if (old) await c.query('UPDATE provincial.share_rule SET replaced_by = $2 WHERE rule_id = $1', [old.rule_id, r.rule_id]);
  await logAccess(c, 'write', 'provincial.share_rule', r.rule_id);
  return { ok: true, rule_id: r.rule_id, replaced: old ? old.rule_id : null };
})), 201));

router.post('/provincial/share-rules/:id/deactivate', route((req) => db(req, (c) => txn(c, async () => {
  if (!UUID_RE.test(req.params.id)) fail(400, 'invalid_input', { field: 'rule_id' });
  const r = (await c.query('SELECT * FROM provincial.share_rule WHERE rule_id = $1 AND active FOR UPDATE', [req.params.id])).rows[0];
  if (!r) fail(404, 'rule_not_found');
  if (!r.agent_org_id) {
    const base = (await c.query(`SELECT min(effective_from) AS m FROM provincial.share_rule WHERE active AND agent_org_id IS NULL AND revenue_type = $1`, [r.revenue_type])).rows[0].m;
    if (+base === +r.effective_from) fail(409, 'base_rule_required');
  }
  await c.query('UPDATE provincial.share_rule SET active = false WHERE rule_id = $1', [r.rule_id]);
  await logAccess(c, 'write', 'provincial.share_rule', r.rule_id);
  return { ok: true };
}))));

/* ---------------- ช่วง 7: วิธีแบ่งสองฝั่ง + เครื่องมือจำลอง ---------------- */
router.get('/provincial/share-policies', route((req) => db(req, async (c) => {
  const legs = await SP.legsReady(c); const services = (await PS.available(c)).map((k) => ({ revenue_type: k, label: PS.TYPES[k].th, two_sided_ok: Boolean(PS.TYPES[k].parties), legs_ok: legs && Boolean(PS.TYPES[k].parties) }));
  const month = PS.bkkMonth();
  if (!(await SP.ready(c))) return { ready: false, services, policies: [], current_month: month };
  const policies = await SP.list(c);
  for (const s of services) {
    const act = policies.filter((p) => p.revenue_type === s.revenue_type && p.active);
    s.current = act.find((p) => p.effective_from <= month) || null; // เรียงเดือนล่าสุดก่อน
    s.upcoming = act.filter((p) => p.effective_from > month).pop() || null;
  }
  return { ready: true, services, policies, current_month: month, leg_default: SP.LEG_DEFAULT };
})));

router.post('/provincial/share-policies', route((req) => db(req, (c) => txn(c, async () => {
  const r = await SP.create(c, req.body || {}, { types: PS.TYPES, month: PS.bkkMonth(), by: by(req) });
  const drafts = r.unchanged ? 0 : await PS.refreshDrafts(c, r.policy.revenue_type, r.policy.effective_from, by(req));
  await logAccess(c, 'write', 'provincial.share_policy', r.policy.policy_id);
  return { ok: true, ...r, drafts_recalculated: drafts };
})), 201));

router.post('/provincial/share-policies/:id/cancel', route((req) => db(req, (c) => txn(c, async () => {
  const p = await SP.cancel(c, req.params.id, { month: PS.bkkMonth() });
  const drafts = await PS.refreshDrafts(c, p.revenue_type, p.effective_from, by(req));
  await logAccess(c, 'write', 'provincial.share_policy', p.policy_id);
  return { ok: true, drafts_recalculated: drafts };
}))));

router.post('/provincial/share-simulate', route((req) => db(req, async (c) => {
  const b = req.body || {};
  const mode = ['payer', 'legs'].includes(b.mode) ? b.mode : 'two_sided'; const legs = mode === 'legs' ? Object.fromEntries(SP.LEGS.map((k) => [`${k}_percent`, SP.pct(b[`${k}_percent`], `${k}_percent`)])) : null;
  if (legs && Object.values(legs).reduce((a, x) => a + Math.round(x * 100), 0) > 10000) fail(400, 'invalid_input', { field: 'legs_total' });
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e10) fail(400, 'invalid_input', { field: 'amount' });
  const feePct = SP.pct(b.fee_percent, 'fee_percent');
  const rate = legs ? 0 : SP.pct(b.share_percent, 'share_percent');
  const portion = mode === 'two_sided' ? SP.pct(b.buyer_portion, 'buyer_portion') : null;
  const cap = legs ? 100 : SP.pct(b.cap_percent, 'cap_percent');
  const logistics = SP.pct(b.logistics_percent == null || b.logistics_percent === '' ? 0 : b.logistics_percent, 'logistics_percent');
  const fee = Math.round(amount * feePct) / 100;
  const has = (k) => b[k] !== false; // ฝั่งนี้มีพันธมิตรดูแลหรือไม่
  const other = Math.floor(fee * logistics) / 100;
  const L = legs ? SP.splitLegs({ fee, other, pct: legs, buyerOk: has('buyer_partner'), sellerOk: has('seller_partner') }) : null;
  const example = L ? { ...L, payer: 0, agrolink: L.hq, capped: false } : SP.split({ fee, mode, rateBuyer: has('buyer_partner') ? rate : null, rateSeller: has('seller_partner') ? rate : null, ratePayer: rate, portion, cap, other });
  const out = { amount, example };
  if (b.revenue_type) {
    const type = PV.str(b.revenue_type);
    if (!PS.TYPES[type]) fail(400, 'invalid_input', { field: 'revenue_type' });
    if (mode !== 'payer' && !PS.TYPES[type].parties) fail(409, 'one_sided_service');
    const months = Number(b.months || 3);
    if (!Number.isInteger(months) || months < 1 || months > 12) fail(400, 'invalid_input', { field: 'months' });
    out.real = { revenue_type: type, label: PS.TYPES[type].th, months, ...(await PS.simulateReal(c, { type, months, mode, rate, portion, cap, legs })) };
  }
  return out;
})));

router.post('/provincial/statements/generate', route((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const period = PV.str(b.period);
  if (!PS.PERIOD_RE.test(period) || period > PS.bkkMonth()) fail(400, 'invalid_input', { field: 'period' });
  let agents;
  if (b.agent_org_id) {
    if (!UUID_RE.test(String(b.agent_org_id))) fail(400, 'invalid_input', { field: 'agent_org_id' });
    agents = (await c.query(AGENT_ORG, [b.agent_org_id])).rows;
    if (!agents.length) fail(404, 'agent_not_found');
  } else {
    agents = (await c.query(
      `SELECT DISTINCT o.org_id, o.org_name FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id
        WHERE t.starts_on < (($1 || '-01')::date + interval '1 month') ORDER BY o.org_name`, [period],
    )).rows;
  }
  await FS.sync(c); const results = [];
  for (const a of agents) {
    // eslint-disable-next-line no-await-in-loop
    const g = await PS.generate(c, a.org_id, period, by(req), { keepEmpty: Boolean(b.agent_org_id) });
    results.push({ agent_org_id: a.org_id, agent_name: a.org_name, locked: Boolean(g.locked), empty: Boolean(g.empty),
      statement_id: g.statement ? g.statement.statement_id : null, statement_no: g.statement ? g.statement.statement_no : null,
      status: g.statement ? g.statement.status : null, share_total: g.statement ? Number(g.statement.share_total) : 0, lines: g.lines || 0 });
  }
  await logAccess(c, 'write', 'provincial.statement', null);
  return { period, results };
}))));

const STMT_COLS = `s.statement_id, s.statement_no, s.agent_org_id, o.org_name AS agent_name, s.period, s.status,
  s.base_total::float AS base_total, s.share_total::float AS share_total, s.created_at, s.computed_at, s.approved_at, s.approved_by,
  to_char(s.paid_on, 'YYYY-MM-DD') AS paid_on, s.bank_ref, s.evidence_url, s.paid_recorded_at, s.void_reason, s.voided_at, s.note`;

router.get('/provincial/statements', route((req) => db(req, async (c) => {
  const where = []; const args = [];
  const period = PV.str(req.query.period); const status = PV.str(req.query.status);
  if (period) { if (!PS.PERIOD_RE.test(period)) fail(400, 'invalid_input', { field: 'period' }); args.push(period); where.push(`s.period = $${args.length}`); }
  if (status) { if (!['draft', 'approved', 'paid', 'void'].includes(status)) fail(400, 'invalid_input', { field: 'status' }); args.push(status); where.push(`s.status = $${args.length}`); }
  const rows = (await c.query(
    `SELECT ${STMT_COLS}, (SELECT count(*)::int FROM provincial.statement_line l WHERE l.statement_id = s.statement_id) AS line_count
       FROM provincial.statement s JOIN identity.organization o ON o.org_id = s.agent_org_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.period DESC, o.org_name LIMIT 300`, args,
  )).rows;
  return { statements: rows };
})));

async function loadStatement(c, id, lock = false) {
  if (!UUID_RE.test(id)) fail(400, 'invalid_input', { field: 'statement_id' });
  const s = (await c.query(`SELECT * FROM provincial.statement WHERE statement_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!s) fail(404, 'statement_not_found');
  return s;
}

router.get('/provincial/statements/:id', route((req) => db(req, async (c) => {
  await loadStatement(c, req.params.id);
  const s = (await c.query(`SELECT ${STMT_COLS} FROM provincial.statement s JOIN identity.organization o ON o.org_id = s.agent_org_id WHERE s.statement_id = $1`, [req.params.id])).rows[0];
  const two = await SP.ready(c);
  const lines = (await c.query(
    `SELECT l.line_id, l.kind, l.revenue_type, l.source_no, l.payer_org_id, l.payer_name, l.province_code, p.province_name_th, l.recognized_at,
            l.base_amount::float AS base_amount, l.share_percent::float AS share_percent, l.share_amount::float AS share_amount, l.note, l.voided, l.created_by${two ? `,
            l.side, l.capped, l.fee_amount::float AS fee_amount, (SELECT v.version_no FROM provincial.share_policy v WHERE v.policy_id = l.policy_id) AS policy_version,
            CASE WHEN l.party_type = 'farmer' THEN 'เกษตรกร' ELSE (SELECT x.org_name FROM identity.organization x WHERE x.org_id = l.party_id) END AS party_name` : ''}
       FROM provincial.statement_line l LEFT JOIN registry.province p ON p.province_code = l.province_code
      WHERE l.statement_id = $1 ORDER BY (l.kind = 'manual'), l.revenue_type, l.recognized_at, l.line_id`, [s.statement_id],
  )).rows;
  await logAccess(c, 'read', 'provincial.statement', s.statement_id);
  return { statement: s, summary: PS.summarize(lines), lines };
})));

router.post('/provincial/statements/:id/adjust', route((req) => db(req, (c) => txn(c, async () => {
  const s = await loadStatement(c, req.params.id, true);
  if (s.status !== 'draft') fail(409, 'statement_locked');
  const amount = Number(req.body && req.body.amount);
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 10000000 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) fail(400, 'invalid_input', { field: 'amount' });
  const note = PV.str(req.body && req.body.note);
  if (note.length < 2 || note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  await c.query(`INSERT INTO provincial.statement_line (statement_id, kind, share_amount, note, created_by) VALUES ($1, 'manual', $2, $3, $4)`,
    [s.statement_id, Math.round(amount * 100) / 100, note, by(req)]);
  const st = await PS.retotal(c, s.statement_id);
  await logAccess(c, 'write', 'provincial.statement', s.statement_id);
  return { ok: true, share_total: Number(st.share_total) };
})), 201));

router.post('/provincial/statements/:id/adjust/:lineId/remove', route((req) => db(req, (c) => txn(c, async () => {
  const s = await loadStatement(c, req.params.id, true);
  if (s.status !== 'draft') fail(409, 'statement_locked');
  const del = await c.query(`DELETE FROM provincial.statement_line WHERE statement_id = $1 AND line_id = $2 AND kind = 'manual'`,
    [s.statement_id, Number(req.params.lineId) || 0]);
  if (!del.rowCount) fail(404, 'line_not_found');
  const st = await PS.retotal(c, s.statement_id);
  return { ok: true, share_total: Number(st.share_total) };
}))));

router.post('/provincial/statements/:id/approve', route((req) => db(req, (c) => txn(c, async () => {
  const s = await loadStatement(c, req.params.id, true);
  if (s.status !== 'draft') fail(409, 'statement_not_draft');
  if (Number(s.share_total) < 0) fail(409, 'negative_total');
  await c.query(`UPDATE provincial.statement SET status = 'approved', approved_at = now(), approved_by = $2 WHERE statement_id = $1`, [s.statement_id, by(req)]);
  await logAccess(c, 'write', 'provincial.statement', s.statement_id);
  return { ok: true, status: 'approved' };
}))));

router.post('/provincial/statements/:id/paid', route((req) => db(req, (c) => txn(c, async () => {
  const s = await loadStatement(c, req.params.id, true);
  if (s.status !== 'approved') fail(409, 'statement_not_approved');
  if (!(Number(s.share_total) > 0)) fail(409, 'nothing_to_pay');
  const b = req.body || {};
  const paidOn = PV.str(b.paid_on);
  if (!DATE_RE.test(paidOn) || Number.isNaN(Date.parse(paidOn)) || paidOn > new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) fail(400, 'invalid_input', { field: 'paid_on' });
  const ref = PV.str(b.bank_ref);
  if (ref.length < 2 || ref.length > 120) fail(400, 'invalid_input', { field: 'bank_ref' });
  const ev = PV.str(b.evidence_url) || null;
  if (ev && (!/^https:\/\/\S+$/i.test(ev) || ev.length > 500)) fail(400, 'invalid_input', { field: 'evidence_url' });
  await c.query(`UPDATE provincial.statement SET status = 'paid', paid_on = $2, bank_ref = $3, evidence_url = $4, paid_recorded_at = now(), paid_recorded_by = $5
                  WHERE statement_id = $1`, [s.statement_id, paidOn, ref, ev, by(req)]);
  await logAccess(c, 'write', 'provincial.statement', s.statement_id);
  return { ok: true, status: 'paid' };
}))));

router.post('/provincial/statements/:id/void', route((req) => db(req, (c) => txn(c, async () => {
  const s = await loadStatement(c, req.params.id, true);
  if (!['draft', 'approved'].includes(s.status)) fail(409, 'statement_not_voidable');
  const reason = PV.str(req.body && req.body.reason);
  if (reason.length < 2 || reason.length > 300) fail(400, 'invalid_input', { field: 'reason' });
  await c.query('UPDATE provincial.statement_line SET voided = true WHERE statement_id = $1', [s.statement_id]);
  await c.query(`UPDATE provincial.statement SET status = 'void', void_reason = $2, voided_at = now() WHERE statement_id = $1`, [s.statement_id, reason]);
  await logAccess(c, 'write', 'provincial.statement', s.statement_id);
  return { ok: true, status: 'void' };
}))));


/* ---------------- ระยะ 3 ส่วนที่ 2: KPI + เป้าหมายจังหวัด ---------------- */
router.get('/provincial/kpi', route((req) => db(req, async (c) => {
  const period = PV.str(req.query.period) || PS.bkkMonth();
  if (!PK.PERIOD_RE.test(period) || period > PS.bkkMonth()) fail(400, 'invalid_input', { field: 'period' });
  return PK.comparison(c, period);
})));

router.put(['/provincial/targets', '/provincial/ceo-targets'], (req, res, next) => { req.ceoTarget = /ceo-targets$/.test(req.path); next(); }, route((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const ceo = req.ceoTarget ? (UUID_RE.test(PV.str(b.territory_id)) && (await CEO.ceos(c)).find((x) => x.shared && x.territory_id === b.territory_id)) || fail(404, 'territory_not_found') : null; // เป้าของ CEO รายเดียว
  const p = await PV.province(c, ceo ? ceo.province_code : PV.str(b.province_code));
  if (!p) fail(400, 'invalid_input', { field: 'province_code' });
  const period = PV.str(b.period);
  if (!PK.PERIOD_RE.test(period)) fail(400, 'invalid_input', { field: 'period' });
  const n = b.months === undefined ? 1 : Number(b.months);
  if (!Number.isInteger(n) || n < 1 || n > 12) fail(400, 'invalid_input', { field: 'months' });
  const t = b.targets || {};
  if (typeof t !== 'object' || Array.isArray(t)) fail(400, 'invalid_input', { field: 'targets' });
  const note = PV.str(b.note).slice(0, 300) || null;
  const set = {};
  for (const [k, v] of Object.entries(t)) {
    if (!PK.TARGET_KEYS.includes(k)) fail(400, 'invalid_input', { field: 'targets', metric: k });
    if (v === null || v === '') { set[k] = null; continue; }
    const x = Number(v);
    if (!Number.isFinite(x) || x < 0 || x > 1e12) fail(400, 'invalid_input', { field: 'targets', metric: k });
    set[k] = Math.round(x * 100) / 100;
  }
  const [y, m] = period.split('-').map(Number);
  const periods = Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
  for (const per of periods) {
    for (const [k, v] of Object.entries(set)) {
      if (ceo) {
        if (v === null) await c.query('DELETE FROM provincial.ceo_target WHERE territory_id = $1 AND period = $2 AND metric = $3', [ceo.territory_id, per, k]); // eslint-disable-line no-await-in-loop
        else await c.query('INSERT INTO provincial.ceo_target (territory_id, period, metric, target_value, note, set_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (territory_id, period, metric) DO UPDATE SET target_value = EXCLUDED.target_value, note = EXCLUDED.note, set_by = EXCLUDED.set_by, updated_at = now()', [ceo.territory_id, per, k, v, note, by(req)]); // eslint-disable-line no-await-in-loop
        continue; // eslint-disable-line no-continue
      }
      // eslint-disable-next-line no-await-in-loop
      if (v === null) await c.query('DELETE FROM provincial.target WHERE province_code = $1 AND period = $2 AND metric = $3', [p.province_code, per, k]);
      // eslint-disable-next-line no-await-in-loop
      else await c.query(
        `INSERT INTO provincial.target (province_code, period, metric, target_value, note, set_by) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (province_code, period, metric) DO UPDATE SET target_value = EXCLUDED.target_value, note = EXCLUDED.note, set_by = EXCLUDED.set_by, updated_at = now()`,
        [p.province_code, per, k, v, note, by(req)],
      );
    }
  }
  await logAccess(c, 'write', 'provincial.target', null);
  if (ceo) return { ok: true, territory_id: ceo.territory_id, periods };
  return { ok: true, province_code: p.province_code, periods, targets: (await PK.targets(c, period, [p.province_code]))[p.province_code] || {} };
}))));

router.post('/provincial/provinces/:province/subdomain', route((req) => db(req, async (c) => {
  const p = await PV.province(c, PV.str(req.params.province));
  if (!p) fail(404, 'province_not_found');
  if (typeof (req.body && req.body.enabled) !== 'boolean') fail(400, 'invalid_input', { field: 'enabled' });
  await c.query(
    `INSERT INTO provincial.subdomain (province_code, enabled, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (province_code) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [p.province_code, req.body.enabled, by(req)],
  );
  await logAccess(c, 'write', 'provincial.subdomain', null);
  return { ok: true, enabled: req.body.enabled, url: PV.subdomainUrl(p.slug) };
})));

/* ---------------- หลาย CEO ต่อจังหวัด · บันทึกการแบ่ง · กองทุน ---------------- */
router.post('/provincial/provinces/:province/multi', route((req) => db(req, (c) => txn(c, async () => {
  const p = await PV.province(c, PV.str(req.params.province)); if (!p) fail(404, 'province_not_found'); const r = await CEO.open(c, p.province_code, by(req)); await logAccess(c, 'write', 'provincial.multi_ceo', null); return { ok: true, ...r };
}))));
router.put('/provincial/territories/:id/scope', route((req) => db(req, (c) => txn(c, async () => { const r = await CEO.setScope(c, req.params.id, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.ceo_scope', req.params.id); return r; }))));
router.get('/provincial/member-ceo', route((req) => db(req, async (c) => { const r = await CEO.queue(c, req.query); await logAccess(c, 'read', 'provincial.member_ceo', null); return { ...r, ceos: (await CEO.ceos(c)).filter((t) => t.shared) }; })));
router.get('/provincial/member-ceo/:member/history', route((req) => db(req, (c) => CEO.history(c, req.params.member))));
router.post('/provincial/member-ceo', route((req) => db(req, (c) => txn(c, async () => { const r = await CEO.assign(c, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.member_ceo', req.body.member_id); return r; }))));
router.post('/provincial/member-ceo/confirm-all', route((req) => db(req, (c) => txn(c, async () => { const r = await CEO.confirmAll(c, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.member_ceo', null); return r; }))));
router.get('/provincial/fee-splits', route((req) => db(req, (c) => txn(c, async () => { await FS.need(c); await FS.sync(c); await logAccess(c, 'read', 'provincial.fee_split', null); return FS.report(c, req.query); }))));
router.get('/provincial/pools', route((req) => db(req, (c) => txn(c, async () => { await FS.need(c); await FS.sync(c); return FS.pools(c, by(req)); }))));
router.post('/provincial/pools', route((req) => db(req, (c) => txn(c, async () => { const r = await FS.askPool(c, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.pool_request', r.request_id); return FS.pools(c, by(req)); })), 201));
router.post('/provincial/pools/:id/:act', route((req) => db(req, (c) => txn(c, async () => {
  if (!['approve', 'reject', 'paid'].includes(req.params.act)) fail(404, 'not_found'); const r = await FS.actPool(c, req.params.id, req.params.act, req.body || {}, by(req)); await logAccess(c, 'write', 'provincial.pool_request', req.params.id); return r;
}))));

router.get('/provincial/pages/:province/cover', async (req, res, next) => {
  try {
    const buf = await db(req, async (c) => {
      const pg = (await c.query('SELECT draft, published FROM provincial.page WHERE province_code = $1', [PV.str(req.params.province)])).rows[0];
      const src = pg && (req.query.which === 'published' ? pg.published : pg.draft);
      return PV.sendImage(c, res, src && src.cover_file_id);
    });
    res.send(buf);
  } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
});

module.exports = router;
