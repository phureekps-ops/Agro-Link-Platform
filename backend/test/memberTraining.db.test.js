/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 4 — อบรมและเปิดใช้บริการ (grant_national_member_m4.sql)
 *  - รอบอบรมของพันธมิตรและส่วนกลาง · ลงทะเบียนเอง/พนักงานเพิ่ม · เช็กชื่อด้วย QR ในช่วงเวลา · ผลอบรม
 *  - เข้าอบรม → คิวติดตามเป็น "แนะนำบริการแล้ว" · ยกเลิกเช็กชื่อคืนสถานะ · รายการรออบรม
 *  - สมาชิกที่ใช้งานเองได้เปิดบริการและใช้งานได้โดยไม่ต้องอบรม · บริการแนะนำตามประเภทธุรกิจ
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

test('ระบบสมาชิกระดับประเทศ ช่วง 4', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `mt-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', AUTH_OTP_RESEND_S: '0', SMS_PROVIDER: 'log', STORAGE_ROOT: path.join(os.tmpdir(), `mt-${port}`), OSRM_URL: '' } });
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
    const r = await call(null, 'POST', '/auth/otp/request', { phone, purpose: 'signup' }, 200, { 'CF-Connecting-IP': `10.7.${Math.floor(ip / 250)}.${ip % 250}` }); await sleep(60);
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

  await free('TH-41'); const A = await partner('TH-44'); const B = await partner('TH-40'); const s1 = await staff(A, 'ขายหนึ่ง', 'agent.sales'); const viewer = await staff(A, 'ดูอย่างเดียว', 'agent.viewer');
  const m1 = await signup(); const m2 = await signup(); const hid = await signup({ consent: false }); const far = await signup({}, { region_code: 'TH-41', district_code: null });
  const at = (h) => new Date(Date.now() + h * 36e5).toISOString(); const form = (o = {}) => ({ province: A.prov, title: `เริ่มต้นใช้งาน ${tag}`, topics: ['BASIC', 'MARKETPLACE'], mode: 'onsite', venue: 'ศาลากลางบ้าน', starts_at: at(48), ends_at: at(51), capacity: 2, trainer: 'วิทยากร', ...o });
  const shift = (id, h) => db.query(`UPDATE membership.training SET starts_at = now() + make_interval(hours => $2), ends_at = now() + make_interval(hours => $2 + 3) WHERE training_id = $1`, [id, h]);
  const list = async (tok) => (await call(tok, 'GET', '/membership/trainings')).upcoming.filter((x) => x.title.includes(tag)); let T1;

  await t.test('สร้างรอบอบรม: ตรวจข้อมูล สิทธิ์ และเขตจังหวัด', async () => {
    for (const [o, f] of [[{ title: 'ก' }, 'title'], [{ topics: [] }, 'topics'], [{ topics: ['X'] }, 'topics'], [{ mode: 'x' }, 'mode'], [{ venue: '' }, 'venue'], [{ mode: 'online', online_url: 'http://x.y' }, 'online_url'], [{ mode: 'online', online_url: 'javascript:alert(1)' }, 'online_url'], [{ ends_at: at(47) }, 'ends_at'], [{ starts_at: 'x' }, 'starts_at'], [{ starts_at: at(-9), ends_at: at(-5) }, 'ends_at'], [{ capacity: 0 }, 'capacity'], [{ capacity: 1.5 }, 'capacity'], [{ province: undefined }, null]]) { const r = await call(A.tok, 'POST', '/agent/trainings', form(o), o.province === undefined && 'province' in o ? 201 : 400); if (f) assert.equal(r.field, f); else await call(A.tok, 'POST', `/agent/trainings/${r.training.training_id}/cancel`, { reason: 'ทดสอบ' }); } // eslint-disable-line no-await-in-loop
    await call(A.tok, 'POST', '/agent/trainings', form({ province: B.prov }), 404); await call(viewer.tok, 'POST', '/agent/trainings', form(), 403); await call(m1.tok, 'POST', '/agent/trainings', form(), 403);
    T1 = await call(s1.tok, 'POST', '/agent/trainings', form(), 201); assert.match(T1.join.url, /training\.html\?c=[A-Z2-9]{8}$/); assert.match(T1.join.svg, /<svg/); assert.match(T1.checkin.url, /\?in=/); assert.equal(T1.training.registered, 0);
    const id = T1.training.training_id; for (const [m, p, b] of [['GET', ''], ['PUT', '', form()], ['POST', '/cancel', { reason: 'ลอง' }], ['POST', '/entries', { member_id: m1.id }]]) await call(B.tok, m, `/agent/trainings/${id}${p}`, b, 404); // eslint-disable-line no-await-in-loop
    const v = await call(viewer.tok, 'GET', `/agent/trainings/${id}`); assert.equal(v.can_manage, false); assert.equal(v.checkin, undefined, 'ผู้ดูอย่างเดียวไม่เห็น QR เช็กชื่อ');
  });

  await t.test('สมาชิกลงทะเบียนเอง: เห็นรอบของจังหวัดตน · ที่นั่งเต็ม · ยกเลิกและลงใหม่ · แข่งกันที่นั่งสุดท้าย', async () => {
    const { code } = T1.training; const pub = await call(null, 'GET', `/membership/trainings/public/${code}`); assert.equal(pub.seats_left, 2); assert.equal(pub.registered, undefined); assert.equal(pub.training_id, undefined); await call(null, 'GET', '/membership/trainings/public/ABCDEFGH', undefined, 404);
    const l = await list(m1.tok); assert.equal(l.length, 1); assert.equal(l[0].matched, true); assert.equal(l[0].mine, null); assert.equal((await list(far.tok)).length, 0);
    assert.equal((await call(m1.tok, 'POST', `/membership/trainings/${code}/register`, {}, 400)).error, 'ack_required'); await call(null, 'POST', `/membership/trainings/${code}/register`, { ack: true }, 401);
    await call(m1.tok, 'POST', `/membership/trainings/${code}/register`, { ack: true }); await call(m1.tok, 'POST', `/membership/trainings/${code}/register`, { ack: true }); assert.ok((await list(m1.tok))[0].mine);
    const race = await Promise.all([m2, hid, far].map((m) => fetch(`${base}/membership/trainings/${code}/register`, { method: 'POST', headers: { Authorization: `Bearer ${m.tok}`, 'Content-Type': 'application/json' }, body: '{"ack":true}' }).then((r) => r.status))); assert.deepEqual(race.sort(), [200, 409, 409]);
    await db.query(`UPDATE membership.training_entry SET cancelled_at = now() WHERE training_id = $1 AND member_id <> $2`, [T1.training.training_id, m1.id]); await call(m1.tok, 'POST', `/membership/trainings/${code}/cancel`, {}); assert.equal((await list(m1.tok))[0].mine, null); assert.equal((await call(m1.tok, 'POST', `/membership/trainings/${code}/cancel`, {}, 409)).error, 'not_registered');
    await call(m1.tok, 'POST', `/membership/trainings/${code}/register`, { ack: true }); assert.equal((await call(A.tok, 'PUT', `/agent/trainings/${T1.training.training_id}`, form({ capacity: 50 }))).training.capacity, 50);
  });

  await t.test('พนักงานเพิ่มสมาชิก: เฉพาะรายที่มองเห็นในคิว · รายอื่นต้องลงทะเบียนเอง ไม่บอกว่าเลขมีอยู่', async () => {
    const u = `/agent/trainings/${T1.training.training_id}/entries`; const r = await call(s1.tok, 'POST', u, { member_code: m2.code }); assert.equal(r.entries.length, 2); assert.ok(!JSON.stringify(r).includes(m2.phone.slice(1)));
    for (const c of [hid.code, far.code, 'AGL-0000-0000-0']) assert.equal((await call(s1.tok, 'POST', u, { member_code: c }, 409)).error, 'member_must_join_self'); await call(s1.tok, 'POST', u, { member_code: 'x' }, 400); // eslint-disable-line no-await-in-loop
  });

  await t.test('เช็กชื่อด้วย QR เฉพาะช่วงเวลา → คิวติดตามเป็นแนะนำบริการแล้ว · มาหน้างานโดยไม่ลงทะเบียนได้', async () => {
    const id = T1.training.training_id; const token = T1.checkin.url.split('in=')[1]; const F = (m) => `/agent/followups/${m.id}`;
    assert.equal((await call(null, 'GET', `/membership/trainings/checkin/${token}`)).open, false); assert.equal((await call(m1.tok, 'POST', '/membership/trainings/checkin', { token, ack: true }, 409)).error, 'checkin_closed'); assert.equal((await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m2.id}`, { attended: true }, 409)).error, 'training_not_started');
    await call(m1.tok, 'POST', '/membership/trainings/checkin', { token: T1.training.code, ack: true }, 404); await shift(id, -1); assert.equal((await call(null, 'GET', `/membership/trainings/checkin/${token}`)).open, true);
    let r = await call(m1.tok, 'POST', '/membership/trainings/checkin', { token, ack: true }); assert.equal(r.checked_in.first, true); r = await call(m1.tok, 'POST', '/membership/trainings/checkin', { token, ack: true }); assert.equal(r.checked_in.first, false);
    await call(hid.tok, 'POST', '/membership/trainings/checkin', { token, ack: true }); await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m2.id}`, { attended: true });
    const d = await call(A.tok, 'GET', `/agent/trainings/${id}`); assert.deepEqual([d.training.registered, d.training.attended], [3, 3]); assert.deepEqual(d.entries.map((e) => [e.source, e.attended_via]).sort(), [['checkin', 'qr'], ['self', 'qr'], ['staff', 'staff']]);
    const f = await call(A.tok, 'GET', F(m1)); assert.equal(f.member.stage, 'introduced'); assert.match(f.contacts[0].note, /เข้าอบรม/); assert.equal(f.trainings.length, 1); await call(A.tok, 'GET', F(hid), undefined, 404);
    assert.equal((await call(A.tok, 'POST', `/agent/trainings/${id}/cancel`, { reason: 'ลอง' }, 409)).error, 'training_started');
    // เช็กผิดคน → ยกเลิกแล้วคิวกลับเป็นเดิม
    await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m2.id}`, { attended: false }); assert.equal((await call(A.tok, 'GET', F(m2))).member.stage, 'new'); await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m2.id}`, { result: 'passed' }, 409);
  });

  await t.test('ผลอบรมและรายการรออบรม', async () => {
    const id = T1.training.training_id; const waiting = async () => (await call(A.tok, 'GET', `/agent/followups?province=${A.prov}&q=${tag}&stage=training`)).members.map((m) => m.member_id).sort();
    assert.deepEqual(await waiting(), []); await call(m2.tok, 'PUT', '/membership/trainings/need', { need: 'want' }); assert.deepEqual(await waiting(), [m2.id]); await call(m2.tok, 'PUT', '/membership/trainings/need', { need: 'x' }, 400);
    await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m1.id}`, { result: 'x' }, 400); await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m1.id}`, { result: 'needs_help', note: 'ลงขายสินค้ายังไม่คล่อง' }); assert.deepEqual(await waiting(), [m1.id, m2.id].sort());
    await call(s1.tok, 'POST', `/agent/followups/${m2.id}/claim`, {}); const r = await call(s1.tok, 'POST', `/agent/followups/${m2.id}/training-need`, { need: 'self' }); assert.equal(r.member.training.wants, false); await call(s1.tok, 'POST', `/agent/trainings/${id}/entries/${m1.id}`, { result: 'passed' }); assert.deepEqual(await waiting(), []);
    const d = await call(A.tok, 'GET', `/agent/trainings/demand?province=${A.prov}`); assert.ok(d.members >= 3); assert.ok(d.interests.find((x) => x.code === 'MARKETPLACE').n >= 3); assert.ok(!JSON.stringify(d).includes(tag));
    const past = await call(m1.tok, 'GET', '/membership/trainings'); assert.equal(past.upcoming.filter((x) => x.mine && x.mine.result === 'passed').length, 1);
  });

  await t.test('ไม่อบรมก็เปิดบริการและใช้งานได้ · บริการแนะนำตามประเภทธุรกิจ', async () => {
    const x = await signup({}, { businesses: ['M01', 'M10'], interests: ['CARBON'] }); await call(x.tok, 'PUT', '/membership/trainings/need', { need: 'self' });
    let me = await call(x.tok, 'GET', '/membership/me'); assert.equal(me.recommended[0].code, 'CARBON'); assert.ok(me.recommended.every((s) => s.status === 'not_activated')); assert.ok(me.recommended.some((s) => s.code === 'TRANSPORT_NETWORK')); assert.ok(!me.recommended.some((s) => s.code === 'DAIRY'));
    me = await call(x.tok, 'POST', '/membership/activate', { id_number: id13('3'), trade_name: `รถ ${tag}` }); const st = Object.fromEntries(me.recommended.map((s) => [s.code, s])); assert.equal(st.CARBON.status, 'ready'); assert.equal(st.CARBON.portal.url, 'carbon-credit.html'); assert.equal(st.TRANSPORT_NETWORK.status, 'review');
    await call(me.opened[0].session.access_token, 'GET', '/farmer/dashboard'); assert.equal((await one('SELECT count(*)::int AS n FROM membership.training_entry WHERE member_id = $1', [x.id])).n, 0);
    const f = await call(A.tok, 'GET', `/agent/followups/${x.id}`); assert.deepEqual(f.member.services.map((s) => s.code).sort(), Object.keys(st).sort());
  });

  await t.test('ส่วนกลาง: รอบทั่วประเทศและรอบรายจังหวัด · เห็นรอบของพันธมิตรแต่แก้ไม่ได้ · พันธมิตรพ้นเขตแล้วรอบหายจากสมาชิก', async () => {
    const g = await call(ADMIN, 'POST', '/admin/trainings', { ...form(), province: undefined, mode: 'online', online_url: 'https://meet.example.com/a', topics: ['CARBON'] }, 201); assert.equal((await call(ADMIN, 'POST', '/admin/trainings', { ...form(), region: 'TH-99' }, 400)).field, 'region');
    const l = await list(far.tok); assert.equal(l.length, 1); assert.equal(l[0].organizer, 'AgroLink ส่วนกลาง'); assert.ok(!JSON.stringify(l).includes('meet.example.com'), 'ลิงก์ห้องประชุมเห็นเมื่อลงทะเบียนแล้ว'); const r = await call(far.tok, 'POST', `/membership/trainings/${g.training.code}/register`, { ack: true }); assert.equal(r.upcoming.find((x) => x.mine).mine.online_url, 'https://meet.example.com/a');
    assert.equal((await call(ADMIN, 'PUT', `/admin/trainings/${T1.training.training_id}`, form(), 409)).error, 'not_organizer'); assert.equal((await call(ADMIN, 'GET', `/admin/trainings/${T1.training.training_id}`)).can_manage, false); await call(A.tok, 'GET', `/agent/trainings/${g.training.training_id}`, undefined, 404);
    const c = await call(A.tok, 'POST', '/agent/trainings', form({ title: `รอบสอง ${tag}` }), 201); assert.ok((await list(m1.tok)).some((x) => x.code === c.training.code)); await free('TH-44'); assert.ok(!(await list(m1.tok)).some((x) => x.code === c.training.code)); await call(m1.tok, 'POST', `/membership/trainings/${c.training.code}/register`, { ack: true }, 404); await call(A.tok, 'GET', `/agent/trainings/${c.training.training_id}`, undefined, 404);
  });

  await t.test('ความคืบหน้า Academy ของทีม: เจ้าของเห็นเฉพาะทีมตน', async () => {
    await call(null, 'GET', '/nextgen77/ready'); await call(B.tok, 'POST', '/nextgen77/study', { action: 'open' }); const b1 = await staff(B, 'ทีมบี', 'agent.sales'); await call(b1.tok, 'POST', '/nextgen77/study', { action: 'open' }); await call(b1.tok, 'POST', '/nextgen77/study', { action: 'quiz', lesson: 0, answer: 1 });
    const r = await call(B.tok, 'GET', '/agent/trainings/academy'); assert.equal(r.academy.length, 2); assert.equal(r.academy.find((x) => x.subject_id === b1.id).done, 1); await call(b1.tok, 'GET', '/agent/trainings/academy', undefined, 403); assert.equal((await call(A.tok, 'GET', '/agent/trainings/academy')).academy.length, 0);
  });
});
