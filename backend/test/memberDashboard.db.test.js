/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 6 — ธุรกรรมครั้งแรกและหน้ารวมจังหวัด (lib/memberDashboard.js)
 *  - กรวย 6 ขั้นลดหลั่นเสมอ · ครั้งแรก/ทำซ้ำ · ประเภทและแหล่งที่มา
 *  - ธุรกรรมข้ามจังหวัดเห็นทั้งสองจังหวัด นับครั้งเดียวในยอดประเทศ · ย้ายจังหวัดแล้วรายการเก่าอยู่ที่เดิม
 *  - พันธมิตรเห็นเฉพาะจังหวัดของตน · ไม่มีข้อมูลรายบุคคล
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const digits = (n) => Array.from({ length: n }, () => crypto.randomInt(10)).join('');
const id13 = (first) => { const s = `${first}${digits(11)}`; const x = [...s].reduce((a, d, i) => a + Number(d) * (13 - i), 0); return `${s}${(11 - (x % 11)) % 10}`; };

test('ระบบสมาชิกระดับประเทศ ช่วง 6', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `md-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', AUTH_OTP_RESEND_S: '0', SMS_PROVIDER: 'log', STORAGE_ROOT: path.join(os.tmpdir(), `md-${port}`), OSRM_URL: '' } });
  srv.log = ''; srv.stdout.on('data', (d) => { srv.log += d; }); srv.stderr.on('data', (d) => { srv.log += d; });
  for (let i = 0; i < 100 && !/listening on port/.test(srv.log); i += 1) await sleep(100);
  assert.match(srv.log, /listening on port/); await sleep(300);
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(srv.log); srv.kill(); await db.end(); });

  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`); return json;
  }
  await db.query('DELETE FROM authn.otp_challenge');
  const one = async (sql, args) => (await db.query(sql, args)).rows[0]; const tag = `t${crypto.randomBytes(3).toString('hex')}`; let ip = 0;
  const sign = (type, id, extra = {}) => jwt.sign({ subjectType: type, subjectId: id, ...extra }, JWT_SECRET); const ADMIN = sign('platform');
  async function signup(o = {}, body = {}, tok = null) {
    const phone = `08${digits(8)}`; ip += 1;
    const r = await call(null, 'POST', '/auth/otp/request', { phone, purpose: 'signup' }, 200, { 'CF-Connecting-IP': `10.4.${Math.floor(ip / 250)}.${ip % 250}` }); await sleep(60);
    const code = [...srv.log.matchAll(new RegExp(`to=\\+66${phone.slice(1)} .*?: (\\d{6})`, 'g'))].pop()[1]; const v = await call(null, 'POST', '/auth/otp/verify', { challenge_id: r.challenge_id, code });
    const m = await call(tok, 'POST', '/membership/register', { member_type: 'individual', name: `สมาชิก${ip} ${tag}`, region_code: 'TH-44', district_code: 'TH-44-01', businesses: ['M01'], interests: ['MARKETPLACE'], consents: { terms: true, privacy: true, partner_contact: true, ...(o.consent === false ? { partner_contact: false } : {}) }, ...body, signup_token: v.signup_token });
    return { phone, code: m.member_code, tok: m.session && m.session.access_token, id: (await one('SELECT member_id FROM membership.member WHERE member_code = $1', [m.member_code])).member_id };
  }
  const provCode = async (iso) => (await one('SELECT province_code FROM registry.province WHERE iso_code = $1', [iso])).province_code;
  const free = async (iso) => db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [await provCode(iso)]);
  async function partner(iso) {
    const id = crypto.randomUUID(); await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'ProvincialAgent', $2, $3, 'Verified', $4)`, [id, `พันธมิตร ${iso} ${tag}`, id13('0'), iso]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [id]); await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'ProvincialAgent', 'Verified')`, [id]);
    await free(iso); await db.query(`INSERT INTO provincial.territory (province_code, agent_org_id, status, starts_on, created_by) VALUES ($1, $2, 'active', current_date, 'test')`, [await provCode(iso), id]);
    return { id, tok: sign('organization', id), prov: await provCode(iso) };
  }
  const staff = async (p, name, role) => { const r = await call(p.tok, 'POST', '/agent/team', { full_name: `${name} ${tag}`, national_id: id13('1'), role_code: role }, 201); return { id: r.member_id, tok: sign('organization_member', r.member_id) }; };



  const A = await partner('TH-44'); const B = await partner('TH-40'); const dash = async (p) => call(p.tok, 'GET', `/agent/member-dashboard?province=${p.prov}`); const nat = (r = '') => call(ADMIN, 'GET', `/admin/member-dashboard${r}`);
  const steps = (d, k = 'all') => d.funnel[k].map((x) => x.n); const month = (d) => d.months[5]; const minus = (a, b) => a.map((x, i) => x - b[i]); const n = (l, key) => l.find((x) => x.key === key).n;
  const a0 = await dash(A); const b0 = await dash(B); const n0 = await nat();
  const open = async (m, body = {}) => { const r = await call(m.tok, 'POST', '/membership/activate', { id_number: id13('3'), ...body }); return jwt.decode(r.opened[r.opened.length - 1].session.access_token).subjectId; };
  let f1; let shop; let f2; let shopOrg; let f1Id; let f2Id;
  const order = async (org, farmer, total, status = 'fulfilled', ago = 0) => { const l = (await one(`INSERT INTO marketplace.product_listing (org_id, category, product_name, unit_price) VALUES ($1, 'fertilizer_hormone', 'ปุ๋ย', 1) RETURNING listing_id`, [org])).listing_id; return db.query(`INSERT INTO marketplace.product_order (listing_id, org_id, farmer_id, product_name, category, unit_price, price_unit, quantity, total_price, status, fulfilled_at) VALUES ($1, $2, $3, 'ปุ๋ย', 'fertilizer_hormone', $4::numeric, 'กระสอบ', 1, $4::numeric, $5::text, CASE WHEN $5::text = 'fulfilled' THEN now() - make_interval(days => $6) END)`, [l, org, farmer, total, status, ago]); };

  await t.test('กรวย ประเภท แหล่งที่มา: เพิ่มตามสมาชิกจริง · ลดหลั่นทุกขั้น', async () => {
    const code = (await call(A.tok, 'POST', '/agent/invites', { province: A.prov, label: 'งาน', kind: 'COOP' })).invite.code;
    f1 = await signup({}, { referral_code: code, businesses: ['M01', 'M10'] }); shop = await signup({}, { businesses: ['M05'] }); f2 = await signup({}, { region_code: 'TH-40', district_code: 'TH-40-01' });
    const d = await dash(A); assert.deepEqual(minus(steps(d), steps(a0)), [2, 2, 0, 0, 0, 0]); assert.deepEqual(minus(steps(d, 'new'), steps(a0, 'new')), [2, 2, 0, 0, 0, 0]); assert.equal(d.totals.new_month - a0.totals.new_month, 2); assert.equal(month(d).members - month(a0).members, 2);
    for (const [k, v] of [['farmer', 1], ['transport', 1], ['seller', 1], ['coop', 0]]) assert.equal(n(d.types, k) - n(a0.types, k), v, k); assert.equal(n(d.sources, 'referral') - n(a0.sources, 'referral'), 1); assert.equal(n(d.sources, 'main_web') - n(a0.sources, 'main_web'), 1); assert.equal(d.sources.reduce((x, y) => x + y.n, 0), d.totals.members);
    await call(A.tok, 'POST', `/agent/followups/${f1.id}/contacts`, { kind: 'call', note: 'แนะนำแล้ว', introduced: true }); await call(shop.tok, 'PUT', '/membership/trainings/need', { need: 'want' }); const e = await dash(A); assert.deepEqual(minus(steps(e), steps(a0)), [2, 2, 1, 0, 0, 0]); assert.equal(e.totals.waiting_training - a0.totals.waiting_training, 1);
    assert.ok(!JSON.stringify(e).includes(tag)); await call(A.tok, 'GET', `/agent/member-dashboard?province=${B.prov}`, undefined, 404); await call(A.tok, 'GET', '/admin/member-dashboard', undefined, 403); await call(f1.tok, 'GET', `/agent/member-dashboard?province=${A.prov}`, undefined, 403); await call(ADMIN, 'GET', '/admin/member-dashboard?region=TH-99', undefined, 400);
  });

  await t.test('ธุรกรรมครั้งแรกและทำซ้ำ · ข้ามจังหวัดนับถูก · หนึ่งรายการนับครั้งเดียว', async () => {
    f1Id = jwt.decode((await call(f1.tok, 'POST', '/membership/activate', { id_number: id13('3') })).opened[0].session.access_token).subjectId; shopOrg = await open(shop, { trade_name: `ร้าน ${tag}` }); f2Id = await open(f2); await db.query(`UPDATE identity.organization SET kyb_status = 'Verified' WHERE org_id = $1`, [shopOrg]);
    let d = await dash(A); assert.deepEqual(minus(steps(d), steps(a0)), [2, 2, 2, 1, 0, 0], 'ผ่านการตรวจสอบแล้วนับว่าเลยขั้นแนะนำ');
    await order(shopOrg, f1Id, 1000); await order(shopOrg, f1Id, 9999, 'requested'); d = await dash(A); assert.deepEqual(minus(steps(d), steps(a0)), [2, 2, 2, 2, 2, 0]); assert.equal(d.totals.first_month - a0.totals.first_month, 2); assert.equal(month(d).value - month(a0).value, 1000); assert.equal(month(d).txns - month(a0).txns, 1); assert.equal(d.ways.within.value - a0.ways.within.value, 1000);
    await order(shopOrg, f2Id, 300); d = await dash(A); const b = await dash(B); const c = await nat(); assert.deepEqual(minus(steps(d), steps(a0)), [2, 2, 2, 2, 2, 1]); assert.deepEqual(minus(steps(b), steps(b0)), [1, 1, 1, 1, 1, 0]);
    assert.equal(month(d).value - month(a0).value, 1300); assert.equal(month(b).value - month(b0).value, 300); assert.equal(month(c).value - month(n0).value, 1300, 'ยอดประเทศนับครั้งเดียว'); assert.equal(month(c).txns - month(n0).txns, 2);
    assert.deepEqual([d.ways.sell_out.value - a0.ways.sell_out.value, b.ways.buy_out.value - b0.ways.buy_out.value, c.ways.cross.value - n0.ways.cross.value], [300, 300, 300]); const flow = (x) => (x.flows.find((y) => y.flow === 'marketplace') || { value: 0 }).value; assert.equal(flow(d) - flow(a0), 1300);
    for (const x of [d, b, c]) { const s = steps(x); assert.ok(s.every((v, i) => !i || v <= s[i - 1])); assert.ok(Math.abs(x.months.reduce((p, m) => p + m.value, 0) - x.flows.reduce((p, m) => p + m.value, 0)) < 0.01); }
  });

  await t.test('ย้ายจังหวัด: สมาชิกย้ายตาม รายการเก่าอยู่จังหวัดเดิม · รายการใหม่อยู่จังหวัดใหม่ · รายการเก่ากว่า 6 เดือนนับเป็นครั้งแรกแต่ไม่อยู่ในกราฟ', async () => {
    const a1 = await dash(A); const b1 = await dash(B); await call(ADMIN, 'POST', '/admin/region-direct', { subject_type: 'organization', subject_id: shopOrg, to_region: 'TH-40', to_district: null, note: 'ย้ายร้าน' });
    let a2 = await dash(A); let b2 = await dash(B); assert.equal(a2.totals.members - a1.totals.members, -1); assert.equal(b2.totals.members - b1.totals.members, 1); assert.equal(month(a2).value, month(a1).value); assert.equal(month(b2).value, month(b1).value); assert.equal(b2.totals.transacted - b1.totals.transacted, 1);
    await order(shopOrg, f2Id, 50); a2 = await dash(A); b2 = await dash(B); assert.equal(month(a2).value, month(a1).value); assert.equal(month(b2).value - month(b1).value, 50); assert.equal(b2.ways.within.value - b1.ways.within.value, 50);
    const x = await signup(); const xf = await open(x); const before = await dash(A); await order(shopOrg, xf, 70, 'fulfilled', 300); const after = await dash(A); assert.equal(after.totals.transacted - before.totals.transacted, 1); assert.equal(after.totals.first_month, before.totals.first_month); assert.deepEqual(after.months.map((m) => m.value), before.months.map((m) => m.value));
  });
});
