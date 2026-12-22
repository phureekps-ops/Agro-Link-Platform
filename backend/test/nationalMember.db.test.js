/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 1 — แกนสมาชิก (grant_national_member_m1.sql)
 *  - บัญชีใหม่ทุกช่องทางได้เลขสมาชิกทันที · ชื่อ/จังหวัดตามบัญชี · บัญชีเดิมเข้าสู่ระบบได้เหมือนเดิม
 *  - เชื่อมบัญชี: คนเดียวกัน → เลขเดียว · บุคคล + นิติบุคคล → ผู้ดูแล · คนละคน/คนละองค์กร → ปฏิเสธ · ยกเลิกแล้วกลับเลขเดิม
 *  - หลักฐาน: รหัสใช้ครั้งเดียว หมดอายุ · เบอร์เดียวกันที่ยืนยันแล้ว เฉพาะเมื่อเข้าด้วย OTP
 *  - ความยินยอมแยกวัตถุประสงค์และรุ่น · รวมเลขแล้วใช้คำตอบที่เข้มกว่า · ส่วนกลางค้นหา/ยกเลิกการเชื่อม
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
const person = () => `${crypto.randomInt(1, 9)}${digits(12)}`;
const luhn = (code) => { const d = code.replace(/\D/g, '').split('').map(Number); return d.reverse().reduce((a, x, i) => a + (i % 2 ? (x * 2 > 9 ? x * 2 - 9 : x * 2) : x), 0) % 10 === 0; };

test('ระบบสมาชิกระดับประเทศ ช่วง 1', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `nm-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', STORAGE_ROOT: path.join(os.tmpdir(), `nm-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/); await sleep(500);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`); return json;
  }
  const tag = `t${crypto.randomBytes(3).toString('hex')}`; const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const phone = () => `08${digits(8)}`;
  async function farmer(name, nid = person(), region = 'TH-44') {
    const r = await call(null, 'POST', '/auth/register', { full_name: `${name} ${tag}`, phone: phone(), national_id: nid, region_code: region, district_code: `${region}-01` }, 201);
    return { id: r.subject_id, type: 'farmer', nid, tok: r.access_token };
  }
  async function org(type, name, taxId = `0${digits(12)}`, region = 'TH-44') {
    const r = await call(null, 'POST', '/auth/org-register', { org_name: `${name} ${tag}`, tax_id: taxId, org_type: type, region_code: region, district_code: `${region}-01` }, 201);
    return { id: r.subject_id, type: 'organization', tok: r.access_token };
  }
  const mine = async (s) => call(s.tok, 'GET', '/membership/me');
  const codeOf = async (s) => (await call(s.tok, 'POST', '/membership/link-code', {})).code;
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];

  const f = await farmer('สมชาย'); const shop = await org('InputSupplier', 'ร้านสมชาย', f.nid); const company = await org('Logistics', 'บจก.สมชายขนส่ง'); const f2 = await farmer('สมหญิง', person(), 'TH-40');

  await t.test('บัญชีใหม่ได้เลขสมาชิกทันที ตามประเภท และชื่อ/จังหวัดตรงกับบัญชี', async () => {
    const [a, b, c] = [await mine(f), await mine(shop), await mine(company)];
    for (const x of [a, b, c]) { assert.match(x.member.member_code, /^AGL-\d{4}-\d{4}-\d$/); assert.ok(luhn(x.member.member_code)); assert.equal(x.accounts.length, 1); assert.equal(x.accounts[0].current, true); assert.equal(x.accounts[0].removable, false); }
    assert.deepEqual([a, b, c].map((x) => x.member.member_type), ['individual', 'individual', 'organization']);
    assert.equal(a.member.name, `สมชาย ${tag}`); assert.equal(a.member.province, 'มหาสารคาม');
    const nid = JSON.stringify([a, b, c]); assert.ok(!nid.includes(f.nid) && !nid.includes('nidHash') && !nid.includes('tax'), 'ไม่ส่งเลขบัตรออก');
    // ส่วนกลางแก้จังหวัด → เลขสมาชิกตามไปด้วย
    await call(ADMIN, 'POST', '/admin/region-direct', { subject_type: 'farmer', subject_id: f2.id, to_region: 'TH-41', to_district: null, note: 'ทดสอบ' });
    assert.equal((await mine(f2)).member.province, 'อุดรธานี');
    // องค์กรที่ทีมงาน/สคริปต์เพิ่มตรงในฐานข้อมูลก็ได้เลข · เพิ่มซ้ำไม่ออกเลขใหม่
    const id = crypto.randomUUID(); await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id) VALUES ($1, 'Mill', $2, $3)`, [id, `โรงสี ${tag}`, `T${Date.now()}`]);
    const m1 = (await one(`SELECT membership.ensure_member('organization', $1) AS m`, [id])).m; assert.equal((await one(`SELECT membership.ensure_member('organization', $1) AS m`, [id])).m, m1);
  });

  await t.test('สิทธิ์: ต้องเข้าสู่ระบบ · พนักงานและเจ้าหน้าที่รัฐใช้ไม่ได้ · สมาชิกเข้าหน้าส่วนกลางไม่ได้', async () => {
    await call(null, 'GET', '/membership/me', undefined, 401);
    assert.equal((await call(jwt.sign({ subjectType: 'organization_member', subjectId: crypto.randomUUID() }, JWT_SECRET), 'GET', '/membership/me', undefined, 403)).error, 'owner_only');
    await call(jwt.sign({ subjectType: 'government_officer', subjectId: crypto.randomUUID() }, JWT_SECRET), 'GET', '/membership/me', undefined, 403);
    for (const p of ['/admin/members', '/admin/members/stats']) await call(f.tok, 'GET', p, undefined, 403);
  });

  let shopCode; let farmerCode;
  await t.test('คนเดียวกัน: ดูผลก่อน แล้วรวมเป็นเลขที่ออกก่อน · เข้าสู่ระบบแยกบัญชีเหมือนเดิม', async () => {
    farmerCode = (await mine(f)).member.member_code; shopCode = (await mine(shop)).member.member_code;
    await call(f.tok, 'PUT', '/membership/consents', { consents: { partner_contact: true, terms: true } });
    await call(shop.tok, 'PUT', '/membership/consents', { consents: { partner_contact: false, news: true } });
    const code = await codeOf(shop);
    const pv = await call(f.tok, 'POST', '/membership/link/preview', { code: code.toLowerCase().replace('-', ' ') });
    assert.deepEqual([pv.result, pv.member_code, pv.retired_code, pv.account.name], ['merge', farmerCode, shopCode, `ร้านสมชาย ${tag}`]);
    assert.equal((await mine(shop)).member.member_code, shopCode, 'ดูผลก่อน = ยังไม่เปลี่ยน');
    const r = await call(f.tok, 'POST', '/membership/link', { code });
    assert.equal(r.accounts.length, 2); assert.deepEqual(r.member.previous_codes, [shopCode]);
    const s = await mine(shop); assert.equal(s.member.member_code, farmerCode); assert.equal(s.accounts.find((x) => x.current).name, `ร้านสมชาย ${tag}`);
    const c = Object.fromEntries(s.consents.map((x) => [x.purpose, x.granted])); assert.deepEqual(c, { terms: true, privacy: false, partner_contact: false, news: true }, 'ฝั่งใดไม่ยินยอม = ไม่ยินยอม · ตอบฝั่งเดียวใช้คำตอบนั้น');
    await call(f.tok, 'POST', '/membership/link', { code }, 400); // ใช้ซ้ำไม่ได้
    assert.equal((await call(f.tok, 'POST', '/membership/link', { code: await codeOf(shop) }, 409)).error, 'already_linked');
    await call(shop.tok, 'GET', '/inputsupplier/dashboard', undefined, 403); // บัญชีเดิมยังมีสถานะของตนเอง (รอ KYB)
assert.equal((await call(f.tok, 'GET', '/auth/my-portals')).display_name, `สมชาย ${tag}`);
  });

  await t.test('บุคคล + นิติบุคคล → ผู้ดูแล (องค์กรมีเลขของตนเอง) · เริ่มจากฝั่งใดก็ได้ · ฝั่งองค์กรถอดผู้ดูแลได้', async () => {
    const orgCode = (await mine(company)).member.member_code;
    const r = await call(company.tok, 'POST', '/membership/link', { code: await codeOf(f) });
    assert.equal(r.linked.result, 'manage'); assert.equal(r.member.member_code, orgCode); assert.equal(r.managers.length, 1); assert.equal(r.managers[0].member_code, farmerCode);
    const g = (await mine(f)).accounts.find((x) => x.relation === 'manages'); assert.deepEqual([g.name, g.member_code], [`บจก.สมชายขนส่ง ${tag}`, orgCode]);
    assert.equal((await call(shop.tok, 'POST', '/membership/link', { code: await codeOf(company) }, 409)).error, 'already_linked', 'บัญชีร้านเป็นเลขเดียวกับเกษตรกร');
    await call(f2.tok, 'POST', '/membership/link', { code: await codeOf(company) }); assert.equal((await mine(company)).managers.length, 2);
    const mgr = (await mine(company)).managers.find((x) => x.member_code !== farmerCode);
    assert.equal((await call(company.tok, 'POST', `/membership/links/${mgr.link_id}/end`, {})).managers.length, 1);
  });

  await t.test('ปฏิเสธ: คนละคน · คนละองค์กร · บัญชีตัวเอง · รหัสผิด/หมดอายุ · ยกเลิกของคนอื่น', async () => {
    assert.equal((await call(f2.tok, 'POST', '/membership/link', { code: await codeOf(f) }, 409)).error, 'different_person');
    const other = await org('Buyer', 'ร้านคนอื่น', person()); assert.equal((await call(f2.tok, 'POST', '/membership/link/preview', { code: await codeOf(other) }, 409)).error, 'different_person');
    const c2 = await org('Buyer', 'บจก.อื่น'); assert.equal((await call(c2.tok, 'POST', '/membership/link', { code: await codeOf(company) }, 409)).error, 'different_organizations');
    assert.equal((await call(f2.tok, 'POST', '/membership/link', { code: await codeOf(f2) }, 409)).error, 'same_account');
    for (const code of ['ZZZZ-ZZZZ', '1', null, { a: 1 }]) assert.equal((await call(f2.tok, 'POST', '/membership/link', { code }, 400)).error, 'link_code_invalid');
    const code = await codeOf(c2); await db.query(`UPDATE membership.link_code SET expires_at = now() - interval '1 second' WHERE subject_id = $1 AND used_at IS NULL`, [c2.id]);
    await call(f2.tok, 'POST', '/membership/link', { code }, 400);
    const first = await codeOf(c2); await codeOf(c2); await call(f2.tok, 'POST', '/membership/link', { code: first }, 400); // ออกรหัสใหม่ = รหัสเก่าใช้ไม่ได้
    const link = (await mine(f)).accounts.find((x) => x.relation === 'manages').link_id; await call(f2.tok, 'POST', `/membership/links/${link}/end`, {}, 404);
    for (let i = 0; i < 8; i += 1) await call(c2.tok, 'POST', '/membership/link-code', {}, i < 7 ? 200 : 429); // 10 รหัสต่อชั่วโมง (ใช้ไปแล้ว 3)
  });

  await t.test('แนะนำบัญชีที่ใช้เบอร์เดียวกัน เฉพาะเมื่อยืนยันแล้วทั้งคู่และเข้าด้วย OTP', async () => {
    const a = await farmer('มานะ'); const s = await org('Buyer', 'ร้านมานะ', a.nid); const p = `+668${digits(8)}`;
    const bind = (x) => db.query(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value) VALUES ($1, $2, 'phone', $3)`, [x.type, x.id, p]);
    const otp = jwt.sign({ subjectType: 'farmer', subjectId: a.id, typ: 'access', amr: ['otp'] }, JWT_SECRET);
    await bind(a); assert.equal((await call(otp, 'GET', '/membership/me')).suggestions.length, 0);
    await bind(s); assert.equal((await mine(a)).suggestions.length, 0, 'เข้าด้วยช่องทางอื่น = ไม่แนะนำ');
    const g = (await call(otp, 'GET', '/membership/me')).suggestions; assert.equal(g.length, 1); assert.equal(g[0].result, 'merge');
    await call(a.tok, 'POST', '/membership/link', { suggestion: g[0].suggestion }, 409);
    await call(otp, 'POST', '/membership/link', { suggestion: `organization:${company.id}` }, 409); // แต่งรหัสเองไม่ได้
    assert.equal((await call(otp, 'POST', '/membership/link', { suggestion: g[0].suggestion })).accounts.length, 2);
    // ผูกบัญชีที่ถูกยกเลิกช่องทางแล้วไม่ถูกแนะนำ
    const s2 = await org('Buyer', 'บจก.มานะ'); await bind(s2); await db.query(`UPDATE authn.login_identity SET revoked_at = now() WHERE subject_id = $1`, [s2.id]); assert.equal((await call(otp, 'GET', '/membership/me')).suggestions.length, 0);
  });

  await t.test('ความยินยอม: แยกวัตถุประสงค์ บันทึกเพิ่มอย่างเดียว ข้อความรุ่นใหม่ต้องถามใหม่', async () => {
    const x = await farmer('ยินดี'); const put = (consents, code) => call(x.tok, 'PUT', '/membership/consents', { consents }, code);
    assert.ok((await mine(x)).consents.every((c) => !c.granted && !c.answered_at));
    await put({ terms: false }, 400); await put({ nope: true }, 400); await put({ news: 'yes' }, 400); await put({}, 400); await put(undefined, 400);
    await put({ partner_contact: true }); await put({ partner_contact: true }); await put({ partner_contact: false }); await put({ partner_contact: true });
    assert.equal((await one('SELECT count(*)::int AS n FROM membership.consent c JOIN membership.member_account a USING (member_id) WHERE a.subject_id = $1', [x.id])).n, 3, 'ตอบซ้ำเหมือนเดิมไม่บันทึกเพิ่ม');
    await db.query(`UPDATE membership.consent_purpose SET version = 2 WHERE purpose = 'partner_contact'`);
    try { const c = (await mine(x)).consents.find((k) => k.purpose === 'partner_contact'); assert.deepEqual([c.granted, c.outdated], [false, true]); await put({ partner_contact: false }); assert.equal((await mine(x)).consents.find((k) => k.purpose === 'partner_contact').outdated, false); } finally { await db.query(`UPDATE membership.consent_purpose SET version = 1 WHERE purpose = 'partner_contact'`); }
    // แอปลบหรือแก้บันทึกความยินยอมไม่ได้
    await db.query('SET ROLE agrolink_app');
    for (const q of ['DELETE FROM membership.consent', 'UPDATE membership.consent SET granted = true', 'DELETE FROM membership.event', 'DELETE FROM membership.member', `UPDATE membership.member SET member_code = 'AGL-0000-0000-0'`]) await assert.rejects(db.query(q), /permission denied/);
    await db.query('RESET ROLE');
  });

  await t.test('ส่วนกลาง: สถิติ ค้นหา (เลขเดิม/ชื่อบัญชีที่เชื่อม) รายละเอียด และยกเลิกการเชื่อม → กลับเลขเดิม', async () => {
    const st = await call(ADMIN, 'GET', '/admin/members/stats'); assert.equal(st.missing, 0); assert.ok(st.multi_account >= 2); assert.ok(st.consents.length === 4 && st.total >= st.individuals);
    const find = async (q) => (await call(ADMIN, 'GET', `/admin/members?q=${encodeURIComponent(q)}`)).members.map((m) => m.member_code);
    assert.deepEqual(await find(farmerCode), [farmerCode]); assert.deepEqual(await find(shopCode), [farmerCode]); assert.deepEqual(await find(shopCode.replace(/-/g, '')), [farmerCode]);
    assert.deepEqual(await find(`ร้านสมชาย ${tag}`), [farmerCode]); assert.deepEqual(await find('100%_'), []);
    const list = await call(ADMIN, 'GET', `/admin/members?region=TH-44&type=organization&q=${tag}`); assert.ok(list.total >= 1 && list.members.every((m) => m.member_type === 'organization' && m.region_code === 'TH-44'));
    const id = (await call(ADMIN, 'GET', `/admin/members?q=${farmerCode}`)).members[0].member_id; const d = await call(ADMIN, 'GET', `/admin/members/${id}`);
    assert.deepEqual(d.previous_codes, [shopCode]); assert.ok(d.events.some((e) => e.kind === 'merged'));
    const primary = d.accounts.find((x) => x.relation === 'self' && !x.removable).link_id; assert.equal((await call(ADMIN, 'POST', `/admin/member-links/${primary}/end`, { reason: 'ทดสอบยกเลิก' }, 409)).error, 'primary_account');
    const joined = d.accounts.find((x) => x.relation === 'self' && x.removable).link_id; await call(ADMIN, 'POST', `/admin/member-links/${joined}/end`, { reason: 'ก' }, 400);
    assert.equal((await call(ADMIN, 'POST', `/admin/member-links/${joined}/end`, { reason: 'เชื่อมผิดบัญชี' })).member_code, shopCode);
    await call(ADMIN, 'POST', `/admin/member-links/${joined}/end`, { reason: 'เชื่อมผิดบัญชี' }, 404);
    assert.equal((await mine(shop)).member.member_code, shopCode); assert.equal((await mine(f)).accounts.filter((x) => x.relation === 'self').length, 1);
    await call(f.tok, 'POST', '/membership/link', { code: await codeOf(shop) }); assert.equal((await mine(shop)).member.member_code, farmerCode, 'เชื่อมใหม่ได้');
    await call(ADMIN, 'GET', '/admin/members/xx', undefined, 404);
  });

  await t.test('กดเชื่อมพร้อมกันหลายครั้ง: ได้ผลครั้งเดียว ข้อมูลไม่ซ้ำ', async () => {
    const a = await farmer('พร้อม'); const s = await org('Buyer', 'ร้านพร้อม', a.nid); const code = await codeOf(s); const back = await codeOf(a);
    const hit = (tok, c) => fetch(`${base}/membership/link`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ code: c }) }).then((r) => r.status);
    const got = await Promise.all([...Array.from({ length: 5 }, () => hit(a.tok, code)), ...Array.from({ length: 5 }, () => hit(s.tok, back))]);
    assert.equal(got.filter((x) => x === 200).length, 1, got.join()); assert.ok(got.every((x) => [200, 400, 409].includes(x)), got.join());
    assert.equal((await one(`SELECT count(*)::int AS n FROM membership.member_account WHERE subject_id = ANY($1) AND ended_at IS NULL`, [[a.id, s.id]])).n, 2);
  });

  await t.test('ความสอดคล้องของข้อมูลทั้งฐาน', async () => {
    const r = await one(`SELECT (SELECT count(*) FROM membership.member m WHERE status = 'active' AND primary_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.member_id = m.member_id AND a.relation = 'self' AND a.ended_at IS NULL))::int AS empty,
      (SELECT count(*) FROM membership.member m JOIN membership.member_account a USING (member_id) WHERE m.status = 'merged' AND a.ended_at IS NULL)::int AS merged_live,
      (SELECT count(*) FROM membership.member m JOIN membership.member k ON k.member_id = m.merged_into WHERE k.status <> 'active')::int AS chain`);
    assert.deepEqual(r, { empty: 0, merged_live: 0, chain: 0 });
  });
});
