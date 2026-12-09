/*
 * End-to-end: สหกรณ์การเกษตรสมัครเองผ่าน POST /auth/org-register (2026-12-09) — real HTTP API + real PostgreSQL
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const monthPlus = (n) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test('สหกรณ์การเกษตรสมัครเอง: เลขทะเบียน + จังหวัด · กันสมัครซ้ำ · รอ KYB (พอร์ทัลแจ้งรอตรวจ) · ทีมงานเห็นผลจับคู่ทะเบียน · อนุมัติแล้วใช้งาน + ทดลองแพ็กเกจ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `coopreg-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
      // ยกเว้นค่าสมาชิกรายองค์กร (ไม่แตะค่าตั้งกลางที่ชุดทดสอบอื่นใช้)
      await db.query('INSERT INTO procurement.carrier_membership (org_id, waived) VALUES ($1, true) ON CONFLICT (org_id) DO UPDATE SET waived = true', [id]);
    }
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const taxId = () => `9${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  const regNo = `กสก. ${tag}/2569`;
  const reg = (b, expect = 201) => call(null, 'POST', '/auth/org-register', { org_name: `สหกรณ์การเกษตรสมัครเอง ${tag} จำกัด`, tax_id: taxId(), org_type: 'Cooperative', region_code: 'TH-40', district_code: '4001', cooperative_registration_no: regNo, member_count_reported: 350, ...b }, expect);
  let C;

  await t.test('ตรวจค่า · สมัครสำเร็จ → รอ KYB · มีข้อมูลสหกรณ์ (จังหวัด/เลขทะเบียน) · บทบาทสหกรณ์', async () => {
    assert.equal((await reg({ cooperative_registration_no: '' }, 400)).error, 'missing_required_fields');
    assert.equal((await reg({ region_code: 'TH-99' }, 400)).error, 'invalid_province_code');
    assert.equal((await reg({ member_count_reported: -1 }, 400)).error, 'invalid_member_count');
    await db.query(`INSERT INTO registry.coop_directory (coop_type, coop_name, name_key, registration_no, province_code, source_label)
                    VALUES ('agriculture', $1, $2, $3, 'KHON_KAEN', 'ทดสอบ')`, [`สหกรณ์การเกษตรสมัครเอง ${tag} จำกัด`, `skey${tag}`, regNo.replace(/\s/g, '')]).catch(async (e) => {
      if (!/province_code/.test(e.message)) throw e;
      const pv = (await db.query("SELECT province_code FROM registry.province WHERE province_name_th = 'ขอนแก่น'")).rows[0].province_code;
      await db.query(`INSERT INTO registry.coop_directory (coop_type, coop_name, name_key, registration_no, province_code, source_label) VALUES ('agriculture', $1, $2, $3, $4, 'ทดสอบ')`,
        [`สหกรณ์การเกษตรสมัครเอง ${tag} จำกัด`, `skey${tag}`, regNo.replace(/\s/g, ''), pv]);
    });
    const r = await reg({});
    assert.deepEqual([r.org_type, r.kyb_status], ['Cooperative', 'Pending']);
    assert.match(r.external_subject_claim, /^oidc\|/);
    C = { id: r.subject_id, tok: r.access_token };
    const prof = (await db.query(`SELECT cp.cooperative_registration_no, cp.member_count_reported, pv.province_name_th FROM registry.cooperative_profile cp JOIN registry.province pv USING (province_code) WHERE org_id = $1`, [C.id])).rows[0];
    assert.deepEqual([prof.cooperative_registration_no, prof.member_count_reported, prof.province_name_th], [regNo, 350, 'ขอนแก่น']);
    const roles = (await db.query(`SELECT role_code FROM identity.subject_role WHERE subject_type = 'organization' AND subject_id = $1 ORDER BY 1`, [C.id])).rows.map((x) => x.role_code);
    assert.deepEqual(roles, ['coop.admin', 'org.admin']);
    assert.equal((await db.query(`SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = 'Cooperative'`, [C.id])).rows[0].status, 'Pending');
  });

  await t.test('เลขทะเบียนซ้ำ (เขียนต่างแบบ) → 409 · ไม่เหลือบัญชีค้าง', async () => {
    const tx = taxId();
    assert.equal((await reg({ tax_id: tx, cooperative_registration_no: regNo.replace(/\s/g, '').replace('.', '') }, 409)).error, 'coop_registration_no_taken');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM identity.organization WHERE tax_id = $1', [tx])).rows[0].n, 0);
  });

  await t.test('รออนุมัติ: พอร์ทัลสหกรณ์ตอบ kyb_not_verified (ไม่หลุดออกจากระบบ) · ทีมงานเห็นเลขทะเบียน + ผลจับคู่ทะเบียนสหกรณ์', async () => {
    assert.equal((await call(C.tok, 'GET', '/coop/dashboard', undefined, 403)).error, 'kyb_not_verified');
    assert.equal((await call(C.tok, 'GET', '/coop-plan', undefined, 403)).error, 'kyb_not_verified');
    const q = await call(ADMIN, 'GET', '/admin/organizations?kyb_status=Pending&org_type=Cooperative');
    const x = q.find((o) => o.org_id === C.id);
    assert.equal(x.coop.cooperative_registration_no, regNo);
    assert.equal(x.coop.province_name_th, 'ขอนแก่น');
    assert.equal(x.coop.directory_match.coop_name, `สหกรณ์การเกษตรสมัครเอง ${tag} จำกัด`);
    assert.equal(x.coop.directory_match.linked_org_id, null);
  });

  await t.test('ทีมงานอนุมัติ KYB → ใช้พอร์ทัลสหกรณ์ได้ · เริ่มแพ็กเกจตามค่าทดลองใช้', async () => {
    await call(ADMIN, 'POST', `/admin/organizations/${C.id}/kyb-status`, { kyb_status: 'Verified' });
    const d = await call(C.tok, 'GET', '/coop/dashboard');
    assert.equal(d.kyb_status, 'Verified');
    const s = (await db.query('SELECT trial_tier, trial_days FROM saas.plan_setting WHERE id = 1')).rows[0];
    const p = await call(C.tok, 'GET', '/coop-plan');
    assert.equal(p.tier, s.trial_days > 0 ? s.trial_tier : 'free');
    assert.equal(p.is_trial, s.trial_days > 0 && s.trial_tier !== 'free');
    assert.equal(p.dairy_enabled, false);
    // บัญชีสินเชื่อ/ชำระเงินเปิดพร้อม KYB (vendor_profile จากการสมัคร)
    assert.ok((await db.query(`SELECT activated_at FROM partner.vendor_profile WHERE org_id = $1`, [C.id])).rows[0].activated_at);
  });
});
