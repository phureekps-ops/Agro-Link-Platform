/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 8 — ศูนย์บัญชาการและความปลอดภัย (grant_national_member_m8.sql)
 *  - สิทธิ์ผู้ดูแลตามหน้าที่ · ปิดบัญชีแล้ว token เดิมใช้ไม่ได้ทุกเส้นทาง · บันทึกการเปิดดูข้อมูลส่วนบุคคล
 *  - ส่งออกรายชื่อ: คนละคนอนุมัติ เฉพาะผู้ยินยอมในเขต จำกัดครั้ง ถอนความยินยอมแล้วหลุดจากไฟล์ เขตถูกระงับแล้วโหลดไม่ได้
 *  - อายุข้อมูล: ปิดอยู่ไม่ลบ เปิดแล้วลบเฉพาะที่เกินอายุ · ซ้อมกู้คืน · ตรวจรับ 15 ข้อ · ศูนย์บัญชาการนับตรง
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง (สร้างผู้ดูแลชั่วคราวแล้วลบทิ้ง — รันไฟล์นี้แยกจากชุดอื่น)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const signed = require('./helpers/signedContract');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' || process.env.ADMIN_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 ADMIN_DB_TEST=1 to run (local test database only, run this file alone)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** ข้อความทั้งหมดในไฟล์ xlsx */
function xlsxText(buf) {
  let out = ''; let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) { const size = buf.readUInt32LE(i + 18); const n = buf.readUInt16LE(i + 26); const x = buf.readUInt16LE(i + 28); const m = buf.readUInt16LE(i + 8); const d = buf.subarray(i + 30 + n + x, i + 30 + n + x + size); out += m === 8 ? zlib.inflateRawSync(d).toString('utf8') : d.toString('utf8'); i += 30 + n + x + size; }
  return out;
}

test('ช่วง 8: ศูนย์บัญชาการและความปลอดภัย', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const SECRET = `ms8-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ms8-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q('DELETE FROM authn.platform_admin WHERE email LIKE $1', [`%${tag}@example.com`]); await q(`UPDATE security.retention_policy SET enabled = false`); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const raw = (tok, method, p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const call = async (tok, method, p, body, expect = 200) => { const res = await raw(tok, method, p, body); const x = await res.text(); assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${x.slice(0, 300)}`); return JSON.parse(x); };
  const mkAdmin = async (name, duties) => { const id = (await q(`INSERT INTO authn.platform_admin (email, display_name, password_hash, mfa_enabled_at, duties) VALUES ($1, $2, 'x', now(), $3) RETURNING admin_id`, [`${name}${tag}@example.com`, `${name} ${tag}`, duties]))[0].admin_id; return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'platform', adminId: id, typ: 'access' }, SECRET) }; };
  const own = await mkAdmin('owner', ['owner']); const mem = await mkAdmin('member', ['members']); const fin = await mkAdmin('finance', ['finance']); const prv = await mkAdmin('privacy', ['privacy']); const view = await mkAdmin('viewer', ['viewer']);
  const mkOrg = async (type, name, region) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`, [id, type, `${name} ${tag}`, `T${crypto.randomBytes(8).toString('hex')}`, region]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [id]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]); return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET) }; };
  const P = (await q(`SELECT iso_code, province_code FROM registry.province WHERE iso_code IN ('TH-93', 'TH-92') ORDER BY 1 DESC`)); const [IN, OUT] = P;
  await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = ANY($1) AND status <> 'ended'`, [P.map((x) => x.province_code)]);
  await q(`UPDATE membership.member SET region_code = 'TH-10' WHERE region_code = ANY($1)`, [P.map((x) => x.iso_code)]); // สมาชิกจากการรันครั้งก่อน
  const agent = await mkOrg('ProvincialAgent', 'พันธมิตรทดสอบส่งออก', IN.iso_code);
  const terr = (await call(own.tok, 'POST', '/admin/provincial/territories', await signed({ province_code: IN.province_code, agent_org_id: agent.id, status: 'active', starts_on: '2026-01-01' }), 201)).territory;
  const mkMember = async (name, region, consents, phone) => { const id = (await q('SELECT membership.create_member($1,$2,$3,NULL,$4,$5,NULL,NULL) AS id', ['individual', `${name} ${tag}`, region, 'main_web', phone]))[0].id; for (const [k, v] of Object.entries(consents)) await q(`INSERT INTO membership.consent (member_id, purpose, version, granted, channel, given_by) SELECT $1, purpose, version, $3, 'signup', 't' FROM membership.consent_purpose WHERE purpose = $2`, [id, k, v]); return id; }; // eslint-disable-line no-await-in-loop
  const ph = () => `+668${crypto.randomInt(1e7, 9.9e7)}`;
  const p1 = ph(); const yes = await mkMember('สมยศยินยอม', IN.iso_code, { partner_contact: true, news: false }, p1); await mkMember('สมหญิงข่าว', IN.iso_code, { partner_contact: true, news: true }, ph());
  await mkMember('สมศักดิ์ไม่ยินยอม', IN.iso_code, { partner_contact: false }, ph()); await mkMember('สมปองต่างจังหวัด', OUT.iso_code, { partner_contact: true }, ph());

  await t.test('หน้าที่ของผู้ดูแล: ทำได้เฉพาะพื้นที่ของตน มีผลทันที และปิดบัญชีแล้วใช้เส้นทางใดไม่ได้เลย', async () => {
    assert.deepEqual((await call(fin.tok, 'GET', '/auth/admin/me')).duties, ['finance']);
    await call(fin.tok, 'GET', '/admin/seller-fees/settings'); await call(fin.tok, 'GET', '/admin/dashboard');
    assert.equal((await call(fin.tok, 'GET', '/admin/members', undefined, 403)).error, 'duty_required');
    assert.equal((await call(mem.tok, 'POST', '/admin/provincial/statements/generate', { period: '2026-01' }, 403)).error, 'duty_required');
    await call(mem.tok, 'GET', '/admin/members'); await call(view.tok, 'GET', '/admin/national-command'); await call(view.tok, 'GET', '/admin/members', undefined, 403); await call(view.tok, 'POST', '/admin/support/conversations/x/reply', {}, 403);
    await call(mem.tok, 'GET', '/auth/admin/accounts', undefined, 403); await call(mem.tok, 'POST', `/auth/admin/accounts/${mem.id}/duties`, { duties: ['owner'] }, 403);
    assert.equal((await call(own.tok, 'POST', '/auth/admin/accounts', { email: `n${tag}@example.com`, display_name: 'ไม่ระบุหน้าที่' }, 400)).error, 'duties_required');
    assert.deepEqual((await call(own.tok, 'POST', `/auth/admin/accounts/${fin.id}/duties`, { duties: ['members', 'finance'] })).duties, ['members', 'finance']);
    await call(fin.tok, 'GET', '/admin/members');
    assert.equal((await call(own.tok, 'POST', `/auth/admin/accounts/${own.id}/duties`, { duties: ['viewer'] }, 409)).error, 'cannot_apply_to_self');
    await sleep(100); const acts = await q('SELECT method, path, status FROM authn.admin_action_log WHERE admin_id = $1', [mem.id]);
    assert.ok(acts.some((a) => a.method === 'GET' && a.path === '/admin/members' && a.status === 200) && acts.some((a) => a.method === 'POST' && a.status === 403));
    await call(own.tok, 'POST', `/auth/admin/accounts/${fin.id}/deactivate`, {});
    for (const p of ['/admin/dashboard', `/storage/${crypto.randomUUID()}`, '/transport-network/pricing-options']) assert.equal((await call(fin.tok, 'GET', p, undefined, 401)).error, 'admin_inactive'); // eslint-disable-line no-await-in-loop
    await call(view.tok, 'GET', `/storage/${crypto.randomUUID()}`, undefined, 403);
  });

  const body = { purpose: 'service', detail: 'โทรแนะนำบริการสมาชิกใหม่ประจำเดือน', regions: [IN.iso_code], fields: ['code', 'name', 'phone'] }; let ex;
  await t.test('พันธมิตรขอรายชื่อ: เฉพาะเขตของตนและผู้ที่ยินยอม · ยังไม่อนุมัติโหลดไม่ได้', async () => {
    assert.equal((await call(agent.tok, 'POST', '/agent/data-exports', { ...body, regions: [OUT.iso_code] }, 404)).error, 'province_not_assigned');
    assert.equal((await call(agent.tok, 'POST', '/agent/data-exports', { ...body, regions: [] }, 400)).field, 'regions');
    assert.equal((await call(agent.tok, 'POST', '/agent/data-exports', { ...body, purpose: 'authority' }, 400)).field, 'purpose');
    assert.equal((await call(agent.tok, 'POST', '/agent/data-exports', { ...body, detail: 'สั้น' }, 400)).field, 'detail');
    assert.equal((await call(agent.tok, 'POST', '/agent/data-exports/preview', body)).rows, 2);
    ex = await call(agent.tok, 'POST', '/agent/data-exports', body, 201);
    assert.deepEqual([ex.status, ex.estimate, ex.can_download, ex.can_decide], ['pending', 2, false, false]);
    assert.equal((await call(agent.tok, 'POST', '/agent/data-exports', body, 409)).error, 'export_duplicate');
    assert.equal((await call(agent.tok, 'POST', `/agent/data-exports/${ex.export_id}/download`, {}, 409)).error, 'export_not_approved');
    await call(agent.tok, 'POST', `/admin/data-exports/requests/${ex.export_id}/decision`, { approve: true }, 403);
  });

  await t.test('อนุมัติ: เฉพาะหน้าที่ privacy/owner · ส่วนกลางอนุมัติคำขอของตัวเองไม่ได้', async () => {
    await call(mem.tok, 'POST', `/admin/data-exports/requests/${ex.export_id}/decision`, { approve: true }, 403);
    assert.equal((await call(prv.tok, 'GET', '/admin/data-exports')).exports.find((x) => x.export_id === ex.export_id).can_decide, true);
    assert.ok(!(await call(mem.tok, 'GET', '/admin/data-exports')).exports.some((x) => x.export_id === ex.export_id), 'หน้าที่สมาชิกเห็นเฉพาะคำขอของส่วนกลาง');
    assert.equal((await call(prv.tok, 'POST', `/admin/data-exports/requests/${ex.export_id}/decision`, { approve: false }, 400)).field, 'note');
    const ok = await call(prv.tok, 'POST', `/admin/data-exports/requests/${ex.export_id}/decision`, { approve: true, days: 3, max_downloads: 2 });
    assert.deepEqual([ok.status, ok.decided_name, ok.max_downloads], ['approved', prv.name, 2]);
    assert.equal((await call(own.tok, 'POST', `/admin/data-exports/requests/${ex.export_id}/decision`, { approve: false, note: 'เปลี่ยนใจ' }, 409)).error, 'export_decided');
    const mine = await call(own.tok, 'POST', '/admin/data-exports', { purpose: 'news', detail: 'ส่งข่าวการอบรมทั่วประเทศ', regions: [IN.iso_code], fields: ['name', 'phone'] }, 201);
    assert.equal(mine.estimate, 1, 'ส่งข่าว = เฉพาะผู้ที่ยินยอมรับข่าว');
    assert.equal((await call(own.tok, 'POST', `/admin/data-exports/requests/${mine.export_id}/decision`, { approve: true }, 409)).error, 'export_same_person');
    await assert.rejects(q(`UPDATE security.data_export SET status = 'approved', decided_by = requested_by, expires_at = now() WHERE export_id = $1`, [mine.export_id]), /data_export_two_people/);
    assert.equal((await call(own.tok, 'POST', `/admin/data-exports/${mine.export_id}/cancel`, {})).status, 'cancelled');
  });

  await t.test('ดาวน์โหลด: มีเฉพาะผู้ยินยอม ไม่มีข้อมูลที่ไม่ได้ขอ · ถอนความยินยอมแล้วหลุดออก · ครบจำนวนครั้งแล้วหยุด', async () => {
    const get = async () => { const r = await raw(agent.tok, 'POST', `/agent/data-exports/${ex.export_id}/download`, {}); assert.equal(r.status, 200); return { rows: Number(r.headers.get('x-row-count')), text: xlsxText(Buffer.from(await r.arrayBuffer())) }; };
    const a = await get(); assert.equal(a.rows, 2); assert.ok(a.text.includes(`สมยศยินยอม ${tag}`) && a.text.includes(`0${p1.slice(3)}`) && a.text.includes(ex.export_no) && a.text.includes(prv.name));
    assert.ok(!a.text.includes('สมศักดิ์ไม่ยินยอม') && !a.text.includes('สมปองต่างจังหวัด') && !a.text.includes('อีเมล'));
    await q(`INSERT INTO membership.consent (member_id, purpose, version, granted, channel, given_by) SELECT $1, purpose, version, false, 'signup', 't' FROM membership.consent_purpose WHERE purpose = 'partner_contact'`, [yes]);
    const b = await get(); assert.equal(b.rows, 1); assert.ok(!b.text.includes('สมยศยินยอม'));
    assert.equal((await call(agent.tok, 'POST', `/agent/data-exports/${ex.export_id}/download`, {}, 409)).error, 'export_used');
    assert.equal((await q('SELECT count(*)::int n FROM security.data_export_download WHERE export_id = $1 AND length(sha256) = 64 AND ip_hash IS NOT NULL', [ex.export_id]))[0].n, 2);
    await call(own.tok, 'POST', `/admin/data-exports/${ex.export_id}/download`, {}, 404);
  });

  await t.test('หมดอายุหรือเขตถูกระงับหลังอนุมัติ = โหลดไม่ได้', async () => {
    const e2 = await call(agent.tok, 'POST', '/agent/data-exports', { ...body, purpose: 'training' }, 201); await call(own.tok, 'POST', `/admin/data-exports/requests/${e2.export_id}/decision`, { approve: true });
    await call(own.tok, 'POST', `/admin/provincial/territories/${terr.territory_id}/status`, { status: 'suspended', note: 'ตรวจสอบ' });
    assert.equal((await call(agent.tok, 'POST', `/agent/data-exports/${e2.export_id}/download`, {}, 409)).error, 'territory_changed');
    await call(own.tok, 'POST', `/admin/provincial/territories/${terr.territory_id}/status`, { status: 'active', note: 'เปิดคืน' });
    await q(`UPDATE security.data_export SET expires_at = now() - interval '1 minute' WHERE export_id = $1`, [e2.export_id]);
    assert.equal((await call(agent.tok, 'POST', `/agent/data-exports/${e2.export_id}/download`, {}, 409)).error, 'export_expired');
  });

  await t.test('อายุข้อมูล: เริ่มต้นปิดทุกข้อ · ปิดอยู่ลบไม่ได้ · เปิดแล้วลบเฉพาะที่เกินอายุ', async () => {
    assert.ok((await call(prv.tok, 'GET', '/admin/retention')).policies.every((p) => !p.enabled));
    await q(`INSERT INTO traffic.page_view (path, visitor_hash, viewed_at) VALUES ($1, 'x', now() - interval '500 days'), ($1, 'x', now() - interval '10 days')`, [`/t${tag}`]);
    assert.ok((await call(prv.tok, 'GET', '/admin/retention')).policies.find((p) => p.key === 'page_views').expired >= 1);
    assert.equal((await call(prv.tok, 'POST', '/admin/retention/page_views/run', {}, 409)).error, 'retention_disabled');
    await assert.rejects(q(`SELECT security.retention_apply('page_views', true)`), /retention disabled/);
    assert.equal((await call(prv.tok, 'PUT', '/admin/retention/page_views', { keep_days: 30, enabled: true }, 400)).min, 90);
    await call(prv.tok, 'PUT', '/admin/retention/page_views', { keep_days: 400, enabled: true });
    assert.ok((await call(prv.tok, 'POST', '/admin/retention/page_views/run', {})).deleted >= 1);
    assert.equal((await q('SELECT count(*)::int n FROM traffic.page_view WHERE path = $1', [`/t${tag}`]))[0].n, 1);
    await call(mem.tok, 'GET', '/admin/retention', undefined, 403);
  });

  await t.test('ใครเปิดดูข้อมูล · ซ้อมกู้คืน · ตรวจรับ 15 ข้อ', async () => {
    await call(agent.tok, 'GET', `/agent/followups?province=${IN.province_code}`);
    const r = await call(prv.tok, 'GET', '/admin/access-review?days=7'); assert.ok(r.orgs.some((x) => x.name.includes(tag) && x.what === 'คิวติดตามสมาชิก') && r.admins.some((x) => x.name === mem.name));
    let a = await call(prv.tok, 'GET', '/admin/acceptance'); assert.equal(a.items.length, 15); assert.ok(a.items.every((x) => x.evidence && x.how));
    const had = (await q('SELECT count(*)::int n FROM security.restore_drill WHERE passed'))[0].n;
    if (!had) assert.equal((await call(prv.tok, 'POST', '/admin/acceptance/15', { passed: true, note: 'ซ้อมแล้ว' }, 409)).error, 'drill_required');
    assert.equal((await call(prv.tok, 'POST', '/admin/restore-drills', { drilled_on: '2099-01-01', restored_to: '2026-01-01T00:00:00Z', minutes: 5, passed: true }, 400)).field, 'drilled_on');
    await call(prv.tok, 'POST', '/admin/restore-drills', { drilled_on: '2026-12-01', restored_to: '2026-12-01T03:00:00Z', minutes: 25, passed: true, note: tag }, 201);
    await call(prv.tok, 'POST', '/admin/acceptance/15', { passed: true, note: 'ทุกแถวเป็น ok' }, 201); await call(prv.tok, 'POST', '/admin/acceptance/16', { passed: true, note: 'xxx' }, 404);
    a = await call(prv.tok, 'GET', '/admin/acceptance'); assert.deepEqual([a.items[14].result.passed, a.items[14].result.actor_name], [true, prv.name]);
  });

  await t.test('ศูนย์บัญชาการ: จำนวนตรงกับฐานข้อมูล ครบ 77 จังหวัด ไม่มีข้อมูลรายบุคคล', async () => {
    await q(`UPDATE membership.member SET created_at = now() - interval '6 days' WHERE display_name LIKE $1`, [`%${tag}`]);
    const d = await call(view.tok, 'GET', '/admin/national-command'); assert.equal(d.provinces.length, 77);
    const real = (await q(`SELECT count(*)::int n FROM membership.v_member v WHERE v.status = 'active' AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0)`))[0].n;
    assert.equal(d.totals.members, real); assert.equal(d.provinces.reduce((s, p) => s + p.members, 0) + d.totals.no_province, real);
    const p = d.provinces.find((x) => x.iso === IN.iso_code); assert.equal(p.live, true); assert.ok(p.members >= 3); assert.ok(p.needs.find((n) => n.key === 'late').n >= 1);
    const o = d.provinces.find((x) => x.iso === OUT.iso_code); assert.equal(o.live, false); assert.ok(o.needs.find((n) => n.key === 'hq_wait').n >= 1);
    assert.equal(d.totals.with_partner + d.totals.without_partner, 77); assert.ok(!JSON.stringify(d).includes('สมยศ'));
    assert.deepEqual(d.totals.members, (await call(view.tok, 'GET', '/admin/member-dashboard')).totals.members);
  });
});
