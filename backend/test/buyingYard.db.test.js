/*
 * ลานรับซื้อพืชผล: บัญชีเดียวซื้อและขายได้ — ขอสิทธิ์ขาย → ส่วนกลางอนุมัติ → ลงสต็อก ลงขาย และดูยอด (buyer/js/sell.js)
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: local database only' : false);

test('ลานรับซื้อพืชผล: ซื้อและขายด้วยบัญชีเดียว', { skip: SKIP, timeout: 60000 }, async (t) => {
  const { Client } = require('pg'); const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const SECRET = `yd-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, OSRM_URL: '', STORAGE_ROOT: path.join(os.tmpdir(), `yd-${port}`) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); for (let i = 0; i < 150 && !/listening on port/.test(log); i += 1) await new Promise((r) => { setTimeout(r, 100); }); // eslint-disable-line no-await-in-loop
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  const call = async (tok, method, p, body, code = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body && JSON.stringify(body) }); const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { j = txt; } assert.equal(r.status, code, `${method} ${p} → ${txt.slice(0, 300)}`); return j; };
  const org = async (name) => { const id = crypto.randomUUID(); await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'Buyer', $2, $3, 'Verified', 'TH-44')`, [id, `${name} ${tag}`, crypto.randomBytes(8).toString('hex')]); await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'Buyer', 'Verified') ON CONFLICT DO NOTHING`, [id]); return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET) }; };
  const Y = await org('ลานรับซื้อ'); const X = await org('โรงงาน'); const month = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 7);
  const LOT = { product_form: 'paddy', rice_type: 'hom_mali', warehouse_name: 'ลานหลัก', warehouse_address: '99 ถนนสายหลัก', province: 'มหาสารคาม', on_hand: 12.5 };

  // ก่อนได้สิทธิ์: ซื้อได้ ขายไม่ได้
  await call(Y.tok, 'GET', '/buyer/dashboard'); await call(Y.tok, 'GET', `/ricetrade/mill-summary?month=${month}`, undefined, 403); await call(Y.tok, 'POST', '/ricetrade/lots', LOT, 403);
  await call(Y.tok, 'POST', '/organization/roles', { role_type: 'RiceCollector' }, 201); await call(Y.tok, 'GET', `/ricetrade/mill-summary?month=${month}`, undefined, 403); await call(Y.tok, 'POST', '/organization/roles', { role_type: 'RiceCollector' }, 409);
  await db.query(`UPDATE identity.organization_role SET status = 'Verified' WHERE org_id = $1 AND role_type = 'RiceCollector'`, [Y.id]);
  // หลังอนุมัติ: ลงสต็อกและลงขายพืชผลอื่นได้ ยอดเป็นของลานนี้เท่านั้น และยังซื้อได้
  await call(Y.tok, 'POST', '/ricetrade/lots', LOT, 201); const corn = (await db.query(`SELECT commodity_id FROM procurement.commodity WHERE active AND domain = 'feed' ORDER BY sort_order LIMIT 1`)).rows[0];
  await db.query(`INSERT INTO procurement.supply_listing (org_id, commodity_id, unit_code, available_qty, available_tons, warehouse_location, province) VALUES ($1, $2, 'ton', 30, 30, '99 ถนนสายหลัก', 'มหาสารคาม')`, [Y.id, corn.commodity_id]);
  const d = await call(Y.tok, 'GET', `/ricetrade/mill-summary?month=${month}`); assert.deepEqual([Number(d.stock.find((s) => s.product_form === 'paddy').tons), d.listed.items, Number(d.listed.tons), Number(d.sales), Number(d.settled)], [12.5, 1, 30, 0, 0]);
  await call(Y.tok, 'GET', '/ricetrade/market'); await call(Y.tok, 'GET', '/buyer/dashboard'); await call(X.tok, 'GET', `/ricetrade/mill-summary?month=${month}`, undefined, 403);
  // ประเภทเดิม "ผู้รวบรวมข้าว" สมัครใหม่ไม่ได้ แต่บัญชีที่มีอยู่ยังขายได้
  const reg = await fetch(`http://127.0.0.1:${port}/auth/org-register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ org_type: 'RiceCollector', org_name: `ทดสอบ ${tag}`, tax_id: '0105500000000', region_code: 'TH-44' }) }); assert.deepEqual([reg.status, (await reg.json()).error], [400, 'invalid_org_type']);
  await db.query(`UPDATE identity.organization SET org_type = 'RiceCollector' WHERE org_id = $1`, [X.id]); await db.query(`UPDATE identity.organization_role SET role_type = 'RiceCollector' WHERE org_id = $1`, [X.id]); await call(X.tok, 'POST', '/ricetrade/lots', LOT, 201);
  const p = (await call(Y.tok, 'GET', '/auth/my-portals')).portals; assert.ok(JSON.stringify(p).includes('ลานรับซื้อพืชผล'));
});
