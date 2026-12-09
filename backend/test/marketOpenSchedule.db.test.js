/*
 * End-to-end: ทีมงานผู้ตั้งตลาดกำหนดวัน-เวลาเปิด/ปิด เลือกผู้ขาย และอีเมลแจ้งผู้ซื้อ + ผู้ขาย (grant_market_open_schedule.sql) — real HTTP API + real PostgreSQL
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

test('ทีมงานตั้งตลาด: กำหนดวัน-เวลาเปิด/ปิด · เลือกผู้ขาย (เฉพาะผู้ที่เชิญเห็น/เสนอได้) · ปิดตามเวลาที่ประกาศ · อีเมลแจ้งผู้ซื้อ + ผู้ขายทุกราย', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool, withServiceRole } = require('../src/db/pool');
  // eslint-disable-next-line global-require
  const MN = require('../src/lib/marketNotify');
  // eslint-disable-next-line global-require
  const mail = require('../src/lib/workosNotify');
  // eslint-disable-next-line global-require
  const { readyTerms } = require('./fixtures/marketReady');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `mks-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { mail.setSender(null); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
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
  async function org(type, name, email = null) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, notify_email) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40', $5)`,
      [id, type, `${name} ${tag}`, `S${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), email],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const C = await org('Cooperative', 'สหกรณ์ตั้งตลาดทดสอบ');
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'Buyer', 'Verified') ON CONFLICT DO NOTHING`, [C.id]);
  const S1 = await org('InputSupplier', 'ผู้ขายปุ๋ยเชิญ', `s1-${tag}@example.com`);
  const S2 = await org('InputSupplier', 'ผู้ขายปุ๋ยไม่เชิญ', `s2-${tag}@example.com`);
  const S3 = await org('InputSupplier', 'ผู้ขายปุ๋ยไม่มีอีเมล');
  const M = await org('Mill', 'โรงสีบทบาทไม่ตรง');
  const sent = [];
  const iso = (mins) => new Date(Date.now() + mins * 60e3).toISOString();
  const rfq = () => call(C.tok, 'POST', '/procurement/rfqs', { title: `ปุ๋ย 16-20-0 ${tag}`, category: 'input_product', quantity: 1000, quantity_unit: 'กระสอบ', target_price: 900, delivery_location: 'โกดังสหกรณ์ อ.เมือง', description: 'ทดสอบ' }, 201);
  const reqAuction = async () => {
    const r = await rfq();
    const a = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: iso(60), bid_visibility: 'live' }, 202);
    return { rfq: r, request_id: a.request_id };
  };
  const notices = async (requestId) => (await db.query(
    'SELECT org_id, recipient, email, status FROM procurement.market_notice WHERE request_id = $1', [requestId],
  )).rows;

  await t.test('อีเมลรับแจ้งเตือนขององค์กร: ตั้ง/แก้/ลบได้ · รูปแบบผิด = 400', async () => {
    assert.equal((await call(C.tok, 'GET', '/organization/notify-email')).notify_email, null);
    assert.equal((await call(C.tok, 'PUT', '/organization/notify-email', { notify_email: 'ไม่ใช่อีเมล' }, 400)).error, 'invalid_email');
    assert.equal((await call(C.tok, 'PUT', '/organization/notify-email', { notify_email: ` Coop-${tag}@Example.com ` })).notify_email, `coop-${tag}@example.com`);
    assert.equal((await call(C.tok, 'GET', '/organization/roles')).notify_email, `coop-${tag}@example.com`);
    assert.equal((await call(S3.tok, 'PUT', '/organization/notify-email', { notify_email: '' })).notify_email, null);
  });

  let A1;
  await t.test('RFQ: ทีมงานดูรายชื่อผู้ขาย · ตรวจเวลา/รายชื่อผิด · อนุมัติเฉพาะผู้ขายที่เลือก', async () => {
    A1 = await reqAuction();
    const list = await call(ADMIN, 'GET', `/admin/market-open-requests/${A1.request_id}/sellers?q=${encodeURIComponent(tag)}`);
    assert.deepEqual(list.roles, ['InputSupplier', 'FeedSupplier']);
    const ids = list.sellers.map((x) => x.org_id);
    assert.ok(ids.includes(S1.id) && ids.includes(S2.id) && ids.includes(S3.id));
    assert.ok(!ids.includes(C.id) && !ids.includes(M.id), 'ไม่รวมผู้ขอ และบทบาทไม่ตรง');
    assert.deepEqual([list.sellers.find((x) => x.org_id === S1.id).has_email, list.sellers.find((x) => x.org_id === S3.id).has_email], [true, false]);
    assert.ok((await call(ADMIN, 'GET', `/admin/market-open-requests/${A1.request_id}/sellers?all=1&q=${encodeURIComponent(tag)}`)).sellers.some((x) => x.org_id === M.id), 'all=1 = ทุกประเภทองค์กร');

    const ap = (b, code) => call(ADMIN, 'POST', `/admin/market-open-requests/${A1.request_id}/approve`, b, code);
    // ข้อมูลต้องครบก่อนเปิดตลาด (grant_market_terms.sql): ยังไม่มีภาพสินค้า + ไม่ได้เชิญผู้ขาย
    const miss = await ap({}, 409);
    assert.equal(miss.error, 'market_setup_incomplete');
    assert.deepEqual(miss.missing, ['product_image', 'invited_sellers']);
    await readyTerms(call, C.tok, A1.request_id);
    assert.deepEqual((await ap({ invite_org_ids: [] }, 409)).missing, ['invited_sellers']);
    assert.equal((await ap({ starts_at: iso(-60) }, 400)).error, 'invalid_starts_at');
    assert.equal((await ap({ starts_at: iso(10), closes_at: iso(12) }, 400)).error, 'invalid_closes_at');
    assert.equal((await ap({ closes_at: iso(60 * 24 * 40) }, 400)).error, 'invalid_closes_at');
    assert.equal((await ap({ invite_org_ids: [C.id] }, 400)).error, 'cannot_invite_requester');
    assert.equal((await ap({ invite_org_ids: [crypto.randomUUID()] }, 400)).error, 'invalid_invited_seller');
    const ok = await ap({ closes_at: iso(180), invite_org_ids: [S1.id], note: 'เชิญผู้ขายในพื้นที่' });
    assert.equal(ok.status, 'approved');
    assert.equal(ok.invited_count, 1);
    assert.ok(Math.abs((new Date(ok.opened_closes_at).getTime() - Date.now()) / 60e3 - 180) <= 1, 'ปิดตามเวลาที่ทีมงานกำหนด');
    assert.deepEqual([ok.notices.buyer, ok.notices.sellers, ok.notices.pending, ok.notices.no_email], [1, 1, 2, 0]);
    A1.auction_id = ok.auction_id;
  });

  await t.test('RFQ เชิญเฉพาะราย: ผู้ที่ไม่ได้รับเชิญไม่เห็น/เสนอไม่ได้ · ผู้ได้รับเชิญเสนอได้ · สหกรณ์ปิดก่อนเวลาไม่ได้', async () => {
    assert.ok((await call(S1.tok, 'GET', '/procurement/auctions?status=open')).some((x) => x.auction_id === A1.auction_id));
    assert.equal((await call(S2.tok, 'GET', '/procurement/auctions?status=open')).some((x) => x.auction_id === A1.auction_id), false);
    await call(S2.tok, 'GET', `/procurement/auctions/${A1.auction_id}`, undefined, 404);
    assert.equal((await call(S2.tok, 'POST', `/procurement/auctions/${A1.auction_id}/bids`, { bid_price: 880 }, 403)).error, 'not_invited_to_auction');
    await call(S1.tok, 'POST', `/procurement/auctions/${A1.auction_id}/bids`, { bid_price: 880 }, 201);
    const d = await call(C.tok, 'GET', `/procurement/auctions/${A1.auction_id}`);
    assert.deepEqual([d.invite_only, d.admin_scheduled], [true, true]);
    const mine = (await call(C.tok, 'GET', '/procurement/auctions/mine')).find((x) => x.auction_id === A1.auction_id);
    assert.deepEqual([mine.invite_only, mine.admin_scheduled, mine.invited_count], [true, true, 1]);
    assert.equal((await call(C.tok, 'POST', `/procurement/auctions/${A1.auction_id}/close`, {}, 409)).error, 'auction_closes_on_schedule');
    const n = await notices(A1.request_id);
    assert.deepEqual(n.map((x) => `${x.recipient}:${x.status}`).sort(), ['buyer:pending', 'seller:pending']);
    assert.equal(n.find((x) => x.recipient === 'seller').org_id, S1.id);
  });

  let A2;
  await t.test('RFQ เวลาเริ่มล่วงหน้า + เชิญ 3 ราย: ผู้ได้รับเชิญเห็นเป็นประกาศล่วงหน้า · ยังเสนอไม่ได้ · แจ้งผู้ได้รับเชิญทุกราย', async () => {
    A2 = await reqAuction();
    await readyTerms(call, ADMIN, A2.request_id);
    const ok = await call(ADMIN, 'POST', `/admin/market-open-requests/${A2.request_id}/approve`, { starts_at: iso(30), closes_at: iso(240), invite_org_ids: [S1.id, S2.id, S3.id] });
    assert.equal(ok.invited_count, 3);
    const s2 = (await call(S2.tok, 'GET', '/procurement/auctions?status=open')).find((x) => x.auction_id === ok.auction_id);
    assert.deepEqual([s2.is_scheduled, s2.invite_only], [true, true]);
    assert.equal((await call(S2.tok, 'POST', `/procurement/auctions/${ok.auction_id}/bids`, { bid_price: 870 }, 409)).error, 'auction_not_started');
    const n = await notices(A2.request_id);
    const by = Object.fromEntries(n.map((x) => [x.org_id, x.status]));
    assert.deepEqual([by[C.id], by[S1.id], by[S2.id], by[S3.id], by[M.id]], ['pending', 'pending', 'pending', 'no_email', undefined]);
    assert.equal(ok.notices.sellers, 3);
    const row = (await call(ADMIN, 'GET', '/admin/market-open-requests?status=approved')).requests.find((x) => x.request_id === A2.request_id);
    assert.ok(row.notices.total >= 4 && row.notices.no_email >= 1);
  });

  let R;
  await t.test('ความต้องการซื้อปุ๋ย: ทีมงานกำหนดเวลา + เชิญเฉพาะราย → ผู้อื่นไม่เห็น/เสนอไม่ได้', async () => {
    const com = await call(C.tok, 'GET', '/ricetrade/commodities');
    const pt = await call(C.tok, 'POST', '/ricetrade/receiving-points', { name: 'โกดังสหกรณ์', address: '1 หมู่ 1 ต.ท่าอิฐ อ.เมืองอุตรดิตถ์', province: 'อุตรดิตถ์', contact_name: 'ฝ่ายจัดหา', contact_phone: '0812345678' }, 201);
    R = await call(C.tok, 'POST', '/ricetrade/requirements', { commodity_id: com.find((c) => c.code === 'FERT-46-0-0').commodity_id, unit_code: 'bag50', quantity: 2000,
      delivery_from: day(0), delivery_to: day(30), duration_minutes: 120, receiving_point_id: pt.point_id, procurement_method: 'reverse_auction', auction_min_decrement: 50, target_price: 16000 }, 201);
    const q = (await call(ADMIN, 'GET', '/admin/market-open-requests?status=pending')).requests.find((x) => x.round_id === R.round_id);
    const cand = await call(ADMIN, 'GET', `/admin/market-open-requests/${q.request_id}/sellers?q=${encodeURIComponent(tag)}`);
    assert.ok(cand.sellers.some((x) => x.org_id === S2.id) && !cand.sellers.some((x) => x.org_id === M.id));
    assert.equal((await call(ADMIN, 'POST', `/admin/market-open-requests/${q.request_id}/approve`, { invite_org_ids: [M.id] }, 400)).error, 'invalid_invited_seller');
    await readyTerms(call, ADMIN, q.request_id);
    const ok = await call(ADMIN, 'POST', `/admin/market-open-requests/${q.request_id}/approve`, { closes_at: iso(300), invite_org_ids: [S2.id] });
    assert.deepEqual([ok.invited_count, ok.notices.buyer, ok.notices.sellers], [1, 1, 1]);
    R.request_id = q.request_id;
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${R.round_id}`);
    assert.deepEqual([d.status, d.invite_only, d.duration_minutes], ['open', true, 300]);
    assert.equal((await call(S1.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === R.round_id), false);
    assert.ok((await call(S2.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === R.round_id));
    await call(S1.tok, 'GET', `/ricetrade/rounds/${R.round_id}`, undefined, 404);
    const offer = { price_basis: 'delivered', unit_price: 15900, max_qty: 100, origin_address: '10 หมู่ 2 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด' };
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${R.round_id}/offer`, offer, 403)).error, 'not_invited');
  });

  await t.test('ส่งอีเมล: ผู้ซื้อ + ผู้ขาย · ผู้ขายตลาดปุ๋ยไม่เห็นชื่อสหกรณ์ · ส่งไม่สำเร็จลองใหม่ 3 ครั้งแล้ว failed · ตลาดปิดแล้ว = expired', async () => {
    mail.setSender(async (m) => { sent.push(m); });
    for (let i = 0; i < 20 && (await withServiceRole((c) => MN.flush(c, { force: true }))) > 0; i += 1) { /* ส่งจนหมดคิว */ }
    const mineMails = sent.filter((m) => [`coop-${tag}@example.com`, `s1-${tag}@example.com`, `s2-${tag}@example.com`].includes(m.to));
    assert.equal(mineMails.filter((m) => m.to === `coop-${tag}@example.com`).length, 3, 'ผู้ซื้อได้ 1 ฉบับต่อตลาด');
    assert.equal(mineMails.filter((m) => m.to === `s1-${tag}@example.com`).length, 2);
    assert.equal(mineMails.filter((m) => m.to === `s2-${tag}@example.com`).length, 2);
    const buyerMail = mineMails.find((m) => m.to === `coop-${tag}@example.com` && /ปุ๋ย 16-20-0/.test(m.subject) && /เฉพาะผู้ขายที่ทีมงานเลือก 1 ราย/.test(m.text));
    assert.ok(buyerMail, 'ผู้ซื้อรู้ว่าเปิดเฉพาะผู้ขายที่เลือก');
    assert.match(buyerMail.subject, /ตลาดประมูลของท่านเปิดแล้ว/);
    // แนบเอกสารประกอบตลาด: PDF ข้อกำหนด + ภาพสินค้า · สรุปมาตรฐาน/เงื่อนไขในเนื้ออีเมล
    assert.deepEqual(buyerMail.attachments.map((a) => a.contentType), ['application/pdf', 'image/png']);
    assert.equal(buyerMail.attachments[0].content.subarray(0, 4).toString(), '%PDF');
    assert.match(buyerMail.text, /มาตรฐานที่ใช้:[\s\S]*พ\.ร\.บ\.ปุ๋ย/);
    assert.match(buyerMail.text, /เงื่อนไขเพิ่มเติม:/);
    const s1Invite = mineMails.find((m) => m.to === `s1-${tag}@example.com` && /ได้รับเชิญ/.test(m.text));
    assert.ok(s1Invite);
    assert.match(s1Invite.subject, /เชิญเสนอราคา/);
    assert.match(s1Invite.text, /สหกรณ์ตั้งตลาดทดสอบ/, 'ประกาศ RFQ แสดงชื่อผู้ประกาศ');
    const s2Round = mineMails.find((m) => m.to === `s2-${tag}@example.com` && /ricetrade/.test(m.text));
    assert.ok(s2Round);
    assert.doesNotMatch(s2Round.text, /สหกรณ์ตั้งตลาดทดสอบ/, 'ตลาดปุ๋ยไม่เปิดชื่อผู้ซื้อ');
    assert.match(s2Round.text, /2,000 กระสอบ 50 กก\. \(100 ตัน\)/);
    assert.deepEqual((await notices(R.request_id)).map((x) => x.status).sort(), ['sent', 'sent']);
    const sum = await call(ADMIN, 'GET', '/admin/market-open-requests?status=approved');
    assert.equal(sum.requests.find((x) => x.request_id === R.request_id).notices.sent, 2);

    // ส่งไม่สำเร็จ: ลองใหม่จนครบ 3 ครั้ง → failed
    await db.query(`UPDATE procurement.market_notice SET status = 'pending', attempts = 0 WHERE request_id = $1 AND org_id = $2`, [R.request_id, S2.id]);
    mail.setSender(async (m) => { if (m.to === `s2-${tag}@example.com`) throw new Error('smtp down'); sent.push(m); });
    for (let i = 0; i < 3; i += 1) await withServiceRole((c) => MN.flush(c, { force: true }));
    const f = (await db.query('SELECT status, attempts, last_error FROM procurement.market_notice WHERE request_id = $1 AND org_id = $2', [R.request_id, S2.id])).rows[0];
    assert.deepEqual([f.status, f.attempts, f.last_error], ['failed', 3, 'smtp down']);
    // ตลาดปิดแล้วยังไม่ได้ส่ง = expired
    await db.query(`UPDATE procurement.market_notice SET status = 'pending', attempts = 0, expires_at = now() - interval '1 minute' WHERE request_id = $1 AND org_id = $2`, [R.request_id, S2.id]);
    await withServiceRole((c) => MN.flush(c, { force: true }));
    assert.equal((await db.query('SELECT status FROM procurement.market_notice WHERE request_id = $1 AND org_id = $2', [R.request_id, S2.id])).rows[0].status, 'expired');
  });
});
