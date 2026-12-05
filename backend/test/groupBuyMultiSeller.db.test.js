/*
 * End-to-end: ผู้ขายหลายราย หลายคลัง + ตัวคำนวณแผนจัดซื้อ (ระยะ 3 ส่วน A, grant_group_buy_multi_seller.sql)
 * แปลงรอบแบบ multi → ผู้ขายเสนอรายคลัง (เฉพาะปลายทางที่ส่งได้) → ปิดตลาด → แผนต้นทุนรวมต่ำสุด (รายเดียวต่อปลายทาง)
 * + เทียบผู้ขายรายเดียวที่ดีที่สุด + ผลประหยัดจากราคาฐาน → ผู้ซื้ออนุมัติ → ผู้ขายที่ปริมาณลดลงยืนยัน → ออกเอกสารรายคู่ผู้ซื้อ-ผู้ขาย
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { comparePlans } = require('../src/lib/groupBuyOptimizer');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ผู้ขายหลายราย หลายคลัง: ข้อเสนอรายคลัง → แผนต้นทุนรวมต่ำสุด → อนุมัติ → ยืนยัน → เอกสารรายคู่', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `ms-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ms-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.end();
  });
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
      [id, type, `${name} ${tag}`, `G${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์หัวขบวน');
  const B = await org('Cooperative', 'สหกรณ์อุดร');
  const C = await org('Cooperative', 'สหกรณ์โคราช');
  const S1 = await org('InputSupplier', 'ผู้ขายสองคลัง');
  const S2 = await org('InputSupplier', 'ผู้ขายอุดร');
  const S3 = await org('InputSupplier', 'ผู้ขายขั้นต่ำสูง');
  const L = await org('Logistics', 'ขนส่ง');
  const addr = (n, prov) => ({ delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง`, delivery_province: prov, contact_name: `ผู้จัดการ ${n}`, contact_phone: '0812345678' });
  async function round(conv, extra = {}) {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `ปุ๋ย 16-16-8 ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 20, baseline_unit_price: 10600, ...addr('A', 'ขอนแก่น'), ...extra }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 15, baseline_unit_price: 10800, ...addr('B', 'อุดรธานี') }, 201);
    await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 10, ...addr('C', 'นครราชสีมา') }, 201);
    const res = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, ...conv }, conv.expect || 201);
    return { gb, conv: res, aid: res.auction && res.auction.auction_id };
  }

  let R; let P;
  await t.test('แปลงเป็นผู้ขายหลายราย: ต้องเป็นประมูลแบบปิด · ราคาฐานผิดรูปแบบถูกปฏิเสธ', async () => {
    const gbx = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `x ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    assert.equal((await call(A.tok, 'POST', `/procurement/group-buys/${gbx}/join`, { requested_qty: 1, baseline_unit_price: -5, ...addr('A', 'ขอนแก่น') }, 400)).error, 'invalid_baseline_unit_price');
    await call(A.tok, 'POST', `/procurement/group-buys/${gbx}/join`, { requested_qty: 1, ...addr('A', 'ขอนแก่น') }, 201);
    assert.equal((await call(ADMIN, 'POST', `/admin/group-buys/${gbx}/convert`, { lead_org_id: A.id, duration_minutes: 60, award_strategy: 'pool' }, 400)).error, 'invalid_award_strategy');
    assert.equal((await call(ADMIN, 'POST', `/admin/group-buys/${gbx}/convert`, { lead_org_id: A.id, duration_minutes: 60, award_strategy: 'multi', bid_visibility: 'live' }, 400)).error, 'multi_seller_requires_sealed');
    R = await round({ award_strategy: 'multi', seller_fee_percent: 1 });
    assert.equal(R.conv.award_strategy, 'multi');
    await assert.rejects(db.query(`UPDATE procurement.group_buy SET award_strategy = 'single' WHERE group_buy_id = $1`, [R.gb]), /award_strategy_locked/);
    const ann = await call(S1.tok, 'GET', `/procurement/group-buy-auctions/${R.aid}`);
    assert.equal(ann.award_strategy, 'multi');
    assert.match(ann.price_terms, /ผู้ขายหลายราย/);
    assert.deepEqual(ann.my_supply_offers, []);
    P = Object.fromEntries(ann.buyers.map((b) => [b.delivery_province, b.participant_id]));
    assert.equal(ann.buyers[0].baseline_unit_price, undefined, 'ผู้ขายไม่เห็นราคาฐานของสหกรณ์');
  });

  const offerBody = (name, prov, cap, prices, extra = {}) => ({
    warehouse_name: name, warehouse_province: prov, capacity_qty: cap,
    lines: Object.entries(prices).map(([k, v]) => ({ participant_id: P[k], delivered_unit_price: v })), ...extra,
  });
  await t.test('ผู้ขายเสนอรายคลัง: ตรวจข้อมูล · หลายคลังต่อราย · แก้/ถอนได้ · ใช้เสนอราคาแบบเดิมไม่ได้', async () => {
    const U = `/procurement/group-buy-auctions/${R.aid}/supply-offers`;
    assert.equal((await call(S1.tok, 'POST', `/procurement/auctions/${R.aid}/bids`, { bid_price: 10000 }, 409)).error, 'multi_seller_round_use_supply_offers');
    assert.equal((await call(S1.tok, 'PUT', U, offerBody('คลัง', 'ขอนแก่น', 0, { ขอนแก่น: 1 }), 400)).error, 'invalid_capacity_qty');
    assert.equal((await call(S1.tok, 'PUT', U, offerBody('คลังขอนแก่น', 'ขอนแก่น', 30, {}), 400)).error, 'destination_prices_required');
    assert.equal((await call(S1.tok, 'PUT', U, offerBody('คลังขอนแก่น', 'ขอนแก่น', 30, { ขอนแก่น: 1 }, { min_qty: 40 }), 400)).error, 'invalid_min_qty');
    assert.equal((await call(S1.tok, 'PUT', U, offerBody('คลังขอนแก่น', 'ขอนแก่น', 30, { ขอนแก่น: 1 }, { product_unit_price: 5 }), 400)).error, 'product_price_only_for_split_pricing');
    assert.equal((await call(S1.tok, 'PUT', U, { ...offerBody('คลังขอนแก่น', 'ขอนแก่น', 30, {}), lines: [{ participant_id: crypto.randomUUID(), delivered_unit_price: 1 }] }, 400)).error, 'invalid_destination_price');
    assert.equal((await call(B.tok, 'PUT', U, offerBody('คลังของสหกรณ์', 'อุดรธานี', 5, { อุดรธานี: 1 }), 403)).error, 'buyer_cannot_offer');
    // S1: คลังขอนแก่น (ส่งได้ 3 ปลายทาง) + คลังโคราช (ส่ง โคราช/อุดร)
    await call(S1.tok, 'PUT', U, offerBody('คลังขอนแก่น', 'ขอนแก่น', 30, { ขอนแก่น: 10000, อุดรธานี: 10300, นครราชสีมา: 10500 }));
    assert.equal((await call(S1.tok, 'PUT', U, offerBody('คลังขอนแก่น', 'ขอนแก่น', 5, { ขอนแก่น: 1 }), 409)).error, 'warehouse_already_offered');
    let mine = (await call(S1.tok, 'PUT', U, offerBody('คลังโคราช', 'นครราชสีมา', 12, { นครราชสีมา: 9990, อุดรธานี: 10700 }))).my_supply_offers;
    assert.equal(mine.length, 2);
    // แก้คลังโคราช: กำลัง 15 ราคาโคราช 9900
    const kr = mine.find((o) => o.warehouse_name === 'คลังโคราช');
    mine = (await call(S1.tok, 'PUT', U, { offer_id: kr.offer_id, ...offerBody('คลังโคราช', 'นครราชสีมา', 15, { นครราชสีมา: 9900, อุดรธานี: 10600 }) })).my_supply_offers;
    assert.equal(Number(mine.find((o) => o.offer_id === kr.offer_id).capacity_qty), 15);
    await call(S2.tok, 'PUT', U, { offer_id: kr.offer_id, ...offerBody('คลังเอ็กซ์', 'อุดรธานี', 1, { อุดรธานี: 1 }) }, 404);
    // S2: คลังอุดร · S3: ขั้นต่ำ 25 ตัน (ได้ไม่ถึง → ถูกตัด)
    await call(S2.tok, 'PUT', U, offerBody('คลังอุดร', 'อุดรธานี', 20, { ขอนแก่น: 10100, อุดรธานี: 10000, นครราชสีมา: 10400 }));
    const s3 = (await call(S3.tok, 'PUT', U, offerBody('คลังกลาง', 'ขอนแก่น', 40, { ขอนแก่น: 9950, อุดรธานี: 10250, นครราชสีมา: 10300 }, { min_qty: 25 }))).my_supply_offers;
    const tmp = (await call(S3.tok, 'PUT', U, offerBody('คลังชั่วคราว', 'ขอนแก่น', 5, { ขอนแก่น: 9000 }))).my_supply_offers.find((o) => o.warehouse_name === 'คลังชั่วคราว');
    assert.equal((await call(S3.tok, 'POST', `${U}/${tmp.offer_id}/withdraw`, {})).my_supply_offers.length, 1);
    assert.equal(s3.length, 1);
    // ผู้ขายแต่ละรายเห็นเฉพาะข้อเสนอของตน
    assert.equal((await call(S2.tok, 'GET', `/procurement/group-buy-auctions/${R.aid}`)).my_supply_offers.length, 1);
    assert.equal((await call(B.tok, 'GET', `/procurement/group-buy-auctions/${R.aid}`)).my_supply_offers, undefined);
    // ผู้ขนส่งเสนอค่าขนส่ง → S1 เลือกไว้ = ผู้ขนส่งที่ตกลงไว้ของ S1
    const ann = await call(L.tok, 'GET', `/procurement/group-buy-auctions/${R.aid}`);
    const to = await call(L.tok, 'PUT', `/procurement/transport/announcements/${R.aid}/offer`, {
      origin_province: 'ขอนแก่น', prices: ann.buyers.map((b) => ({ participant_id: b.participant_id, price: 3000 })),
    });
    await call(S1.tok, 'POST', `/procurement/group-buy-auctions/${R.aid}/transport-selection`, { offer_id: to.offer_id });
  });

  let aw;
  await t.test('ปิดตลาด → แผนต้นทุนรวมต่ำสุด (ตรงกับตัวคำนวณ) · เทียบผู้ขายรายเดียว · ผลประหยัด · การมองเห็นตามบทบาท', async () => {
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [R.aid]);
    aw = await call(A.tok, 'GET', `/procurement/group-buys/${R.gb}/award`);
    assert.equal(aw.strategy, 'multi');
    assert.equal(aw.status, 'pending_approval');
    // คำนวณซ้ำจากข้อเสนอในฐานข้อมูล
    const offers = (await db.query(
      `SELECT so.offer_id, so.seller_org_id, so.capacity_qty, so.min_qty, json_object_agg(l.participant_id, l.delivered_unit_price) AS cost
         FROM procurement.group_buy_supply_offer so JOIN procurement.group_buy_supply_offer_line l ON l.offer_id = so.offer_id
        WHERE so.auction_id = $1 AND so.status = 'active' GROUP BY so.offer_id`, [R.aid],
    )).rows;
    const expect = comparePlans({
      destinations: [{ id: P['ขอนแก่น'], qty: 20 }, { id: P['อุดรธานี'], qty: 15 }, { id: P['นครราชสีมา'], qty: 10 }],
      offers: offers.map((o) => ({ id: o.offer_id, sellerId: o.seller_org_id, capacity: Number(o.capacity_qty), minQty: Number(o.min_qty || 0), cost: o.cost })),
      baselines: { [P['ขอนแก่น']]: 10600, [P['อุดรธานี']]: 10800 },
    });
    assert.equal(aw.plan.total_cost, expect.plan.totalCost);
    // คลังโคราช (9,900) → โคราช · คลังอุดร (10,000) → อุดร · คลังขอนแก่น (10,000) → ขอนแก่น · S3 ได้ไม่ถึงขั้นต่ำ → ตัด
    const who = Object.fromEntries(aw.lines.map((l) => [l.delivery_province, [l.line_seller_org_id, l.warehouse_name, Number(l.delivered_unit_price)]]));
    assert.deepEqual(who, {
      ขอนแก่น: [S1.id, 'คลังขอนแก่น', 10000], อุดรธานี: [S2.id, 'คลังอุดร', 10000], นครราชสีมา: [S1.id, 'คลังโคราช', 9900],
    });
    assert.equal(aw.plan.total_cost, 20 * 10000 + 15 * 10000 + 10 * 9900);
    assert.deepEqual(aw.plan.excluded_offers.map((e) => [e.warehouse_name, e.reason]), [['คลังกลาง', 'below_min_qty']]);
    assert.equal(aw.plan.alternatives.best_single_seller.seller_org_id, S1.id);
    assert.ok(aw.plan.alternatives.best_single_seller.extra_cost > 0);
    assert.deepEqual(aw.plan.baseline, { covered_qty: 35, baseline_cost: 20 * 10600 + 15 * 10800, plan_cost: 350000, savings: 374000 - 350000, savings_percent: 6.42 });
    assert.equal(aw.plan.avg_landed_price, Math.round((449000 / 45) * 100) / 100);
    assert.deepEqual(aw.sellers.map((s) => [s.seller_org_id, Number(s.allocated_qty)]).sort(), [[S1.id, 30], [S2.id, 15]].sort());
    assert.equal(aw.sellers.find((s) => s.seller_org_id === S1.id).committed_carrier_name.includes('ขนส่ง'), true);
    // ผู้ขาย: เห็นเฉพาะส่วนของตน ไม่เห็นแผน · ผู้ซื้อ: เห็นเฉพาะของตน + ราคาเฉลี่ย
    const s2v = await call(S2.tok, 'GET', `/procurement/group-buys/${R.gb}/award`);
    assert.deepEqual([s2v.plan, s2v.lines.length, s2v.lines[0].delivery_province, s2v.is_seller], [null, 1, 'อุดรธานี', true]);
    assert.equal(s2v.seller_fee_percent, 1);
    const cv = await call(C.tok, 'GET', `/procurement/group-buys/${R.gb}/award`);
    assert.deepEqual([cv.lines.length, cv.plan.alternatives, cv.plan.avg_landed_price], [1, undefined, aw.plan.avg_landed_price]);
    assert.equal(cv.seller_fee_percent, undefined);
    await call(S3.tok, 'GET', `/procurement/group-buys/${R.gb}/award`, undefined, 404);
    assert.ok((await call(S2.tok, 'GET', '/procurement/group-buy-awards/mine')).some((x) => x.group_buy_id === R.gb));
  });

  await t.test('ผู้ซื้อไม่อนุมัติ → ผู้ขายที่ปริมาณลดลงต้องยืนยัน · ผู้ขายที่ครบยอมรับอัตโนมัติ → ยืนยันแผน → เอกสารรายคู่', async () => {
    const u = `/procurement/group-buys/${R.gb}/award`;
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(C.tok, 'POST', `${u}/decision`, { decision: 'decline', note: 'งบไม่พอ' });
    let st = await call(A.tok, 'GET', u);
    assert.equal(st.status, 'seller_reconfirm');
    const byS = Object.fromEntries(st.sellers.map((s) => [s.seller_org_id, [s.status, Number(s.approved_qty)]]));
    assert.deepEqual(byS, { [S1.id]: ['pending', 20], [S2.id]: ['accepted', 15] });
    assert.equal((await call(A.tok, 'POST', `${u}/confirm`, {}, 409)).error, 'cannot_confirm_award');
    assert.equal((await call(S2.tok, 'POST', `${u}/seller-decision`, { accept: true }, 409)).error, 'cannot_decide_award', 'ผู้ขายที่ไม่ต้องยืนยัน');
    st = await call(S1.tok, 'POST', `${u}/seller-decision`, { accept: true, note: 'ยังขายได้' });
    assert.equal(st.status, 'ready');
    const done = await call(A.tok, 'POST', `${u}/confirm`, {});
    assert.equal(done.delivery_notes, 2);
    const dns = (await db.query(
      `SELECT dn.participant_id, dn.seller_org_id, dn.unit_price, dn.amount, dn.transport_price, po.total_amount,
              (SELECT array_agg(cp.party_id ORDER BY cp.party_role) FROM contract.contract_party cp WHERE cp.contract_id = dn.contract_id) AS parties
         FROM procurement.group_buy_delivery_note dn JOIN procurement.purchase_order po ON po.po_id = dn.po_id
        WHERE dn.group_buy_id = $1`, [R.gb],
    )).rows;
    const dA = dns.find((d) => d.participant_id === P['ขอนแก่น']);
    const dB = dns.find((d) => d.participant_id === P['อุดรธานี']);
    assert.deepEqual([dA.seller_org_id, Number(dA.unit_price), Number(dA.total_amount), Number(dA.transport_price)], [S1.id, 10000, 200000, 3000]);
    assert.deepEqual([dB.seller_org_id, Number(dB.unit_price), dB.transport_price], [S2.id, 10000, null], 'S2 ไม่ได้เลือกผู้ขนส่ง');
    assert.ok(dA.parties.includes(A.id) && dA.parties.includes(S1.id));
    // ผู้ขายแต่ละรายเรียกใช้ผู้ขนส่งของตน (เงื่อนไข 80% นับเฉพาะใบของตน)
    const nA = (await call(S1.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.group_buy_id === R.gb);
    assert.equal(nA.committed_carrier_name.includes('ขนส่ง'), true);
    await call(S1.tok, 'POST', `/procurement/group-buys/${R.gb}/transport-booking`, { delivery_note_ids: [nA.delivery_note_id] }, 201);
    const nB = (await call(S2.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.group_buy_id === R.gb);
    assert.equal(nB.committed_offer_id, null);
    await call(S2.tok, 'POST', `/procurement/delivery-notes/${nB.delivery_note_id}/dispatch`, { transport_note: 'รถของบริษัท' });
    // รายการรอบของสหกรณ์ไม่ซ้ำแถว
    const mineA = (await call(A.tok, 'GET', '/procurement/group-buys/mine')).filter((g) => g.group_buy_id === R.gb);
    assert.equal(mineA.length, 1);
    assert.equal(Number(mineA[0].my_baseline_unit_price), 10600);
  });

  await t.test('ปลายทางที่ไม่มีคลังใดรับได้ครบ → แบ่งหลายผู้ขาย (ใบส่งสินค้าแยกรายผู้ขาย) · Mode A ราคาสินค้าของคลัง + ค่าขนส่ง', async () => {
    const M = await round({ award_strategy: 'multi', pricing_mode: 'split' });
    const ann = await call(S1.tok, 'GET', `/procurement/group-buy-auctions/${M.aid}`);
    const Q = Object.fromEntries(ann.buyers.map((b) => [b.delivery_province, b.participant_id]));
    const U = `/procurement/group-buy-auctions/${M.aid}/supply-offers`;
    const tl = (prices) => Object.entries(prices).map(([k, v]) => ({ participant_id: Q[k], transport_unit_price: v }));
    assert.equal((await call(S1.tok, 'PUT', U, { warehouse_name: 'คลังก', warehouse_province: 'ขอนแก่น', capacity_qty: 5, lines: tl({ ขอนแก่น: 0 }) }, 400)).error, 'invalid_product_unit_price');
    // ขอนแก่น 20 ตัน: ไม่มีคลังใดรับได้ครบ → แบ่ง S1 (12) + S2 (8+)
    await call(S1.tok, 'PUT', U, { warehouse_name: 'คลังก', warehouse_province: 'ขอนแก่น', capacity_qty: 12, product_unit_price: 9500, lines: tl({ ขอนแก่น: 200 }) });
    await call(S2.tok, 'PUT', U, { warehouse_name: 'คลังข', warehouse_province: 'อุดรธานี', capacity_qty: 18, product_unit_price: 9600, lines: tl({ ขอนแก่น: 300 }) });
    await call(S2.tok, 'PUT', U, { warehouse_name: 'คลังค', warehouse_province: 'อุดรธานี', capacity_qty: 30, product_unit_price: 9600, lines: tl({ อุดรธานี: 150, นครราชสีมา: 400 }) });
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [M.aid]);
    const a2 = await call(A.tok, 'GET', `/procurement/group-buys/${M.gb}/award`);
    const kk = a2.lines.filter((l) => l.delivery_province === 'ขอนแก่น');
    assert.deepEqual(kk.map((l) => [l.line_seller_org_id, Number(l.quantity), l.split]).sort(), [[S1.id, 12, true], [S2.id, 8, true]].sort());
    assert.equal(a2.plan.split_destinations, 1);
    const k1 = kk.find((l) => l.line_seller_org_id === S1.id);
    assert.deepEqual([Number(k1.product_unit_price), Number(k1.transport_unit_price), Number(k1.amount)], [9500, 200, 12 * 9700]);
    assert.equal(a2.plan.avg_product_price, Math.round(((12 * 9500 + 33 * 9600) / 45) * 100) / 100);
    const myA = await call(A.tok, 'GET', `/procurement/group-buys/${M.gb}/award`);
    assert.equal(myA.my_lines.length, 2, 'ผู้ซื้อเห็นทั้งสองบรรทัดของตน');
    const u = `/procurement/group-buys/${M.gb}/award`;
    for (const o of [A, B, C]) await call(o.tok, 'POST', `${u}/decision`, { decision: 'approve' }); // eslint-disable-line no-await-in-loop
    assert.equal((await call(A.tok, 'POST', `${u}/confirm`, {})).delivery_notes, 4);
    const notes = (await db.query(
      `SELECT seller_org_id, quantity, unit_price, amount, transport_charge, pricing_mode FROM procurement.group_buy_delivery_note
        WHERE group_buy_id = $1 AND participant_id = $2 ORDER BY quantity DESC`, [M.gb, Q['ขอนแก่น']],
    )).rows;
    assert.deepEqual(notes.map((n) => [n.seller_org_id, Number(n.quantity), Number(n.unit_price), Number(n.transport_charge), n.pricing_mode]),
      [[S1.id, 12, 9500, 2400, 'split'], [S2.id, 8, 9600, 2400, 'split']]);
    const mineA = (await call(A.tok, 'GET', '/procurement/group-buys/mine')).filter((g) => g.group_buy_id === M.gb);
    assert.equal(mineA.length, 1, 'ใบส่งสินค้า 2 ใบไม่ทำให้รายการซ้ำ');
  });

  await t.test('ผู้ขายไม่ยืนยันส่วนที่เหลือ → บรรทัดของผู้ขายนั้นตกไป · ผู้ขายรายอื่นยังออกเอกสารได้', async () => {
    const N = await round({ award_strategy: 'multi' });
    const ann = await call(S1.tok, 'GET', `/procurement/group-buy-auctions/${N.aid}`);
    const Q = Object.fromEntries(ann.buyers.map((b) => [b.delivery_province, b.participant_id]));
    const U = `/procurement/group-buy-auctions/${N.aid}/supply-offers`;
    const lines = (prices) => Object.entries(prices).map(([k, v]) => ({ participant_id: Q[k], delivered_unit_price: v }));
    await call(S1.tok, 'PUT', U, { warehouse_name: 'คลังหนึ่ง', warehouse_province: 'ขอนแก่น', capacity_qty: 30, lines: lines({ ขอนแก่น: 10000, นครราชสีมา: 10000 }) });
    await call(S2.tok, 'PUT', U, { warehouse_name: 'คลังสอง', warehouse_province: 'อุดรธานี', capacity_qty: 15, lines: lines({ อุดรธานี: 10000 }) });
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [N.aid]);
    const u = `/procurement/group-buys/${N.gb}/award`;
    await call(A.tok, 'GET', u);
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(C.tok, 'POST', `${u}/decision`, { decision: 'decline', note: 'ไม่ต้องการแล้ว' });
    await call(S2.tok, 'POST', `${u}/seller-decision`, { accept: false }, 409);
    const st = await call(S1.tok, 'POST', `${u}/seller-decision`, { accept: false, note: 'ปริมาณไม่คุ้มขนส่ง' });
    assert.equal(st.status, 'ready');
    const lead = await call(A.tok, 'GET', u);
    assert.equal(lead.lines.find((l) => l.delivery_province === 'ขอนแก่น').decision, 'seller_declined');
    assert.equal(lead.sellers.find((s) => s.seller_org_id === S1.id).status, 'declined');
    assert.equal((await call(A.tok, 'POST', `${u}/confirm`, {})).delivery_notes, 1);
    const dn = (await db.query('SELECT seller_org_id, buyer_org_id FROM procurement.group_buy_delivery_note WHERE group_buy_id = $1', [N.gb])).rows;
    assert.deepEqual(dn, [{ seller_org_id: S2.id, buyer_org_id: B.id }]);
  });
});
