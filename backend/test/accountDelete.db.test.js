/*
 * End-to-end: ลบบัญชีผู้ใช้ (grant_account_delete_ad1.sql · lib/accountDelete.js) และบัญชีผู้ตรวจแอป (APP_REVIEW_PHONE)
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ลบบัญชีผู้ใช้', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const SECRET = `ad-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const mobile = () => `+6681${crypto.randomInt(1e6, 9999999)}`; const RV = mobile(); const CODE = '482915';
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', SMS_PROVIDER: 'log', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true', APP_REVIEW_PHONE: RV.replace('+66', '0'), APP_REVIEW_CODE: CODE } });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100); // eslint-disable-line no-await-in-loop
  const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const tokOf = (type, id) => jwt.sign({ subjectType: type, subjectId: id }, SECRET); const D = '/membership/account-deletion'; const A = '/admin/account-deletions';
  const link = (type, id, phone) => q(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value) VALUES ($1, $2, 'phone', $3)`, [type, id, phone]);
  const mkFarmer = async (name, phone) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code, auth_subject_id) VALUES ($1, $2, $3, $4, 'TH-44', 50, 'active', $5, $6)`, [id, crypto.randomUUID(), `${name} ${tag}`, phone, `F${crypto.randomBytes(5).toString('hex')}`, `oidc|${id}`]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [id]); await link('farmer', id, phone); return id; };
  const mkOrg = async (type, name) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, notify_email) VALUES ($1, $2, $3, $4, 'Verified', 'TH-44', 'a@b.co')`, [id, type, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]); return id; };
  const ready = (await q(`SELECT to_regclass('membership.delete_request') IS NOT NULL AS ok`))[0].ok;
  const P1 = mobile(); const F1 = await mkFarmer('นางลบ', P1);

  await t.test('ผู้ตรวจแอปเข้าด้วยรหัสคงที่เฉพาะเบอร์เดียว ไม่ส่ง SMS', async () => {
    const rv = await mkFarmer('ผู้ตรวจ', RV); const ask = await call(null, 'POST', '/auth/otp/request', { phone: RV, purpose: 'login' }); assert.ok(!log.includes(CODE), 'รหัสไม่อยู่ใน log');
    await call(null, 'POST', '/auth/otp/verify', { challenge_id: ask.challenge_id, code: '111222' }, 400); const s = await call(null, 'POST', '/auth/otp/verify', { challenge_id: ask.challenge_id, code: CODE }); assert.equal(jwt.verify(s.access_token, SECRET).subjectId, rv);
    const other = await call(null, 'POST', '/auth/otp/request', { phone: P1, purpose: 'login' }); await call(null, 'POST', '/auth/otp/verify', { challenge_id: other.challenge_id, code: CODE }, 400);
    const L = require('../src/lib/authn'); for (const [code, ok] of [['123456', false], ['000000', false], ['112211', false], ['48291', false], [CODE, true]]) assert.equal(Boolean(L.reviewCode(RV, { APP_REVIEW_PHONE: RV, APP_REVIEW_CODE: code })), ok, code); // eslint-disable-line global-require
    assert.equal(L.reviewCode(RV, {}), null);
  });

  if (!ready) {
    await t.test('ยังไม่รัน SQL: หน้าเดิมไม่เปลี่ยน', async () => { assert.equal((await call(tokOf('farmer', F1), 'GET', D)).ready, false); await call(tokOf('farmer', F1), 'POST', D, { confirm: 'ลบบัญชี' }, 503); assert.equal((await call(ADMIN, 'GET', A)).ready, false); });
    return;
  }

  const T1 = tokOf('farmer', F1);
  await t.test('ต้องเข้าสู่ระบบและพิมพ์ยืนยัน · ขอซ้ำไม่ได้ · ยกเลิกเองได้', async () => {
    await call(null, 'GET', D, undefined, 401); const v = await call(T1, 'GET', D); assert.deepEqual([v.ready, v.request, v.days, v.accounts.filter((a) => a.current).length], [true, null, 30, 1]);
    assert.equal((await call(T1, 'POST', D, { confirm: 'ลบ' }, 400)).field, 'confirm'); const r = await call(T1, 'POST', D, { confirm: 'ลบบัญชี', reason: 'ไม่ได้ใช้แล้ว' }, 201); assert.match(r.request.request_no, /^DL-\d{4}-\d{4}$/); assert.equal((await call(T1, 'POST', D, { confirm: 'ลบบัญชี' }, 409)).error, 'already_asked');
    assert.equal((await call(T1, 'POST', `${D}/cancel`, {})).request, null); await call(T1, 'POST', `${D}/cancel`, {}, 404);
    await call(ADMIN, 'GET', D, undefined, 403); await call(T1, 'GET', A, undefined, 403);
  });

  await t.test('ส่วนกลางลบ: ชื่อ เบอร์ และช่องทางหายหมด เข้าระบบไม่ได้ และเลขสมาชิกปิด', async () => {
    await call(T1, 'POST', D, { confirm: 'ลบบัญชี' }, 201); await q(`INSERT INTO market.my_shop (buyer_type, buyer_id, name, phone) VALUES ('farmer', $1, 'ร้านเจ๊แดง', '0812345678')`, [F1]);
    const row = (await call(ADMIN, 'GET', A)).waiting.find((x) => x.accounts.includes(`นางลบ ${tag}`)); assert.deepEqual([row.late, row.has_org, row.open_work], [false, false, []]);
    await call(ADMIN, 'POST', `${A}/${row.request_id}/hold`, { note: 'x' }, 400); await call(ADMIN, 'POST', `${A}/${row.request_id}/hold`, { note: 'ชำระค่าปุ๋ยก่อน' }); assert.equal((await call(T1, 'GET', D)).request.hold_note, 'ชำระค่าปุ๋ยก่อน');
    const member = (await q(`SELECT member_id FROM membership.member_account WHERE subject_id = $1`, [F1]))[0].member_id;
    await call(ADMIN, 'POST', `${A}/${row.request_id}/erase`, {}, 400); const done = await call(ADMIN, 'POST', `${A}/${row.request_id}/erase`, { confirm: true }); assert.ok(!JSON.stringify(done).includes(`นางลบ ${tag}`)); await call(ADMIN, 'POST', `${A}/${row.request_id}/erase`, { confirm: true }, 409);
    const f = (await q('SELECT full_name, phone, national_id_hash, auth_subject_id, status FROM identity.farmer WHERE farmer_id = $1', [F1]))[0]; assert.deepEqual([f.full_name, f.phone, f.auth_subject_id, f.status], ['ผู้ใช้ที่ลบบัญชี', `deleted:${F1}`, null, 'closed']); assert.match(f.national_id_hash, /^deleted:/);
    const m = (await q('SELECT display_name, phone, email, contact_name, status FROM membership.member WHERE member_id = $1', [member]))[0]; assert.deepEqual(m, { display_name: 'ผู้ใช้ที่ลบบัญชี', phone: null, email: null, contact_name: null, status: 'closed' });
    assert.equal((await q('SELECT count(*)::int AS n FROM authn.login_identity WHERE subject_id IN ($1, $2)', [F1, member]))[0].n, 0); assert.deepEqual((await q('SELECT name, phone FROM market.my_shop WHERE buyer_id = $1', [F1]))[0], { name: 'ลบแล้ว', phone: null });
    const again = await call(null, 'POST', '/auth/otp/request', { phone: P1, purpose: 'login' }); assert.ok(again.challenge_id); await call(T1, 'GET', D, undefined, 401);
  });

  await t.test('เบอร์ที่ลบแล้วสมัครใหม่ได้', async () => { const id = await mkFarmer('คนใหม่', P1); assert.equal((await q('SELECT status FROM identity.farmer WHERE farmer_id = $1', [id]))[0].status, 'active'); });

  await t.test('องค์กร: เรื่องค้างต้องติ๊กตรวจก่อน · นิติบุคคลเก็บชื่อได้ · พนักงานหลุดด้วย', async () => {
    const S = await mkOrg('InputSupplier', 'ร้านปิดกิจการ'); const ST = crypto.randomUUID(); await q(`INSERT INTO identity.organization_member (member_id, org_id, full_name, national_id_hash, role_in_org, auth_subject_id) VALUES ($1, $2, 'พนักงานเอ', $3, 'Staff', $4)`, [ST, S, crypto.randomUUID(), `oidc|${ST}`]); await link('organization_member', ST, mobile());
    const C = await mkOrg('Buyer', 'ผู้ซื้อ'); const job = await q(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'contract' AND table_name = 'contract' AND column_name = 'contract_id'`); assert.ok(job.length);
    const T = tokOf('organization', S); await call(T, 'POST', D, { confirm: ' ลบบัญชี ' }, 201); const list = async () => (await call(ADMIN, 'GET', A)).waiting.find((x) => x.accounts.includes(`ร้านปิดกิจการ ${tag}`)); let row = await list(); assert.equal(row.has_org, true);
    await db.query('SET session_replication_role = replica'); const cols = (await q(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'procurement' AND table_name = 'transport_job' AND is_nullable = 'NO' AND column_default IS NULL`)); const val = (c) => ({ requester_type: 'organization', status: 'open', payer: 'requester' }[c.column_name] ?? (/uuid/.test(c.data_type) ? crypto.randomUUID() : /timestamp|date/.test(c.data_type) ? new Date().toISOString() : /numeric|double|int/.test(c.data_type) ? 1 : /bool/.test(c.data_type) ? false : /json/.test(c.data_type) ? '{}' : /ARRAY/.test(c.data_type) ? [] : 'x'));
    let made = true; try { const names = [...cols.map((c) => c.column_name), 'requester_org_id'].filter((x, i, a) => a.indexOf(x) === i); await q(`INSERT INTO procurement.transport_job (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map((nm) => (nm === 'requester_org_id' ? S : val(cols.find((c) => c.column_name === nm))))); } catch (e) { made = false; } await db.query('SET session_replication_role = origin');
    if (made) { row = await list(); assert.deepEqual(row.open_work, [{ what: 'งานขนส่งที่ยังไม่จบ', count: 1 }]); assert.equal((await call(ADMIN, 'POST', `${A}/${row.request_id}/erase`, { confirm: true }, 409)).error, 'open_work'); }
    await call(ADMIN, 'POST', `${A}/${row.request_id}/erase`, { confirm: true, checked: true, keep_name: true });
    const o = (await q('SELECT org_name, tax_id, kyb_status, auth_subject_id, notify_email FROM identity.organization WHERE org_id = $1', [S]))[0]; assert.deepEqual([o.org_name, o.kyb_status, o.auth_subject_id, o.notify_email], [`ร้านปิดกิจการ ${tag}`, 'Rejected', null, null]); assert.ok(!o.tax_id.startsWith('deleted'));
    assert.deepEqual((await q('SELECT full_name, status, auth_subject_id FROM identity.organization_member WHERE member_id = $1', [ST]))[0], { full_name: 'ผู้ใช้ที่ลบบัญชี', status: 'Inactive', auth_subject_id: null }); assert.equal((await q('SELECT count(*)::int AS n FROM authn.login_identity WHERE subject_id = $1', [ST]))[0].n, 0);
    await call(tokOf('organization', C), 'POST', D, { confirm: 'ลบบัญชี' }, 201); const r2 = (await call(ADMIN, 'GET', A)).waiting.find((x) => x.accounts.includes(`ผู้ซื้อ ${tag}`)); await call(ADMIN, 'POST', `${A}/${r2.request_id}/erase`, { confirm: true }); assert.match((await q('SELECT org_name || tax_id AS v FROM identity.organization WHERE org_id = $1', [C]))[0].v, /^กิจการที่ลบบัญชีdeleted:/); if (made) await q('DELETE FROM procurement.transport_job WHERE requester_org_id = $1', [S]).catch(() => {});
  });

  await t.test('บัญชีที่ลบแล้วไม่ถูกนับว่าขาดเลขสมาชิก', async () => { assert.equal((await call(ADMIN, 'GET', '/admin/members/stats')).missing, 0); });

  await t.test('ฟังก์ชันลบใช้ไม่ได้ถ้าไม่มีคำขอของเจ้าของ', async () => { const id = await mkFarmer('ไม่ได้ขอ', mobile()); await assert.rejects(q(`SELECT membership.erase_account('farmer', $1)`, [id]), /no_request/); });
});
