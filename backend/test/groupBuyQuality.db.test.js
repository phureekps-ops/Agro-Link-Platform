/*
 * End-to-end: ระยะ 2 ส่วน A — ตรวจรับคุณภาพ + ปรับราคาตามสูตร (grant_group_buy_quality.sql)
 * สเปกพร้อมสูตรปรับราคา → ล็อกกับรอบ → ใบส่งสินค้ารายผู้ซื้อ → ชั่งต้นทาง/ปลายทาง → ตัวอย่างพร้อมเลขซีล
 * → ผลตรวจ → Class A–D → ผู้ขายยอมรับ/ขอเจรจา/ไม่ตอบ (ถือว่ายอมรับ) → วางบิลด้วยยอดหลังตรวจรับ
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
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('ตรวจรับคุณภาพ: ชั่ง ตัวอย่าง ผลตรวจ Class A–D ปรับราคา → วางบิลด้วยยอดหลังตรวจรับ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const jobs = require('../src/lib/groupBuyJobs');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `qa-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `qa-${port}`) },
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
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `Q${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์หัวขบวน');
  const B = await org('Cooperative', 'สหกรณ์ผู้ซื้อ');
  const S = await org('InputSupplier', 'ผู้ขายปุ๋ย');
  const addr = (n) => ({ delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง`, delivery_province: 'ขอนแก่น', contact_name: `ผู้จัดการ ${n}`, contact_phone: '0812345678' });

  let spec;
  await t.test('สเปกพร้อมสูตรปรับราคา: ตรวจค่า · เปิดใช้แล้วแก้ไม่ได้', async () => {
    const body = {
      spec_code: `UREA-QA${tag.toUpperCase()}`, name: 'ปุ๋ยยูเรีย 46-0-0 (ทดสอบตรวจรับ)', category: 'input_product', unit: 'ตัน',
      parameters: [
        { key: 'N', name: 'ไนโตรเจน', unit: '%', min: 46, deduct_percent: 2, reject_deviation: 1.5 },
        { key: 'BIURET', name: 'ไบยูเร็ต', unit: '%', max: 1, deduct_percent: 1 },
        { key: 'MOIST', name: 'ความชื้น', unit: '%', max: 0.5 },
      ],
      price_adjustment: { class_b_max_percent: 1, class_c_max_percent: 3, weight_tolerance_percent: 0.5, seller_response_hours: 24 },
    };
    assert.equal((await call(ADMIN, 'POST', '/admin/product-specs', { ...body, parameters: [{ key: 'N', name: 'x', min: 46, deduct_percent: 120 }] }, 400)).error, 'invalid_deduct_percent');
    assert.equal((await call(ADMIN, 'POST', '/admin/product-specs', { ...body, price_adjustment: { class_b_max_percent: 5, class_c_max_percent: 3 } }, 400)).error, 'invalid_price_adjustment');
    spec = await call(ADMIN, 'POST', '/admin/product-specs', body, 201);
    assert.equal(spec.parameters[0].deduct_percent, 2);
    assert.equal(spec.price_adjustment.class_c_max_percent, 3);
    await call(ADMIN, 'POST', `/admin/product-specs/${spec.spec_id}/activate`, {});
    await assert.rejects(db.query(`UPDATE procurement.product_spec SET price_adjustment = '{}' WHERE spec_id = $1`, [spec.spec_id]), /spec_version_immutable/);
  });

  let nA;
  let nB;
  await t.test('รอบผูกสเปก → ใบส่งสินค้ารายผู้ซื้อ', async () => {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `ยูเรีย ตรวจรับ ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 10, ...addr('A') }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 10, ...addr('B') }, 201);
    const { auction } = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, spec_id: spec.spec_id }, 201);
    await call(S.tok, 'POST', `/procurement/auctions/${auction.auction_id}/bids`, { bid_price: 15000 }, 201);
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [auction.auction_id]);
    const u = `/procurement/group-buys/${gb}/award`;
    await call(A.tok, 'GET', u);
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(A.tok, 'POST', `${u}/confirm`, {});
    const notes = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb);
    nA = notes.find((n) => n.buyer_name.includes('หัวขบวน'));
    nB = notes.find((n) => n.buyer_name.includes('ผู้ซื้อ'));
    assert.ok(nA && nB);
  });

  await t.test('ชั่ง + ตัวอย่างพร้อมเลขซีล: สิทธิ์ตามฝั่ง · เลขซีลซ้ำไม่ได้ · อีกฝ่ายรับทราบ', async () => {
    const w = (tok, id, body, expect = 201) => call(tok, 'POST', `/procurement/delivery-notes/${id}/weighings`, body, expect);
    assert.equal((await w(A.tok, nA.delivery_note_id, { stage: 'origin', net_quantity: 10 }, 403)).error, 'origin_weighing_by_seller');
    assert.equal((await w(S.tok, nA.delivery_note_id, { stage: 'destination', net_quantity: 10 }, 403)).error, 'destination_weighing_by_buyer');
    await w(S.tok, nA.delivery_note_id, { stage: 'origin', net_quantity: 10, ticket_no: 'WB-001', weighbridge: 'เครื่องชั่งโรงงานระยอง' });
    await call(B.tok, 'GET', `/procurement/delivery-notes/${nA.delivery_note_id}/quality`, undefined, 404);
    const sm = await call(S.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/samples`, { stage: 'origin', seal_no: 'SEAL-0001', kept_by: 'buyer', witness_name: 'คนขับรถ' }, 201);
    assert.equal((await call(S.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/samples`, { stage: 'origin', seal_no: 'SEAL-0001' }, 409)).error, 'seal_no_exists');
    assert.equal((await call(S.tok, 'POST', `/procurement/quality-samples/${sm.sample_id}/acknowledge`, {}, 409)).error, 'cannot_acknowledge_own_sample');
    await call(A.tok, 'POST', `/procurement/quality-samples/${sm.sample_id}/acknowledge`, {});
    const view = await call(A.tok, 'GET', `/procurement/delivery-notes/${nA.delivery_note_id}/quality`);
    assert.equal(view.my_side, 'buyer');
    assert.ok(view.samples[0].acknowledged_at);
    assert.equal(view.spec.has_price_rules, true);
    assert.equal(view.settlement, null, 'ยังไม่มีน้ำหนักปลายทาง/ผลตรวจ');
  });

  await t.test('ผลตรวจ Class B → รอผู้ขาย · วางบิลก่อนยอมรับไม่ได้ · ผู้ขายขอเจรจา · ผลแล็บใหม่ Class A → ยอมรับอัตโนมัติ', async () => {
    await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/weighings`, { stage: 'destination', net_quantity: 9.98 }, 201);
    // ผลของผู้ขายเก็บไว้เทียบ ไม่ใช้คำนวณ
    const sr = await call(S.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-results`, { values: { N: 46.3, BIURET: 0.7, MOIST: 0.2 } }, 201);
    assert.equal(sr.settlement, null);
    assert.equal((await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-results`, { values: { X: 1 } }, 400)).error, 'unknown_parameter');
    const br = await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-results`, { values: { N: 45.7, BIURET: 0.8, MOIST: 0.3 } }, 201);
    assert.equal(br.result.quality_class, 'B');
    assert.equal(br.settlement.status, 'awaiting_seller');
    assert.equal(Number(br.settlement.payable_quantity), 10, 'ขาด 0.2% อยู่ในเกณฑ์ 0.5% → จ่ายตามต้นทาง');
    assert.equal(Number(br.settlement.adjusted_unit_price), 14910, 'N ขาด 0.3 × 2% = 0.6%');

    await call(A.tok, 'POST', '/procurement/goods-receipts', { po_id: nA.po_id, received_quantity: 10, accepted_quantity: 10 }, 201);
    assert.equal((await call(S.tok, 'POST', '/procurement/invoices', { po_id: nA.po_id, due_date: day(30) }, 409)).error, 'quality_not_settled');
    assert.equal((await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-decision`, { action: 'accept' }, 403)).error, 'seller_only');
    assert.equal((await call(S.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-decision`, { action: 'dispute' }, 400)).error, 'reason_required');
    const d = await call(S.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-decision`, { action: 'dispute', note: 'ผลของเรา N 46.3% ขอส่งแล็บกลาง' });
    assert.equal(d.status, 'negotiation');
    // ส่งตัวอย่างซีลเดิมไปแล็บกลาง → ผู้ซื้อบันทึกผลแล็บ → Class A
    const sample = (await call(A.tok, 'GET', `/procurement/delivery-notes/${nA.delivery_note_id}/quality`)).samples[0];
    assert.equal((await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-results`, { tested_by: 'lab', values: { N: 46 } }, 400)).error, 'lab_name_required');
    const lab = await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/quality-results`, {
      tested_by: 'lab', lab_name: 'ศูนย์ปฏิบัติการวิเคราะห์ปุ๋ย', sample_id: sample.sample_id, values: { N: 46.1, BIURET: 0.9, MOIST: 0.3 },
      report_url: 'https://lab.example.com/r/1',
    }, 201);
    assert.equal(lab.settlement.status, 'accepted');
    assert.equal(lab.settlement.accepted_how, 'auto');
    const inv = await call(S.tok, 'POST', '/procurement/invoices', { po_id: nA.po_id, due_date: day(30) }, 201);
    assert.equal(Number(inv.amount), 150000);
    // ยอมรับแล้วแก้ไม่ได้
    assert.equal((await call(A.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/weighings`, { stage: 'destination', net_quantity: 9 }, 409)).error, 'quality_settled');
    await assert.rejects(db.query('DELETE FROM procurement.quality_settlement WHERE delivery_note_id = $1', [nA.delivery_note_id]), /quality_settlement_locked/);
  });

  await t.test('ไม่มีการตรวจรับ = วางบิลไม่ได้ · ขาดน้ำหนักเกินเกณฑ์ + Class C → ผู้ขายไม่ตอบในเวลา = ยอมรับ → วางบิลตามยอดหลังหัก', async () => {
    await call(B.tok, 'POST', '/procurement/goods-receipts', { po_id: nB.po_id, received_quantity: 10, accepted_quantity: 10 }, 201);
    assert.equal((await call(S.tok, 'POST', '/procurement/invoices', { po_id: nB.po_id, due_date: day(30) }, 409)).error, 'quality_inspection_required');
    await call(S.tok, 'POST', `/procurement/delivery-notes/${nB.delivery_note_id}/weighings`, { stage: 'origin', net_quantity: 10 }, 201);
    await call(B.tok, 'POST', `/procurement/delivery-notes/${nB.delivery_note_id}/weighings`, { stage: 'destination', net_quantity: 9.8, method: 'count', note: 'นับกระสอบ ขาด 4 กระสอบ' }, 201);
    const r = await call(B.tok, 'POST', `/procurement/delivery-notes/${nB.delivery_note_id}/quality-results`, { values: { N: 45.4, BIURET: 1.5, MOIST: 0.4 } }, 201);
    assert.equal(r.result.quality_class, 'C', '0.6×2 + 0.5×1 = 1.7%');
    assert.equal(Number(r.settlement.payable_quantity), 9.8, 'ขาด 2% เกินเกณฑ์ → จ่ายตามปลายทาง');
    assert.equal(Number(r.settlement.adjusted_unit_price), 14745);
    assert.equal(r.settlement.status, 'awaiting_seller');
    const mine = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.delivery_note_id === nB.delivery_note_id);
    assert.equal(mine.quality_status, 'awaiting_seller');
    assert.equal(mine.quality_class, 'C');
    await db.query(`UPDATE procurement.quality_settlement SET seller_response_due = now() - interval '1 minute' WHERE delivery_note_id = $1`, [nB.delivery_note_id]);
    const out = await jobs.runSweep();
    assert.ok(out.deemed >= 1);
    const v = await call(B.tok, 'GET', `/procurement/delivery-notes/${nB.delivery_note_id}/quality`);
    assert.equal(v.settlement.status, 'accepted');
    assert.equal(v.settlement.accepted_how, 'deemed');
    const inv = await call(S.tok, 'POST', '/procurement/invoices', { po_id: nB.po_id, due_date: day(30) }, 201);
    assert.equal(Number(inv.amount), Math.round(9.8 * 14745 * 100) / 100);
  });
});
