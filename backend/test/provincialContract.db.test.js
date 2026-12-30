/**
 * End-to-end: หน้าสัญญาแต่งตั้งตัวแทนจังหวัด (grant_provincial_contract_ct1.sql · lib/provincialContract.js)
 *   ยังไม่ผ่านคัดเลือก = ไม่เห็นสัญญา → ส่วนกลางยืนยันแบบ → คัดเลือก → กรอก → ส่งฉบับเซ็น → ตีกลับ → ยืนยัน → มอบเขต
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const K = require('../src/lib/provincialContract');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ข้อความตั้งต้น: เติมช่องครบ ไม่มีวงเล็บค้าง และค่าที่กรอกเปลี่ยนโครงสร้างสัญญาไม่ได้', () => {
  const f = { body: K.DEFAULT_BODY, vals: K.defaults() };
  assert.deepEqual(K.problems(f).map((x) => x.code), ['company_missing']);
  const v = { ...f.vals, province: 'มหาสารคาม', agent_name: 'ก | **ข** {{pct_buyer}}\n# ปลอม' }; const b = K.render(f.body, v); const t = K.plain(b);
  assert.equal(b[0].t, 'h1'); assert.equal(b.filter((x) => x.t === 'h2').length, 18); assert.equal(b.filter((x) => x.t === 'h1').length, 5);
  assert.ok(t.includes('“ที่ปรึกษาธุรกิจจังหวัดมหาสารคาม”') && t.includes('ก | **ข** {{pct_buyer}}') && t.includes('35% | 20% | 55%'));
  assert.ok(!/ประเด็นก่อนใช้จริง|ที่ปรึกษา AgroLink/.test(t)); assert.equal(K.render(f.body, { ...v, agent_name: 'ก' }).length, b.length);
  assert.deepEqual(K.problems({ body: `${f.body}{{x}} [__]`, vals: { ...f.vals, pct_both: 50 } }).map((x) => x.code), ['unknown_field', 'bracket_left', 'company_missing', 'pct_both', 'pct_total']);
  assert.equal(K.endOf('2027-01-01', 1), '2027-12-31');
});

test('สัญญาแต่งตั้งตัวแทนจังหวัด', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `ct-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ct-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const q = async (s, a) => (await db.query(s, a)).rows;
  const raw = async (s, a) => { await db.query('SET session_replication_role = replica'); try { return await q(s, a); } finally { await db.query('SET session_replication_role = DEFAULT'); } };
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill(); await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  const call = async (token, method, p, body, expect = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${txt.slice(0, 300)}`); return JSON.parse(txt);
  };
  const tag = crypto.randomBytes(3).toString('hex'); const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const org = async (type, name, region) => {
    const id = crypto.randomUUID();
    await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`, [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  };
  const today = K.today(); const plus = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10); const P = '/admin/provincial'; const PV = (await q(`SELECT province_code FROM registry.province WHERE iso_code = 'TH-96'`))[0].province_code;
  await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [PV]);
  await q(`UPDATE provincial.contract SET status = 'cancelled' WHERE province_code = $1 AND territory_id IS NULL AND status IN ('offered', 'submitted', 'signed')`, [PV]);
  await q(`DELETE FROM provincial.contract_form f WHERE NOT EXISTS (SELECT 1 FROM provincial.contract k WHERE k.form_id = f.form_id)`); await q(`UPDATE provincial.contract_form SET status = 'retired' WHERE status = 'ready'`);
  const A = await org('ProvincialAgent', 'ผู้ผ่านคัดเลือก', 'TH-96'); const B = await org('ProvincialAgent', 'ผู้สมัครอีกราย', 'TH-96'); const pdf = Buffer.from('%PDF-1.4 signed').toString('base64');
  const pick = (a, x = {}) => ({ province_code: PV, agent_org_id: a.id, starts_on: plus(10), target_members: 300, target_gmv: 5000000, ...x }); let id; let k;

  await t.test('แบบสัญญา: ออกไม่ได้จนกว่าข้อมูลครบและบันทึกว่าทนายตรวจแล้ว', async () => {
    assert.equal((await call(ADMIN, 'POST', `${P}/contracts`, pick(A), 409)).error, 'form_not_ready');
    let f = await call(ADMIN, 'GET', `${P}/contract-form`); assert.deepEqual([f.edit.status, f.live, f.edit.vals.notice_days], ['default', null, 60]);
    assert.equal((await call(ADMIN, 'POST', `${P}/contract-form/approve`, {}, 409)).error, 'nothing_to_approve');
    assert.equal((await call(ADMIN, 'PUT', `${P}/contract-form`, { vals: { notice_days: 0 } }, 400)).field, 'notice_days');
    f = await call(ADMIN, 'PUT', `${P}/contract-form`, { vals: { pct_both: 50 } }); assert.deepEqual(f.edit.problems.map((x) => x.code), ['company_missing', 'pct_both', 'pct_total']);
    assert.equal((await call(ADMIN, 'POST', `${P}/contract-form/approve`, { lawyer_name: 'ทนายทดสอบ', lawyer_checked_on: today, ack: true }, 409)).error, 'form_incomplete');
    f = await call(ADMIN, 'PUT', `${P}/contract-form`, { vals: { pct_both: 55, made_at: 'กรุงเทพมหานคร', company_reg_no: '0100000000000', company_address: 'ที่อยู่ทดสอบ', company_signer: 'นายตัวอย่าง ลงนาม', company_email: 'hq@example.com' } }); assert.deepEqual(f.edit.problems, []);
    assert.equal((await call(ADMIN, 'POST', `${P}/contract-form/approve`, { lawyer_checked_on: today, ack: true }, 400)).field, 'lawyer_name');
    f = await call(ADMIN, 'POST', `${P}/contract-form/approve`, { lawyer_name: 'ทนายทดสอบ', lawyer_checked_on: today, ack: true }); assert.equal(f.live.lawyer_name, 'ทนายทดสอบ');
    await assert.rejects(q(`UPDATE provincial.contract_form SET body = body || 'x' WHERE status = 'ready'`), /แก้ไม่ได้/);
  });
  await t.test('ยังไม่ถูกคัดเลือก = ไม่เห็นหน้าสัญญา และมอบเขตไม่ได้', async () => {
    assert.deepEqual((await call(A.tok, 'GET', '/agent/contracts')).contracts, []);
    assert.equal((await call(ADMIN, 'POST', `${P}/territories`, { province_code: PV, agent_org_id: A.id, starts_on: today }, 409)).error, 'contract_required');
    const N = await org('Buyer', 'ร้านทั่วไป', 'TH-96'); await call(N.tok, 'GET', '/agent/contracts', undefined, 403); await call(A.tok, 'GET', `${P}/contracts`, undefined, 403); await call(null, 'GET', '/agent/contracts', undefined, 401);
  });
  await t.test('คัดเลือกแล้วเห็นเฉพาะผู้นั้น · รายที่สองต้องมีขอบเขต', async () => {
    assert.equal((await call(ADMIN, 'POST', `${P}/contracts`, pick(A, { target_members: '' }), 400)).field, 'target_members');
    k = (await call(ADMIN, 'POST', `${P}/contracts`, pick(A), 201)).contract; id = k.contract_id; assert.deepEqual([k.status, k.respond_by, k.ends_on], ['offered', plus(15), K.endOf(plus(10), 1)]);
    assert.equal(k.scope_label, K.WHOLE); assert.equal((await call(ADMIN, 'POST', `${P}/contracts`, pick(A, { scope_label: 'อำเภอเมือง' }), 409)).error, 'contract_open');
    assert.equal((await call(ADMIN, 'POST', `${P}/contracts`, pick(B), 400)).field, 'scope_label');
    assert.deepEqual((await call(B.tok, 'GET', '/agent/contracts')).contracts, []); await call(B.tok, 'GET', `/agent/contracts/${id}`, undefined, 404); await call(B.tok, 'PUT', `/agent/contracts/${id}/party`, {}, 404);
    const l = (await call(A.tok, 'GET', '/agent/contracts')).contracts; assert.deepEqual([l.length, l[0].contract_id, l[0].party], [1, id, undefined]);
    const v = (await call(A.tok, 'GET', `/agent/contracts/${id}`)).contract; assert.ok(K.plain(v.blocks).includes(A.name) && v.missing.includes('agent_signer') && !v.events);
  });
  const party = { agent_address: '1 ถนนทดสอบ', agent_signer: 'นางตัวอย่าง คัดเลือก', contact_name: 'นางตัวอย่าง คัดเลือก', contact_phone: '081-000-0000', office_address: '2 ถนนทดสอบ', agent_email: 'a@example.com' };
  await t.test('กรอก ส่งฉบับเซ็น รหัสฉบับต้องตรง · แก้ข้อมูลแล้วรหัสเปลี่ยน', async () => {
    const S = `/agent/contracts/${id}`; assert.equal((await call(A.tok, 'POST', `${S}/submit`, { code: 'X', ack: true }, 409)).error, 'party_incomplete');
    assert.equal((await call(A.tok, 'PUT', `${S}/party`, { ...party, agent_email: 'x' }, 400)).field, 'agent_email');
    const c1 = (await call(A.tok, 'PUT', `${S}/party`, party)).contract; const c2 = (await call(A.tok, 'PUT', `${S}/party`, { ...party, office_address: '3 ถนนทดสอบ' })).contract; assert.notEqual(c1.code, c2.code); assert.deepEqual(c2.missing, []);
    assert.equal((await call(A.tok, 'POST', `${S}/submit`, { code: c2.code, ack: true }, 409)).error, 'file_required');
    assert.equal((await call(A.tok, 'POST', `${S}/files`, { content_type: 'application/pdf', file_base64: Buffer.from('<html>').toString('base64') }, 400)).error, 'invalid_file');
    const f = (await call(A.tok, 'POST', `${S}/files`, { content_type: 'application/pdf', file_base64: pdf, filename: 'signed.pdf' }, 201)).files; const f2 = (await call(A.tok, 'POST', `${S}/files`, { content_type: 'application/pdf', file_base64: pdf }, 201)).files; assert.equal(f2.length, 2);
    await call(A.tok, 'POST', `${S}/files/${f2[1].file_id}/remove`, {}); await call(A.tok, 'GET', `${S}/files/${f2[1].file_id}`, undefined, 404); await call(B.tok, 'GET', `${S}/files/${f[0].file_id}`, undefined, 404);
    assert.equal((await call(A.tok, 'POST', `${S}/submit`, { code: c1.code, ack: true }, 409)).error, 'code_mismatch'); assert.equal((await call(A.tok, 'POST', `${S}/submit`, { code: c2.code }, 400)).error, 'ack_required');
    k = (await call(A.tok, 'POST', `${S}/submit`, { code: c2.code.toLowerCase(), ack: true })).contract; assert.deepEqual([k.status, k.files], ['submitted', 1]); assert.equal((await call(A.tok, 'PUT', `${S}/party`, party, 409)).error, 'contract_status_conflict');
    const file = await fetch(`http://127.0.0.1:${port}${P}/contracts/${id}/files/${f[0].file_id}`, { headers: { Authorization: `Bearer ${ADMIN}` } }); assert.deepEqual([file.status, file.headers.get('content-type')], [200, 'application/pdf']);
  });
  await t.test('ส่วนกลางตีกลับ → ส่งใหม่ → ยืนยัน → มอบเขตด้วยวันและเลขที่จากสัญญา', async () => {
    const S = `${P}/contracts/${id}`; assert.equal((await call(ADMIN, 'POST', `${S}/return`, {}, 400)).field, 'reason'); k = (await call(ADMIN, 'POST', `${S}/return`, { reason: 'พยานยังไม่เซ็น' })).contract; assert.deepEqual([k.status, k.status_note], ['offered', 'พยานยังไม่เซ็น']);
    assert.equal((await call(ADMIN, 'POST', `${S}/confirm`, { signed_on: today, ack: true }, 409)).error, 'contract_status_conflict'); await call(A.tok, 'POST', `/agent/contracts/${id}/submit`, { code: k.code, ack: true });
    assert.equal((await call(ADMIN, 'POST', `${P}/territories`, { province_code: PV, agent_org_id: A.id }, 409)).error, 'contract_required'); assert.equal((await call(ADMIN, 'POST', `${S}/confirm`, { signed_on: plus(1), ack: true }, 400)).field, 'signed_on');
    k = (await call(ADMIN, 'POST', `${S}/confirm`, { signed_on: today, ack: true })).contract; assert.equal(k.status, 'signed'); await assert.rejects(q(`UPDATE provincial.contract SET party = '{}' WHERE contract_id = $1`, [id]), /แก้ข้อความไม่ได้/);
    assert.equal((await call(ADMIN, 'POST', `${P}/territories`, { province_code: PV, agent_org_id: B.id }, 409)).error, 'contract_required');
    const terr = (await call(ADMIN, 'POST', `${P}/territories`, { province_code: PV, agent_org_id: A.id, status: 'pilot', starts_on: '2020-01-01', contract_no: 'X' }, 201)).territory; assert.equal(terr.contract_no, k.contract_no);
    const d = (await q(`SELECT to_char(starts_on, 'YYYY-MM-DD') AS s, to_char(ends_on, 'YYYY-MM-DD') AS e FROM provincial.territory WHERE territory_id = $1`, [terr.territory_id]))[0]; assert.deepEqual([d.s, d.e], [k.starts_on, k.ends_on]);
    k = (await call(ADMIN, 'GET', S)).contract; assert.equal(k.territory_id, terr.territory_id); assert.deepEqual(k.events.map((e) => e.kind), ['selected', 'party_saved', 'party_saved', 'submitted', 'returned', 'submitted', 'signed', 'territory_opened']);
    assert.equal((await call(ADMIN, 'POST', `${S}/cancel`, { reason: 'ทดสอบ' }, 409)).error, 'contract_status_conflict'); assert.ok((await call(A.tok, 'GET', `/agent/contracts/${id}`)).contract.blocks.length); assert.equal((await call(ADMIN, 'POST', `${P}/contracts`, pick(A, { scope_label: 'ก ข' }), 409)).error, 'agent_has_province'); assert.equal((await call(ADMIN, 'POST', `${P}/contracts`, pick(B), 400)).field, 'scope_label');
    await call(ADMIN, 'POST', `${P}/territories/${terr.territory_id}/status`, { status: 'ended', note: 'จบการทดสอบ' });
  });
  await t.test('เลยกำหนด ขยายเวลา ไม่รับ และยกเลิก: ปิดแล้วไม่เห็นข้อความสัญญา', async () => {
    k = (await call(ADMIN, 'POST', `${P}/contracts`, pick(B), 201)).contract; assert.notEqual(k.contract_no, 'X'); await q('UPDATE provincial.contract SET respond_by = $2 WHERE contract_id = $1', [k.contract_id, plus(-1)]);
    assert.equal((await call(B.tok, 'PUT', `/agent/contracts/${k.contract_id}/party`, party, 409)).error, 'contract_overdue'); await call(ADMIN, 'POST', `${P}/contracts/${k.contract_id}/extend`, { respond_by: plus(5) }); await call(B.tok, 'PUT', `/agent/contracts/${k.contract_id}/party`, party);
    const v = (await call(B.tok, 'POST', `/agent/contracts/${k.contract_id}/decline`, { reason: 'ไม่สะดวก' })).contract; assert.deepEqual([v.status, v.blocks], ['declined', undefined]); assert.equal((await call(B.tok, 'GET', `/agent/contracts/${k.contract_id}`)).contract.blocks, undefined);
    const c = (await call(ADMIN, 'POST', `${P}/contracts`, pick(A), 201)).contract; assert.equal((await call(ADMIN, 'POST', `${P}/contracts/${c.contract_id}/cancel`, { reason: 'เปลี่ยนแผน' })).contract.status, 'cancelled'); await call(ADMIN, 'POST', `${P}/contracts/${c.contract_id}/extend`, { respond_by: plus(5) }, 409);
  });
});
