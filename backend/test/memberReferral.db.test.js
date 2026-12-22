/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 5 — ลิงก์แนะนำและแคมเปญ (grant_national_member_m5.sql)
 *  - รหัสอ่านออก MSK-COOP-001 ไม่ซ้ำแม้สร้างพร้อมกัน · รหัสเดิม 8 ตัวใช้ได้ · พิมพ์เล็ก/เว้นวรรคได้
 *  - ผู้เข้าชม → สมัคร → เปิดบริการ → ตรวจสอบแล้ว → ทำธุรกรรม → ทำซ้ำ และมูลค่า ตรงกับรายชื่อจริง
 *  - ธุรกรรมที่ผู้ซื้อผู้ขายมาจากลิงก์เดียวกันนับมูลค่าครั้งเดียว · ฝ่ายขายเห็นผลเฉพาะลิงก์ของตน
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

test('ระบบสมาชิกระดับประเทศ ช่วง 5', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `mr-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', AUTH_OTP_RESEND_S: '0', SMS_PROVIDER: 'log', STORAGE_ROOT: path.join(os.tmpdir(), `mr-${port}`), OSRM_URL: '' } });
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
    const r = await call(null, 'POST', '/auth/otp/request', { phone, purpose: 'signup' }, 200, { 'CF-Connecting-IP': `10.6.${Math.floor(ip / 250)}.${ip % 250}` }); await sleep(60);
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


  await free('TH-41'); const A = await partner('TH-44'); const B = await partner('TH-40'); const s1 = await staff(A, 'ขายหนึ่ง', 'agent.sales'); const s2 = await staff(A, 'ขายสอง', 'agent.sales');
  const mk = async (p, o = {}, tok = p.tok, code = 200) => { const r = await call(tok, 'POST', '/agent/invites', { province: p.prov, label: `งาน ${tag}`, ...o }, code); return r.invite || r; };
  const stats = async (p = A, tok = p.tok) => call(tok, 'GET', `/agent/invites/stats?province=${p.prov}`); const names = async (p, inv, tok = p.tok) => (await call(tok, 'GET', `/agent/followups?province=${p.prov}&stage=all&invite=${inv.invite_id}`)).members.map((m) => m.member_id).sort();
  let coop; let truck;

  await t.test('รหัสอ่านออก: จังหวัด-กลุ่ม-ลำดับ · สร้างพร้อมกันไม่ซ้ำ · ค่าผิดถูกปฏิเสธ · ไม่ระบุกลุ่มได้รหัสแบบเดิม', async () => {
    coop = await mk(A, { kind: 'COOP', goal: 50 }); assert.match(coop.code, /^MSK-COOP-\d{3}$/); assert.equal(coop.goal, 50); assert.match((await mk(B, { kind: 'TRAINING' })).code, /^KKN-TRAINING-\d{3}$/);
    const many = await Promise.all(Array.from({ length: 8 }, () => mk(A, { kind: 'TRUCK' }))); assert.equal(new Set(many.map((x) => x.code)).size, 8); [truck] = many; assert.match((await mk(A)).code, /^[A-Z2-9]{8}$/);
    for (const [o, f] of [[{ kind: 'X' }, 'kind'], [{ kind: 'coop' }, 'kind'], [{ kind: 'COOP', goal: 0 }, 'goal'], [{ kind: 'COOP', goal: 1.5 }, 'goal'], [{ kind: 'COOP', label: '' }, 'label']]) assert.equal((await mk(A, o, A.tok, 400)).field, f); // eslint-disable-line no-await-in-loop
    const d = await call(A.tok, 'GET', `/agent/invites?province=${A.prov}`); assert.match(d.invites.find((x) => x.is_default).code, /^MSK-PARTNER-\d{3}$/); assert.equal(d.kinds.length, 11); assert.equal(d.invites.find((x) => x.invite_id === coop.invite_id).kind, 'COOP');
    assert.equal((await one('SELECT count(*)::int AS n, count(DISTINCT abbr)::int AS d FROM registry.province WHERE abbr IS NOT NULL')).d, 77); const svg = await call(A.tok, 'POST', '/agent/qr', { text: `https://x.test/signup.html?ref=${coop.code}` }); assert.match(svg.svg, /<svg/);
  });

  await t.test('หน้าสมัคร: รหัสพิมพ์เล็กใช้ได้ เลือกธุรกิจไว้ให้ · นับผู้เข้าชม มีเพดานต่อ IP · รหัสปิดแล้วไม่นับ', async () => {
    const r = await call(null, 'GET', `/membership/referral/${truck.code.toLowerCase()}`); assert.deepEqual([r.valid, r.business, r.region_code, r.code], [true, 'M10', 'TH-44', truck.code]); for (const x of ['MSK-COOP-999', 'x', 'MSK--1']) assert.equal((await call(null, 'GET', `/membership/referral/${x}`)).valid, false); // eslint-disable-line no-await-in-loop
    const hit = (code, addr) => call(null, 'POST', `/membership/referral/${code}/visit`, {}, 204, { 'CF-Connecting-IP': addr }); await hit(coop.code, '10.5.0.1'); await hit(coop.code.toLowerCase(), '10.5.0.2'); await hit(coop.code, '10.5.0.2'); await hit('MSK-COOP-999', '10.5.0.1'); await hit("a'b", '10.5.0.1');
    assert.equal((await stats()).by[coop.invite_id].visits, 3); await db.query('UPDATE provincial.invite_visit_guard SET n = 200 WHERE invite_id = $1', [coop.invite_id]); await hit(coop.code, '10.5.0.2'); assert.equal((await stats()).by[coop.invite_id].visits, 3);
    assert.ok((await db.query('SELECT ip_hash FROM provincial.invite_visit_guard')).rows.every((x) => !x.ip_hash.includes('10.5.'))); const off = await mk(A, { kind: 'EVENT' }); await call(A.tok, 'POST', `/agent/invites/${off.invite_id}/active`, { active: false }); await hit(off.code, '10.5.0.9'); assert.equal((await stats()).by[off.invite_id].visits, 0);
  });

  let f1; let shop; let far; let hid;
  await t.test('กรวยของลิงก์ตรงกับรายชื่อจริงทุกขั้น', async () => {
    const ref = { referral_code: truck.code }; f1 = await signup({}, ref); shop = await signup({}, { ...ref, businesses: ['M05'] }); far = await signup({}, { ...ref, region_code: 'TH-41', district_code: null }); hid = await signup({ consent: false }, ref); await signup();
    let s = (await stats()).by[truck.invite_id]; assert.deepEqual([s.registered, s.activated, s.verified, s.transacted, s.repeated, s.value], [4, 0, 0, 0, 0, 0]);
    assert.deepEqual(await names(A, truck), [f1.id, shop.id].sort(), 'รายชื่อเฉพาะในจังหวัดที่ยินยอม'); await call(B.tok, 'GET', `/agent/followups?province=${B.prov}&invite=${truck.invite_id}`, undefined, 404); assert.equal((await call(ADMIN, 'GET', `/admin/member-queue?reason=all&stage=all&invite=${truck.invite_id}`)).total, 4);
    const o1 = await call(f1.tok, 'POST', '/membership/activate', { id_number: id13('3') }); const o2 = await call(shop.tok, 'POST', '/membership/activate', { id_number: id13('3'), trade_name: `ร้าน ${tag}` }); assert.ok(o1.opened.length && o2.opened.length);
    f1.farmer = jwt.decode(o1.opened[0].session.access_token).subjectId; shop.org = jwt.decode(o2.opened[0].session.access_token).subjectId; await db.query(`UPDATE identity.organization SET kyb_status = 'Verified' WHERE org_id = $1`, [shop.org]);
    s = (await stats()).by[truck.invite_id]; assert.deepEqual([s.registered, s.activated, s.verified], [4, 2, 1]);
  });

  await t.test('ธุรกรรม: สองฝั่งจากลิงก์เดียวกันนับมูลค่าครั้งเดียว · ครั้งแรกและทำซ้ำ · รายการที่ยังไม่จบไม่นับ', async () => {
    const listing = (await one(`INSERT INTO marketplace.product_listing (org_id, category, product_name, unit_price) VALUES ($1, 'fertilizer_hormone', 'ปุ๋ย', 100) RETURNING listing_id`, [shop.org])).listing_id;
    const order = (total, status, farmer = f1.farmer) => db.query(`INSERT INTO marketplace.product_order (listing_id, org_id, farmer_id, product_name, category, unit_price, price_unit, quantity, total_price, status, fulfilled_at) VALUES ($1, $2, $3, 'ปุ๋ย', 'fertilizer_hormone', $4::numeric, 'กระสอบ', 1, $4::numeric, $5::text, CASE WHEN $5::text = 'fulfilled' THEN now() END)`, [listing, shop.org, farmer, total, status]);
    await order(1000, 'fulfilled'); await order(700, 'requested'); let s = (await stats()).by[truck.invite_id]; assert.deepEqual([s.transacted, s.repeated, s.value], [2, 0, 1000]);
    await order(500, 'fulfilled'); s = await stats(); assert.deepEqual([s.by[truck.invite_id].transacted, s.by[truck.invite_id].repeated, s.by[truck.invite_id].value], [2, 2, 1500]); assert.equal(s.total.value, 1500); assert.equal(s.total.registered, 4);
    // ผู้ซื้อมาจากลิงก์อื่น: ทั้งสองลิงก์ได้มูลค่า แต่ผลรวมนับรายการเดียวครั้งเดียว
    const g = await signup({}, { referral_code: coop.code }); const o = await call(g.tok, 'POST', '/membership/activate', { id_number: id13('3') }); await order(200, 'fulfilled', jwt.decode(o.opened[0].session.access_token).subjectId); s = await stats(); assert.equal(s.by[coop.invite_id].value, 200); assert.equal(s.by[truck.invite_id].value, 1700); assert.equal(s.total.value, 1700);
    // เทียบกับการนับตรงจากตาราง
    const direct = await one(`SELECT count(DISTINCT a.member_id)::int AS n FROM membership.registration r JOIN membership.member_account a USING (member_id) JOIN marketplace.product_order p ON p.status = 'fulfilled' AND (p.farmer_id = a.subject_id OR p.org_id = a.subject_id) WHERE r.invite_id = $1`, [truck.invite_id]); assert.equal(direct.n, s.by[truck.invite_id].transacted);
  });

  await t.test('ฟอร์มเดิมใช้รหัสใหม่ได้ · เลขที่รวมเข้าเลขเดิมไม่นับ · ฝ่ายขายเห็นผลเฉพาะลิงก์ของตน · ส่วนกลางเห็นทุกลิงก์', async () => {
    const own = await mk(A, { kind: 'FARMER' }, s1.tok); await call(null, 'POST', '/auth/register', { full_name: `ฟอร์มเดิม ${tag}`, phone: `09${digits(8)}`, national_id: id13('1'), region_code: 'TH-44', district_code: 'TH-44-01', referral_code: own.code.toLowerCase() }, 201);
    const mine = await stats(A, s1.tok); assert.equal(mine.by[own.invite_id].registered, 1); assert.equal(mine.by[own.invite_id].activated, 1); assert.equal(mine.by[truck.invite_id], undefined); assert.equal((await stats(A, s2.tok)).by[own.invite_id], undefined); await call(s2.tok, 'GET', `/agent/followups?province=${A.prov}&invite=${own.invite_id}`, undefined, 404);
    const x = await signup({}, { referral_code: own.code }); await db.query(`UPDATE membership.member SET status = 'merged', merged_into = $2 WHERE member_id = $1`, [x.id, f1.id]); assert.equal((await stats()).by[own.invite_id].registered, 1); await db.query(`UPDATE membership.member SET status = 'active', merged_into = NULL WHERE member_id = $1`, [x.id]);
    const d = await call(ADMIN, 'GET', `/admin/campaigns?q=${encodeURIComponent(tag)}&region=TH-44&kind=TRUCK`); assert.equal(d.count, 8); assert.equal(d.total.registered, 4); assert.equal(d.invites.find((i) => i.code === truck.code).stats.value, 1700); assert.ok(!JSON.stringify(d).includes(f1.id)); await call(A.tok, 'GET', '/admin/campaigns', undefined, 403);
  });

  await t.test('ทุกบริการที่นับธุรกรรมใช้คำสั่งที่รันได้จริง', async () => {
    const { FLOWS } = require('../src/lib/memberTxn'); // eslint-disable-line global-require
    for (const k of Object.keys(FLOWS)) { const r = await db.query(`SELECT * FROM (${FLOWS[k].sql}) s(ref, at, amount, buyer_type, buyer_id, seller_type, seller_id) LIMIT 1`); assert.equal(r.fields.length, 7, k); } // eslint-disable-line no-await-in-loop
  });
});
