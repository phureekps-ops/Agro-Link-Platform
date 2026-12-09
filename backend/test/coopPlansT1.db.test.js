/*
 * End-to-end: แพ็กเกจพอร์ทัลสหกรณ์ T1 (grant_coop_plans_t1.sql) — real HTTP API + real PostgreSQL
 * สหกรณ์ใหม่ทดลองใช้ Pro · ล็อกเมนูที่หลังบ้าน (402 plan_required / plan_read_only) · หมดอายุ/ลดแพ็กเกจ = ข้อมูลเดิมอ่านอย่างเดียว ·
 * โควตาเจ้าหน้าที่ (ฟรี 2 · Pro 5 · Max 10) และล็อตรับซื้อ/เดือน (ฟรี) · คำขออัปเกรด → ทีมงานอนุมัติ/ปฏิเสธ · ประวัติ · องค์กรที่ไม่ใช่สหกรณ์ไม่ถูกล็อก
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

test('แพ็กเกจสหกรณ์ T1: ทดลองใช้ Pro · ล็อกเมนูหลังบ้าน (402) · หมดอายุ = อ่านอย่างเดียว · โควตาเจ้าหน้าที่/ล็อต · คำขอ → ทีมงานอนุมัติ/ลดแพ็กเกจ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `t1-${crypto.randomBytes(8).toString('hex')}`;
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
  const C = await org('Cooperative', 'สหกรณ์การเกษตรทดสอบแพ็กเกจ');
  const B = await org('Buyer', 'ผู้รับซื้อทั่วไป');
  const cc = (await db.query('SELECT commodity_code FROM registry.commodity_ref ORDER BY 1 LIMIT 1')).rows[0].commodity_code;
  const nid = () => `1${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  const staff = (n) => call(C.tok, 'POST', '/coop/staff', { full_name: `เจ้าหน้าที่ ${n} ${tag}`, national_id: nid(), role_code: 'coop.manager', created_by: 'ผู้จัดการ' }, n);
  const oldQuota = (await db.query('SELECT free_lot_quota FROM saas.plan_setting WHERE id = 1')).rows[0].free_lot_quota;

  await t.test('สหกรณ์ใหม่: ทดลองใช้ Pro 30 วันอัตโนมัติ · เมนู Max/โมดูลเสริมถูกล็อกที่หลังบ้าน · องค์กรอื่นไม่ถูกล็อก', async () => {
    const p = await call(C.tok, 'GET', '/coop-plan');
    assert.deepEqual([p.tier, p.is_trial, p.days_left, p.features.warehouse, p.features.satellite, p.features.carbon, p.features.mushroom],
      ['pro', true, 30, 'full', 'none', 'none', 'none']);
    assert.deepEqual([p.quotas.staff.limit, p.quotas.lots.limit], [5, null]);
    const r = await call(C.tok, 'GET', '/coop/satellite/units', undefined, 402);
    assert.deepEqual([r.error, r.feature, r.required_tier, r.tier], ['plan_required', 'satellite', 'max', 'pro']);
    assert.equal((await call(C.tok, 'GET', '/coop-carbon/projects', undefined, 402)).feature, 'carbon');
    assert.equal((await call(C.tok, 'GET', '/mushroom/overview', undefined, 402)).required_tier, 'addon');
    assert.equal((await call(C.tok, 'POST', '/coop/plot-ai/assess', {}, 402)).feature, 'plot_ai');
    await call(C.tok, 'GET', '/coop/warehouse/facilities');
    const res = await fetch(`${base}/farmer360/relationships/mine`, { headers: { Authorization: `Bearer ${B.tok}` } });
    assert.notEqual(res.status, 402);
    await call(B.tok, 'GET', '/coop-plan', undefined, 403);
  });

  await t.test('หมดอายุ → ฟรี: เมนู Pro อ่านอย่างเดียว · เจ้าหน้าที่ 2 คน · ล็อตตามโควตาเดือน', async () => {
    await db.query(`UPDATE saas.coop_plan SET expires_at = now() - interval '1 day' WHERE org_id = $1`, [C.id]);
    const p = await call(C.tok, 'GET', '/coop-plan');
    assert.deepEqual([p.tier, p.active, p.plan_tier, p.features.warehouse, p.features.farmer360, p.features.satellite], ['free', false, 'pro', 'read', 'read', 'none']);
    await call(C.tok, 'GET', '/coop/warehouse/facilities');
    assert.equal((await call(C.tok, 'POST', '/coop/warehouse/facilities', { facility_name: 'ลานตาก 1', facility_type: 'DryingYard' }, 402)).error, 'plan_read_only');
    await staff(201); await staff(201);
    const s3 = await staff(402);
    assert.deepEqual([s3.error, s3.limit, s3.used], ['plan_staff_limit', 2, 2]);
    // โควตาล็อตเป็นค่าตั้งกลาง — ลดชั่วคราวแล้วคืนค่าเดิมเสมอ (ชุดทดสอบอื่นไม่มีสหกรณ์แพ็กเกจฟรี)
    await db.query('UPDATE saas.plan_setting SET free_lot_quota = 2 WHERE id = 1');
    try {
      const base0 = (await call(C.tok, 'GET', '/coop-plan')).quotas.lots.used;
      for (let i = base0; i < 2; i += 1) await call(C.tok, 'POST', '/coop/lots', { commodity_code: cc }, 201);
      const l = await call(C.tok, 'POST', '/coop/lots', { commodity_code: cc }, 402);
      assert.deepEqual([l.error, l.limit], ['plan_lot_quota', 2]);
    } finally {
      await db.query('UPDATE saas.plan_setting SET free_lot_quota = $1 WHERE id = 1', [oldQuota]);
    }
  });

  let reqId;
  await t.test('สหกรณ์ขออัปเกรด → ทีมงานอนุมัติ Max 12 เดือน + เห็ดฟาง → เมนูเปิด · เจ้าหน้าที่ 10 คน', async () => {
    assert.equal((await call(C.tok, 'POST', '/coop-plan/requests', { tier: 'max', months: 12, contact_name: 'ผู้จัดการ', contact_phone: '12' }, 400)).error, 'invalid_contact_phone');
    reqId = (await call(C.tok, 'POST', '/coop-plan/requests', { tier: 'max', months: 12, mushroom_addon: true, contact_name: 'ผู้จัดการสหกรณ์', contact_phone: '081-234-5678', note: 'โอนแล้ว' }, 201)).request_id;
    assert.equal((await call(C.tok, 'POST', '/coop-plan/requests', { tier: 'pro', months: 1, contact_name: 'ผู้จัดการ', contact_phone: '0812345678' }, 409)).error, 'request_pending');
    await call(C.tok, 'GET', '/admin/coop-plans', undefined, 403);
    const list = await call(ADMIN, 'GET', `/admin/coop-plans?q=${encodeURIComponent(tag)}`);
    const row = list.coops.find((x) => x.org_id === C.id);
    assert.deepEqual([row.effective_tier, row.pending_request.requested_tier, row.staff_used, row.staff_limit], ['free', 'max', 2, 2]);
    const up = await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'max', months: 12, mushroom_addon: true, mushroom_months: 12, request_id: reqId, note: 'TRF-001' });
    assert.deepEqual([up.effective.tier, up.effective.features.satellite, up.effective.features.mushroom, up.is_trial], ['max', 'full', 'full', false]);
    assert.ok(new Date(up.expires_at).getTime() > Date.now() + 360 * 864e5);
    await call(C.tok, 'GET', '/coop/satellite/units');
    await call(C.tok, 'GET', '/mushroom/overview');
    await call(C.tok, 'POST', '/coop/warehouse/facilities', { facility_name: 'ลานตาก 1', facility_type: 'DryingYard' }, 201);
    await staff(201);
    const p = await call(C.tok, 'GET', '/coop-plan');
    assert.deepEqual([p.request.status, p.quotas.staff.used, p.quotas.staff.limit, p.quotas.lots.limit], ['approved', 3, 10, null]);
  });

  await t.test('ทีมงานลดเป็นฟรี + ปิดเห็ดฟาง → เมนูเดิมดูข้อมูลได้แต่แก้ไม่ได้ · คำขอที่ถูกปฏิเสธ · ประวัติ · ค่าตั้ง', async () => {
    await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'free', mushroom_addon: false, note: 'ไม่ต่ออายุ' });
    const p = await call(C.tok, 'GET', '/coop-plan');
    assert.deepEqual([p.tier, p.readonly_tier, p.features.satellite, p.features.mushroom, p.features.warehouse], ['free', 'max', 'read', 'read', 'read']);
    await call(C.tok, 'GET', '/coop/satellite/units');
    assert.equal((await call(C.tok, 'POST', '/coop/plot-ai/assess', {}, 402)).error, 'plan_read_only');
    assert.equal((await staff(402)).error, 'plan_staff_limit'); // เดิม 3 คน เกินโควตาฟรี — บัญชีเดิมยังใช้ได้ แต่เพิ่มไม่ได้
    const r2 = (await call(C.tok, 'POST', '/coop-plan/requests', { tier: 'pro', months: 1, contact_name: 'ผู้จัดการ', contact_phone: '0812345678' }, 201)).request_id;
    await call(ADMIN, 'POST', `/admin/coop-plan-requests/${r2}/reject`, {}, 400);
    await call(ADMIN, 'POST', `/admin/coop-plan-requests/${r2}/reject`, { admin_note: 'ยังไม่ได้รับเงิน' });
    assert.deepEqual([(await call(C.tok, 'GET', '/coop-plan')).request.status], ['rejected']);
    const h = await call(ADMIN, 'GET', `/admin/coop-plans/${C.id}/history`);
    assert.deepEqual(h.map((x) => x.to_tier), ['free', 'max', 'pro']);
    assert.equal((await call(ADMIN, 'PUT', '/admin/coop-plans/settings', { price_monthly: { pro: -1, max: 0 }, staff_limit: { free: 2, pro: 5, max: 10 },
      free_lot_quota: 100, trial_tier: 'pro', trial_days: 30, mushroom_price_monthly: 0 }, 400)).error, 'invalid_price');
  });
});
