/*
 * End-to-end: แพ็กเกจพอร์ทัลเกษตรกร ฟรี / Pro / Max (grant_farmer_plans.sql)
 *  - ฟรี: เมนูแพ็กเกจฟรีใช้ได้ · เมนู Pro/Max ตอบ 402 plan_required (พร้อมแพ็กเกจที่ต้องใช้)
 *  - ขออัปเกรด (ราคา × เดือน) → ซ้ำไม่ได้ขณะรอ → ทีมงานตีกลับ (ต้องมีเหตุผล) / อนุมัติ → ใช้ได้ทันที
 *  - ทีมงานย้ายเมนูข้ามแพ็กเกจได้ · หมดอายุ = ฟรี แต่ยังดูข้อมูลเดิมได้ (ยื่นใหม่ไม่ได้ → plan_read_only)
 *  - ทีมงานตั้งแพ็กเกจตรง · ค้นเกษตรกร · บัญชีองค์กรไม่ถูกล็อกที่ /insure
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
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

test('แพ็กเกจเกษตรกร: ล็อกเมนู → ขออัปเกรด → อนุมัติ → ย้ายเมนู → หมดอายุอ่านอย่างเดียว → ตั้งตรง', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  if (!(await db.query(`SELECT to_regclass('saas.farmer_plan') IS NOT NULL AS ok`)).rows[0].ok) { await db.end(); t.skip('run grant_farmer_plans.sql first'); return; }
  const before = (await db.query('SELECT price_monthly, feature_tiers, payment_note FROM saas.farmer_plan_setting WHERE id = 1')).rows[0];
  const JWT_SECRET = `fp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `fp-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.query('UPDATE saas.farmer_plan_setting SET price_monthly = $1, feature_tiers = $2, payment_note = $3 WHERE id = 1',
      [before.price_monthly, before.feature_tiers, before.payment_note]);
    await db.end();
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
  const fid = crypto.randomUUID();
  const phone = `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code) VALUES ($1,$2,$3,$4,'TH-40',50,'active',$5)`,
    [fid, crypto.randomBytes(16).toString('hex'), `เกษตรกรแพ็กเกจ ${tag}`, phone, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [fid]);
  const F = jwt.sign({ subjectType: 'farmer', subjectId: fid }, JWT_SECRET);

  // ---- 0) ทีมงานตั้งราคา + การจัดเมนูเริ่มต้น
  assert.equal((await call(ADMIN, 'PUT', '/admin/farmer-plans/settings', { price_monthly: { pro: -1, max: 1 } }, 400)).field, 'price_monthly.pro');
  assert.equal((await call(ADMIN, 'PUT', '/admin/farmer-plans/settings', { price_monthly: { pro: 99, max: 199 }, feature_tiers: { nope: 'pro' } }, 400)).field, 'feature_tiers');
  await call(ADMIN, 'PUT', '/admin/farmer-plans/settings', { price_monthly: { pro: 99, max: 199 }, feature_tiers: {}, payment_note: 'โอน ธ.กสิกรไทย' });
  const set = await call(ADMIN, 'GET', '/admin/farmer-plans/settings');
  assert.deepEqual(Object.fromEntries(set.features.map((f) => [f.key, f.tier])), {
    memberships: 'free', units: 'free', contracts: 'free', notifications: 'free', group_order: 'free', insurance: 'free', oae: 'free',
    fertilizer: 'free', credit_score: 'pro', loans: 'pro', agrimap: 'max',
  });

  // ---- 1) ฟรี
  let plan = await call(F, 'GET', '/farmer/plan');
  assert.deepEqual([plan.plan.tier, plan.tiers.map((x) => x.price_monthly), plan.payment_note], ['free', [0, 99, 199], 'โอน ธ.กสิกรไทย']);
  assert.equal(plan.features.find((f) => f.key === 'loans').access, 'none');
  await call(F, 'GET', '/farmer/memberships');
  await call(F, 'GET', '/insure/me');
  let e = await call(F, 'GET', '/farmer/credit-score', undefined, 402);
  assert.deepEqual([e.error, e.feature, e.required_tier, e.tier], ['plan_required', 'credit_score', 'pro', 'free']);
  assert.equal((await call(F, 'GET', '/farmer/agrimap/alerts', undefined, 402)).required_tier, 'max');
  assert.equal((await call(F, 'GET', '/farmer/soil-tests', undefined, 400)).error, 'missing_required_query_param'); // ปุ๋ยสั่งตัดอยู่ในแพ็กเกจฟรี — ผ่านการล็อกแพ็กเกจ
  assert.equal((await call(F, 'GET', '/farmer/lenders', undefined, 402)).feature, 'loans');

  // ---- 2) ขออัปเกรด → ตีกลับ → ขอใหม่ → อนุมัติ
  assert.equal((await call(F, 'POST', '/farmer/plan/requests', { tier: 'free', months: 1 }, 400)).field, 'tier');
  assert.equal((await call(F, 'POST', '/farmer/plan/requests', { tier: 'pro', months: 0 }, 400)).field, 'months');
  const r1 = await call(F, 'POST', '/farmer/plan/requests', { tier: 'pro', months: 3, bank_ref: 'KB-001', paid_on: new Date().toISOString().slice(0, 10) }, 201);
  assert.equal(r1.amount, 297);
  assert.equal((await call(F, 'POST', '/farmer/plan/requests', { tier: 'max', months: 1 }, 409)).error, 'request_pending');
  const pend = (await call(ADMIN, 'GET', '/admin/farmer-plans/requests')).requests.find((x) => x.request_id === r1.request_id);
  assert.deepEqual([pend.full_name, pend.amount, pend.requested_tier], [`เกษตรกรแพ็กเกจ ${tag}`, 297, 'pro']);
  assert.equal((await call(ADMIN, 'POST', `/admin/farmer-plans/requests/${r1.request_id}/reject`, {}, 400)).error, 'note_required');
  await call(ADMIN, 'POST', `/admin/farmer-plans/requests/${r1.request_id}/reject`, { note: 'ยังไม่พบยอดโอน' });
  const r2 = await call(F, 'POST', '/farmer/plan/requests', { tier: 'pro', months: 1, bank_ref: 'KB-002' }, 201);
  const ok = await call(ADMIN, 'POST', `/admin/farmer-plans/requests/${r2.request_id}/approve`, {});
  assert.equal(ok.tier, 'pro');
  assert.ok(new Date(ok.expires_at).getTime() > Date.now() + 27 * 864e5);
  await call(ADMIN, 'POST', `/admin/farmer-plans/requests/${r2.request_id}/approve`, {}, 409);
  await call(F, 'GET', '/farmer/credit-score');
  await call(F, 'GET', '/farmer/lenders');
  await call(F, 'GET', '/farmer/agrimap/alerts', undefined, 402);
  plan = await call(F, 'GET', '/farmer/plan');
  assert.deepEqual([plan.plan.tier, plan.requests.map((x) => x.status)], ['pro', ['approved', 'rejected']]);

  // ---- 3) ทีมงานย้าย Agri-Map ลงแพ็กเกจ Pro
  await call(ADMIN, 'PUT', '/admin/farmer-plans/settings', { price_monthly: { pro: 99, max: 199 }, feature_tiers: { agrimap: 'pro' } });
  await call(F, 'GET', '/farmer/agrimap/alerts');
  await call(ADMIN, 'PUT', '/admin/farmer-plans/settings', { price_monthly: { pro: 99, max: 199 }, feature_tiers: {} });

  // ---- 4) หมดอายุ → ฟรี · ดูข้อมูลเมนู Pro เดิมได้ แต่ยื่นใหม่ไม่ได้
  await db.query(`UPDATE saas.farmer_plan SET expires_at = now() - interval '1 day' WHERE farmer_id = $1`, [fid]);
  plan = await call(F, 'GET', '/farmer/plan');
  assert.deepEqual([plan.plan.tier, plan.plan.readonly_tier, plan.features.find((f) => f.key === 'loans').access], ['free', 'pro', 'read']);
  await call(F, 'GET', '/farmer/loan-applications');
  e = await call(F, 'POST', '/farmer/loan-applications', { lender_org_id: crypto.randomUUID(), amount: 1000 }, 402);
  assert.equal(e.error, 'plan_read_only');
  await call(F, 'GET', '/farmer/agrimap/alerts', undefined, 402);

  // ---- 5) ทีมงานตั้งตรง · ยกเลิกคำขอเอง · ค้นเกษตรกร
  assert.equal((await call(ADMIN, 'PUT', `/admin/farmer-plans/farmers/${fid}`, { tier: 'max', months: 2, note: '' }, 400)).field, 'note');
  await call(ADMIN, 'PUT', `/admin/farmer-plans/farmers/${fid}`, { tier: 'max', months: 2, note: 'โครงการนำร่อง' });
  await call(F, 'GET', '/farmer/agrimap/alerts');
  const r3 = await call(F, 'POST', '/farmer/plan/requests', { tier: 'max', months: 12 }, 201);
  assert.equal(r3.amount, 2388);
  await call(F, 'POST', `/farmer/plan/requests/${r3.request_id}/cancel`, {});
  await call(F, 'POST', `/farmer/plan/requests/${r3.request_id}/cancel`, {}, 409);
  const found = (await call(ADMIN, 'GET', `/admin/farmer-plans/farmers?q=${phone}`)).farmers;
  assert.deepEqual(found.map((x) => [x.farmer_id, x.tier, x.effective]), [[fid, 'max', 'max']]);
  assert.ok((await call(ADMIN, 'GET', '/admin/farmer-plans/farmers')).farmers.some((x) => x.farmer_id === fid));
  await call(ADMIN, 'PUT', `/admin/farmer-plans/farmers/${fid}`, { tier: 'free', note: 'สิ้นสุดโครงการ' });
  plan = await call(F, 'GET', '/farmer/plan');
  assert.deepEqual([plan.plan.tier, plan.plan.readonly_tier], ['free', 'max']);
  await call(F, 'GET', '/farmer/plan', undefined, 200);
  await call(ADMIN, 'GET', '/farmer/plan', undefined, 403);
  await call(F, 'GET', '/admin/farmer-plans/settings', undefined, 403);
});
