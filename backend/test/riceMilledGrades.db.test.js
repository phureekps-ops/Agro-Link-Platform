/*
 * End-to-end: ชนิดข้าวสารในราคารับซื้อประจำวัน + มาตรฐานสินค้าข้าวส่งออกตามประกาศกระทรวงพาณิชย์ (grant_rice_milled_grades.sql) — real HTTP API + real PostgreSQL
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

test('ราคารับซื้อข้าว: ข้าวเปลือก + ข้าวสารแยกกลุ่มพร้อมมาตรฐานอ้างอิง · เกษตรกรเห็นข้าวสารที่มีผู้ประกาศ · ตลาดข้าวหอมมะลิส่งออกแนบมาตรฐานกระทรวงพาณิชย์', { skip: SKIP, timeout: 90000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `rmg-${crypto.randomBytes(8).toString('hex')}`;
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
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `R${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const B = await org('Buyer', 'โรงสีรับซื้อข้าวสาร');
  const farmerId = crypto.randomUUID();
  await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code) VALUES ($1,$2,$3,$4,'TH-40',50,'active',$5)`,
    [farmerId, crypto.randomBytes(16).toString('hex'), `เกษตรกรดูราคา ${tag}`, `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [farmerId]);
  const FT = jwt.sign({ subjectType: 'farmer', subjectId: farmerId }, JWT_SECRET);

  await t.test('ผู้รับซื้อเห็นข้าวเปลือก 7 ชนิด แล้วตามด้วยข้าวสารครบกลุ่ม · ประกาศราคาข้าวสารได้', async () => {
    const d = await call(B.tok, 'GET', '/buyer/price-quotes');
    const paddy = d.items.filter((x) => x.product_form === 'paddy');
    const milled = d.items.filter((x) => x.product_form === 'milled');
    assert.equal(paddy.length, 7);
    assert.ok(milled.length >= 26);
    assert.ok(d.items.findIndex((x) => x.product_form === 'milled') > d.items.findIndex((x) => x.grade_code === 'GLUTINOUS_SHORT'), 'ข้าวเปลือกก่อนข้าวสาร');
    assert.deepEqual([...new Set(milled.map((x) => x.group_th))], ['ข้าวหอมมะลิ', 'ข้าวหอมปทุมธานี', 'ข้าวขาว', 'ข้าวนึ่ง', 'ข้าวเหนียว', 'ข้าวกล้องและข้าวสี']);
    ['ข้าวหอมมะลิ 100% ชั้น 2', 'ข้าวขาว 5%', 'ปลายข้าวขาวเอวันเลิศ', 'ข้าวนึ่ง 100% สีเข้ม', 'ข้าวเหนียว กข6', 'ข้าวขาวพื้นนุ่ม'].forEach((n) => assert.ok(milled.some((x) => x.name_th === n), n));
    assert.match(milled.find((x) => x.grade_code === 'M_HM100_2').standard_ref, /ข้าวหอมมะลิไทย \(ฉบับที่ 3\) พ\.ศ\. 2559 — ข้าวหอมมะลิไม่น้อยกว่า 92%/);
    await call(B.tok, 'PUT', '/buyer/price-quotes', { quotes: { M_HM100_2: 32500, M_W5: 14200 } });
    const after = await call(B.tok, 'GET', '/buyer/price-quotes');
    assert.equal(Number(after.items.find((x) => x.grade_code === 'M_W5').quoted_price), 14200);
  });

  await t.test('เกษตรกร: ข้าวเปลือกทุกชนิด + ข้าวสารเฉพาะที่มีผู้ประกาศราคา', async () => {
    const g = await call(FT, 'GET', '/farmer/rice-prices');
    assert.equal(g.filter((x) => x.product_form === 'paddy').length, 7);
    const hm = g.find((x) => x.grade_code === 'M_HM100_2');
    assert.ok(hm && hm.quotes.some((q) => q.org_id === B.id));
    assert.equal(hm.group_th, 'ข้าวหอมมะลิ');
    const unquoted = (await db.query(`SELECT grade_code FROM registry.rice_grade_ref g WHERE product_form = 'milled'
      AND NOT EXISTS (SELECT 1 FROM marketplace.buy_price_quote q WHERE q.grade_code = g.grade_code AND q.is_active) LIMIT 1`)).rows[0];
    if (unquoted) assert.equal(g.some((x) => x.grade_code === unquoted.grade_code), false);
  });

  await t.test('คลังมาตรฐาน: ประกาศกระทรวงพาณิชย์ข้าว พ.ศ. 2559 · ข้าวหอมมะลิส่งออกได้มาตรฐานหอมมะลิ + พ.ร.บ.มาตรฐานสินค้าขาออก อัตโนมัติ', async () => {
    const lib = await call(B.tok, 'GET', '/market-terms/standards?q=2559');
    ['มาตรฐานสินค้าข้าว พ.ศ. 2559', 'มาตรฐานสินค้าข้าวหอมมะลิไทย (ฉบับที่ 3) พ.ศ. 2559', 'มาตรฐานสินค้าข้าวหอมไทย พ.ศ. 2559'].forEach((c) => assert.ok(lib.some((x) => x.code === c), c));
    assert.ok(lib.find((x) => x.code === 'มาตรฐานสินค้าข้าวหอมมะลิไทย (ฉบับที่ 3) พ.ศ. 2559').url.startsWith('https://www.dft.go.th/'));
    const old = (await db.query(`SELECT active FROM procurement.market_standard WHERE code = 'มาตรฐานสินค้าข้าว (กระทรวงพาณิชย์)'`)).rows[0];
    if (old) assert.equal(old.active, false, 'รายการเดิมไม่ระบุฉบับถูกแทนที่');
    // เมทช์มาตรฐานจากข้อมูลตลาดข้าว (ไม่ต้องสร้างรอบจริง)
    // eslint-disable-next-line global-require
    const { withServiceRole } = require('../src/db/pool');
    const codes = await withServiceRole(async (c) => (await c.query(
      `SELECT s.code FROM procurement.market_standard s WHERE s.active AND 'rice' = ANY (s.domains)
          AND (cardinality(s.keywords) = 0 OR EXISTS (SELECT 1 FROM unnest(s.keywords) k WHERE $1 ILIKE '%' || k || '%')) ORDER BY s.code`,
      ['ข้าวหอมมะลิ 100% ชั้น 2 hom_mali ส่งออก export'],
    )).rows.map((x) => x.code));
    assert.ok(codes.includes('มาตรฐานสินค้าข้าวหอมมะลิไทย (ฉบับที่ 3) พ.ศ. 2559'));
    assert.ok(codes.includes('พ.ร.บ.มาตรฐานสินค้าขาออก พ.ศ. 2503'));
    assert.ok(codes.includes('มาตรฐานสินค้าข้าว พ.ศ. 2559'));
    assert.ok(!codes.includes('มาตรฐานสินค้าข้าวหอมไทย พ.ศ. 2559'));
  });
});
