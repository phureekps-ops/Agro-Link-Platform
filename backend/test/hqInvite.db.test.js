/*
 * End-to-end: ลิงก์และ QR ของส่วนกลาง (ข้อ 103 · grant_national_member_m9.sql)
 *  - สร้างได้ในจังหวัดที่ไม่มีพันธมิตร เลขต่อจากพันธมิตร · สมัครผ่านลิงก์นับให้ลิงก์ และสมาชิกเข้าคิวส่วนกลาง
 *  - พันธมิตรไม่เห็นและแก้ลิงก์ของส่วนกลางไม่ได้ · ส่วนกลางปิดลิงก์ของพันธมิตรไม่ได้ · มอบเขตภายหลังลิงก์ยังใช้ได้
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const signed = require('./helpers/signedContract');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ลิงก์ของส่วนกลาง', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const SECRET = `hq-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', SMS_PROVIDER: 'log', AUTH_OTP_RESEND_S: '0', RATE_LIMIT_DISABLED: 'true', STORAGE_ROOT: path.join(os.tmpdir(), `hq-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.text(); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${x.slice(0, 300)}`); return x ? JSON.parse(x) : null; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const ISO = 'TH-82'; const PROV = (await q('SELECT province_code FROM registry.province WHERE iso_code = $1', [ISO]))[0].province_code; // พังงา: ชุดทดสอบอื่นไม่ใช้
  await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [PROV]);
  const mk = async (o = {}, code = 201) => { const r = await call(ADMIN, 'POST', '/admin/campaigns', { region: ISO, kind: 'COOP', label: `งานสหกรณ์ ${tag}`, ...o }, code); return r.invite || r; };
  const register = async (code, name) => {
    const local = `08${crypto.randomInt(1e7, 9.9e7)}`; const o = await call(null, 'POST', '/auth/otp/request', { phone: local, purpose: 'signup' });
    await sleep(80); const otp = [...log.matchAll(new RegExp(`to=\\+66${local.slice(1)} .*?: (\\d{6})`, 'g'))].pop()[1];
    const v = await call(null, 'POST', '/auth/otp/verify', { challenge_id: o.challenge_id, code: otp });
    return call(null, 'POST', '/membership/register', { signup_token: v.signup_token, member_type: 'individual', name, region_code: ISO, district_code: `${ISO}-01`, businesses: ['M01'], interests: ['MARKETPLACE'], referral_code: code, consents: { terms: true, privacy: true, partner_contact: true } });
  };
  let inv; let member;

  await t.test('สร้างในจังหวัดที่ไม่มีพันธมิตร: รหัสอ่านออก เลขต่อกัน · ค่าผิดถูกปฏิเสธ', async () => {
    inv = await mk({ goal: 30 }); assert.match(inv.code, /^PNA-COOP-\d{3}$/); assert.deepEqual([inv.agent_org_id, inv.goal, inv.is_default], [null, 30, false]);
    const many = await Promise.all(Array.from({ length: 6 }, () => mk())); assert.equal(new Set(many.map((x) => x.code)).size, 6); assert.match((await mk({ kind: 'CENTRAL' })).code, /^PNA-CENTRAL-\d{3}$/);
    for (const [o, f] of [[{ kind: 'PARTNER' }, 'kind'], [{ kind: '' }, 'kind'], [{ region: 'TH-99' }, 'region'], [{ label: '' }, 'label'], [{ goal: 0 }, 'goal']]) assert.equal((await mk(o, 400)).field, f); // eslint-disable-line no-await-in-loop
    await assert.rejects(q(`UPDATE provincial.invite SET is_default = true WHERE invite_id = $1`, [inv.invite_id]), /invite_office/);
    const text = `https://x.test/signup.html?ref=${inv.code}`; assert.match((await call(ADMIN, 'POST', `/admin/campaigns/${inv.invite_id}/qr`, { text })).svg, /<svg/);
    assert.equal((await call(ADMIN, 'POST', `/admin/campaigns/${inv.invite_id}/qr`, { text: 'https://evil.test/?x=1' }, 400)).field, 'text');
  });

  await t.test('หน้าสมัครรู้จักรหัส และนับผู้สมัครให้ลิงก์ · สมาชิกเข้าคิวส่วนกลาง', async () => {
    const r = await call(null, 'GET', `/membership/referral/${inv.code.toLowerCase()}`); assert.deepEqual([r.valid, r.agent_name, r.business, r.region_code], [true, 'AgroLink ส่วนกลาง', 'M02', ISO]);
    await call(null, 'POST', `/membership/referral/${inv.code}/visit`, {}, 204);
    await register(inv.code, `สมชาย พังงา ${tag}`); const id = (await q('SELECT member_id, source FROM membership.member WHERE display_name = $1', [`สมชาย พังงา ${tag}`]))[0]; member = id.member_id; assert.equal(id.source, 'referral');
    const c = (await call(ADMIN, 'GET', `/admin/campaigns?region=${ISO}&office=hq`)).invites.find((x) => x.invite_id === inv.invite_id);
    assert.deepEqual([c.hq, c.agent_name, c.stats.visits, c.stats.registered], [true, 'AgroLink ส่วนกลาง', 1, 1]);
    const l = await call(ADMIN, 'GET', `/admin/member-queue?invite=${inv.invite_id}&reason=all&stage=all`); assert.deepEqual(l.members.map((m) => [m.member_id, m.reason]), [[member, 'no_partner']]);
    assert.equal((await call(ADMIN, 'GET', `/admin/members/${member}`)).registration.agent_name, 'AgroLink ส่วนกลาง');
  });

  await t.test('มอบเขตภายหลัง: ลิงก์ยังใช้ได้ สมาชิกย้ายไปพันธมิตร · สองฝ่ายแก้ลิงก์ของกันไม่ได้', async () => {
    const A = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'ProvincialAgent', $2, $3, 'Verified', $4)`, [A, `พันธมิตรพังงา ${tag}`, `T${crypto.randomBytes(8).toString('hex')}`, ISO]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [A]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'ProvincialAgent', 'Verified') ON CONFLICT DO NOTHING`, [A]); const tok = jwt.sign({ subjectType: 'organization', subjectId: A }, SECRET);
    await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: PROV, agent_org_id: A, status: 'pilot', starts_on: '2026-01-01' }), 201);
    assert.equal((await call(null, 'GET', `/membership/referral/${inv.code}`)).valid, true);
    assert.ok((await call(tok, 'GET', `/agent/followups?province=${PROV}&stage=all`)).members.some((m) => m.member_id === member));
    const d = await call(tok, 'GET', `/agent/invites?province=${PROV}`); assert.ok(!d.invites.some((x) => x.invite_id === inv.invite_id) && !d.kinds.some((k) => k.code === 'CENTRAL'));
    await call(tok, 'POST', `/agent/invites/${inv.invite_id}/active`, { active: false }, 404); await call(tok, 'POST', '/agent/qr', { text: `https://x.test/?ref=${inv.code}` }, 400);
    assert.equal((await call(tok, 'POST', '/agent/invites', { province: PROV, label: 'x', kind: 'CENTRAL' }, 400)).field, 'kind');
    const own = (await call(tok, 'POST', '/agent/invites', { province: PROV, label: 'ของพันธมิตร', kind: 'COOP' })).invite; assert.ok(Number(own.code.slice(-3)) > Number(inv.code.slice(-3)));
    assert.equal((await call(ADMIN, 'POST', `/admin/campaigns/${own.invite_id}/active`, { active: false }, 409)).error, 'partner_invite');
    await call(ADMIN, 'POST', `/admin/campaigns/${inv.invite_id}/active`, { active: false }); assert.equal((await call(null, 'GET', `/membership/referral/${inv.code}`)).valid, false);
    assert.equal((await call(ADMIN, 'GET', `/admin/campaigns?region=${ISO}&office=partner`)).invites.some((x) => x.hq), false);
  });
});
