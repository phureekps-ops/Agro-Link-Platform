/*
 * End-to-end: Provincial Portal ระยะ 3 ส่วนที่ 2 — KPI จังหวัด + เป้าหมาย · เทียบผลรายจังหวัด (แอดมิน/WorkOS) · ภาพปกและข่าวหน้าเว็บจังหวัด (grant_provincial_agent_p4.sql)
 *  - KPI นับจากข้อมูลจริงของจังหวัดในเดือน: องค์กร/เกษตรกรใหม่ · องค์กรที่มีธุรกรรม · GMV (ผู้ขาย) · ค่าธรรมเนียมที่ได้รับ · เปิดใช้งาน · สมัครผ่านลิงก์
 *  - ส่วนกลางตั้งเป้า (หลายเดือน · ลบด้วย null) → % ความสำเร็จ · ตัวแทนเห็นเป้า/แนวโน้ม · ฝ่ายขายไม่เห็นตัวเลขรายได้
 *  - WorkOS เห็นผลรายจังหวัด (เฉพาะผู้เห็นทั้งบริษัท)
 *  - ภาพปก: อัปโหลด → ส่วนกลางดูก่อนอนุมัติ → หน้าเว็บสาธารณะ · ข่าว ≤ 10 รายการ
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
// PNG 1×1
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('ตัวแทนจังหวัด ระยะ 3 ส่วนที่ 2: KPI + เป้าหมาย → พอร์ทัลตัวแทน → WorkOS → ภาพปก/ข่าวหน้าเว็บจังหวัด', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const tag = crypto.randomBytes(3).toString('hex');
  const mail = (n) => `${n}.k${tag}@agrolinkthai.com`;
  const JWT_SECRET = `pk-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pk-${port}`), OSRM_URL: '',
      WORKOS_DEV_LOGIN: '1', WORKOS_ADMIN_EMAILS: mail('admin') },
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
    for (const [table, col, id] of seeded) await db.query(`DELETE FROM ${table} WHERE ${col} = $1`, [id]);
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
  async function raw(token, p) {
    const res = await fetch(base + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: res.status, type: res.headers.get('content-type'), len: (await res.arrayBuffer()).byteLength };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  async function org(type, name, region) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const UT = 'UTTARADIT';
  const M0 = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7);
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = $1 AND status <> 'ended'`, [UT]);
  await db.query(`UPDATE provincial.page SET published = NULL, draft = '{}'::jsonb, status = 'draft' WHERE province_code = $1`, [UT]);
  const kpiRow = async () => (await call(ADMIN, 'GET', `/admin/provincial/kpi?period=${M0}`)).rows.find((r) => r.province_code === UT);
  const before = (await kpiRow()).actual;

  const A = await org('ProvincialAgent', 'ตัวแทนอุตรดิตถ์', 'TH-53');
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: UT, agent_org_id: A.id, status: 'active', starts_on: today }), 201);
  const S1 = await org('Mill', 'โรงสีลับแล', 'TH-53');
  const B1 = await org('Buyer', 'ร้านอาหารพิชัย', 'TH-53');
  // ธุรกรรมจำลอง: คำสั่งซื้อส่งมอบแล้ว (ผู้ขาย S1 → ผู้ซื้อ B1) + ค่าธรรมเนียมที่ชำระแล้วของ S1
  await db.query('SET session_replication_role = replica');
  const oid = crypto.randomUUID();
  await db.query(`INSERT INTO marketplace.product_order (order_id, listing_id, org_id, buyer_org_id, product_name, category, unit_price, price_unit, quantity, total_price, status, fulfilled_at, requested_at)
                  VALUES ($1, $2, $3, $4, 'ข้าวสารหอมมะลิ', 'processed_good', 30, 'กก.', 500, 15000, 'fulfilled', now(), now())`, [oid, crypto.randomUUID(), S1.id, B1.id]);
  seeded.push(['marketplace.product_order', 'order_id', oid]);
  const fid = crypto.randomUUID();
  await db.query(`INSERT INTO procurement.seller_fee_charge (charge_id, charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, status, due_date, decided_at)
                  VALUES ($1, $2, $3, $4, $5, 15000, 2, 300, 'paid', current_date, now())`, [fid, `FEE-K-${fid.slice(0, 8)}`, crypto.randomUUID(), crypto.randomUUID(), S1.id]);
  seeded.push(['procurement.seller_fee_charge', 'charge_id', fid]);
  await db.query('SET session_replication_role = DEFAULT');
  // สมัครผ่านลิงก์หน้าเว็บ (องค์กรใหม่ + ผู้สมัครผ่านลิงก์) · ผู้มุ่งหวังเปิดใช้งาน
  const inv = (await call(A.tok, 'GET', `/agent/invites?province=${UT}`)).invites[0];
  await call(null, 'POST', '/auth/org-register', { org_name: `ร้านปุ๋ยน้ำปาด ${tag}`, tax_id: `${Date.now()}`.slice(-13).padStart(13, '7'), org_type: 'InputSupplier',
    region_code: 'TH-53', district_code: '5301', referral_code: inv.code }, 201);
  const lead = (await call(A.tok, 'POST', '/agent/leads', { province: UT, name: S1.name, org_type: 'Mill' }, 201)).lead_id;
  await call(A.tok, 'POST', `/agent/leads/${lead}/stage`, { stage: 'activation', linked_org_id: S1.id });

  // ---- 1) KPI ของเดือน (ส่วนต่างจากก่อนเริ่ม)
  let row = await kpiRow();
  const d = (k) => Math.round((row.actual[k] - before[k]) * 100) / 100;
  assert.deepEqual([d('new_orgs'), d('active_orgs'), d('gmv'), d('fee_revenue'), d('activations'), d('new_leads'), d('referrals')], [3, 2, 15000, 300, 1, 1, 1],
    'องค์กรใหม่ 3 (S1 B1 + สมัครผ่านลิงก์ ไม่นับตัวแทน) · มีธุรกรรม 2 (ผู้ขาย+ผู้ซื้อ) · GMV ที่จังหวัดผู้ขาย');
  assert.deepEqual([row.agent_name, row.status], [A.name, 'active']);

  // ---- 2) ตั้งเป้า 3 เดือน · ลบด้วย null · ตรวจข้อมูล
  const tg = { new_orgs: before.new_orgs + 6, gmv: 30000, activations: before.activations + 1 };
  const put = await call(ADMIN, 'PUT', '/admin/provincial/targets', { province_code: UT, period: M0, months: 3, targets: tg, note: 'เป้าไตรมาสแรก' });
  assert.equal(put.periods.length, 3);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM provincial.target WHERE province_code = $1 AND period = ANY($2)', [UT, put.periods])).rows[0].n, 9);
  assert.equal((await call(ADMIN, 'PUT', '/admin/provincial/targets', { province_code: UT, period: M0, targets: { nope: 1 } }, 400)).field, 'targets');
  assert.equal((await call(ADMIN, 'PUT', '/admin/provincial/targets', { province_code: UT, period: M0, months: 13, targets: {} }, 400)).field, 'months');
  await call(ADMIN, 'PUT', '/admin/provincial/targets', { province_code: UT, period: put.periods[2], targets: { gmv: null } });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM provincial.target WHERE province_code = $1 AND period = $2', [UT, put.periods[2]])).rows[0].n, 2);
  row = await kpiRow();
  assert.deepEqual([row.target.gmv, row.achievement.gmv, row.achievement.activations, row.achievement.fee_revenue],
    [30000, Math.round(((before.gmv + 15000) / 30000) * 1000) / 10, 100, null]);
  const all = await call(ADMIN, 'GET', `/admin/provincial/kpi?period=${M0}`);
  assert.equal(all.rows.length, 77);
  assert.ok(all.summary.provinces_targeted >= 1);
  await call(ADMIN, 'GET', '/admin/provincial/kpi?period=2099-01', undefined, 400);

  // ---- 3) พอร์ทัลตัวแทน: KPI เทียบเป้า + แนวโน้ม · ฝ่ายขายไม่เห็นตัวเลขรายได้
  const ak = await call(A.tok, 'GET', `/agent/kpi?province=${UT}`);
  assert.deepEqual([ak.period, ak.actual.gmv, ak.target.gmv, ak.trend.length, ak.trend[5].period], [M0, row.actual.gmv, 30000, 6, M0]);
  assert.ok(ak.metrics.some((m) => m.key === 'fee_revenue'));
  assert.equal(ak.periods.length, 12);
  const S = await call(A.tok, 'POST', '/agent/team', { full_name: `ฝ่ายขาย ${tag}`, national_id: `1${String(Date.now()).slice(-12)}`, role_code: 'agent.sales' }, 201);
  const ST = (await call(null, 'POST', '/auth/login', { external_subject_claim: S.login_code })).access_token;
  const sk = await call(ST, 'GET', `/agent/kpi?province=${UT}`);
  assert.ok(!('fee_revenue' in sk.actual) && !('agent_share' in sk.actual) && !sk.metrics.some((m) => m.revenue));
  await call(A.tok, 'GET', `/agent/kpi?province=${UT}&period=2099-01`, undefined, 400);

  // ---- 4) WorkOS: ผลรายจังหวัด (ผู้เห็นทั้งบริษัท) · KPI อัตโนมัติของตัวแทนจังหวัด
  const WA = (await call(null, 'POST', '/workos/auth/dev-login', { email: mail('admin') })).access_token;
  const me = await call(WA, 'GET', '/workos/me');
  const depts = Object.fromEntries(me.departments.map((x) => [x.code, x.department_id]));
  await call(WA, 'POST', '/workos/admin/users', { email: mail('ceo'), display_name: `ซีอีโอ ${tag}`, role: 'ceo', department_id: depts.CEO }, 201);
  await call(WA, 'POST', '/workos/admin/users', { email: mail('emp'), display_name: `พนักงาน ${tag}`, role: 'employee', department_id: depts.COOP }, 201);
  const WC = (await call(null, 'POST', '/workos/auth/dev-login', { email: mail('ceo') })).access_token;
  const WE = (await call(null, 'POST', '/workos/auth/dev-login', { email: mail('emp') })).access_token;
  const wp = await call(WC, 'GET', `/workos/dashboard/provinces?period=${M0}`);
  assert.equal(wp.status, 'live');
  assert.equal(wp.rows.find((r) => r.province_code === UT).actual.gmv, row.actual.gmv);
  await call(WE, 'GET', `/workos/dashboard/provinces?period=${M0}`, undefined, 403);
  const cat = (await call(WC, 'GET', '/workos/metrics/catalog')).metrics.map((m) => m.key);
  assert.ok(cat.includes('provincial.provinces_live') && cat.includes('provincial.agent_share'));

  // ---- 5) หน้าเว็บจังหวัด: ภาพปก + ข่าว → ส่วนกลางตรวจ → สาธารณะ
  assert.equal((await call(A.tok, 'POST', '/agent/page/cover', { province: UT, content_type: 'application/pdf', file_base64: PNG }, 400)).field, 'content_type');
  await call(ST, 'POST', '/agent/page/cover', { province: UT, content_type: 'image/png', file_base64: PNG }, 403);
  await call(A.tok, 'POST', '/agent/page/cover', { province: UT, content_type: 'image/png', file_base64: PNG, filename: 'cover.png' });
  let img = await raw(A.tok, `/agent/page/cover?province=${UT}`);
  assert.deepEqual([img.status, img.type], [200, 'image/png']);
  const news = [{ date: today, title: 'เปิดตัวตัวแทน AgroLink อุตรดิตถ์', body: 'พบกันที่ศาลากลางจังหวัด' }, { date: '2026-11-20', title: 'อบรมสหกรณ์ใช้ตลาดกลาง', url: 'https://agrolinkthai.com' }];
  assert.equal((await call(A.tok, 'PUT', '/agent/page', { province: UT, headline: 'AgroLink อุตรดิตถ์', news: [{ date: today, title: 'x', url: 'http://bad' }] }, 400)).field, 'news');
  assert.equal((await call(A.tok, 'PUT', '/agent/page', { province: UT, headline: 'AgroLink อุตรดิตถ์', news: Array(11).fill(news[0]) }, 400)).field, 'news');
  const saved = (await call(A.tok, 'PUT', '/agent/page', { province: UT, headline: 'AgroLink อุตรดิตถ์ — เมืองลับแล', about: 'ตัวแทนประจำจังหวัด', news })).page;
  assert.ok(saved.draft.cover_file_id, 'แก้ข้อความแล้วภาพปกยังอยู่');
  assert.deepEqual(saved.draft.news.map((n) => n.date), [today, '2026-11-20']);
  await call(A.tok, 'POST', '/agent/page/submit', { province: UT });
  img = await raw(ADMIN, `/admin/provincial/pages/${UT}/cover?which=draft`);
  assert.deepEqual([img.status, img.type], [200, 'image/png']);
  assert.equal((await raw(null, '/public/provinces/uttaradit/cover')).status, 404, 'ยังไม่อนุมัติ = ยังไม่มีภาพปกสาธารณะ');
  await call(ADMIN, 'POST', `/admin/provincial/pages/${UT}/approve`, {});
  const pub = await call(null, 'GET', '/public/provinces/uttaradit');
  assert.deepEqual([pub.page.has_cover, pub.page.news.length, 'cover_file_id' in pub.page], [true, 2, false]);
  img = await raw(null, '/public/provinces/uttaradit/cover');
  assert.deepEqual([img.status, img.type], [200, 'image/png']);
  // เอาภาพปกออก (ร่าง) — ฉบับเผยแพร่ยังมีจนกว่าจะอนุมัติใหม่
  const noCover = (await call(A.tok, 'PUT', '/agent/page', { province: UT, headline: 'AgroLink อุตรดิตถ์', remove_cover: true })).page;
  assert.equal(noCover.draft.cover_file_id, undefined);
  assert.equal((await raw(null, '/public/provinces/uttaradit/cover')).status, 200);
  await call(ADMIN, 'POST', `/admin/provincial/territories/${(await db.query(`SELECT territory_id FROM provincial.territory WHERE province_code = $1 AND status <> 'ended'`, [UT])).rows[0].territory_id}/status`, { status: 'ended', note: 'จบการทดสอบ' });
  assert.equal((await raw(null, '/public/provinces/uttaradit/cover')).status, 404, 'เขตสิ้นสุด = หน้าเว็บถูกล้าง');
});
