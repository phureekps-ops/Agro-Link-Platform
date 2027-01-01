/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 2 — หน้าสมัครเดียว (grant_national_member_m2.sql)
 *  - OTP สมัคร → เลขสมาชิก (ยังไม่มีบัญชี) → เปิดบริการด้วยเลขบัตร → บัญชีเกษตรกร + กิจการใต้เลขเดิม ใช้เบอร์เดิมเข้าสู่ระบบ
 *  - ช่องทางสมัคร: เว็บหลัก หน้าเว็บจังหวัด รหัสแนะนำ เจ้าหน้าที่ช่วยสมัคร · จังหวัดหลักเป็นของสมาชิก
 *  - กันซ้ำ: เบอร์/เลขบัตรที่มีบัญชีแล้ว · token ใช้ครั้งเดียว · session 'member' เข้าได้เฉพาะหน้าสมาชิก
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

test('ระบบสมาชิกระดับประเทศ ช่วง 2', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const by3 = /3\[0-9\]/.test(((await db.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'member_business_code_check'`)).rows[0] || {}).d || '');
  const JWT_SECRET = `ms-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const start = async (p, env) => {
    const s = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(p), NODE_ENV: 'test', JWT_SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', AUTH_OTP_RESEND_S: '0', STORAGE_ROOT: path.join(os.tmpdir(), `ms-${p}`), OSRM_URL: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    s.log = ''; s.stdout.on('data', (d) => { s.log += d; }); s.stderr.on('data', (d) => { s.log += d; });
    for (let i = 0; i < 100 && !/listening on port/.test(s.log); i += 1) await sleep(100);
    assert.match(s.log, /listening on port/); return s;
  };
  const srv = await start(port, { SMS_PROVIDER: 'log' }); await sleep(400);
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(srv.log); srv.kill(); await db.end(); });

  // ใช้ IP คนละค่าต่อคำขอ OTP (จำกัดต่อ IP ทดสอบแยก)
  let ip = 0;
  async function call(token, method, p, body, expect = 200, headers = {}, b = base) {
    const res = await fetch(b + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`); return json;
  }
  await db.query(`DELETE FROM authn.otp_challenge`);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0]; const tag = `t${crypto.randomBytes(3).toString('hex')}`; const newPhone = () => `08${digits(8)}`; const e164 = (p) => `+66${p.slice(1)}`;
  async function otp(phone, purpose, { tok, body = {} } = {}) {
    ip += 1; const r = await call(tok, 'POST', '/auth/otp/request', { phone, purpose, ...body }, 200, { 'CF-Connecting-IP': `10.9.${Math.floor(ip / 250)}.${ip % 250}` });
    await sleep(60); const code = [...srv.log.matchAll(new RegExp(`to=\\${e164(phone)} .*?: (\\d{6})`, 'g'))].pop()[1];
    return call(tok, 'POST', '/auth/otp/verify', { challenge_id: r.challenge_id, code });
  }
  const form = (o = {}) => ({ member_type: 'individual', name: `สมชาย ${tag}`, region_code: 'TH-44', district_code: 'TH-44-01', businesses: ['M01', 'M05'], interests: ['MARKETPLACE'], consents: { terms: true, privacy: true, partner_contact: true }, ...o });
  const signup = async (o, { tok, phone = newPhone(), code = 200, body } = {}) => { const v = await otp(phone, 'signup', { tok, body }); return { phone, ...(await call(tok, 'POST', '/membership/register', { ...form(o), signup_token: v.signup_token }, code)) }; };
  const me = (tok) => call(tok, 'GET', '/membership/me');

  // พันธมิตรจังหวัดมหาสารคาม
  const prov = await one(`SELECT province_code FROM registry.province WHERE iso_code = 'TH-44'`); await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [prov.province_code]);
  const agent = crypto.randomUUID(); await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'ProvincialAgent', $2, $3, 'Verified', 'TH-44')`, [agent, `พันธมิตร ${tag}`, id13('0')]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [agent]); await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'ProvincialAgent', 'Verified')`, [agent]);
  await db.query(`INSERT INTO provincial.territory (province_code, agent_org_id, status, starts_on, created_by) VALUES ($1, $2, 'active', current_date, 'test')`, [prov.province_code, agent]);
  const AG = jwt.sign({ subjectType: 'organization', subjectId: agent }, JWT_SECRET); const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const page = (await call(AG, 'GET', `/agent/invites?province=${prov.province_code}`)).invites.find((i) => i.is_default).code; const camp = (await call(AG, 'POST', '/agent/invites', { province: prov.province_code, label: 'ประชุมสหกรณ์' })).invite.code;

  let A1; const nid = id13('3');
  await t.test('สมัครด้วย OTP → เลขสมาชิก ยังไม่มีบัญชี · ความยินยอมและช่องทางถูกบันทึก', async () => {
    const o = await call(null, 'GET', '/membership/signup-options'); assert.equal(o.open, true); assert.equal(o.businesses.length, by3 ? 31 : 30); assert.equal(o.offices['TH-44'], `พันธมิตร ${tag}`); assert.equal(o.offices['TH-10'], undefined); assert.equal(o.consents.length, 4);
    A1 = await signup(); assert.match(A1.member_code, /^AGL-/); assert.equal(A1.session.subject_type, 'member'); assert.equal(A1.member_id, undefined);
    const m = await me(A1.session.access_token); assert.equal(m.accounts.length, 0); assert.equal(m.member.verification, 'contact'); assert.deepEqual(m.businesses.map((b) => [b.code, b.status]), [['M01', 'not_activated'], ['M05', 'not_activated']]); assert.deepEqual(m.interests, ['MARKETPLACE']); assert.deepEqual(m.activation, { id: 'national', trade_name: true, full_name: false, cooperative: false, district: false });
    assert.deepEqual(m.consents.filter((c) => c.granted).map((c) => c.purpose), ['terms', 'privacy', 'partner_contact']); assert.ok(m.consents.every((c) => c.answered_at));
    const r = await one(`SELECT m.source, m.phone, r.channel, r.invite_id FROM membership.member m JOIN membership.registration r USING (member_id) WHERE m.member_code = $1`, [A1.member_code]); assert.deepEqual(r, { source: 'main_web', phone: e164(A1.phone), channel: 'main_web', invite_id: null });
  });

  await t.test('session ของสมาชิกที่ยังไม่เปิดบริการใช้ได้เฉพาะหน้าสมาชิก', async () => {
    const tok = A1.session.access_token;
    for (const p of ['/farmer/dashboard', '/buyer/dashboard', '/admin/members', '/support/conversation', '/organization/roles', '/agent/me', '/membershipx']) { const r = await fetch(base + p, { headers: { Authorization: `Bearer ${tok}` } }); assert.ok([403, 404].includes(r.status), `${p} ${r.status}`); }
    const p = await call(tok, 'GET', '/auth/my-portals'); assert.deepEqual(p.portals.map((x) => x.url), ['member.html']); assert.equal((await call(tok, 'GET', '/auth/identities')).identities.length, 1);
    assert.equal((await call(tok, 'POST', '/membership/link-code', {}, 409)).error, 'activate_first');
    const l = await otp(A1.phone, 'login'); assert.equal(l.subject_type, 'member'); // กลับมาเข้าสู่ระบบด้วยเบอร์เดิมได้
  });

  await t.test('ตรวจข้อมูลฝั่งเซิร์ฟเวอร์ · token ใช้ครั้งเดียว', async () => {
    const v = await otp(newPhone(), 'signup'); const put = (o, code, field) => call(null, 'POST', '/membership/register', { ...form(o), signup_token: v.signup_token }, code).then((r) => { if (field) assert.equal(r.field, field); return r; });
    await put({ name: 'ก' }, 400, 'name'); await put({ region_code: 'TH-99' }, 400, 'region_code'); await put({ district_code: 'TH-40-01' }, 400, 'district_code'); await put({ businesses: [] }, 400, 'businesses'); await put({ businesses: ['M02'] }, 400, 'businesses');
    await put({ businesses: ['M99'] }, 400, 'businesses'); await db.query(`INSERT INTO membership.member_business (member_id, code) SELECT member_id, 'M19' FROM membership.member LIMIT 1`); await db.query(`DELETE FROM membership.member_business WHERE code = 'M19'`); await put({ businesses: ['M18'] }, 400, 'business_note'); await put({ interests: ['X'] }, 400, 'interests'); await put({ email: 'x' }, 400, 'email'); await put({ member_type: 'admin' }, 400, 'member_type'); await put({ member_type: 'organization', businesses: ['M02'] }, 400, 'contact_name');
    assert.equal((await put({ consents: { terms: true } }, 400)).error, 'consent_required'); await call(null, 'POST', '/membership/register', { ...form(), signup_token: 'x' }, 401);
    await put({ district_code: null }, 200); assert.equal((await put({}, 409)).error, 'signup_used');
    for (const phone of ['021234567', '+15551234567']) await call(null, 'POST', '/auth/otp/request', { phone, purpose: 'signup' }, 400);
  });

  let farmer; let shop;
  await t.test('เปิดบริการด้วยเลขบัตรครั้งเดียว → บัญชีเกษตรกรและกิจการใต้เลขเดิม · เบอร์เดิมเข้าได้ทั้งสองบัญชี', async () => {
    const tok = A1.session.access_token; for (const x of [undefined, '123', id13('0'), `${nid.slice(0, 12)}${(Number(nid[12]) + 1) % 10}`]) assert.equal((await call(tok, 'POST', '/membership/activate', { id_number: x }, 400)).error, 'invalid_id_number');
    const r = await call(tok, 'POST', '/membership/activate', { id_number: nid, trade_name: `ร้านสมชาย ${tag}` });
    assert.equal(r.member.member_code, A1.member_code); assert.equal(r.member.name, `สมชาย ${tag}`); assert.equal(r.accounts.length, 2); assert.deepEqual(r.opened.map((x) => x.storage_key), ['agrolink_farmer_session', 'agrolink_inputsupplier_session']); assert.ok(r.opened.every((x) => !x.claim));
    assert.deepEqual(r.businesses.map((b) => b.status), ['review', 'review']); [farmer, shop] = r.opened.map((x) => x.session.access_token);
    assert.equal((await me(farmer)).member.member_code, A1.member_code); assert.equal((await me(shop)).member.member_code, A1.member_code); assert.equal((await call(farmer, 'GET', '/auth/my-portals')).portals[0].key, 'farmer');
    assert.equal((await one('SELECT count(*)::int AS n FROM membership.member WHERE display_name = $1', [`ร้านสมชาย ${tag}`])).n, 0, 'ร้านไม่ได้เลขแยก');
    const l = await otp(A1.phone, 'login'); assert.equal(l.select_required, true); assert.deepEqual(l.accounts.map((a) => a.subject_type).sort(), ['farmer', 'organization']);
    assert.equal((await call(tok, 'POST', '/membership/activate', { id_number: nid }, 409)).error, 'nothing_to_activate');
    // บัญชีหลักเป็นร้าน: ทีมงานแก้จังหวัด → จังหวัดสมาชิกตาม แต่ชื่อยังเป็นชื่อคน
    const y = await signup({ name: `มานะ ${tag}`, businesses: ['M05'] }); const n = id13('6'); await call(y.session.access_token, 'POST', '/membership/activate', { id_number: n, trade_name: `ร้านมานะ ${tag}` });
    await call(ADMIN, 'POST', '/admin/region-direct', { subject_type: 'organization', subject_id: (await one('SELECT org_id FROM identity.organization WHERE tax_id = $1', [n])).org_id, to_region: 'TH-41', to_district: null, note: 'ทดสอบ' });
    assert.deepEqual(await one('SELECT display_name, region_code FROM membership.member WHERE member_code = $1', [y.member_code]), { display_name: `มานะ ${tag}`, region_code: 'TH-41' });
  });

  await t.test('ลานรับซื้อพืชผล (M20): สมัครด้วย OTP → เปิดพอร์ทัลผู้รับซื้อ · ไม่ถูกนับเป็นสมาชิกทั่วไป', async () => {
    const o = await call(null, 'GET', '/membership/signup-options'); assert.equal(o.businesses.find((b) => b.code === 'M20').th, 'ลานรับซื้อพืชผล');
    const y = await signup({ name: `ลานรุ่งเรือง ${tag}`, businesses: ['M20'] }); const n = id13('6'); const a = await call(y.session.access_token, 'POST', '/membership/activate', { id_number: n, trade_name: `ลานรุ่งเรือง ${tag}` });
    assert.deepEqual([a.opened[0].url, a.businesses.map((b) => `${b.code}:${b.status}`)], ['buyer/dashboard.html', ['M20:review']]);
    const row = (await require('../src/lib/workosGroups').summary(db)).counts.M20; assert.ok(row.total >= 1); // eslint-disable-line global-require
  });

  await t.test('โรงงานอาหารสัตว์ (M28): มีให้เลือกทั้งบุคคลและนิติบุคคล · สมัคร OTP และฟอร์มเดิมเข้าพอร์ทัลโรงงาน · ไม่ถูกนับเป็นสมาชิกทั่วไป', async () => {
    const o = await call(null, 'GET', '/membership/signup-options'); const f = o.businesses.find((b) => b.code === 'M28'); assert.deepEqual([f.th, f.who], ['โรงงานอาหารสัตว์', ['individual', 'organization']]);
    const y = await signup({ member_type: 'organization', contact_name: 'สมชาย', name: `อาหารสัตว์รุ่งเรือง ${tag}`, businesses: ['M28'] }); const a = await call(y.session.access_token, 'POST', '/membership/activate', { id_number: id13('0') });
    assert.deepEqual([a.opened[0].url, a.opened[0].storage_key, a.businesses.map((b) => `${b.code}:${b.status}`)], ['ricetrade/feed-mill.html', 'agrolink_ricetrade_session', ['M28:review']]);
    const keys = async (tok) => (await call(tok, 'GET', '/auth/my-portals')).portals.map((p) => `${p.key}:${p.status}`); const g = await call(null, 'POST', '/auth/org-register', { org_name: `โรงงานอาหารสัตว์ ${tag}`, tax_id: id13('0'), org_type: 'Buyer', region_code: 'TH-44', district_code: 'TH-44-01', business_code: 'M28' }, 201); assert.deepEqual(await keys(g.access_token), ['feedmill:pending', 'buyer:pending']);
    await db.query(`UPDATE identity.organization SET kyb_status = 'Verified' WHERE org_id = $1`, [g.subject_id]); await db.query(`UPDATE identity.organization_role SET status = 'Verified' WHERE org_id = $1`, [g.subject_id]); assert.deepEqual(await keys(g.access_token), ['feedmill:ready', 'buyer:ready']);
    const row = (await require('../src/lib/workosGroups').summary(db)).counts.M28; assert.ok(row.total >= 1); // eslint-disable-line global-require
  });

  await t.test('โรงงานแป้งมัน (M29) และโรงงานแปรรูปผักผลไม้ (M30): เข้าพอร์ทัลของตน · M30 ขึ้นในหน้าสมัครเมื่อรัน by3 แล้ว ก่อนรันฟอร์มเดิมยังสมัครได้', async () => {
    const o = await call(null, 'GET', '/membership/signup-options'); assert.deepEqual(['M29', 'M30'].map((c) => (o.businesses.find((b) => b.code === c) || {}).th), ['โรงงานแป้งมัน', by3 ? 'โรงงานแปรรูปผักผลไม้' : undefined]);
    for (const [code, key, url] of [['M29', 'starchmill', 'ricetrade/starch-mill.html'], ['M30', 'produceplant', 'ricetrade/produce-plant.html']]) { /* eslint-disable no-await-in-loop */
      const ok = code === 'M29' || by3; const g = await call(null, 'POST', '/auth/org-register', { org_name: `โรงงาน ${code} ${tag}`, tax_id: id13('0'), org_type: 'Buyer', region_code: 'TH-44', district_code: 'TH-44-01', business_code: code }, 201); assert.deepEqual((await call(g.access_token, 'GET', '/auth/my-portals')).portals.map((p) => p.key), ok ? [key, 'buyer'] : ['buyer']); if (!ok) continue;
      const y = await signup({ name: `โรงงานสมัครเอง ${code} ${tag}`, businesses: [code] }); const a = await call(y.session.access_token, 'POST', '/membership/activate', { id_number: id13('4'), trade_name: `โรงงาน ${code} ${tag}` }); assert.deepEqual([a.opened[0].url, a.opened[0].storage_key], [url, 'agrolink_ricetrade_session']);
    } /* eslint-enable no-await-in-loop */
  });

  await t.test('รถไฟ เรือ อากาศ (M21–M23): ทั้งสมัคร OTP และฟอร์มเดิมเข้าพอร์ทัลของตน · บุคคลธรรมดาเลือกไม่ได้', async () => {
    const o = await call(null, 'GET', '/membership/signup-options'); assert.deepEqual(['M21', 'M22', 'M23'].map((c) => o.businesses.find((b) => b.code === c).th), ['ผู้ให้บริการรถไฟ', 'สายการเดินเรือ', 'สายการบิน']);
    const v = await otp(newPhone(), 'signup'); await call(null, 'POST', '/membership/register', { ...form({ businesses: ['M21'] }), signup_token: v.signup_token }, 400);
    const y = await signup({ member_type: 'organization', contact_name: 'สมชาย', name: `เดินรถสินค้า ${tag}`, businesses: ['M21'] }); const tax = id13('0'); const a = await call(y.session.access_token, 'POST', '/membership/activate', { id_number: tax });
    assert.deepEqual([a.opened[0].url, a.opened[0].storage_key, a.businesses.map((b) => `${b.code}:${b.status}`)], ['rail.html', 'agrolink_carrier_session', ['M21:review']]);
    const portals = async (tok) => (await call(tok, 'GET', '/auth/my-portals')).portals.map((p) => `${p.key}:${p.status}`); assert.equal((await portals(a.opened[0].session.access_token))[0], 'rail:pending');
    await call(ADMIN, 'POST', `/admin/organizations/${(await one('SELECT org_id FROM identity.organization WHERE tax_id = $1', [tax])).org_id}/kyb-status`, { kyb_status: 'Verified' }); assert.equal((await portals(a.opened[0].session.access_token))[0], 'rail:ready');
    const f = { org_name: `สายเดินเรือ ${tag}`, tax_id: id13('0'), org_type: 'Logistics', region_code: 'TH-44', district_code: 'TH-44-01', business_code: 'M22' }; const c = await call(null, 'POST', '/auth/org-register', f, 201); assert.equal((await portals(c.access_token))[0], 'ocean:pending'); const label = async (tok) => (await call(tok, 'GET', '/organization/roles')).roles.find((x) => x.role_type === 'Logistics').label_th; assert.equal(await label(c.access_token), 'สายการเดินเรือ');
    for (const x of [{ business_code: 'M10' }, { business_code: 'M99' }, { org_type: 'Buyer' }]) assert.equal((await call(null, 'POST', '/auth/org-register', { ...f, tax_id: id13('0'), ...x }, 400)).error, 'invalid_business_code'); // eslint-disable-line no-await-in-loop
    const sh = await call(null, 'POST', '/auth/org-register', { ...f, tax_id: id13('0'), business_code: 'M24' }, 201); assert.deepEqual([(await portals(sh.access_token))[0], await label(sh.access_token)], ['shipping:pending', 'ชิปปิ้ง/บริการนำเข้าส่งออก']); await db.query(`UPDATE identity.organization SET kyb_status = 'Verified' WHERE org_id = $1`, [sh.subject_id]); await db.query(`UPDATE identity.organization_role SET status = 'Verified' WHERE org_id = $1`, [sh.subject_id]); assert.deepEqual(await portals(sh.access_token), ['shipping:ready', 'logistics:ready']);
    const so = await call(null, 'POST', '/auth/org-register', { ...f, tax_id: id13('3'), business_code: 'M25' }, 201); assert.deepEqual([await portals(so.access_token), await label(so.access_token)], [['independent:ready', 'logistics:pending'], 'ผู้ให้บริการขนส่งอิสระ']); const si = await signup({ name: `ขับรถเอง ${tag}`, businesses: ['M25'] }); const sa = await call(si.session.access_token, 'POST', '/membership/activate', { id_number: id13('5'), trade_name: `ขับรถเอง ${tag}` }); assert.deepEqual([sa.opened[0].url, sa.businesses.map((b) => b.code)], ['independent-driver.html', ['M25']]);
    const plain = await call(null, 'POST', '/auth/org-register', { ...f, tax_id: id13('0'), business_code: undefined }, 201); assert.deepEqual(await portals(plain.access_token), ['logistics:pending']); assert.equal(await label(plain.access_token), 'ผู้ให้บริการขนส่งทางบก');
    const g = (await require('../src/lib/workosGroups').summary(db)).counts; assert.ok(g.M21.total >= 1 && g.M22.total >= 1); // eslint-disable-line global-require
  });

  await t.test('ที่พัก รถเช่า ร้านค้า และปัจจัยการผลิต: บทบาทเดียวกันแต่คนละพอร์ทัล', async () => {
    const f = { org_name: `แยกพอร์ทัล ${tag}`, region_code: 'TH-44', district_code: 'TH-44-01' }; const keys = async (org_type, business_code) => { const r = await call(null, 'POST', '/auth/org-register', { ...f, tax_id: id13('0'), org_type, business_code }, 201); return (await call(r.access_token, 'GET', '/auth/my-portals')).portals.map((p) => p.key).join(); };
    assert.equal(await keys('BookingProvider', 'M26'), 'rental'); assert.equal(await keys('BookingProvider', 'M19'), 'booking'); assert.equal(await keys('BookingProvider'), 'booking,rental');
    assert.equal(await keys('InputSupplier', 'M05'), 'merchant,inputsupplier'); assert.equal(await keys('InputSupplier', 'M27'), 'inputsupplier,merchant'); assert.equal(await keys('SeafoodSupplier'), 'merchant');
    const s = await signup({ name: `รถเช่า ${tag}`, businesses: ['M26'] }); const a = await call(s.session.access_token, 'POST', '/membership/activate', { id_number: id13('7'), trade_name: `รถเช่า ${tag}` }); assert.deepEqual([a.opened[0].url, a.businesses.map((b) => b.code)], ['rental/dashboard.html', ['M26']]);
  });

  await t.test('เบอร์ที่มีบัญชีแล้ว: เสนอเข้าบัญชีเดิม ไม่ออกเลขใหม่ · นิติบุคคลใช้เบอร์ผู้ดูแลได้', async () => {
    const v = await otp(A1.phone, 'signup'); assert.equal(v.person_exists, true); assert.equal(v.existing.accounts.length, 2);
    assert.equal((await call(null, 'POST', '/membership/register', { ...form(), signup_token: v.signup_token }, 409)).error, 'phone_has_account');
    const c = await call(null, 'POST', '/membership/register', { ...form({ member_type: 'organization', name: `บจก.สมชาย ${tag}`, contact_name: 'สมชาย', businesses: ['M10', 'M12', 'M14'] }), signup_token: v.signup_token });
    const tax = id13('0'); await call(c.session.access_token, 'POST', '/membership/activate', { id_number: id13('3') }, 400); const r = await call(c.session.access_token, 'POST', '/membership/activate', { id_number: tax });
    assert.equal(r.opened.length, 1); assert.equal(r.member.member_type, 'organization'); const roles = (await db.query(`SELECT role_type, status FROM identity.organization_role JOIN identity.organization USING (org_id) WHERE tax_id = $1 ORDER BY 1`, [tax])).rows; assert.deepEqual(roles.map((x) => `${x.role_type}:${x.status}`), ['Lender:Pending', 'Logistics:Pending', 'MachineryService:Pending']);
    // ทีมงานอนุมัติ KYB = บทบาทหลัก แล้วอนุมัติบทบาทเพิ่มแยก
    const org = (await one('SELECT org_id FROM identity.organization WHERE tax_id = $1', [tax])).org_id; await call(ADMIN, 'POST', `/admin/organizations/${org}/kyb-status`, { kyb_status: 'Verified' }); await call(ADMIN, 'POST', `/admin/organizations/${org}/roles/MachineryService/status`, { status: 'Verified' });
    const st = Object.fromEntries((await me(r.opened[0].session.access_token)).businesses.map((b) => [b.code, b.status])); assert.deepEqual(st, { M10: 'active', M12: 'active', M14: 'review' });
    // บุคคลที่ใช้เบอร์เดียวกัน (ยืนยันด้วย OTP) เห็นบริษัทเป็นบัญชีที่แนะนำให้เชื่อม
    const f = jwt.verify(farmer, JWT_SECRET); const s = (await call(jwt.sign({ subjectType: 'farmer', subjectId: f.subjectId, typ: 'access', amr: ['otp'] }, JWT_SECRET), 'GET', '/membership/me')).suggestions; assert.deepEqual(s.map((x) => x.result), ['manage']);
  });

  await t.test('เลขบัตรที่มีบัญชีอยู่แล้ว → ไม่สร้างซ้ำ ใช้รหัสเชื่อมแล้วกลับไปใช้เลขเดิม · เบอร์ใหม่ไม่ได้สิทธิ์เข้าบัญชีเดิม', async () => {
    const x = await signup({ name: `สมชายอีกเบอร์ ${tag}`, businesses: ['M01', 'M12'], consents: { terms: true, privacy: true } }); const tok = x.session.access_token;
    assert.equal((await call(tok, 'POST', '/membership/activate', { id_number: nid }, 409)).error, 'id_has_account'); assert.equal((await me(tok)).accounts.length, 0, 'ล้มเหลวแล้วไม่เหลือบัญชีครึ่ง ๆ');
    const code = (await call(farmer, 'POST', '/membership/link-code', {})).code; const pv = await call(tok, 'POST', '/membership/link/preview', { code }); assert.equal(pv.member_code, A1.member_code);
    assert.equal((await call(tok, 'POST', '/membership/link', { code })).relogin, true); await call(tok, 'GET', '/membership/me', undefined, 401);
    const m = await me(farmer); assert.ok(m.member.previous_codes.includes(x.member_code)); assert.ok(m.businesses.some((b) => b.code === 'M12' && b.status === 'not_activated')); assert.equal(m.consents.find((c) => c.purpose === 'partner_contact').granted, false, 'เลขใดปฏิเสธ = ไม่ยินยอม');
    await call(null, 'POST', '/auth/otp/request', { phone: x.phone, purpose: 'login' }); assert.equal((await one(`SELECT count(*)::int AS n FROM authn.login_identity WHERE value = $1 AND revoked_at IS NULL`, [e164(x.phone)])).n, 0);
  });

  await t.test('เกษตรกรเดิมเพิ่มประเภทธุรกิจในเลขเดิม · เลขบัตรต้องตรง · มีองค์กรแล้ว = ขอเพิ่มบทบาท', async () => {
    const n2 = id13('5'); const f = await call(null, 'POST', '/auth/register', { full_name: `มานี ${tag}`, phone: newPhone(), national_id: n2, region_code: 'TH-40', district_code: 'TH-40-01' }, 201); const tok = f.access_token;
    let m = await me(tok); assert.deepEqual(m.businesses.map((b) => [b.code, b.status]), [['M01', 'review']]); const code = m.member.member_code;
    assert.equal((await call(tok, 'PUT', '/membership/businesses', { businesses: ['M10'] }, 409)).error, 'business_in_use'); await call(tok, 'PUT', '/membership/businesses', { businesses: ['M01', 'M02'] }, 400);
    m = await call(tok, 'PUT', '/membership/businesses', { businesses: ['M01', 'M10', 'M16'], interests: ['DAIRY'] }); assert.deepEqual(m.businesses.map((b) => b.status), ['review', 'not_activated', 'contact']);
    assert.equal((await call(tok, 'POST', '/membership/activate', { id_number: n2 }, 409)).error, 'verify_channel_first'); // บัญชีเดิมที่ยังไม่ผูกเบอร์/LINE
    await db.query(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value) VALUES ('farmer', $1, 'phone', $2)`, [f.subject_id, e164(newPhone())]);
    assert.equal((await call(tok, 'POST', '/membership/activate', { id_number: id13('5') }, 409)).error, 'id_mismatch');
    m = await call(tok, 'POST', '/membership/activate', { id_number: n2, trade_name: `ขนส่งมานี ${tag}` }); assert.equal(m.member.member_code, code); assert.equal(m.accounts.length, 2); assert.equal(m.opened.length, 1);
    await call(tok, 'PUT', '/membership/businesses', { businesses: ['M01', 'M10', 'M16', 'M04'] }); m = await call(tok, 'POST', '/membership/activate', {}); assert.equal(m.opened.length, 0); assert.equal(m.businesses.find((b) => b.code === 'M04').status, 'review');
  });

  await t.test('ช่องทางสมัคร: หน้าเว็บจังหวัด รหัสแนะนำ รหัสผิด · จังหวัดหลักเป็นของสมาชิก · นับผู้ชวนครั้งเดียวต่อคน', async () => {
    const src = async (code) => one(`SELECT r.channel, r.page_province, m.region_code, i.code FROM membership.registration r JOIN membership.member m USING (member_id) LEFT JOIN provincial.invite i USING (invite_id) WHERE m.member_code = $1`, [code]);
    assert.deepEqual(await src((await signup({ page_province: 'TH-44', referral_code: page })).member_code), { channel: 'provincial_web', page_province: 'TH-44', region_code: 'TH-44', code: page });
    assert.deepEqual(await src((await signup({ page_province: 'TH-30' })).member_code), { channel: 'provincial_web', page_province: 'TH-30', region_code: 'TH-44', code: null });
    assert.deepEqual(await call(null, 'GET', `/membership/referral/${camp.toLowerCase()}`), { valid: true, code: camp, agent_name: `พันธมิตร ${tag}`, province: 'มหาสารคาม', region_code: 'TH-44', business: null }); assert.equal((await call(null, 'GET', '/membership/referral/NOPE99')).valid, false);
    assert.deepEqual((await src((await signup({ referral_code: 'NOPE99' })).member_code)).channel, 'main_web');
    const x = await signup({ referral_code: camp, region_code: 'TH-40', district_code: 'TH-40-01' }); assert.deepEqual(await src(x.member_code), { channel: 'referral', page_province: null, region_code: 'TH-40', code: camp });
    await call(x.session.access_token, 'POST', '/membership/activate', { id_number: id13('1') }); const inv = (await call(AG, 'GET', `/agent/invites?province=${prov.province_code}`)).invites.find((i) => i.code === camp); assert.equal(inv.signups, 1); assert.equal(inv.waiting, 0);
  });

  await t.test('เจ้าหน้าที่ช่วยสมัคร: ต้องเป็นพันธมิตรเจ้าของรหัส · ไม่ได้ session ของสมาชิก', async () => {
    const r = await signup({ assisted: true, referral_code: camp }, { tok: AG, body: { assisted: true } }); assert.equal(r.session, undefined); assert.match(r.member_code, /^AGL-/);
    assert.deepEqual(await one(`SELECT r.channel, r.assisted_by, (SELECT channel FROM membership.consent c WHERE c.member_id = m.member_id LIMIT 1) AS cc FROM membership.registration r JOIN membership.member m USING (member_id) WHERE m.member_code = $1`, [r.member_code]), { channel: 'staff', assisted_by: `org:${agent}`, cc: 'assisted_signup' });
    const v = await otp(newPhone(), 'signup'); const b = { ...form({ assisted: true, referral_code: camp }), signup_token: v.signup_token };
    await call(null, 'POST', '/membership/register', b, 401); await call(farmer, 'POST', '/membership/register', b, 403); await call(shop, 'POST', '/membership/register', b, 403); await call(AG, 'POST', '/membership/register', { ...b, referral_code: 'NOPE99' }, 400);
    await call(null, 'POST', '/auth/otp/request', { phone: newPhone(), purpose: 'signup', assisted: true }, 401);
  });

  await t.test('สหกรณ์: เลขทะเบียนบังคับ เป็นประเภทหลัก · ประเภทที่ยังไม่มีพอร์ทัล = ทีมงานติดต่อ', async () => {
    const x = await signup({ member_type: 'organization', name: `สหกรณ์ ${tag}`, contact_name: 'ผู้จัดการ', businesses: ['M10', 'M02', 'M16'], email: `coop-${tag}@example.com` }); const tok = x.session.access_token; const tax = id13('0');
    assert.equal((await call(tok, 'POST', '/membership/activate', { id_number: tax }, 400)).field, 'cooperative_registration_no'); const r = await call(tok, 'POST', '/membership/activate', { id_number: tax, cooperative_registration_no: `ก-${tag}`, member_count_reported: 120 });
    const o = await one('SELECT org_type, notify_email FROM identity.organization WHERE tax_id = $1', [tax]); assert.deepEqual(o, { org_type: 'Cooperative', notify_email: `coop-${tag}@example.com` }); assert.deepEqual(r.businesses.map((b) => [b.code, b.status]), [['M02', 'review'], ['M10', 'review'], ['M16', 'contact']]);
  });

  await t.test('ส่วนกลางเห็นช่องทาง ผู้ช่วยสมัคร และผู้ที่ยังไม่เปิดบริการ', async () => {
    const st = await call(ADMIN, 'GET', '/admin/members/stats'); assert.ok(st.not_activated >= 4); assert.equal(st.missing, 0);
    const l = await call(ADMIN, 'GET', '/admin/members?source=staff&activated=0'); assert.ok(l.total >= 1); const d = await call(ADMIN, 'GET', `/admin/members/${l.members[0].member_id}`); assert.equal(d.registration.channel, 'staff'); assert.equal(d.registration.agent_name, `พันธมิตร ${tag}`); assert.ok(d.events.some((e) => e.kind === 'registered'));
  });

  await t.test('สมัครพร้อมกันด้วย OTP เดียว หรือเปิดบริการพร้อมกัน: ได้ผลครั้งเดียว', async () => {
    const v = await otp(newPhone(), 'signup'); const post = (p, b, tok) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, j: await r.json() }));
    const r = await Promise.all(Array.from({ length: 6 }, () => post('/membership/register', { ...form(), signup_token: v.signup_token }))); assert.equal(r.filter((x) => x.s === 200).length, 1, r.map((x) => x.s).join()); const tok = r.find((x) => x.s === 200).j.session.access_token; const n = id13('2');
    const a = await Promise.all(Array.from({ length: 5 }, () => post('/membership/activate', { id_number: n }, tok))); assert.equal(a.filter((x) => x.s === 200).length, 1, a.map((x) => x.s).join()); assert.ok(a.every((x) => [200, 409].includes(x.s)));
  });

  await t.test('จำกัดยอด SMS สมัครรวมทั้งระบบ และปิดหน้าสมัครใหม่เมื่อไม่ได้ตั้ง SMS (ฟอร์มเดิมยังใช้ได้)', async () => {
    const p2 = port + 1; const s2 = await start(p2, { SMS_PROVIDER: 'log', SIGNUP_OTP_MAX_PER_HOUR: '1' }); const p3 = port + 2; const s3 = await start(p3, { SMS_PROVIDER: '' });
    try {
      assert.equal((await call(null, 'POST', '/auth/otp/request', { phone: newPhone(), purpose: 'signup' }, 429, {}, `http://127.0.0.1:${p2}`)).error, 'signup_busy');
      const b3 = `http://127.0.0.1:${p3}`; assert.equal((await call(null, 'GET', '/membership/signup-options', undefined, 200, {}, b3)).open, false); await call(null, 'POST', '/auth/otp/request', { phone: newPhone(), purpose: 'signup' }, 503, {}, b3);
      const n3 = id13('4'); const f = await call(null, 'POST', '/auth/register', { full_name: `ฟอร์มเดิม ${tag}`, phone: newPhone(), national_id: n3, region_code: 'TH-44', district_code: 'TH-44-01' }, 201, {}, b3);
      await call(f.access_token, 'PUT', '/membership/businesses', { businesses: ['M01', 'M05'] }, 200, {}, b3); const r = await call(f.access_token, 'POST', '/membership/activate', { id_number: n3 }, 200, {}, b3); assert.match(r.opened[0].claim, /^oidc\|org-/, 'ยังไม่เปิด OTP/LINE = ได้รหัสยืนยันตัวตนแบบเดิม');
    } finally { s2.kill(); s3.kill(); }
  });
});
