/*
 * End-to-end: คู่มือ 90 วันของพันธมิตรจังหวัด + ข้อสอบคู่มือ (grant_partner_playbook_pb1.sql)
 *  - เจ้าของและทีมอ่านคู่มือได้ · เฉลยไม่ออกจาก backend ยกเว้นส่วนกลาง · คนนอกเปิดไม่ได้
 *  - ติ๊กเช็กลิสต์/ตั้งวันเริ่มแยกจังหวัด บันทึกว่าใครทำ · บทบาทดูอย่างเดียวแก้ไม่ได้ · จังหวัดนอกเขตไม่ได้
 *  - สอบซ้ำได้ เก็บคะแนนสูงสุดและวันที่ผ่านครั้งแรก แยกผลรายคน · ส่วนกลางเห็นความคืบหน้า
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const signed = require('./helpers/signedContract');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('คู่มือ 90 วัน: อ่าน → เช็กลิสต์ → สอบ → ส่วนกลาง', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `pt-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pt-${port}`), OSRM_URL: '',
      SMS_PROVIDER: '', LINE_CHANNEL_ID: '', AUTH_LEGACY_CLAIM_LOGIN: 'allow' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill(); await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  async function org(type, name, region) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const nid = () => `1${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  const PY = 'PHAYAO';
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = $1 AND status <> 'ended'`, [PY]);
  const A = await org('ProvincialAgent', 'ตัวแทนพะเยา', 'TH-56');
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: PY, agent_org_id: A.id, status: 'active', starts_on: today }), 201);


  const staff = async (name, role) => { const r = await call(A.tok, 'POST', '/agent/team', { full_name: name, national_id: nid(), role_code: role }, 201);
    return { id: r.member_id, tok: jwt.sign({ subjectType: 'organization_member', subjectId: r.member_id }, JWT_SECRET) }; };
  const sales = await staff('วิชัย ลงพื้นที่', 'agent.sales'); const viewer = await staff('มาลี ดูข้อมูล', 'agent.viewer');
  const P = `/agent/playbook?province=${PY}`;

  // ---- 1) อ่านคู่มือ: ทุกบทบาทอ่านได้ ไม่มีข้อสอบหรือเฉลย
  const g = await call(A.tok, 'GET', P);
  assert.deepEqual([g.ready, g.can_edit, g.progress.total, g.progress.checks.length, g.progress.day_no, g.exam], [true, true, 13, 0, null, null]);
  assert.equal(g.guide.phases.length, 3);
  assert.ok(!JSON.stringify(g).includes('"why"') && !JSON.stringify(g).includes('"questions"'));
  assert.equal((await call(sales.tok, 'GET', P)).can_edit, true);
  assert.equal((await call(viewer.tok, 'GET', P)).can_edit, false);

  // ---- 2) คนนอก
  const other = await org('Cooperative', 'สหกรณ์อื่น', 'TH-56');
  await call(null, 'GET', P, undefined, 401);
  await call(other.tok, 'GET', P, undefined, 403);
  await call(other.tok, 'GET', '/agent/playbook/exam', undefined, 403);
  await call(jwt.sign({ subjectType: 'farmer', subjectId: crypto.randomUUID() }, JWT_SECRET), 'GET', '/agent/playbook/exam', undefined, 403);
  await call(A.tok, 'GET', '/agent/playbook?province=NAN', undefined, 404);
  await call(A.tok, 'GET', '/admin/provincial/playbook', undefined, 403);

  // ---- 3) เช็กลิสต์ + วันเริ่ม
  let p = await call(sales.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'p1_map', done: true });
  assert.deepEqual([p.checks.length, p.checks[0].done_by_name], [1, 'วิชัย ลงพื้นที่']);
  p = await call(A.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'p1_map', done: true });
  assert.deepEqual([p.checks.length, p.checks[0].done_by_name], [1, 'วิชัย ลงพื้นที่'], 'ติ๊กซ้ำไม่ทับชื่อคนแรก');
  await call(A.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'p2_first', done: true });
  p = await call(A.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'p1_map', done: false });
  assert.deepEqual(p.checks.map((x) => x.item_key), ['p2_first']);
  await call(viewer.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'p1_map', done: true }, 403);
  await call(A.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'nope', done: true }, 400);
  await call(A.tok, 'POST', '/agent/playbook/check', { province: PY, item: 'p1_map', done: 'yes' }, 400);
  await call(A.tok, 'POST', '/agent/playbook/check', { province: 'NAN', item: 'p1_map', done: true }, 404);
  const back = (n) => new Date(Date.now() + 7 * 3600e3 - n * 864e5).toISOString().slice(0, 10);
  p = await call(A.tok, 'POST', '/agent/playbook/start', { province: PY, started_on: back(34) });
  assert.deepEqual([p.started_on, p.day_no], [back(34), 35]);
  p = await call(A.tok, 'POST', '/agent/playbook/start', { province: PY, started_on: back(0) });
  assert.equal(p.day_no, 1);
  for (const bad of ['2026-02-31', '', '01/02/2026', '1999-01-01']) await call(A.tok, 'POST', '/agent/playbook/start', { province: PY, started_on: bad }, 400);
  await call(viewer.tok, 'POST', '/agent/playbook/start', { province: PY, started_on: back(0) }, 403);

  // ---- 4) ข้อสอบ
  const ex = await call(viewer.tok, 'GET', '/agent/playbook/exam');
  assert.deepEqual([ex.total, ex.need, ex.result, ex.learner], [9, 8, null, 'มาลี ดูข้อมูล']);
  assert.ok(!/"(key|why|topic)"/.test(JSON.stringify(ex)));
  const ok = { 1: 1, 2: 2, 3: 2, 4: 0, 5: 1, 6: 3, 8: 2, 9: 1, 10: 2 };
  await call(viewer.tok, 'POST', '/agent/playbook/exam', { answers: { 1: 1 } }, 400);
  let r = await call(viewer.tok, 'POST', '/agent/playbook/exam', { answers: { ...ok, 1: 0, 2: 0 } });
  assert.deepEqual([r.score, r.pass, r.review.length, r.result.passed_at, r.result.attempts], [7, false, 2, null, 1]);
  r = await call(viewer.tok, 'POST', '/agent/playbook/exam', { answers: ok });
  assert.deepEqual([r.score, r.pass, r.result.best_score, r.result.attempts], [9, true, 9, 2]);
  const passed = r.result.passed_at; assert.ok(passed);
  r = await call(viewer.tok, 'POST', '/agent/playbook/exam', { answers: { ...ok, 1: 0, 2: 0, 3: 0 } });
  assert.deepEqual([r.pass, r.result.best_score, r.result.last_score, r.result.passed_at], [false, 9, 6, passed], 'สอบซ้ำแล้วตกไม่ลบผลที่ผ่าน');
  assert.equal((await call(A.tok, 'GET', P)).exam, null, 'ผลสอบแยกรายคน');
  assert.equal((await call(viewer.tok, 'GET', P)).exam.best_score, 9);

  // ---- 5) ส่วนกลาง
  const ad = await call(ADMIN, 'GET', '/admin/provincial/playbook');
  const row = ad.provinces.find((x) => x.province_code === PY);
  assert.deepEqual([row.done, row.day_no, ad.items, ad.answers.length], [1, 1, 13, 10]);
  const e = ad.exams.find((x) => x.learner === 'มาลี ดูข้อมูล' && x.org_name === A.name);
  assert.deepEqual([e.best_score, e.attempts, Boolean(e.passed_at)], [9, 3, true]);
  assert.equal(ad.answers.find((x) => x.id === 7).hold, true);

  // ---- 6) เปลี่ยนพันธมิตร = เริ่มเช็กลิสต์ใหม่ ไม่เห็นของรายเดิม
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = $1 AND status <> 'ended'`, [PY]);
  const B = await org('ProvincialAgent', 'พันธมิตรใหม่', 'TH-56');
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: PY, agent_org_id: B.id, status: 'active', starts_on: today }), 201);
  assert.deepEqual([(await call(B.tok, 'GET', P)).progress.checks.length, (await call(B.tok, 'GET', P)).progress.started_on], [0, null]);
  await call(A.tok, 'GET', P, undefined, 404);
});
