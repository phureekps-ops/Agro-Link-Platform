/*
 * End-to-end: Provincial Portal ระยะ 3 ส่วนที่ 1 — ทีมของตัวแทน + Pipeline ผู้มุ่งหวัง (grant_provincial_agent_p3.sql)
 *  - เจ้าของเพิ่มพนักงาน (ผู้จัดการ/ฝ่ายขาย/ดูอย่างเดียว) → พนักงานเข้าสู่ระบบด้วยรหัส → สิทธิ์ตามบทบาท
 *  - ผู้จัดการจัดการได้เฉพาะฝ่ายขาย/ผู้ดู · แก้ตัวเองไม่ได้ · พนักงานที่ออก = เข้าระบบไม่ได้ ลิงก์ปิด ผู้มุ่งหวังกลับเป็นยังไม่มอบหมาย
 *  - ลิงก์ชวนรายพนักงาน → ผลงานรายคน
 *  - Pipeline: ฝ่ายขายเห็นเฉพาะของตน · มอบหมาย · เปลี่ยนขั้น/ไม่สำเร็จ/เปิดใหม่ · เปิดใช้งาน = ผูกองค์กรในจังหวัด · กิจกรรม + นัดถึงกำหนด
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

test('ตัวแทนจังหวัด ระยะ 3: ทีม (บทบาท/สิทธิ์/เข้าสู่ระบบ) → ลิงก์รายคน → Pipeline (มอบหมาย/เปลี่ยนขั้น/เปิดใช้งาน/กิจกรรม) → พนักงานออก', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `pt-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pt-${port}`), OSRM_URL: '',
      SMS_PROVIDER: '', LINE_CHANNEL_ID: '', AUTH_LEGACY_CLAIM_LOGIN: 'allow' },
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
  async function org(type, name, region) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const nid = () => `1${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  const PY = 'PHAYAO';
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = $1 AND status <> 'ended'`, [PY]);
  const A = await org('ProvincialAgent', 'ตัวแทนพะเยา', 'TH-56');
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: PY, agent_org_id: A.id, status: 'active', starts_on: today }), 201);

  // ---- 1) เจ้าของเพิ่มทีม
  let me = (await call(A.tok, 'GET', '/agent/me')).me;
  assert.deepEqual([me.kind, me.role, me.perms.includes('team')], ['owner', 'owner', true]);
  const add = (tok, name, role, expect = 201, id = nid()) => call(tok, 'POST', '/agent/team', { full_name: `${name} ${tag}`, national_id: id, role_code: role }, expect);
  const mNid = nid();
  const M = await add(A.tok, 'มานะ ผู้จัดการ', 'agent.manager', 201, mNid);
  assert.match(M.login_code, /^oidc\|staff-/);
  assert.equal((await add(A.tok, 'มานะ ซ้ำ', 'agent.sales', 409, mNid)).error, 'staff_exists');
  assert.equal((await add(A.tok, 'ผิด', 'agent.sales', 400, '123')).field, 'national_id');
  assert.equal((await add(A.tok, 'ผิดบทบาท', 'coop.admin', 400)).field, 'role_code');
  const S1 = await add(A.tok, 'สมศรี ฝ่ายขาย', 'agent.sales');
  const V = await add(A.tok, 'วีระ ดูอย่างเดียว', 'agent.viewer');

  // ---- 2) พนักงานเข้าสู่ระบบด้วยรหัส → พอร์ทัลตัวแทน
  const login = async (code) => (await call(null, 'POST', '/auth/login', { external_subject_claim: code })).access_token;
  const MT = await login(M.login_code);
  const S1T = await login(S1.login_code);
  const VT = await login(V.login_code);
  me = (await call(MT, 'GET', '/agent/me')).me;
  assert.deepEqual([me.kind, me.role, me.member_id], ['staff', 'agent.manager', M.member_id]);
  assert.ok((await call(S1T, 'GET', '/auth/my-portals')).portals.some((p) => p.key === 'agent'), 'พนักงานเห็นพอร์ทัลตัวแทนในหน้าเข้าสู่ระบบกลาง');
  assert.equal((await call(S1T, 'GET', `/agent/overview?province=${PY}`)).territory.province_code, PY);

  // ---- 3) ผู้จัดการ: เพิ่มฝ่ายขาย/ผู้ดูได้ · เพิ่ม/แก้ผู้จัดการไม่ได้ · แก้ตัวเองไม่ได้
  const S2 = await add(MT, 'สมชาย ฝ่ายขาย', 'agent.sales');
  assert.equal((await add(MT, 'ผู้จัดการใหม่', 'agent.manager', 409)).error, 'role_not_allowed');
  assert.deepEqual((await call(MT, 'GET', '/agent/team')).roles.map((r) => r.role_code), ['agent.sales', 'agent.finance', 'agent.dock', 'agent.viewer']);
  assert.equal((await call(MT, 'POST', `/agent/team/${M.member_id}/deactivate`, {}, 409)).error, 'cannot_change_self');
  await call(MT, 'POST', `/agent/team/${V.member_id}/role`, { role_code: 'agent.sales' });
  assert.equal((await call(VT, 'GET', '/agent/me')).me.role, 'agent.sales');
  await call(MT, 'POST', `/agent/team/${V.member_id}/role`, { role_code: 'agent.viewer' });
  assert.equal((await call(MT, 'POST', `/agent/team/${V.member_id}/role`, { role_code: 'agent.manager' }, 409)).error, 'role_not_allowed');
  const S2T = await login(S2.login_code);

  // ---- 4) สิทธิ์ตามบทบาท (403 agent_permission_denied — หน้าเว็บไม่ออกจากระบบ)
  assert.equal((await call(S1T, 'GET', '/agent/revenue', undefined, 403)).error, 'agent_permission_denied');
  assert.equal((await call(S1T, 'PUT', '/agent/page', { province: PY, headline: 'x' }, 403)).error, 'agent_permission_denied');
  assert.equal((await call(S1T, 'GET', '/agent/team', undefined, 403)).error, 'agent_permission_denied');
  assert.equal((await call(VT, 'POST', '/agent/invites', { province: PY, label: 'x' }, 403)).error, 'agent_permission_denied');
  await call(MT, 'GET', '/agent/revenue');

  // ---- 5) ลิงก์ชวนรายพนักงาน
  const inv1 = (await call(S1T, 'POST', '/agent/invites', { province: PY, label: 'ตลาดนัดเกษตร อ.เมือง' })).invite;
  assert.equal(inv1.member_id, S1.member_id);
  const ownerInv = (await call(A.tok, 'GET', `/agent/invites?province=${PY}`)).invites;
  assert.ok(ownerInv.some((i) => i.invite_id === inv1.invite_id && i.member_name === `สมศรี ฝ่ายขาย ${tag}`));
  const s2Inv = (await call(S2T, 'GET', `/agent/invites?province=${PY}`)).invites;
  assert.deepEqual(s2Inv.map((i) => i.is_default), [true], 'ฝ่ายขายเห็นลิงก์หน้าเว็บ + ของตนเท่านั้น');
  await call(S2T, 'POST', `/agent/invites/${inv1.invite_id}/active`, { active: false }, 404);
  const reg = await call(null, 'POST', '/auth/org-register', { org_name: `ร้านปุ๋ยพะเยา ${tag}`, tax_id: `${Date.now()}`.slice(-13).padStart(13, '8'), org_type: 'InputSupplier',
    region_code: 'TH-56', district_code: '5601', referral_code: inv1.code }, 201);
  const regOrgId = reg.org_id || reg.subject_id;
  const mem = (await call(MT, 'GET', `/agent/members?province=${PY}&q=${encodeURIComponent(`ร้านปุ๋ยพะเยา ${tag}`)}`)).members[0];
  assert.deepEqual([mem.via_my_invite, mem.invited_by], [true, `สมศรี ฝ่ายขาย ${tag}`]);

  // ---- 6) Pipeline: สร้าง · ฝ่ายขายเห็นของตน · ผู้ดูเห็นทั้งหมดแต่แก้ไม่ได้
  const dirName = `สหกรณ์การเกษตรเชียงคำ ${tag}`;
  const dir = (await db.query(`INSERT INTO registry.coop_directory (coop_type, coop_name, name_key, registration_no, province_code, source_label, member_count)
                               VALUES ('agriculture', $1, $2, $3, $4, 'ทดสอบ', 820) RETURNING directory_id`, [dirName, `k${tag}`, `REG-${tag}`, PY])).rows[0].directory_id;
  const L1 = (await call(S1T, 'POST', '/agent/leads', { province: PY, name: `โรงสีแม่ใจ ${tag}`, org_type: 'Mill', contact_name: 'คุณแดง', phone: '081-234-5678',
    next_action: 'โทรนัดเข้าพบ', next_action_at: new Date(Date.now() - 3600e3).toISOString() }, 201)).lead_id;
  const L2 = (await call(S2T, 'POST', '/agent/leads', { province: PY, directory_id: dir }, 201)).lead_id;
  assert.equal((await call(S1T, 'POST', '/agent/leads', { province: PY, directory_id: dir }, 409)).error, 'lead_exists');
  assert.equal((await call(S1T, 'POST', '/agent/leads', { province: PY, name: 'x' }, 400)).field, 'name');
  assert.equal((await call(VT, 'POST', '/agent/leads', { province: PY, name: 'ผู้ดูสร้าง' }, 403)).error, 'agent_permission_denied');
  assert.equal((await call(A.tok, 'POST', '/agent/leads', { province: PY, name: `ฟาร์มไก่ ${tag}`, owner_member_id: V.member_id }, 400)).field, 'owner_member_id');
  const pros = (await call(S1T, 'GET', `/agent/coop-prospects?province=${PY}`)).prospects.find((x) => x.directory_id === dir);
  assert.equal(pros.lead_id, L2);
  let s1List = await call(S1T, 'GET', '/agent/leads');
  assert.deepEqual([s1List.leads.map((l) => l.lead_id), s1List.due_today, s1List.can_assign], [[L1], 1, false]);
  const l2 = (await call(S2T, 'GET', `/agent/leads/${L2}`)).lead;
  assert.deepEqual([l2.name, l2.org_type_th, l2.owner_member_id, l2.stage_th], [dirName, 'สหกรณ์การเกษตร', S2.member_id, 'ผู้มุ่งหวัง']);
  const vList = await call(VT, 'GET', `/agent/leads?province=${PY}`);
  assert.equal(vList.leads.length, 2);
  assert.ok(vList.leads.every((l) => l.can_edit === false));
  await call(VT, 'POST', `/agent/leads/${L1}/stage`, { stage: 'meeting' }, 409);
  await call(S2T, 'GET', `/agent/leads/${L1}`, undefined, 404);
  await call(S2T, 'PUT', `/agent/leads/${L1}`, { note: 'x' }, 404);
  assert.equal((await call(S1T, 'PUT', `/agent/leads/${L1}`, { owner_member_id: S2.member_id }, 409)).error, 'cannot_assign');

  // ---- 7) มอบหมาย (ผู้จัดการ) → ฝ่ายขายคนใหม่เห็น คนเดิมไม่เห็น
  await call(MT, 'PUT', `/agent/leads/${L1}`, { owner_member_id: S2.member_id, note: 'ย้ายให้ทีมเชียงคำ' });
  assert.deepEqual((await call(S1T, 'GET', '/agent/leads')).leads, []);
  assert.equal((await call(S2T, 'GET', '/agent/leads?owner=me')).leads.length, 2);

  // ---- 8) เปลี่ยนขั้น · ไม่สำเร็จ (ต้องมีเหตุผล) · เปิดใหม่ · เปิดใช้งาน = ผูกองค์กรในจังหวัด
  await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'meeting', note: 'นัดพบวันจันทร์' });
  assert.equal((await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'lost' }, 400)).field, 'lost_reason');
  await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'lost', lost_reason: 'ยังไม่พร้อมใช้ระบบ' });
  assert.equal((await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'proposal' }, 409)).error, 'reopen_to_lead_first');
  await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'lead', note: 'กลับมาสนใจ' });
  const X = await org('Mill', 'โรงสีน่าน', 'TH-55');
  assert.equal((await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'activation', linked_org_id: X.id }, 400)).field, 'linked_org_id');
  await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'activation', linked_org_id: regOrgId });
  assert.equal((await call(S2T, 'POST', `/agent/leads/${L1}/stage`, { stage: 'lead' }, 409)).error, 'lead_activated');
  assert.equal((await call(S2T, 'POST', `/agent/leads/${L2}/stage`, { stage: 'activation', linked_org_id: regOrgId }, 409)).error, 'org_already_linked');

  // ---- 9) กิจกรรม + นัดครั้งถัดไป
  assert.equal((await call(S2T, 'POST', `/agent/leads/${L2}/activities`, { kind: 'visit', note: '' }, 400)).field, 'note');
  await call(S2T, 'POST', `/agent/leads/${L2}/activities`, { kind: 'visit', note: 'พบผู้จัดการสหกรณ์ สนใจตลาดกลาง', next_action: 'ส่งใบเสนอแพ็กเกจ', next_action_at: new Date(Date.now() + 2 * 864e5).toISOString() }, 201);
  const d2 = await call(MT, 'GET', `/agent/leads/${L2}`);
  assert.deepEqual(d2.activities.map((a) => a.kind), ['visit', 'stage']);
  assert.equal(d2.activities[0].by, `สมชาย ฝ่ายขาย ${tag}`);
  assert.equal(d2.lead.next_action, 'ส่งใบเสนอแพ็กเกจ');
  const d1 = await call(A.tok, 'GET', `/agent/leads/${L1}`);
  assert.deepEqual([d1.lead.stage, d1.lead.linked_org_name], ['activation', `ร้านปุ๋ยพะเยา ${tag}`]);
  assert.deepEqual(d1.activities.map((a) => [a.kind, a.to_stage]).reverse(),
    [['stage', 'lead'], ['assign', null], ['stage', 'meeting'], ['stage', 'lost'], ['stage', 'lead'], ['stage', 'activation']]);
  const all = await call(A.tok, 'GET', `/agent/leads?province=${PY}`);
  assert.deepEqual([all.counts.lead, all.counts.activation, all.due_today], [1, 1, 0]);

  // ---- 10) ผลงานทีม
  const team = (await call(A.tok, 'GET', '/agent/team')).team;
  const row = (id) => team.find((x) => x.member_id === id);
  assert.deepEqual([row(S1.member_id).signups, row(S2.member_id).leads_open, row(S2.member_id).activations, row(S2.member_id).activities_30d], [1, 1, 1, 1]);

  // ---- 11) พนักงานออก → เข้าระบบไม่ได้ · ผู้มุ่งหวังที่เปิดอยู่กลับเป็นยังไม่มอบหมาย · ลิงก์ปิด
  const out = await call(MT, 'POST', `/agent/team/${S2.member_id}/deactivate`, {});
  assert.equal(out.leads_unassigned, 1);
  assert.equal((await call(S2T, 'GET', '/agent/me', undefined, 403)).error, 'staff_member_inactive');
  await call(null, 'POST', '/auth/login', { external_subject_claim: S2.login_code }, 401);
  assert.equal((await call(MT, 'GET', `/agent/leads/${L2}`)).lead.owner_member_id, null);
  await call(MT, 'POST', `/agent/team/${S1.member_id}/deactivate`, {});
  assert.equal((await db.query('SELECT active FROM provincial.invite WHERE invite_id = $1', [inv1.invite_id])).rows[0].active, false);
  assert.equal((await call(A.tok, 'GET', '/agent/team')).team.filter((x) => x.status === 'Active').length, 2);
});
