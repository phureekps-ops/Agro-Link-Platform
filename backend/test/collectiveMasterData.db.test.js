/*
 * End-to-end: Collective Procurement ระยะ 1 ส่วน B — real HTTP API + real PostgreSQL
 * (grant_collective_master_data.sql ต่อจาก grant_group_buy_approval.sql)
 *
 * คลังสเปกกลาง (AgroLink): ร่าง → เปิดใช้ → เวอร์ชันใหม่ → เลิกใช้ · เวอร์ชันที่เปิดใช้แล้วแก้ไม่ได้
 * จุดรับของของสหกรณ์: เพิ่ม/แก้/จุดหลัก/เลิกใช้ → เข้าร่วมรอบด้วยจุดรับของ → สำเนาเงื่อนไขไปถึง
 * ประกาศประมูล (ผู้ขาย/ผู้ขนส่ง) และใบส่งสินค้า แม้สหกรณ์แก้โปรไฟล์ภายหลัง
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

test('Collective Procurement ส่วน B: คลังสเปกกลาง + จุดรับของ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `md-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `md-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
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
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `M${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์ A');
  const B = await org('Cooperative', 'สหกรณ์ B');
  const S = await org('InputSupplier', 'ผู้ขาย');

  const code = `FERT-T${tag.toUpperCase()}`;
  const specBody = {
    spec_code: code.toLowerCase(), name: 'ปุ๋ยทดสอบ 15-15-15', category: 'input_product', unit: 'ตัน', pack_size: 'กระสอบ 50 กก.',
    standard_reference: 'ทดสอบ', parameters: [
      { key: 'N', name: 'ไนโตรเจน', unit: '%', min: 15 },
      { key: 'P2O5', name: 'ฟอสเฟต', unit: '%', min: 15 },
    ],
  };
  let v1;
  let v2;

  await t.test('คลังสเปกกลาง: ร่าง → เปิดใช้ → แก้ไม่ได้ → เวอร์ชันใหม่ → เปิดใช้ (v1 เลิกใช้อัตโนมัติ)', async () => {
    const seeds = (await call(ADMIN, 'GET', '/admin/product-specs')).filter((s) => s.spec_code.startsWith('FERT-') && s.version === 1);
    assert.ok(['FERT-46-0-0', 'FERT-15-15-15', 'FERT-16-20-0'].every((c) => seeds.some((s) => s.spec_code === c)), 'มีสเปกตัวอย่าง 3 สูตร');
    // ผู้ใช้ทั่วไปไม่เห็นฉบับร่าง และเรียก API แอดมินไม่ได้
    assert.equal((await call(A.tok, 'GET', '/procurement/product-specs')).some((s) => s.status !== 'active'), false);
    await call(A.tok, 'GET', '/admin/product-specs', undefined, 403);

    assert.equal((await call(ADMIN, 'POST', '/admin/product-specs', { ...specBody, parameters: [{ key: 'N', name: 'x', min: 5, max: 1 }] }, 400)).error, 'invalid_parameter_range');
    assert.equal((await call(ADMIN, 'POST', '/admin/product-specs', { ...specBody, parameters: [{ key: 'N', name: 'a' }, { key: 'N', name: 'b' }] }, 400)).error, 'invalid_parameter_key');
    v1 = await call(ADMIN, 'POST', '/admin/product-specs', specBody, 201);
    assert.equal(v1.spec_code, code);
    assert.equal(v1.version, 1);
    assert.equal(v1.status, 'draft');
    assert.equal((await call(ADMIN, 'POST', '/admin/product-specs', specBody, 409)).error, 'spec_code_exists');
    const edited = await call(ADMIN, 'PUT', `/admin/product-specs/${v1.spec_id}`, { ...specBody, spec_code: 'OTHER', name: 'ปุ๋ยทดสอบ 15-15-15 (แก้)' });
    assert.equal(edited.spec_code, code, 'รหัสสเปกเปลี่ยนไม่ได้');
    assert.equal(edited.name, 'ปุ๋ยทดสอบ 15-15-15 (แก้)');
    await call(A.tok, 'GET', `/procurement/product-specs/${v1.spec_id}`, undefined, 404);

    assert.equal((await call(ADMIN, 'POST', `/admin/product-specs/${v1.spec_id}/activate`, {})).status, 'active');
    assert.equal((await call(ADMIN, 'PUT', `/admin/product-specs/${v1.spec_id}`, specBody, 409)).error, 'spec_version_immutable');
    await assert.rejects(db.query(`UPDATE procurement.product_spec SET parameters = '[]' WHERE spec_id = $1`, [v1.spec_id]), /spec_version_immutable/);
    assert.ok((await call(A.tok, 'GET', '/procurement/product-specs')).some((s) => s.spec_id === v1.spec_id));

    v2 = await call(ADMIN, 'POST', `/admin/product-specs/${v1.spec_id}/new-version`, {}, 201);
    assert.equal(v2.version, 2);
    assert.equal(v2.status, 'draft');
    assert.equal((await call(ADMIN, 'POST', `/admin/product-specs/${v1.spec_id}/new-version`, {}, 409)).error, 'spec_draft_exists');
    await call(ADMIN, 'PUT', `/admin/product-specs/${v2.spec_id}`, {
      ...specBody, parameters: [...specBody.parameters, { key: 'K2O', name: 'โพแทช', unit: '%', min: 15 }],
    });
  });

  let pointA;
  await t.test('จุดรับของ: จุดแรกเป็นจุดหลัก · เปลี่ยนจุดหลัก · ตรวจข้อมูล · ของสหกรณ์อื่นใช้ไม่ได้', async () => {
    const point = {
      name: 'โกดังหลัก', address: '99 หมู่ 4 ตำบลบ้านเป็ด อำเภอเมือง', province: 'ขอนแก่น', contact_name: 'นายโกดัง',
      contact_phone: '089-111-2222', receiving_days: [1, 2, 3, 4, 5, 6], open_time: '07:30', close_time: '15:30',
      max_vehicle: '10w', max_gross_tons: 25, has_weighbridge: true, unload_tons_per_day: 60, notes: 'ห้ามรถพ่วงเข้าซอย',
    };
    assert.equal((await call(A.tok, 'POST', '/procurement/receiving-points', { ...point, open_time: '16:00' }, 400)).error, 'invalid_receiving_hours');
    assert.equal((await call(A.tok, 'POST', '/procurement/receiving-points', { ...point, max_vehicle: 'bus' }, 400)).error, 'invalid_max_vehicle');
    assert.equal((await call(A.tok, 'POST', '/procurement/receiving-points', { ...point, receiving_days: [0] }, 400)).error, 'invalid_receiving_days');
    pointA = await call(A.tok, 'POST', '/procurement/receiving-points', point, 201);
    assert.equal(pointA.is_default, true, 'จุดแรกเป็นจุดหลักอัตโนมัติ');
    assert.deepEqual(pointA.receiving_days, [1, 2, 3, 4, 5, 6]);
    assert.equal(pointA.open_time, '07:30');
    const second = await call(A.tok, 'POST', '/procurement/receiving-points', { ...point, name: 'จุดรับสาขา', is_default: true }, 201);
    let list = await call(A.tok, 'GET', '/procurement/receiving-points');
    assert.deepEqual(list.filter((p) => p.is_default).map((p) => p.point_id), [second.point_id]);
    await call(A.tok, 'POST', `/procurement/receiving-points/${second.point_id}/deactivate`, {});
    list = await call(A.tok, 'GET', '/procurement/receiving-points');
    assert.deepEqual(list.map((p) => [p.point_id, p.is_default]), [[pointA.point_id, true]], 'จุดที่เหลือกลับเป็นจุดหลัก');
    assert.equal((await call(A.tok, 'GET', '/procurement/receiving-points?all=1')).length, 2);
    await call(B.tok, 'PUT', `/procurement/receiving-points/${pointA.point_id}`, point, 404);
    // ผู้ขายไม่ใช่สหกรณ์ → ใช้ API จุดรับของไม่ได้
    await call(S.tok, 'GET', '/procurement/receiving-points', undefined, 403);
  });

  await t.test('รอบรวมออเดอร์ผูกสเปก + เข้าร่วมด้วยจุดรับของ → ประกาศ → ใบส่งสินค้ามีสเปกและเงื่อนไขการรับของ', async () => {
    const open = (extra) => call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: 'ปุ๋ย 15-15-15', min_total_qty: 1,
      closes_at: new Date(Date.now() + 864e5).toISOString(), ...extra,
    }, extra.expect || 201);
    assert.equal((await open({ spec_id: v2.spec_id, expect: 400 })).error, 'spec_not_found', 'สเปกฉบับร่างใช้ไม่ได้');
    assert.equal((await open({ spec_id: v1.spec_id, category: 'produce', expect: 400 })).error, 'spec_category_mismatch');
    const gbRow = await open({ spec_id: v1.spec_id });
    assert.equal(gbRow.target_unit, 'ตัน', 'หน่วยนับตามสเปก');
    const gb = gbRow.group_buy_id;

    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 4, receiving_point_id: pointA.point_id }, 400);
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 6, receiving_point_id: pointA.point_id }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, {
      requested_qty: 4, delivery_address: '12 หมู่ 1 ตำบลท่าพระ อำเภอเมือง', delivery_province: 'ขอนแก่น',
      contact_name: 'ผู้จัดการ B', contact_phone: '0812345678',
    }, 201);
    const mine = (await call(A.tok, 'GET', '/procurement/group-buys/mine')).find((g) => g.group_buy_id === gb);
    assert.equal(mine.my_receiving_point_id, pointA.point_id);
    assert.equal(mine.my_delivery_address, pointA.address);
    assert.equal(mine.my_receiving_snapshot.max_vehicle, '10w');
    assert.equal(mine.spec_code, code);

    // แก้โปรไฟล์หลังเข้าร่วม → รอบนี้ยังใช้สำเนาเดิม
    await call(A.tok, 'PUT', `/procurement/receiving-points/${pointA.point_id}`, {
      ...pointA, max_gross_tons: 30, max_vehicle: 'trailer', lat: null, lng: null,
    });
    const detail = await call(A.tok, 'GET', `/procurement/group-buys/${gb}`);
    assert.equal(detail.spec.spec_code, code);
    assert.equal(detail.myParticipation.receiving_snapshot.max_vehicle, '10w');

    // แอดมินไม่เปลี่ยนสเปกเป็นฉบับร่างได้
    assert.equal((await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, spec_id: v2.spec_id }, 400)).error, 'spec_not_active');
    const { auction, rfqId } = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, bid_visibility: 'sealed' }, 201);
    const rfq = (await db.query('SELECT description FROM procurement.rfq WHERE rfq_id = $1', [rfqId])).rows[0];
    assert.match(rfq.description, new RegExp(`สเปก ${code} v1`));

    const ann = await call(S.tok, 'GET', `/procurement/group-buy-auctions/${auction.auction_id}`);
    assert.equal(ann.spec.spec_code, code);
    assert.equal(ann.spec.parameters.length, 2);
    const annA = ann.buyers.find((b) => b.quantity && Number(b.quantity) === 6);
    assert.equal(annA.receiving_snapshot.has_weighbridge, true);
    assert.equal(annA.receiving_snapshot.open_time, '07:30');
    assert.equal(ann.buyers.find((b) => Number(b.quantity) === 4).receiving_snapshot, null);

    await call(S.tok, 'POST', `/procurement/auctions/${auction.auction_id}/bids`, { bid_price: 16000 }, 201);
    // ปิดตามเวลาเท่านั้น → จำลองหมดเวลา แล้วผู้ขายเปิดหน้าผลประมูล = ปิด/ตัดสินผู้ชนะอัตโนมัติ
    await db.query(
      `UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`,
      [auction.auction_id],
    );
    assert.ok((await call(S.tok, 'GET', '/procurement/group-buy-awards/mine')).some((aw) => aw.group_buy_id === gb));
    const u = `/procurement/group-buys/${gb}/award`;
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    assert.equal((await call(A.tok, 'POST', `${u}/confirm`, {})).delivery_notes, 2);
    const notes = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb);
    const nA = notes.find((n) => Number(n.quantity) === 6);
    assert.equal(nA.receiving_snapshot.max_vehicle, '10w', 'ใบส่งสินค้าใช้เงื่อนไขตอนเข้าร่วม');
    assert.equal(nA.receiving_snapshot.max_gross_tons, 25);
    assert.equal(nA.spec_code, code);
    assert.equal(nA.spec_version, 1);
    assert.equal(notes.find((n) => Number(n.quantity) === 4).receiving_snapshot, null);
  });

  await t.test('เปิดใช้ v2 → v1 เลิกใช้อัตโนมัติ · รอบเดิมยังอ้าง v1 · เลิกใช้แล้วกลับมาเปิดไม่ได้', async () => {
    await call(ADMIN, 'POST', `/admin/product-specs/${v2.spec_id}/activate`, {});
    const all = (await call(ADMIN, 'GET', '/admin/product-specs')).filter((s) => s.spec_code === code);
    assert.deepEqual(all.map((s) => [s.version, s.status]), [[2, 'active'], [1, 'retired']]);
    assert.equal(all.find((s) => s.version === 1).group_buy_count, 1);
    assert.equal((await call(ADMIN, 'POST', `/admin/product-specs/${v1.spec_id}/activate`, {}, 409)).error, 'spec_not_draft');
    // สเปกที่เลิกใช้ยังเปิดดูได้ (ใช้ตรวจรับของรอบเดิม)
    assert.equal((await call(S.tok, 'GET', `/procurement/product-specs/${v1.spec_id}`)).status, 'retired');
    // รอบที่เปิดด้วย v2 แล้ว v2 ถูกเลิกใช้ก่อนแปลง → ยืนยันใช้ v2 ต่อได้ แต่เปลี่ยนไปใช้สเปกที่เลิกใช้อื่นไม่ได้
    const gbX = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: 'ปุ๋ย v2', min_total_qty: 1,
      closes_at: new Date(Date.now() + 864e5).toISOString(), spec_id: v2.spec_id,
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gbX}/join`, { requested_qty: 3, receiving_point_id: pointA.point_id }, 201);
    await call(ADMIN, 'POST', `/admin/product-specs/${v2.spec_id}/retire`, {});
    assert.equal((await call(ADMIN, 'POST', `/admin/product-specs/${v2.spec_id}/retire`, {}, 409)).error, 'spec_not_active');
    const conv = { lead_org_id: A.id, duration_minutes: 60 };
    assert.equal((await call(ADMIN, 'POST', `/admin/group-buys/${gbX}/convert`, { ...conv, spec_id: v1.spec_id }, 400)).error, 'spec_not_active');
    await call(ADMIN, 'POST', `/admin/group-buys/${gbX}/convert`, { ...conv, spec_id: v2.spec_id }, 201);
    // แก้จุดรับของหลังเข้าร่วม → รอบนี้ยังใช้สำเนาตอนเข้าร่วม (max_vehicle เดิมจากการแก้ในขั้นก่อน = trailer)
    const p = (await call(A.tok, 'GET', `/procurement/group-buys/${gbX}`)).myParticipation;
    assert.equal(p.receiving_snapshot.max_vehicle, 'trailer');
  });
});
