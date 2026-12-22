/*
 * SDS Part 12 — Acceptance: TC-001 ถึง TC-016 (Rice Procurement SDS R7) — real HTTP API + real PostgreSQL
 * ธุรกรรมตัวอย่างข้าวหอมมะลิ 5,000 ตัน เดินครบทุกขั้นผ่านหน้าแอดมิน "ธุรกรรมตัวอย่าง (DEMO)" ซึ่งเรียก API จริงของระบบในนามองค์กรตัวอย่าง
 * (ไม่แก้ฐานข้อมูลตรง — ยกเว้นในชุดทดสอบนี้เลื่อนเวลาปิดรับข้อเสนอแทนการรอ 5 นาทีจริง)
 * + กรณีแยก: TC-004 สต็อกไม่พอ (ขาด 1,000 ตัน) · TC-005 จองสต็อกซ้ำพร้อมกัน · TC-014 แยกข้อมูลองค์กร · TC-015 ประวัติ/บันทึกการเข้าถึง
 * + ข้อมูลตัวอย่างไม่เข้า KPI รวมของทีมงาน ราคาตลาด รายชื่อผู้ขาย/ผู้ตรวจของผู้ใช้จริง และค่าธรรมเนียมเป็น "ยกเว้น"
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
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
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const R = (n) => Math.round(n * 100) / 100;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('Rice Procurement SDS acceptance: TC-001–TC-016 + ธุรกรรมตัวอย่าง 5,000 ตัน', { skip: SKIP, timeout: 300000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `acc-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `acc-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `L${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
    }
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const upload = async (o, name) => (await call(o.tok, 'POST', '/storage/upload', {
    purpose: 'rice_evidence', filename: `${name}.png`, content_type: 'image/png', file_base64: PNG, uploaded_by: 'test',
  }, 201)).file_id;

  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const otok = (orgId) => jwt.sign({ subjectType: 'organization', subjectId: orgId }, JWT_SECRET);
  let run; let orgs; const O = {};
  const st = async () => (await db.query('SELECT * FROM procurement.demo_run WHERE run_id = $1', [run.run_id])).rows[0];

  await t.test('ธุรกรรมตัวอย่าง: ตั้งค่าองค์กร → เดินครบ 12 ขั้นผ่าน API (TC-016)', async () => {
    await call(otok(crypto.randomUUID()), 'GET', '/admin/procurement-demo', undefined, 403);
    await call(ADMIN, 'POST', '/admin/procurement-demo/setup', {}, 201);
    await call(ADMIN, 'POST', '/admin/procurement-demo/setup', {}, 201); // รันซ้ำได้ ไม่สร้างซ้ำ
    const g = await call(ADMIN, 'GET', '/admin/procurement-demo');
    assert.equal(g.ready, true);
    assert.equal(g.orgs.length, 9);
    assert.ok(g.orgs.every((o) => o.name.startsWith('[DEMO]') && /^oidc\|demo-/.test(o.login_code)));
    g.orgs.forEach((o) => { O[o.key] = o.org_id; });
    orgs = g.orgs;
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM procurement.demo_organization WHERE demo_key NOT LIKE 'td%' AND demo_key NOT LIKE 'api%'`)).rows[0].n, 9); // td_* = ข้อมูลตัวอย่างระบบขนส่ง · api_* = ข้อมูลทดสอบของคู่ค้า API
    run = await call(ADMIN, 'POST', '/admin/procurement-demo/runs', {}, 201);
    assert.match(run.run_no, /^DEMO-\d{8}-\d{3}$/);
    assert.equal(run.next.key, 'stock');
    assert.deepEqual(g.missing_sql, [], 'ฐานทดสอบต้องรัน SQL ครบ');
    // ทำให้ 2 ขั้นล้มกลางคันแล้วลองซ้ำ — รายการที่สำเร็จแล้วต้องไม่ถูกสร้างซ้ำ (TC-003/TC-009 ด้านล่างนับจำนวนจริง)
    const breaks = {
      po: [`UPDATE procurement.rice_lot SET blocked = on_hand WHERE lot_id = $1`, `UPDATE procurement.rice_lot SET blocked = 0 WHERE lot_id = $1`, (s) => s.lots.coop_b],
      shipments: [`UPDATE procurement.sourcing_allocation SET state = 'declined' WHERE allocation_id = $1`, `UPDATE procurement.sourcing_allocation SET state = 'accepted' WHERE allocation_id = $1`, (s) => s.allocations.coop_a],
    };
    for (let k = 0; k < 20 && run.status === 'running'; k += 1) {
      const br = breaks[run.next.key];
      if (br) {
        const { step } = run;
        /* eslint-disable no-await-in-loop */
        const target = br[2]((await st()).state);
        await db.query(br[0], [target]);
        run = await call(ADMIN, 'POST', `/admin/procurement-demo/runs/${run.run_id}/next`, {});
        assert.equal(run.status, 'failed');
        assert.equal(run.step, step);
        assert.equal(run.log.length, step + 1);
        await db.query(br[1], [target]);
        await call(ADMIN, 'POST', `/admin/procurement-demo/runs/${run.run_id}/next`, {}, 409);
        run = await call(ADMIN, 'POST', `/admin/procurement-demo/runs/${run.run_id}/retry`, {});
        assert.equal(run.status, 'running');
        assert.equal(run.error, null);
        assert.equal((await call(ADMIN, 'POST', `/admin/procurement-demo/runs/${run.run_id}/retry`, {}, 409)).error, 'run_not_failed');
        /* eslint-enable no-await-in-loop */
      }
      if (run.next && run.next.key === 'close' && run.wait_until) {
        // ชุดทดสอบเลื่อนเวลาปิดรับแทนการรอ 5 นาที (ในระบบจริงขั้นนี้รอจนครบเวลา)
        await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 second' WHERE round_id = $1`, [run.round_id]);
      }
      // eslint-disable-next-line no-await-in-loop
      run = await call(ADMIN, 'POST', `/admin/procurement-demo/runs/${run.run_id}/next`, {});
      if (run.status === 'failed') assert.fail(run.error);
    }
    assert.equal(run.status, 'completed', JSON.stringify(run.log.slice(-1)));
    assert.equal(run.log.length, 12);
    assert.ok(run.log.every((x) => !x.error), 'ลองซ้ำสำเร็จแล้ว บันทึกข้อผิดพลาดเดิมถูกแทนที่');
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a USING (allocation_id) WHERE a.round_id = $1`, [run.round_id])).rows[0].n, 34);
    assert.equal((await call(ADMIN, 'POST', `/admin/procurement-demo/runs/${run.run_id}/next`, {}, 409)).error, 'run_not_running');
  });

  const B = () => otok(O.buyer);
  await t.test('TC-001 เลขที่ความต้องการไม่ซ้ำ · TC-002 จับคู่ผู้ขาย 5 รายที่สต็อกตรงสเปก', async () => {
    const r = await call(B(), 'GET', `/ricetrade/rounds/${run.round_id}`);
    assert.match(r.round_no, /^RQ-\d{8}-[0-9A-F]{5}$/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement.sourcing_round WHERE round_no = $1', [r.round_no])).rows[0].n, 1);
    assert.equal(Number(r.quantity), 5000);
    assert.equal(r.invited.length, 5);
    assert.equal(r.offers.length, 5);
    assert.match(run.log[1].lines[0], /พบผู้ขาย 5 ราย/);
  });

  await t.test('TC-003 จัดสรรหลายราย 5,000 ตัน ไม่เกินสต็อก · TC-006 ต่อรองมีประวัติ · TC-007 ใบสั่งซื้อหลัก + รายผู้ขาย', async () => {
    const r = await call(B(), 'GET', `/ricetrade/rounds/${run.round_id}`);
    const acc = r.allocations.filter((a) => a.state === 'accepted');
    assert.deepEqual(acc.map((a) => Number(a.quantity)).sort((x, y) => y - x), [1500, 1200, 1000, 800, 500]);
    const lots = (await db.query(`SELECT a.quantity, a.lot_reserved, l.on_hand, l.reserved FROM procurement.sourcing_allocation a JOIN procurement.rice_lot l ON l.lot_id = a.lot_id
      WHERE a.round_id = $1 AND a.state = 'accepted'`, [run.round_id])).rows;
    assert.ok(lots.every((x) => Number(x.reserved) <= Number(x.on_hand) + 1e-9 && Number(x.lot_reserved) <= Number(x.quantity)));
    const mA = acc.find((a) => Number(a.quantity) === 1500);
    assert.equal(Number(mA.unit_price), 32300, 'ราคาตามที่ต่อรอง');
    const ng = await call(B(), 'GET', `/ricetrade/offers/${mA.offer_id}/negotiation`);
    const props = ng.entries.filter((e) => e.kind === 'proposal');
    assert.deepEqual(props.map((e) => e.status), ['countered', 'accepted']);
    assert.equal(Number(props[0].previous.unit_price), 32400);
    assert.equal(Number(props[1].proposed.unit_price), 32300);
    const mp = (await call(B(), 'GET', '/ricetrade/master-pos')).find((x) => x.round_id === run.round_id);
    const d = await call(B(), 'GET', `/ricetrade/master-pos/${mp.master_id}`);
    assert.equal(d.lines.length, 5);
    assert.equal(new Set(d.lines.map((l) => l.po_number)).size, 5);
  });

  await t.test('TC-008 ผู้ตรวจไม่ผ่าน = รับเต็มไม่ได้ · TC-009 หลายเที่ยวต่อใบสั่งซื้อ · TC-010 น้ำหนักสุทธิ · TC-011 รับ/ปฏิเสธแยกกัน', async () => {
    assert.ok(run.log.find((e) => e.key === 'receiving').lines.some((x) => x.includes('third_party_inspection_failed')));
    const dl = (await db.query(`SELECT a.mill_org_id, d.status, d.acceptance, d.quantity FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
      WHERE d.round_id = $1`, [run.round_id])).rows;
    assert.equal(dl.filter((x) => x.mill_org_id === O.mill_a).length, 10);
    assert.equal(dl.length, 34);
    assert.equal(dl.filter((x) => x.status === 'rejected').length, 1);
    assert.equal(dl.filter((x) => x.acceptance === 'conditional').length, 1);
    const tk = (await db.query(`SELECT gross_kg, tare_kg, net_kg FROM procurement.rice_weigh_ticket w JOIN procurement.sourcing_delivery d ON d.delivery_id = w.delivery_id WHERE d.round_id = $1`, [run.round_id])).rows;
    assert.equal(tk.length, 68);
    assert.ok(tk.every((x) => Number(x.net_kg) === Number(x.gross_kg) - Number(x.tare_kg)));
    const sid = (await db.query('SELECT settlement_id FROM procurement.settlement_statement WHERE round_id = $1 AND supplier_org_id = $2', [run.round_id, O.coop_b])).rows[0].settlement_id;
    const sv = await call(otok(O.coop_b), 'GET', `/ricetrade/settlements/${sid}`);
    assert.deepEqual([Number(sv.accepted_qty), Number(sv.rejected_qty)], [90, 30]);
  });

  await t.test('TC-012 ใบสรุปยอดจากปริมาณรับจริง · TC-013 ค่าธรรมเนียมตามข้อตกลง (ข้อมูลตัวอย่าง = ยกเว้น)', async () => {
    const rows = (await db.query('SELECT * FROM procurement.settlement_statement WHERE round_id = $1', [run.round_id])).rows;
    assert.equal(rows.length, 5);
    const R2 = (n) => Math.round(n * 100) / 100;
    for (const s of rows) {
      assert.equal(R2(Number(s.gross_amount)), R2(Number(s.accepted_qty) * Number(s.unit_price)));
      assert.equal(R2(Number(s.net_payable)), R2(Number(s.taxable_amount) + Number(s.vat_amount) - Number(s.wht_amount)));
      assert.equal(R2(Number(s.wht_amount)), R2(Number(s.taxable_amount) * 0.01));
    }
    const c = rows.find((s) => s.supplier_org_id === O.mill_c);
    assert.equal(R2(Math.abs(Number(c.quality_adjustment))), R2(30 * 32800 * 0.015), 'หักคุณภาพ 1.5% ของเที่ยวที่รับแบบมีเงื่อนไข');
    assert.deepEqual(rows.map((s) => s.status).sort(), ['approved', 'settled', 'settled', 'settled', 'settled']);
    const fees = (await db.query(`SELECT f.*, s.taxable_amount FROM procurement.procurement_fee_charge f JOIN procurement.settlement_statement s ON s.settlement_id = f.settlement_id
      WHERE s.round_id = $1`, [run.round_id])).rows;
    assert.equal(fees.length, 5);
    assert.ok(fees.every((f) => f.payer_org_id === O.buyer && f.status === 'waived' && Number(f.rate) === 0.25));
    assert.ok(fees.every((f) => R2(Number(f.fee_amount)) === R2(Number(f.basis_amount) * 0.0025)));
  });

  await t.test('TC-016 ภาพรวมจากแดชบอร์ดเดียว · ข้อมูลตัวอย่างไม่เข้า KPI รวม/ราคาตลาด/รายชื่อของผู้ใช้จริง', async () => {
    const k = (await call(ADMIN, 'GET', `/admin/procurement-reports/kpi?buyer_id=${O.buyer}`)).kpi;
    assert.ok(k.requirements >= 1 && k.contracted_qty >= 5000);
    const one = (await call(otok(O.buyer), 'GET', `/ricetrade/reports/kpi`)).kpi;
    assert.ok(one.accepted_qty >= 990 && one.rejected_qty >= 30);
    const all = (await call(ADMIN, 'GET', '/admin/procurement-reports/kpi')).kpi;
    const withDemo = (await call(ADMIN, 'GET', '/admin/procurement-reports/kpi?include_demo=1')).kpi;
    assert.ok(withDemo.contracted_qty - all.contracted_qty >= 5000 - 1e-6, 'ค่าเริ่มต้นไม่นับข้อมูลตัวอย่าง');
    assert.ok(!(await call(ADMIN, 'GET', '/admin/procurement-reports/revenue')).rows.some((r) => r.payer_name.startsWith('[DEMO]')));
    // ผู้ใช้จริงไม่เห็นองค์กรตัวอย่างในรายชื่อผู้ขายที่เชิญได้และรายชื่อผู้ตรวจ
    const RB = await org('Buyer', 'ผู้ซื้อจริง');
    assert.ok(!(await call(RB.tok, 'GET', '/ricetrade/suppliers')).some((x) => Object.values(O).includes(x.org_id)));
    assert.ok(!(await call(RB.tok, 'GET', '/ricetrade/inspectors')).some((x) => x.org_id === O.inspector));
    assert.ok((await call(otok(O.buyer), 'GET', '/ricetrade/suppliers')).some((x) => x.org_id === O.mill_a), 'องค์กรตัวอย่างเห็นกันเอง');
    // ราคาตลาด: ไม่นับธุรกรรมตัวอย่าง
    const PI = require('../src/lib/priceIntel'); // eslint-disable-line global-require
    assert.equal(typeof PI, 'object');
    const obs = (await db.query(`SELECT count(*)::int AS n FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
      WHERE a.state = 'accepted' AND NOT procurement.is_demo_org(a.mill_org_id) AND NOT procurement.is_demo_org(r.exporter_org_id) AND r.round_id = $1`, [run.round_id])).rows[0].n;
    assert.equal(obs, 0);
  });

  await t.test('TC-004 สต็อกรวม 4,000 ตัน กับความต้องการ 5,000 ตัน → ขาด 1,000 ตัน', async () => {
    const BB = await org('Buyer', 'ผู้ซื้อทดสอบขาด');
    const M1 = await org('Mill', 'โรงสีขาด 1');
    const M2 = await org('Mill', 'โรงสีขาด 2');
    const lot = async (o, q) => call(o.tok, 'POST', '/ricetrade/lots', {
      product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70', warehouse_name: 'คลัง', warehouse_address: '1 หมู่ 1 อ.เมือง', province: 'ร้อยเอ็ด', on_hand: q,
    }, 201);
    const l1 = await lot(M1, 2500); const l2 = await lot(M2, 1500);
    const pt = await call(BB.tok, 'POST', '/ricetrade/receiving-points', { name: 'คลังทดสอบ', address: '7 ถ.สุขุมวิท อ.ศรีราชา', province: 'ชลบุรี', contact_name: 'คุณรับ', contact_phone: '0811112222', max_vehicle: 'trailer' }, 201);
    const rq = await call(BB.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', product_description: 'ข้าวหอมมะลิ 5,000 ตัน', quantity: 5000, delivery_from: day(0), delivery_to: day(30),
      supplier_types: ['Mill'], contract_kind: 'spot', duration_minutes: 5, mill_confirm_hours: 24, receiving_point_id: pt.point_id, procurement_method: 'invited', invited_org_ids: [M1.id, M2.id],
    }, 201);
    const ob = { price_basis: 'delivered', unit_price: 32500, origin_address: '1 หมู่ 1', origin_province: 'ร้อยเอ็ด' };
    assert.equal((await call(M1.tok, 'PUT', `/ricetrade/rounds/${rq.round_id}/offer`, { ...ob, max_qty: 3000, lot_id: l1.lot_id }, 409)).error, 'offer_exceeds_free_stock');
    await call(M1.tok, 'PUT', `/ricetrade/rounds/${rq.round_id}/offer`, { ...ob, max_qty: 2500, lot_id: l1.lot_id });
    await call(M2.tok, 'PUT', `/ricetrade/rounds/${rq.round_id}/offer`, { ...ob, max_qty: 1500, lot_id: l2.lot_id });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 second' WHERE round_id = $1`, [rq.round_id]);
    const r = await call(BB.tok, 'GET', `/ricetrade/rounds/${rq.round_id}`);
    assert.equal(r.allocations.reduce((t2, a) => t2 + Number(a.quantity), 0), 4000);
    await call(BB.tok, 'POST', `/ricetrade/rounds/${rq.round_id}/allocation/confirm`);
    for (const m of [M1, M2]) {
      const a = (await call(m.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === rq.round_id);
      await call(m.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    }
    const k = (await call(BB.tok, 'GET', '/ricetrade/reports/kpi')).kpi;
    assert.deepEqual([k.required_qty, k.contracted_qty, k.shortage_qty], [5000, 4000, 1000]);
    assert.equal((await call(BB.tok, 'GET', '/ricetrade/reports/procurement')).rows[0].shortage_qty, 1000);
  });

  await t.test('TC-005 สองรายการจองสต็อกส่วนเดียวกันพร้อมกัน → สำเร็จรายการเดียว', async () => {
    const M = await org('Mill', 'โรงสีจองซ้ำ');
    const lot = await call(M.tok, 'POST', '/ricetrade/lots', {
      product_form: 'milled', rice_type: 'hom_mali', harvest_season: '2569/70', warehouse_name: 'คลัง', warehouse_address: '1 หมู่ 1 อ.เมือง', province: 'สุรินทร์', on_hand: 1000,
    }, 201);
    const allocs = [];
    for (const n of [1, 2]) {
      const BX = await org('Buyer', `ผู้ซื้อจองซ้ำ ${n}`);
      const pt = await call(BX.tok, 'POST', '/ricetrade/receiving-points', { name: 'คลัง', address: '7 ถ.สุขุมวิท อ.ศรีราชา', province: 'ชลบุรี', contact_name: 'คุณรับ', contact_phone: '0811112222', max_vehicle: 'trailer' }, 201);
      const rq = await call(BX.tok, 'POST', '/ricetrade/requirements', {
        buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', product_description: 'ข้าวหอมมะลิ', quantity: 800, delivery_from: day(0), delivery_to: day(30),
        supplier_types: ['Mill'], contract_kind: 'spot', duration_minutes: 5, mill_confirm_hours: 24, receiving_point_id: pt.point_id, procurement_method: 'invited', invited_org_ids: [M.id],
      }, 201);
      await call(M.tok, 'PUT', `/ricetrade/rounds/${rq.round_id}/offer`, { price_basis: 'delivered', unit_price: 32000, max_qty: 800, origin_address: '1 หมู่ 1', origin_province: 'สุรินทร์', lot_id: lot.lot_id });
      await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 second' WHERE round_id = $1`, [rq.round_id]);
      await call(BX.tok, 'GET', `/ricetrade/rounds/${rq.round_id}`);
      await call(BX.tok, 'POST', `/ricetrade/rounds/${rq.round_id}/allocation/confirm`);
      allocs.push((await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === rq.round_id).allocation_id);
    }
    const res = await Promise.all(allocs.map((a) => fetch(`${base}/ricetrade/allocations/${a}/decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${M.tok}` }, body: JSON.stringify({ accept: true }),
    })));
    const codes = res.map((r) => r.status).sort();
    assert.deepEqual(codes, [200, 409], 'จองได้รายการเดียว — สต็อก 1,000 ตันจองซ้ำ 800 + 800 ไม่ได้');
    const l = (await db.query('SELECT on_hand, reserved FROM procurement.rice_lot WHERE lot_id = $1', [lot.lot_id])).rows[0];
    assert.deepEqual([Number(l.on_hand), Number(l.reserved)], [1000, 800]);
  });

  await t.test('TC-014 องค์กรอื่นเข้าถึงข้อมูลไม่ได้ · TC-015 ทุกการเปลี่ยนแปลงสำคัญมีประวัติ/บันทึกการเข้าถึง', async () => {
    const X = await org('Mill', 'โรงสีภายนอก');
    await call(X.tok, 'GET', `/ricetrade/rounds/${run.round_id}`, undefined, 404);
    const sid = (await db.query('SELECT settlement_id FROM procurement.settlement_statement WHERE round_id = $1 LIMIT 1', [run.round_id])).rows[0].settlement_id;
    await call(X.tok, 'GET', `/ricetrade/settlements/${sid}`, undefined, 404);
    const mid = (await db.query('SELECT master_id FROM procurement.master_po WHERE round_id = $1', [run.round_id])).rows[0].master_id;
    await call(X.tok, 'GET', `/ricetrade/master-pos/${mid}`, undefined, 404);
    const lotA = (await db.query(`SELECT a.lot_id FROM procurement.sourcing_allocation a WHERE a.round_id = $1 AND a.mill_org_id = $2`, [run.round_id, O.mill_a])).rows[0].lot_id;
    await call(X.tok, 'GET', `/ricetrade/lots/${lotA}/passport`, undefined, 404);
    // ผู้ขายรายหนึ่งไม่เห็นใบสั่งซื้อของผู้ขายรายอื่นในใบสั่งซื้อหลัก
    const mv = await call(otok(O.mill_b), 'GET', `/ricetrade/master-pos/${mid}`);
    assert.equal(mv.lines.length, 1);
    assert.equal((await call(X.tok, 'GET', '/ricetrade/reports/kpi')).kpi.requirements, 0);
    // ประวัติ: การเคลื่อนไหวสต็อก · การต่อรอง · เวอร์ชันใบสั่งซื้อหลัก · บันทึกการเข้าถึง (ผู้ทำ + เวลา) ของใบสรุปยอด/เที่ยวส่ง/ใบชั่ง
    const mvA = (await db.query('SELECT kind FROM procurement.rice_lot_movement WHERE lot_id = $1', [lotA])).rows.map((r) => r.kind);
    assert.ok(['open', 'reserve', 'ship'].every((k2) => mvA.includes(k2)), mvA.join(','));
    assert.ok((await db.query('SELECT count(*)::int AS n FROM procurement.offer_negotiation WHERE round_id = $1', [run.round_id])).rows[0].n >= 2);
    assert.ok((await db.query('SELECT count(*)::int AS n FROM procurement.master_po_version WHERE master_id = $1', [mid])).rows[0].n >= 1);
    const audit = (await db.query(`SELECT resource_type, count(*)::int AS n FROM audit.access_log WHERE action = 'write' AND resource_id IN (
        SELECT settlement_id FROM procurement.settlement_statement WHERE round_id = $1 UNION SELECT round_id FROM procurement.sourcing_round WHERE round_id = $1
        UNION SELECT ticket_id FROM procurement.rice_weigh_ticket w JOIN procurement.sourcing_delivery d USING (delivery_id) WHERE d.round_id = $1)
      GROUP BY 1`, [run.round_id])).rows;
    const by = Object.fromEntries(audit.map((r) => [r.resource_type, r.n]));
    assert.ok(by['procurement.settlement_statement'] >= 15, JSON.stringify(by));
    assert.ok(by['procurement.rice_weigh_ticket'] >= 68, JSON.stringify(by));
    void orgs;
  });
});
