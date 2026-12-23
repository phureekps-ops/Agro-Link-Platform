/*
 * End-to-end: ที่ปรึกษาธุรกิจจังหวัด ที่ CEO แต่งตั้ง (grant_provincial_advisor_ad1.sql)
 *  - CEO แต่งตั้งเอง รหัสเชิญใช้ครั้งเดียว · ที่ปรึกษายอมรับเงื่อนไขด้วยบัญชีสมาชิก · เจ้าหน้าที่รัฐเป็นได้เฉพาะกิตติมศักดิ์
 *  - ตัวเลขตามเอกสารข้อเสนอ: ค่าธรรมเนียม 1,000 · จังหวัด 35% ฝั่งซื้อ / 20% ฝั่งขาย · ที่ปรึกษา 20% → 70 / 40
 *  - เฉพาะสมาชิกที่ตนแนะนำ ไม่นับธุรกิจตนเอง คนที่เป็นสมาชิกอยู่ก่อน ช่วงที่ถูกระงับ · จ่ายหลังจังหวัดได้รับเงิน · หักคืนเท่าที่เคยให้
 *  - ฝ่ายบัญชีเห็นเฉพาะรายได้ · ที่ปรึกษาเห็นเฉพาะของตน · ส่วนกลางระงับแล้ว CEO เปิดคืนเองไม่ได้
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

const TERMS = { ack: true, terms_version: 2, official: false };

test('ที่ปรึกษาธุรกิจจังหวัด', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `ad-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ad-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const q = async (s, a) => (await db.query(s, a)).rows;
  const raw = async (s, a) => { await db.query('SET session_replication_role = replica'); try { return await q(s, a); } finally { await db.query('SET session_replication_role = DEFAULT'); } };
  const charges = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill(); await raw('DELETE FROM market.fee_charge WHERE charge_id = ANY($1::uuid[])', [charges.map((x) => x[0])]); await raw('DELETE FROM market.sale WHERE sale_id = ANY($1::uuid[])', [charges.map((x) => x[1])]);
    await raw(`DELETE FROM provincial.share_policy WHERE version_no > 1`); await raw(`UPDATE provincial.share_policy SET active = true, replaced_by = NULL`); await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  const call = async (token, method, p, body, expect = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${txt.slice(0, 300)}`); return JSON.parse(txt);
  };
  const tag = crypto.randomBytes(3).toString('hex'); const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET); const M0 = month(0);
  const org = async (type, name, region) => {
    const id = crypto.randomUUID();
    await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', $5)`, [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), region]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  };
  const person = async (name) => { const id = (await q(`SELECT membership.create_member('individual', $1, 'TH-94', 'TH-94-01', 'main_web', NULL, NULL, NULL) AS id`, [name]))[0].id; return { id, tok: jwt.sign({ subjectType: 'member', subjectId: id }, JWT_SECRET) }; };
  const prov = async (iso) => (await q('SELECT province_code FROM registry.province WHERE iso_code = $1', [iso]))[0].province_code;
  const [PTN, YLA] = [await prov('TH-94'), await prov('TH-95')];
  await q(`UPDATE provincial.territory SET status = 'ended', ended_at = starts_on::timestamp AT TIME ZONE 'Asia/Bangkok', ends_on = starts_on WHERE province_code = ANY($1) AND status <> 'ended'`, [[PTN, YLA]]);
  const A = await org('ProvincialAgent', 'ซีอีโอปัตตานี', 'TH-94'); const B = await org('ProvincialAgent', 'ซีอีโอยะลา', 'TH-95');
  for (const [p, a] of [[PTN, A], [YLA, B]]) await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: p, agent_org_id: a.id, status: 'active', starts_on: `${month(-2)}-01` }), 201);
  await call(ADMIN, 'POST', '/admin/provincial/share-policies', { revenue_type: 'market_fee', mode: 'two_sided', buyer_portion: 50, cap_percent: 100, effective_from: M0 }, 201);
  const share = (a, pct) => call(ADMIN, 'POST', '/admin/provincial/share-rules', { revenue_type: 'market_fee', share_percent: pct, effective_from: month(-2), agent_org_id: a.id }, 201);
  /** ค่าธรรมเนียมตลาดที่ชำระแล้ว (ใส่ตรงในฐาน) · ส่วนแบ่งจังหวัดต่อฝั่ง = ค่าธรรมเนียม × 50% × อัตราของจังหวัด */
  async function fee(buyer, seller, amount, at = new Date().toISOString()) {
    const [s, ch] = [crypto.randomUUID(), crypto.randomUUID()]; charges.push([ch, s]);
    await raw(`INSERT INTO market.sale (sale_id, quote_id, seller_org_id, branch_id, buyer_type, buyer_id, buyer_name, mode, pay_when, status) VALUES ($1, gen_random_uuid(), $2, gen_random_uuid(), 'organization', $3, 'x', 'pickup', 'before', 'completed')`, [s, seller.id, buyer.id]);
    await raw(`INSERT INTO market.fee_charge (charge_id, sale_id, seller_org_id, base_amount, fee_amount, status, due_date, decided_at) VALUES ($1, $2, $3, $4, $5, 'paid', current_date, $6)`, [ch, s, seller.id, amount * 100, amount, at]);
    return ch;
  }
  const joined = async (o, code, a, at = 'now()') => { const i = (await q('SELECT invite_id FROM provincial.invite WHERE code = $1', [code]))[0]; await q(`INSERT INTO provincial.referral (subject_type, subject_id, invite_id, agent_org_id, province_code, created_at) VALUES ('organization', $1, $2, $3, $4, ${at})`, [o.id, i.invite_id, a.id, PTN]); };
  const memberOf = async (id) => (await q(`SELECT member_id FROM membership.member_account WHERE subject_id = $1 AND relation = 'self'`, [id]))[0].member_id;
  const gen = async (a) => (await call(ADMIN, 'POST', '/admin/provincial/statements/generate', { period: M0, agent_org_id: a.id })).results[0].statement_id;
  const settle = async (id) => { await call(ADMIN, 'POST', `/admin/provincial/statements/${id}/approve`, {}); };
  const provincePaid = (id) => call(ADMIN, 'POST', `/admin/provincial/statements/${id}/paid`, { paid_on: new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), bank_ref: 'HQ-1' });
  const staff = async (role) => { const r = await call(A.tok, 'POST', '/agent/team', { full_name: `พนักงาน ${role}`, national_id: String(1e12 + Math.floor(Math.random() * 8e12)), role_code: role }, 201); return jwt.sign({ subjectType: 'organization_member', subjectId: r.member_id }, JWT_SECRET); };
  const view = async (tok, id) => (await call(tok, 'GET', '/membership/advisor')).advisors.find((x) => x.advisor_id === id);
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  const P = await person(`สมชาย ใจดี${tag}`); let av; let code; let link;
  await t.test('CEO แต่งตั้งได้เองภายในเพดาน · รหัสเชิญใช้ครั้งเดียว · พนักงานแต่งตั้งไม่ได้', async () => {
    await share(A, 70); await share(B, 70);
    const base = { province: PTN, name: 'สมชาย ใจดี', kind: 'paid', percent: 20 };
    assert.deepEqual([(await call(A.tok, 'POST', '/agent/advisors', { ...base, percent: 51 }, 409)).error, (await call(A.tok, 'POST', '/agent/advisors', { ...base, percent: '' }, 400)).field], ['over_cap', 'percent']);
    await call(A.tok, 'POST', '/agent/advisors', { ...base, province: YLA }, 404);
    const mg = await staff('agent.manager'); assert.equal((await call(mg, 'POST', '/agent/advisors', base, 403)).perm, 'advisor_manage');
    let r = await call(A.tok, 'POST', '/agent/advisors', base, 201); av = r.advisor.advisor_id; const old = r.code;
    r = await call(A.tok, 'POST', `/agent/advisors/${av}/code`, {}); code = r.code;
    assert.equal((await call(null, 'GET', `/membership/advisor/invite/${old}`, undefined, 404)).error, 'advisor_invite_invalid');
    const o = await call(null, 'GET', `/membership/advisor/invite/${code}`); assert.deepEqual([o.percent, o.kind, o.agent_name], [20, 'paid', A.name]); assert.ok(o.terms.length >= 6);
    await call(B.tok, 'GET', `/agent/advisors/${av}`, undefined, 404);
  });

  await t.test('ตอบรับ: ต้องยอมรับเงื่อนไข · เจ้าหน้าที่รัฐรับส่วนแบ่งไม่ได้ · CEO เป็นที่ปรึกษาเองไม่ได้', async () => {
    assert.equal((await call(P.tok, 'POST', '/membership/advisor/accept', { code, official: false }, 400)).error, 'terms_required');
    assert.equal((await call(P.tok, 'POST', '/membership/advisor/accept', { ...TERMS, code, official: true }, 409)).error, 'official_must_be_honorary');
    assert.equal((await call(B.tok, 'POST', '/membership/advisor/accept', { ...TERMS, code }, 409)).error, 'agent_cannot_be_advisor');
    const r = await call(P.tok, 'POST', '/membership/advisor/accept', { ...TERMS, code });
    const a = r.advisors[0]; link = a.invite_code; assert.match(link, /^PTN-ADVISOR-\d{3}$/); assert.deepEqual([a.status, a.percent, a.invite_code === link], ['active', 20, true]);
    await call(P.tok, 'POST', '/membership/advisor/accept', { ...TERMS, code }, 404);
    const ref = await call(null, 'GET', `/membership/referral/${link}`); assert.deepEqual([ref.valid, ref.advisor.paid], [true, true]);
    assert.match((await call(P.tok, 'GET', `/membership/advisor/${av}/qr?text=${encodeURIComponent(`https://x.co/signup.html?ref=${link}`)}`)).svg, /<svg/); await call(P.tok, 'GET', `/membership/advisor/${av}/qr?text=${encodeURIComponent('https://evil.co')}`, undefined, 400);
    const inv = (await call(A.tok, 'GET', `/agent/invites?province=${PTN}`)); const i = inv.invites.find((x) => x.code === link); assert.ok(!inv.kinds.some((k) => k.code === 'ADVISOR'));
    assert.equal((await call(A.tok, 'POST', `/agent/invites/${i.invite_id}/active`, { active: false }, 409)).error, 'advisor_invite_fixed');
    assert.equal((await call(A.tok, 'POST', '/agent/invites', { province: PTN, label: 'x', kind: 'ADVISOR' }, 400)).field, 'kind');
  });

  let BUY; let SELL; let OWN; let OLD; let FREE; let st; let c1;
  await t.test('ได้เฉพาะรายที่แนะนำ: ผู้ซื้อ 70 · ผู้ขาย 70 · ไม่นับธุรกิจตนเองและคนที่เป็นสมาชิกอยู่ก่อน', async () => {
    [BUY, SELL, OWN, OLD, FREE] = [await org('Buyer', 'ผู้ซื้อแนะนำ', 'TH-94'), await org('InputSupplier', 'ผู้ขายแนะนำ', 'TH-94'), await org('Buyer', 'ร้านของที่ปรึกษา', 'TH-94'), await org('Buyer', 'สมาชิกเดิม', 'TH-94'), await org('InputSupplier', 'ผู้ขายทั่วไป', 'TH-94')];
    for (const o of [BUY, SELL, OWN]) await joined(o, link, A); // eslint-disable-line no-await-in-loop
    await q(`UPDATE membership.member SET created_at = now() - interval '30 days' WHERE member_id = $1`, [await memberOf(OLD.id)]); await joined(OLD, link, A);
    await q(`INSERT INTO membership.member_account (member_id, subject_type, subject_id, relation, proof, linked_by) VALUES ($1, 'organization', $2, 'manages', 'code', 'test')`, [P.id, OWN.id]);
    c1 = await fee(BUY, FREE, 1000); await fee(OWN, FREE, 1000); await fee(OLD, FREE, 1000);
    const est = (await view(P.tok, av)).estimate; assert.deepEqual(est, { count: 1, amount: 70 });
    await fee(OLD, SELL, 1000);
    const l = await call(A.tok, 'GET', '/agent/advisors'); const a = l.advisors.find((x) => x.advisor_id === av);
    assert.deepEqual([a.estimate, a.referred, a.money.due], [{ count: 2, amount: 140 }, 2, 0]);
    st = await gen(A); const d = await call(ADMIN, 'GET', `/admin/provincial/statements/${st}`); assert.equal(d.statement.share_total, 2800, 'ยอดของจังหวัดไม่เปลี่ยน');
    assert.deepEqual((await view(P.tok, av)).estimate, { count: 2, amount: 140 }, 'อยู่ในใบร่างแล้วยอดประมาณการเท่าเดิม');
    assert.equal((await q('SELECT count(*)::int n FROM provincial.advisor_statement WHERE advisor_id = $1', [av]))[0].n, 0);
  });

  await t.test('อนุมัติใบของจังหวัด → ใบที่ปรึกษาออกเอง · ยกเลิกตามกัน · จ่ายได้หลังจังหวัดได้รับเงินและตรวจเอกสารแล้ว', async () => {
    await settle(st); let v = await view(P.tok, av); assert.deepEqual([v.money, v.statements.length, v.statements[0].status, v.estimate.amount], [{ waiting: 140, due: 0, paid: 0 }, 1, 'waiting', 0]);
    await call(ADMIN, 'POST', `/admin/provincial/statements/${st}/void`, { reason: 'ทดสอบยกเลิก' }); assert.equal((await view(P.tok, av)).statements.length, 0);
    st = await gen(A); await settle(st);
    const fin = await staff('agent.finance'); const b = { paid_on: today, bank_ref: 'KTB-1', withheld: 4.2, amount: 140 };
    assert.equal((await call(fin, 'POST', `/agent/advisors/${av}/pay`, b, 409)).error, 'identity_not_checked'); await call(fin, 'POST', `/agent/advisors/${av}/identity`, {});
    assert.equal((await call(fin, 'POST', `/agent/advisors/${av}/pay`, b, 409)).error, 'nothing_to_pay');
    await assert.rejects(q(`UPDATE provincial.advisor_statement SET status = 'paid', payment_id = NULL WHERE advisor_id = $1 AND status = 'issued'`, [av]));
    await provincePaid(st); assert.equal((await call(fin, 'POST', `/agent/advisors/${av}/pay`, { ...b, amount: 999 }, 409)).error, 'amount_changed');
    assert.deepEqual((await call(fin, 'POST', `/agent/advisors/${av}/pay`, b)).payment, { amount: 140, withheld: 4.2, net: 135.8, statements: 1 });
    await call(fin, 'POST', `/agent/advisors/${av}/pay`, b, 409); v = await view(P.tok, av); assert.deepEqual([v.money.paid, v.statements[0].bank_ref, v.statements[0].withheld], [140, 'KTB-1', 4.2]);
    await assert.rejects(q('UPDATE provincial.advisor_statement SET total = 1 WHERE advisor_id = $1', [av])); await assert.rejects(q('DELETE FROM provincial.advisor_statement_line')); await assert.rejects(q('UPDATE provincial.advisor_statement_line SET amount = 1'));
    // ฝ่ายบัญชี: เห็นรายได้ ไม่เห็นข้อมูลจังหวัด
    const me = await call(fin, 'GET', '/agent/me'); assert.equal(me.me.role_th, 'ฝ่ายบัญชี'); await call(fin, 'GET', '/agent/revenue'); await call(fin, 'GET', `/agent/overview?province=${PTN}`, undefined, 403); await call(fin, 'GET', `/agent/members?province=${PTN}`, undefined, 403);
    assert.equal((await call(fin, 'POST', `/agent/advisors/${av}/rate`, { percent: 1 }, 403)).perm, 'advisor_manage');
  });

  await t.test('อัตราใหม่: มีผลเดือนถัดไปหลังรับทราบ · เปลี่ยนข้อเสนอแล้วรับทราบของเก่าไม่ได้', async () => {
    let r = await call(A.tok, 'POST', `/agent/advisors/${av}/rate`, { percent: 10 }); const old = r.advisor.proposed.rate_id; assert.equal(r.advisor.percent, 20);
    r = await call(A.tok, 'POST', `/agent/advisors/${av}/rate`, { percent: 30 }); assert.equal((await call(P.tok, 'POST', `/membership/advisor/${av}/rate`, { rate_id: old }, 409)).error, 'rate_changed');
    const v = (await call(P.tok, 'POST', `/membership/advisor/${av}/rate`, { rate_id: r.advisor.proposed.rate_id })).advisors[0];
    assert.deepEqual([v.percent, Number(v.next_rate.percent), v.next_rate.effective_from, v.proposed], [20, 30, month(1), null]);
  });

  await t.test('หักคืนเท่าที่เคยให้ แม้พ้นตำแหน่งแล้ว · ช่วงที่ถูกระงับไม่นับ · ส่วนกลางระงับแล้ว CEO เปิดเองไม่ได้', async () => {
    assert.equal((await call(ADMIN, 'POST', `/admin/provincial/advisors/${av}/status`, { status: 'suspended', reason: '' }, 400)).field, 'reason');
    await call(ADMIN, 'POST', `/admin/provincial/advisors/${av}/status`, { status: 'suspended', reason: 'ตรวจสอบเรื่องร้องเรียน' });
    assert.equal((await call(null, 'GET', `/membership/referral/${link}`)).valid, false); await fee(BUY, FREE, 500);
    assert.equal((await call(A.tok, 'POST', `/agent/advisors/${av}/status`, { status: 'active' }, 409)).error, 'suspended_by_hq');
    await call(ADMIN, 'POST', `/admin/provincial/advisors/${av}/status`, { status: 'active' }); assert.equal((await call(null, 'GET', `/membership/referral/${link}`)).valid, true);
    await fee(BUY, FREE, 100); assert.deepEqual((await view(P.tok, av)).estimate, { count: 1, amount: 7 });
    await call(P.tok, 'POST', `/membership/advisor/${av}/resign`, {}); await fee(BUY, FREE, 800); // หลังลาออก
    await raw(`UPDATE market.fee_charge SET status = 'reversed' WHERE charge_id = $1`, [c1]);
    const est = (await call(A.tok, 'GET', '/agent/advisors')).advisors.find((x) => x.advisor_id === av); assert.equal(est.status, 'ended');
    // เดือนเดียวกันมีใบแล้ว รายการใหม่เข้าใบเดือนถัดไป — ใช้สูตรตรงกับบรรทัดจริง
    const src = (await q(`SELECT * FROM provincial.statement_line WHERE source_id = $1 AND kind = 'share' AND side = 'buyer' AND NOT voided`, [c1]))[0];
    const s = await q('SELECT * FROM provincial.advisor_split($1, $2)', [A.id, JSON.stringify([{ ref: 'r', kind: 'reversal', revenue_type: 'market_fee', source_id: c1, side: 'buyer', party_type: src.party_type, party_id: src.party_id, recognized_at: src.recognized_at, share_amount: -350 }])]);
    assert.deepEqual(s.map((x) => [x.advisor_id, Number(x.amount)]), [[av, -70]]);
  });

  await t.test('กิตติมศักดิ์: เจ้าหน้าที่รัฐตอบรับได้ ไม่มีส่วนแบ่ง ตั้งอัตราไม่ได้ · เห็นเฉพาะตำแหน่งของตน', async () => {
    const G = await person(`นายอำเภอ ทดสอบ${tag}`); const r = await call(A.tok, 'POST', '/agent/advisors', { province: PTN, name: 'นายอำเภอ', kind: 'honorary', percent: 40 }, 201);
    assert.equal(r.advisor.proposed, null); const v = (await call(G.tok, 'POST', '/membership/advisor/accept', { ...TERMS, code: r.code, official: true })).advisors; assert.deepEqual([v.length, v[0].kind, v[0].percent], [1, 'honorary', null]);
    assert.equal((await call(A.tok, 'POST', `/agent/advisors/${r.advisor.advisor_id}/rate`, { percent: 5 }, 409)).error, 'advisor_honorary');
    const X = await org('Buyer', 'ผู้ซื้อของนายอำเภอ', 'TH-94'); await joined(X, v[0].invite_code, A); await fee(X, FREE, 1000); assert.equal((await view(G.tok, r.advisor.advisor_id)).estimate.amount, 0);
    await call(G.tok, 'POST', `/membership/advisor/${av}/resign`, {}, 404);
    const seen = JSON.stringify(await call(P.tok, 'GET', '/membership/advisor')); assert.ok(!seen.includes(G.id) && !seen.includes('"note"') && seen.includes(BUY.name));
  });

  await t.test('ส่วนกลาง: เห็นทุกจังหวัด · ลดเพดานได้ตั้งแต่เดือนหน้า · อัตราที่สูงกว่าเพดานถูกตัดลงเอง · ต่ออายุเมื่อใกล้หมด', async () => {
    const l = await call(ADMIN, 'GET', '/admin/provincial/advisors'); assert.ok(l.ready && l.advisors.some((x) => x.advisor_id === av)); await call(A.tok, 'GET', '/admin/provincial/advisors', undefined, 403);
    assert.equal((await call(ADMIN, 'POST', '/admin/provincial/advisor-cap', { cap_percent: 5, effective_from: M0 }, 400)).field, 'effective_from');
    const c = await call(ADMIN, 'POST', '/admin/provincial/advisor-cap', { cap_percent: 10, effective_from: month(1), note: 'ทดสอบ' }); assert.deepEqual([c.current, c.next.cap_percent], [50, 10]);
    const P2 = await person(`วิชัย ขยัน${tag}`); const r = await call(A.tok, 'POST', '/agent/advisors', { province: PTN, name: 'วิชัย', kind: 'paid', percent: 40 }, 201); const id = r.advisor.advisor_id;
    const a = (await call(P2.tok, 'POST', '/membership/advisor/accept', { ...TERMS, code: r.code })).advisors[0]; const Y = await org('Buyer', 'ผู้ซื้อวิชัย', 'TH-94'); await joined(Y, a.invite_code, A);
    const at = (n) => new Date(Date.parse(`${month(n)}-15T05:00:00Z`)).toISOString(); const line = (n) => [{ ref: 'x', kind: 'share', revenue_type: 'market_fee', source_id: crypto.randomUUID(), side: 'buyer', party_type: 'organization', party_id: Y.id, recognized_at: at(n), share_amount: 350 }];
    assert.deepEqual((await q('SELECT percent::float p, amount::float a FROM provincial.advisor_split($1, $2)', [A.id, JSON.stringify(line(1))])), [{ p: 10, a: 35 }]);
    assert.equal((await q('SELECT * FROM provincial.advisor_split($1, $2)', [A.id, JSON.stringify(line(14))])).length, 0, 'พ้นอายุ 1 ปีแล้วไม่นับ'); assert.equal((await q('SELECT * FROM provincial.advisor_split($1, $2)', [A.id, JSON.stringify(line(-1))])).length, 0, 'ก่อนตอบรับไม่นับ');
    assert.equal((await q('SELECT * FROM provincial.advisor_split($1, $2)', [A.id, JSON.stringify(line(1).map((x) => ({ ...x, revenue_type: 'insurance_fee' })))])).length, 0, 'ประกันภัยไม่นับ');
    assert.equal((await q('SELECT * FROM provincial.advisor_split($1, $2)', [B.id, JSON.stringify(line(1))])).length, 0, 'ส่วนแบ่งของจังหวัดอื่นไม่เกี่ยว');
    assert.equal((await call(A.tok, 'POST', `/agent/advisors/${id}/renew`, {}, 409)).error, 'not_renewable'); await q(`UPDATE provincial.advisor_term SET ends_on = $2::date + 10 WHERE advisor_id = $1`, [id, today]);
    const n = (await call(A.tok, 'POST', `/agent/advisors/${id}/renew`, {})).advisor; assert.ok(n.ends_on > a.ends_on); assert.equal(n.renewable, false);
    await q('UPDATE provincial.advisor_cap SET active = false WHERE effective_from > $1', [`${M0}-01`]);
  });

  await t.test('ใบแจ้งยอดออกครั้งเดียวต่อรายการ · ฟังก์ชันภายในเรียกจากแอปไม่ได้', async () => {
    const before = (await q('SELECT count(*)::int n FROM provincial.advisor_statement'))[0].n; await q('SELECT provincial.issue_advisor_statements($1)', [st]); assert.equal((await q('SELECT count(*)::int n FROM provincial.advisor_statement'))[0].n, before);
    await db.query('SET ROLE agrolink_app'); await assert.rejects(q('SELECT provincial.issue_advisor_statements($1)', [st]), /permission denied/); await db.query('RESET ROLE');
  });
});
