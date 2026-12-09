/*
 * End-to-end: เมนูแพลตฟอร์มบริหารโคนมเฉพาะสหกรณ์โคนมที่ทีมงานกำหนด (grant_coop_dairy_flag.sql) — real HTTP API + real PostgreSQL
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const monthPlus = (n) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test('เมนูแพลตฟอร์มบริหารโคนม: เฉพาะสหกรณ์ที่ทีมงานเปิด · สหกรณ์ทั่วไปไม่เห็นเมนูและเรียก /dairy ไม่ได้ (402)', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `dairyflag-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
      // ยกเว้นค่าสมาชิกรายองค์กร (ไม่แตะค่าตั้งกลางที่ชุดทดสอบอื่นใช้)
      await db.query('INSERT INTO procurement.carrier_membership (org_id, waived) VALUES ($1, true) ON CONFLICT (org_id) DO UPDATE SET waived = true', [id]);
    }
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const C = await org('Cooperative', 'สหกรณ์การเกษตรทั่วไป');
  const B = await org('Buyer', 'ผู้รับซื้อทั่วไป');

  await t.test('สหกรณ์ทั่วไป (ไม่ได้เปิด) → ไม่มีเมนู · /dairy ตอบ 402 · ข้อมูลโคนมที่มีอยู่ไม่ทำให้เมนูโผล่', async () => {
    assert.equal((await call(C.tok, 'GET', '/coop/dashboard')).is_dairy, false);
    assert.equal((await call(C.tok, 'GET', '/coop-plan')).dairy_enabled, false);
    assert.equal((await call(C.tok, 'GET', '/dairy/overview', undefined, 402)).error, 'dairy_not_enabled');
    assert.equal((await call(C.tok, 'GET', '/dairy/market-directory', undefined, 402)).error, 'dairy_not_enabled');
    // เดิม: มีแถวในทะเบียนตลาดน้ำนม/ข้อมูลโคนม = เห็นเมนู → ตอนนี้ไม่เกี่ยว
    await db.query(`INSERT INTO dairy.market_directory (entry_kind, name, linked_org_id) VALUES ('cooperative', $1, $2)`, [`สหกรณ์ทั่วไป ${tag}`, C.id]);
    assert.equal((await call(C.tok, 'GET', '/coop/dashboard')).is_dairy, false);
    // องค์กรที่ไม่ใช่สหกรณ์: ไม่ถูกล็อกที่ชั้นนี้ (router เดิมตอบตามสิทธิ์ของตัวเอง)
    const r = await fetch(`${base}/dairy/overview`, { headers: { Authorization: `Bearer ${B.tok}` } });
    assert.notEqual(r.status, 402);
  });

  await t.test('ทีมงานเปิด → เห็นเมนูและใช้ได้ · ปิด → หายอีกครั้ง (ข้อมูลไม่หาย) · ตรวจค่า', async () => {
    await call(C.tok, 'PUT', `/admin/coop-plans/${C.id}/dairy`, { enabled: true }, 403);
    await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}/dairy`, { enabled: 'yes' }, 400);
    await call(ADMIN, 'PUT', `/admin/coop-plans/${B.id}/dairy`, { enabled: true }, 404);
    const on = await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}/dairy`, { enabled: true, note: 'สหกรณ์โคนมจริง' });
    assert.equal(on.enabled, true);
    assert.equal((await call(C.tok, 'GET', '/coop/dashboard')).is_dairy, true);
    await call(C.tok, 'GET', '/dairy/overview');
    const list = await call(ADMIN, 'GET', `/admin/coop-plans?q=${encodeURIComponent(tag)}`);
    assert.equal(list.coops.find((x) => x.org_id === C.id).dairy_enabled, true);
    await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}/dairy`, { enabled: false });
    assert.equal((await call(C.tok, 'GET', '/coop/dashboard')).is_dairy, false);
    assert.equal((await call(C.tok, 'GET', '/dairy/overview', undefined, 402)).error, 'dairy_not_enabled');
    assert.ok((await db.query('SELECT 1 FROM dairy.setting WHERE coop_org_id = $1', [C.id])).rows[0], 'ข้อมูลโคนมเดิมยังอยู่');
  });
});
