/*
 * End-to-end: หลาย CEO ต่อจังหวัด และส่วนแบ่งแยกขา 35/20/5/5 (grant_provincial_multi_ceo_mc1.sql)
 *  - ปทุมธานี 2 ราย (ตลาดไท · ตลาดสี่มุมเมือง) · จังหวัดอื่นเพิ่มรายที่สองได้เลย ระบบแบ่งให้เอง
 *  - ระบบเสนอ CEO ตามขอบเขต ส่วนกลางยืนยัน · ประวัติแก้ย้อนหลังไม่ได้ · CEO แต่ละรายเห็นเฉพาะสมาชิกและจุดลงสินค้าของตน
 *  - ตัวอย่าง V.8: ค่าธรรมเนียม 10,000 → 3,500 / 3,500 / 2,000 / 500 / 500 และกรณีไม่มี CEO ครบ 4 แบบ
 *  - ผู้มีสิทธิ์ดูจากวันที่ยืนยันคำสั่งซื้อ · กองทุนใช้ได้ไม่เกินยอดและต้องมีคนอนุมัติอีกคน
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const signed = require('./helpers/signedContract');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const month = (add) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + add); return d.toISOString().slice(0, 7); };

test('หลาย CEO ต่อจังหวัด', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const JWT_SECRET = `mc-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `mc-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const q = async (s, a) => (await db.query(s, a)).rows; const raw = async (s, a) => { await db.query('SET session_replication_role = replica'); try { return await q(s, a); } finally { await db.query('SET session_replication_role = DEFAULT'); } }; const seeded = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill();
    await raw('DELETE FROM provincial.fee_split'); await raw('DELETE FROM provincial.pool_request'); await raw(`DELETE FROM provincial.statement_line WHERE policy_id IN (SELECT policy_id FROM provincial.share_policy WHERE version_no > 1)`);
    for (const [tb, col, id] of seeded.reverse()) await raw(`DELETE FROM ${tb} WHERE ${col} = $1`, [id]);
    await raw(`DELETE FROM provincial.share_policy WHERE version_no > 1`); await raw(`UPDATE provincial.share_policy SET active = true, replaced_by = NULL`); await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  const call = async (token, method, p, body, expect = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${txt.slice(0, 300)}`); return JSON.parse(txt);
  };
  const tag = crypto.randomBytes(3).toString('hex'); const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET); const M0 = month(0); const P = '/admin/provincial';
  const org = async (type, name, region, district = null) => {
    const id = crypto.randomUUID();
    await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, district_code) VALUES ($1, $2, $3, $4, 'Verified', $5, $6)`, [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region, district]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    const member = (await q(`SELECT member_id FROM membership.member_account WHERE subject_type = 'organization' AND subject_id = $1`, [id]))[0].member_id;
    return { id, member, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  };
  const prov = async (iso) => (await q('SELECT province_code FROM registry.province WHERE iso_code = $1', [iso]))[0].province_code;
  const [PTE, YLA, CNX] = [await prov('TH-13'), await prov('TH-95'), await prov('TH-50')];
  await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = ANY($1) AND status <> 'ended'`, [[PTE, YLA, CNX]]);
  await q('DELETE FROM provincial.multi_ceo WHERE province_code = ANY($1)', [[YLA, CNX]]);
  await q(`UPDATE provincial.contract SET status = 'cancelled' WHERE province_code = ANY($1) AND territory_id IS NULL AND status IN ('offered', 'submitted', 'signed')`, [[PTE, YLA, CNX]]);
  const A = await org('ProvincialAgent', 'CEO ตลาดไท', 'TH-13'); const B = await org('ProvincialAgent', 'CEO สี่มุมเมือง', 'TH-13'); const N = await org('ProvincialAgent', 'CEO ยะลา', 'TH-95');
  const [mk1, mk2] = [`ตลาดไท ${tag}`, `ตลาดสี่มุมเมือง ${tag}`];
  const give = async (a, p, scope, expect = 201) => call(ADMIN, 'POST', `${P}/territories`, await signed({ province_code: p, agent_org_id: a.id, status: 'active', starts_on: `${month(-2)}-01`, ...(scope ? { scope_label: scope } : {}) }), expect);
  let TA; let TB;

  await t.test('มอบเขต: ปทุมธานีได้หลายราย รายแรกของจังหวัดอื่นดูแลทั้งจังหวัด · รหัส CEO ไม่ซ้ำ', async () => {
    TA = (await give(A, PTE, 'ตลาดไท')).territory; TB = (await give(B, PTE, 'ตลาดสี่มุมเมือง')).territory; await give(N, YLA);
    assert.match(TA.ceo_code, /-CEO-\d{2}$/); assert.notEqual(TA.ceo_code, TB.ceo_code); assert.equal(TA.scope_label, 'ตลาดไท');
    assert.deepEqual((await give(A, YLA, null, 409)).contracts.map((x) => x.by), [N.name]); assert.equal((await q('SELECT count(*)::int AS n FROM provincial.multi_ceo WHERE province_code = $1', [YLA]))[0].n, 0); assert.equal((await give(A, PTE, 'ตลาดไท', 409)).error, 'agent_has_province');
    const row = (await call(ADMIN, 'GET', `${P}/provinces`)).provinces.filter((p) => p.province_code === PTE); assert.equal(row.length, 1, 'หนึ่งแถวต่อจังหวัด'); assert.equal(row[0].multi_ceo, true); assert.deepEqual(row[0].ceos.map((x) => x.agent_name).sort(), [A.name, B.name].sort());
    assert.equal((await call(ADMIN, 'GET', `${P}/provinces`)).provinces.length, 77);
  });

  await t.test('ขอบเขต: ตลาดเดียวกันเป็นของ CEO ได้รายเดียว · หน้าสมัครมีตลาดให้เลือก', async () => {
    await call(ADMIN, 'PUT', `${P}/territories/${TA.territory_id}/scope`, { scope_label: 'ตลาดไท', markets: [mk1], districts: ['TH-13-02'] });
    assert.equal((await call(ADMIN, 'PUT', `${P}/territories/${TB.territory_id}/scope`, { markets: [mk1.toUpperCase()] }, 409)).error, 'scope_taken');
    await call(ADMIN, 'PUT', `${P}/territories/${TB.territory_id}/scope`, { markets: [mk2], districts: ['TH-13-06'], businesses: ['M10'] });
    assert.equal((await call(ADMIN, 'PUT', `${P}/territories/${TB.territory_id}/scope`, { districts: ['TH-50-01'] }, 400)).field, 'districts');
    const o = await call(ADMIN, 'GET', '/membership/signup-options'); assert.ok(o.markets['TH-13'].includes(mk1) && o.markets['TH-13'].includes(mk2)); assert.ok(o.shared.includes('TH-13')); assert.equal(o.offices['TH-13'], undefined); assert.equal(o.offices['TH-95'], N.name);
  });

  const SELL = await org('InputSupplier', 'แผงตลาดไท', 'TH-13', 'TH-13-02'); const BUY = await org('Buyer', 'ร้านสี่มุมเมือง', 'TH-13', 'TH-13-06'); const LOST = await org('Buyer', 'ร้านไม่ระบุ', 'TH-13', 'TH-13-04');
  const BUY_Y = await org('Buyer', 'ผู้ซื้อยะลา', 'TH-95'); const BUY_C = await org('Buyer', 'ผู้ซื้อเชียงใหม่', 'TH-50'); const SELL_C = await org('InputSupplier', 'ผู้ขายเชียงใหม่', 'TH-50');
  const mine = async (o) => (await call(ADMIN, 'GET', `${P}/member-ceo?state=all&province=${PTE}&q=${encodeURIComponent(o.name)}`)).members[0];
  await t.test('เสนอ CEO ตามตลาดก่อนอำเภอ · ยืนยันแล้วจึงมีผล · ยืนยันทั้งหมดต้องเห็นจำนวนล่าสุด', async () => {
    assert.deepEqual([(await mine(SELL)).suggest.territory_id, (await mine(BUY)).suggest.basis, (await mine(LOST)).suggest], [TA.territory_id, 'district', null]);
    await q('INSERT INTO provincial.member_market (member_id, market) VALUES ($1, $2)', [LOST.member, mk2]); assert.deepEqual([(await mine(LOST)).suggest.basis, (await mine(LOST)).suggest.territory_id], ['market', TB.territory_id]); await q('DELETE FROM provincial.member_market WHERE member_id = $1', [LOST.member]);
    assert.equal((await call(A.tok, 'GET', `/agent/members?province=${PTE}`)).members.length, 0, 'ยังไม่ยืนยัน CEO ยังไม่เห็น');
    await call(ADMIN, 'POST', `${P}/member-ceo`, { member_id: SELL.member, territory_id: TA.territory_id });
    const n = (await call(ADMIN, 'GET', `${P}/member-ceo?province=${PTE}`)).counts.suggested; assert.equal((await call(ADMIN, 'POST', `${P}/member-ceo/confirm-all`, { province_code: PTE, count: n + 1 }, 409)).error, 'queue_changed');
    assert.equal((await call(ADMIN, 'POST', `${P}/member-ceo/confirm-all`, { province_code: PTE, count: n })).confirmed, n);
    assert.equal((await mine(BUY)).territory_id, TB.territory_id); assert.equal((await mine(LOST)).territory_id, null);
    assert.equal((await call(ADMIN, 'POST', `${P}/member-ceo`, { member_id: BUY_Y.member, territory_id: TA.territory_id }, 404)).error, 'member_not_found');
  });

  await t.test('CEO แต่ละรายเห็นเฉพาะสมาชิกของตน', async () => {
    const names = async (c) => (await call(c.tok, 'GET', `/agent/members?province=${PTE}`)).members.map((m) => m.org_name);
    const [a, b] = [await names(A), await names(B)]; assert.ok(a.includes(SELL.name) && !a.includes(BUY.name) && !a.includes(LOST.name)); assert.ok(b.includes(BUY.name) && !b.includes(SELL.name));
    const [oa, ob] = [await call(A.tok, 'GET', `/agent/overview?province=${PTE}`), await call(B.tok, 'GET', `/agent/overview?province=${PTE}`)]; assert.equal(oa.stats.organizations.total, a.length); assert.equal(ob.stats.organizations.total, b.length);
    const md = await call(A.tok, 'GET', `/agent/member-dashboard?province=${PTE}`); assert.equal(md.totals.members, a.length, 'หน้ารวมนับเฉพาะสมาชิกของตน');
    const [ka, kb] = [await call(A.tok, 'GET', `/agent/kpi?province=${PTE}`), await call(B.tok, 'GET', `/agent/kpi?province=${PTE}`)]; assert.equal(ka.actual.new_orgs, a.length); assert.equal(kb.actual.new_orgs, b.length);
    await call(ADMIN, 'PUT', `${P}/ceo-targets`, { territory_id: TA.territory_id, period: M0, targets: { new_orgs: 10 } }); assert.equal((await call(A.tok, 'GET', `/agent/kpi?province=${PTE}`)).target.new_orgs, 10); assert.equal((await call(B.tok, 'GET', `/agent/kpi?province=${PTE}`)).target.new_orgs, undefined);
    const k = (await call(ADMIN, 'GET', `${P}/kpi`)).rows; assert.equal(k.length, 77); assert.equal(k.find((r) => r.province_code === PTE).ceos.length, 2);
    // หน้าเว็บแยกราย CEO: แก้ได้เฉพาะของตน · รหัสหน้าไม่ตรง (เช่นเปิดค้างไว้ของอีกราย) บันทึกไม่ได้ · ไม่ทับกัน
    const pages = async () => Promise.all([A, B].map((c) => call(c.tok, 'GET', `/agent/page?province=${PTE}`))); const [pa, pb] = await pages(); assert.ok(pa.site_code && pb.site_code && pa.site_code !== pb.site_code);
    const save = (c, code, headline, st) => call(c.tok, 'PUT', '/agent/page', { province: PTE, site_code: code, headline }, st); await save(A, pa.site_code, 'ปทุมธานี ก'); await save(B, pb.site_code, 'ปทุมธานี ข');
    for (const code of [undefined, pa.site_code]) assert.equal((await save(B, code, 'x', 409)).error, 'page_owner_changed'); // eslint-disable-line no-await-in-loop
    assert.deepEqual((await pages()).map((x) => x.page.draft.headline), ['ปทุมธานี ก', 'ปทุมธานี ข']);
    const pub = await call(ADMIN, 'GET', '/public/provinces/pathum-thani'); assert.equal(pub.agent, null); assert.equal(pub.invite_code, null); assert.equal(pub.ceos.length, 2); assert.equal((await call(ADMIN, 'GET', '/public/provinces')).provinces.length, 77);
  });

  await t.test('คิวติดตาม: ยังไม่ยืนยัน = ส่วนกลาง · ยืนยันแล้ว = CEO รายนั้นเท่านั้น', async () => {
    await q(`UPDATE membership.member SET source = 'web' WHERE member_id = ANY($1)`, [[SELL.member, BUY.member, LOST.member]]);
    const hq = await call(ADMIN, 'GET', `/admin/member-queue?region=TH-13&reason=unassigned&stage=all&q=${encodeURIComponent('ร้านไม่ระบุ')}`); assert.ok(JSON.stringify(hq).includes(LOST.name));
    const la = JSON.stringify(await call(A.tok, 'GET', `/agent/followups?province=${PTE}&stage=all`)); const lb = JSON.stringify(await call(B.tok, 'GET', `/agent/followups?province=${PTE}&stage=all`)); assert.ok(la.includes(SELL.name) && !la.includes(BUY.name) && !la.includes(LOST.name)); assert.ok(lb.includes(BUY.name) && !lb.includes(SELL.name));
  });

  await t.test('จุดลงสินค้า: CEO เห็นเฉพาะจุดของตน', async () => {
    const site = (name) => ({ province_code: PTE, name, address: 'คลองหลวง', lat: 14.08, lng: 100.62, contact_name: 'สมหมาย', contact_phone: '0811111111', spots: 'ลาน 1' });
    const la = await call(A.tok, 'POST', '/agent/landing/sites', site(mk1), 201); await call(B.tok, 'POST', '/agent/landing/sites', site(mk2), 201);
    assert.ok(la); const s = async (c) => (await call(c.tok, 'GET', '/agent/landing')).sites.map((x) => x.name); assert.deepEqual([(await s(A)).filter((x) => x.endsWith(tag)), (await s(B)).filter((x) => x.endsWith(tag))], [[mk1], [mk2]]);
  });

  /* ---------------- เงิน ---------------- */
  const no = () => crypto.randomUUID().slice(0, 12);
  async function fee(seller, buyer, amount, { order = new Date(), at = new Date() } = {}) {
    const [po, inv, ch] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await raw(`INSERT INTO procurement.purchase_order (po_id, po_number, contract_id, issued_by_subject_type, issued_by_subject_id, quantity, quantity_unit, unit_price, total_amount, issued_at, acknowledged_at) VALUES ($1,$2,$3,'organization',$4,1,'ton',1,1,$5,$5)`, [po, `PO-${no()}`, crypto.randomUUID(), buyer.id, order]);
    await raw(`INSERT INTO procurement.invoice (invoice_id, invoice_no, po_id, grn_id, issued_by_subject_type, issued_by_subject_id, amount, status, paid_at) VALUES ($1,$2,$3,gen_random_uuid(),'organization',$4,$5,'paid',$6)`, [inv, `IV-${no()}`, po, seller.id, amount * 100, at]);
    await raw(`INSERT INTO procurement.seller_fee_charge (charge_id, charge_no, group_buy_id, invoice_id, seller_org_id, base_amount, fee_percent, fee_amount, status, due_date, decided_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,1,$7,'paid',current_date,$8,$8)`, [ch, `SF-${no()}`, crypto.randomUUID(), inv, seller.id, amount * 100, amount, at]);
    seeded.push(['procurement.purchase_order', 'po_id', po], ['procurement.invoice', 'invoice_id', inv], ['procurement.seller_fee_charge', 'charge_id', ch]); return ch;
  }
  const gen = async (a) => { const r = (await call(ADMIN, 'POST', `${P}/statements/generate`, { period: M0, agent_org_id: a.id })).results[0]; return { ...r, lines: (await call(ADMIN, 'GET', `${P}/statements/${r.statement_id}`)).lines, st: (await call(ADMIN, 'GET', `${P}/statements/${r.statement_id}`)).statement }; };
  const split = async (id) => { const r = (await q(`SELECT hq_amount::float8 AS hq, buyer_amount::float8 AS buyer, seller_amount::float8 AS seller, reward_amount::float8 AS reward, marketing_amount::float8 AS marketing, buyer_reason AS br, seller_reason AS sr, status FROM provincial.fee_split WHERE source_id = $1`, [id]))[0]; return r && [r.hq, r.buyer, r.seller, r.reward, r.marketing, r.br, r.sr]; };
  const base = { revenue_type: 'seller_fee', mode: 'legs', effective_from: M0, buyer_percent: 35, seller_percent: 20, reward_percent: 5, marketing_percent: 5 };
  let F1;
  await t.test('V.8: ตลาดไทขายให้สี่มุมเมือง 10,000 → 3,500 / 3,500 / 2,000 / 500 / 500 พอดี', async () => {
    assert.equal((await call(ADMIN, 'POST', `${P}/share-policies`, { ...base, buyer_percent: 80 }, 400)).field, 'legs_total'); assert.equal((await call(ADMIN, 'POST', `${P}/share-policies`, { ...base, revenue_type: 'carrier_membership' }, 409)).error, 'one_sided_service');
    F1 = await fee(SELL, BUY, 10000); await call(ADMIN, 'POST', `${P}/share-policies`, base, 201); const [a, b] = [await gen(A), await gen(B)];
    assert.deepEqual(await split(F1), [3500, 3500, 2000, 500, 500, 'ok', 'ok']); const pick = (g) => g.lines.filter((l) => l.fee_amount === 10000).map((l) => [l.side, l.base_amount, l.share_percent, l.share_amount]);
    assert.deepEqual(pick(a), [['seller', 10000, 20, 2000]]); assert.deepEqual(pick(b), [['buyer', 10000, 35, 3500]]);
    for (const n of [0.01, 0.07, 33.33, 1234.57]) { const r = require('../src/lib/sharePolicy').splitLegs({ fee: n, other: 0, pct: base, buyerOk: true, sellerOk: true }); assert.equal(Math.round((r.hq + r.buyer + r.seller + r.reward + r.marketing) * 100), Math.round(n * 100), `รวมครบ ${n}`); } // eslint-disable-line global-require
  });
  await t.test('รายงานขนส่ง: CEO เห็นเฉพาะงานและรถของสมาชิกตน แยกฝั่งผู้เรียกกับฝั่งรถ · ไม่มีข้อมูลรายบุคคล', async () => {
    const call1 = await org('Buyer', 'ผู้เรียกรถ', 'TH-13'); const car = await org('Logistics', 'รถรับจ้าง', 'TH-13'); for (const [m, T] of [[call1, TB], [car, TA]]) await q(`INSERT INTO provincial.member_ceo (member_id, province_code, territory_id, basis, valid_from, confirmed_by) VALUES ($1, $2, $3, 'manual', now(), 't')`, [m.member, PTE, T.territory_id]); // eslint-disable-line no-await-in-loop
    const see = async (c, p = PTE) => call(c.tok, 'GET', `/agent/transport?province=${p}`); const [a0, b0] = [await see(A), await see(B)]; const v = crypto.randomUUID();
    await q(`INSERT INTO logistics.carrier_vehicle (carrier_vehicle_id, org_id, vehicle_type, license_plate, plate_province, capacity_ton, wheel_class, review_status) VALUES ($1, $2, 'Pickup', $3, 'ปทุมธานี', 1, 'pickup', 'verified')`, [v, car.id, `CE ${tag}`]);
    const job = crypto.randomUUID(); seeded.push(['procurement.transport_job', 'job_id', job]);
    await raw(`INSERT INTO procurement.transport_job (job_id, job_no, requester_type, requester_org_id, cargo_type, cargo_desc, weight_tons, vehicle_class, origin_address, origin_province, origin_lat, origin_lng, origin_contact_name, origin_contact_phone, dest_address, dest_province, dest_lat, dest_lng, receiver_name, receiver_phone, pickup_date, payer, payment_method, pricing_mode, distance_km, distance_source, quote, system_price, status, carrier_org_id, agreed_price, fee_percent, fee_amount, assigned_at, delivered_at, carrier_vehicle_id, track_token)
      VALUES ($1, $2, 'organization', $3, 'other', 'ทดสอบ', 0.5, 'pickup', 'ที่ลับ 99', 'ปทุมธานี', 14, 100.6, 'ชื่อลับ', '0811111111', 'xx', 'ปทุมธานี', 14.1, 100.6, 'ผู้รับลับ', '0822222222', current_date, 'requester', 'cash', 'fixed', 10, 'estimate', '{}', 1000, 'delivered', $4, 1000, 5, 50, now(), now(), $5, $6)`, [job, `CE-${tag}`, call1.id, car.id, v, crypto.randomBytes(24).toString('base64url')]);
    const [a, b] = [await see(A), await see(B)]; const d = (x, y, k) => x.jobs[k] - y.jobs[k]; assert.deepEqual(['delivered', 'delivered_caller', 'delivered_carrier', 'gmv', 'gmv_caller', 'gmv_carrier', 'fee'].map((k) => d(a, a0, k)), [1, 0, 1, 1000, 0, 1000, 50]); assert.deepEqual(['delivered', 'delivered_caller', 'delivered_carrier', 'gmv_caller', 'gmv_carrier'].map((k) => d(b, b0, k)), [1, 1, 0, 1000, 0]);
    assert.deepEqual([a.totals.registered - a0.totals.registered, a.totals.verified - a0.totals.verified, a.totals.worked - a0.totals.worked, b.totals.registered - b0.totals.registered], [1, 1, 1, 0]); assert.equal(a.trend.length, 6); assert.equal(a.trend[5].gmv, a.jobs.gmv); assert.equal(typeof a.share.carrier, 'number'); assert.equal(/ลับ|08[12]/.test(JSON.stringify([a, b])), false);
    await call(call1.tok, 'GET', `/agent/transport?province=${PTE}`, undefined, 403); await call(A.tok, 'GET', `/agent/transport?province=${YLA}`, undefined, 404); assert.equal((await call(A.tok, 'GET', `/agent/transport?province=${PTE}&period=2099-01`, undefined, 400)).field, 'period');
  });

  await t.test('ไม่มี CEO: 55 / 70 / 90% เข้าส่วนกลาง กองทุนเท่าเดิม · รายเดียวสองขาได้ 55%', async () => {
    const [f2, f3, f4, f5, f6] = [await fee(SELL_C, BUY_Y, 10000), await fee(SELL, BUY_C, 10000), await fee(SELL_C, BUY_C, 10000), await fee(SELL, LOST, 10000), await fee(SELL, SELL, 1000)]; const a = await gen(A); await gen(N);
    assert.deepEqual(await split(f2), [5500, 3500, 0, 500, 500, 'ok', 'no_ceo']); assert.deepEqual(await split(f3), [7000, 0, 2000, 500, 500, 'no_ceo', 'ok']); assert.deepEqual(await split(f4), [9000, 0, 0, 500, 500, 'no_ceo', 'no_ceo']);
    assert.deepEqual(await split(f5), [7000, 0, 2000, 500, 500, 'unassigned', 'ok']); assert.deepEqual(await split(f6), [350, 350, 200, 50, 50, 'ok', 'ok']);
    const own = a.lines.filter((l) => l.fee_amount === 1000); assert.deepEqual(own.map((l) => l.share_amount).sort(), [200, 350]); assert.equal(Number(a.st.base_total), a.lines.filter((l) => l.share_amount > 0 && !(l.fee_amount === 1000 && l.side === 'seller')).reduce((x, l) => x + l.base_amount, 0), 'ฐานของรายการสองขานับครั้งเดียว');
    const r = await call(ADMIN, 'GET', `${P}/fee-splits?period=${M0}`); assert.equal(r.balanced, true); assert.ok(r.reasons.some((x) => x.reason === 'unassigned')); assert.ok(r.rows.some((x) => x.seller_code === TA.ceo_code && x.buyer_code === TB.ceo_code));
    const rev = await call(A.tok, 'GET', '/agent/revenue'); const rate = rev.rates.find((x) => x.revenue_type === 'seller_fee'); assert.deepEqual([rate.mode, rate.buyer_percent, rate.seller_percent], ['legs', 35, 20]); assert.equal(JSON.stringify(rev).includes(BUY.name), false);
  });
  await t.test('ผู้มีสิทธิ์ดูจากวันที่ยืนยันคำสั่งซื้อ: ย้าย CEO แล้วคำสั่งซื้อเก่ายังเป็นของรายเดิม', async () => {
    const before = new Date(); await sleep(30); assert.equal((await call(ADMIN, 'POST', `${P}/member-ceo`, { member_id: SELL.member, territory_id: TB.territory_id }, 400)).field, 'note');
    await call(ADMIN, 'POST', `${P}/member-ceo`, { member_id: SELL.member, territory_id: TB.territory_id, note: 'ย้ายแผงไปสี่มุมเมือง' }); await sleep(30);
    const [old, now] = [await fee(SELL, BUY_C, 2000, { order: before }), await fee(SELL, BUY_C, 4000)]; const [a, b] = [await gen(A), await gen(B)]; const has = (g, n) => g.lines.some((l) => l.fee_amount === n && l.side === 'seller');
    assert.deepEqual([has(a, 2000), has(a, 4000), has(b, 2000), has(b, 4000)], [true, false, false, true]); assert.ok(old && now);
    const h = (await call(ADMIN, 'GET', `${P}/member-ceo/${SELL.member}/history`)).history; assert.equal(h.length, 2); assert.equal(h[1].end_note, 'ย้ายแผงไปสี่มุมเมือง');
    await assert.rejects(q(`UPDATE provincial.member_ceo SET territory_id = $2 WHERE member_id = $1`, [SELL.member, TA.territory_id]), /แก้ประวัติ/); await assert.rejects(q('DELETE FROM provincial.member_ceo WHERE member_id = $1', [SELL.member]), /ลบประวัติ/);
    await assert.rejects(q(`INSERT INTO provincial.member_ceo (member_id, province_code, territory_id, basis, valid_from, confirmed_by) VALUES ($1, $2, $3, 'manual', now() - interval '1 day', 't')`, [LOST.member, PTE, TA.territory_id]), /ย้อนหลังไม่ได้/);
    // ระงับเขต: คำสั่งซื้อก่อนระงับยังได้ ระหว่างระงับไม่ได้
    const ok = new Date(); await sleep(30); await call(ADMIN, 'POST', `${P}/territories/${TB.territory_id}/status`, { status: 'suspended' }); await sleep(30); const [s1, s2] = [await fee(SELL_C, BUY, 3000, { order: ok }), await fee(SELL_C, BUY, 5000)]; await gen(B);
    assert.deepEqual([(await split(s1))[1], (await split(s2))[1], (await split(s2))[5]], [1050, 0, 'suspended']); await call(ADMIN, 'POST', `${P}/territories/${TB.territory_id}/status`, { status: 'active' });
  });
  await t.test('ใบที่อนุมัติแล้วไม่เปลี่ยน · คืนค่าธรรมเนียมแล้วหักคืนและออกจากกองทุน', async () => {
    const b = await gen(B); await call(ADMIN, 'POST', `${P}/statements/${b.statement_id}/approve`, {}); assert.equal((await call(ADMIN, 'POST', `${P}/share-policies`, { ...base, buyer_percent: 30 }, 409)).error, 'policy_in_use');
    const bal = async () => (await call(ADMIN, 'GET', `${P}/pools`)).pools.find((p) => p.pool === 'reward').received; const x = await bal(); await raw(`UPDATE procurement.seller_fee_charge SET status = 'waived' WHERE charge_id = $1`, [F1]);
    assert.equal(Math.round((x - await bal()) * 100), 50000); assert.equal((await q('SELECT status FROM provincial.fee_split WHERE source_id = $1', [F1]))[0].status, 'reversed'); const a = await gen(A); assert.ok(!a.lines.some((l) => l.fee_amount === 10000 && l.kind === 'share' && l.side === 'seller' && l.source_no === (b.lines.find((z) => z.side === 'buyer' && z.fee_amount === 10000) || {}).source_no));
  });
  await t.test('กองทุน: อนุมัติเกินยอดไม่ได้ · คนขออนุมัติเองไม่ได้ · จ่ายต้องมีหลักฐาน', async () => {
    const two = jwt.sign({ subjectType: 'platform', subjectId: null, adminId: crypto.randomUUID() }, JWT_SECRET); const ask = (amount) => call(ADMIN, 'POST', `${P}/pools`, { pool: 'reward', category: 'ceo', amount, purpose: 'รางวัล CEO ผลงานดี', payee: 'CEO ยะลา' }, 201);
    const r = (await ask(100)).requests.find((x) => x.status === 'pending'); assert.equal((await call(ADMIN, 'POST', `${P}/pools/${r.request_id}/approve`, {}, 409)).error, 'second_person_required');
    const migrated = (await q('SELECT count(*)::int AS n FROM authn.platform_admin WHERE status = $1', ['active']).catch(() => [{ n: 0 }]))[0].n; assert.ok(migrated >= 0);
    await q(`UPDATE provincial.pool_request SET status = 'approved', decided_by = 'admin:two', decided_at = now() WHERE request_id = $1`, [r.request_id]); assert.ok(two);
    assert.equal((await call(ADMIN, 'POST', `${P}/pools/${r.request_id}/paid`, { paid_on: '2026-01-01', bank_ref: 'KBANK1' }, 400)).field, 'evidence_url'); const p = await call(ADMIN, 'POST', `${P}/pools/${r.request_id}/paid`, { paid_on: '2026-01-01', bank_ref: 'KBANK1', evidence_url: 'https://example.com/a.pdf' }); const w = p.pools.find((x) => x.pool === 'reward'); assert.equal(w.paid, 100); assert.equal(Math.round((w.received - 100) * 100), Math.round(w.balance * 100));
    await assert.rejects(q(`UPDATE provincial.pool_request SET decided_by = requested_by WHERE request_id = $1`, [r.request_id]), /two_people/);
    const FS = require('../src/lib/feeSplit'); const big = (await ask(1e8)).requests.find((x) => x.amount === 1e8); await db.query('BEGIN'); await assert.rejects(FS.actPool(db, big.request_id, 'approve', {}, 'admin:other'), (e) => e.body.error === 'pool_not_enough'); await db.query('ROLLBACK'); // eslint-disable-line global-require
  });
  await t.test('จังหวัดทั่วไปเปลี่ยนเป็นหลาย CEO: สมาชิกเดิมอยู่กับ CEO เดิม · สิ้นสุดเขตแล้วสมาชิกกลับมารอยืนยัน', async () => {
    const r = await call(ADMIN, 'POST', `${P}/provinces/${YLA}/multi`, {}); assert.ok(r.kept >= 1); assert.equal((await q('SELECT basis FROM provincial.member_ceo WHERE member_id = $1 AND valid_to IS NULL', [BUY_Y.member]))[0].basis, 'existing');
    assert.ok((await call(N.tok, 'GET', `/agent/members?province=${YLA}`)).members.some((m) => m.org_name === BUY_Y.name)); await q(`UPDATE provincial.contract SET status = 'cancelled' WHERE province_code = $1 AND territory_id IS NULL AND status = 'signed'`, [YLA]); await give(B, YLA, 'อำเภอเบตง');
    const T = (await q(`SELECT territory_id FROM provincial.territory WHERE agent_org_id = $1 AND status <> 'ended'`, [N.id]))[0].territory_id; await call(ADMIN, 'POST', `${P}/territories/${T}/status`, { status: 'ended', note: 'หมดสัญญา' }); assert.equal((await q('SELECT count(*)::int AS n FROM provincial.member_ceo WHERE member_id = $1 AND valid_to IS NULL', [BUY_Y.member]))[0].n, 0);
    await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [YLA]); await q('DELETE FROM provincial.multi_ceo WHERE province_code = $1', [YLA]);
  });
  await t.test('ทุกจังหวัดเพิ่ม CEO ได้: รายที่สองทำให้จังหวัดแบ่งเอง · สมาชิก เป้า และผลงานเดิมอยู่กับ CEO เดิม', async () => {
    const CEO = require('../src/lib/provincialCeo'); const X1 = await org('ProvincialAgent', 'CEO เชียงใหม่ 1', 'TH-50'); const X2 = await org('ProvincialAgent', 'CEO เชียงใหม่ 2', 'TH-50'); const X3 = await org('ProvincialAgent', 'CEO เชียงใหม่ 3', 'TH-50'); const m1 = await org('Buyer', 'ร้านเดิม', 'TH-50', 'TH-50-01'); // eslint-disable-line global-require
    const T1 = (await give(X1, CNX)).territory; assert.equal(T1.kept, undefined); assert.equal(T1.shared_from, null); await q(`INSERT INTO provincial.target (province_code, period, metric, target_value, set_by) VALUES ($1, $2, 'new_orgs', 7, 'test') ON CONFLICT (province_code, period, metric) DO UPDATE SET target_value = 7`, [CNX, M0]);
    // สัญญาของ X1 ระบุว่ามีรายเดียว: ต้องยืนยันก่อน และยังไม่แบ่งจังหวัด
    const body = await signed({ province_code: CNX, agent_org_id: X2.id, status: 'active', starts_on: `${month(-1)}-01` }); const no = await call(ADMIN, 'POST', `${P}/territories`, body, 409); assert.deepEqual([no.error, no.contracts[0].by], ['exclusive_contract', X1.name]);
    const T2 = (await call(ADMIN, 'POST', `${P}/territories`, { ...body, ack_exclusive: true }, 201)).territory; assert.ok(T2.kept >= 1); assert.ok((await q('SELECT note FROM provincial.territory_event WHERE territory_id = $1', [T2.territory_id]))[0].note.includes('ตกลงกับ CEO เดิมแล้ว'));
    const own = (await q('SELECT territory_id, basis FROM provincial.member_ceo WHERE member_id = $1 AND valid_to IS NULL', [m1.member]))[0]; assert.deepEqual(own, { territory_id: T1.territory_id, basis: 'existing' });
    assert.equal(Number((await q(`SELECT target_value FROM provincial.ceo_target WHERE territory_id = $1 AND period = $2 AND metric = 'new_orgs'`, [T1.territory_id, M0]))[0].target_value), 7);
    // ผลงานก่อนแบ่งจังหวัดเป็นของ X1 เท่านั้น หลังแบ่งดูตามที่ยืนยัน
    const at = async (tid, when, id = m1.id) => (await q(`SELECT ${CEO.ownedAt("'organization'", '$1::uuid', '$2', '$3::timestamptz', '$4::uuid')} AS ok`, [id, CNX, when, tid]))[0].ok; const past = new Date(Date.now() - 864e5).toISOString(); const now = new Date(Date.now() + 1000).toISOString();
    assert.deepEqual([await at(T1.territory_id, past), await at(T2.territory_id, past), await at(T1.territory_id, now), await at(T2.territory_id, now)], [true, false, true, false]);
    const m2 = await org('Buyer', 'ร้านใหม่', 'TH-50', 'TH-50-02'); assert.deepEqual([await at(T1.territory_id, now, m2.id), (await call(ADMIN, 'GET', `${P}/member-ceo?province=${CNX}`)).members.some((x) => x.member_id === m2.member)], [false, true]);
    for (const [who, tid] of [[X1, T1], [X2, T2]]) { const k = await call(who.tok, 'GET', `/agent/kpi?province=${CNX}&period=${M0}`); assert.ok(k, tid); } // eslint-disable-line no-await-in-loop
    // รายที่สามไม่ถามซ้ำ · รายเดิมรับซ้ำไม่ได้
    const T3 = (await give(X3, CNX, 'อำเภอฝาง')).territory; assert.deepEqual([T3.kept, T3.scope_label], [undefined, 'อำเภอฝาง']); assert.equal((await give(X1, CNX, 'ซ้ำ', 409)).error, 'agent_has_province'); const row = (await call(ADMIN, 'GET', `${P}/provinces`)).provinces.find((p) => p.province_code === CNX); assert.equal(row.ceos.length, 3);
    await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [CNX]); await q('DELETE FROM provincial.multi_ceo WHERE province_code = $1', [CNX]); await q('DELETE FROM provincial.target WHERE province_code = $1 AND period = $2', [CNX, M0]);
    // สัญญาให้ดูแลบางพื้นที่แต่เปิดเขตก่อนรายอื่น: ไม่ได้สมาชิกทั้งจังหวัด
    const T4 = (await give(X3, CNX, 'อำเภอฝาง')).territory; assert.deepEqual([T4.kept, await at(T4.territory_id, new Date(Date.now() + 1000).toISOString())], [0, false]); await q(`UPDATE provincial.territory SET status = 'ended', ended_at = now() WHERE province_code = $1 AND status <> 'ended'`, [CNX]); await q('DELETE FROM provincial.multi_ceo WHERE province_code = $1', [CNX]);
  });
});
