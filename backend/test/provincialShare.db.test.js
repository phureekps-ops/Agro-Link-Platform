/*
 * End-to-end: Provincial Portal ระยะ 2 — ส่วนแบ่งรายได้ตัวแทนจังหวัด (grant_provincial_agent_p2.sql)
 *  - อัตราต่อประเภทรายได้ (ทั่วไป + เฉพาะตัวแทน) · อัตราตามต้นเดือนที่ได้รับเงิน · เปลี่ยนอัตรามีผลเดือนถัดไป
 *  - ใบแจ้งยอดรายเดือน: นับเฉพาะค่าธรรมเนียมที่ชำระแล้ว ผู้จ่ายอยู่ในจังหวัด ช่วงที่ถือเขต
 *  - ยืนยันย้อนหลังเข้าใบถัดไป · ยกเลิกภายหลังหักคืน · ปรับยอดเอง · อนุมัติ → บันทึกโอน · ยกเลิกใบแล้วออกใหม่
 *  - ตัวแทนเห็นเฉพาะยอดรวมตามประเภท (ไม่มีชื่อผู้จ่าย) + ประมาณการเดือนนี้ · เขตสิ้นสุด = ไม่นับต่อ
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
const bkk = () => new Date(Date.now() + 7 * 3600e3);
const monthOf = (back) => { const d = bkk(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };

test('ตัวแทนจังหวัด ระยะ 2: อัตรา → ใบแจ้งยอด → ปรับยอด/อนุมัติ/โอน → ยืนยันย้อนหลัง + หักคืน → ยกเลิก/ออกใหม่ → ตัวแทนเห็นยอดรวม', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `ps-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ps-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const seeded = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    // ค่าธรรมเนียมจำลอง (ไม่มีรายการต้นทางจริง) — ลบทิ้ง
    await db.query('SET session_replication_role = replica');
    for (const [table, col, id] of seeded) await db.query(`DELETE FROM ${table} WHERE ${col} = $1`, [id]);
    await db.query('SET session_replication_role = DEFAULT');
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
  async function org(type, name, region) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  // ค่าธรรมเนียมจำลอง: ปิดการตรวจ FK ชั่วคราว (ไม่มีออเดอร์/งานต้นทาง) — ระบบส่วนแบ่งอ่านเฉพาะผู้จ่าย ยอด สถานะ เวลา
  const TABLE = {
    seller_fee: ['procurement.seller_fee_charge', 'seller_org_id', 'group_buy_id, invoice_id,'],
    transport_fee: ['procurement.transport_fee_charge', 'carrier_org_id', 'job_id,'],
    machinery_fee: ['procurement.machinery_fee_charge', 'provider_org_id', 'booking_id,'],
  };
  async function fee(type, payer, amount, status, at, extra = {}) {
    const id = crypto.randomUUID();
    await db.query('SET session_replication_role = replica');
    if (type === 'carrier_membership') {
      await db.query(`INSERT INTO procurement.carrier_membership_payment (payment_id, payment_no, org_id, plan, periods, amount, paid_on, bank_ref, status, decided_at, created_at)
                      VALUES ($1, $2, $3, 'monthly', 1, $4, $5::timestamptz::date, 'REF-TEST', $6, $5, $5)`, [id, `CMP-T-${id.slice(0, 8)}`, payer.id, amount, at, status]);
      seeded.push(['procurement.carrier_membership_payment', 'payment_id', id]);
    } else {
      const [table, col, refs] = TABLE[type];
      const nRefs = refs.split(',').filter((x) => x.trim()).length;
      const refVals = Array.from({ length: nRefs }, () => `'${crypto.randomUUID()}'::uuid,`).join(' ');
      await db.query(
        `INSERT INTO ${table} (charge_id, charge_no, ${refs} ${col}, base_amount, fee_percent, fee_amount, status, due_date, decided_at, created_at
           ${extra.coop_share ? ', coop_org_id, coop_share_percent, coop_share_amount' : ''})
         VALUES ($1, $2, ${refVals} $3, $4 * 20, 5, $4, $5, $6::timestamptz::date, $6, $6 ${extra.coop_share ? `, $3, 30, ${Number(extra.coop_share)}` : ''})`,
        [id, `FEE-T-${id.slice(0, 8)}`, payer.id, amount, status, at],
      );
      seeded.push([table, 'charge_id', id]);
    }
    await db.query('SET session_replication_role = DEFAULT');
    return id;
  }

  const M0 = monthOf(0); const M1 = monthOf(1); const M2 = monthOf(2); const M3 = monthOf(3);
  const MHS = 'MAE_HONG_SON';
  // เขตแม่ฮ่องสอนจากการรันครั้งก่อน: ปิดและทำให้ช่วงถือเขตว่าง (ไม่บังช่วงย้อนหลังของตัวแทนในรอบนี้)
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = starts_on::timestamp AT TIME ZONE 'Asia/Bangkok', ends_on = starts_on
                   WHERE province_code = $1 AND (status <> 'ended' OR ended_at > starts_on::timestamp AT TIME ZONE 'Asia/Bangkok')`, [MHS]);
  const A = await org('ProvincialAgent', 'ตัวแทนแม่ฮ่องสอน', 'TH-58');
  const B = await org('ProvincialAgent', 'ตัวแทนรายอื่น', 'TH-50');
  const S1 = await org('Buyer', 'โรงสีแม่ฮ่องสอน', 'TH-58');
  const C1 = await org('Logistics', 'รถขนส่งปาย', 'TH-58');
  const X1 = await org('Buyer', 'โรงสีเชียงใหม่', 'TH-50');
  const terr = (await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: MHS, agent_org_id: A.id, status: 'active', starts_on: `${M2}-01` }), 201)).territory;

  // ---- 1) อัตรา: ค่าเริ่มต้น 0% · อัตราเฉพาะตัวแทน · เปลี่ยนอัตรามีผลตั้งแต่เดือนที่ระบุ
  let rules = await call(ADMIN, 'GET', '/admin/provincial/share-rules');
  assert.ok(rules.types.length >= 5); // + ค่าธรรมเนียมประกันภัย เมื่อรัน grant_insurance_i1.sql
  const baseSeller = rules.rules.find((r) => r.revenue_type === 'seller_fee' && !r.agent_org_id && r.is_base);
  assert.ok(baseSeller, 'มีอัตราทั่วไปแถวแรก');
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/share-rules/${baseSeller.rule_id}/deactivate`, {}, 409)).error, 'base_rule_required');
  const rule = (type, pct, from, expect = 201) => call(ADMIN, 'POST', '/admin/provincial/share-rules', { revenue_type: type, share_percent: pct, effective_from: from, agent_org_id: A.id, note: 'สัญญาทดสอบ' }, expect);
  await rule('seller_fee', 10, M2);
  await rule('seller_fee', 12, M1);
  await rule('transport_fee', 5, M2);
  await rule('carrier_membership', 20, M2);
  assert.equal((await rule('seller_fee', 101, M2, 400)).field, 'share_percent');
  assert.equal((await rule('seller_fee', 5, '2026-13', 400)).field, 'effective_from');
  assert.equal((await rule('nope', 5, M2, 400)).field, 'revenue_type');
  assert.equal((await rule('seller_fee', 10, M2, 201)).unchanged, true);

  // ---- 2) ค่าธรรมเนียม: นับเฉพาะชำระแล้ว + ผู้จ่ายในจังหวัด + ในช่วงที่ถือเขต
  const f1 = await fee('seller_fee', S1, 1000, 'paid', `${M2}-15T10:00:00+07:00`); // 10% = 100
  const f2 = await fee('seller_fee', S1, 500, 'paid', `${M1}-10T10:00:00+07:00`); // 12% = 60 (ใบเดือน M1)
  await fee('seller_fee', S1, 300, 'due', `${M2}-16T10:00:00+07:00`); // ยังไม่ชำระ
  await fee('seller_fee', X1, 800, 'paid', `${M2}-15T10:00:00+07:00`); // นอกจังหวัด
  await fee('seller_fee', S1, 400, 'paid', `${M3}-20T10:00:00+07:00`); // ก่อนเริ่มเขต
  const f5 = await fee('transport_fee', C1, 200, 'paid', `${M2}-20T10:00:00+07:00`); // 5% = 10
  await fee('carrier_membership', C1, 299, 'confirmed', `${M2}-05T10:00:00+07:00`); // 20% = 59.80
  await fee('carrier_membership', C1, 299, 'rejected', `${M2}-06T10:00:00+07:00`);
  await fee('machinery_fee', S1, 100, 'paid', `${M2}-25T10:00:00+07:00`, { coop_share: 30 }); // สุทธิ 70 × 0% (อัตราทั่วไป)

  // ---- 3) ออกใบแจ้งยอด M2
  assert.equal((await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: '2099-01' }, 400)).field, 'period');
  const g = await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M2, agent_org_id: A.id });
  const s2 = g.results[0];
  assert.deepEqual([s2.status, s2.share_total, s2.lines], ['draft', 169.8, 4]);
  let d = await call(ADMIN, 'GET', `/admin/provincial/statements/${s2.statement_id}`);
  assert.equal(d.statement.base_total, 1569);
  assert.deepEqual(d.summary.groups.map((x) => [x.revenue_type, x.count, x.base_amount, x.share_amount]).sort(),
    [['carrier_membership', 1, 299, 59.8], ['machinery_fee', 1, 70, 0], ['seller_fee', 1, 1000, 100], ['transport_fee', 1, 200, 10]]);
  assert.ok(d.lines.every((l) => l.province_code === MHS && [S1.id, C1.id].includes(l.payer_org_id)));
  // ออกทุกตัวแทน = คำนวณใบร่างเดิมใหม่ (ยอดเท่าเดิม) · ตัวแทนอื่นที่ไม่มีเขตไม่ถูกสร้างใบ
  const all = await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M2 });
  const mine = all.results.find((r) => r.agent_org_id === A.id);
  assert.deepEqual([mine.statement_id, mine.share_total], [s2.statement_id, 169.8]);
  assert.ok(!all.results.some((r) => r.agent_org_id === B.id));
  // ปรับยอดเอง (ต้องมีเหตุผล) · คำนวณใหม่ไม่ลบรายการปรับยอด
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/adjust`, { amount: 50, note: '' }, 400)).field, 'note');
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/adjust`, { amount: 0, note: 'x' }, 400)).field, 'amount');
  await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/adjust`, { amount: 50, note: 'โบนัสเปิดจังหวัด' }, 201);
  const wrong = await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/adjust`, { amount: -5, note: 'ใส่ผิด' }, 201);
  assert.equal(wrong.share_total, 214.8);
  d = await call(ADMIN, 'GET', `/admin/provincial/statements/${s2.statement_id}`);
  const wrongLine = d.lines.find((l) => l.kind === 'manual' && l.note === 'ใส่ผิด');
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/adjust/${wrongLine.line_id}/remove`, {})).share_total, 219.8);
  assert.equal((await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M2, agent_org_id: A.id })).results[0].share_total, 219.8);

  // ---- 4) อนุมัติ → ล็อก (คำนวณใหม่/ปรับยอด/แก้อัตราที่ใช้แล้วไม่ได้) → บันทึกการโอน
  await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/paid`, { paid_on: '2026-01-01', bank_ref: 'KBANK-1' }, 409);
  await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/approve`, {});
  assert.equal((await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M2, agent_org_id: A.id })).results[0].locked, true);
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/adjust`, { amount: 1, note: 'หลังอนุมัติ' }, 409)).error, 'statement_locked');
  assert.equal((await rule('seller_fee', 11, M2, 409)).error, 'rule_in_use');
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/paid`, { paid_on: `${M0}-01`, bank_ref: 'x' }, 400)).field, 'bank_ref');
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/paid`, { paid_on: `${M0}-01`, bank_ref: 'KBANK-1', evidence_url: 'http://x' }, 400)).field, 'evidence_url');
  await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/paid`, { paid_on: `${M0}-01`, bank_ref: 'KBANK-778899', evidence_url: 'https://drive.example/slip' });
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s2.statement_id}/void`, { reason: 'ทดสอบ' }, 409)).error, 'statement_not_voidable');

  // ---- 5) รอบถัดไป: ยืนยันย้อนหลัง (เวลารับเงินอยู่ใน M2 แต่ M2 ล็อกแล้ว) + หักคืนรายการที่ถูกยกเลิก
  await fee('seller_fee', S1, 700, 'paid', `${M2}-28T10:00:00+07:00`); // อัตรา M2 = 10% → 70
  await db.query(`UPDATE procurement.transport_fee_charge SET status = 'waived' WHERE charge_id = $1`, [f5]); // เคยได้ส่วนแบ่ง 10 → หักคืน
  const s1 = (await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M1, agent_org_id: A.id })).results[0];
  d = await call(ADMIN, 'GET', `/admin/provincial/statements/${s1.statement_id}`);
  assert.deepEqual([d.statement.share_total, d.statement.base_total], [120, 1000]);
  assert.deepEqual(d.lines.map((l) => [l.kind, l.revenue_type, l.share_amount]).sort(),
    [['reversal', 'transport_fee', -10], ['share', 'seller_fee', 60], ['share', 'seller_fee', 70]]);
  assert.ok(d.lines.some((l) => l.kind === 'share' && l.share_percent === 12), 'f2 ใช้อัตรา M1');
  assert.ok(f1 && f2);
  // ยกเลิกใบ (ก่อนจ่าย) → รายการกลับมานับได้ → ออกใบใหม่ เลขใหม่ ยอดเท่าเดิม
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/statements/${s1.statement_id}/void`, { reason: '' }, 400)).field, 'reason');
  await call(ADMIN, 'POST', `/admin/provincial/statements/${s1.statement_id}/void`, { reason: 'ออกใบใหม่หลังตรวจ' });
  const s1b = (await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M1, agent_org_id: A.id })).results[0];
  assert.notEqual(s1b.statement_no, s1.statement_no);
  assert.equal(s1b.share_total, 120);
  await call(ADMIN, 'POST', `/admin/provincial/statements/${s1b.statement_id}/approve`, {});
  const list = (await call(ADMIN, 'GET', `/admin/provincial/statements?period=${M1}`)).statements.filter((s) => s.agent_org_id === A.id);
  assert.deepEqual(list.map((s) => s.status).sort(), ['approved', 'void']);

  // ---- 6) ตัวแทน: อัตราปัจจุบัน + ใบที่อนุมัติแล้ว + ประมาณการเดือนนี้ — ไม่มีชื่อผู้จ่าย
  await fee('seller_fee', S1, 1000, 'paid', new Date().toISOString()); // อัตรา M0 = 12% → 120
  const rev = await call(A.tok, 'GET', '/agent/revenue');
  assert.equal(rev.rates.find((r) => r.revenue_type === 'seller_fee').share_percent, 12);
  assert.equal(rev.rates.find((r) => r.revenue_type === 'coop_sale_fee').share_percent, 0);
  assert.deepEqual(rev.statements.map((s) => [s.period, s.status, s.share_total]), [[M1, 'approved', 120], [M2, 'paid', 219.8]]);
  assert.deepEqual([rev.totals.paid, rev.totals.approved_unpaid], [219.8, 120]);
  assert.deepEqual([rev.preview.period, rev.preview.share_total], [M0, 120]);
  const det = await call(A.tok, 'GET', `/agent/revenue/statements/${s2.statement_id}`);
  assert.deepEqual(det.manual, [{ amount: 50, note: 'โบนัสเปิดจังหวัด' }]);
  assert.deepEqual(det.provinces.map((p) => [p.province_code, p.count]), [[MHS, 4]]);
  const raw = JSON.stringify([rev, det]);
  assert.ok(!raw.includes(S1.name) && !raw.includes(C1.name) && !raw.includes('payer'), 'ตัวแทนไม่เห็นชื่อ/รหัสผู้จ่าย');
  await call(B.tok, 'GET', `/agent/revenue/statements/${s2.statement_id}`, undefined, 404);
  assert.deepEqual((await call(B.tok, 'GET', '/agent/revenue')).statements, []);
  await call(A.tok, 'GET', '/admin/provincial/statements', undefined, 403);

  // ---- 7) เขตสิ้นสุด → ค่าธรรมเนียมหลังเวลาสิ้นสุดไม่นับ · ตัวแทนรายใหม่ (วันเริ่มย้อนหลัง) เริ่มนับหลังรายเดิมสิ้นสุดเท่านั้น
  await call(ADMIN, 'POST', `/admin/provincial/territories/${terr.territory_id}/status`, { status: 'ended', note: 'ตัวแทนพ้นสภาพ' });
  await db.query(`UPDATE provincial.territory SET ended_at = now() - interval '3 days', ends_on = GREATEST(starts_on, current_date - 3) WHERE territory_id = $1`, [terr.territory_id]);
  await fee('seller_fee', S1, 500, 'paid', `${M2}-27T10:00:00+07:00`); // ในช่วงของ A ยังไม่เข้าใบ → 10% = 50
  let pv = (await call(A.tok, 'GET', '/agent/revenue')).preview;
  assert.deepEqual([pv.share_total, pv.groups.map((x) => [x.revenue_type, x.count])], [50, [['seller_fee', 1]]], 'ค่าธรรมเนียมหลังสิ้นสุดเขต (วันนี้) ไม่นับให้ A');
  const D = await org('ProvincialAgent', 'ตัวแทนแม่ฮ่องสอนรายใหม่', 'TH-58');
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: MHS, agent_org_id: D.id, status: 'active', starts_on: `${M2}-01` }), 201);
  pv = (await call(D.tok, 'GET', '/agent/revenue')).preview;
  assert.deepEqual(pv.groups.map((x) => [x.revenue_type, x.count, x.base_amount]), [['seller_fee', 1, 1000]], 'D เห็นเฉพาะรายการหลัง A สิ้นสุด');

  // ---- 7b) เขตถูกระงับ → ค่าธรรมเนียมที่ได้รับเงินระหว่างระงับไม่นับ · เปิดคืนแล้วนับต่อ (ไม่นับย้อนช่วงระงับ)
  const terrD = (await db.query(`SELECT territory_id FROM provincial.territory WHERE province_code = $1 AND agent_org_id = $2 AND status <> 'ended'`, [MHS, D.id])).rows[0].territory_id;
  const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const setEvt = (status, h) => db.query(`UPDATE provincial.territory_event SET created_at = now() - make_interval(hours => $3)
                                            WHERE event_id = (SELECT max(event_id) FROM provincial.territory_event WHERE territory_id = $1 AND status = $2)`, [terrD, status, h]);
  await fee('seller_fee', S1, 111, 'paid', ago(60)); // ก่อนระงับ → นับ
  await call(ADMIN, 'POST', `/admin/provincial/territories/${terrD}/status`, { status: 'suspended', note: 'ตรวจสอบเอกสาร' });
  await setEvt('suspended', 48);
  await fee('seller_fee', S1, 222, 'paid', ago(36)); // ระหว่างระงับ → ไม่นับ
  pv = (await call(D.tok, 'GET', '/agent/revenue')).preview;
  assert.deepEqual(pv.groups.map((x) => [x.revenue_type, x.count, x.base_amount]), [['seller_fee', 1, 111]], 'ระหว่างระงับ: ค่าธรรมเนียมหลังเวลาระงับไม่นับ (รวมรายการวันนี้)');
  await call(ADMIN, 'POST', `/admin/provincial/territories/${terrD}/status`, { status: 'active', note: 'เปิดคืน' });
  await setEvt('active', 24);
  await fee('seller_fee', S1, 333, 'paid', ago(12)); // หลังเปิดคืน → นับ
  pv = (await call(D.tok, 'GET', '/agent/revenue')).preview;
  assert.deepEqual(pv.groups.map((x) => [x.revenue_type, x.count, x.base_amount]), [['seller_fee', 3, 1444]], 'เปิดคืน: นับก่อนระงับ + หลังเปิดคืน ไม่นับช่วงระงับ');
  const gD = (await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M0, agent_org_id: D.id })).results[0];
  d = await call(ADMIN, 'GET', `/admin/provincial/statements/${gD.statement_id}`);
  assert.ok(!d.lines.some((l) => Number(l.base_amount) === 222), 'ใบแจ้งยอดไม่มีรายการช่วงระงับ');
  await call(ADMIN, 'POST', `/admin/provincial/statements/${gD.statement_id}/void`, { reason: 'ทดสอบ' });

  // ---- 8) ปิดอัตราเฉพาะตัวแทน → กลับไปใช้อัตราทั่วไป
  rules = (await call(ADMIN, 'GET', '/admin/provincial/share-rules')).rules.filter((r) => r.agent_org_id === A.id);
  assert.equal(rules.length, 4);
  const cm = rules.find((r) => r.revenue_type === 'carrier_membership');
  assert.equal(cm.in_use, true);
  await call(ADMIN, 'POST', `/admin/provincial/share-rules/${cm.rule_id}/deactivate`, {});
  assert.equal((await call(A.tok, 'GET', '/agent/revenue')).rates.find((r) => r.revenue_type === 'carrier_membership').share_percent, 0);
});
