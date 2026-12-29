/*
 * End-to-end: ระบบสมาชิกระดับประเทศ ช่วง 7 — ส่วนแบ่งสองฝั่ง (grant_national_member_m7.sql)
 *  - ค่าเริ่มต้นทุกบริการ = ฝั่งผู้จ่ายฝั่งเดียวแบบเดิม · เปิดสองฝั่งทีละบริการ เริ่มเดือนนี้เป็นต้นไป ไม่ย้อนหลัง
 *  - ตัวเลขตัวอย่าง SDS: ค่าธรรมเนียม 10,000 · อัตรา 40% · ฝั่งผู้ซื้อ 50% → 2,000 / 2,000 / AgroLink 6,000
 *  - รันซ้ำยอดไม่เพิ่ม · ใบที่อนุมัติแล้วไม่เปลี่ยนแม้เปลี่ยนกติกา (ล็อกถึงระดับฐานข้อมูล) · เพดานรวมกับส่วนแบ่งขนส่ง · หักคืนครบทุกฝั่ง
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง (ต้องเป็น superuser เพื่อใส่ค่าธรรมเนียมจำลอง)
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
const month = (add) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + add); return d.toISOString().slice(0, 7); };

test('ส่วนแบ่งสองฝั่ง', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `ms-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ms-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const q = async (s, a) => (await db.query(s, a)).rows;
  const raw = async (s, a) => { await db.query('SET session_replication_role = replica'); try { return await q(s, a); } finally { await db.query('SET session_replication_role = DEFAULT'); } };
  const seeded = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    for (const [tb, col, id] of seeded.reverse()) await raw(`DELETE FROM ${tb} WHERE ${col} = $1`, [id]);
    // คืนทุกบริการเป็นแบบเดิม เพื่อไม่กระทบชุดทดสอบอื่นในฐานเดียวกัน
    await raw(`DELETE FROM provincial.statement_line WHERE policy_id IN (SELECT policy_id FROM provincial.share_policy WHERE version_no > 1)`);
    await raw(`DELETE FROM provincial.share_policy WHERE version_no > 1`); await raw(`UPDATE provincial.share_policy SET active = true, replaced_by = NULL`);
    await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  const call = async (token, method, p, body, expect = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${txt.slice(0, 300)}`); return JSON.parse(txt);
  };
  const tag = crypto.randomBytes(3).toString('hex');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const M0 = month(0);
  const org = async (type, name, region) => {
    const id = crypto.randomUUID();
    await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`, [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  };
  const prov = async (iso) => (await q('SELECT province_code FROM registry.province WHERE iso_code = $1', [iso]))[0].province_code;
  const [PTN, YLA, NWT] = [await prov('TH-94'), await prov('TH-95'), await prov('TH-96')];
  await q(`UPDATE provincial.territory SET status = 'ended', ended_at = starts_on::timestamp AT TIME ZONE 'Asia/Bangkok', ends_on = starts_on WHERE province_code = ANY($1)`, [[PTN, YLA, NWT]]);
  const A = await org('ProvincialAgent', 'พันธมิตรปัตตานี', 'TH-94');
  const B = await org('ProvincialAgent', 'พันธมิตรยะลา', 'TH-95');
  for (const [p, a] of [[PTN, A], [YLA, B]]) await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: p, agent_org_id: a.id, status: 'active', starts_on: `${month(-2)}-01` }), 201);
  const SELL = await org('Cooperative', 'สหกรณ์ผู้ขาย', 'TH-94');
  const BUY = await org('Buyer', 'โรงสีผู้ซื้อ', 'TH-95');
  const BUY_FAR = await org('Buyer', 'ผู้ซื้อนราธิวาส', 'TH-96'); // จังหวัดที่ไม่มีพันธมิตร
  const BUY_SAME = await org('Buyer', 'ผู้ซื้อปัตตานี', 'TH-94');
  const TRUCK = await org('Logistics', 'ขนส่งปัตตานี', 'TH-94');
  const no = () => crypto.randomUUID().slice(0, 12);
  async function sellerFee(buyer, amount, at = new Date().toISOString()) {
    const [po, inv, ch] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await raw(`INSERT INTO procurement.purchase_order (po_id, po_number, contract_id, issued_by_subject_type, issued_by_subject_id, quantity, quantity_unit, unit_price, total_amount) VALUES ($1,$2,$3,'organization',$4,1,'ton',1,1)`, [po, `PO-${no()}`, crypto.randomUUID(), buyer.id]);
    await raw(`INSERT INTO procurement.invoice (invoice_id, invoice_no, po_id, grn_id, issued_by_subject_type, issued_by_subject_id, amount, status, paid_at) VALUES ($1,$2,$3,gen_random_uuid(),'organization',$4,$5,'paid',$6)`, [inv, `IV-${no()}`, po, SELL.id, amount * 100, at]);
    await raw(`INSERT INTO procurement.seller_fee_charge (charge_id, charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, status, due_date, decided_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,1,$7,'paid',current_date,$8,$8)`,
      [ch, `SF-${no()}`, crypto.randomUUID(), inv, SELL.id, amount * 100, amount, at]);
    seeded.push(['procurement.purchase_order', 'po_id', po], ['procurement.invoice', 'invoice_id', inv], ['procurement.seller_fee_charge', 'charge_id', ch]);
    return ch;
  }
  async function transportFee(requester, amount, share = 0) {
    const [job, ch] = [crypto.randomUUID(), crypto.randomUUID()];
    await raw(`INSERT INTO procurement.transport_job (job_id, job_no, requester_type, requester_org_id, status, carrier_org_id, cargo_type, cargo_desc, weight_tons, vehicle_class, origin_address, origin_province, origin_lat, origin_lng,
        origin_contact_name, origin_contact_phone, dest_address, dest_province, dest_lat, dest_lng, receiver_name, receiver_phone, pickup_date, payer, payment_method, pricing_mode, distance_km, distance_source, quote, system_price, track_token, agreed_price, fee_percent, fee_amount, assigned_at)
       VALUES ($1::uuid,$2,'organization',$3::uuid,'completed',$4::uuid,'rice_produce','ข้าวเปลือก',10,'10w','ต้นทาง ยะลา','TH-95',16.4,102.8,'สมชาย ต้นทาง','0810000000','ปลายทาง ปัตตานี','TH-94',16.2,103.3,'สมหญิง ปลายทาง','0820000000',
        current_date,'requester','transfer','fixed',80,'estimate','{}',1000,$1::uuid::text,1000,5,50,now())`, [job, `TJ-${no()}`, requester.id, TRUCK.id]);
    await raw(`INSERT INTO procurement.transport_fee_charge (charge_id, charge_no, job_id, carrier_org_id, base_amount, fee_percent, fee_amount, status, due_date, decided_at) VALUES ($1,$2,$3,$4,$5,5,$6,'paid',current_date,now())`, [ch, `TF-${no()}`, job, TRUCK.id, amount * 20, amount]);
    if (share) await raw(`INSERT INTO logistics.fee_share (charge_id, job_id, kind, target_id, target_name, org_id, percent, amount) VALUES ($1,$2,'queue',$3,'คิวทดสอบ',$4,$5,$6)`, [ch, job, crypto.randomUUID(), SELL.id, (share / amount) * 100, share]);
    seeded.push(['procurement.transport_job', 'job_id', job], ['procurement.transport_fee_charge', 'charge_id', ch], ['logistics.fee_share', 'charge_id', ch]);
    return ch;
  }
  const rate = (type, pct, a) => call(ADMIN, 'POST', '/admin/provincial/share-rules', { revenue_type: type, share_percent: pct, effective_from: month(-2), agent_org_id: a.id, note: 'สัญญาทดสอบ' }, 201);
  const policy = (b, expect = 201) => call(ADMIN, 'POST', '/admin/provincial/share-policies', { cap_percent: 100, effective_from: M0, ...b }, expect);
  const gen = async (a, period = M0) => (await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period, agent_org_id: a.id })).results[0];
  const lines = async (id) => (await call(ADMIN, 'GET', `/admin/provincial/statements/${id}`)).lines.filter((l) => l.share_percent > 0); // ฐานทดสอบร่วมอาจมีค่าธรรมเนียมของชุดอื่น (อัตรา 0%)
  const brief = (l) => [l.side, l.base_amount, l.share_percent, l.share_amount];

  let f1; let stA; let stB;
  await t.test('ค่าเริ่มต้น: ทุกบริการฝั่งเดียว เพดาน 100% ผลเท่าแบบเดิม', async () => {
    const p = await call(ADMIN, 'GET', '/admin/provincial/share-policies');
    assert.equal(p.ready, true);
    assert.ok(p.services.length >= 6 && p.services.filter((s) => s.revenue_type !== 'multimodal_fee').every((s) => s.current && s.current.mode === 'payer' && s.current.cap_percent === 100 && s.current.version_no === 1));
    assert.equal(p.services.find((s) => s.revenue_type === 'carrier_membership').two_sided_ok, false);
    await rate('seller_fee', 40, A); await rate('seller_fee', 40, B);
    f1 = await sellerFee(BUY, 10000);
    stA = await gen(A); stB = await gen(B);
    assert.deepEqual((await lines(stA.statement_id)).map(brief), [['payer', 10000, 40, 4000]]);
    assert.equal(stB.share_total, 0, 'ฝั่งผู้ซื้อยังไม่ได้');
  });

  await t.test('ตรวจข้อมูลรุ่นใหม่: ไม่ย้อนหลัง · บริการฝั่งเดียวเปิดสองฝั่งไม่ได้', async () => {
    assert.equal((await policy({ revenue_type: 'seller_fee', mode: 'two_sided', buyer_portion: 50, effective_from: month(-1) }, 409)).error, 'policy_backdated');
    assert.equal((await policy({ revenue_type: 'carrier_membership', mode: 'two_sided', buyer_portion: 50 }, 409)).error, 'one_sided_service');
    assert.equal((await policy({ revenue_type: 'seller_fee', mode: 'two_sided' }, 400)).field, 'buyer_portion');
    assert.equal((await policy({ revenue_type: 'seller_fee', mode: 'two_sided', buyer_portion: 50, cap_percent: 101 }, 400)).field, 'cap_percent');
    assert.equal((await policy({ revenue_type: 'zzz', mode: 'payer' }, 400)).field, 'revenue_type');
    await call(A.tok, 'GET', '/admin/provincial/share-policies', undefined, 403);
  });

  await t.test('เปิดสองฝั่ง: ใบร่างคำนวณใหม่ · 2,000 / 2,000 / AgroLink 6,000 · รันซ้ำยอดไม่เพิ่ม', async () => {
    const r = await policy({ revenue_type: 'seller_fee', mode: 'two_sided', buyer_portion: 50 });
    assert.equal(r.policy.version_no, 2);
    assert.ok(r.drafts_recalculated >= 1);
    for (let i = 0; i < 3; i += 1) { stA = await gen(A); stB = await gen(B); await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M0 }); } // eslint-disable-line no-await-in-loop
    assert.deepEqual((await lines(stA.statement_id)).map(brief), [['seller', 5000, 40, 2000]]);
    const lb = await lines(stB.statement_id);
    assert.deepEqual(lb.map(brief), [['buyer', 5000, 40, 2000]]);
    assert.deepEqual([lb[0].party_name, lb[0].fee_amount, lb[0].policy_version], [BUY.name, 10000, 2]);
    assert.equal((await q(`SELECT count(*)::int n FROM provincial.statement_line WHERE source_id = $1 AND NOT voided`, [f1]))[0].n, 2);
    await Promise.all([gen(A), gen(B), gen(A), gen(B)]); // กดพร้อมกันหลายคน
    assert.equal(Number((await q(`SELECT sum(share_amount) s FROM provincial.statement_line WHERE source_id = $1 AND NOT voided`, [f1]))[0].s), 4000);
  });

  await t.test('ฝั่งที่ไม่มีพันธมิตรเป็นของ AgroLink · พันธมิตรเดียวดูแลสองฝั่งไม่ซ้ำ · อัตราของแต่ละรายตามสัญญา · เศษสตางค์', async () => {
    await sellerFee(BUY_FAR, 1000); // นราธิวาส: ไม่มีพันธมิตร → ขายได้ 200
    await sellerFee(BUY_SAME, 333.33); // สองฝั่งอยู่ปัตตานี
    await rate('seller_fee', 10, B); // สัญญาของ B = 10%
    stA = await gen(A); stB = await gen(B);
    const la = await lines(stA.statement_id);
    assert.deepEqual(la.map(brief).sort((x, y) => x[1] - y[1]), [['buyer', 166.66, 40, 66.66], ['seller', 166.67, 40, 66.66], ['seller', 500, 40, 200], ['seller', 5000, 40, 2000]]);
    assert.deepEqual((await lines(stB.statement_id)).map(brief), [['buyer', 5000, 10, 500]]);
    const rev = await call(B.tok, 'GET', '/agent/revenue');
    assert.deepEqual([rev.rates.find((x) => x.revenue_type === 'seller_fee').mode, rev.rates.find((x) => x.revenue_type === 'seller_fee').buyer_portion], ['two_sided', 50]);
    assert.ok(!JSON.stringify(rev).includes(BUY.name) && !JSON.stringify(rev).includes(SELL.name));
  });

  await t.test('เพดานรวม: ส่วนแบ่งขนส่งจองก่อน ที่เหลือแบ่งสองฝั่ง · รวมไม่เกินเพดาน', async () => {
    await rate('transport_fee', 40, A); await rate('transport_fee', 40, B);
    await policy({ revenue_type: 'transport_fee', mode: 'two_sided', buyer_portion: 60, cap_percent: 50 });
    const f = await transportFee(BUY, 1000, 300); // เพดาน 500 − ขนส่ง 300 = 200 → 120 / 80
    const ok = await transportFee(BUY, 100, 0); // 24 / 16
    stA = await gen(A); stB = await gen(B);
    const pick = async (s, id) => (await q('SELECT side, share_amount::float a, capped FROM provincial.statement_line WHERE statement_id = $1 AND source_id = $2', [s.statement_id, id]))[0];
    assert.deepEqual([await pick(stB, f), await pick(stA, f)], [{ side: 'buyer', a: 120, capped: true }, { side: 'seller', a: 80, capped: true }]);
    assert.deepEqual([await pick(stB, ok), await pick(stA, ok)], [{ side: 'buyer', a: 24, capped: false }, { side: 'seller', a: 16, capped: false }]);
    assert.equal(Number((await q(`SELECT provincial.share_cap('transport_fee', now()) v`))[0].v), 50);
    assert.equal(Number((await q(`SELECT provincial.share_cap('transport_fee', now() - interval '3 months') v`))[0].v), 100);
  });

  await t.test('อนุมัติแล้ว: เปลี่ยนกติกา/คำนวณซ้ำ ใบเดิมไม่เปลี่ยน · แก้ผ่านฐานข้อมูลตรงไม่ได้', async () => {
    const snap = async () => JSON.stringify([await q('SELECT * FROM provincial.statement WHERE statement_id = ANY($1::uuid[]) ORDER BY 1', [[stA.statement_id, stB.statement_id]]),
      await q('SELECT * FROM provincial.statement_line WHERE statement_id = ANY($1::uuid[]) ORDER BY line_id', [[stA.statement_id, stB.statement_id]])]);
    for (const s of [stA, stB]) await call(ADMIN, 'POST', `/admin/provincial/statements/${s.statement_id}/approve`, {});
    await call(ADMIN, 'POST', `/admin/provincial/statements/${stB.statement_id}/paid`, { paid_on: `${M0}-01`, bank_ref: 'KBANK-7' });
    const before = await snap();
    assert.equal((await policy({ revenue_type: 'seller_fee', mode: 'two_sided', buyer_portion: 70 }, 409)).error, 'policy_in_use');
    const nx = await policy({ revenue_type: 'seller_fee', mode: 'payer', effective_from: month(1) });
    assert.equal(nx.policy.version_no, 3);
    await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M0 });
    assert.equal((await gen(A)).locked, true);
    assert.equal(await snap(), before);
    assert.equal((await call(A.tok, 'GET', '/agent/revenue')).preview.share_total, 0, 'ไม่มีรายการเดิมโผล่ในประมาณการ');
    const deny = (s, a) => assert.rejects(q(s, a), /แก้ไม่ได้|แก้บรรทัดไม่ได้|แก้รุ่น|ลบรุ่น|แบ่งด้วยวิธีอื่น|เกินค่าธรรมเนียม|statement_line_once/);
    await deny('UPDATE provincial.statement_line SET share_amount = share_amount + 1 WHERE statement_id = $1', [stA.statement_id]);
    await deny('DELETE FROM provincial.statement_line WHERE statement_id = $1', [stB.statement_id]);
    await deny('UPDATE provincial.statement_line SET voided = true WHERE statement_id = $1', [stB.statement_id]);
    await deny('UPDATE provincial.statement SET share_total = 1 WHERE statement_id = $1', [stA.statement_id]);
    await deny(`UPDATE provincial.statement SET status = 'draft' WHERE statement_id = $1`, [stA.statement_id]);
    await deny('UPDATE provincial.share_policy SET buyer_portion = 10 WHERE version_no = 2 AND revenue_type = $1', ['seller_fee']);
    assert.equal((await call(ADMIN, 'POST', `/admin/provincial/share-policies/${nx.policy.policy_id}/cancel`, {})).ok, true);
    // จ่ายซ้ำด้วยวิธีเดิมหรือเกินค่าธรรมเนียม ฐานข้อมูลไม่ยอม
    const D = await org('ProvincialAgent', 'พันธมิตรทดสอบ', 'TH-96');
    const st = (await gen(D)).statement_id;
    const ins = `INSERT INTO provincial.statement_line (statement_id, kind, revenue_type, source_id, side, base_amount, fee_amount, share_amount, created_by) VALUES ($1,'share','seller_fee',$2,$3,10000,10000,$4,'t')`;
    await deny(ins, [st, f1, 'payer', 1]);
    await deny(ins, [st, f1, 'buyer', 1]);
    await deny(ins, [st, crypto.randomUUID(), 'buyer', 10001]);
  });

  await t.test('ยกเลิกค่าธรรมเนียมภายหลัง: หักคืนครั้งเดียวทั้งสองฝั่ง', async () => {
    await q(`UPDATE procurement.seller_fee_charge SET status = 'waived' WHERE charge_id = $1`, [f1]);
    const pv = async (a) => (await call(a.tok, 'GET', '/agent/revenue')).preview;
    assert.deepEqual([(await pv(A)).share_total, (await pv(B)).share_total], [-2000, -500]);
    assert.deepEqual((await pv(A)).groups.map((g) => [g.revenue_type, g.reversals, g.base_amount, g.sides]), [['seller_fee', 1, -5000, { seller: -2000 }]]);
  });

  await t.test('เครื่องมือจำลอง: ตัวอย่าง SDS + ค่าธรรมเนียมจริง ไม่บันทึกอะไร', async () => {
    const n = async () => (await q('SELECT (SELECT count(*) FROM provincial.statement_line)::int l, (SELECT count(*) FROM provincial.statement)::int s, (SELECT count(*) FROM provincial.share_policy)::int p'))[0];
    const before = await n();
    const base = { amount: 1000000, fee_percent: 1, mode: 'two_sided', share_percent: 40, buyer_portion: 50, cap_percent: 100 };
    const r = await call(ADMIN, 'POST', '/admin/provincial/share-simulate', { ...base, revenue_type: 'transport_fee', months: 1 });
    assert.deepEqual([r.example.fee, r.example.agrolink, r.example.buyer, r.example.seller], [10000, 6000, 2000, 2000]);
    assert.equal(r.real.count, (await q(`SELECT count(*)::int n FROM procurement.transport_fee_charge WHERE status = 'paid' AND fee_amount > 0 AND COALESCE(decided_at, created_at) >= date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok'`))[0].n);
    const x = r.real.result; assert.ok(Math.abs(x.buyer + x.seller + x.logistics + x.agrolink - r.real.fees) < 0.005);
    assert.ok(r.real.covered.both >= 2 && x.buyer > 0 && x.seller > 0);
    const far = await call(ADMIN, 'POST', '/admin/provincial/share-simulate', { ...base, buyer_partner: false });
    assert.deepEqual([far.example.buyer, far.example.seller, far.example.agrolink], [0, 2000, 8000]);
    const cap = await call(ADMIN, 'POST', '/admin/provincial/share-simulate', { ...base, cap_percent: 30, logistics_percent: 10 });
    assert.deepEqual([cap.example.logistics, cap.example.buyer, cap.example.seller, cap.example.agrolink, cap.example.capped], [1000, 1000, 1000, 7000, true]);
    assert.equal((await call(ADMIN, 'POST', '/admin/provincial/share-simulate', { ...base, revenue_type: 'carrier_membership' }, 409)).error, 'one_sided_service');
    assert.deepEqual(await n(), before);
  });
});
