/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 3 — ส่งต่อและติดตาม (grant_national_member_m3.sql)
 *  - จังหวัดมีพันธมิตร → คิวของพันธมิตร · ไม่มีพันธมิตร → คิวส่วนกลาง · พันธมิตรเปิดข้อมูลจังหวัดอื่นไม่ได้
 *  - ความยินยอม: บุคคลที่ไม่ยินยอมเห็นเป็นจำนวน · ถอนแล้วหายทันที · เบอร์เปิดทีละรายและบันทึก
 *  - ทีม: ผู้ชวน/ผู้ช่วยสมัครได้รับมอบหมายเอง · ฝ่ายขายไม่เห็นรายของเพื่อน · ผู้ดูอย่างเดียวทำงานไม่ได้
 *  - อีเมลแจ้งเฉพาะจำนวน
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

test('ระบบสมาชิกระดับประเทศ ช่วง 3', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `mf-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', AUTH_OTP_RESEND_S: '0', SMS_PROVIDER: 'log', STORAGE_ROOT: path.join(os.tmpdir(), `mf-${port}`), OSRM_URL: '' } });
  srv.log = ''; srv.stdout.on('data', (d) => { srv.log += d; }); srv.stderr.on('data', (d) => { srv.log += d; });
  for (let i = 0; i < 100 && !/listening on port/.test(srv.log); i += 1) await sleep(100);
  assert.match(srv.log, /listening on port/); await sleep(300);
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(srv.log); srv.kill(); await db.end(); await require('../src/db/pool').pool.end(); });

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
    const r = await call(null, 'POST', '/auth/otp/request', { phone, purpose: 'signup' }, 200, { 'CF-Connecting-IP': `10.8.${Math.floor(ip / 250)}.${ip % 250}` }); await sleep(60);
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
  const names = (d) => d.members.map((m) => m.member_id); const q = (p, extra = '') => `/agent/followups?province=${p.prov}&q=${tag}${extra}`; const hq = (extra = '') => `/admin/member-queue?q=${tag}${extra}`;

  for (const x of ['TH-10', 'TH-41']) await free(x); // eslint-disable-line no-await-in-loop
  const A = await partner('TH-44'); const B = await partner('TH-40');
  const boss = await staff(A, 'ผู้จัดการ', 'agent.manager'); const s1 = await staff(A, 'ขายหนึ่ง', 'agent.sales'); const s2 = await staff(A, 'ขายสอง', 'agent.sales'); const viewer = await staff(A, 'ดูอย่างเดียว', 'agent.viewer');
  const m44 = await signup(); const m44no = await signup({ consent: false }); const m40 = await signup({}, { region_code: 'TH-40', district_code: null }); const m41 = await signup({}, { region_code: 'TH-41', district_code: null });
  const org44 = await signup({ consent: false }, { member_type: 'organization', name: `บจก.หนึ่ง ${tag}`, contact_name: 'สมหญิง', businesses: ['M10'] }); const m16 = await signup({}, { businesses: ['M16'] });

  await t.test('ส่งต่อตามจังหวัดหลัก: มีพันธมิตร → คิวพันธมิตร · ไม่มี → คิวส่วนกลาง', async () => {
    const d = await call(A.tok, 'GET', q(A)); assert.deepEqual(names(d).sort(), [m44.id, org44.id, m16.id].sort()); assert.equal(d.counts.new, 3); assert.ok(d.hidden >= 1, 'บุคคลที่ไม่ยินยอมนับอย่างเดียว'); assert.ok(!JSON.stringify(d).includes(m44no.id));
    assert.deepEqual(names(await call(B.tok, 'GET', q(B))), [m40.id]);
    const h = await call(ADMIN, 'GET', hq()); const why = Object.fromEntries(h.members.map((m) => [m.member_id, m.reason])); assert.deepEqual(why, { [m41.id]: 'no_partner', [m44no.id]: 'no_consent', [org44.id]: 'no_consent', [m16.id]: 'business' });
    assert.deepEqual(names(await call(ADMIN, 'GET', hq('&reason=no_partner'))), [m41.id]); assert.equal((await call(ADMIN, 'GET', hq('&reason=all'))).total, 6);
  });

  await t.test('พันธมิตรเปิดข้อมูลจังหวัดอื่นไม่ได้ทุกเส้นทาง', async () => {
    await call(A.tok, 'GET', `/agent/followups?province=${B.prov}`, undefined, 404);
    for (const id of [m40.id, m41.id, m44no.id, crypto.randomUUID(), 'x']) {
      /* eslint-disable no-await-in-loop */
      await call(A.tok, 'GET', `/agent/followups/${id}`, undefined, 404);
      for (const [p, b] of [['claim'], ['assign', { staff_id: s1.id }], ['phone'], ['contacts', { kind: 'call', note: 'ลอง' }], ['close', { closed: true, reason: 'ลอง' }]]) await call(boss.tok, 'POST', `/agent/followups/${id}/${p}`, b || {}, 404);
      /* eslint-enable no-await-in-loop */
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM membership.follow_up WHERE member_id = ANY($1::uuid[])', [[m40.id, m41.id, m44no.id]])).n, 0);
    await call(ADMIN, 'GET', q(A), undefined, 403); await call(A.tok, 'GET', hq(), undefined, 403); await call(m44.tok, 'GET', q(A), undefined, 403); await call(null, 'GET', q(A), undefined, 401);
  });

  await t.test('เบอร์: รายการไม่มีเบอร์ · เปิดทีละราย ต้องเป็นผู้รับผิดชอบและสมาชิกยินยอม · บันทึกทุกครั้ง', async () => {
    const d = await call(A.tok, 'GET', q(A)); assert.ok(!JSON.stringify(d).includes(m44.phone.slice(1))); const o = d.members.find((m) => m.member_id === org44.id); assert.equal(o.contact_name, null); assert.equal(o.can_call, false);
    assert.equal((await call(s1.tok, 'POST', `/agent/followups/${m44.id}/phone`, {}, 409)).error, 'claim_first'); await call(viewer.tok, 'POST', `/agent/followups/${m44.id}/phone`, {}, 403);
    const c = await call(s1.tok, 'POST', `/agent/followups/${m44.id}/claim`, {}); assert.equal(c.member.owner.me, true);
    assert.equal((await call(s1.tok, 'POST', `/agent/followups/${m44.id}/phone`, {})).phone, m44.phone); assert.equal((await call(A.tok, 'POST', `/agent/followups/${org44.id}/phone`, {}, 409)).error, 'contact_not_consented');
    const x = await call(A.tok, 'GET', `/agent/followups/${m44.id}`); assert.deepEqual(x.contacts.map((k) => k.kind), ['phone_viewed', 'assign']); assert.match(x.contacts[0].by, /ขายหนึ่ง/);
  });

  await t.test('ทีม: ฝ่ายขายไม่เห็นรายของเพื่อน · รับซ้ำไม่ได้ · ผู้จัดการมอบหมายต่อ · พ้นทีม = ไม่มีผู้รับผิดชอบ', async () => {
    assert.ok(!names(await call(s2.tok, 'GET', q(A))).includes(m44.id)); await call(s2.tok, 'GET', `/agent/followups/${m44.id}`, undefined, 404);
    assert.equal((await call(s2.tok, 'POST', `/agent/followups/${m44.id}/claim`, {}, 409)).error, 'already_claimed'); assert.equal((await call(s2.tok, 'POST', `/agent/followups/${m16.id}/assign`, { staff_id: s2.id }, 409)).error, 'cannot_assign');
    assert.ok(names(await call(viewer.tok, 'GET', q(A))).includes(m44.id)); await call(viewer.tok, 'POST', `/agent/followups/${m16.id}/claim`, {}, 403); await call(viewer.tok, 'POST', `/agent/followups/${m16.id}/contacts`, { kind: 'call', note: 'โทร' }, 403);
    for (const bad of [viewer.id, crypto.randomUUID(), 'x']) await call(boss.tok, 'POST', `/agent/followups/${m44.id}/assign`, { staff_id: bad }, 400); // eslint-disable-line no-await-in-loop
    const r = await call(boss.tok, 'POST', `/agent/followups/${m44.id}/assign`, { staff_id: s2.id }); assert.equal(r.member.owner.id, s2.id); await call(s1.tok, 'GET', `/agent/followups/${m44.id}`, undefined, 404);
    assert.deepEqual(names(await call(s2.tok, 'GET', q(A, '&owner=me'))), [m44.id]);
    // แข่งกันรับเรื่อง ได้คนเดียว
    const race = await Promise.all([s1, s2].map((s) => fetch(`${base}/agent/followups/${m16.id}/claim`, { method: 'POST', headers: { Authorization: `Bearer ${s.tok}` } }).then((x) => x.status))); assert.deepEqual(race.sort(), [200, 409]);
    await call(boss.tok, 'POST', `/agent/followups/${m16.id}/assign`, { staff_id: null });
  });

  await t.test('บันทึกการติดต่อ นัดถัดไป แนะนำบริการ และหยุดติดตาม', async () => {
    const u = `/agent/followups/${m44.id}`; const past = new Date(Date.now() - 3600e3).toISOString();
    for (const [b, f] of [[{ kind: 'x', note: 'ทดสอบ' }, 'kind'], [{ kind: 'call', note: '' }, 'note'], [{ kind: 'call', note: 'โทรแล้ว', happened_at: new Date(Date.now() + 864e5).toISOString() }, 'happened_at'], [{ kind: 'call', note: 'โทรแล้ว', next_action: 'โทรอีก' }, 'next_action_at'], [{ kind: 'call', note: 'โทรแล้ว', introduced: 'yes' }, 'introduced']]) assert.equal((await call(s2.tok, 'POST', `${u}/contacts`, b, 400)).field, f); // eslint-disable-line no-await-in-loop
    let r = await call(s2.tok, 'POST', `${u}/contacts`, { kind: 'note', note: 'โน้ตอย่างเดียวไม่นับว่าติดต่อแล้ว' }); assert.equal(r.member.stage, 'new');
    r = await call(s2.tok, 'POST', `${u}/contacts`, { kind: 'call', note: 'รับสาย สนใจขายข้าว', next_action: 'นัดเข้าพบ', next_action_at: past }); assert.equal(r.member.stage, 'contacted');
    let d = await call(s2.tok, 'GET', q(A, '&stage=due')); assert.equal(d.due, 1); assert.deepEqual(names(d), [m44.id]); assert.equal((await call(s2.tok, 'GET', '/agent/followups/summary')).due, 1);
    r = await call(s2.tok, 'POST', `${u}/contacts`, { kind: 'visit', note: 'อธิบายตลาดสินค้า', introduced: true }); assert.equal(r.member.stage, 'introduced'); assert.equal(r.member.next_action_at, null, 'บันทึกใหม่ปิดนัดเดิม'); assert.equal((await call(s2.tok, 'GET', q(A, '&stage=due'))).total, 0);
    await call(s2.tok, 'POST', `${u}/close`, { closed: true }, 400); r = await call(s2.tok, 'POST', `${u}/close`, { closed: true, reason: 'ย้ายไปทำงานอื่น' }); assert.equal(r.member.stage, 'closed'); assert.equal((await call(s2.tok, 'POST', `${u}/contacts`, { kind: 'call', note: 'โทร' }, 409)).error, 'follow_up_closed');
    d = await call(s2.tok, 'GET', q(A)); assert.ok(!names(d).includes(m44.id)); assert.equal(d.counts.closed, 1); r = await call(s2.tok, 'POST', `${u}/close`, { closed: false }); assert.equal(r.member.stage, 'introduced');
    // ตรวจสอบตัวตนผ่าน → ขั้นเลื่อนเอง
    const nid = id13('3'); await call(m44.tok, 'POST', '/membership/activate', { id_number: nid }); assert.equal((await call(s2.tok, 'GET', u)).member.stage, 'introduced');
    await db.query(`UPDATE identity.farmer SET status = 'active' WHERE farmer_id = (SELECT subject_id FROM membership.member_account WHERE member_id = $1 AND subject_type = 'farmer')`, [m44.id]); r = await call(s2.tok, 'GET', u); assert.equal(r.member.stage, 'ready');
  });

  await t.test('ถอนความยินยอม → หายจากพันธมิตรทันที เข้าคิวส่วนกลาง · ยินยอมใหม่ → กลับมา', async () => {
    const x = await signup(); await call(s1.tok, 'POST', `/agent/followups/${x.id}/claim`, {}); await call(x.tok, 'PUT', '/membership/consents', { consents: { partner_contact: false } });
    await call(s1.tok, 'GET', `/agent/followups/${x.id}`, undefined, 404); await call(s1.tok, 'POST', `/agent/followups/${x.id}/phone`, {}, 404); assert.equal((await call(ADMIN, 'GET', hq('&reason=no_consent'))).members.some((m) => m.member_id === x.id), true);
    await call(x.tok, 'PUT', '/membership/consents', { consents: { partner_contact: true } }); assert.equal((await call(s1.tok, 'GET', `/agent/followups/${x.id}`)).member.owner.me, true);
  });

  await t.test('ผู้ช่วยสมัครและเจ้าของลิงก์ได้รับมอบหมายเอง · ชวนข้ามเขตไม่ได้สิทธิ์ดูแล', async () => {
    const code = (await call(s1.tok, 'POST', '/agent/invites', { province: A.prov, label: 'ลงพื้นที่' })).invite.code;
    const a = await signup({}, { referral_code: code }); assert.equal((await call(s1.tok, 'GET', `/agent/followups/${a.id}`)).member.owner.me, true);
    const b = await signup({}, { referral_code: code, assisted: true }, s2.tok); assert.equal((await call(s2.tok, 'GET', `/agent/followups/${b.id}`)).member.owner.me, true);
    const far = await signup({}, { referral_code: code, region_code: 'TH-41', district_code: null }); await call(s1.tok, 'GET', `/agent/followups/${far.id}`, undefined, 404); assert.ok(names(await call(ADMIN, 'GET', hq('&reason=no_partner'))).includes(far.id));
    await call(boss.tok, 'POST', `/agent/team/${s1.id}/deactivate`, {}); const r = await call(boss.tok, 'GET', `/agent/followups/${a.id}`); assert.equal(r.member.owner, null); await call(s1.tok, 'GET', q(A), undefined, 403);
  });

  await t.test('คิวส่วนกลาง: รับเรื่อง เปิดเบอร์ ติดต่อ · เห็นพันธมิตรที่ยังไม่ติดต่อเกินกำหนด · เปลี่ยนพันธมิตรแล้วไม่เห็นบันทึกเดิม', async () => {
    const u = `/admin/member-queue/${m41.id}`; await call(ADMIN, 'POST', `${u}/claim`, {}); assert.equal((await call(ADMIN, 'POST', `${u}/phone`, {})).phone, m41.phone);
    let r = await call(ADMIN, 'POST', `${u}/contacts`, { kind: 'call', note: 'แนะนำระบบ', introduced: true }); assert.equal(r.member.stage, 'introduced'); assert.deepEqual(names(await call(ADMIN, 'GET', hq('&owner=me'))), [m41.id]);
    await db.query(`UPDATE membership.member SET created_at = now() - interval '4 days' WHERE member_id = $1`, [m40.id]); assert.deepEqual(names(await call(ADMIN, 'GET', hq('&reason=late'))), [m40.id]);
    await call(B.tok, 'POST', `/agent/followups/${m40.id}/contacts`, { kind: 'line', note: 'ทักไลน์แล้ว' }); assert.equal((await call(ADMIN, 'GET', hq('&reason=late'))).total, 0); r = await call(ADMIN, 'GET', `/admin/member-queue/${m40.id}`); assert.match(r.contacts[0].office, /พันธมิตร TH-40/);
    const N = await partner('TH-40'); await call(B.tok, 'GET', `/agent/followups/${m40.id}`, undefined, 404); r = await call(N.tok, 'GET', `/agent/followups/${m40.id}`); assert.equal(r.member.stage, 'new'); assert.equal(r.contacts.length, 0);
    await db.query(`UPDATE provincial.territory SET status = 'suspended' WHERE agent_org_id = $1 AND status = 'active'`, [N.id]); await call(N.tok, 'GET', `/agent/followups/${m40.id}`, undefined, 404); assert.equal((await call(ADMIN, 'GET', `/admin/member-queue/${m40.id}`)).member.reason, 'no_partner');
  });

  await t.test('อีเมลแจ้งสมาชิกใหม่: จำนวนอย่างเดียว ไม่ส่งซ้ำ ส่งไม่สำเร็จลองใหม่', async () => {
    const F = require('../src/lib/memberFollowup'); const mail = require('../src/lib/workosNotify'); const box = []; let bad = false; mail.setSender(async (m) => { if (bad) throw new Error('smtp down'); box.push(m); }); // eslint-disable-line global-require
    const run = () => require('../src/db/pool').withServiceRole((c) => F.flushNotices(c, { force: true })); // eslint-disable-line global-require
    await call(A.tok, 'PUT', '/organization/notify-email', { notify_email: `a-${tag}@example.com` }); const mine = () => box.filter((m) => m.to === `a-${tag}@example.com`);
    await run(); assert.equal(mine().length, 0, 'รอบแรกเริ่มนับ ไม่ส่งยอดเก่า');
    const back = (min) => db.query(`UPDATE membership.office_notice SET seen_until = now() - interval '1 hour', last_try_at = last_try_at - make_interval(mins => $2) WHERE office = $1`, [A.id, min]);
    await db.query(`UPDATE membership.member SET created_at = now() - interval '10 minutes' WHERE member_id = ANY($1::uuid[])`, [[m16.id, m44no.id]]); await back(0); bad = true; await run(); assert.match((await one('SELECT last_error FROM membership.office_notice WHERE office = $1', [A.id])).last_error, /smtp down/);
    bad = false; await run(); assert.equal(mine().length, 0, 'รอ 10 นาทีก่อนลองใหม่'); await back(11); await run(); assert.equal(mine().length, 1); assert.match(mine()[0].subject, /สมาชิกใหม่ \d+ ราย/); assert.ok(!mine()[0].text.includes(tag)); await run(); assert.equal(mine().length, 1);
    mail.setSender(null);
  });
});
