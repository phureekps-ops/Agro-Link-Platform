/*
 * End-to-end: Rice Procurement SDS R1 — ศูนย์ต่อรอง (grant_rice_negotiation_n1.sql) — real HTTP API + real PostgreSQL
 * ปิดรับข้อเสนอ → ผู้ซื้อ/ผู้ขายคุยและเสนอเปลี่ยนเงื่อนไข → โต้กลับ → ยอมรับ = แก้ข้อเสนอ + ผลจัดสรรที่ยังเป็นข้อเสนอ
 * ค้างได้ครั้งละ 1 ข้อเสนอ · ตอบข้อเสนอของตนไม่ได้ · ถอนได้เฉพาะผู้เสนอ · เกิน Free Stock ยอมรับไม่ได้ · ค่าเดิมเปลี่ยน = ยอมรับไม่ได้
 * ไฟล์แนบเห็นเฉพาะคู่ต่อรอง · ยืนยันผลจัดสรรแล้ว = ข้อเสนอที่ค้างหมดอายุ ห้องต่อรองอ่านอย่างเดียว · ประวัติแก้ไม่ได้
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
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('Rice Procurement R1: ศูนย์ต่อรองรายข้อเสนอ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `ng-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ng-${port}`) },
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
      [id, type, `${name} ${tag}`, `N${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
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

  const B = await org('Buyer', 'ผู้ส่งออกข้าวไทย');
  const M = await org('Mill', 'โรงสีหอมมะลิ');
  const C = await org('Cooperative', 'สหกรณ์การเกษตร');
  const L = await org('Logistics', 'ขนส่งข้าว');
  const lotBody = (onHand) => ({
    product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70',
    warehouse_name: 'โกดังหลัก', warehouse_address: '99 หมู่ 4 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: onHand,
    moisture_percent: 14, quality: { broken: 4, whole: 60 }, asking_price: 15500,
  });
  let reqId; const offer = {}; let lotM;

  await t.test('เตรียม: ผู้ซื้อเปิดความต้องการ 1,200 ตัน → โรงสี + สหกรณ์เสนอ → ปิดรับ = ขั้นจัดสรร', async () => {
    lotM = await call(M.tok, 'POST', '/ricetrade/lots', lotBody(1000), 201);
    const lotC = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(600), 201);
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โกดังส่งออก แหลมฉบัง', address: '7 ถ.สุขุมวิท ต.ทุ่งสุขลา อ.ศรีราชา', province: 'ชลบุรี',
      contact_name: 'คุณรับข้าว', contact_phone: '0811112222', max_vehicle: 'trailer', has_weighbridge: true,
    }, 201);
    reqId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105',
      product_description: 'ข้าวหอมมะลิไทย 100% ชั้น 1', quantity: 1200, delivery_from: day(5), delivery_to: day(35),
      supplier_types: ['Mill', 'Cooperative'], contract_kind: 'spot', duration_minutes: 60, mill_confirm_hours: 24,
      receiving_point_id: pt.point_id, packaging: 'กระสอบ PP 50 กก.',
    }, 201)).round_id;
    const ob = { price_basis: 'ex_mill', unit_price: 14800, max_qty: 800, origin_address: '99 หมู่ 4 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด' };
    offer.M = (await call(M.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, lot_id: lotM.lot_id })).offer_id;
    offer.C = (await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, price_basis: 'delivered', unit_price: 15300, max_qty: 400, lot_id: lotC.lot_id })).offer_id;
    await call(L.tok, 'PUT', `/ricetrade/offers/${offer.M}/transport-quote`, { price_per_unit: 400 });
    // ยังเปิดรับข้อเสนอ: ต่อรองไม่ได้ (ราคายังปิด)
    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'message', message: 'ขอคุยราคา' }, 409)).error, 'round_not_allocating');
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    const v = await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(v.status, 'allocating');
    const aM = v.allocations.find((a) => a.offer_id === offer.M);
    assert.equal(Number(aM.quantity), 800);
    assert.equal(Number(aM.landed_per_unit), 15200);
  });

  await t.test('รายการต่อรอง: ผู้ซื้อเห็นทุกข้อเสนอในขั้นจัดสรร · ผู้ขายเห็นเฉพาะของตน · คนนอกไม่พบ', async () => {
    const lb = await call(B.tok, 'GET', '/ricetrade/negotiations');
    const mine = lb.filter((x) => x.round_id === reqId);
    assert.equal(mine.length, 2);
    assert.ok(mine.every((x) => x.my_side === 'buyer' && x.can_propose));
    assert.equal(mine.find((x) => x.offer_id === offer.M).supplier_name, M.name);
    const lm = (await call(M.tok, 'GET', '/ricetrade/negotiations')).filter((x) => x.round_id === reqId);
    assert.deepEqual(lm.map((x) => x.offer_id), [offer.M]);
    assert.equal(lm[0].my_side, 'supplier');
    assert.equal(lm[0].supplier_name, null);
    await call(C.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`, undefined, 404);
    await call(L.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`, undefined, 404);
    const th = await call(M.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`);
    assert.equal(th.my_side, 'supplier');
    assert.equal(th.counterpart, null, 'ผู้ขายยังไม่เห็นชื่อผู้ซื้อก่อนได้รับจัดสรร');
    assert.deepEqual(th.terms, {
      unit_price: 14800, quantity: 800, delivery_from: day(5), delivery_to: day(35), packaging: 'กระสอบ PP 50 กก.', transport_terms: null, quality_terms: null,
    });
  });

  let p1; let p2;
  await t.test('ข้อความ + ไฟล์แนบ · ข้อเสนอเปลี่ยนเงื่อนไขเก็บค่าเดิม/ค่าใหม่ · ค้างได้ครั้งละ 1', async () => {
    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'message' }, 400)).error, 'message_required');
    const f = await upload(B, 'spec-sheet');
    await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'message', message: 'แนบสเปกผู้ซื้อปลายทาง', file_ids: [f] }, 201);
    // ไฟล์เปิดได้เฉพาะคู่ต่อรอง
    const res = await fetch(`${base}/ricetrade/files/${f}`, { headers: { Authorization: `Bearer ${M.tok}` } });
    assert.equal(res.status, 200);
    const res2 = await fetch(`${base}/ricetrade/files/${f}`, { headers: { Authorization: `Bearer ${C.tok}` } });
    assert.equal(res2.status, 404);
    await call(M.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'message', message: 'รับทราบครับ' }, 201);

    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { unit_price: 14800 } }, 400)).error, 'no_change');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { discount: 5 } }, 400)).error, 'invalid_change_field');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { delivery_from: day(40) } }, 400)).error, 'invalid_delivery_window');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { delivery_to: day(-1) } }, 400)).error, 'invalid_delivery_window');
    p1 = (await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, {
      kind: 'proposal', message: 'ขอราคา 14,500 และเพิ่มเป็น 900 ตัน ส่งภายในวันที่ 40', changes: { unit_price: 14500, quantity: 900, delivery_to: day(30), packaging: 'กระสอบ PP 50 กก.' },
    }, 201)).entry_id;
    const th = await call(M.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`);
    const e = th.entries.find((x) => x.entry_id === p1);
    assert.equal(e.status, 'pending');
    assert.deepEqual(e.proposed, { unit_price: 14500, quantity: 900, delivery_to: day(30) }, 'เก็บเฉพาะค่าที่ต่าง');
    assert.deepEqual(e.previous, { unit_price: 14800, quantity: 800, delivery_to: day(35) });
    assert.equal(e.author_label, B.name);
    assert.equal(th.awaiting_me, true);
    assert.equal((await call(M.tok, 'GET', '/ricetrade/negotiations')).find((x) => x.offer_id === offer.M).awaiting_me, true);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { unit_price: 14400 } }, 409)).error, 'proposal_already_pending');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { unit_price: 15000 } }, 409)).error, 'respond_to_pending_first');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/negotiation/${p1}/respond`, { action: 'accept' }, 403)).error, 'cannot_respond_own_proposal');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/negotiation/${p1}/withdraw`, {}, 403)).error, 'only_author_can_withdraw');
    await call(C.tok, 'POST', `/ricetrade/negotiation/${p1}/respond`, { action: 'reject' }, 404);
  });

  await t.test('โต้กลับ → ยอมรับ = แก้ราคาข้อเสนอ + ผลจัดสรรที่ยังเป็นข้อเสนอ (ต้นทุนถึงจุดรับคิดใหม่)', async () => {
    const ct = await call(M.tok, 'POST', `/ricetrade/negotiation/${p1}/respond`, { action: 'counter', note: 'ได้ 14,650 ปริมาณเท่าเดิม', changes: { unit_price: 14650 } });
    assert.equal(ct.status, 'countered');
    p2 = ct.counter_entry_id;
    const th = await call(B.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`);
    assert.equal(th.entries.find((x) => x.entry_id === p1).status, 'countered');
    const c2 = th.entries.find((x) => x.entry_id === p2);
    assert.equal(c2.author_side, 'supplier');
    assert.equal(c2.reply_to, p1);
    assert.equal(c2.message, 'ได้ 14,650 ปริมาณเท่าเดิม');
    assert.equal(th.awaiting_me, true);
    const ok = await call(B.tok, 'POST', `/ricetrade/negotiation/${p2}/respond`, { action: 'accept', note: 'ตกลง' });
    assert.equal(ok.status, 'accepted');
    assert.equal(ok.terms.unit_price, 14650);
    assert.equal(ok.terms.quantity, 800, 'ปริมาณไม่เปลี่ยนเพราะข้อเสนอแรกถูกโต้กลับ');
    assert.equal(ok.allocations_adjusted, 1);
    const v = await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    const aM = v.allocations.find((a) => a.offer_id === offer.M);
    assert.equal(Number(aM.unit_price), 14650);
    assert.equal(Number(aM.landed_per_unit), 15050);
    assert.equal(Number(v.offers.find((o) => o.offer_id === offer.M).unit_price), 14650);
    assert.equal((await call(M.tok, 'POST', `/ricetrade/negotiation/${p2}/respond`, { action: 'reject' }, 409)).error, 'proposal_not_pending');
  });

  await t.test('ยอมรับเกิน Free Stock ไม่ได้ · ถอนข้อเสนอ · ลดปริมาณ = ผลจัดสรรลดตาม · เงื่อนไขอื่นเก็บที่ข้อเสนอ', async () => {
    const big = (await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { quantity: 1200 } }, 201)).entry_id;
    const bad = await call(M.tok, 'POST', `/ricetrade/negotiation/${big}/respond`, { action: 'accept' }, 409);
    assert.equal(bad.error, 'offer_exceeds_free_stock');
    assert.equal(Number(bad.free_stock), 1000);
    await call(B.tok, 'POST', `/ricetrade/negotiation/${big}/withdraw`, {});
    const p3 = (await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, {
      kind: 'proposal', changes: { quantity: 700, quality_terms: 'ข้าวหักไม่เกิน 4% ความชื้นไม่เกิน 14%', transport_terms: 'ขึ้นรถพ่วงที่โกดังผู้ขาย' },
    }, 201)).entry_id;
    const ok = await call(M.tok, 'POST', `/ricetrade/negotiation/${p3}/respond`, { action: 'accept' });
    assert.equal(ok.terms.quantity, 700);
    assert.equal(ok.terms.quality_terms, 'ข้าวหักไม่เกิน 4% ความชื้นไม่เกิน 14%');
    const v = await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(Number(v.allocations.find((a) => a.offer_id === offer.M).quantity), 700);
    const o = (await db.query('SELECT max_qty, negotiated_terms FROM procurement.sourcing_offer WHERE offer_id = $1', [offer.M])).rows[0];
    assert.equal(Number(o.max_qty), 700);
    assert.equal(o.negotiated_terms.transport_terms, 'ขึ้นรถพ่วงที่โกดังผู้ขาย');
    const th = await call(M.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`);
    assert.deepEqual(th.entries.filter((x) => x.kind === 'proposal').map((x) => x.status), ['countered', 'accepted', 'withdrawn', 'accepted']);
  });

  await t.test('ค่าเดิมเปลี่ยนหลังเสนอ = ยอมรับไม่ได้ · ประวัติแก้ไขย้อนหลังไม่ได้', async () => {
    const p = (await call(M.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { unit_price: 14900 } }, 201)).entry_id;
    await db.query('UPDATE procurement.sourcing_offer SET unit_price = 14700 WHERE offer_id = $1', [offer.M]);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/negotiation/${p}/respond`, { action: 'accept' }, 409)).error, 'terms_changed_since_proposal');
    await call(B.tok, 'POST', `/ricetrade/negotiation/${p}/respond`, { action: 'reject', note: 'ราคาเปลี่ยนแล้ว เสนอใหม่' });
    await db.query('UPDATE procurement.sourcing_offer SET unit_price = 14650 WHERE offer_id = $1', [offer.M]);
    for (const sql of ["UPDATE procurement.offer_negotiation SET message = 'แก้ข้อความ' WHERE entry_id = $1",
      `UPDATE procurement.offer_negotiation SET proposed = '{"unit_price": 1}' WHERE entry_id = $1`,
      'DELETE FROM procurement.offer_negotiation WHERE entry_id = $1']) {
      await db.query('BEGIN');
      try {
        await db.query('SET LOCAL ROLE agrolink_app');
        await assert.rejects(db.query(sql, [p]), /permission denied/);
      } finally { await db.query('ROLLBACK'); }
    }
  });

  await t.test('ยืนยันผลจัดสรรแล้ว: ข้อเสนอที่ค้างหมดอายุ · ห้องต่อรองอ่านอย่างเดียว · ราคาที่ตกลงไปถึงใบสั่งซื้อ', async () => {
    const pend = (await call(B.tok, 'POST', `/ricetrade/offers/${offer.C}/negotiation`, { kind: 'proposal', changes: { unit_price: 15100 } }, 201)).entry_id;
    await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
    const th = await call(C.tok, 'GET', `/ricetrade/offers/${offer.C}/negotiation`);
    assert.equal(th.entries.find((x) => x.entry_id === pend).status, 'expired');
    assert.equal(th.can_propose, false);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/negotiation/${pend}/respond`, { action: 'accept' }, 409)).error, 'proposal_not_pending');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'message', message: 'ยังคุยได้ไหม' }, 409)).error, 'round_not_allocating');
    const aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId);
    assert.equal(Number(aM.unit_price), 14650);
    assert.equal(Number(aM.quantity), 700);
    await call(M.tok, 'POST', `/ricetrade/allocations/${aM.allocation_id}/decision`, { accept: true });
    const th2 = await call(M.tok, 'GET', `/ricetrade/offers/${offer.M}/negotiation`);
    assert.equal(th2.counterpart, B.name, 'ได้รับจัดสรรแล้วเห็นชื่อผู้ซื้อ');
    assert.ok((await call(M.tok, 'GET', '/ricetrade/negotiations')).some((x) => x.offer_id === offer.M && !x.can_propose), 'ห้องที่เคยต่อรองยังอยู่ในรายการ');
  });
});
