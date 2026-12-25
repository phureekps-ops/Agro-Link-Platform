/*
 * End-to-end: ค่าสมาชิกผู้ขนส่งรายคัน แยกประเภทรถ ปิกอัพ/6 ล้อ/10 ล้อ/รถพ่วง (ระยะ 2 ส่วน C, grant_carrier_membership.sql)
 * ช่วงนำร่องไม่บังคับ (required = false) → ทีมงานตั้งค่าสมาชิก → ผู้ขนส่งแจ้งโอน → ทีมงานยืนยัน (ต่ออายุ) / ปฏิเสธ
 * → สมาชิกหมดอายุเกินวันผ่อนผัน/ถูกระงับ = เสนองานใหม่ไม่ได้ แต่งานที่ได้รับแล้วยังทำต่อได้
 * หมายเหตุ: ไฟล์ทดสอบรันขนานกัน — ไม่เปิด required ทั้งระบบผ่าน API (กระทบผู้ขนส่งของไฟล์อื่น)
 *           ตรวจตรรกะ required/วันผ่อนผันในธุรกรรมที่ ROLLBACK แทน · ตรวจการกันสิทธิ์ผ่าน API ด้วยการระงับรายองค์กร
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
const addMonths = (iso, m) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + m);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

test('ค่าสมาชิกผู้ขนส่ง: ปิดช่วงนำร่อง → ตั้งค่า → แจ้งโอน → ยืนยันต่ออายุ → หมดอายุ/ระงับกันงานใหม่', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `cm-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `cm-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const saved = (await db.query('SELECT * FROM procurement.carrier_membership_config WHERE id')).rows[0];
  const savedRates = (await db.query('SELECT * FROM procurement.carrier_membership_rate')).rows;
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.query('UPDATE procurement.carrier_membership_config SET required = $1, grace_days = $2, payment_instructions = $3 WHERE id',
      [saved.required, saved.grace_days, saved.payment_instructions]);
    for (const r of savedRates) {
      // eslint-disable-next-line no-await-in-loop
      await db.query('UPDATE procurement.carrier_membership_rate SET monthly_fee = $2, yearly_fee = $3, regular_monthly_fee = $4, regular_yearly_fee = $5 WHERE wheel_class = $1', [r.wheel_class, r.monthly_fee, r.yearly_fee, r.regular_monthly_fee, r.regular_yearly_fee]);
    }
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
      [id, type, `${name} ${tag}`, `M${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const L = await org('Logistics', 'ขนส่งสมาชิก');
  const L2 = await org('Logistics', 'ขนส่งรายอื่น');
  const X = await org('Cooperative', 'สหกรณ์');
  const status = async (id) => (await db.query('SELECT procurement.transport_member_status($1) AS s', [id])).rows[0].s;
  const covered = async (id) => (await db.query('SELECT procurement.vehicle_membership_ok($1) AS ok', [id])).rows[0].ok;
  const M = '/procurement/carrier-membership';
  const veh = async (o, plate, cls) => (await call(o.tok, 'POST', '/logistics/vehicles', {
    vehicle_type: cls === 'trailer' ? 'Trailer' : (cls === 'pickup' ? 'Pickup' : 'Truck'), license_plate: plate, ...(cls ? { wheel_class: cls } : {}),
  }, 201)).carrier_vehicle_id;
  const V = {};

  await t.test('ช่วงนำร่อง: ไม่บังคับ — ผู้ผ่าน KYB เป็นสมาชิก · ยังไม่ตั้งอัตรา = แจ้งโอนไม่ได้ · ผู้ที่ไม่ใช่ผู้ขนส่งดูไม่ได้', async () => {
    await db.query('UPDATE procurement.carrier_membership_config SET required = false WHERE id');
    await db.query('UPDATE procurement.carrier_membership_rate SET monthly_fee = 0, yearly_fee = 0');
    V.p = await veh(L, `${tag}-ปก`, 'pickup');
    V.six = await veh(L, `${tag}-6`, '6w');
    V.ten = await veh(L, `${tag}-10`, '10w');
    V.tr = await veh(L, `${tag}-พ`, 'trailer');
    V.none = await veh(L, `${tag}-x`, null);
    V.other = await veh(L2, `${tag}-o`, '10w');
    assert.equal(await status(L.id), 'member');
    assert.equal(await status(X.id), 'not_provider');
    const mine = await call(L.tok, 'GET', `${M}/mine`);
    assert.deepEqual([mine.required, mine.is_member, mine.vehicles.length], [false, true, 5]);
    assert.ok(mine.vehicles.every((v) => v.covered));
    assert.equal((await call(X.tok, 'GET', `${M}/mine`, undefined, 403)).error, 'not_transport_member');
    await call(L.tok, 'GET', '/procurement/transport/announcements');
    const r = await call(L.tok, 'POST', `${M}/payments`, { plan: 'monthly', periods: 1, vehicle_ids: [V.six], paid_on: day(0), bank_ref: 'KTB-1' }, 409);
    assert.equal(r.error, 'membership_fee_not_set');
  });

  await t.test('ทีมงานตั้งอัตรารายคันแยกประเภทรถ · เปิดบังคับต้องมีอัตรา', async () => {
    const C = '/admin/carrier-membership/config';
    assert.equal((await call(ADMIN, 'PUT', C, { required: true }, 400)).error, 'membership_fee_required');
    assert.equal((await call(ADMIN, 'PUT', C, { rates: { '12w': { monthly_fee: 1 } } }, 400)).error, 'invalid_wheel_class');
    assert.equal((await call(ADMIN, 'PUT', C, { rates: { '6w': { monthly_fee: -5 } } }, 400)).error, 'invalid_fee');
    assert.equal((await call(ADMIN, 'PUT', C, { grace_days: 90 }, 400)).error, 'invalid_grace_days');
    const cfg = await call(ADMIN, 'PUT', C, {
      required: false, grace_days: 7, payment_instructions: 'โอนเข้าบัญชี AgroLink',
      rates: { pickup: { monthly_fee: 0, yearly_fee: 0 }, '6w': { monthly_fee: 300, yearly_fee: 3000 }, '10w': { monthly_fee: 500, yearly_fee: 5000 }, trailer: { monthly_fee: 800, yearly_fee: 8000 } },
    });
    assert.deepEqual(cfg.rates.map((r) => [r.wheel_class, Number(r.monthly_fee), Number(r.yearly_fee)]),
      [['motorcycle', 0, 0], ['car', 0, 0], ['suv', 0, 0], ['pickup', 0, 0], ['6w', 300, 3000], ['10w', 500, 5000], ['trailer', 800, 8000]]);
    await call(L.tok, 'PUT', C, { required: false }, 403);
    const mine = await call(L.tok, 'GET', `${M}/mine`);
    assert.deepEqual(mine.rates['10w'], { monthly: 500, yearly: 5000, entry: 0, regular: { monthly: 500, yearly: 5000, entry: 0 } }, 'ยังไม่ตั้งอัตรารถประจำ = เท่ารถทั่วไป');
  });

  await t.test('แจ้งโอนรายคัน: ยอด = Σ อัตราตามประเภท × งวด → ปฏิเสธ → แจ้งใหม่ → ยืนยัน = ต่ออายุรายคัน', async () => {
    const P = `${M}/payments`;
    const body = (ids, extra = {}) => ({ plan: 'monthly', periods: 1, vehicle_ids: ids, paid_on: day(0), bank_ref: 'KTB-1001', ...extra });
    assert.equal((await call(L.tok, 'POST', P, body([]), 400)).error, 'vehicles_required');
    assert.equal((await call(L.tok, 'POST', P, body([V.six], { plan: 'weekly' }), 400)).error, 'invalid_plan');
    assert.equal((await call(L.tok, 'POST', P, body([V.six], { periods: 13 }), 400)).error, 'invalid_periods');
    assert.equal((await call(L.tok, 'POST', P, body([V.other]), 404)).error, 'vehicle_not_found', 'รถของผู้ขนส่งรายอื่น');
    const nc = await call(L.tok, 'POST', P, body([V.six, V.none]), 409);
    assert.equal(nc.error, 'vehicle_class_required');
    assert.deepEqual(nc.plates, [`${tag}-x`]);
    const free = await call(L.tok, 'POST', P, body([V.p]), 409);
    assert.deepEqual([free.error, free.wheel_classes], ['membership_fee_not_set', ['pickup']], 'ปิกอัพฟรี ไม่ต้องจ่าย');
    const first = await call(L.tok, 'POST', P, body([V.six, V.ten], { plan: 'yearly' }), 201);
    assert.equal(Number(first.amount), 8000);
    assert.equal(first.vehicles.length, 2);
    assert.equal((await call(L.tok, 'POST', P, body([V.tr]), 409)).error, 'membership_payment_pending');
    const R = `/admin/carrier-membership/payments/${first.payment_id}`;
    assert.equal((await call(ADMIN, 'POST', `${R}/reject`, {}, 400)).error, 'note_required');
    await call(ADMIN, 'POST', `${R}/reject`, { note: 'ไม่พบยอด' });
    assert.equal((await call(ADMIN, 'POST', `${R}/confirm`, {}, 409)).error, 'payment_status_conflict');
    const pay = await call(L.tok, 'POST', P, body([V.six, V.ten, V.tr], { periods: 2, bank_ref: 'KTB-1003' }), 201);
    assert.equal(Number(pay.amount), 2 * (300 + 500 + 800));
    const admin = await call(ADMIN, 'GET', '/admin/carrier-membership');
    const ap = admin.payments.find((p) => p.payment_id === pay.payment_id);
    assert.deepEqual([ap.status, ap.vehicles.length], ['reported', 3]);
    const ok = await call(ADMIN, 'POST', `/admin/carrier-membership/payments/${pay.payment_id}/confirm`, {});
    assert.equal(ok.vehicles.length, 3);
    ok.vehicles.forEach((v) => assert.deepEqual([v.period_from, v.period_to], [day(0), addMonths(day(0), 2)]));
    const mine = await call(L.tok, 'GET', `${M}/mine`);
    const byId = new Map(mine.vehicles.map((v) => [v.carrier_vehicle_id, v]));
    assert.equal(byId.get(V.ten).paid_until, addMonths(day(0), 2));
    assert.equal(byId.get(V.p).paid_until, null);
    assert.deepEqual(mine.payments.map((p) => p.status), ['confirmed', 'rejected']);
    // ต่ออายุเฉพาะ 6 ล้อ ก่อนหมด → นับต่อจากวันหมดอายุเดิมของคันนั้น
    const again = await call(L.tok, 'POST', P, body([V.six], { bank_ref: 'KTB-1004' }), 201);
    assert.equal(Number(again.amount), 300);
    const r2 = await call(ADMIN, 'POST', `/admin/carrier-membership/payments/${again.payment_id}/confirm`, {});
    const nextStart = new Date(`${addMonths(day(0), 2)}T00:00:00Z`);
    nextStart.setUTCDate(nextStart.getUTCDate() + 1);
    assert.equal(r2.vehicles[0].period_from, nextStart.toISOString().slice(0, 10));
  });

  await t.test('รถประจำ/รถทั่วไป: ทีมงานกำหนดค่าสมาชิกเอง · ส่วนแบ่งเจ้าของคิวตามร้อยละที่ตั้ง · จ่ายผ่านผู้อนุมัติ', async () => {
    const S = '/admin/truck-tiers/settings'; const base10 = { monthly_fee: 100, yearly_fee: 1000, regular_monthly_fee: 300, regular_yearly_fee: 3000 };
    await call(L.tok, 'PUT', S, { rates: { '10w': base10 } }, 403);
    assert.equal((await call(ADMIN, 'PUT', S, { rates: { '10w': { ...base10, regular_monthly_fee: -1 } } }, 400)).field, 'regular_monthly_fee');
    const set = await call(ADMIN, 'PUT', S, { rates: { '10w': base10 } });
    assert.deepEqual(set.rates.find((r) => r.wheel_class === '10w'), { wheel_class: '10w', ...base10, entry_fee: 0, regular_entry_fee: null });
    const R1 = await org('Logistics', 'ขนส่งสองแบบ'); const Q = await org('Cooperative', 'เจ้าของคิวตลาด');
    const reg = await veh(R1, `${tag}-ป1`, '10w'); const gen = await veh(R1, `${tag}-ท1`, '10w');
    const queue = async (o, name) => { const q = await call(o.tok, 'POST', '/queue-owner/queues', { name: `${name} ${tag}`, queue_type: 'general', province: 'ระนอง' }, 201); await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q.queue_id}/approve`, {}); return q.queue_id; };
    const q1 = await queue(Q, 'คิวตลาดหนึ่ง'); const q2 = await queue(X, 'คิวตลาดสอง');
    for (const [o, q] of [[Q, q1], [X, q2]]) { const m = (await call(R1.tok, 'POST', `/logistics/queues/${q}/apply`, { vehicle_ids: [reg] }, 201)).results[0]; await call(o.tok, 'POST', `/queue-owner/members/${m.member_id}/decision`, { action: 'approve' }); }
    const mine = await call(R1.tok, 'GET', `${M}/mine`);
    assert.deepEqual(Object.fromEntries(mine.vehicles.map((v) => [v.carrier_vehicle_id, v.truck_tier])), { [reg]: 'regular', [gen]: 'general' });
    assert.equal((await call(ADMIN, 'PUT', '/admin/transport-finance/share-rules', { kind: 'member', target_id: q1, percent: 50 })).ok, true);
    const pay = async (ids, extra) => { const p = await call(R1.tok, 'POST', `${M}/payments`, { plan: 'monthly', periods: 2, vehicle_ids: ids, paid_on: day(0), bank_ref: 'KTB-2001', ...extra }, 201); await call(ADMIN, 'POST', `/admin/carrier-membership/payments/${p.payment_id}/confirm`, {}); return p; };
    const p = await pay([reg, gen]);
    assert.equal(Number(p.amount), 800, '(300 + 100) × 2');
    assert.deepEqual(p.vehicles.map((v) => [v.truck_tier, Number(v.unit_fee)]).sort(), [['general', 100], ['regular', 300]]);
    const sh = (await db.query('SELECT queue_id, org_id, percent::float8 AS percent, amount::float8 AS amount FROM logistics.member_share WHERE payment_id = $1', [p.payment_id])).rows;
    assert.deepEqual(sh, [{ queue_id: q1, org_id: Q.id, percent: 50, amount: 300 }], 'รถอยู่สองคิว แบ่งให้คิวแรกคิวเดียว · รถทั่วไปไม่แบ่ง');
    const own = await call(Q.tok, 'GET', '/transport-finance/shares');
    assert.deepEqual([own.totals.payable, own.shares[0].kind, own.shares[0].fee_amount], [300, 'member', 600]);
    const { source } = { source: await require('../src/lib/sharePolicy').otherSharesSql(db, 'carrier_membership') }; // eslint-disable-line global-require
    assert.equal(Number((await db.query(`SELECT ${source} AS x FROM (SELECT $1::uuid AS source_id) src`, [p.payment_id])).rows[0].x), 300, 'ส่วนของ CEO จังหวัดคิดหลังหักส่วนของเจ้าของคิว');
    // จ่ายส่วนแบ่ง: เตรียม → ไม่อนุมัติ = กลับมารอจ่าย → เตรียมใหม่
    const po = await call(ADMIN, 'POST', '/admin/transport-finance/payouts', { org_id: Q.id, bank_ref: 'PO-1' }, 201); assert.equal(po.amount, 300);
    assert.equal((await call(Q.tok, 'GET', '/transport-finance/shares')).shares[0].state, 'preparing');
    await call(ADMIN, 'POST', `/admin/transport-finance/requests/${po.request_id}/decision`, { approve: false, note: 'เลขบัญชีผิด' });
    assert.equal((await call(Q.tok, 'GET', '/transport-finance/shares')).shares[0].state, 'payable');
    // ทีมงานกำหนดเอง ชนะค่าที่ระบบดูให้ · ล้าง = กลับไปให้ระบบดู
    const V1 = `/admin/truck-tiers/vehicles/${gen}`;
    assert.equal((await call(ADMIN, 'PUT', V1, { tier: 'regular' }, 400)).error, 'reason_required');
    assert.equal((await call(ADMIN, 'PUT', V1, { tier: 'regular', reason: 'รถของตลาดเดิม' })).tier, 'regular');
    assert.equal((await call(ADMIN, 'GET', `/admin/truck-tiers/vehicles?tier=manual&q=${encodeURIComponent(`${tag}-ท1`)}`)).vehicles[0].reason, 'รถของตลาดเดิม');
    assert.equal((await call(ADMIN, 'PUT', V1, { tier: 'auto' })).tier, 'general');
    await call(ADMIN, 'PUT', S, { rates: { '10w': { monthly_fee: 500, yearly_fee: 5000, regular_monthly_fee: '', regular_yearly_fee: '' } } });
    assert.equal((await call(R1.tok, 'GET', `${M}/mine`)).rates['10w'].regular.monthly, 500);
    await db.query(`UPDATE logistics.truck_queue SET status = 'closed' WHERE queue_id = ANY($1::uuid[])`, [[q1, q2]]);
  });

  await t.test('เปิดบังคับ: รถที่ชำระ/ประเภทฟรี/วันผ่อนผัน/ยกเว้น (ตรวจในธุรกรรมแล้ว ROLLBACK)', async () => {
    await db.query('BEGIN');
    try {
      await db.query('UPDATE procurement.carrier_membership_config SET required = true WHERE id');
      assert.equal(await status(L2.id), 'membership_required', 'มีแต่ 10 ล้อที่ยังไม่ชำระ');
      assert.equal(await covered(V.other), false);
      assert.equal(await covered(V.p), true, 'ปิกอัพฟรี');
      assert.equal(await covered(V.none), false, 'ไม่ระบุประเภท');
      assert.equal(await status(L.id), 'member');
      // ไม่นับปิกอัพ (ฟรี) แล้วดูวันหมดอายุของรถที่ชำระ
      await db.query(`UPDATE logistics.carrier_vehicle SET status = 'inactive' WHERE carrier_vehicle_id = $1`, [V.p]);
      await db.query('UPDATE procurement.carrier_vehicle_membership SET paid_until = $2 WHERE org_id = $1', [L.id, day(-7)]);
      assert.equal(await status(L.id), 'member', 'ยังอยู่ในวันผ่อนผัน 7 วัน');
      await db.query('UPDATE procurement.carrier_vehicle_membership SET paid_until = $2 WHERE org_id = $1', [L.id, day(-8)]);
      assert.equal(await status(L.id), 'membership_required');
      assert.equal(await covered(V.six), false);
      await db.query(`INSERT INTO procurement.carrier_membership (org_id, waived, note) VALUES ($1, true, 'พันธมิตร') ON CONFLICT (org_id) DO UPDATE SET waived = true`, [L.id]);
      assert.equal(await status(L.id), 'member', 'ยกเว้นค่าสมาชิก');
      assert.equal((await db.query('SELECT procurement.is_transport_provider($1) AS ok', [L2.id])).rows[0].ok, true);
    } finally {
      await db.query('ROLLBACK');
    }
    assert.equal(await status(L.id), 'member');
  });

  await t.test('ทีมงานระงับ → เสนองานใหม่ไม่ได้ แต่ดูงานที่ได้รับแล้วได้ → เปิดคืน · ตั้งวันหมดอายุรายคันเอง', async () => {
    const U = `/admin/carrier-membership/orgs/${L.id}`;
    assert.equal((await call(ADMIN, 'PUT', U, { status: 'suspended' }, 400)).error, 'note_required');
    assert.equal((await call(ADMIN, 'PUT', U, { waived: true }, 400)).error, 'note_required');
    await call(ADMIN, 'PUT', `/admin/carrier-membership/orgs/${X.id}`, { status: 'active' }, 404);
    const s1 = await call(ADMIN, 'PUT', U, { status: 'suspended', note: 'ร้องเรียนซ้ำ' });
    assert.equal(s1.member_status, 'membership_required');
    assert.equal((await call(L.tok, 'GET', '/procurement/transport/announcements', undefined, 403)).error, 'transport_membership_required');
    await call(L.tok, 'GET', '/procurement/transport/bookings');
    const mine = await call(L.tok, 'GET', `${M}/mine`);
    assert.deepEqual([mine.is_member, mine.suspended], [false, true]);
    assert.equal((await call(ADMIN, 'PUT', U, { status: 'active' })).member_status, 'member');
    await call(L.tok, 'GET', '/procurement/transport/announcements');
    const VU = `/admin/carrier-membership/vehicles/${V.other}`;
    assert.equal((await call(ADMIN, 'PUT', VU, { paid_until: '31/12/2030' }, 400)).error, 'invalid_paid_until');
    const set = await call(ADMIN, 'PUT', VU, { paid_until: '2030-12-31', plan: 'yearly' });
    assert.deepEqual([set.paid_until, set.plan, set.covered], ['2030-12-31', 'yearly', true]);
    const list = await call(ADMIN, 'GET', '/admin/carrier-membership');
    const c2 = list.carriers.find((c) => c.org_id === L2.id);
    assert.deepEqual(c2.vehicles.map((v) => [v.paid_until, v.covered]), [['2030-12-31', true]]);
  });
});
