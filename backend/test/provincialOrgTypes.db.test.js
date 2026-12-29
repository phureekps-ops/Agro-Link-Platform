/*
 * End-to-end: Provincial Portal ระยะ 4 ส่วนที่ 3 — ประเภทองค์กรใหม่ (grant_provincial_agent_p7.sql)
 *  - ผู้จำหน่ายอาหารทะเล / เนื้อสัตว์ / ผักผลไม้: สมัครเอง → อนุมัติ KYB → ได้บทบาทผู้จำหน่ายสินค้า/ปัจจัยการผลิตด้วย → พอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิตใช้ได้ (grant_food_supplier_portal.sql)
 *  - บริษัทประกันภัย: สมัครเอง → อนุมัติ KYB → พอร์ทัลบริษัทประกันภัย (grant_insurance_i1.sql) · ใช้หน้า "จังหวัดของบัญชี" ได้
 *  - ป้ายภาษาไทยในพอร์ทัลตัวแทน / หน้าเว็บจังหวัด · ผู้มุ่งหวังระบุประเภทใหม่ได้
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

test('ตัวแทนจังหวัด ระยะ 4 ส่วนที่ 3: ผู้จำหน่ายอาหารสด 3 ประเภท + บริษัทประกันภัย สมัคร → KYB → พอร์ทัล/เครือข่ายจังหวัด', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `po-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `po-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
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
  let n = 0;
  const taxId = () => { n += 1; return `${Date.now()}${n}`.slice(-13).padStart(13, '6'); };
  const TYPES = { SeafoodSupplier: 'ผู้จำหน่ายอาหารทะเล/สัตว์น้ำ', MeatSupplier: 'ผู้จำหน่ายเนื้อสัตว์ (ไก่/หมู)', ProduceSupplier: 'ผู้จำหน่ายผักผลไม้', InsuranceCompany: 'บริษัทประกันภัย' };
  const orgs = {};
  for (const type of Object.keys(TYPES)) {
    const r = await call(null, 'POST', '/auth/org-register', { org_name: `${TYPES[type]} ทดสอบ ${tag}`, tax_id: taxId(), org_type: type, region_code: 'TH-51', district_code: 'TH-51-01' }, 201);
    const id = r.org_id || r.subject_id;
    orgs[type] = { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
    // ก่อนอนุมัติ: ประเภทอาหารสดเห็นพอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิตแบบรออนุมัติ
    const before = await call(orgs[type].tok, 'GET', '/auth/my-portals');
    assert.deepEqual(before.portals.map((p) => [p.key, p.status]), type === 'InsuranceCompany' ? [['insurance', 'pending']] : [['merchant', 'pending']]);
    await call(ADMIN, 'POST', `/admin/organizations/${id}/kyb-status`, { kyb_status: 'Verified' });
  }
  await call(null, 'POST', '/auth/org-register', { org_name: `ประเภทผิด ${tag}`, tax_id: taxId(), org_type: 'Bank', region_code: 'TH-51', district_code: 'TH-51-01' }, 400);

  // ---- 1) ผู้จำหน่ายอาหารสด: บทบาทหลัก + ผู้จำหน่ายสินค้า/ปัจจัยการผลิต (อนุมัติพร้อม KYB) → พอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิตใช้ได้ · พอร์ทัลผู้รับซื้อไม่ได้
  for (const type of ['SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier']) {
    const roles = (await db.query('SELECT role_type, status FROM identity.organization_role WHERE org_id = $1 ORDER BY role_type', [orgs[type].id])).rows;
    assert.deepEqual(roles.map((r) => [r.role_type, r.status]).sort(), [['InputSupplier', 'Verified'], [type, 'Verified']].sort());
    const my = await call(orgs[type].tok, 'GET', '/auth/my-portals');
    assert.deepEqual([my.portals.map((p) => [p.key, p.status]), my.org_type, my.no_portal_type], [[['merchant', 'ready'], ['inputsupplier', 'ready']], type, false]);
    await call(orgs[type].tok, 'GET', '/inputsupplier/dashboard');
    await call(orgs[type].tok, 'GET', '/buyer/dashboard', undefined, 403);
    const lbl = (await call(orgs[type].tok, 'GET', '/organization/roles')).roles || null;
    if (lbl) assert.ok(JSON.stringify(lbl).includes(TYPES[type].split(' ')[0]));
  }

  // ---- 2) บริษัทประกันภัย: พอร์ทัลบริษัทประกันภัย (grant_insurance_i1.sql) · ใช้หน้าจังหวัด/แสดงชื่อได้
  const ins = await call(orgs.InsuranceCompany.tok, 'GET', '/auth/my-portals');
  assert.deepEqual([ins.portals.map((p) => [p.key, p.status]), ins.org_type, ins.no_portal_type], [[['insurance', 'ready']], 'InsuranceCompany', false]);
  await call(orgs.InsuranceCompany.tok, 'GET', '/buyer/dashboard', undefined, 403);
  assert.equal((await call(orgs.InsuranceCompany.tok, 'GET', '/listing-consent')).org_type_th, 'บริษัทประกันภัย');
  await call(orgs.InsuranceCompany.tok, 'PUT', '/listing-consent', { consented: true, tagline: 'ประกันภัยพืชผลและปศุสัตว์' });
  assert.equal((await call(orgs.InsuranceCompany.tok, 'GET', '/region-change')).subject.region_name, 'ลำพูน');

  // ---- 3) เครือข่ายจังหวัด: ป้ายภาษาไทย (พอร์ทัลตัวแทน + หน้าเว็บ) · ผู้มุ่งหวังระบุประเภทใหม่ได้
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = 'LAMPHUN' AND status <> 'ended'`);
  const aid = crypto.randomUUID();
  await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'ProvincialAgent', $2, $3, 'Verified', 'TH-51')`, [aid, `ตัวแทนลำพูน ${tag}`, taxId()]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [aid]);
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'ProvincialAgent', 'Verified')`, [aid]);
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: 'LAMPHUN', agent_org_id: aid, status: 'active', starts_on: new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10) }), 201);
  const AT = jwt.sign({ subjectType: 'organization', subjectId: aid }, JWT_SECRET);
  const mem = (await call(AT, 'GET', `/agent/members?province=LAMPHUN&q=${encodeURIComponent(`ทดสอบ ${tag}`)}`)).members;
  assert.deepEqual(mem.map((m) => m.org_type_th).sort(), Object.values(TYPES).sort());
  const ov = (await call(AT, 'GET', '/agent/overview?province=LAMPHUN')).stats.organizations.by_type.map((r) => r.label);
  for (const l of Object.values(TYPES)) assert.ok(ov.includes(l), l);
  await call(AT, 'POST', '/agent/leads', { province: 'LAMPHUN', name: `แพปลาลำพูน ${tag}`, org_type: 'SeafoodSupplier' }, 201);
  const pub = await call(null, 'GET', '/public/provinces/lamphun');
  assert.ok(pub.stats.by_type.some((r) => r.label === 'บริษัทประกันภัย'));
  assert.ok(pub.directory.some((o) => o.org_type_th === 'บริษัทประกันภัย' && o.tagline === 'ประกันภัยพืชผลและปศุสัตว์'));
});
