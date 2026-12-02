/*
 * End-to-end: AgroLink WorkOS — real HTTP API + real PostgreSQL (grant_workos.sql) + Google จำลอง
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('WorkOS: Google login (company domain only), RBAC scopes, task → evidence → review, dependencies, KPI approval, CEO decisions, dashboards, audit', { skip: SKIP, timeout: 120000 }, async (t) => {
  const tag = crypto.randomBytes(3).toString('hex');
  const mail = (n) => `${n}.${tag}@agrolinkthai.com`;
  const CLIENT_ID = 'test-client.apps.googleusercontent.com';

  // Google token endpoint จำลอง: code → claims ของ id_token
  const codes = new Map();
  const google = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const f = new URLSearchParams(body);
      const claims = codes.get(f.get('code'));
      res.setHeader('Content-Type', 'application/json');
      if (!claims || f.get('client_secret') !== 'gsecret' || f.get('client_id') !== CLIENT_ID) { res.statusCode = 400; res.end('{"error":"invalid_grant"}'); return; }
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      res.end(JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`, access_token: 'x' }));
    });
  });
  await new Promise((r) => { google.listen(0, '127.0.0.1', r); });

  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: `wo-${crypto.randomBytes(8).toString('hex')}`,
      STORAGE_ROOT: path.join(os.tmpdir(), `wo-${port}`), WORKOS_DEV_LOGIN: '1', WORKOS_ADMIN_EMAILS: mail('admin'),
      GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'gsecret', GOOGLE_OAUTH_TOKEN_URL: `http://127.0.0.1:${google.address().port}/token`,
      AUTH_CALLBACK_BASE: base,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(() => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); google.close(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const dev = async (email, expect = 200) => call(null, 'POST', '/workos/auth/dev-login', { email }, expect);

  const T = {};
  const U = {};
  let depts;
  await t.test('only registered company accounts get in; the bootstrap admin is created on first login', async () => {
    assert.equal((await dev('someone@gmail.com', 403)).error, 'domain_not_allowed');
    assert.equal((await dev(mail('nobody'), 403)).error, 'not_registered');
    T.admin = (await dev(mail('admin'))).access_token;
    const me = await call(T.admin, 'GET', '/workos/me');
    assert.equal(me.user.is_admin, true);
    depts = Object.fromEntries(me.departments.map((d) => [d.code, d.department_id]));
    assert.deepEqual(Object.keys(depts).sort(), ['BD', 'CEO', 'COOP', 'FIN', 'PMO', 'TECH']);
    const mk = async (key, role, dept, extra = {}) => {
      U[key] = await call(T.admin, 'POST', '/workos/admin/users', { email: mail(key), display_name: `ทดสอบ ${key} ${tag}`, role, department_id: depts[dept], ...extra }, 201);
      T[key] = (await dev(mail(key))).access_token;
    };
    await mk('ceo', 'ceo', 'CEO');
    await mk('pmo', 'pmo', 'PMO');
    await mk('dir', 'director', 'COOP');
    await mk('emp', 'employee', 'COOP');
    await mk('tech', 'employee', 'TECH');
    await mk('board', 'board', 'CEO');
    await call(T.admin, 'POST', '/workos/admin/users', { email: 'x@gmail.com', display_name: 'นอกบริษัท', role: 'employee' }, 400);
    await call(T.admin, 'POST', '/workos/admin/users', { email: mail('emp'), display_name: 'ซ้ำ', role: 'employee' }, 409);
    await call(T.admin, 'PATCH', `/workos/admin/departments/${depts.COOP}`, { director_user_id: U.dir.user_id });
    await call(T.emp, 'GET', '/workos/admin/users', undefined, 403);
    await call(T.admin, 'PATCH', `/workos/admin/users/${U.board.user_id}`, { active: false });
    await call(T.board, 'GET', '/workos/me', undefined, 401); // ปิดบัญชีแล้ว token เดิมใช้ไม่ได้ทันที
    await call(T.admin, 'PATCH', `/workos/admin/users/${U.board.user_id}`, { active: true });
  });

  await t.test('Google login: code exchange, company domain (hd) enforced, nonce checked, tokens never cross with the platform', async () => {
    const RET = 'http://localhost:8765/workos/index.html';
    const flow = async (claimsFor) => {
      const st = await call(null, 'POST', '/workos/auth/google/start', { return_to: RET });
      const u = new URL(st.url);
      assert.equal(u.searchParams.get('hd'), 'agrolinkthai.com');
      assert.equal(u.searchParams.get('redirect_uri'), `${base}/workos/auth/google/callback`);
      const code = crypto.randomBytes(6).toString('hex');
      codes.set(code, claimsFor(u.searchParams.get('nonce')));
      const cb = await fetch(`${base}/workos/auth/google/callback?code=${code}&state=${encodeURIComponent(u.searchParams.get('state'))}`, { redirect: 'manual' });
      assert.equal(cb.status, 302);
      return new URLSearchParams(new URL(cb.headers.get('location')).hash.slice(1));
    };
    const now = Math.floor(Date.now() / 1000);
    const good = (nonce) => ({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: `g-${tag}`, email: mail('emp'), email_verified: true, hd: 'agrolinkthai.com', nonce, exp: now + 600, name: 'emp' });
    const h = await flow(good);
    const s = await call(null, 'POST', '/workos/auth/exchange', { code: h.get('wo_code') });
    assert.equal(s.email, mail('emp'));
    await call(null, 'POST', '/workos/auth/exchange', { code: h.get('wo_code') }, 400);
    assert.equal((await flow((n) => ({ ...good(n), hd: undefined, email: `emp.${tag}@gmail.com` }))).get('wo_error'), 'domain_not_allowed');
    assert.equal((await flow(() => good('wrong-nonce'))).get('wo_error'), 'login_failed');
    assert.equal((await flow((n) => ({ ...good(n), sub: `other-${tag}` }))).get('wo_error'), 'google_account_mismatch');
    await call(null, 'POST', '/workos/auth/google/start', { return_to: 'https://evil.example/' }, 400);
    // token แพลตฟอร์มใช้กับ WorkOS ไม่ได้ และกลับกัน
    await call(s.access_token, 'GET', '/auth/session/current', undefined, 401);
    const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
    await call(jwt.sign({ subjectType: 'platform', typ: 'access' }, 'whatever'), 'GET', '/workos/me', undefined, 401);
  });

  let project; let task; let task2;
  await t.test('director plans work in their department; other departments cannot see it; the board reads but cannot create', async () => {
    project = await call(T.dir, 'POST', '/workos/projects', { code: `PILOT-${tag}`.toUpperCase(), name: 'นำร่อง 10 สหกรณ์', department_id: depts.COOP, manager_id: U.dir.user_id, status: 'on_track', start_date: '2026-12-01', end_date: '2027-05-31' }, 201);
    await call(T.dir, 'POST', '/workos/projects', { code: `X-${tag}`.toUpperCase(), name: 'นอกฝ่าย', department_id: depts.TECH }, 403);
    const ms = await call(T.dir, 'POST', `/workos/projects/${project.project_id}/milestones`, { name: 'ติดตั้งสหกรณ์แรก', planned_date: '2026-12-15', forecast_date: '2026-12-22' }, 201);
    assert.equal(ms.status, 'planned');
    task = await call(T.dir, 'POST', '/workos/tasks', {
      title: 'ติดตั้งระบบที่สหกรณ์ A', department_id: depts.COOP, project_id: project.project_id, assignee_id: U.emp.user_id, due_date: '2026-12-20', priority: 'high',
      acceptance_criteria: 'มีรายงานการติดตั้งและรายชื่อผู้เข้าอบรม',
    }, 201);
    assert.equal(task.reviewer_id, U.dir.user_id); // ผู้ตรวจรับเริ่มต้น = ผอ.ฝ่าย
    assert.match(task.code, /^T-\d{5}$/);
    await call(T.dir, 'POST', '/workos/tasks', { title: 'ตัวเองตรวจตัวเอง', department_id: depts.COOP, assignee_id: U.emp.user_id, reviewer_id: U.emp.user_id }, 400);
    await call(T.tech, 'GET', `/workos/tasks/${task.task_id}`, undefined, 404);
    await call(T.emp, 'POST', '/workos/tasks', { title: 'งานให้คนอื่น', department_id: depts.COOP, assignee_id: U.dir.user_id }, 403);
    const own = await call(T.emp, 'POST', '/workos/tasks', { title: 'เตรียมเอกสารอบรม', department_id: depts.COOP }, 201);
    assert.equal(own.assignee_id, U.emp.user_id);
    assert.equal(own.source, 'self');
    await call(T.board, 'GET', `/workos/tasks/${task.task_id}`);
    await call(T.board, 'POST', '/workos/tasks', { title: 'งานของกรรมการ', department_id: depts.COOP }, 403);
    const list = await call(T.tech, 'GET', '/workos/tasks');
    assert.equal(list.some((x) => x.task_id === task.task_id), false);
  });

  await t.test('assignee submits only with evidence; cannot approve own work; reviewer requests changes with a reason, then approves', async () => {
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/status`, { to: 'in_progress' });
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/updates`, { note: 'ติดตั้งแล้ว 60%', progress_pct: 60, hours: 3 }, 201);
    assert.equal((await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/status`, { to: 'pending_review' }, 409)).error, 'evidence_required');
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/evidence`, { url: 'javascript:alert(1)' }, 400);
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/evidence`, { url: 'https://drive.google.com/file/d/abc/view', description: 'รายงานการติดตั้ง' }, 201);
    const pdf = Buffer.from('%PDF-1.4 workos evidence').toString('base64');
    const withFile = await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/evidence`, { file_base64: pdf, filename: 'รายชื่อผู้อบรม.pdf', content_type: 'application/pdf' }, 201);
    assert.equal(withFile.evidence_count, 2);
    const sub = await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/status`, { to: 'pending_review', note: 'ส่งตรวจ' });
    assert.equal(sub.status, 'pending_review');
    assert.equal((await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/review`, { decision: 'approve' }, 403)).error, 'cannot_review_own_task');
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/status`, { to: 'completed' }, 409);
    await call(T.dir, 'POST', `/workos/tasks/${task.task_id}/review`, { decision: 'changes' }, 409);
    await call(T.dir, 'POST', `/workos/tasks/${task.task_id}/review`, { decision: 'changes', note: 'ขอรูปถ่ายหน้างานเพิ่ม' });
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/status`, { to: 'pending_review' });
    const done = await call(T.dir, 'POST', `/workos/tasks/${task.task_id}/review`, { decision: 'approve', note: 'ครบ' });
    assert.equal(done.status, 'completed');
    assert.equal(done.progress_pct, 100);
    const detail = await call(T.emp, 'GET', `/workos/tasks/${task.task_id}`);
    assert.deepEqual(detail.updates.filter((x) => x.kind === 'review').map((x) => x.review_result), ['approved', 'changes_requested']);
    const fileEv = detail.evidence.find((e) => e.kind === 'file');
    const dl = await fetch(`${base}/workos/evidence/${fileEv.evidence_id}/file`, { headers: { Authorization: `Bearer ${T.dir}` } });
    assert.equal(dl.status, 200);
    assert.equal(Buffer.from(await dl.arrayBuffer()).toString(), '%PDF-1.4 workos evidence');
    assert.equal((await fetch(`${base}/workos/evidence/${fileEv.evidence_id}/file`, { headers: { Authorization: `Bearer ${T.tech}` } })).status, 404);
    await call(T.emp, 'POST', `/workos/tasks/${task.task_id}/evidence`, { url: 'https://drive.google.com/x' }, 409); // ปิดงานแล้ว
  });

  await t.test('dependencies block submission and cycles are refused', async () => {
    task2 = await call(T.dir, 'POST', '/workos/tasks', { title: 'อบรมสมาชิก', department_id: depts.COOP, assignee_id: U.emp.user_id, evidence_required: false, due_date: '2026-11-01' }, 201);
    const prereq = await call(T.dir, 'POST', '/workos/tasks', { title: 'จองห้องอบรม', department_id: depts.COOP, assignee_id: U.emp.user_id }, 201);
    await call(T.dir, 'POST', `/workos/tasks/${task2.task_id}/dependencies`, { depends_on_id: prereq.task_id }, 201);
    await call(T.dir, 'POST', `/workos/tasks/${prereq.task_id}/dependencies`, { depends_on_id: task2.task_id }, 409);
    await call(T.emp, 'POST', `/workos/tasks/${task2.task_id}/status`, { to: 'in_progress' });
    assert.equal((await call(T.emp, 'POST', `/workos/tasks/${task2.task_id}/status`, { to: 'pending_review' }, 409)).error, 'dependencies_open');
    const d = await call(T.dir, 'GET', `/workos/tasks/${task2.task_id}`);
    assert.equal(d.overdue, true);
    assert.equal(d.open_dependencies, 1);
    await call(T.dir, 'DELETE', `/workos/tasks/${task2.task_id}/dependencies/${prereq.task_id}`);
    await call(T.emp, 'POST', `/workos/tasks/${task2.task_id}/status`, { to: 'pending_review' });
  });

  let kpi;
  const period = '2026-12';
  await t.test('KPI: director defines, evidence before submit, PMO approves department KPIs, achievement per Spec §7', async () => {
    await call(T.emp, 'POST', '/workos/kpis', { code: `X${tag}`.toUpperCase(), name: 'KPI ของพนักงาน', unit: 'แห่ง', formula: 'นับจำนวน', department_id: depts.COOP }, 403);
    kpi = await call(T.dir, 'POST', '/workos/kpis', {
      code: `COOP-ON-${tag}`.toUpperCase(), name: 'สหกรณ์ที่ onboard ครบ checklist', level: 'department', department_id: depts.COOP, owner_id: U.emp.user_id,
      unit: 'แห่ง', direction: 'higher', formula: 'จำนวนสหกรณ์ที่ผ่าน checklist onboarding ครบ', source: 'Onboarding checklist', frequency: 'monthly',
    }, 201);
    await call(T.tech, 'GET', `/workos/kpis?period=${period}`).then((r) => assert.equal(r.kpis.some((k) => k.kpi_id === kpi.kpi_id), false));
    assert.equal((await call(T.emp, 'PUT', `/workos/kpis/${kpi.kpi_id}/results/${period}`, { target: 10, actual: 8, submit: true }, 409)).error, 'evidence_required');
    const r = await call(T.emp, 'PUT', `/workos/kpis/${kpi.kpi_id}/results/${period}`, { target: 10, actual: 8, submit: true, url: 'https://drive.google.com/onboarding-checklist' });
    assert.equal(r.status, 'submitted');
    assert.equal(Number(r.achievement), 80);
    assert.equal((await call(T.dir, 'POST', `/workos/kpis/${kpi.kpi_id}/results/${period}/review`, { decision: 'approve' }, 403)).error, 'not_approver');
    await call(T.pmo, 'POST', `/workos/kpis/${kpi.kpi_id}/results/${period}/review`, { decision: 'reject' }, 400);
    const ok = await call(T.pmo, 'POST', `/workos/kpis/${kpi.kpi_id}/results/${period}/review`, { decision: 'approve' });
    assert.equal(ok.status, 'approved');
    await call(T.emp, 'PUT', `/workos/kpis/${kpi.kpi_id}/results/${period}`, { target: 10, actual: 9 }, 409); // อนุมัติแล้วแก้เองไม่ได้
    const v = await call(T.dir, 'PATCH', `/workos/kpis/${kpi.kpi_id}`, { formula: 'จำนวนสหกรณ์ที่ผ่าน checklist ครบและเริ่มบันทึกรับซื้อ' });
    assert.equal(v.version, 2);
  });

  await t.test('decision queue: proposals from directors, decisions by the CEO only, the action becomes a directive task', async () => {
    const d = await call(T.dir, 'POST', '/workos/decisions', { title: 'อนุมัติงบเดินทางลงพื้นที่ภาคอีสาน', impact: 'ติดตั้งได้ตามแผน 3 แห่ง', due_date: '2026-12-10' }, 201);
    await call(T.emp, 'POST', '/workos/decisions', { title: 'ขอเรื่องจากพนักงาน' }, 403);
    assert.equal((await call(T.pmo, 'POST', `/workos/decisions/${d.decision_id}/decide`, { decision_note: 'ok' }, 403)).error, 'ceo_only');
    const done = await call(T.ceo, 'POST', `/workos/decisions/${d.decision_id}/decide`, { status: 'decided', decision_note: 'อนุมัติ วงเงินตามที่เสนอ', action_owner_id: U.emp.user_id, action_due: '2026-12-12' });
    assert.ok(done.task_id);
    const tk = await call(T.emp, 'GET', `/workos/tasks/${done.task_id}`);
    assert.equal(tk.source, 'directive');
    assert.equal(tk.reviewer_id, U.ceo.user_id);
    await call(T.ceo, 'POST', `/workos/decisions/${d.decision_id}/decide`, { decision_note: 'again' }, 409);
  });

  await t.test('dashboards: executive/PMO for leadership, department for its director, My Workspace for everyone', async () => {
    await call(T.dir, 'POST', '/workos/risks', { type: 'risk', title: 'สัญญาณอินเทอร์เน็ตในพื้นที่ไม่เสถียร', severity: 'critical', project_id: project.project_id, owner_id: U.emp.user_id }, 201);
    const ex = await call(T.ceo, 'GET', `/workos/dashboard/executive?period=${period}`);
    assert.ok(['no_data', 'certified'].includes(ex.cards.revenue.status));
    assert.ok(ex.cards.projects.active >= 1);
    const coop = ex.departments.find((x) => x.code === 'COOP');
    assert.ok(coop.kpis >= 1);
    assert.ok(ex.risks.some((r) => r.title.includes('อินเทอร์เน็ต')));
    await call(T.emp, 'GET', '/workos/dashboard/executive', undefined, 403);
    await call(T.dir, 'GET', '/workos/dashboard/pmo', undefined, 403);
    const pm = await call(T.pmo, 'GET', `/workos/dashboard/pmo?period=${period}`);
    const m = pm.milestones.find((x) => x.project_id === project.project_id);
    assert.equal(m.variance_days, 7);
    assert.ok(pm.attention.length >= 1);
    const dd = await call(T.dir, 'GET', `/workos/dashboard/department/${depts.COOP}?period=${period}`);
    assert.ok(dd.workload.some((w) => w.user_id === U.emp.user_id));
    await call(T.dir, 'GET', `/workos/dashboard/department/${depts.TECH}`, undefined, 403);
    await call(T.emp, 'GET', `/workos/dashboard/department/${depts.COOP}`, undefined, 403);
    const me = await call(T.emp, 'GET', `/workos/dashboard/me?period=${period}`);
    assert.ok(me.cards.assigned >= 2);
    assert.ok(me.feedback.some((f) => f.review_result === 'changes_requested'));
    assert.equal(me.kpis[0].result_status, 'approved');
    await call(T.emp, 'GET', '/workos/dashboard/me?period=2026-13', undefined, 400);
  });

  await t.test('audit trail and export', async () => {
    const a = await call(T.pmo, 'GET', `/workos/audit?entity_type=task&entity_id=${task.task_id}`);
    assert.ok(['task.create', 'task.status', 'task.review.changes_requested', 'task.review.approved', 'evidence.add'].every((x) => a.some((r) => r.action === x)));
    await call(T.emp, 'GET', '/workos/audit', undefined, 403);
    const csv = await fetch(`${base}/workos/tasks.csv`, { headers: { Authorization: `Bearer ${T.dir}` } });
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM ให้ Excel อ่านภาษาไทยถูก
    const text = bytes.toString('utf8');
    assert.match(text, /ติดตั้งระบบที่สหกรณ์ A/);
    assert.equal((await call(T.admin, 'PATCH', `/workos/admin/users/${U.ceo.user_id}`, { is_admin: false })).is_admin, false);
  });
  // =========================================================================
  // Phase 2
  // =========================================================================
  const bkk = (d) => new Date(Date.now() + 7 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);
  const kinds = async (tok) => (await call(tok, 'GET', '/workos/notifications?limit=100')).items.map((n) => n.kind);

  await t.test('notifications: events reach the right people; the hourly sweep flags due-soon/overdue once; read + email preference', async () => {
    assert.ok((await kinds(T.emp)).includes('task.assigned'));
    assert.ok((await kinds(T.emp)).includes('task.changes_requested'));
    assert.ok((await kinds(T.emp)).includes('task.approved'));
    assert.ok((await kinds(T.dir)).includes('task.review_request'));
    const ceoKinds = await kinds(T.ceo);
    assert.ok(ceoKinds.includes('decision.proposed') && ceoKinds.includes('risk.critical'));
    assert.ok((await kinds(T.pmo)).includes('kpi.submitted'));
    assert.ok(!(await kinds(T.emp)).includes('kpi.submitted')); // ไม่แจ้งผู้ที่ทำรายการเอง
    const soon = await call(T.dir, 'POST', '/workos/tasks', { title: 'ส่งรายชื่อผู้เข้าอบรม', department_id: depts.COOP, assignee_id: U.emp.user_id, due_date: bkk(1) }, 201);
    const late = await call(T.dir, 'POST', '/workos/tasks', { title: 'สรุปผลเยี่ยมสหกรณ์', department_id: depts.COOP, assignee_id: U.emp.user_id, start_date: bkk(-5), due_date: bkk(-1) }, 201);
    await call(T.emp, 'POST', '/workos/admin/notifications/run', undefined, 403);
    const run = await call(T.admin, 'POST', '/workos/admin/notifications/run');
    assert.equal(run.status, 'ran');
    const items = (await call(T.emp, 'GET', '/workos/notifications?limit=100')).items;
    assert.ok(items.some((n) => n.kind === 'task.due_soon' && n.link === `#task/${soon.task_id}`));
    assert.ok(items.some((n) => n.kind === 'task.overdue' && n.link === `#task/${late.task_id}`));
    assert.ok((await call(T.dir, 'GET', '/workos/notifications?limit=100')).items.some((n) => n.kind === 'task.overdue' && n.link === `#task/${late.task_id}`));
    const before = (await call(T.emp, 'GET', '/workos/notifications?limit=100')).items.length;
    await call(T.admin, 'POST', '/workos/admin/notifications/run');
    assert.equal((await call(T.emp, 'GET', '/workos/notifications?limit=100')).items.length, before); // ไม่แจ้งซ้ำ
    await call(T.emp, 'POST', '/workos/notifications/read', { all: true });
    assert.equal((await call(T.emp, 'GET', '/workos/notifications')).unread, 0);
    assert.equal((await call(T.emp, 'PATCH', '/workos/me/preferences', { email_notifications: false })).email_notifications, false);
    assert.equal((await call(T.emp, 'GET', '/workos/notifications')).email.enabled, false);
    await call(T.dir, 'PUT', '/workos/admin/settings', { due_soon_days: 3 }, 403);
    assert.equal((await call(T.admin, 'PUT', '/workos/admin/settings', { due_soon_days: 2 })).settings.due_soon_days, 2);
  });

  const F = {};
  // งบ/รายได้เป็นข้อมูลระดับบริษัท (ไม่มี tag) → เลือกปีที่ยังว่างในฐานข้อมูลทดสอบ เพื่อให้รันซ้ำได้
  let FY = null; let FP = null;
  async function pickYear(tok) {
    for (let i = 0; i < 40 && !FY; i += 1) {
      const y = 2030 + Math.floor(Math.random() * 70);
      const lines = await call(tok, 'GET', `/workos/finance/budgets?year=${y}`);
      const revs = await call(tok, 'GET', `/workos/finance/revenue?year=${y}`);
      if (!lines.length && !revs.length) { FY = y; FP = `${y}-06`; }
    }
    assert.ok(FY);
  }
  await t.test('finance: CEO approves budgets; expenses follow the Delegation of Authority; finance pays with a reference; nobody approves or pays their own', async () => {
    for (const [k, role] of [['fin1', 'employee'], ['fin2', 'finance']]) {
      U[k] = await call(T.admin, 'POST', '/workos/admin/users', { email: mail(k), display_name: `การเงิน ${k} ${tag}`, role, department_id: depts.FIN }, 201);
      T[k] = (await dev(mail(k))).access_token;
    }
    assert.equal((await call(T.fin1, 'GET', '/workos/me')).can.finance, true);
    await pickYear(T.ceo);
    await call(T.dir, 'PUT', '/workos/finance/approval-limits', { director: 1 }, 403);
    await call(T.ceo, 'PUT', '/workos/finance/approval-limits', { director: 50000, finance: 20000 });
    await call(T.dir, 'POST', '/workos/finance/budgets', { fiscal_year: FY, department_id: depts.COOP, cost_category: 'travel', approved_amount: 100000 }, 403);
    const bud = await call(T.fin1, 'POST', '/workos/finance/budgets', { fiscal_year: FY, department_id: depts.COOP, cost_category: 'travel', approved_amount: 100000, submit: true }, 201);
    assert.equal(bud.status, 'submitted');
    assert.equal((await call(T.fin2, 'POST', `/workos/finance/budgets/${bud.budget_id}/review`, { decision: 'approve' }, 403)).error, 'ceo_only');
    assert.equal((await call(T.ceo, 'POST', `/workos/finance/budgets/${bud.budget_id}/review`, { decision: 'approve' })).status, 'approved');
    await call(T.fin1, 'PATCH', `/workos/finance/budgets/${bud.budget_id}`, { approved_amount: 1 }, 409); // อนุมัติแล้ว → ต้องขอปรับ

    const e1 = await call(T.emp, 'POST', '/workos/finance/expenses', { title: 'ค่าเดินทางติดตั้งสหกรณ์ A', cost_category: 'travel', amount: 30000, needed_by: `${FY}-03-01`, submit: true }, 201);
    assert.equal(e1.budget_id, bud.budget_id);
    assert.equal(e1.budget_remaining, 100000);
    assert.ok((await kinds(T.dir)).includes('expense.submitted'));
    await call(T.emp, 'POST', `/workos/finance/expenses/${e1.expense_id}/review`, { decision: 'approve' }, 403);
    await call(T.tech, 'GET', `/workos/finance/expenses/${e1.expense_id}`, undefined, 404);
    assert.equal((await call(T.dir, 'POST', `/workos/finance/expenses/${e1.expense_id}/review`, { decision: 'approve' })).status, 'approved');
    await call(T.emp, 'POST', `/workos/finance/expenses/${e1.expense_id}/pay`, { transaction_ref: 'TX-1' }, 403);
    await call(T.fin1, 'POST', `/workos/finance/expenses/${e1.expense_id}/pay`, {}, 400);
    const paid = await call(T.fin1, 'POST', `/workos/finance/expenses/${e1.expense_id}/pay`, { transaction_ref: `TX-${tag}-1`, paid_on: `${FY}-03-02` });
    assert.equal(paid.status, 'paid');
    assert.ok((await kinds(T.emp)).includes('expense.paid'));
    const pdf = Buffer.from('%PDF-1.4 receipt').toString('base64');
    const ev = await call(T.emp, 'POST', `/workos/finance/expenses/${e1.expense_id}/evidence`, { file_base64: pdf, filename: 'ใบเสร็จ.pdf', content_type: 'application/pdf' }, 201);
    const fileId = ev.evidence[0].evidence_id;
    assert.equal((await fetch(`${base}/workos/evidence/${fileId}/file`, { headers: { Authorization: `Bearer ${T.fin2}` } })).status, 200);
    assert.equal((await fetch(`${base}/workos/evidence/${fileId}/file`, { headers: { Authorization: `Bearer ${T.tech}` } })).status, 404);

    const e2 = await call(T.emp, 'POST', '/workos/finance/expenses', { title: 'เช่ารถตู้ลงพื้นที่ 2 สัปดาห์', cost_category: 'travel', amount: 80000, needed_by: `${FY}-03-05`, submit: true }, 201);
    assert.equal(e2.would_exceed_budget, true); // คงเหลือ 70,000
    assert.equal((await call(T.dir, 'POST', `/workos/finance/expenses/${e2.expense_id}/review`, { decision: 'approve' }, 403)).error, 'over_approval_limit');
    const big = await call(T.ceo, 'POST', `/workos/finance/expenses/${e2.expense_id}/review`, { decision: 'approve', note: 'อนุมัติเกินงบ ใช้งบกลาง' });
    assert.equal(big.over_budget, true);
    assert.equal((await call(T.fin2, 'POST', `/workos/finance/expenses/${e2.expense_id}/pay`, { transaction_ref: `TX-${tag}-1` }, 409)).error, 'duplicate_transaction_ref');
    const e3 = await call(T.fin1, 'POST', '/workos/finance/expenses', { title: 'ค่าธรรมเนียมธนาคาร', cost_category: 'other', amount: 500, needed_by: `${FY}-03-05`, submit: true }, 201);
    assert.equal((await call(T.fin1, 'POST', `/workos/finance/expenses/${e3.expense_id}/review`, { decision: 'approve' }, 403)).error, 'cannot_approve_own_request');
    assert.equal((await call(T.fin2, 'POST', `/workos/finance/expenses/${e3.expense_id}/review`, { decision: 'approve' }, 403)).error, 'over_budget_ceo_only'); // ไม่มีงบหมวดนี้
    await call(T.fin2, 'POST', `/workos/finance/expenses/${e3.expense_id}/review`, { decision: 'reject' }, 400);
    assert.equal((await call(T.fin2, 'POST', `/workos/finance/expenses/${e3.expense_id}/review`, { decision: 'reject', note: 'ไม่มีงบหมวดนี้' })).status, 'rejected');
    F.e2 = e2;
  });

  await t.test('finance: accounting import needs a second person to certify; revenue and cash are certified before they count', async () => {
    const bad = await call(T.fin1, 'POST', '/workos/finance/imports', { csv_text: 'date,department_code,category,amount,transaction_ref\n2026-13-01,COOP,travel,100,A1\n' }, 400);
    assert.equal(bad.error, 'csv_invalid');
    assert.ok(bad.errors.some((x) => x.field === 'date'));
    await call(T.emp, 'POST', '/workos/finance/imports', { csv_text: 'x' }, 403);
    const csv = `date,department_code,category,amount,transaction_ref,description\n${FY}-04-01,COOP,travel,"1,500.50",ACC-${tag}-1,ค่าน้ำมัน\n${FY}-04-01,TECH,technology,2000,ACC-${tag}-2,ค่า cloud\n`;
    const imp = await call(T.fin1, 'POST', '/workos/finance/imports', { csv_text: csv, file_name: 'gl.csv' }, 201);
    assert.equal(imp.row_count, 2);
    assert.equal(imp.total_amount, 3500.5);
    await call(T.fin1, 'POST', '/workos/finance/imports', { csv_text: csv }, 400); // เลขอ้างอิงซ้ำ
    const s0 = await call(T.ceo, 'GET', `/workos/finance/summary?year=${FY}`);
    assert.equal((await call(T.fin1, 'POST', `/workos/finance/imports/${imp.batch_id}/review`, { decision: 'certify' }, 403)).error, 'cannot_certify_own_entry');
    await call(T.fin2, 'POST', `/workos/finance/imports/${imp.batch_id}/review`, { decision: 'certify' });
    const s1 = await call(T.ceo, 'GET', `/workos/finance/summary?year=${FY}`);
    assert.equal(Math.round((s1.totals.actual - s0.totals.actual) * 100) / 100, 3500.5);

    await call(T.fin1, 'POST', '/workos/finance/revenue', { period: FP, source: 'saas', amount: 120000 }, 201);
    await call(T.fin1, 'POST', '/workos/finance/revenue', { period: FP, source: 'saas', amount: 1 }, 409);
    await call(T.fin1, 'POST', '/workos/finance/revenue', { period: FP, source: 'saas', kind: 'adjustment', amount: -5000 }, 400);
    await call(T.fin1, 'POST', '/workos/finance/revenue', { period: FP, source: 'saas', kind: 'adjustment', amount: -5000, note: 'ลดหนี้ลูกค้า 1 ราย' }, 201);
    const rev = (await call(T.fin2, 'GET', `/workos/finance/revenue?year=${FY}`)).filter((r) => r.period === FP && r.source === 'saas');
    let ex = await call(T.ceo, 'GET', `/workos/dashboard/executive?period=${FP}`);
    const before = ex.cards.revenue.value || 0;
    for (const r of rev) await call(T.fin2, 'POST', `/workos/finance/revenue/${r.revenue_id}/review`, { decision: 'certify' });
    ex = await call(T.ceo, 'GET', `/workos/dashboard/executive?period=${FP}`);
    assert.equal(ex.cards.revenue.status, 'certified');
    assert.equal(ex.cards.revenue.value - before, 115000);
    assert.ok(ex.revenue_trend.some((r) => r.source === 'saas'));

    await call(T.fin1, 'POST', '/workos/finance/cash', { as_of: bkk(0), account: 'กสิกร 1234567890', amount: 5 }, 400);
    const cash = await call(T.fin1, 'POST', '/workos/finance/cash', { as_of: bkk(0), account: `บัญชีกระแสรายวันหลัก ${tag}`, amount: 2500000 }, 201);
    await call(T.fin1, 'POST', `/workos/finance/cash/${cash.cash_id}/review`, { decision: 'certify' }, 403);
    await call(T.ceo, 'POST', `/workos/finance/cash/${cash.cash_id}/review`, { decision: 'certify' });
    const s2 = await call(T.ceo, 'GET', `/workos/finance/summary?year=${FY}`);
    assert.ok(s2.cash.accounts.some((a) => a.account.includes(tag) && a.amount === 2500000));
    const sd = await call(T.dir, 'GET', `/workos/finance/summary?year=${FY}`);
    assert.equal(sd.scope, 'department');
    assert.equal(sd.cash, null);
    assert.ok(sd.lines.every((l) => l.department_code === 'COOP'));
    await call(T.emp, 'GET', `/workos/finance/summary?year=${FY}`, undefined, 403);
    await call(T.dir, 'GET', '/workos/finance/revenue', undefined, 403);
    const csvRes = await fetch(`${base}/workos/finance/expenses.csv?year=${FY}`, { headers: { Authorization: `Bearer ${T.fin2}` } });
    assert.match(Buffer.from(await csvRes.arrayBuffer()).toString('utf8'), /ค่าเดินทางติดตั้งสหกรณ์ A/);
  });

  await t.test('OKR: an objective rolls up approved KPI results as key results', async () => {
    const o = await call(T.dir, 'POST', '/workos/objectives', { title: 'สหกรณ์นำร่องใช้งานได้จริง', department_id: depts.COOP, period: `${period.slice(0, 4)}-Q4` }, 201);
    await call(T.emp, 'POST', '/workos/objectives', { title: 'ของพนักงาน', department_id: depts.COOP, period: '2026' }, 403);
    const withKr = await call(T.dir, 'POST', `/workos/objectives/${o.objective_id}/key-results`, { kpi_id: kpi.kpi_id }, 201);
    assert.equal(withKr.key_results.length, 1);
    assert.equal(withKr.progress, 80);
    const list = await call(T.emp, 'GET', `/workos/objectives?period=${period.slice(0, 4)}-Q4`);
    assert.ok(list.some((x) => x.objective_id === o.objective_id));
    assert.equal((await call(T.tech, 'GET', '/workos/objectives')).some((x) => x.objective_id === o.objective_id), false);
  });

  await t.test('pipeline: BD owns deals; stage gates; CEO hears about signed agreements; funnel dashboard', async () => {
    U.bd = await call(T.admin, 'POST', '/workos/admin/users', { email: mail('bd'), display_name: `ธุรกิจ ${tag}`, role: 'employee', department_id: depts.BD }, 201);
    T.bd = (await dev(mail('bd'))).access_token;
    await call(T.emp, 'POST', '/workos/deals', { name: 'x', partner_name: 'y' }, 403);
    const d = await call(T.bd, 'POST', '/workos/deals', { name: 'ใช้ระบบรับซื้อน้ำนม', partner_name: 'สหกรณ์โคนมตัวอย่าง', partner_type: 'cooperative', expected_value: 600000, revenue_source: 'saas', next_step: 'นัดประชุมกรรมการ', next_step_date: bkk(-1) }, 201);
    assert.equal(d.weighted_value, 60000);
    await call(T.emp, 'GET', `/workos/deals/${d.deal_id}`, undefined, 404);
    assert.equal((await call(T.bd, 'POST', `/workos/deals/${d.deal_id}/stage`, { to: 'agreement' }, 409)).error, 'agreement_date_required');
    await call(T.bd, 'POST', `/workos/deals/${d.deal_id}/stage`, { to: 'meeting', note: 'ประชุมครั้งแรก' });
    const signed = await call(T.bd, 'POST', `/workos/deals/${d.deal_id}/stage`, { to: 'agreement', agreement_signed_on: bkk(0) });
    assert.equal(signed.stage, 'agreement');
    assert.ok((await kinds(T.ceo)).includes('deal.agreement'));
    await call(T.bd, 'POST', `/workos/deals/${d.deal_id}/activities`, { kind: 'meeting', note: 'เตรียมอบรมเจ้าหน้าที่', next_step: 'ติดตั้งระบบ', next_step_date: bkk(7) }, 201);
    const full = await call(T.bd, 'GET', `/workos/deals/${d.deal_id}`);
    assert.equal(full.activities.length, 4);
    const pl = await call(T.ceo, 'GET', '/workos/dashboard/pipeline');
    assert.ok(pl.cards.agreements_this_year >= 1);
    assert.ok(pl.funnel.find((f) => f.stage === 'agreement').count >= 1);
    await call(T.board, 'POST', '/workos/deals', { name: 'xx', partner_name: 'yy' }, 403);
  });
  // =========================================================================
  // Phase 3
  // =========================================================================
  const raw = async (tok, p) => { const r = await fetch(base + p, { headers: { Authorization: `Bearer ${tok}` } }); return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') }; };

  await t.test('auto KPI from platform/WorkOS data: the system fills the actual and the owner cannot overwrite it', async () => {
    const cat = await call(T.emp, 'GET', '/workos/metrics/catalog');
    assert.ok(cat.metrics.some((m) => m.key === 'platform.gmv' && m.definition));
    await call(T.dir, 'POST', '/workos/kpis', { code: `BAD-${tag}`.toUpperCase(), name: 'x', department_id: depts.COOP, auto_metric: 'no.such' }, 400);
    const k = await call(T.dir, 'POST', '/workos/kpis', { code: `AUTO-${tag}`.toUpperCase(), name: 'งานเสร็จตรงเวลา ฝ่ายสหกรณ์', department_id: depts.COOP, owner_id: U.emp.user_id, auto_metric: 'workos.on_time_completion', evidence_required: false }, 201);
    assert.equal(k.unit, '%');
    assert.match(k.formula, /ตรวจรับ/);
    const cur = (await call(T.emp, 'GET', `/workos/kpis?period=${period}`)).kpis.find((x) => x.kpi_id === k.kpi_id);
    assert.equal(cur.actual_source, 'auto');
    const r = await call(T.emp, 'PUT', `/workos/kpis/${k.kpi_id}/results/${period}`, { target: 90, actual: 999, submit: true });
    assert.notEqual(Number(r.actual), 999);
    assert.equal(r.actual_source, 'auto');
    assert.ok(r.compute_detail && r.compute_detail.metric === 'workos.on_time_completion');
    const gm = await call(T.ceo, 'POST', '/workos/kpis', { code: `GMV-${tag}`.toUpperCase(), name: 'GMV แพลตฟอร์ม', level: 'company', auto_metric: 'platform.gmv' }, 201);
    const g = (await call(T.ceo, 'GET', `/workos/kpis?period=${period}`)).kpis.find((x) => x.kpi_id === gm.kpi_id);
    assert.ok(g.actual != null);
    assert.equal((await call(T.admin, 'POST', '/workos/admin/metrics/refresh')).status, 'ran');
  });

  await t.test('metric definitions are admin-only, validated, and audited', async () => {
    await call(T.ceo, 'PUT', '/workos/admin/metric-settings', { metric_gmv_flows: ['dairy_milk'] }, 403);
    await call(T.admin, 'PUT', '/workos/admin/metric-settings', { metric_gmv_flows: ['bitcoin'] }, 400);
    assert.equal((await call(T.admin, 'PUT', '/workos/admin/metric-settings', { metric_exclude_orgs: [crypto.randomUUID()] }, 400)).error, 'unknown_organization');
    const before = await call(T.admin, 'GET', '/workos/admin/metric-settings');
    const out = await call(T.admin, 'PUT', '/workos/admin/metric-settings', { metric_gmv_flows: before.config.metric_gmv_flows, weekly_brief_enabled: true });
    assert.deepEqual(out.config.metric_gmv_flows, before.config.metric_gmv_flows);
    assert.ok((await call(T.admin, 'GET', '/workos/audit?entity_type=setting&entity_id=metrics')).length >= 1);
  });

  await t.test('management brief and business analytics follow the same visibility rules', async () => {
    const b = await call(T.ceo, 'GET', `/workos/dashboard/brief?period=${period}`);
    assert.equal(b.method, 'rules');
    assert.ok(Array.isArray(b.items) && b.headline);
    assert.ok(b.items.every((x) => ['critical', 'warning', 'info', 'good'].includes(x.severity) && x.text));
    await call(T.emp, 'GET', '/workos/dashboard/brief', undefined, 403);
    await call(T.dir, 'GET', `/workos/dashboard/brief?department_id=${depts.COOP}`);
    await call(T.dir, 'GET', `/workos/dashboard/brief?department_id=${depts.TECH}`, undefined, 403);
    const a = await call(T.ceo, 'GET', `/workos/dashboard/analytics?period=${period}`);
    assert.equal(a.months.length, 12);
    assert.equal(a.series['platform.gmv'].length, 12);
    assert.equal(a.pipeline_forecast.length, 6);
    await call(T.dir, 'GET', '/workos/dashboard/analytics', undefined, 403);
    const ex = await call(T.ceo, 'GET', `/workos/dashboard/executive?period=${period}`);
    assert.equal(ex.cards.gmv.status, 'definition_default');
    assert.ok(ex.cards.coops_active.value != null);
  });

  await t.test('standard reports: PDF and Excel, scoped by role (performance data only to self, own director, CEO)', async () => {
    const opts = await call(T.emp, 'GET', '/workos/reports/options');
    assert.deepEqual(opts.types.map((x) => x.type), ['employee-performance']);
    assert.deepEqual(opts.people.map((p) => p.user_id), [U.emp.user_id]);
    const pdf = await raw(T.ceo, `/workos/reports/ceo-weekly/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
    const xl = await raw(T.ceo, `/workos/reports/ceo-weekly/xlsx`);
    assert.equal(xl.buf.subarray(0, 2).toString(), 'PK');
    assert.match(xl.type, /spreadsheetml/);
    assert.equal((await raw(T.dir, `/workos/reports/department-monthly/pdf?department_id=${depts.COOP}&period=${period}`)).status, 200);
    assert.equal((await raw(T.dir, `/workos/reports/department-monthly/pdf?department_id=${depts.TECH}&period=${period}`)).status, 403);
    assert.equal((await raw(T.dir, `/workos/reports/project-status/xlsx?project_id=${project.project_id}`)).status, 200);
    assert.equal((await raw(T.tech, `/workos/reports/project-status/pdf?project_id=${project.project_id}`)).status, 403);
    assert.equal((await raw(T.emp, `/workos/reports/employee-performance/pdf?period=${period}`)).status, 200);
    assert.equal((await raw(T.dir, `/workos/reports/employee-performance/xlsx?user_id=${U.emp.user_id}&period=${period.slice(0, 4)}-Q4`)).status, 200);
    assert.equal((await raw(T.pmo, `/workos/reports/employee-performance/pdf?user_id=${U.emp.user_id}`)).status, 403);
    assert.equal((await raw(T.tech, `/workos/reports/employee-performance/pdf?user_id=${U.emp.user_id}`)).status, 403);
    assert.equal((await raw(T.fin2, `/workos/reports/finance-monthly/pdf?period=${period}`)).status, 200);
    assert.equal((await raw(T.dir, `/workos/reports/finance-monthly/pdf?period=${period}`)).status, 403);
    assert.equal((await raw(T.ceo, `/workos/reports/nope/pdf`)).status, 404);
    assert.ok((await call(T.ceo, 'GET', '/workos/audit?entity_type=report')).some((x) => x.action === 'report.export'));
  });

  await t.test('CEO Weekly Brief e-mail: one PDF per week to the CEO', async () => {
    const N = require('../src/lib/workosNotify'); // eslint-disable-line global-require
    const P3 = require('../src/routes/workosPhase3'); // eslint-disable-line global-require
    const { withServiceRole, pool } = require('../src/db/pool'); // eslint-disable-line global-require
    const sent = [];
    N.setSender(async (m) => { sent.push(m); });
    try {
      const r = await withServiceRole((c) => P3.sendWeeklyBrief(c, { force: true }));
      assert.equal(r, 'sent');
      assert.ok(sent[0].to.includes(mail('ceo')));
      assert.equal(sent[0].attachments[0].content.subarray(0, 5).toString(), '%PDF-');
      // ไม่ถึงเวลา (ไม่ใช่วันจันทร์ 08:00) → ไม่ส่ง
      assert.equal(await withServiceRole((c) => P3.sendWeeklyBrief(c, { now: new Date('2026-12-02T03:00:00Z') })), 'not_due');
    } finally { N.setSender(null); await pool.end(); }
  });
});
