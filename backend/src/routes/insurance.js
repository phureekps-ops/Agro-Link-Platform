const express = require('express');

const { requireAuth } = require('../middleware/auth');
const IN = require('../lib/insurance');

/**
 * พอร์ทัลบริษัทประกันภัย ระยะ 1 (db/grant_insurance_i1.sql) · mount ที่ /insurance
 *   ผู้ใช้ = บัญชีองค์กรประเภท InsuranceCompany (หรือมีบทบาท InsuranceCompany) ที่ผ่าน KYB
 *   GET  /insurance/me                              องค์กร + อัตราค่าธรรมเนียม AgroLink + วิธีชำระ + รายชื่อจังหวัด
 *   GET  /insurance/overview                        ตัวเลขรวม
 *   GET  /insurance/products · POST /insurance/products · PUT /insurance/products/:id
 *   POST /insurance/products/:id/status             { status: draft|published|closed }
 *   GET  /insurance/applications?status=            ใบสมัครที่ยื่นมาที่บริษัท
 *   GET  /insurance/applications/:id                รายละเอียด + แปลง/ผลประเมินดาวเทียม (เฉพาะเมื่อผู้ยื่นยินยอม) + ประวัติ
 *   POST /insurance/applications/:id/request-info   { message }
 *   POST /insurance/applications/:id/approve        { premium, offer_terms?, note? }       เสนอเบี้ย — ผู้ยื่นโอนเบี้ยให้บริษัทโดยตรง
 *   POST /insurance/applications/:id/reject         { note }
 *   POST /insurance/applications/:id/issue          { policy_no, starts_on, premium_paid_on, premium_ref }  ยืนยันรับเบี้ย → ออกกรมธรรม์ + ค่าธรรมเนียม AgroLink
 *   GET  /insurance/policies · POST /insurance/policies/:id/cancel { note }
 *   GET  /insurance/claims?status= · GET /insurance/claims/:id · GET /insurance/claims/:id/files/:fileId
 *   POST /insurance/claims/:id/request-info { message } · approve { amount, note? } · reject { note } · paid { paid_on, payment_ref }
 *   GET  /insurance/fees · POST /insurance/fees/:id/report { paid_on, bank_ref, evidence_url?, note? }
 */
const router = express.Router();
router.use(requireAuth);

const { fail, str, db, route, UUID_RE } = IN;
const actor = (org) => `insurer:${org.org_id}`;
const idOf = (req, what) => { const id = str(req.params.id); if (!UUID_RE.test(id)) fail(404, `${what}_not_found`); return id; };

router.get('/me', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const s = await IN.settings(c);
  const provinces = (await c.query('SELECT province_code, province_name_th FROM registry.province ORDER BY province_name_th')).rows;
  return { org: { org_id: org.org_id, org_name: org.org_name }, fee_percent: s.fee_percent, payment_instructions: s.payment_instructions,
    categories: IN.CATEGORY_TH, loss_types: IN.LOSS_TH, provinces };
})));

router.get('/overview', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const q = async (sql) => (await c.query(sql, [org.org_id])).rows[0];
  const products = await q(`SELECT count(*) FILTER (WHERE status = 'published')::int AS published, count(*)::int AS total FROM insurance.product WHERE insurer_org_id = $1`);
  const apps = await q(`SELECT count(*) FILTER (WHERE status IN ('submitted'))::int AS to_review, count(*) FILTER (WHERE status = 'info_requested')::int AS info_requested,
                               count(*) FILTER (WHERE status = 'approved')::int AS awaiting_premium FROM insurance.application WHERE insurer_org_id = $1`);
  const pol = await q(`SELECT count(*) FILTER (WHERE status = 'active' AND ends_on >= current_date)::int AS active, coalesce(sum(premium), 0)::float AS premium_total,
                              coalesce(sum(sum_insured) FILTER (WHERE status = 'active' AND ends_on >= current_date), 0)::float AS sum_insured_active
                         FROM insurance.policy WHERE insurer_org_id = $1`);
  const cl = await q(`SELECT count(*) FILTER (WHERE status IN ('submitted', 'info_requested'))::int AS open, count(*) FILTER (WHERE status = 'approved')::int AS to_pay,
                             coalesce(sum(approved_amount) FILTER (WHERE status = 'paid'), 0)::float AS paid_total FROM insurance.claim WHERE insurer_org_id = $1`);
  const fee = await q(`SELECT coalesce(sum(fee_amount) FILTER (WHERE status = 'due'), 0)::float AS due, count(*) FILTER (WHERE status = 'due')::int AS due_count,
                              count(*) FILTER (WHERE status = 'due' AND due_date < current_date)::int AS overdue FROM insurance.fee_charge WHERE insurer_org_id = $1`);
  const byProvince = (await c.query(
    `SELECT p.province_name_th, count(*)::int AS policies, sum(pl.premium)::float AS premium FROM insurance.policy pl
       LEFT JOIN registry.province p ON p.iso_code = pl.region_code WHERE pl.insurer_org_id = $1 AND pl.status = 'active'
      GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, [org.org_id],
  )).rows;
  return { products, applications: apps, policies: pol, claims: cl, fees: fee, by_province: byProvince };
})));

// ---------- แบบประกัน ----------
router.get('/products', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const rows = (await c.query(
    `SELECT ${IN.PRODUCT_COLS}, (SELECT count(*)::int FROM insurance.application a WHERE a.product_id = p.product_id) AS applications,
            (SELECT count(*)::int FROM insurance.policy pl WHERE pl.product_id = p.product_id) AS policies
       FROM insurance.product p WHERE p.insurer_org_id = $1 ORDER BY p.created_at DESC`, [org.org_id],
  )).rows;
  return { products: rows.map(IN.productOut) };
})));

router.post('/products', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const p = await IN.cleanProduct(c, req.body);
  const row = (await c.query(
    `INSERT INTO insurance.product (insurer_org_id, name, category, commodity_note, perils, description, premium_note, sum_insured_min, sum_insured_max,
                                    term_months, provinces, applicant_types)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING product_id`,
    [org.org_id, p.name, p.category, p.commodity_note, p.perils, p.description, p.premium_note, p.sum_insured_min, p.sum_insured_max,
      p.term_months, p.provinces, p.applicant_types],
  )).rows[0];
  await IN.event(c, 'product', row.product_id, 'created', actor(org));
  return { product_id: row.product_id, status: 'draft' };
}), 201));

async function ownProduct(c, org, id, lock = false) {
  const p = (await c.query(`SELECT * FROM insurance.product WHERE product_id = $1 AND insurer_org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, org.org_id])).rows[0];
  if (!p) fail(404, 'product_not_found');
  return p;
}

router.put('/products/:id', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const id = idOf(req, 'product');
  await ownProduct(c, org, id, true);
  const p = await IN.cleanProduct(c, req.body);
  await c.query(
    `UPDATE insurance.product SET name = $2, category = $3, commodity_note = $4, perils = $5, description = $6, premium_note = $7, sum_insured_min = $8,
            sum_insured_max = $9, term_months = $10, provinces = $11, applicant_types = $12, updated_at = now() WHERE product_id = $1`,
    [id, p.name, p.category, p.commodity_note, p.perils, p.description, p.premium_note, p.sum_insured_min, p.sum_insured_max, p.term_months, p.provinces, p.applicant_types],
  );
  await IN.event(c, 'product', id, 'updated', actor(org));
  return { ok: true };
})));

router.post('/products/:id/status', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const id = idOf(req, 'product');
  const cur = await ownProduct(c, org, id, true);
  const to = str(req.body && req.body.status);
  if (!['draft', 'published', 'closed'].includes(to)) fail(400, 'invalid_input', { field: 'status' });
  if (cur.status === to) return { status: to, unchanged: true };
  await c.query(`UPDATE insurance.product SET status = $2, published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END, updated_at = now() WHERE product_id = $1`, [id, to]);
  await IN.event(c, 'product', id, to, actor(org));
  return { status: to };
})));

// ---------- ใบสมัคร ----------
router.get('/applications', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const st = str(req.query.status);
  if (st && !IN.APP_TH[st]) fail(400, 'invalid_input', { field: 'status' });
  const rows = (await c.query(
    `SELECT ${IN.APP_COLS}, p.name AS product_name, pv.province_name_th,
            CASE a.applicant_type WHEN 'farmer' THEN (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = a.applicant_id)
                 ELSE (SELECT o.org_name FROM identity.organization o WHERE o.org_id = a.applicant_id) END AS applicant_name,
            (SELECT count(*)::int FROM insurance.application_member m WHERE m.application_id = a.application_id) AS members,
            (SELECT count(*)::int FROM insurance.application_unit u WHERE u.application_id = a.application_id) AS units
       FROM insurance.application a JOIN insurance.product p ON p.product_id = a.product_id
       LEFT JOIN registry.province pv ON pv.iso_code = a.region_code
      WHERE a.insurer_org_id = $1 AND ($2 = '' OR a.status = $2)
      ORDER BY CASE a.status WHEN 'submitted' THEN 0 WHEN 'approved' THEN 1 WHEN 'info_requested' THEN 2 ELSE 3 END, a.created_at DESC LIMIT 500`,
    [org.org_id, st],
  )).rows;
  await IN.logAccess(c, 'read', 'insurance.application', null);
  return { applications: rows.map(IN.appOut) };
})));

async function ownApp(c, org, id, lock = false) {
  const a = (await c.query(`SELECT ${IN.APP_COLS} FROM insurance.application a WHERE a.application_id = $1 AND a.insurer_org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, org.org_id])).rows[0];
  if (!a) fail(404, 'application_not_found');
  return a;
}
const needStatus = (cur, allowed) => { if (!allowed.includes(cur.status)) fail(409, 'status_conflict', { current_status: cur.status }); };

router.get('/applications/:id', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const a = await ownApp(c, org, idOf(req, 'application'));
  const withData = IN.consentActive(a);
  const product = (await c.query(`SELECT ${IN.PRODUCT_COLS} FROM insurance.product p WHERE p.product_id = $1`, [a.product_id])).rows[0];
  const out = {
    application: IN.appOut(a), product: IN.productOut(product), applicant: await IN.partyOf(c, a.applicant_type, a.applicant_id),
    members: a.applicant_type === 'organization' ? await IN.membersOf(c, a.application_id) : [],
    units: await IN.unitsOf(c, a.application_id, withData), data_shared: withData, events: await IN.events(c, 'application', a.application_id),
    policy: (await c.query(`SELECT ${IN.POLICY_COLS} FROM insurance.policy pl WHERE pl.application_id = $1`, [a.application_id])).rows.map(IN.policyOut)[0] || null,
  };
  await IN.logAccess(c, 'read', withData ? 'insurance.application_data' : 'insurance.application', a.application_id);
  return out;
})));

router.post('/applications/:id/request-info', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const a = await ownApp(c, org, idOf(req, 'application'), true);
  needStatus(a, ['submitted', 'info_requested']);
  const msg = IN.text(req.body, 'message', { min: 5, max: 1000, required: true });
  await c.query(`UPDATE insurance.application SET status = 'info_requested', info_request = $2, updated_at = now() WHERE application_id = $1`, [a.application_id, msg]);
  await IN.event(c, 'application', a.application_id, 'info_requested', actor(org), msg);
  return { status: 'info_requested' };
})));

router.post('/applications/:id/approve', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const a = await ownApp(c, org, idOf(req, 'application'), true);
  needStatus(a, ['submitted', 'info_requested']);
  const premium = IN.money(req.body, 'premium', { required: true });
  if (premium >= a.sum_insured) fail(400, 'invalid_input', { field: 'premium' });
  const terms = IN.text(req.body, 'offer_terms', { max: 1000 });
  const note = IN.text(req.body, 'note', { max: 1000 });
  await c.query(
    `UPDATE insurance.application SET status = 'approved', premium = $2, offer_terms = $3, decision_note = $4, decided_at = now(), updated_at = now() WHERE application_id = $1`,
    [a.application_id, premium, terms, note],
  );
  await IN.event(c, 'application', a.application_id, 'approved', actor(org), `เบี้ย ${premium} บาท${note ? ` · ${note}` : ''}`);
  return { status: 'approved', premium };
})));

router.post('/applications/:id/reject', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const a = await ownApp(c, org, idOf(req, 'application'), true);
  needStatus(a, ['submitted', 'info_requested', 'approved']);
  const note = IN.text(req.body, 'note', { min: 5, max: 1000, required: true });
  await c.query(`UPDATE insurance.application SET status = 'rejected', decision_note = $2, decided_at = now(), updated_at = now() WHERE application_id = $1`, [a.application_id, note]);
  await IN.event(c, 'application', a.application_id, 'rejected', actor(org), note);
  return { status: 'rejected' };
})));

/** ยืนยันรับเบี้ย → ออกกรมธรรม์ + ค่าธรรมเนียม AgroLink (ถ้าอัตรา > 0) */
router.post('/applications/:id/issue', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const a = await ownApp(c, org, idOf(req, 'application'), true);
  needStatus(a, ['approved']);
  const policyNo = IN.text(req.body, 'policy_no', { min: 3, max: 40, required: true });
  const startsOn = IN.date(req.body, 'starts_on');
  const paidOn = IN.date(req.body, 'premium_paid_on');
  if (paidOn > IN.bkkToday()) fail(400, 'invalid_input', { field: 'premium_paid_on' });
  const ref = IN.text(req.body, 'premium_ref', { min: 3, max: 80, required: true });
  if ((await c.query('SELECT 1 FROM insurance.policy WHERE insurer_org_id = $1 AND policy_no = $2', [org.org_id, policyNo])).rowCount) fail(409, 'policy_no_taken');
  const product = (await c.query('SELECT term_months FROM insurance.product WHERE product_id = $1', [a.product_id])).rows[0];
  const party = await IN.partyOf(c, a.applicant_type, a.applicant_id);
  const region = (party && party.region_code) || a.region_code;
  const pol = (await c.query(
    `INSERT INTO insurance.policy (policy_no, application_id, product_id, insurer_org_id, holder_type, holder_id, region_code, sum_insured, premium,
                                   starts_on, ends_on, premium_paid_on, premium_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, ($10::date + make_interval(months => $11))::date, $12, $13)
     RETURNING policy_id, to_char(ends_on, 'YYYY-MM-DD') AS ends_on`,
    [policyNo, a.application_id, a.product_id, org.org_id, a.applicant_type, a.applicant_id, region, a.sum_insured, a.premium,
      startsOn, product.term_months, paidOn, ref],
  )).rows[0];
  await c.query(`UPDATE insurance.application SET status = 'issued', updated_at = now() WHERE application_id = $1`, [a.application_id]);
  await IN.event(c, 'application', a.application_id, 'issued', actor(org), `กรมธรรม์ ${policyNo}`);
  await IN.event(c, 'policy', pol.policy_id, 'issued', actor(org), `รับเบี้ย ${a.premium} บาท อ้างอิง ${ref}`);
  const s = await IN.settings(c);
  let fee = null;
  const amount = IN.r2((a.premium * s.fee_percent) / 100);
  if (amount > 0) {
    const no = await IN.nextNo(c, 'fee_seq', 'INS-F');
    fee = (await c.query(
      `INSERT INTO insurance.fee_charge (charge_no, policy_id, insurer_org_id, region_code, base_amount, fee_percent, fee_amount, due_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, current_date + $8::int) RETURNING charge_id, charge_no, fee_amount::float AS fee_amount, to_char(due_date, 'YYYY-MM-DD') AS due_date`,
      [no, pol.policy_id, org.org_id, region, a.premium, s.fee_percent, amount, s.due_days],
    )).rows[0];
    await IN.event(c, 'fee', fee.charge_id, 'created', 'system', `${s.fee_percent}% ของเบี้ย ${a.premium} บาท`);
  }
  return { policy_id: pol.policy_id, policy_no: policyNo, ends_on: pol.ends_on, fee };
})));

// ---------- กรมธรรม์ ----------
router.get('/policies', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const rows = (await c.query(
    `SELECT ${IN.POLICY_COLS}, p.name AS product_name, a.application_no, pv.province_name_th,
            CASE pl.holder_type WHEN 'farmer' THEN (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = pl.holder_id)
                 ELSE (SELECT o.org_name FROM identity.organization o WHERE o.org_id = pl.holder_id) END AS holder_name,
            (SELECT count(*)::int FROM insurance.claim cl WHERE cl.policy_id = pl.policy_id) AS claims
       FROM insurance.policy pl JOIN insurance.product p ON p.product_id = pl.product_id JOIN insurance.application a ON a.application_id = pl.application_id
       LEFT JOIN registry.province pv ON pv.iso_code = pl.region_code
      WHERE pl.insurer_org_id = $1 ORDER BY pl.created_at DESC LIMIT 1000`, [org.org_id],
  )).rows;
  return { policies: rows.map(IN.policyOut) };
})));

router.post('/policies/:id/cancel', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const id = idOf(req, 'policy');
  const pl = (await c.query('SELECT status FROM insurance.policy WHERE policy_id = $1 AND insurer_org_id = $2 FOR UPDATE', [id, org.org_id])).rows[0];
  if (!pl) fail(404, 'policy_not_found');
  if (pl.status !== 'active') fail(409, 'status_conflict', { current_status: pl.status });
  const note = IN.text(req.body, 'note', { min: 5, max: 500, required: true });
  await c.query(`UPDATE insurance.policy SET status = 'cancelled', cancelled_at = now(), cancel_note = $2 WHERE policy_id = $1`, [id, note]);
  await IN.event(c, 'policy', id, 'cancelled', actor(org), note);
  return { status: 'cancelled' };
})));

// ---------- เคลม ----------
const CLAIM_LIST = `SELECT ${IN.CLAIM_COLS}, pl.policy_no, pl.holder_type, pl.holder_id, pl.sum_insured::float AS sum_insured, p.name AS product_name,
         CASE pl.holder_type WHEN 'farmer' THEN (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = pl.holder_id)
              ELSE (SELECT o.org_name FROM identity.organization o WHERE o.org_id = pl.holder_id) END AS holder_name,
         (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = cl.member_farmer_id) AS member_name,
         (SELECT count(*)::int FROM insurance.claim_file cf WHERE cf.claim_id = cl.claim_id) AS files
    FROM insurance.claim cl JOIN insurance.policy pl ON pl.policy_id = cl.policy_id JOIN insurance.product p ON p.product_id = pl.product_id`;

router.get('/claims', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const st = str(req.query.status);
  if (st && !IN.CLAIM_TH[st]) fail(400, 'invalid_input', { field: 'status' });
  const rows = (await c.query(
    `${CLAIM_LIST} WHERE cl.insurer_org_id = $1 AND ($2 = '' OR cl.status = $2)
      ORDER BY CASE cl.status WHEN 'submitted' THEN 0 WHEN 'approved' THEN 1 WHEN 'info_requested' THEN 2 ELSE 3 END, cl.created_at DESC LIMIT 500`,
    [org.org_id, st],
  )).rows;
  return { claims: rows.map(IN.claimOut) };
})));

async function ownClaim(c, org, id, lock = false) {
  const x = (await c.query(
    `SELECT ${IN.CLAIM_COLS}, pl.sum_insured::float AS sum_insured FROM insurance.claim cl JOIN insurance.policy pl ON pl.policy_id = cl.policy_id
      WHERE cl.claim_id = $1 AND cl.insurer_org_id = $2 ${lock ? 'FOR UPDATE OF cl' : ''}`, [id, org.org_id],
  )).rows[0];
  if (!x) fail(404, 'claim_not_found');
  return x;
}

router.get('/claims/:id', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const id = idOf(req, 'claim');
  await ownClaim(c, org, id);
  const x = (await c.query(`${CLAIM_LIST} WHERE cl.claim_id = $1`, [id])).rows[0];
  const pol = (await c.query(`SELECT ${IN.POLICY_COLS} FROM insurance.policy pl WHERE pl.policy_id = $1`, [x.policy_id])).rows[0];
  const app = (await c.query(`SELECT ${IN.APP_COLS} FROM insurance.application a WHERE a.application_id = $1`, [pol.application_id])).rows[0];
  const withData = IN.consentActive(app);
  const out = {
    claim: IN.claimOut(x), policy: IN.policyOut(pol), holder: await IN.partyOf(c, pol.holder_type, pol.holder_id),
    files: await IN.claimFiles(c, id), events: await IN.events(c, 'claim', id),
    units: await IN.unitsOf(c, pol.application_id, withData), data_shared: withData,
    other_claims: (await c.query(`SELECT claim_no, status, to_char(loss_date, 'YYYY-MM-DD') AS loss_date, approved_amount::float AS approved_amount
                                    FROM insurance.claim WHERE policy_id = $1 AND claim_id <> $2 ORDER BY created_at`, [x.policy_id, id])).rows,
  };
  await IN.logAccess(c, 'read', withData ? 'insurance.claim_data' : 'insurance.claim', id);
  return out;
})));

router.get('/claims/:id/files/:fileId', IN.fileRoute((req, res) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const id = idOf(req, 'claim');
  await ownClaim(c, org, id);
  await IN.logAccess(c, 'read', 'insurance.claim_file', id);
  return IN.sendClaimFile(c, res, id, req.params.fileId);
})));

router.post('/claims/:id/request-info', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const x = await ownClaim(c, org, idOf(req, 'claim'), true);
  needStatus(x, ['submitted', 'info_requested']);
  const msg = IN.text(req.body, 'message', { min: 5, max: 1000, required: true });
  await c.query(`UPDATE insurance.claim SET status = 'info_requested', info_request = $2, updated_at = now() WHERE claim_id = $1`, [x.claim_id, msg]);
  await IN.event(c, 'claim', x.claim_id, 'info_requested', actor(org), msg);
  return { status: 'info_requested' };
})));

router.post('/claims/:id/approve', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const x = await ownClaim(c, org, idOf(req, 'claim'), true);
  needStatus(x, ['submitted', 'info_requested']);
  const amount = IN.money(req.body, 'amount', { required: true });
  if (amount > x.sum_insured) fail(400, 'invalid_input', { field: 'amount', max: x.sum_insured });
  const note = IN.text(req.body, 'note', { max: 1000 });
  await c.query(`UPDATE insurance.claim SET status = 'approved', approved_amount = $2, decision_note = $3, decided_at = now(), updated_at = now() WHERE claim_id = $1`, [x.claim_id, amount, note]);
  await IN.event(c, 'claim', x.claim_id, 'approved', actor(org), `อนุมัติ ${amount} บาท${note ? ` · ${note}` : ''}`);
  return { status: 'approved', approved_amount: amount };
})));

router.post('/claims/:id/reject', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const x = await ownClaim(c, org, idOf(req, 'claim'), true);
  needStatus(x, ['submitted', 'info_requested']);
  const note = IN.text(req.body, 'note', { min: 5, max: 1000, required: true });
  await c.query(`UPDATE insurance.claim SET status = 'rejected', decision_note = $2, decided_at = now(), updated_at = now() WHERE claim_id = $1`, [x.claim_id, note]);
  await IN.event(c, 'claim', x.claim_id, 'rejected', actor(org), note);
  return { status: 'rejected' };
})));

router.post('/claims/:id/paid', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const x = await ownClaim(c, org, idOf(req, 'claim'), true);
  needStatus(x, ['approved']);
  const paidOn = IN.date(req.body, 'paid_on');
  if (paidOn > IN.bkkToday()) fail(400, 'invalid_input', { field: 'paid_on' });
  const ref = IN.text(req.body, 'payment_ref', { min: 3, max: 80, required: true });
  await c.query(`UPDATE insurance.claim SET status = 'paid', paid_on = $2, payment_ref = $3, updated_at = now() WHERE claim_id = $1`, [x.claim_id, paidOn, ref]);
  await IN.event(c, 'claim', x.claim_id, 'paid', actor(org), `จ่าย ${x.approved_amount} บาท อ้างอิง ${ref}`);
  return { status: 'paid' };
})));

// ---------- ค่าธรรมเนียม AgroLink ----------
router.get('/fees', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const rows = (await c.query(
    `SELECT fc.charge_id, fc.charge_no, fc.policy_id, pl.policy_no, fc.base_amount::float AS base_amount, fc.fee_percent::float AS fee_percent,
            fc.fee_amount::float AS fee_amount, fc.status, to_char(fc.due_date, 'YYYY-MM-DD') AS due_date, to_char(fc.paid_on, 'YYYY-MM-DD') AS paid_on,
            fc.bank_ref, fc.evidence_url, fc.report_note, fc.reported_at, fc.decided_at, fc.decision_note, fc.created_at
       FROM insurance.fee_charge fc JOIN insurance.policy pl ON pl.policy_id = fc.policy_id
      WHERE fc.insurer_org_id = $1 ORDER BY CASE fc.status WHEN 'due' THEN 0 WHEN 'reported' THEN 1 ELSE 2 END, fc.due_date, fc.created_at DESC LIMIT 1000`, [org.org_id],
  )).rows.map((r) => ({ ...r, status_th: IN.FEE_TH[r.status] }));
  const s = await IN.settings(c);
  return { fees: rows, fee_percent: s.fee_percent, payment_instructions: s.payment_instructions };
})));

router.post('/fees/:id/report', route((req) => db(req, async (c) => {
  const org = await IN.insurer(c, req);
  const id = idOf(req, 'charge');
  const fc = (await c.query('SELECT status FROM insurance.fee_charge WHERE charge_id = $1 AND insurer_org_id = $2 FOR UPDATE', [id, org.org_id])).rows[0];
  if (!fc) fail(404, 'charge_not_found');
  if (fc.status !== 'due') fail(409, 'status_conflict', { current_status: fc.status });
  const paidOn = IN.date(req.body, 'paid_on');
  if (paidOn > IN.bkkToday()) fail(400, 'invalid_input', { field: 'paid_on' });
  const ref = IN.text(req.body, 'bank_ref', { min: 3, max: 80, required: true });
  const url = IN.text(req.body, 'evidence_url', { max: 500 });
  if (url && !/^https:\/\/\S+$/.test(url)) fail(400, 'invalid_input', { field: 'evidence_url' });
  const note = IN.text(req.body, 'note', { max: 500 });
  await c.query(
    `UPDATE insurance.fee_charge SET status = 'reported', paid_on = $2, bank_ref = $3, evidence_url = $4, report_note = $5, reported_at = now() WHERE charge_id = $1`,
    [id, paidOn, ref, url, note],
  );
  await IN.event(c, 'fee', id, 'reported', actor(org), ref);
  return { status: 'reported' };
})));

// Attestation of existing cargo cover, scoped to the insurer selected by the shipper.
router.get('/cargo-trips', route(req => db(req, async c => {
  const org = await IN.insurer(c,req);
  return (await c.query(`SELECT job_id,job_no,cargo_desc,origin_province,dest_province,weight_tons,
    to_char(pickup_date,'YYYY-MM-DD') AS day,pickup_time_from,pickup_time_to,duration_min,status,
    quote->'insuredReturn' AS cover FROM procurement.transport_job
    WHERE quote->'insuredReturn'->>'insurer'=$1 AND status <> 'cancelled'
    ORDER BY ((quote->'insuredReturn'->>'status')='pending') DESC,updated_at DESC LIMIT 200`,[org.org_id])).rows;
})));
router.post('/cargo-trips/:id', route(req => db(req, c => require('../lib/logisticsCommon').txn(c,async () => {
  const org = await IN.insurer(c,req);
  return require('../lib/insuredReturn').review(c,org.org_id,idOf(req,'job'),req.body||{});
}))));

module.exports = router;
