/*
 * End-to-end: แพ็กเกจพอร์ทัลสหกรณ์ T3 (grant_coop_fees_t3.sql) — real HTTP API + real PostgreSQL
 * สหกรณ์ขายข้าวสาร/ข้าวเปลือก → ใบแจ้งหนี้ชำระครบ → ค่าธรรมเนียมตามแพ็กเกจ (ฟรี/Pro/Max ทีมงานตั้ง) → แจ้งโอน → ทีมงานยืนยัน/ยกเว้น ·
 * ผู้ขายที่ไม่ใช่สหกรณ์ไม่มีค่าธรรมเนียม · คาร์บอน: อัตราส่วนแบ่งทีมงานตั้ง · จับคู่ได้เฉพาะสหกรณ์ Max · บันทึกอัตราที่ใช้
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

test('แพ็กเกจสหกรณ์ T3: ค่าธรรมเนียมการขายข้าวตามแพ็กเกจ · ส่วนแบ่งรายได้คาร์บอน (Max) ที่ทีมงานตั้ง', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `t3-${crypto.randomBytes(8).toString('hex')}`;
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
  const B = await org('Buyer', 'ผู้ซื้อข้าวสาร');
  const C = await org('Cooperative', 'สหกรณ์ผู้ขายข้าว');
  const M = await org('Mill', 'โรงสีผู้ขาย');
  const old = (await db.query('SELECT rice_sale_fee_percent, sale_fee_due_days, carbon_share_percent FROM saas.plan_setting WHERE id = 1')).rows[0];
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'คลังผู้ซื้อ', address: '1 ถ.พระราม 2 แขวงแสมดำ เขตบางขุนเทียน', province: 'กรุงเทพมหานคร', contact_name: 'คุณคลัง', contact_phone: '0812223333', max_vehicle: 'trailer' }, 201);
  /** ขายข้าว 1 รอบ: ประกาศ → เสนอ (ราคาส่งถึง) → จัดสรร → ส่งมอบ → ใบแจ้งหนี้ → ผู้ซื้อจ่าย → ผู้ขายยืนยันรับเงิน */
  async function sell(S, type, form, qty, price) {
    const lot = await call(S.tok, 'POST', '/ricetrade/lots', {
      product_form: form, rice_type: 'hom_mali', warehouse_name: 'คลังผู้ขาย', warehouse_address: '10 หมู่ 2 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: qty * 2,
    }, 201);
    const roundId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'domestic', product_form: form, rice_type: 'hom_mali', product_description: 'ข้าวหอมมะลิ', quantity: qty,
      delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, supplier_types: [type], allocation_method: 'landed_cost',
    }, 201)).round_id;
    await call(S.tok, 'PUT', `/ricetrade/rounds/${roundId}/offer`, { price_basis: 'delivered', unit_price: price, max_qty: qty, origin_address: '10 หมู่ 2 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด', lot_id: lot.lot_id });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [roundId]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    await call(B.tok, 'POST', `/ricetrade/rounds/${roundId}/allocation/confirm`);
    const alloc = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === roundId);
    await call(S.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
    const dl = await call(S.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: qty }, 201);
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true, received_by: 'คุณคลัง' });
    const inv = await call(S.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15), pay_to_account: 'ธ.กรุงไทย 111-2-33333-4 บัญชีผู้ขาย' }, 201);
    const p = await call(B.tok, 'POST', `/ricetrade/invoices/${inv.invoice_id}/payments`, { amount: Number(inv.net_amount), paid_on: day(0), ref: `TRF-${tag}` }, 201);
    assert.equal((await call(S.tok, 'POST', `/ricetrade/payments/${p.payment_id}/acknowledge`, { received: true })).invoice_status, 'paid');
    return inv;
  }
  const fees = async (o, inv) => (await db.query('SELECT * FROM procurement.coop_sale_fee_charge WHERE invoice_id = $1', [inv.invoice_id])).rows[0];

  try {
    await t.test('ทีมงานตั้งอัตราแยกแพ็กเกจ · ตรวจค่า · สหกรณ์เห็นอัตราของตน', async () => {
      await call(ADMIN, 'PUT', '/admin/coop-fees/settings', { rice_sale_fee_percent: { free: 25, pro: 1, max: 0.5 }, sale_fee_due_days: 15, carbon_share_percent: 12 }, 400);
      await call(ADMIN, 'PUT', '/admin/coop-fees/settings', { rice_sale_fee_percent: { free: 2, pro: 1, max: 0.5 }, sale_fee_due_days: 15, carbon_share_percent: 60 }, 400);
      await call(C.tok, 'PUT', '/admin/coop-fees/settings', { rice_sale_fee_percent: { free: 2, pro: 1, max: 0.5 }, sale_fee_due_days: 15, carbon_share_percent: 12 }, 403);
      const s = await call(ADMIN, 'PUT', '/admin/coop-fees/settings', { rice_sale_fee_percent: { free: 2, pro: 1, max: 0.5 }, sale_fee_due_days: 10, carbon_share_percent: 12 });
      assert.deepEqual([s.rice_sale_fee_percent, s.sale_fee_due_days, s.carbon_share_percent], [{ free: 2, pro: 1, max: 0.5 }, 10, 12]);
      await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'free', note: 'T3 test' });
      const f = await call(C.tok, 'GET', '/coop-fees');
      assert.deepEqual([f.tier, f.my_rate, f.carbon_share_percent, f.carbon_access], ['free', 2, 12, 'none']);
      const plan = await call(C.tok, 'GET', '/coop-plan');
      assert.deepEqual(plan.pricing.rice_sale_fee_percent, { free: 2, pro: 1, max: 0.5 });
      await call(B.tok, 'GET', '/coop-fees', undefined, 404);
    });

    let ch1;
    await t.test('สหกรณ์แพ็กเกจฟรีขายข้าวสาร → ใบแจ้งหนี้ชำระครบ → ค่าธรรมเนียม 2%', async () => {
      const inv = await sell(C, 'Cooperative', 'milled', 40, 15000);
      ch1 = await fees(C, inv);
      assert.deepEqual([ch1.tier, Number(ch1.base_amount), Number(ch1.fee_percent), Number(ch1.fee_amount), ch1.status], ['free', 600000, 2, 12000, 'due']);
      assert.match(ch1.charge_no, /^AGL-RSF-\d{4}-\d{6}$/);
      const f = await call(C.tok, 'GET', '/coop-fees');
      const x = f.charges.find((c) => c.charge_id === ch1.charge_id);
      assert.deepEqual([x.invoice_no, x.product_form, x.due_date], [inv.invoice_no, 'milled', day(10)]);
      assert.ok(f.outstanding >= 12000);
    });

    await t.test('อัปเกรด Max → ขายข้าวเปลือก 0.5% · ผู้ขายที่ไม่ใช่สหกรณ์ไม่มีค่าธรรมเนียม', async () => {
      await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'max', months: 12, note: 'T3 test max' });
      const inv = await sell(C, 'Cooperative', 'paddy', 20, 9000);
      const ch = await fees(C, inv);
      assert.deepEqual([ch.tier, Number(ch.fee_percent), Number(ch.fee_amount)], ['max', 0.5, 900]);
      const inv2 = await sell(M, 'Mill', 'milled', 10, 15000);
      assert.equal(await fees(M, inv2), undefined);
    });

    await t.test('สหกรณ์แจ้งโอน → ทีมงานไม่พบยอด/ยืนยัน · ยกเว้น', async () => {
      await call(C.tok, 'POST', `/coop-fees/charges/${ch1.charge_id}/report`, { paid_on: day(1), bank_ref: 'KB1' }, 400);
      await call(M.tok, 'POST', `/coop-fees/charges/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB1' }, 404);
      await call(C.tok, 'POST', `/coop-fees/charges/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB-001' });
      await call(C.tok, 'POST', `/coop-fees/charges/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB-001' }, 409);
      const q = await call(ADMIN, 'GET', '/admin/coop-fees/charges?status=reported');
      assert.ok(q.some((x) => x.charge_id === ch1.charge_id && x.coop_name && x.buyer_name));
      await call(ADMIN, 'POST', `/admin/coop-fees/charges/${ch1.charge_id}/reject`, {}, 400);
      await call(ADMIN, 'POST', `/admin/coop-fees/charges/${ch1.charge_id}/reject`, { note: 'ไม่พบยอด' });
      await call(C.tok, 'POST', `/coop-fees/charges/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB-002' });
      assert.equal((await call(ADMIN, 'POST', `/admin/coop-fees/charges/${ch1.charge_id}/confirm`, {})).status, 'paid');
      await call(ADMIN, 'POST', `/admin/coop-fees/charges/${ch1.charge_id}/waive`, { note: 'x' }, 409);
      const due = (await call(C.tok, 'GET', '/coop-fees')).charges.find((x) => x.status === 'due');
      assert.equal((await call(ADMIN, 'POST', `/admin/coop-fees/charges/${due.charge_id}/waive`, { note: 'ช่วงนำร่อง' })).status, 'waived');
      assert.equal((await call(C.tok, 'GET', '/coop-fees')).outstanding, 0);
    });

    await t.test('คาร์บอน: อัตราส่วนแบ่งทีมงานตั้ง (สหกรณ์กรอกเองไม่ได้) · จับคู่ได้เฉพาะสหกรณ์ Max · บันทึกอัตราที่ใช้', async () => {
      const pr = (await call(C.tok, 'POST', '/coop-carbon/projects', { project_name: `คาร์บอน AWD ${tag}`, farmer_pool_pct: 80, platform_fee_pct: 1 }, 201)).project;
      assert.equal(Number(pr.platform_fee_pct), 12);
      await call(C.tok, 'POST', `/coop-carbon/projects/${pr.project_id}/update`, { platform_fee_pct: 0 }, 400);
      const s = await call(ADMIN, 'PUT', '/admin/coop-fees/settings', { rice_sale_fee_percent: { free: 2, pro: 1, max: 0.5 }, sale_fee_due_days: 10, carbon_share_percent: 15 });
      assert.ok(s.carbon_projects_synced >= 1);
      assert.equal(Number((await db.query('SELECT platform_fee_pct FROM carbon.carbon_project WHERE project_id = $1', [pr.project_id])).rows[0].platform_fee_pct), 15);
      // สมาชิกในโครงการ (เครดิต 10 tCO2e) → ลงขาย → ผู้ซื้อสั่ง
      const farmerId = crypto.randomUUID();
      await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code) VALUES ($1,$2,$3,$4,'TH-40',50,'active',$5)`,
        [farmerId, crypto.randomBytes(16).toString('hex'), `สมาชิกคาร์บอน ${tag}`, `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
      const unitId = (await db.query(`INSERT INTO registry.production_unit (owner_farmer_id, unit_type, gps_boundary, area_rai, commodity_code, season_id)
        VALUES ($1,'Plot', ST_GeomFromText('POLYGON((102.1 14.9,102.101 14.9,102.101 14.901,102.1 14.901,102.1 14.9))',4326), 10, 'RICE_PADDY', '2026/27') RETURNING unit_id`, [farmerId])).rows[0].unit_id;
      const cycleId = (await db.query(`INSERT INTO production.crop_cycle (unit_id, commodity_code, planned_start_date) VALUES ($1, 'RICE_PADDY', $2) RETURNING cycle_id`, [unitId, day(-90)])).rows[0].cycle_id;
      const cfg = (await db.query('SELECT config_id FROM carbon.awd_config LIMIT 1')).rows[0].config_id;
      const asmt = (await db.query(`INSERT INTO carbon.awd_cycle_assessment (cycle_id, unit_id, farmer_id, area_rai, config_id, methodology_ref, emission_factor_tco2e_per_rai, min_dry_events_required, status, is_eligible, estimated_credit_tco2e)
        VALUES ($1,$2,$3,10,$4,'T-VER_AWD_RICE_v1_estimate',1,1,'verified',true,10) RETURNING assessment_id`, [cycleId, unitId, farmerId, cfg])).rows[0].assessment_id;
      await db.query(`INSERT INTO carbon.project_cycle_member (project_id, assessment_id, farmer_id, allocated_credit_tco2e, added_by_subject_id) VALUES ($1,$2,$3,10,$4)`, [pr.project_id, asmt, farmerId, C.id]);
      await db.query(`UPDATE carbon.carbon_project SET status = 'registered' WHERE project_id = $1`, [pr.project_id]);
      const listing = (await db.query(`INSERT INTO carbon.marketplace_listing (project_id, org_id, listed_credit_tco2e, asking_price_per_tco2e, created_by_subject_id) VALUES ($1,$2,10,500,$2) RETURNING listing_id`, [pr.project_id, C.id])).rows[0].listing_id;
      const order = () => db.query(`INSERT INTO carbon.marketplace_order (buyer_org_id, requested_credit_tco2e, offered_price_per_tco2e) VALUES ($1,10,500) RETURNING order_id`, [B.id]).then((r) => r.rows[0].order_id);
      const o1 = await order();
      const match = { order_id: o1, listing_id: listing, matched_credit_tco2e: 10, matched_price_per_tco2e: 500, project_cost_baht: 0 };
      // สหกรณ์ลดเป็น Pro → จับคู่ไม่ได้
      await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'pro', months: 1, note: 'T3 test pro' });
      assert.equal((await call(ADMIN, 'POST', '/admin/carbon/marketplace/match', match, 409)).error, 'coop_plan_not_max');
      await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'max', months: 12, note: 'T3 test max2' });
      const r = await call(ADMIN, 'POST', '/admin/carbon/marketplace/match', match, 201);
      assert.deepEqual([r.gross_revenue, r.platform_fee_pct, r.platform_fee, r.net_revenue], [5000, 15, 750, 4250]);
      assert.equal(Number((await db.query('SELECT platform_fee_pct FROM carbon.marketplace_order WHERE order_id = $1', [o1])).rows[0].platform_fee_pct), 15);
    });
  } finally {
    await db.query('UPDATE saas.plan_setting SET rice_sale_fee_percent = $1, sale_fee_due_days = $2, carbon_share_percent = $3 WHERE id = 1',
      [JSON.stringify(old.rice_sale_fee_percent), old.sale_fee_due_days, old.carbon_share_percent]);
  }
});
