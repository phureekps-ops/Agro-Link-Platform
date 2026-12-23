/*
 * End-to-end: Provincial Portal ระยะ 4 ส่วนที่ 1 — ขอเปลี่ยนจังหวัดของสมาชิก + ประวัติ (grant_provincial_agent_p5.sql)
 *  - สมาชิก (องค์กร/เกษตรกร) ยื่นคำขอ → ส่วนกลางอนุมัติ/ไม่อนุมัติ · ยกเลิกเองได้ · รอตรวจได้ทีละคำขอ · พนักงานรายคนยื่นแทนไม่ได้
 *  - มีผลตั้งแต่เวลาที่อนุมัติ: ค่าธรรมเนียมก่อนหน้า → ส่วนแบ่ง/KPI ของจังหวัดเดิม · หลังจากนั้น → จังหวัดใหม่
 *  - ส่วนกลางแก้ตรงได้ (เช่น เติมจังหวัดที่ขาด) พร้อมประวัติ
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

test('ตัวแทนจังหวัด ระยะ 4: ขอเปลี่ยนจังหวัด → อนุมัติ → ส่วนแบ่ง/KPI ก่อน-หลังแยกจังหวัด → ยกเลิก/แก้ตรง/ประวัติ', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `pr-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pr-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const seeded = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.query('SET session_replication_role = replica');
    for (const id of seeded) await db.query('DELETE FROM procurement.seller_fee_charge WHERE charge_id = $1', [id]);
    await db.query('SET session_replication_role = DEFAULT');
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
  async function org(type, name, region) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, district_code) VALUES ($1, $2, $3, $4, 'Verified', $5, $6)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region, `${region}-01`]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  async function fee(payer, amount, at) {
    const id = crypto.randomUUID();
    await db.query('SET session_replication_role = replica');
    await db.query(`INSERT INTO procurement.seller_fee_charge (charge_id, charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, status, due_date, decided_at, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6::numeric * 20, 5, $6::numeric, 'paid', current_date, $7, $7)`, [id, `FEE-R-${id.slice(0, 8)}`, crypto.randomUUID(), crypto.randomUUID(), payer, amount, at]);
    await db.query('SET session_replication_role = DEFAULT');
    seeded.push(id);
  }
  const M0 = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7);
  const PR = 'PHRAE'; const SK = 'SUKHOTHAI';
  // เขตของจังหวัดทดสอบจากการรันก่อน: ปิดและทำให้ช่วงถือเขตว่าง
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = starts_on::timestamp AT TIME ZONE 'Asia/Bangkok', ends_on = starts_on
                   WHERE province_code = ANY($1) AND (status <> 'ended' OR ended_at > starts_on::timestamp AT TIME ZONE 'Asia/Bangkok')`, [[PR, SK]]);
  const A = await org('ProvincialAgent', 'ตัวแทนแพร่', 'TH-54');
  const B = await org('ProvincialAgent', 'ตัวแทนสุโขทัย', 'TH-64');
  for (const [ag, pv] of [[A, PR], [B, SK]]) {
    await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: pv, agent_org_id: ag.id, status: 'active', starts_on: `${M0}-01` }), 201);
    await call(ADMIN, 'POST', '/admin/provincial/share-rules', { revenue_type: 'seller_fee', share_percent: 10, effective_from: M0, agent_org_id: ag.id }, 201);
  }
  const S = await org('Mill', 'โรงสีเด่นชัย', 'TH-54');
  const kpi = async () => {
    const rows = (await call(ADMIN, 'GET', `/admin/provincial/kpi?period=${M0}`)).rows;
    return Object.fromEntries([PR, SK].map((p) => [p, rows.find((r) => r.province_code === p).actual.fee_revenue]));
  };
  const k0 = await kpi();
  await fee(S.id, 1000, new Date(Date.now() - 3600e3).toISOString()); // ก่อนย้าย → แพร่

  // ---- 1) สมาชิกยื่นคำขอ
  let me = await call(S.tok, 'GET', '/region-change');
  assert.deepEqual([me.subject.region_code, me.subject.region_name, me.pending, me.history], ['TH-54', 'แพร่', null, []]);
  assert.equal((await call(S.tok, 'POST', '/region-change', { to_region: 'TH-99', reason: 'ย้ายโรงสี' }, 400)).field, 'to_region');
  assert.equal((await call(S.tok, 'POST', '/region-change', { to_region: 'TH-64', to_district: 'TH-54-02', reason: 'ย้ายโรงสี' }, 400)).field, 'to_district');
  assert.equal((await call(S.tok, 'POST', '/region-change', { to_region: 'TH-54', to_district: 'TH-54-01', reason: 'ไม่ได้ย้าย' }, 409)).error, 'no_change');
  assert.equal((await call(S.tok, 'POST', '/region-change', { to_region: 'TH-64', reason: 'สั้น' }, 400)).field, 'reason');
  const STAFF = jwt.sign({ subjectType: 'organization_member', subjectId: crypto.randomUUID() }, JWT_SECRET);
  assert.equal((await call(STAFF, 'POST', '/region-change', { to_region: 'TH-64', reason: 'ย้ายสำนักงานใหญ่' }, 403)).error, 'owner_only');
  const r1 = await call(S.tok, 'POST', '/region-change', { to_region: 'TH-64', to_district: 'TH-64-03', reason: 'ย้ายโรงสีไปอำเภอศรีสัชนาลัย', evidence_url: 'https://drive.example/move.pdf' }, 201);
  assert.equal((await call(S.tok, 'POST', '/region-change', { to_region: 'TH-52', reason: 'ย้ายอีกครั้งหนึ่ง' }, 409)).error, 'pending_exists');

  // ---- 2) ส่วนกลางตรวจ (เห็นตัวแทนต้นทาง/ปลายทาง) → อนุมัติ
  const pend = (await call(ADMIN, 'GET', '/admin/region-changes')).requests.find((x) => x.request_id === r1.request_id);
  assert.deepEqual([pend.from_name, pend.to_name, pend.from_agent, pend.to_agent, pend.subject_name], ['แพร่', 'สุโขทัย', A.name, B.name, S.name]);
  await call(S.tok, 'GET', '/admin/region-changes', undefined, 403);
  assert.equal((await call(ADMIN, 'POST', `/admin/region-changes/${r1.request_id}/reject`, {}, 400)).field, 'note');
  const ap = await call(ADMIN, 'POST', `/admin/region-changes/${r1.request_id}/approve`, { note: 'ตรวจหนังสือรับรองแล้ว' });
  assert.deepEqual([ap.from_region, ap.to_region, ap.to_district], ['TH-54', 'TH-64', 'TH-64-03']);
  assert.equal((await call(ADMIN, 'POST', `/admin/region-changes/${r1.request_id}/approve`, {}, 409)).error, 'request_not_pending');
  assert.deepEqual((await db.query('SELECT region_code, district_code FROM identity.organization WHERE org_id = $1', [S.id])).rows[0], { region_code: 'TH-64', district_code: 'TH-64-03' });
  me = await call(S.tok, 'GET', '/region-change');
  assert.deepEqual([me.subject.region_name, me.requests[0].status, me.history.map((h) => [h.region_code, h.source])],
    ['สุโขทัย', 'approved', [['TH-64', 'request'], ['TH-54', 'initial']]]);
  assert.equal(me.history[1].valid_from, null, 'ช่วงแรก = ตั้งแต่ต้น');

  // ---- 3) ค่าธรรมเนียมหลังอนุมัติ → สุโขทัย · ก่อนหน้า → แพร่ (ส่วนแบ่ง + KPI)
  await fee(S.id, 500, new Date().toISOString());
  const pa = (await call(A.tok, 'GET', '/agent/revenue')).preview;
  const pb = (await call(B.tok, 'GET', '/agent/revenue')).preview;
  assert.deepEqual([pa.share_total, pa.base_total, pb.share_total, pb.base_total], [100, 1000, 50, 500]);
  const k1 = await kpi();
  assert.deepEqual([k1[PR] - k0[PR], k1[SK] - k0[SK]], [1000, 500]);
  const gen = await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M0, agent_org_id: A.id });
  const st = await call(ADMIN, 'GET', `/admin/provincial/statements/${gen.results[0].statement_id}`);
  assert.deepEqual(st.lines.map((l) => [l.province_code, l.base_amount]), [[PR, 1000]]);
  await call(ADMIN, 'POST', `/admin/provincial/statements/${gen.results[0].statement_id}/void`, { reason: 'ทดสอบเสร็จ' });

  // ---- 4) ยกเลิกเอง · ไม่อนุมัติ
  const r2 = await call(S.tok, 'POST', '/region-change', { to_region: 'TH-54', reason: 'กลับไปจังหวัดเดิม' }, 201);
  await call(S.tok, 'POST', `/region-change/${r2.request_id}/cancel`, {});
  await call(S.tok, 'POST', `/region-change/${r2.request_id}/cancel`, {}, 404);
  const r3 = await call(S.tok, 'POST', '/region-change', { to_region: 'TH-52', reason: 'ขยายสาขาไปลำปาง' }, 201);
  await call(ADMIN, 'POST', `/admin/region-changes/${r3.request_id}/reject`, { note: 'สำนักงานใหญ่ยังอยู่สุโขทัย' });
  me = await call(S.tok, 'GET', '/region-change');
  assert.deepEqual([me.subject.region_code, me.requests.slice(0, 3).map((x) => x.status)], ['TH-64', ['rejected', 'cancelled', 'approved']]);

  // ---- 5) เกษตรกรยื่นได้ · ส่วนกลางแก้ตรง (กันซ้ำกับคำขอที่รอตรวจ) · ประวัติ
  const fr = await call(null, 'POST', '/auth/register', { full_name: `สมหมาย ย้ายบ้าน ${tag}`, phone: `08${String(Date.now()).slice(-8)}`, national_id: `1${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`, region_code: 'TH-54', district_code: 'TH-54-01' }, 201);
  const FT = jwt.sign({ subjectType: 'farmer', subjectId: fr.subject_id }, JWT_SECRET);
  const rf = await call(FT, 'POST', '/region-change', { to_region: 'TH-64', reason: 'ย้ายไปทำนาที่สุโขทัย' }, 201);
  assert.equal((await call(ADMIN, 'POST', '/admin/region-direct', { subject_type: 'farmer', subject_id: fr.subject_id, to_region: 'TH-65', note: 'แก้ข้อมูล' }, 409)).error, 'pending_exists');
  await call(ADMIN, 'POST', `/admin/region-changes/${rf.request_id}/approve`, {});
  assert.equal((await call(ADMIN, 'POST', '/admin/region-direct', { subject_type: 'farmer', subject_id: fr.subject_id, to_region: 'TH-64', note: 'ซ้ำ' }, 409)).error, 'no_change');
  await call(ADMIN, 'POST', '/admin/region-direct', { subject_type: 'farmer', subject_id: fr.subject_id, to_region: 'TH-64', to_district: 'TH-64-02', note: 'เติมอำเภอตามบัตร' });
  const h = await call(ADMIN, 'GET', `/admin/region-history?subject_type=farmer&subject_id=${fr.subject_id}`);
  assert.deepEqual(h.history.map((x) => [x.region_code, x.district_code, x.source]), [['TH-64', 'TH-64-02', 'admin'], ['TH-64', null, 'request'], ['TH-54', 'TH-54-01', 'initial']]);
  assert.equal((await db.query(`SELECT provincial.region_at('farmer', $1, now() - interval '1 day') AS r`, [fr.subject_id])).rows[0].r, 'TH-54');
});
