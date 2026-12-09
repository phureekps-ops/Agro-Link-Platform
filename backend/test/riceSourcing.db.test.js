/*
 * End-to-end: หยงดิจิทัล H1–H2 — real HTTP API + real PostgreSQL (grant_rice_sourcing.sql)
 * หยง (สมาชิก) เปิดรอบ → ผู้ส่งออกตอบรับ + จุดรับข้าว → โรงสีเสนอราคาหน้าโรงสี/ส่งถึง → ผู้ขนส่งเสนอค่าขนส่งต่อต้นทาง
 * → ปิดตามเวลา → ผลจัดสรรตามต้นทุนถึงโกดัง → ผู้ส่งออกปรับ/ยืนยัน → โรงสียืนยัน/ปฏิเสธ (เลื่อนรายถัดไป)/หมดเวลา
 * → สัญญา + ใบสั่งซื้อรายโรงสี · ผู้ส่งออกไม่เห็นค่านายหน้า · ราคาโรงสีปิดจนปิดรับ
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

test('หยงดิจิทัล: รอบจัดหาข้าวสารหลายโรงสี → ผู้ส่งออก', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const RS = require('../src/lib/riceSourcing');
  // eslint-disable-next-line global-require
  const { pool, withSessionContext } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `rs-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `rs-${port}`) },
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
  async function org(type, name, kyb = 'Verified') {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, $5, 'TH-40')`,
      [id, type, `${name} ${tag}`, `R${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), kyb],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, kyb === 'Verified' ? 'Verified' : 'Pending']);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
    }
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const K = await org('RiceBroker', 'หยงทดสอบ');
  const X = await org('Buyer', 'ผู้ส่งออกทดสอบ');
  const X2 = await org('Buyer', 'ผู้ส่งออกยังไม่ผ่าน', 'Pending');
  const M = { ก: await org('Mill', 'โรงสี ก'), ข: await org('Mill', 'โรงสี ข'), ค: await org('Mill', 'โรงสี ค'), ง: await org('Mill', 'โรงสี ง') };
  const L = await org('Logistics', 'ขนส่งข้าว');

  const roundBody = {
    exporter_org_id: X.id, product_description: 'ข้าวขาว 5% สำหรับส่งออก', quantity: 2000, delivery_from: day(10), delivery_to: day(30),
    vessel_note: 'ปิดรับตู้ท่าเรือแหลมฉบัง', packaging: 'กระสอบ PP 50 กก.', payment_terms: 'ชำระภายใน 7 วันหลังรับของ',
    deduction_terms: 'ข้าวหักเกินเกณฑ์ หักตามตกลง', commission_type: 'per_ton', commission_value: 50, min_lot: 100,
    duration_minutes: 60, mill_confirm_hours: 24,
  };
  let roundId;

  await t.test('สมาชิกภาพหยง: ยังไม่ชำระ = เปิดรอบไม่ได้ · ทีมงานบันทึกค่าสมาชิกแล้วเปิดได้', async () => {
    const me = await call(K.tok, 'GET', '/ricetrade/me');
    assert.equal(me.roles.broker, true);
    assert.equal(me.roles.exporter, false);
    assert.equal((await call(K.tok, 'POST', '/ricetrade/rounds', roundBody, 403)).error, 'broker_membership_inactive');
    await call(X.tok, 'POST', '/ricetrade/rounds', roundBody, 403);
    const brokers = await call(ADMIN, 'GET', '/admin/rice-brokers');
    assert.ok(brokers.some((b) => b.org_id === K.id && b.membership_status === null));
    await call(ADMIN, 'PUT', `/admin/rice-brokers/${K.id}/membership`, { monthly_fee: 3000, paid_until: day(-1) });
    assert.equal((await call(K.tok, 'POST', '/ricetrade/rounds', roundBody, 403)).error, 'broker_membership_inactive', 'หมดอายุแล้ว');
    await call(ADMIN, 'PUT', `/admin/rice-brokers/${K.id}/membership`, { monthly_fee: 3000, paid_until: day(30), note: 'โอนแล้ว' });
    assert.equal((await call(K.tok, 'GET', '/ricetrade/me')).membership.active, true);
    // ค้นด้วยชื่อ + tag ของรอบทดสอบ (ผลค้นหาจำกัด 30 รายการ — ฐานข้อมูลทดสอบสะสมชื่อ "ผู้ส่งออก…" ไว้มาก)
    assert.ok((await call(K.tok, 'GET', `/ricetrade/exporters?q=${encodeURIComponent(`ผู้ส่งออกทดสอบ ${tag}`)}`)).some((e) => e.org_id === X.id));
    assert.equal((await call(K.tok, 'POST', '/ricetrade/rounds', { ...roundBody, exporter_org_id: X2.id }, 400)).error, 'exporter_not_verified');
    assert.equal((await call(K.tok, 'POST', '/ricetrade/rounds', { ...roundBody, delivery_from: day(-1) }, 400)).error, 'invalid_delivery_window');
    // หยงเปิดรอบต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql) — เลือกว่าง = ไม่ได้
    assert.equal((await call(K.tok, 'POST', '/ricetrade/rounds', { ...roundBody, market_standard_ids: [] }, 400)).error, 'market_standard_required');
    const r = await call(K.tok, 'POST', '/ricetrade/rounds', roundBody, 201);
    assert.ok(r.market_request_id, 'มาตรฐานสินค้าข้าวแนบให้อัตโนมัติ');
    const kt = await call(K.tok, 'GET', `/market-terms/${r.market_request_id}`);
    assert.ok(kt.standards.some((x) => /มาตรฐานสินค้าข้าว/.test(x.code)));
    assert.equal((await call(X.tok, 'GET', `/market-terms/${r.market_request_id}`)).role, 'buyer', 'ผู้ส่งออกเห็นแบบผู้ซื้อ');
    assert.match(r.round_no, /^RS-\d{8}-/);
    assert.equal(r.status, 'pending_exporter');
    roundId = r.round_id;
  });

  await t.test('ผู้ส่งออกตอบรับ + เลือกจุดรับข้าว → เปิดรับข้อเสนอ · ผู้ส่งออกไม่เห็นค่านายหน้า · โรงสีไม่เห็นชื่อผู้ส่งออก', async () => {
    assert.equal((await call(M.ก.tok, 'GET', '/ricetrade/market')).some((r) => r.round_id === roundId), false);
    assert.equal((await call(M.ก.tok, 'PUT', `/ricetrade/rounds/${roundId}/offer`, { unit_price: 30000, max_qty: 100, origin_address: 'ต.ในเมือง อ.เมือง', origin_province: 'ร้อยเอ็ด' }, 409)).error, 'round_not_open');
    assert.equal((await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/accept`, {}, 400)).error, 'receiving_point_required');
    const pt = await call(X.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โกดังส่งออก ลาดกระบัง', address: '88 ถ.ฉลองกรุง แขวงลำปลาทิว เขตลาดกระบัง', province: 'กรุงเทพมหานคร',
      contact_name: 'คุณคลัง', contact_phone: '0812223333', max_vehicle: 'trailer', has_weighbridge: true, open_time: '07:00', close_time: '17:00',
    }, 201);
    await call(K.tok, 'POST', `/ricetrade/rounds/${roundId}/accept`, { receiving_point_id: pt.point_id }, 403);
    const acc = await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/accept`, { receiving_point_id: pt.point_id });
    assert.equal(acc.status, 'open');
    const xv = await call(X.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.equal(xv.my_role, 'exporter');
    assert.equal(xv.commission_value, undefined);
    assert.equal(xv.receiving_snapshot.has_weighbridge, true);
    const kv = await call(K.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.equal(Number(kv.commission_value), 50);
    const mk = (await call(M.ก.tok, 'GET', '/ricetrade/market')).find((r) => r.round_id === roundId);
    assert.equal(mk.exporter_name, null);
    assert.equal(mk.delivery_province, 'กรุงเทพมหานคร');
    assert.equal(Number(mk.commission_value), 50, 'โรงสีเห็นค่านายหน้าที่ตนต้องจ่าย');
  });

  const offerIds = {};
  await t.test('โรงสีเสนอราคา · ผู้ขนส่งเสนอค่าขนส่งต่อต้นทาง · ราคาปิดจนปิดรับ', async () => {
    const off = (k, body) => call(M[k].tok, 'PUT', `/ricetrade/rounds/${roundId}/offer`, { origin_address: `${k} หมู่ 1 อ.เมือง`, origin_province: 'ร้อยเอ็ด', ...body });
    await call(M.ก.tok, 'PUT', `/ricetrade/rounds/${roundId}/offer`, { unit_price: 30200, max_qty: 800, min_qty: 900, origin_address: 'ก หมู่ 1 อ.เมือง', origin_province: 'ร้อยเอ็ด' }, 400); // ขั้นต่ำ > สูงสุด
    offerIds.ก = (await off('ก', { unit_price: 30200, max_qty: 800 })).offer_id;
    offerIds.ข = (await off('ข', { unit_price: 30000, max_qty: 1000 })).offer_id;
    offerIds.ค = (await off('ค', { unit_price: 30600, max_qty: 600 })).offer_id;
    offerIds.ง = (await off('ง', { unit_price: 31200, max_qty: 500, price_basis: 'delivered' })).offer_id;
    const tr = (await call(L.tok, 'GET', '/ricetrade/transport/rounds')).find((r) => r.round_id === roundId);
    assert.equal(tr.origins.length, 3, 'ข้อเสนอราคาส่งถึงไม่ต้องมีค่าขนส่ง');
    assert.equal(tr.exporter_name, null);
    const quote = (k, p) => call(L.tok, 'PUT', `/ricetrade/offers/${offerIds[k]}/transport-quote`, { price_per_unit: p });
    await quote('ก', 700);
    await quote('ก', 650);
    await quote('ข', 1100);
    await quote('ค', 400);
    assert.equal((await call(L.tok, 'PUT', `/ricetrade/offers/${offerIds.ง}/transport-quote`, { price_per_unit: 300 }, 409)).error, 'offer_is_delivered_price');
    await call(M.ก.tok, 'PUT', `/ricetrade/offers/${offerIds.ข}/transport-quote`, { price_per_unit: 300 }, 403);
    const xv = await call(X.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.equal(xv.offer_count, 4);
    assert.ok(xv.offers.every((o) => o.unit_price === undefined), 'ราคาโรงสีปิดจนปิดรับข้อเสนอ');
  });

  await t.test('ปิดตามเวลา → ผลจัดสรรตามต้นทุนถึงโกดัง → ผู้ส่งออกปรับ/คำนวณใหม่/ยืนยัน', async () => {
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [roundId]);
    const mine = (await call(K.tok, 'GET', '/ricetrade/rounds/mine')).find((r) => r.round_id === roundId);
    assert.equal(mine.status, 'allocating');
    let xv = await call(X.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    const plan = xv.allocations.map((a) => [a.mill_name.split(' ').slice(0, 2).join(' '), Number(a.quantity), Number(a.landed_per_unit)]);
    assert.deepEqual(plan, [['โรงสี ก', 800, 30850], ['โรงสี ค', 600, 31000], ['โรงสี ข', 600, 31100]]);
    assert.ok(xv.offers.every((o) => o.unit_price !== undefined), 'ปิดรับแล้วเห็นราคา');
    assert.equal(xv.allocations[0].commission_amount, undefined);
    const kv = await call(K.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.equal(kv.allocations[0].commission_amount, 40000);

    const bad = await call(X.tok, 'PUT', `/ricetrade/rounds/${roundId}/allocation`, { lines: [{ offer_id: offerIds.ก, quantity: 900 }] }, 400);
    assert.equal(bad.errors[0].code, 'over_offer_max');
    const manual = await call(X.tok, 'PUT', `/ricetrade/rounds/${roundId}/allocation`, {
      lines: [{ offer_id: offerIds.ก, quantity: 800 }, { offer_id: offerIds.ค, quantity: 600 }, { offer_id: offerIds.ข, quantity: 500 }, { offer_id: offerIds.ง, quantity: 100 }],
    });
    assert.equal(manual.total, 2000);
    xv = await call(X.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.ok(xv.allocations.every((a) => a.source === 'manual'));
    await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/allocation/auto`, {});
    xv = await call(X.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.ok(xv.allocations.every((a) => a.source === 'auto'));
    assert.equal(xv.allocations.length, 3);
    await call(M.ก.tok, 'POST', `/ricetrade/rounds/${roundId}/allocation/confirm`, {}, 403);
    const c = await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/allocation/confirm`, {});
    assert.equal(c.status, 'awaiting_mills');
    assert.equal(c.mills, 3);
  });

  await t.test('โรงสียืนยัน/ปฏิเสธ (เลื่อนรายถัดไป)/หมดเวลา (งานตั้งเวลา) → สัญญา + ใบสั่งซื้อรายโรงสี', async () => {
    const allocOf = async (k) => (await call(M[k].tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === roundId);
    const aข = await allocOf('ข');
    assert.match(aข.exporter_name, /ผู้ส่งออกทดสอบ/, 'ได้รับจัดสรรแล้วเห็นชื่อผู้ส่งออก');
    assert.equal(aข.commission_amount, 30000);
    assert.equal((await call(M.ข.tok, 'POST', `/ricetrade/allocations/${aข.allocation_id}/decision`, { accept: false }, 400)).error, 'reason_required');
    const d = await call(M.ข.tok, 'POST', `/ricetrade/allocations/${aข.allocation_id}/decision`, { accept: false, note: 'ข้าวไม่พอในช่วงส่งมอบ' });
    assert.equal(d.state, 'declined');
    // เลื่อนรายถัดไป: ง (ราคาส่งถึง 31,200) ได้ 500 ตัน รอยืนยัน
    const aง = await allocOf('ง');
    assert.equal(Number(aง.quantity), 500);
    assert.equal(aง.state, 'pending_mill');
    await call(M.ก.tok, 'POST', `/ricetrade/allocations/${(await allocOf('ก')).allocation_id}/decision`, { accept: true });
    await call(M.ก.tok, 'POST', `/ricetrade/allocations/${(await allocOf('ก')).allocation_id}/decision`, { accept: true }, 409);
    await call(M.ค.tok, 'POST', `/ricetrade/allocations/${(await allocOf('ค')).allocation_id}/decision`, { accept: true });
    assert.equal((await db.query('SELECT status FROM procurement.sourcing_round WHERE round_id = $1', [roundId])).rows[0].status, 'awaiting_mills');
    // ง ไม่ตอบจนหมดเวลา → งานตั้งเวลา: หมดเวลา + ไม่มีรายถัดไป → ออกเอกสารให้ ก และ ค
    await db.query(`UPDATE procurement.sourcing_allocation SET mill_deadline = now() - interval '1 minute' WHERE allocation_id = $1`, [aง.allocation_id]);
    const out = await withSessionContext('platform', null, (c) => RS.sweep(c));
    assert.ok(out.expired >= 1);
    const xv = await call(X.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    assert.equal(xv.status, 'completed');
    const accepted = xv.allocations.filter((a) => a.state === 'accepted');
    assert.equal(accepted.length, 2);
    assert.ok(accepted.every((a) => /^PO-\d{8}-/.test(a.po_number)));
    assert.equal(xv.allocations.find((a) => a.mill_org_id === M.ง.id).state, 'expired');
    const po = (await db.query(
      `SELECT po.unit_price, po.quantity, po.issued_by_subject_id, po.status, po.delivery_location,
              (SELECT array_agg(party_role || ':' || party_id ORDER BY party_role) FROM contract.contract_party WHERE contract_id = po.contract_id) AS parties
         FROM procurement.purchase_order po WHERE po.po_id = $1`, [accepted.find((a) => a.mill_org_id === M.ก.id).po_id],
    )).rows[0];
    assert.equal(Number(po.unit_price), 30200, 'ราคาในสัญญา = ราคาหน้าโรงสี');
    assert.equal(Number(po.quantity), 800);
    assert.equal(po.issued_by_subject_id, X.id);
    assert.equal(po.status, 'acknowledged');
    assert.match(po.delivery_location, /ลาดกระบัง/);
    assert.deepEqual(po.parties, [`buyer:${X.id}`, `seller:${M.ก.id}`]);
    assert.ok((await call(M.ก.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === roundId).po_number);
    // admin overview
    const rr = (await call(ADMIN, 'GET', '/admin/rice-rounds')).find((r) => r.round_id === roundId);
    assert.equal(Number(rr.accepted_qty), 1400);
  });

  let followId;
  await t.test('โรงสียืนยันไม่ครบ → ผู้ส่งออกเปิดรอบเพิ่มเฉพาะส่วนที่ขาด (หยงเดิม เงื่อนไขเดิม เปิดรับทันที)', async () => {
    const xm = (await call(X.tok, 'GET', '/ricetrade/rounds/mine')).find((r) => r.round_id === roundId);
    assert.equal(xm.shortfall, 600);
    assert.equal(xm.can_follow_up, true);
    const km = (await call(K.tok, 'GET', '/ricetrade/rounds/mine')).find((r) => r.round_id === roundId);
    assert.equal(km.can_follow_up, false, 'หยงเห็นส่วนที่ขาดแต่ไม่ใช่ผู้เปิดรอบเพิ่ม');
    assert.equal((await call(K.tok, 'POST', `/ricetrade/rounds/${roundId}/follow-up`, { duration_minutes: 60 }, 403)).error, 'not_exporter');
    const over = await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/follow-up`, { duration_minutes: 60, quantity: 700 }, 400);
    assert.equal(over.error, 'invalid_follow_up_quantity');
    assert.equal(over.max, 600);
    const f = await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/follow-up`, { duration_minutes: 60, vessel_note: 'เรือเที่ยวถัดไป' }, 201);
    assert.ok(f.market_request_id, 'รอบเพิ่มใช้มาตรฐาน/เงื่อนไขเดิม');
    assert.ok((await call(X.tok, 'GET', `/market-terms/${f.market_request_id}`)).standards.length >= 1);
    assert.equal(Number(f.quantity), 600);
    assert.equal(f.status, 'open');
    followId = f.round_id;
    assert.equal((await call(X.tok, 'POST', `/ricetrade/rounds/${roundId}/follow-up`, { duration_minutes: 60 }, 409)).error, 'follow_up_exists');
    assert.equal((await call(X.tok, 'POST', `/ricetrade/rounds/${followId}/follow-up`, { duration_minutes: 60 }, 409)).error, 'round_not_follow_up_eligible');
    const kv = await call(K.tok, 'GET', `/ricetrade/rounds/${followId}`);
    assert.equal(kv.opened_by, 'exporter');
    assert.equal(kv.parent_round_id, roundId);
    assert.match(kv.parent_round_no, /^RS-/);
    assert.equal(Number(kv.commission_value), 50, 'ค่านายหน้าเดิม');
    assert.equal(Number(kv.min_lot), 100);
    assert.equal(kv.vessel_note, 'เรือเที่ยวถัดไป');
    assert.match(kv.delivery_address, /ลาดกระบัง/, 'จุดรับข้าวเดิม');
    assert.ok((await call(M.ข.tok, 'GET', '/ricetrade/market')).some((r) => r.round_id === followId), 'โรงสีที่เคยปฏิเสธเสนอใหม่ได้');
    assert.equal((await call(X.tok, 'GET', '/ricetrade/rounds/mine')).find((r) => r.round_id === roundId).follow_up_round_no, f.round_no);

    // รอบเพิ่มยังขาดอีก 200 → ออกเอกสารให้ ข 400
    const o = await call(M.ข.tok, 'PUT', `/ricetrade/rounds/${followId}/offer`, { unit_price: 30100, max_qty: 400, origin_address: 'ข หมู่ 1 อ.เมือง', origin_province: 'ร้อยเอ็ด' });
    await call(L.tok, 'PUT', `/ricetrade/offers/${o.offer_id}/transport-quote`, { price_per_unit: 900 });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 second' WHERE round_id = $1`, [followId]);
    await call(X.tok, 'GET', `/ricetrade/rounds/${followId}`);
    await call(X.tok, 'POST', `/ricetrade/rounds/${followId}/allocation/confirm`, {});
    const a = (await call(M.ข.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === followId);
    await call(M.ข.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    const fv = await call(X.tok, 'GET', `/ricetrade/rounds/${followId}`);
    assert.equal(fv.status, 'completed');
    assert.equal(fv.shortfall, 200);
    assert.equal(fv.can_follow_up, true);
  });

  await t.test('หยงยกเลิกรอบได้ก่อนผู้ส่งออกยืนยัน · ผู้ส่งออกปฏิเสธรอบได้ · ระงับสมาชิกภาพ = เปิดรอบไม่ได้', async () => {
    const r2 = await call(K.tok, 'POST', '/ricetrade/rounds', roundBody, 201);
    await call(X.tok, 'POST', `/ricetrade/rounds/${r2.round_id}/decline`, { note: 'ไม่ได้สั่ง' });
    assert.equal((await call(K.tok, 'POST', `/ricetrade/rounds/${r2.round_id}/cancel`, {}, 409)).error, 'round_not_cancellable');
    const r3 = await call(K.tok, 'POST', '/ricetrade/rounds', roundBody, 201);
    await call(K.tok, 'POST', `/ricetrade/rounds/${r3.round_id}/cancel`, { note: 'ผู้ส่งออกเปลี่ยนแผน' });
    await call(ADMIN, 'PUT', `/admin/rice-brokers/${K.id}/membership`, { monthly_fee: 3000, paid_until: day(30), status: 'suspended' });
    assert.equal((await call(K.tok, 'POST', '/ricetrade/rounds', roundBody, 403)).error, 'broker_membership_inactive');
    assert.equal((await call(X.tok, 'POST', `/ricetrade/rounds/${followId}/follow-up`, { duration_minutes: 60 }, 409)).error,
      'broker_membership_inactive_for_exporter', 'หยงหมดสมาชิกภาพ = ผู้ส่งออกเปิดรอบเพิ่มไม่ได้');
  });
});
