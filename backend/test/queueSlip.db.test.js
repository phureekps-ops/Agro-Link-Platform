/**
 * ใบแปะกล่องที่ผู้ขายทำเอง (src/lib/queueSlip.js · db/grant_queue_slip_mh5.sql) — รันกับฐานข้อมูลทดสอบในเครื่องเท่านั้น · ยังไม่รัน SQL = ข้อแรกเท่านั้น
 *   PGHOST=... PGPORT=... PGUSER=agrolink PGDATABASE=agrolink_dev DAIRY_DB_TEST=1 node --test test/queueSlip.db.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
test('ใบแปะกล่องที่ผู้ขายทำเอง', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows; const has = (await q(`SELECT to_regclass('logistics.queue_slip') IS NOT NULL AS ok`))[0].ok;
  const SECRET = `sl-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`UPDATE logistics.truck_queue SET status = 'closed' WHERE name LIKE '% ' || $1`, [tag]); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100); // eslint-disable-line no-await-in-loop
  const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const org = (id) => jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET);
  const mkOrg = async (name) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'Logistics', $2, $3, 'Verified', 'TH-74')`, [id, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'Logistics', 'Verified') ON CONFLICT DO NOTHING`, [id]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); return id; };
  const OWN = await mkOrg('คิวมหาชัย'); const Q = org(OWN); const X = org(await mkOrg('คิวคู่แข่ง')); const no = `TQ-${crypto.randomBytes(5).toString('hex')}`;
  const mk = async (owner, num) => (await q(`INSERT INTO logistics.truck_queue (queue_no, owner_org_id, name, queue_type, hub_name, province, dest_provinces, contact_phone, status) VALUES ($1, $2, $3, 'cold', 'ตลาดทะเลไทย', 'สมุทรสาคร', ARRAY['ขอนแก่น','มหาสารคาม'], '0811112222', 'active') RETURNING queue_id`, [num, owner, `คิว ${tag}`]))[0].queue_id;
  const qa = await mk(OWN, no); const G = (u, b, e = 200) => call('', 'POST', `/queue-track/slip/${u}`, b, e); const S = (m, u, b, e = 200, tok = Q) => call(tok, m, `/queue-owner${u}`, b, e); const token = () => crypto.randomBytes(24).toString('base64url');
  const body = (o = {}) => ({ no, sender_name: 'แพปลาเจ๊หมวย', sender_phone: '081-234-5678', receiver_name: 'ร้านซีฟู้ดริมบึง', receiver_phone: '0899999999', receiver_address: 'ตลาดบางลำภู แผง 12', province: 'ขอนแก่น', goods: 'กุ้งขาว 20 กล่อง', boxes: 20, kg: 400, temp: 'chilled', payer: 'receiver', ...o });
  if (!has) { await t.test('ยังไม่รัน SQL: ไม่มีใบแปะกล่อง และใบส่งของใช้ได้เหมือนเดิม', async () => { await G('queue', { no }, 503); await G('save', { token: token(), ...body() }, 503); await S('GET', '/slips/ABCDEFGH', undefined, 503); const a = await call(ADMIN, 'PUT', `/admin/truck-queues/bills/${qa}`, { open: true }); assert.equal(a.queues.find((x) => x.queue_id === qa).slips, undefined); const w = await S('GET', '/bills'); assert.deepEqual(w.slips, []); assert.equal(w.queues[0].slips, undefined); assert.equal((await S('GET', `/bills/customers?queue_id=${qa}`)).slip, null); await S('POST', '/bills', { ...body(), queue_id: qa, request_id: `rq-${tag}-1`, confirm: true, freight: 1600 }); }); return; }

  await t.test('เริ่มที่ปิด ส่วนกลางเปิดทีละคิว แล้วคิวได้ลิงก์ให้ผู้ขาย', async () => {
    await G('queue', { no }, 404); await call(ADMIN, 'PUT', `/admin/truck-queues/bills/${qa}`, { open: true }); await G('queue', { no }, 404); assert.equal((await S('GET', `/bills/customers?queue_id=${qa}`)).slip, null);
    const a = await call(ADMIN, 'PUT', `/admin/truck-queues/bills/${qa}`, { open: true, slips: true }); assert.equal(a.queues.find((x) => x.queue_id === qa).slips, true); const f = await G('queue', { no }); assert.deepEqual([f.phone, f.provinces], ['0811112222', ['ขอนแก่น', 'มหาสารคาม']]);
    const c = await S('GET', `/bills/customers?queue_id=${qa}`); assert.ok(c.slip.url.endsWith(`/queue-slip.html?q=${no}`)); assert.match(c.slip.svg, /^<svg/);
  });
  let tk; let s;
  await t.test('ผู้ขายทำใบโดยไม่มีบัญชี: ข้อมูลไม่ครบไม่รับ · กดซ้ำได้ใบเดียว · แก้ได้ก่อนคิวรับ · QR ไม่มีชื่อหรือเบอร์', async () => {
    tk = token(); assert.equal((await G('save', { token: tk, ...body({ receiver_phone: '1' }) }, 400)).field, 'receiver_phone'); assert.equal((await G('save', { token: tk, ...body({ boxes: 301 }) }, 400)).field, 'boxes'); assert.equal((await G('save', { token: tk, ...body({ province: 'ตรัง' }) }, 400)).error, 'province_not_served'); await G('save', { token: 'short', ...body() }, 404);
    const two = await Promise.all([G('save', { token: tk, ...body() }), G('save', { token: tk, ...body() })]); s = two[0]; assert.equal(s.code, two[1].code); assert.match(s.code, /^[2-9A-HJKMNP-Z]{8}$/); assert.ok(s.url.endsWith(`?c=${s.code}`)); assert.equal((await q('SELECT count(*)::int AS n FROM logistics.queue_slip WHERE queue_id = $1', [qa]))[0].n, 1); assert.ok(!(await q('SELECT token_hash FROM logistics.queue_slip WHERE queue_id = $1', [qa]))[0].token_hash.includes(tk));
    const e = await G('save', { token: tk, ...body({ boxes: 18, note: 'ของแตกง่าย' }), version: s.version }); assert.deepEqual([e.boxes, e.note, e.code, e.freight], [18, 'ของแตกง่าย', s.code, undefined]); await G('save', { token: tk, ...body(), version: s.version }, 409); await G('view', { token: token() }, 404); s = e;
  });
  await t.test('คิวเห็นใบที่รอของเข้า เปิดด้วยรหัส คิวอื่นไม่เห็น', async () => {
    const w = await S('GET', '/bills'); assert.deepEqual([w.queues[0].slips, w.slips.length, w.slips[0].code, w.slips[0].kg], [true, 1, s.code, 400]); assert.equal(w.slips[0].token_hash, undefined);
    const f = await S('GET', `/slips/${s.code.slice(0, 4).toLowerCase()}-${s.code.slice(4)}`); assert.deepEqual([f.receiver_name, f.boxes, f.token_hash], ['ร้านซีฟู้ดริมบึง', 18, undefined]); assert.equal((await S('GET', `/slips/${s.code}`, undefined, 404, X)).error, 'slip_not_found'); await S('GET', '/slips/OOOO0000', undefined, 404); await S('POST', `/slips/${f.slip_id}/refuse`, { reason: 'ไม่ใช่คิวของเรา' }, 409, X); await call('', 'GET', `/queue-owner/slips/${s.code}`, undefined, 401);
  });
  await t.test('บันทึกใบส่งของจากใบแปะกล่อง: ใช้ได้ครั้งเดียว จดจำนวนที่ต่างกัน ผู้ขายเห็นว่าคิวรับแล้วและแก้ต่อไม่ได้', async () => {
    const id = (await S('GET', `/slips/${s.code}`)).slip_id; const mkB = (n) => ({ ...body({ boxes: 17 }), queue_id: qa, request_id: `rq-${tag}-${n}`, confirm: true, freight: 1600, slip_id: id });
    const r = await Promise.all(['a1', 'a2'].map((n) => fetch(`http://127.0.0.1:${port}/queue-owner/bills`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Q}` }, body: JSON.stringify(mkB(n)) }).then(async (x) => [x.status, await x.json()]))); assert.deepEqual(r.map((x) => x[0]).sort(), [200, 409]); const win = r.find((x) => x[0] === 200)[1]; assert.equal(r.find((x) => x[0] === 409)[1].error, 'slip_used');
    assert.equal((await q('SELECT count(*)::int AS n FROM logistics.queue_bill WHERE queue_id = $1', [qa]))[0].n, 1); const ev = (await S('GET', `/bills/${win.bill_id}`)).events.find((x) => x.kind === 'slip'); assert.match(ev.note, /ผู้ขายแจ้ง 18 กล่อง คิวนับได้ 17/); assert.equal((await S('GET', `/slips/${s.code}`, undefined, 409)).bill_no, win.bill_no); assert.equal((await S('GET', '/bills')).slips.length, 0);
    const v = await G('view', { token: tk }); assert.deepEqual([v.status, v.bill_no, v.counted], ['used', win.bill_no, 17]); await G('save', { token: tk, ...body(), version: v.version }, 409); await G('cancel', { token: tk }, 409); assert.ok(!JSON.stringify(v).includes('1600'));
  });
  await t.test('คิวไม่รับ ผู้ขายยกเลิก หมดอายุ และลบเอง · จำกัดจำนวนต่อเบอร์ · ปิดแล้วทำใบใหม่ไม่ได้', async () => {
    const a = token(); const x = await G('save', { token: a, ...body() }); const id = (await S('GET', `/slips/${x.code}`)).slip_id; await S('POST', `/slips/${id}/refuse`, {}, 400); await S('POST', `/slips/${id}/refuse`, { reason: 'รถเต็มแล้ววันนี้' }); assert.deepEqual([(await G('view', { token: a })).status, (await G('view', { token: a })).reason], ['refused', 'รถเต็มแล้ววันนี้']); assert.equal((await S('GET', `/slips/${x.code}`, undefined, 409)).status, 'refused');
    const b = token(); await G('save', { token: b, ...body() }); assert.equal((await G('cancel', { token: b })).status, 'cancelled'); assert.equal((await G('cancel', { token: b })).status, 'cancelled');
    const c = token(); const y = await G('save', { token: c, ...body() }); await q(`UPDATE logistics.queue_slip SET expires_at = now() - interval '1 minute' WHERE code = $1`, [y.code]); assert.equal((await G('view', { token: c })).status, 'expired'); assert.equal((await S('GET', `/slips/${y.code}`, undefined, 409)).status, 'expired');
    await q(`UPDATE logistics.queue_slip SET updated_at = now() - interval '31 days' WHERE code = $1`, [y.code]); await require('../src/lib/queueSlip').purge(db); await G('view', { token: c }, 404); // eslint-disable-line global-require
    await q(`INSERT INTO logistics.queue_slip (code, queue_id, token_hash, sender_name, sender_phone, receiver_name, receiver_phone, receiver_address, province, goods, boxes, kg) SELECT upper(translate(substr(md5(random()::text || g), 1, 8), '01', '23')), $1, md5(random()::text || g) || g, 'ทดสอบ', '0812345678', 'ผู้รับ', '0899999999', 'แผง 1', 'ขอนแก่น', 'กุ้ง', 1, 1 FROM generate_series(1, 60) g`, [qa]); assert.equal((await G('save', { token: token(), ...body() }, 409)).error, 'too_many_slips'); await G('save', { token: token(), ...body({ sender_phone: '0855555555' }) });
    await call(ADMIN, 'PUT', `/admin/truck-queues/bills/${qa}`, { open: true, slips: false }); await G('save', { token: token(), ...body({ sender_phone: '0866666666' }) }, 404); assert.equal((await S('GET', '/bills')).slips.length, 0);
  });
});
