const express = require('express');
const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const DM = require('../lib/riceDemo');

/**
 * ธุรกรรมตัวอย่าง (DEMO) — ทีมงานเท่านั้น (mount /admin) · db/grant_rice_demo_r7.sql · lib/riceDemo.js
 *   GET  /admin/procurement-demo                 องค์กรตัวอย่าง (พร้อมรหัสเข้าระบบ) · ขั้นทั้งหมด · run ล่าสุด
 *   POST /admin/procurement-demo/setup           สร้างองค์กรตัวอย่าง (ครั้งแรก) + ข้อตกลงค่าธรรมเนียมของผู้ซื้อตัวอย่าง (ผ่าน API ค่าธรรมเนียม)
 *   POST /admin/procurement-demo/runs            เริ่มธุรกรรมตัวอย่างใหม่
 *   GET  /admin/procurement-demo/runs/:id
 *   POST /admin/procurement-demo/runs/:id/retry  ขั้นที่ไม่สำเร็จ → กลับมาทำขั้นเดิมต่อ (คำสั่งที่สำเร็จแล้วไม่ทำซ้ำ)
 *   POST /admin/procurement-demo/runs/:id/next   ทำขั้นถัดไป (เรียก API จริงของระบบในนามองค์กรตัวอย่าง)
 */
const admin = express.Router();
admin.use('/procurement-demo', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class HttpError extends Error { constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; } }
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const baseUrl = () => `http://127.0.0.1:${process.env.PORT || 4000}`;
const STEP_INFO = DM.STEPS.map((s, i) => ({ index: i, key: s.key, title: s.title, tcs: s.tcs }));

async function runView(c, runId) {
  const r = (await c.query('SELECT * FROM procurement.demo_run WHERE run_id = $1', [runId])).rows[0];
  if (!r) throw new HttpError(404, 'run_not_found');
  return {
    run_id: r.run_id, run_no: r.run_no, status: r.status, step: r.step, total_steps: DM.STEPS.length, error: r.error, log: r.log,
    next: r.status === 'running' && r.step < DM.STEPS.length ? STEP_INFO[r.step] : null, wait_until: r.state.wait_until || null,
    round_id: r.state.round_id || null, round_no: r.state.round_no || null, master_no: r.state.master_no || null, created_at: r.created_at, updated_at: r.updated_at,
  };
}

admin.get('/procurement-demo', wrap(async (req, res) => {
  res.json(await adb(req, async (c) => {
    const orgs = await DM.loadOrgs(c);
    const runs = (await c.query('SELECT run_id FROM procurement.demo_run ORDER BY created_at DESC LIMIT 10')).rows;
    const views = [];
    // eslint-disable-next-line no-await-in-loop
    for (const r of runs) views.push(await runView(c, r.run_id));
    return {
      ready: orgs.every((o) => o.org_id), missing_sql: await DM.missingSql(c), steps: STEP_INFO, runs: views,
      orgs: orgs.map((o) => ({ key: o.key, name: o.org_name || o.name, role: o.role, org_id: o.org_id, login_code: o.login_code || null })),
    };
  }));
}));

admin.post('/procurement-demo/setup', wrap(async (req, res) => {
  const orgs = await adb(req, async (c) => {
    await c.query('BEGIN');
    try { const o = await DM.ensureOrgs(c); await logAccess(c, 'write', 'procurement.demo_organization', null); await c.query('COMMIT'); return o; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  });
  // ข้อตกลงค่าธรรมเนียมของผู้ซื้อตัวอย่าง (ตั้งผ่าน API ค่าธรรมเนียมตามปกติ — ไม่ใส่อัตราไว้ในโค้ดคำนวณ)
  const api = DM.apiClient({ base: baseUrl(), adminAuth: req.get('authorization') });
  const ags = await api.call('admin', 'GET', '/admin/procurement-fees/agreements');
  let agreement = ags.find((g) => g.buyer_org_id === orgs.buyer.org_id && g.active);
  if (!agreement) {
    agreement = await api.call('admin', 'POST', '/admin/procurement-fees/agreements', {
      name: '[DEMO] ผู้ซื้อตัวอย่างจ่าย 0.25% ของมูลค่าที่รับจริง', buyer_org_id: orgs.buyer.org_id, fee_type: 'percent', rate: 0.25, payer: 'buyer', valid_from: DM.bkkDay(-1),
    }, { expect: 201 });
  }
  res.status(201).json({ ok: true, orgs: Object.values(orgs).map((o) => ({ key: o.key, name: o.org_name, org_id: o.org_id })), agreement_id: agreement.agreement_id });
}));

admin.post('/procurement-demo/runs', wrap(async (req, res) => {
  res.status(201).json(await adb(req, async (c) => {
    const orgs = await DM.loadOrgs(c);
    if (!orgs.every((o) => o.org_id)) throw new HttpError(409, 'demo_not_set_up');
    const missing = await DM.missingSql(c);
    if (missing.length) throw new HttpError(409, 'database_not_ready', { missing_sql: missing });
    const row = (await c.query(
      `INSERT INTO procurement.demo_run (run_no, started_by)
       VALUES ('DEMO-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || lpad(nextval('procurement.demo_run_seq')::text, 3, '0'), $1) RETURNING run_id`,
      [req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform'],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.demo_run', row.run_id);
    return runView(c, row.run_id);
  }));
}));

admin.get('/procurement-demo/runs/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'run_not_found');
  res.json(await adb(req, (c) => runView(c, req.params.id)));
}));

admin.post('/procurement-demo/runs/:id/retry', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'run_not_found');
  res.json(await adb(req, async (c) => {
    const missing = await DM.missingSql(c);
    if (missing.length) throw new HttpError(409, 'database_not_ready', { missing_sql: missing });
    const ok = (await c.query(
      `UPDATE procurement.demo_run SET status = 'running', error = NULL, busy_until = NULL, updated_at = now()
        WHERE run_id = $1 AND status = 'failed' RETURNING run_id`, [req.params.id],
    )).rows[0];
    const v = await runView(c, req.params.id);
    if (!ok) throw new HttpError(409, 'run_not_failed', { status: v.status });
    await logAccess(c, 'write', 'procurement.demo_run', req.params.id);
    return v;
  }));
}));

admin.post('/procurement-demo/runs/:id/next', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'run_not_found');
  // จองการทำขั้น (กันกดซ้ำพร้อมกัน) — ขั้นหนึ่งเรียก API หลายสิบครั้ง ไม่ถือ transaction ค้างไว้ระหว่างนั้น
  const claimed = await adb(req, async (c) => (await c.query(
    `UPDATE procurement.demo_run SET busy_until = now() + interval '3 minutes', updated_at = now()
      WHERE run_id = $1 AND status = 'running' AND (busy_until IS NULL OR busy_until < now()) RETURNING *`, [req.params.id],
  )).rows[0]);
  if (!claimed) {
    const v = await adb(req, (c) => runView(c, req.params.id));
    throw new HttpError(409, v.status !== 'running' ? 'run_not_running' : 'step_in_progress', { status: v.status });
  }
  const step = DM.STEPS[claimed.step];
  const st = { ...claimed.state };
  delete st.wait_until;
  const done = st.done && st.done.step === claimed.step ? st.done.calls : {};
  delete st.done;
  const lines = [];
  let outcome = null; let error = null;
  try {
    const orgs = Object.fromEntries((await adb(req, (c) => DM.loadOrgs(c))).map((o) => [o.key, o]));
    const api = DM.apiClient({ base: baseUrl(), adminAuth: req.get('authorization'), done });
    outcome = await step.run({ orgs, st, call: api.call, log: (t) => lines.push(t) });
  } catch (e) {
    error = `${e.message}${e.detail ? ` ${JSON.stringify(e.detail).slice(0, 400)}` : ''}`.slice(0, 2000);
  }
  const waiting = outcome && outcome.wait_until;
  if (waiting) st.wait_until = outcome.wait_until;
  if (error || waiting) st.done = { step: claimed.step, calls: done };
  const entry = { step: claimed.step, key: step.key, title: step.title, tcs: step.tcs, at: new Date().toISOString(), lines, error };
  await adb(req, async (c) => {
    const nextStep = error || waiting ? claimed.step : claimed.step + 1;
    const status = error ? 'failed' : nextStep >= DM.STEPS.length ? 'completed' : 'running';
    await c.query(
      `UPDATE procurement.demo_run SET step = $2, status = $3, state = $4, log = CASE WHEN $6 THEN log ELSE (SELECT COALESCE(jsonb_agg(x ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(log) WITH ORDINALITY AS l(x, o) WHERE (x->>'step')::int <> $8) || $5::jsonb END, error = $7, busy_until = NULL, updated_at = now()
        WHERE run_id = $1`,
      [claimed.run_id, nextStep, status, JSON.stringify(st), JSON.stringify([entry]), !!waiting, error, claimed.step],
    );
    await logAccess(c, 'write', 'procurement.demo_run', claimed.run_id);
  });
  res.json(await adb(req, (c) => runView(c, req.params.id)));
}));

module.exports = { admin };
