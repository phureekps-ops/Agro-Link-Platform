/*
 * End-to-end: Provincial Portal ระยะ 1 — ตัวแทนจังหวัด (grant_provincial_agent_p1.sql)
 *  - ส่วนกลางมอบเขต (1 จังหวัด 1 ราย · 1 รายหลายจังหวัด · ตัวแทนต้องผ่าน KYB + บทบาท)
 *  - พอร์ทัลตัวแทนเห็นเฉพาะเขตตน: ตัวเลขรวม รายชื่อองค์กร สหกรณ์ที่ยังไม่เข้าระบบ
 *  - ลิงก์ชวนสมัคร (เกษตรกร/องค์กร) บันทึกผู้ชวน · ลิงก์ปิด/เขตระงับ = ไม่นับ · รหัสผิดไม่ทำให้การสมัครล้ม
 *  - หน้าเว็บจังหวัด: ตัวแทนแก้ → ส่งตรวจ → ส่วนกลางตีกลับ/อนุมัติ → เผยแพร่ (ร่างใหม่ไม่กระทบฉบับเผยแพร่)
 *  - ระงับ/เปิดคืน/สิ้นสุด (สิ้นสุด = ลิงก์ปิด หน้าเว็บปิด มอบตัวแทนรายใหม่ได้)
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
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('ตัวแทนจังหวัด ระยะ 1: มอบเขต → ภาพรวม/สมาชิก → ลิงก์ชวนสมัคร → หน้าเว็บจังหวัด (อนุมัติ) → ระงับ/สิ้นสุด', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `pa-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pa-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill(); await db.end();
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
  const tag = crypto.randomBytes(3).toString('hex');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  async function org(type, name, { region = 'TH-74', role = 'Verified' } = {}) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    if (role) await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, role]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const KK = 'KHON_KAEN';
  // เขตที่ค้างจากการรันครั้งก่อน (ฐานข้อมูลทดสอบในเครื่อง) — ปิดก่อนเริ่ม
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date)
                   WHERE province_code IN ('KHON_KAEN', 'ROI_ET', 'MAHA_SARAKHAM') AND status <> 'ended'`);
  await db.query(`UPDATE provincial.page SET published = NULL, draft = '{}'::jsonb, status = 'draft' WHERE province_code IN ('KHON_KAEN', 'ROI_ET', 'MAHA_SARAKHAM')`);
  const A = await org('ProvincialAgent', 'ตัวแทนขอนแก่น', { region: 'TH-40' });
  const B = await org('ProvincialAgent', 'ตัวแทนรายที่สอง', { region: 'TH-40' });
  const P = await org('ProvincialAgent', 'ตัวแทนรออนุมัติ', { region: 'TH-40', role: 'Pending' });
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  // ---- 1) ตัวแทนที่บทบาทยังไม่อนุมัติ = 403 role_not_verified · ยังไม่มีเขต = รายการว่าง
  assert.equal((await call(P.tok, 'GET', '/agent/me', undefined, 403)).error, 'role_not_verified');
  assert.deepEqual((await call(A.tok, 'GET', '/agent/me')).territories, []);
  assert.equal((await call(A.tok, 'GET', `/agent/overview?province=${KK}`, undefined, 404)).error, 'province_not_assigned');
  await call(A.tok, 'GET', '/admin/provincial/provinces', undefined, 403);

  // ---- 2) ส่วนกลางมอบเขต: 1 จังหวัด 1 ราย · 1 รายหลายจังหวัด · ต้องผ่าน KYB + บทบาท
  const assign = async (agent, province, expect = 201, extra = {}) => {
    const body = { province_code: province, agent_org_id: agent.id, status: 'pilot', starts_on: today, contract_no: `AG-${tag}-${crypto.randomBytes(2).toString('hex')}`, ...extra };
    return call(ADMIN, 'POST', '/admin/provincial/territories', expect === 201 ? await signed(body) : body, expect);
  };
  const tKK = (await assign(A, KK)).territory;
  assert.equal((await assign(B, KK, 409)).error, 'contract_required');
  assert.equal((await assign(P, 'MAHA_SARAKHAM', 409)).error, 'agent_not_verified');
  assert.equal((await assign(B, 'NOWHERE', 400)).field, 'province_code');
  await assign(A, 'ROI_ET');
  const me = await call(A.tok, 'GET', '/agent/me');
  assert.deepEqual(me.territories.map((t) => [t.province_code, t.status, t.slug]).sort(), [['KHON_KAEN', 'pilot', 'khon-kaen'], ['ROI_ET', 'pilot', 'roi-et']]);
  const ag = (await call(ADMIN, 'GET', '/admin/provincial/agents')).agents.find((x) => x.org_id === A.id);
  assert.deepEqual([ag.ready, ag.territories.length], [true, 2]);

  // ---- 3) ภาพรวม/สมาชิกของจังหวัด (เห็นเฉพาะเขตตน)
  const before = (await call(A.tok, 'GET', `/agent/overview?province=${KK}`)).stats;
  const C1 = await org('Cooperative', 'สหกรณ์การเกษตรบ้านไผ่', { region: 'TH-40' });
  await org('Buyer', 'ร้านอาหารขอนแก่น', { region: 'TH-40' });
  await call(A.tok, 'GET', '/agent/overview?province=MAHA_SARAKHAM', undefined, 404);
  await call(B.tok, 'GET', `/agent/overview?province=${KK}`, undefined, 404);
  let ov = await call(A.tok, 'GET', `/agent/overview?province=${KK}`);
  assert.equal(ov.stats.organizations.total, before.organizations.total + 2);
  assert.equal(ov.stats.organizations.new_30d, before.organizations.new_30d + 2);
  assert.ok(ov.stats.organizations.by_type.some((r) => r.org_type === 'Cooperative' && r.label === 'สหกรณ์การเกษตร'));
  assert.ok(!ov.stats.organizations.by_type.some((r) => r.org_type === 'ProvincialAgent'), 'ไม่นับองค์กรตัวแทน');
  const mem = await call(A.tok, 'GET', `/agent/members?province=${KK}&q=${encodeURIComponent(`บ้านไผ่ ${tag}`)}`);
  assert.deepEqual(mem.members.map((m) => [m.org_id, m.org_type_th, m.via_my_invite]), [[C1.id, 'สหกรณ์การเกษตร', false]]);
  assert.ok(Array.isArray((await call(A.tok, 'GET', `/agent/coop-prospects?province=${KK}`)).prospects));

  // ---- 4) ลิงก์ชวนสมัคร: ลิงก์หน้าเว็บสร้างให้อัตโนมัติ · สร้างเพิ่ม · สมัครด้วยรหัส = บันทึกผู้ชวน
  let inv = (await call(A.tok, 'GET', `/agent/invites?province=${KK}`)).invites;
  assert.deepEqual([inv.length, inv[0].is_default, inv[0].label], [1, true, 'หน้าเว็บจังหวัด']);
  const fair = (await call(A.tok, 'POST', '/agent/invites', { province: KK, label: 'งานเกษตรแฟร์ ม.ขอนแก่น' })).invite;
  assert.match(fair.code, /^[A-Z0-9]{8}$/);
  assert.equal((await call(A.tok, 'POST', '/agent/invites', { province: KK, label: '' }, 400)).field, 'label');
  const nid = () => `1${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  const phone = () => `09${String(Date.now()).slice(-8)}`;
  const fr = await call(null, 'POST', '/auth/register', { full_name: `สมปอง ชวนมา ${tag}`, phone: phone(), national_id: nid(), region_code: 'TH-40', district_code: '4001', referral_code: fair.code.toLowerCase() }, 201);
  await call(null, 'POST', '/auth/register', { full_name: `สมใจ รหัสผิด ${tag}`, phone: `08${String(Date.now() + 7).slice(-8)}`, national_id: nid(), region_code: 'TH-40', district_code: '4001', referral_code: 'NOPE1234' }, 201);
  const orgReg = await call(null, 'POST', '/auth/org-register', { org_name: `โรงสีชวนมา ${tag}`, tax_id: `${Date.now()}`.slice(-13).padStart(13, '9'), org_type: 'Buyer', region_code: 'TH-40', district_code: '4001', referral_code: inv[0].code }, 201);
  const refs = (await db.query('SELECT subject_type, subject_id, invite_id, province_code FROM provincial.referral WHERE agent_org_id = $1 ORDER BY created_at', [A.id])).rows;
  assert.deepEqual(refs.map((r) => [r.subject_type, r.subject_id, r.province_code]), [['farmer', fr.subject_id, KK], ['organization', orgReg.org_id || orgReg.subject_id, KK]]);
  inv = (await call(A.tok, 'GET', `/agent/invites?province=${KK}`)).invites;
  assert.deepEqual(inv.map((i) => [i.label, i.signups, i.farmers, i.organizations]), [['หน้าเว็บจังหวัด', 1, 0, 1], ['งานเกษตรแฟร์ ม.ขอนแก่น', 1, 1, 0]]);
  ov = await call(A.tok, 'GET', `/agent/overview?province=${KK}`);
  assert.deepEqual([ov.referrals.total, ov.referrals.farmers, ov.referrals.organizations], [2, 1, 1]);
  assert.equal((await call(A.tok, 'GET', `/agent/members?province=${KK}&q=${encodeURIComponent(`โรงสีชวนมา ${tag}`)}`)).members[0].via_my_invite, true);
  // ปิดลิงก์ = สมัครด้วยรหัสนี้ไม่นับ · ลิงก์หน้าเว็บปิดไม่ได้ · ตัวแทนอื่นปิดลิงก์ของเราไม่ได้
  await call(A.tok, 'POST', `/agent/invites/${fair.invite_id}/active`, { active: false });
  assert.equal((await call(A.tok, 'POST', `/agent/invites/${inv[0].invite_id}/active`, { active: false }, 409)).error, 'default_invite_fixed');
  await call(B.tok, 'POST', `/agent/invites/${fair.invite_id}/active`, { active: true }, 404);
  const fr2 = await call(null, 'POST', '/auth/register', { full_name: `สมชาย ลิงก์ปิด ${tag}`, phone: `08${String(Date.now() + 13).slice(-8)}`, national_id: nid(), region_code: 'TH-40', district_code: '4001', referral_code: fair.code }, 201);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM provincial.referral WHERE subject_id = $1', [fr2.subject_id])).rows[0].n, 0);
  // QR เฉพาะข้อความที่มีรหัสลิงก์ของตน
  assert.match((await call(A.tok, 'POST', '/agent/qr', { text: `https://agrolinkthai.com/register.html?ref=${inv[0].code}` })).svg, /^<svg/);
  await call(A.tok, 'POST', '/agent/qr', { text: 'https://example.com/phish' }, 400);

  // ---- 5) หน้าเว็บจังหวัด: ตัวแทนแก้ → ส่งตรวจ → ส่วนกลางตีกลับ/อนุมัติ → เผยแพร่
  assert.equal((await call(null, 'GET', '/public/provinces/khon-kaen')).page, null);
  assert.equal((await call(A.tok, 'PUT', '/agent/page', { province: KK, headline: 'x', email: 'bad' }, 400)).field, 'email');
  await call(A.tok, 'POST', '/agent/page/submit', { province: KK }, 409);
  await call(A.tok, 'PUT', '/agent/page', { province: KK, headline: 'AgroLink ขอนแก่น', about: 'เชื่อมสหกรณ์ ร้านค้า โรงสี', phone: '043-123456', line_id: '@agrolinkkk' });
  await call(A.tok, 'POST', '/agent/page/submit', { province: KK });
  assert.equal((await call(A.tok, 'POST', '/agent/page/submit', { province: KK }, 409)).error, 'page_already_pending');
  assert.ok((await call(ADMIN, 'GET', '/admin/provincial/pages?status=pending')).pages.some((p) => p.province_code === KK));
  await call(ADMIN, 'POST', `/admin/provincial/pages/${KK}/reject`, { note: '' }, 400);
  await call(ADMIN, 'POST', `/admin/provincial/pages/${KK}/reject`, { note: 'ใส่ที่อยู่สำนักงานด้วย' });
  let pg = (await call(A.tok, 'GET', `/agent/page?province=${KK}`)).page;
  assert.deepEqual([pg.status, pg.review_note], ['rejected', 'ใส่ที่อยู่สำนักงานด้วย']);
  await call(A.tok, 'PUT', '/agent/page', { province: KK, headline: 'AgroLink ขอนแก่น', about: 'เชื่อมสหกรณ์ ร้านค้า โรงสี', office_address: '99 ถ.มิตรภาพ อ.เมือง', phone: '043-123456' });
  await call(A.tok, 'POST', '/agent/page/submit', { province: KK });
  await call(ADMIN, 'POST', `/admin/provincial/pages/${KK}/approve`, {});
  await call(ADMIN, 'POST', `/admin/provincial/pages/${KK}/approve`, {}, 409);
  let pub = await call(null, 'GET', '/public/provinces/khon-kaen');
  assert.deepEqual([pub.open, pub.agent.org_name, pub.page.headline, pub.page.office_address, pub.invite_code], [true, `ตัวแทนขอนแก่น ${tag}`, 'AgroLink ขอนแก่น', '99 ถ.มิตรภาพ อ.เมือง', inv[0].code]);
  assert.ok(pub.coops.length > 0 && pub.coops.length <= 30 && pub.coops_total >= pub.coops.length, 'สหกรณ์ที่ผ่าน KYB ล่าสุดไม่เกิน 30 + จำนวนทั้งหมด');
  assert.ok(pub.stats.organizations >= 2);
  // แก้ร่างหลังเผยแพร่: หน้าเว็บยังแสดงฉบับที่อนุมัติ
  await call(A.tok, 'PUT', '/agent/page', { province: KK, headline: 'ร่างใหม่ยังไม่อนุมัติ' });
  assert.equal((await call(null, 'GET', '/public/provinces/khon-kaen')).page.headline, 'AgroLink ขอนแก่น');
  await call(null, 'GET', '/public/provinces/atlantis', undefined, 404);
  const list = (await call(null, 'GET', '/public/provinces')).provinces;
  assert.equal(list.length, 77);
  assert.deepEqual(list.filter((p) => ['khon-kaen', 'roi-et', 'maha-sarakham'].includes(p.slug)).map((p) => [p.slug, p.open]).sort(),
    [['khon-kaen', true], ['maha-sarakham', false], ['roi-et', true]]);

  // ---- 6) ระงับ → พอร์ทัลอ่านข้อมูลไม่ได้ ลิงก์ไม่นับ · เปิดคืน · สิ้นสุด = ลิงก์ปิด หน้าเว็บปิด มอบรายใหม่ได้
  const st = (id, status, expect = 200, note) => call(ADMIN, 'POST', `/admin/provincial/territories/${id}/status`, { status, note }, expect);
  await st(tKK.territory_id, 'suspended');
  assert.equal((await call(A.tok, 'GET', `/agent/overview?province=${KK}`, undefined, 409)).error, 'territory_suspended');
  assert.equal((await call(null, 'GET', '/public/provinces/khon-kaen')).open, false);
  const fr3 = await call(null, 'POST', '/auth/register', { full_name: `สมศรี ช่วงระงับ ${tag}`, phone: `08${String(Date.now() + 29).slice(-8)}`, national_id: nid(), region_code: 'TH-40', district_code: '4001', referral_code: inv[0].code }, 201);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM provincial.referral WHERE subject_id = $1', [fr3.subject_id])).rows[0].n, 0);
  await st(tKK.territory_id, 'active');
  assert.equal((await call(A.tok, 'GET', `/agent/overview?province=${KK}`)).territory.status, 'active');
  assert.equal((await st(tKK.territory_id, 'ended', 400)).field, 'note');
  await st(tKK.territory_id, 'ended', 200, 'ครบสัญญา');
  await st(tKK.territory_id, 'active', 409);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM provincial.invite WHERE agent_org_id = $1 AND province_code = $2 AND active', [A.id, KK])).rows[0].n, 0);
  assert.deepEqual((await db.query('SELECT published, draft, status FROM provincial.page WHERE province_code = $1', [KK])).rows[0], { published: null, draft: {}, status: 'draft' });
  assert.equal((await call(null, 'GET', '/public/provinces/khon-kaen')).open, false);
  assert.deepEqual((await call(A.tok, 'GET', '/agent/me')).territories.map((t) => t.province_code), ['ROI_ET']);
  await assign(B, KK);
  const evs = (await db.query('SELECT status FROM provincial.territory_event WHERE territory_id = $1 ORDER BY event_id', [tKK.territory_id])).rows.map((r) => r.status);
  assert.deepEqual(evs, ['pilot', 'suspended', 'active', 'ended']);

  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date)
                   WHERE agent_org_id = ANY($1) AND status <> 'ended'`, [[A.id, B.id]]);
});
