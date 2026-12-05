/*
 * End-to-end: ระยะ 2 ส่วน B — ห้องเจรจา · แล็บอิสระ · คืนสินค้า · ชี้ขาด · เคลม · คะแนนความเป็นธรรม (grant_group_buy_dispute.sql)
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

test('ข้อโต้แย้งการตรวจรับ: เจรจา · แล็บอิสระ · คืนสินค้า · ชี้ขาด · เคลม · คะแนนความเป็นธรรม', { skip: SKIP, timeout: 150000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const jobs = require('../src/lib/groupBuyJobs');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `dp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `dp-${port}`) },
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
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `D${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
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
  const C = await org('Cooperative', 'สหกรณ์ C');
  const S = await org('InputSupplier', 'ผู้ขาย');
  const addr = (n) => ({ delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง`, delivery_province: 'ขอนแก่น', contact_name: `ผู้จัดการ ${n}`, contact_phone: '0812345678' });

  const notes = {};
  await t.test('เตรียมรอบ: สเปกพร้อมสูตร → ใบส่งสินค้า 3 ราย (ราย 10 ตัน × 15,000)', async () => {
    const spec = await call(ADMIN, 'POST', '/admin/product-specs', {
      spec_code: `UREA-DP${tag.toUpperCase()}`, name: 'ยูเรีย ทดสอบข้อพิพาท', category: 'input_product', unit: 'ตัน',
      parameters: [
        { key: 'N', name: 'ไนโตรเจน', unit: '%', min: 46, deduct_percent: 2, reject_deviation: 1.5 },
        { key: 'MOIST', name: 'ความชื้น', unit: '%', max: 0.5 },
      ],
      price_adjustment: { class_b_max_percent: 1, class_c_max_percent: 3 },
    }, 201);
    await call(ADMIN, 'POST', `/admin/product-specs/${spec.spec_id}/activate`, {});
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `ยูเรีย ข้อพิพาท ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    for (const [o, n] of [[A, 'A'], [B, 'B'], [C, 'C']]) await call(o.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 10, ...addr(n) }, 201);
    const { auction } = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, spec_id: spec.spec_id }, 201);
    await call(S.tok, 'POST', `/procurement/auctions/${auction.auction_id}/bids`, { bid_price: 15000 }, 201);
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [auction.auction_id]);
    const u = `/procurement/group-buys/${gb}/award`;
    await call(A.tok, 'GET', u);
    for (const o of [A, B, C]) await call(o.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(A.tok, 'POST', `${u}/confirm`, {});
    const ann = await call(S.tok, 'GET', `/procurement/group-buy-auctions/${auction.auction_id}`);
    assert.ok(ann.buyers.every((b) => b.fairness && b.fairness.n === 0), 'ผู้ขายเห็นคะแนนผู้ซื้อในประกาศ (ยังไม่มีข้อมูล)');
    for (const [o, k] of [[A, 'A'], [B, 'B'], [C, 'C']]) {
      notes[k] = (await call(o.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.group_buy_id === gb).delivery_note_id;
      await call(S.tok, 'POST', `/procurement/delivery-notes/${notes[k]}/weighings`, { stage: 'origin', net_quantity: 10 }, 201);
      await call(o.tok, 'POST', `/procurement/delivery-notes/${notes[k]}/weighings`, { stage: 'destination', net_quantity: 10 }, 201);
    }
  });

  const q = (tok, k) => call(tok, 'GET', `/procurement/delivery-notes/${notes[k]}/quality`);
  const ev = (tok, k, body, expect = 201) => call(tok, 'POST', `/procurement/delivery-notes/${notes[k]}/dispute/events`, body, expect);

  await t.test('Class D → ห้องเจรจาเปิดเอง · ข้อเสนอราคา/ปฏิเสธ · ตกลงแล็บอิสระ → ผลแล็บผูกพัน', async () => {
    const r = await call(A.tok, 'POST', `/procurement/delivery-notes/${notes.A}/quality-results`, { values: { N: 44.2, MOIST: 0.3 } }, 201);
    assert.equal(r.settlement.status, 'negotiation');
    let v = await q(S.tok, 'A');
    assert.equal(v.dispute.status, 'open');
    assert.equal(v.dispute.opened_by_side, 'system');
    assert.ok(v.counterpart_fairness, 'ผู้ขายเห็นคะแนนผู้ซื้อ');
    assert.equal((await ev(S.tok, 'A', { kind: 'price_proposal', unit_price: 16000, quantity: 10 }, 400)).error, 'invalid_unit_price', 'ห้ามเกินราคาใบสั่งซื้อ');
    const pp = await ev(S.tok, 'A', { kind: 'price_proposal', unit_price: 14000, quantity: 10, message: 'ลดให้ 1,000 บาท/ตัน' });
    await call(S.tok, 'POST', `/procurement/dispute-events/${pp.event_id}/respond`, { accept: true }, 403);
    await call(A.tok, 'POST', `/procurement/dispute-events/${pp.event_id}/respond`, { accept: false }, 400);
    await call(A.tok, 'POST', `/procurement/dispute-events/${pp.event_id}/respond`, { accept: false, note: 'N ต่ำมาก ขอส่งแล็บกลาง' });
    await call(A.tok, 'POST', `/procurement/dispute-events/${pp.event_id}/respond`, { accept: true }, 409);
    const lp = await ev(A.tok, 'A', { kind: 'lab_proposal', lab_name: 'ศูนย์วิเคราะห์ปุ๋ย กรมวิชาการเกษตร', lab_contact: '02-000-0000' });
    await call(S.tok, 'POST', `/procurement/dispute-events/${lp.event_id}/respond`, { accept: true });
    v = await q(A.tok, 'A');
    assert.equal(v.dispute.status, 'lab_pending');
    // ระหว่างรอแล็บ ผลของผู้ซื้อเองไม่เปลี่ยนข้อเสนอ
    const own = await call(A.tok, 'POST', `/procurement/delivery-notes/${notes.A}/quality-results`, { values: { N: 46.5, MOIST: 0.2 } }, 201);
    assert.equal(own.settlement, null);
    // ผลแล็บที่ตกลงกัน (ผู้ขายบันทึกก็ได้): N 45.6 → หัก 0.8% Class B → สิ้นสุดตามสูตร
    const lab = await call(S.tok, 'POST', `/procurement/delivery-notes/${notes.A}/quality-results`, {
      tested_by: 'lab', agreed_lab: true, values: { N: 45.6, MOIST: 0.3 }, report_url: 'https://lab.example.com/r/9',
    }, 201);
    assert.equal(lab.settlement.status, 'accepted');
    assert.equal(lab.settlement.accepted_how, 'lab_binding');
    assert.equal(Number(lab.settlement.adjusted_unit_price), 14880);
    v = await q(A.tok, 'A');
    assert.equal(v.dispute.status, 'resolved');
    assert.equal(v.dispute.resolution, 'lab');
    assert.ok(v.dispute.events.some((e) => e.kind === 'lab_result'));
  });

  await t.test('ผู้ขายขอเจรจาผลหักราคา → ผู้ซื้อเสนอคืนสินค้า 2 ตัน → ผู้ขายยอมรับ → จ่าย 8 ตัน', async () => {
    const r = await call(B.tok, 'POST', `/procurement/delivery-notes/${notes.B}/quality-results`, { values: { N: 45.7, MOIST: 0.3 } }, 201);
    assert.equal(r.settlement.status, 'awaiting_seller');
    await call(S.tok, 'POST', `/procurement/delivery-notes/${notes.B}/quality-decision`, { action: 'dispute', note: 'ผลของเรา N 46.2' });
    assert.equal((await q(B.tok, 'B')).dispute.opened_by_side, 'seller');
    assert.equal((await ev(B.tok, 'B', { kind: 'return_proposal', return_quantity: 11 }, 400)).error, 'invalid_return_quantity');
    const rp = await ev(B.tok, 'B', { kind: 'return_proposal', return_quantity: 2, message: 'คืนกระสอบที่ชื้น 2 ตัน ที่เหลือราคาเดิม', unit_price: 15000 });
    await call(S.tok, 'POST', `/procurement/dispute-events/${rp.event_id}/respond`, { accept: true });
    const v = await q(B.tok, 'B');
    assert.equal(v.settlement.accepted_how, 'returned');
    assert.equal(Number(v.settlement.payable_quantity), 8);
    assert.equal(Number(v.settlement.return_quantity), 2);
    assert.equal(Number(v.settlement.adjusted_amount), 120000);
    assert.equal(v.dispute.resolution, 'returned');
    await call(B.tok, 'POST', '/procurement/goods-receipts', { po_id: (await call(B.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.delivery_note_id === notes.B).po_id, received_quantity: 10, accepted_quantity: 8 }, 201);
  });

  await t.test('ส่งทีมงานชี้ขาด: ห้องเจรจาหยุดรับข้อเสนอ → แอดมินชี้ขาด → สิ้นสุด', async () => {
    await call(C.tok, 'POST', `/procurement/delivery-notes/${notes.C}/quality-results`, { values: { N: 46, MOIST: 1.2 } }, 201);
    assert.equal((await q(C.tok, 'C')).settlement.status, 'negotiation', 'นอกสเปกค่าที่ไม่มีสูตร = D');
    await call(S.tok, 'POST', `/procurement/delivery-notes/${notes.C}/dispute/escalate`, { note: 'x' }, 400);
    await call(S.tok, 'POST', `/procurement/delivery-notes/${notes.C}/dispute/escalate`, { note: 'ผู้ซื้อไม่ตอบข้อเสนอ ขอให้ทีมงานชี้ขาด' });
    assert.equal((await ev(C.tok, 'C', { kind: 'price_proposal', unit_price: 14000, quantity: 10 }, 409)).error, 'dispute_escalated');
    await ev(C.tok, 'C', { kind: 'message', message: 'ส่งรูปความชื้นให้ทีมงานแล้ว' });
    const list = await call(ADMIN, 'GET', '/admin/quality-disputes?status=escalated');
    const d = list.find((x) => x.delivery_note_id === notes.C);
    assert.ok(d && d.events.length >= 3);
    assert.equal((await call(ADMIN, 'POST', `/admin/quality-disputes/${d.dispute_id}/decide`, { unit_price: 15500, quantity: 10, note: 'ชี้ขาดตามหลักฐาน' }, 400)).error, 'invalid_unit_price');
    const s = await call(ADMIN, 'POST', `/admin/quality-disputes/${d.dispute_id}/decide`, { unit_price: 14500, quantity: 10, note: 'ความชื้นเกินจริง ลด 500 บาท/ตัน' });
    assert.equal(s.accepted_how, 'admin_decision');
    assert.equal(Number(s.adjusted_amount), 145000);
    assert.equal((await q(S.tok, 'C')).dispute.resolution, 'admin_decision');
    await call(ADMIN, 'POST', `/admin/quality-disputes/${d.dispute_id}/decide`, { unit_price: 14500, quantity: 10, note: 'ซ้ำอีกครั้ง' }, 409);
  });

  await t.test('เคลมหลังตรวจรับ: ผู้ขายยอมรับบางส่วน → ผู้ซื้อส่งทีมงาน → ชี้ขาด → ปิด · ไม่ตอบใน 7 วัน = ส่งทีมงานอัตโนมัติ', async () => {
    const url = `/procurement/delivery-notes/${notes.A}/claims`;
    await call(S.tok, 'POST', url, { claim_type: 'hidden_defect', reason: 'เม็ดจับก้อน', amount: 1000 }, 403);
    assert.equal((await call(A.tok, 'POST', url, { claim_type: 'hidden_defect', reason: 'เม็ดจับก้อน', amount: 999999 }, 400)).error, 'invalid_claim_amount');
    const c = await call(A.tok, 'POST', url, { claim_type: 'hidden_defect', reason: 'เปิดกระสอบพบเม็ดจับก้อน 20 กระสอบ', amount: 5000, evidence_url: 'https://drive.example.com/photo' }, 201);
    assert.match(c.claim_no, /^CL-\d{8}-/);
    assert.equal((await call(A.tok, 'POST', url, { claim_type: 'other', reason: 'ซ้ำอีกรายการ', amount: 100 }, 409)).error, 'claim_already_open');
    await call(S.tok, 'POST', `/procurement/quality-claims/${c.claim_id}/respond`, { action: 'partial', amount: 2000 }, 400);
    const p = await call(S.tok, 'POST', `/procurement/quality-claims/${c.claim_id}/respond`, { action: 'partial', amount: 2000, note: 'ชดเชยเฉพาะ 8 กระสอบที่ยืนยันได้' });
    assert.equal(p.status, 'partially_accepted');
    await call(A.tok, 'POST', `/procurement/quality-claims/${c.claim_id}/escalate`, { note: 'มีรูปครบ 20 กระสอบ' });
    const d = await call(ADMIN, 'POST', `/admin/quality-claims/${c.claim_id}/decide`, { amount: 3500, note: 'ตรวจรูปแล้ว 14 กระสอบ' });
    assert.equal(d.status, 'decided');
    const closed = await call(A.tok, 'POST', `/procurement/quality-claims/${c.claim_id}/close`, {});
    assert.equal(closed.status, 'closed');
    assert.equal((await q(A.tok, 'A')).claims[0].status, 'closed');
    // เคลมของ B ที่ผู้ขายไม่ตอบ → งานตั้งเวลาส่งทีมงาน
    const cb = await call(B.tok, 'POST', `/procurement/delivery-notes/${notes.B}/claims`, { claim_type: 'shortage', reason: 'นับใหม่ขาด 5 กระสอบ', amount: 3750 }, 201);
    await db.query(`UPDATE procurement.quality_claim SET respond_due_at = now() - interval '1 minute' WHERE claim_id = $1`, [cb.claim_id]);
    const out = await jobs.runSweep();
    assert.ok(out.escalated.claims >= 1);
    assert.equal((await call(ADMIN, 'GET', '/admin/quality-claims?status=escalated')).some((x) => x.claim_id === cb.claim_id), true);
  });

  await t.test('คะแนนความเป็นธรรม: ผู้ขาย (คุณภาพ ข้อพิพาท เคลม การตอบ) · ผู้ซื้อ (เคลมมีมูล จ่ายตรงเวลา)', async () => {
    const f = await call(B.tok, 'GET', `/procurement/fairness?org_ids=${S.id},${A.id}`);
    assert.equal(f[S.id].seller.n, 3);
    assert.equal(f[S.id].seller.disputes, 3);
    assert.equal(f[S.id].seller.claims_upheld, 1);
    assert.ok(f[S.id].seller.score >= 0 && f[S.id].seller.score < 100);
    assert.equal(f[A.id].buyer.n, 1);
    assert.equal(f[A.id].buyer.unfounded_claims, 0);
    const adm = await call(ADMIN, 'GET', '/admin/fairness');
    assert.ok(adm.some((o) => o.org_id === S.id && o.seller.score !== null));
    const aw = await call(A.tok, 'GET', `/procurement/group-buys/${(await db.query('SELECT group_buy_id FROM procurement.group_buy_delivery_note WHERE delivery_note_id = $1', [notes.A])).rows[0].group_buy_id}/award`);
    assert.equal(aw.seller_fairness.n, 3, 'ผู้ซื้อเห็นคะแนนผู้ขายในใบแจ้งต้นทุน');
  });
});
