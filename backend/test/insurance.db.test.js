/*
 * End-to-end: พอร์ทัลบริษัทประกันภัย ระยะ 1 (grant_insurance_i1.sql)
 *  - บริษัทลงแบบประกัน (ร่าง → เผยแพร่) · จำกัดจังหวัด/ประเภทผู้ยื่น · หน้าสาธารณะ
 *  - เกษตรกรยื่นเอง / สหกรณ์ยื่นแบบกลุ่มแทนสมาชิก · ยินยอมเปิดข้อมูลแปลง+ดาวเทียม (ถอนได้)
 *  - ขอข้อมูลเพิ่ม → ตอบ → เสนอเบี้ย → ยืนยันรับเบี้ย = ออกกรมธรรม์ + ค่าธรรมเนียม AgroLink (% ของเบี้ย)
 *  - เคลม + ไฟล์หลักฐาน → ขอข้อมูลเพิ่ม → อนุมัติ → จ่าย · ค่าธรรมเนียม: แจ้งโอน → ตีกลับ/ยืนยัน/ยกเว้น
 *  - ส่วนแบ่งตัวแทนจังหวัด: ค่าธรรมเนียมประกันภัยนับตามจังหวัดของผู้เอาประกัน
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
const bkkDay = (off = 0) => new Date(Date.now() + 7 * 3600e3 + off * 86400e3).toISOString().slice(0, 10);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('ประกันภัย: แบบประกัน → ยื่น (เกษตรกร/สหกรณ์) → พิจารณา → ออกกรมธรรม์ → เคลม → ค่าธรรมเนียม → ส่วนแบ่งตัวแทน', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  if (!(await db.query(`SELECT to_regclass('insurance.policy') IS NOT NULL AS ok`)).rows[0].ok) { await db.end(); t.skip('run grant_insurance_i1.sql first'); return; }
  const JWT_SECRET = `ins-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ins-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const settingsBefore = (await db.query('SELECT fee_percent, due_days, payment_instructions FROM insurance.settings WHERE id = 1')).rows[0];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.query('UPDATE insurance.settings SET fee_percent = $1, due_days = $2, payment_instructions = $3 WHERE id = 1',
      [settingsBefore.fee_percent, settingsBefore.due_days, settingsBefore.payment_instructions]);
    await db.end();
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
  async function org(type, name, region, kyb = 'Verified') {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, type, `${name} ${tag}`, String(Math.floor(1e12 + Math.random() * 8e12)), kyb, region]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, kyb === 'Verified' ? 'Verified' : 'Pending']);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  async function farmer(name, region) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code) VALUES ($1,$2,$3,$4,$5,50,'active',$6)`,
      [id, crypto.randomBytes(16).toString('hex'), `${name} ${tag}`, `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, region, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [id]);
    const unit = (await db.query(`INSERT INTO registry.production_unit (owner_farmer_id, unit_type, gps_boundary, area_rai, commodity_code, season_id)
      VALUES ($1,'Plot', ST_GeomFromText('POLYGON((99.1 16.9,99.101 16.9,99.101 16.901,99.1 16.901,99.1 16.9))',4326), 12, 'RICE_PADDY', '2026/27') RETURNING unit_id`, [id])).rows[0].unit_id;
    return { id, unit, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'farmer', subjectId: id }, JWT_SECRET) };
  }

  const I = await org('InsuranceCompany', 'บริษัทประกันทดสอบ', 'TH-10');
  const I2 = await org('InsuranceCompany', 'บริษัทประกันอื่น', 'TH-10');
  const IP = await org('InsuranceCompany', 'บริษัทประกันรอตรวจ', 'TH-10', 'Pending');
  const C = await org('Cooperative', 'สหกรณ์การเกษตรตาก', 'TH-63');
  const B = await org('Buyer', 'โรงสีตาก', 'TH-63');
  const A = await org('ProvincialAgent', 'ตัวแทนตาก', 'TH-63');
  const F = await farmer('ชาวนาตาก', 'TH-63');
  const F2 = await farmer('สมาชิกสหกรณ์', 'TH-63');
  const F3 = await farmer('ไม่ใช่สมาชิก', 'TH-63');
  await db.query(`INSERT INTO identity.farmer_org_relationship (farmer_id, org_id, relationship_type, created_by_subject_type, created_by_subject_id, member_no)
                  VALUES ($1, $2, 'CooperativeMember', 'organization', $2, 'M-001')`, [F2.id, C.id]);
  await db.query(`INSERT INTO ai.plot_assessment (unit_id, as_of, risk_level, flags, result, assessed_by_type, predicted_crop)
                  VALUES ($1, current_date, 'medium', '["ndvi_drop"]', '{}', 'platform', 'rice')`, [F.unit]);

  // ตัวแทนจังหวัดตาก (ใช้ในข้อ 8) — ยอดตั้งต้นรวมรายการจากการรันครั้งก่อนในเดือนนี้
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = starts_on::timestamp AT TIME ZONE 'Asia/Bangkok', ends_on = starts_on
                   WHERE province_code = 'TAK' AND (status <> 'ended' OR ended_at > starts_on::timestamp AT TIME ZONE 'Asia/Bangkok')`);
  const month = bkkDay().slice(0, 7);
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: 'TAK', agent_org_id: A.id, status: 'active', starts_on: `${month}-01` }), 201);
  await call(ADMIN, 'POST', '/admin/provincial/share-rules', { revenue_type: 'insurance_fee', share_percent: 10, effective_from: month, agent_org_id: A.id, note: 'ทดสอบประกัน' }, 201);
  const insGroup = async () => (await call(A.tok, 'GET', '/agent/revenue')).preview.groups.find((x) => x.revenue_type === 'insurance_fee') || { count: 0, base_amount: 0, share_amount: 0 };
  const g0 = await insGroup();

  // ---- 0) สิทธิ์: บริษัทที่ยังไม่ผ่าน KYB / ผู้ยื่นที่ไม่ใช่เกษตรกร-สหกรณ์
  assert.equal((await call(IP.tok, 'GET', '/insurance/me', undefined, 403)).error, 'kyb_not_verified');
  assert.equal((await call(B.tok, 'GET', '/insurance/me', undefined, 403)).error, 'insurer_subject_required');
  assert.equal((await call(F.tok, 'GET', '/insurance/me', undefined, 403)).error, 'insurer_subject_required');
  assert.equal((await call(B.tok, 'GET', '/insure/me', undefined, 403)).error, 'applicant_not_allowed');
  const my = await call(I.tok, 'GET', '/auth/my-portals');
  assert.deepEqual(my.portals.map((p) => [p.key, p.status]), [['insurance', 'ready']]);

  // ---- 1) ทีมงาน: อัตราค่าธรรมเนียม 5% ของเบี้ย
  assert.equal((await call(ADMIN, 'PUT', '/admin/insurance/settings', { fee_percent: 60, due_days: 15 }, 400)).field, 'fee_percent');
  await call(ADMIN, 'PUT', '/admin/insurance/settings', { fee_percent: 5, due_days: 15, payment_instructions: 'โอนเข้าบัญชี AgroLink' });
  assert.equal((await call(I.tok, 'GET', '/insurance/me')).fee_percent, 5);

  // ---- 2) แบบประกัน
  const prod = { name: 'ประกันภัยนาข้าวตาก', category: 'crop', commodity_note: 'ข้าวนาปี', perils: 'น้ำท่วม ภัยแล้ง ลมพายุ ศัตรูพืช', premium_note: 'ประมาณ 100 บาท/ไร่',
    sum_insured_min: 10000, sum_insured_max: 500000, term_months: 6, provinces: ['TAK'], applicant_types: ['farmer', 'coop'] };
  assert.equal((await call(I.tok, 'POST', '/insurance/products', { ...prod, category: 'car' }, 400)).field, 'category');
  assert.equal((await call(I.tok, 'POST', '/insurance/products', { ...prod, provinces: ['ATLANTIS'] }, 400)).field, 'provinces');
  const P1 = (await call(I.tok, 'POST', '/insurance/products', prod, 201)).product_id;
  const P2 = (await call(I.tok, 'POST', '/insurance/products', { ...prod, name: 'ประกันภัยสตูล', provinces: ['SATUN'] }, 201)).product_id;
  assert.ok(!(await call(F.tok, 'GET', '/insure/products')).products.some((p) => p.product_id === P1), 'ร่างยังไม่แสดง');
  await call(I.tok, 'POST', `/insurance/products/${P1}/status`, { status: 'published' });
  await call(I.tok, 'POST', `/insurance/products/${P2}/status`, { status: 'published' });
  await call(I2.tok, 'POST', `/insurance/products/${P1}/status`, { status: 'closed' }, 404);
  const seen = (await call(F.tok, 'GET', '/insure/products')).products.map((p) => p.product_id);
  assert.ok(seen.includes(P1) && !seen.includes(P2), 'เห็นเฉพาะแบบประกันที่ครอบคลุมจังหวัดของตน');
  const pub = await call(null, 'GET', '/public/insurance/products');
  assert.ok(pub.products.some((p) => p.product_id === P1 && p.insurer_name === I.name && p.province_names.includes('ตาก')));

  // ---- 3) เกษตรกรยื่น
  const me = await call(F.tok, 'GET', '/insure/me');
  assert.deepEqual([me.applicant.kind, me.applicant.province_code, me.units.map((u) => u.unit_id)], ['farmer', 'TAK', [F.unit]]);
  const app = (b, expect = 201, who = F) => call(who.tok, 'POST', '/insure/applications', { product_id: P1, sum_insured: 60000, area_rai: 12, unit_ids: [F.unit], consent_data: true, ...b }, expect);
  assert.equal((await app({ product_id: P2 }, 409)).error, 'province_not_covered');
  assert.equal((await app({ sum_insured: 5000 }, 400)).field, 'sum_insured');
  assert.equal((await app({ unit_ids: [F2.unit] }, 400)).field, 'unit_ids');
  assert.equal((await app({ consent_data: undefined }, 400)).field, 'consent_data');
  const a1 = await app({ note: 'ปลูกข้าวหอมมะลิ' });
  assert.equal((await app({}, 409)).error, 'application_exists');

  // ---- 4) บริษัทพิจารณา · ข้อมูลแปลง/ดาวเทียมเฉพาะเมื่อยินยอม
  await call(I2.tok, 'GET', `/insurance/applications/${a1.application_id}`, undefined, 404);
  assert.ok((await call(I.tok, 'GET', '/insurance/applications')).applications.some((x) => x.application_id === a1.application_id && x.applicant_name === F.name));
  let d = await call(I.tok, 'GET', `/insurance/applications/${a1.application_id}`);
  assert.equal(d.data_shared, true);
  assert.equal(d.units[0].satellite.risk_level, 'medium');
  assert.ok(d.units[0].gps_boundary && d.applicant.phone);
  await call(F.tok, 'POST', `/insure/applications/${a1.application_id}/consent`, { consent: false });
  d = await call(I.tok, 'GET', `/insurance/applications/${a1.application_id}`);
  assert.deepEqual([d.data_shared, 'gps_boundary' in d.units[0], 'satellite' in d.units[0], d.units[0].area_rai], [false, false, false, 12], 'ถอนความยินยอม → เห็นเฉพาะข้อมูลในใบสมัคร');
  await call(F.tok, 'POST', `/insure/applications/${a1.application_id}/consent`, { consent: true });
  const audit = (await db.query(`SELECT count(*)::int AS n FROM audit.access_log WHERE resource_type = 'insurance.application_data' AND resource_id = $1`, [a1.application_id])).rows[0].n;
  assert.ok(audit >= 1, 'บันทึกการเข้าถึงข้อมูลแปลง');

  await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/request-info`, { message: 'ขอสำเนาเอกสารสิทธิ์ที่ดิน' });
  await call(F.tok, 'POST', `/insure/applications/${a1.application_id}/reply`, { message: 'ส่งทางอีเมลแล้ว' });
  assert.equal((await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/approve`, { premium: 60000 }, 400)).field, 'premium');
  await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/issue`, { policy_no: 'X', starts_on: bkkDay(), premium_paid_on: bkkDay(), premium_ref: 'REF' }, 409);
  await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/approve`, { premium: 3000, offer_terms: 'ชำระภายใน 7 วัน' });
  let mine = (await call(F.tok, 'GET', '/insure/applications')).applications.find((x) => x.application_id === a1.application_id);
  assert.deepEqual([mine.status, mine.premium, mine.insurer_name], ['approved', 3000, I.name]);
  const pno = `POL-${tag}`;
  assert.equal((await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/issue`, { policy_no: pno, starts_on: bkkDay(-10), premium_paid_on: bkkDay(2), premium_ref: 'KB-1' }, 400)).field, 'premium_paid_on');
  const iss = await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/issue`, { policy_no: pno, starts_on: bkkDay(-10), premium_paid_on: bkkDay(), premium_ref: 'KBANK-55' });
  assert.deepEqual([iss.fee.fee_amount, iss.fee.due_date], [150, bkkDay(15)]);
  await call(I.tok, 'POST', `/insurance/applications/${a1.application_id}/issue`, { policy_no: 'POL-X', starts_on: bkkDay(), premium_paid_on: bkkDay(), premium_ref: 'KB-2' }, 409);
  mine = (await call(F.tok, 'GET', '/insure/applications')).applications.find((x) => x.application_id === a1.application_id);
  assert.deepEqual([mine.status, mine.policy.policy_no, mine.policy.shown_status], ['issued', pno, 'active']);

  // ---- 5) สหกรณ์ยื่นแบบกลุ่ม
  const cme = await call(C.tok, 'GET', '/insure/me');
  assert.deepEqual([cme.applicant.kind, cme.members.map((m) => m.farmer_id), cme.units.map((u) => u.unit_id)], ['coop', [F2.id], [F2.unit]]);
  assert.equal((await app({ unit_ids: [], members: [{ farmer_id: F3.id }] }, 400, C)).reason, 'not_active_member');
  assert.equal((await app({ unit_ids: [F.unit], members: [{ farmer_id: F2.id }] }, 400, C)).field, 'unit_ids');
  const a2 = await app({ sum_insured: 80000, unit_ids: [F2.unit], members: [{ farmer_id: F2.id, sum_insured: 80000 }], consent_data: false }, 201, C);
  d = await call(I.tok, 'GET', `/insurance/applications/${a2.application_id}`);
  assert.deepEqual([d.applicant.kind, d.members.map((m) => [m.full_name, m.member_no]), d.data_shared, 'gps_boundary' in d.units[0]], ['coop', [[F2.name, 'M-001']], false, false]);
  await call(I.tok, 'POST', `/insurance/applications/${a2.application_id}/approve`, { premium: 4000 });
  assert.equal((await call(I.tok, 'POST', `/insurance/applications/${a2.application_id}/issue`, { policy_no: pno, starts_on: bkkDay(), premium_paid_on: bkkDay(), premium_ref: 'KB-9' }, 409)).error, 'policy_no_taken');
  await call(I.tok, 'POST', `/insurance/applications/${a2.application_id}/issue`, { policy_no: `${pno}-G`, starts_on: bkkDay(-1), premium_paid_on: bkkDay(), premium_ref: 'KB-9' });
  // ใบที่ไม่อนุมัติ / ยกเลิก
  await call(F3.tok, 'POST', '/insure/applications', { product_id: P1, sum_insured: 20000, unit_ids: [], consent_data: false }, 201);
  const a3 = (await call(I.tok, 'GET', '/insurance/applications?status=submitted')).applications.find((x) => x.applicant_name === F3.name);
  assert.equal((await call(I.tok, 'POST', `/insurance/applications/${a3.application_id}/reject`, { note: '' }, 400)).field, 'note');
  await call(I.tok, 'POST', `/insurance/applications/${a3.application_id}/reject`, { note: 'ไม่มีแปลงที่ขึ้นทะเบียน' });
  await call(F3.tok, 'POST', `/insure/applications/${a3.application_id}/cancel`, {}, 409);

  // ---- 6) เคลม
  const pol1 = mine.policy;
  const claim = (who, b, expect = 201) => call(who.tok, 'POST', '/insure/claims', { policy_id: pol1.policy_id, loss_date: bkkDay(-2), loss_type: 'flood', description: 'น้ำท่วมนาข้าวเสียหายทั้งแปลง', estimated_loss: 30000, ...b }, expect);
  assert.equal((await claim(F, { loss_date: bkkDay(-30) }, 400)).reason, 'outside_coverage');
  assert.equal((await claim(F, { loss_type: 'meteor' }, 400)).field, 'loss_type');
  await claim(F2, {}, 404);
  const c1 = await claim(F);
  const up = await call(F.tok, 'POST', `/insure/claims/${c1.claim_id}/files`, { content_type: 'image/png', file_base64: PNG, filename: 'flood.png' }, 201);
  assert.equal(up.files.length, 1);
  await call(F.tok, 'POST', `/insure/claims/${c1.claim_id}/files`, { content_type: 'text/html', file_base64: PNG }, 400);
  const cd = await call(I.tok, 'GET', `/insurance/claims/${c1.claim_id}`);
  assert.deepEqual([cd.claim.loss_type_th, cd.files.length, cd.holder.name, cd.data_shared], ['น้ำท่วม', 1, F.name, true]);
  const fr = await fetch(`${base}/insurance/claims/${c1.claim_id}/files/${up.file_id}`, { headers: { Authorization: `Bearer ${I.tok}` } });
  assert.deepEqual([fr.status, fr.headers.get('content-type')], [200, 'image/png']);
  await call(I2.tok, 'GET', `/insurance/claims/${c1.claim_id}/files/${up.file_id}`, undefined, 404);
  await call(I.tok, 'POST', `/insurance/claims/${c1.claim_id}/request-info`, { message: 'ขอภาพถ่ายเพิ่มเติม' });
  await call(F.tok, 'POST', `/insure/claims/${c1.claim_id}/reply`, { message: 'แนบภาพแล้ว' });
  assert.equal((await call(I.tok, 'POST', `/insurance/claims/${c1.claim_id}/approve`, { amount: 70000 }, 400)).field, 'amount');
  await call(I.tok, 'POST', `/insurance/claims/${c1.claim_id}/approve`, { amount: 20000, note: 'ตามผลสำรวจ' });
  await call(I.tok, 'POST', `/insurance/claims/${c1.claim_id}/paid`, { paid_on: bkkDay(), payment_ref: 'TRF-77' });
  await call(F.tok, 'POST', `/insure/claims/${c1.claim_id}/withdraw`, {}, 409);
  mine = (await call(F.tok, 'GET', '/insure/applications')).applications.find((x) => x.application_id === a1.application_id);
  assert.deepEqual(mine.policy.claims.map((x) => [x.status, x.approved_amount, x.files]), [['paid', 20000, 1]]);
  // เคลมกรมธรรม์กลุ่ม: ระบุสมาชิกที่เสียหาย
  const pol2 = (await call(C.tok, 'GET', '/insure/applications')).applications.find((x) => x.application_id === a2.application_id).policy;
  assert.equal((await call(C.tok, 'POST', '/insure/claims', { policy_id: pol2.policy_id, loss_date: bkkDay(), loss_type: 'pest', description: 'เพลี้ยกระโดดระบาดในแปลงสมาชิก', member_farmer_id: F3.id }, 400)).field, 'member_farmer_id');
  const c2 = await call(C.tok, 'POST', '/insure/claims', { policy_id: pol2.policy_id, loss_date: bkkDay(), loss_type: 'pest', description: 'เพลี้ยกระโดดระบาดในแปลงสมาชิก', member_farmer_id: F2.id }, 201);
  assert.equal((await call(I.tok, 'GET', `/insurance/claims/${c2.claim_id}`)).claim.member_name, F2.name);
  await call(C.tok, 'POST', `/insure/claims/${c2.claim_id}/withdraw`, {});

  // ---- 7) ค่าธรรมเนียม AgroLink
  let fees = (await call(I.tok, 'GET', '/insurance/fees')).fees;
  assert.deepEqual(fees.map((f) => [f.fee_amount, f.status]).sort(), [[150, 'due'], [200, 'due']]);
  const f1 = fees.find((f) => f.fee_amount === 150);
  const f2 = fees.find((f) => f.fee_amount === 200);
  assert.equal((await call(I.tok, 'POST', `/insurance/fees/${f1.charge_id}/report`, { paid_on: bkkDay(), bank_ref: 'K', }, 400)).field, 'bank_ref');
  await call(I.tok, 'POST', `/insurance/fees/${f1.charge_id}/report`, { paid_on: bkkDay(), bank_ref: 'SCB-001', evidence_url: 'https://drive.example/slip' });
  await call(ADMIN, 'POST', `/admin/insurance/fees/${f1.charge_id}/reject`, {}, 400);
  await call(ADMIN, 'POST', `/admin/insurance/fees/${f1.charge_id}/reject`, { note: 'ยอดไม่ตรง' });
  await call(I.tok, 'POST', `/insurance/fees/${f1.charge_id}/report`, { paid_on: bkkDay(), bank_ref: 'SCB-002' });
  assert.ok((await call(ADMIN, 'GET', '/admin/insurance/fees?status=reported')).fees.some((f) => f.charge_id === f1.charge_id && f.province_name_th === 'ตาก'));
  await call(ADMIN, 'POST', `/admin/insurance/fees/${f1.charge_id}/confirm`, {});
  await call(ADMIN, 'POST', `/admin/insurance/fees/${f2.charge_id}/waive`, { note: 'โปรโมชันเปิดตัว' });
  fees = (await call(I.tok, 'GET', '/insurance/fees')).fees;
  assert.deepEqual(fees.map((f) => [f.fee_amount, f.status]).sort(), [[150, 'paid'], [200, 'waived']]);
  const ov = await call(I.tok, 'GET', '/insurance/overview');
  assert.deepEqual([ov.policies.active, ov.policies.premium_total, ov.claims.paid_total, ov.fees.due], [2, 7000, 20000, 0]);
  const aov = (await call(ADMIN, 'GET', '/admin/insurance/overview')).insurers.find((x) => x.org_id === I.id);
  assert.deepEqual([aov.active_policies, aov.claims_paid, aov.fees_outstanding], [2, 20000, 0]);

  // ---- 8) ส่วนแบ่งตัวแทนจังหวัด: ค่าธรรมเนียมประกันภัยนับที่จังหวัดของผู้เอาประกัน (ตาก) แม้บริษัทอยู่กรุงเทพฯ
  const g = await insGroup();
  assert.deepEqual([g.count - g0.count, g.base_amount - g0.base_amount, g.share_amount - g0.share_amount], [1, 150, 15], 'นับเฉพาะค่าธรรมเนียมที่ชำระแล้ว (ยกเว้นไม่นับ)');
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = current_date WHERE province_code = 'TAK' AND agent_org_id = $1`, [A.id]);
  // ปิดรับแบบประกันทดสอบ (ไม่ค้างในหน้าสาธารณะของฐานข้อมูลทดสอบ)
  await call(I.tok, 'POST', `/insurance/products/${P1}/status`, { status: 'closed' });
  await call(I.tok, 'POST', `/insurance/products/${P2}/status`, { status: 'closed' });
  assert.ok(!(await call(null, 'GET', '/public/insurance/products')).products.some((p) => [P1, P2].includes(p.product_id)));
});
