const express = require('express');

const { requireAuth } = require('../middleware/auth');
const IN = require('../lib/insurance');

/**
 * ผู้ยื่นขอประกันภัย (db/grant_insurance_i1.sql) · mount ที่ /insure
 *   ผู้ใช้ = เกษตรกร (ยื่นเอง) หรือ บัญชีองค์กรสหกรณ์ที่ผ่าน KYB (ยื่นแบบกลุ่มแทนสมาชิก) · บัญชีพนักงานรายคนยื่นแทนไม่ได้
 *   GET  /insure/me                               ผู้ยื่น + แปลงของตน (เกษตรกร) / สมาชิกและแปลงของสมาชิก (สหกรณ์)
 *   GET  /insure/products?category=               แบบประกันที่เปิดรับ ตรงกับประเภทผู้ยื่นและจังหวัด
 *   POST /insure/applications                     { product_id, sum_insured, area_rai?, desired_start?, note?, unit_ids[], members[{farmer_id, sum_insured?}], consent_data }
 *   GET  /insure/applications                     ใบสมัครของฉัน + กรมธรรม์ + เคลม
 *   POST /insure/applications/:id/reply           { message }   ตอบเมื่อบริษัทขอข้อมูลเพิ่ม → กลับไปรอพิจารณา
 *   POST /insure/applications/:id/cancel
 *   POST /insure/applications/:id/consent         { consent: true|false }   ให้/ถอนความยินยอมเปิดข้อมูลแปลงและผลประเมินดาวเทียม
 *   POST /insure/claims                           { policy_id, loss_date, loss_type, description, estimated_loss?, member_farmer_id? }
 *   POST /insure/claims/:id/files                 { content_type, file_base64, filename }  ภาพ/PDF ≤ 5 MB สูงสุด 6 ไฟล์
 *   GET  /insure/claims/:id/files/:fileId
 *   POST /insure/claims/:id/reply { message } · POST /insure/claims/:id/withdraw
 */
const router = express.Router();
router.use(requireAuth);

const { fail, str, db, route, UUID_RE } = IN;
const actor = (me) => `${me.type}:${me.id}`;
const idOf = (req, what) => { const id = str(req.params.id); if (!UUID_RE.test(id)) fail(404, `${what}_not_found`); return id; };

async function unitsOfFarmers(c, farmerIds) {
  if (!farmerIds.length) return [];
  return (await c.query(
    `SELECT u.unit_id, u.owner_farmer_id, u.unit_type, u.area_rai::float AS area_rai, u.commodity_code, cr.name_th AS commodity_th, u.season_id
       FROM registry.production_unit u LEFT JOIN registry.commodity_ref cr ON cr.commodity_code = u.commodity_code
      WHERE u.owner_farmer_id = ANY($1::uuid[]) AND u.status = 'active' ORDER BY u.created_at`, [farmerIds],
  )).rows;
}
async function coopMembers(c, orgId) {
  return (await c.query(
    `SELECT f.farmer_id, f.full_name, r.member_no FROM identity.farmer_org_relationship r JOIN identity.farmer f ON f.farmer_id = r.farmer_id
      WHERE r.org_id = $1 AND r.status = 'active' ORDER BY f.full_name LIMIT 2000`, [orgId],
  )).rows;
}

router.get('/me', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const prov = (await c.query('SELECT province_code, province_name_th FROM registry.province WHERE iso_code = $1', [me.region_code])).rows[0] || null;
  const out = { applicant: { kind: me.kind, name: me.name, province_code: prov && prov.province_code, province_name_th: prov && prov.province_name_th },
    categories: IN.CATEGORY_TH, loss_types: IN.LOSS_TH };
  if (me.type === 'farmer') {
    out.units = await unitsOfFarmers(c, [me.id]);
  } else {
    out.members = await coopMembers(c, me.id);
    out.units = await unitsOfFarmers(c, out.members.map((m) => m.farmer_id));
  }
  return out;
})));

router.get('/products', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const cat = str(req.query.category);
  const rows = (await c.query(
    `SELECT ${IN.PRODUCT_COLS}, o.org_name AS insurer_name FROM insurance.product p JOIN identity.organization o ON o.org_id = p.insurer_org_id
      WHERE p.status = 'published' AND o.kyb_status = 'Verified' AND $1 = ANY(p.applicant_types) AND ($2 = '' OR p.category = $2)
        AND (cardinality(p.provinces) = 0 OR EXISTS (SELECT 1 FROM registry.province pv WHERE pv.iso_code = $3 AND pv.province_code = ANY(p.provinces)))
      ORDER BY p.published_at DESC LIMIT 200`, [me.kind, cat, me.region_code],
  )).rows;
  return { products: rows.map(IN.productOut) };
})));

router.post('/applications', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const b = req.body || {};
  const productId = str(b.product_id);
  if (!UUID_RE.test(productId)) fail(400, 'invalid_input', { field: 'product_id' });
  const p = (await c.query(
    `SELECT p.*, o.kyb_status FROM insurance.product p JOIN identity.organization o ON o.org_id = p.insurer_org_id WHERE p.product_id = $1`, [productId],
  )).rows[0];
  if (!p || p.status !== 'published' || p.kyb_status !== 'Verified') fail(404, 'product_not_found');
  if (!p.applicant_types.includes(me.kind)) fail(409, 'applicant_type_not_accepted');
  if (p.provinces.length) {
    const ok = (await c.query('SELECT 1 FROM registry.province WHERE iso_code = $1 AND province_code = ANY($2::text[])', [me.region_code, p.provinces])).rowCount;
    if (!ok) fail(409, 'province_not_covered');
  }
  const sum = IN.money(b, 'sum_insured', { required: true });
  if ((p.sum_insured_min && sum < Number(p.sum_insured_min)) || (p.sum_insured_max && sum > Number(p.sum_insured_max))) {
    fail(400, 'invalid_input', { field: 'sum_insured', min: p.sum_insured_min && Number(p.sum_insured_min), max: p.sum_insured_max && Number(p.sum_insured_max) });
  }
  const area = IN.money(b, 'area_rai', { max: 1e7 });
  const start = IN.date(b, 'desired_start', false);
  const note = IN.text(b, 'note', { max: 1000 });
  if (typeof b.consent_data !== 'boolean') fail(400, 'invalid_input', { field: 'consent_data' });
  const unitIds = Array.isArray(b.unit_ids) ? [...new Set(b.unit_ids.map(String))] : [];
  if (unitIds.length > 200 || !unitIds.every((x) => UUID_RE.test(x))) fail(400, 'invalid_input', { field: 'unit_ids' });

  // สมาชิก (สหกรณ์) ต้องเป็นสมาชิกที่ยังใช้งาน · แปลงต้องเป็นของผู้ยื่น/สมาชิกที่ระบุ
  let members = [];
  if (me.type === 'organization') {
    const list = Array.isArray(b.members) ? b.members : [];
    if (!list.length || list.length > 500) fail(400, 'invalid_input', { field: 'members' });
    const seen = new Set();
    members = list.map((m, i) => {
      const fid = str(m && m.farmer_id);
      if (!UUID_RE.test(fid) || seen.has(fid)) fail(400, 'invalid_input', { field: 'members', index: i });
      seen.add(fid);
      return { farmer_id: fid, sum_insured: IN.money(m, 'sum_insured') };
    });
    const ok = (await c.query(
      `SELECT count(*)::int AS n FROM identity.farmer_org_relationship WHERE org_id = $1 AND status = 'active' AND farmer_id = ANY($2::uuid[])`,
      [me.id, members.map((m) => m.farmer_id)],
    )).rows[0].n;
    if (ok !== members.length) fail(400, 'invalid_input', { field: 'members', reason: 'not_active_member' });
  } else if (b.members && b.members.length) {
    fail(400, 'invalid_input', { field: 'members' });
  }
  if (unitIds.length) {
    const owners = me.type === 'farmer' ? [me.id] : members.map((m) => m.farmer_id);
    const ok = (await c.query(
      `SELECT count(*)::int AS n FROM registry.production_unit WHERE unit_id = ANY($1::uuid[]) AND owner_farmer_id = ANY($2::uuid[]) AND status = 'active'`, [unitIds, owners],
    )).rows[0].n;
    if (ok !== unitIds.length) fail(400, 'invalid_input', { field: 'unit_ids' });
  }
  const open = (await c.query(
    `SELECT application_no FROM insurance.application WHERE product_id = $1 AND applicant_type = $2 AND applicant_id = $3 AND status = ANY($4::text[])`,
    [productId, me.type, me.id, IN.OPEN_APP],
  )).rows[0];
  if (open) fail(409, 'application_exists', { application_no: open.application_no });

  const no = await IN.nextNo(c, 'application_seq', 'INS-A');
  const a = (await c.query(
    `INSERT INTO insurance.application (application_no, product_id, insurer_org_id, applicant_type, applicant_id, region_code, sum_insured, area_rai,
                                        desired_start, note, consent_data, consent_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $11 THEN now() END) RETURNING application_id`,
    [no, productId, p.insurer_org_id, me.type, me.id, me.region_code, sum, area, start, note, b.consent_data],
  )).rows[0];
  for (const u of unitIds) {
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO insurance.application_unit (application_id, unit_id) VALUES ($1, $2)', [a.application_id, u]);
  }
  for (const m of members) {
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO insurance.application_member (application_id, farmer_id, sum_insured) VALUES ($1, $2, $3)', [a.application_id, m.farmer_id, m.sum_insured]);
  }
  await IN.event(c, 'application', a.application_id, 'submitted', actor(me), b.consent_data ? 'ยินยอมเปิดข้อมูลแปลงและผลประเมินดาวเทียม' : 'ไม่เปิดข้อมูลแปลง');
  return { application_id: a.application_id, application_no: no, status: 'submitted' };
}), 201));

router.get('/applications', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const apps = (await c.query(
    `SELECT ${IN.APP_COLS}, p.name AS product_name, p.category, o.org_name AS insurer_name
       FROM insurance.application a JOIN insurance.product p ON p.product_id = a.product_id JOIN identity.organization o ON o.org_id = a.insurer_org_id
      WHERE a.applicant_type = $1 AND a.applicant_id = $2 ORDER BY a.created_at DESC LIMIT 200`, [me.type, me.id],
  )).rows.map(IN.appOut);
  const pols = (await c.query(
    `SELECT ${IN.POLICY_COLS} FROM insurance.policy pl WHERE pl.holder_type = $1 AND pl.holder_id = $2`, [me.type, me.id],
  )).rows.map(IN.policyOut);
  const claims = (await c.query(
    `SELECT ${IN.CLAIM_COLS}, (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = cl.member_farmer_id) AS member_name,
            (SELECT count(*)::int FROM insurance.claim_file cf WHERE cf.claim_id = cl.claim_id) AS files
       FROM insurance.claim cl JOIN insurance.policy pl ON pl.policy_id = cl.policy_id
      WHERE pl.holder_type = $1 AND pl.holder_id = $2 ORDER BY cl.created_at DESC`, [me.type, me.id],
  )).rows.map(IN.claimOut);
  const out = [];
  for (const a of apps) {
    const pol = pols.find((x) => x.application_id === a.application_id) || null;
    out.push({
      ...a,
      members: me.type === 'organization' ? await IN.membersOf(c, a.application_id) : [], // eslint-disable-line no-await-in-loop
      units: await IN.unitsOf(c, a.application_id, false), // eslint-disable-line no-await-in-loop
      policy: pol ? { ...pol, claims: claims.filter((x) => x.policy_id === pol.policy_id) } : null,
    });
  }
  return { applications: out };
})));

async function myApp(c, me, id) {
  const a = (await c.query(`SELECT ${IN.APP_COLS} FROM insurance.application a WHERE a.application_id = $1 AND a.applicant_type = $2 AND a.applicant_id = $3 FOR UPDATE`,
    [id, me.type, me.id])).rows[0];
  if (!a) fail(404, 'application_not_found');
  return a;
}

router.post('/applications/:id/reply', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const a = await myApp(c, me, idOf(req, 'application'));
  if (a.status !== 'info_requested') fail(409, 'status_conflict', { current_status: a.status });
  const msg = IN.text(req.body, 'message', { min: 2, max: 1000, required: true });
  await c.query(`UPDATE insurance.application SET status = 'submitted', applicant_reply = $2, updated_at = now() WHERE application_id = $1`, [a.application_id, msg]);
  await IN.event(c, 'application', a.application_id, 'replied', actor(me), msg);
  return { status: 'submitted' };
})));

router.post('/applications/:id/cancel', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const a = await myApp(c, me, idOf(req, 'application'));
  if (!IN.OPEN_APP.includes(a.status)) fail(409, 'status_conflict', { current_status: a.status });
  await c.query(`UPDATE insurance.application SET status = 'cancelled', updated_at = now() WHERE application_id = $1`, [a.application_id]);
  await IN.event(c, 'application', a.application_id, 'cancelled', actor(me));
  return { status: 'cancelled' };
})));

router.post('/applications/:id/consent', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const a = await myApp(c, me, idOf(req, 'application'));
  const on = req.body && req.body.consent;
  if (typeof on !== 'boolean') fail(400, 'invalid_input', { field: 'consent' });
  if (on === IN.consentActive(a)) return { consent_active: on, unchanged: true };
  if (on) {
    await c.query(`UPDATE insurance.application SET consent_data = true, consent_at = now(), consent_withdrawn_at = NULL, updated_at = now() WHERE application_id = $1`, [a.application_id]);
  } else {
    await c.query(`UPDATE insurance.application SET consent_withdrawn_at = now(), updated_at = now() WHERE application_id = $1`, [a.application_id]);
  }
  await IN.event(c, 'application', a.application_id, on ? 'consent_given' : 'consent_withdrawn', actor(me));
  return { consent_active: on };
})));

// ---------- เคลม ----------
router.post('/claims', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const b = req.body || {};
  const pid = str(b.policy_id);
  if (!UUID_RE.test(pid)) fail(400, 'invalid_input', { field: 'policy_id' });
  const pl = (await c.query(
    `SELECT ${IN.POLICY_COLS} FROM insurance.policy pl WHERE pl.policy_id = $1 AND pl.holder_type = $2 AND pl.holder_id = $3`, [pid, me.type, me.id],
  )).rows[0];
  if (!pl) fail(404, 'policy_not_found');
  if (pl.status !== 'active') fail(409, 'policy_not_active');
  const loss = IN.date(b, 'loss_date');
  if (loss < pl.starts_on || loss > pl.ends_on || loss > IN.bkkToday()) fail(400, 'invalid_input', { field: 'loss_date', reason: 'outside_coverage' });
  const type = str(b.loss_type);
  if (!IN.LOSS_TH[type]) fail(400, 'invalid_input', { field: 'loss_type' });
  const desc = IN.text(b, 'description', { min: 10, max: 2000, required: true });
  const est = IN.money(b, 'estimated_loss');
  let member = null;
  if (me.type === 'organization') {
    member = str(b.member_farmer_id) || null;
    if (member && !(await c.query('SELECT 1 FROM insurance.application_member WHERE application_id = $1 AND farmer_id = $2', [pl.application_id, member])).rowCount) {
      fail(400, 'invalid_input', { field: 'member_farmer_id' });
    }
  }
  const no = await IN.nextNo(c, 'claim_seq', 'INS-C');
  const x = (await c.query(
    `INSERT INTO insurance.claim (claim_no, policy_id, insurer_org_id, member_farmer_id, loss_date, loss_type, description, estimated_loss)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING claim_id`,
    [no, pid, pl.insurer_org_id, member, loss, type, desc, est],
  )).rows[0];
  await IN.event(c, 'claim', x.claim_id, 'submitted', actor(me));
  return { claim_id: x.claim_id, claim_no: no, status: 'submitted' };
}), 201));

async function myClaim(c, me, id, lock = false) {
  const x = (await c.query(
    `SELECT ${IN.CLAIM_COLS} FROM insurance.claim cl JOIN insurance.policy pl ON pl.policy_id = cl.policy_id
      WHERE cl.claim_id = $1 AND pl.holder_type = $2 AND pl.holder_id = $3 ${lock ? 'FOR UPDATE OF cl' : ''}`, [id, me.type, me.id],
  )).rows[0];
  if (!x) fail(404, 'claim_not_found');
  return x;
}

router.post('/claims/:id/files', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const x = await myClaim(c, me, idOf(req, 'claim'), true);
  if (!['submitted', 'info_requested'].includes(x.status)) fail(409, 'status_conflict', { current_status: x.status });
  if ((await IN.claimFiles(c, x.claim_id)).length >= IN.CLAIM_FILES_MAX) fail(409, 'too_many_files', { max: IN.CLAIM_FILES_MAX });
  const fileId = await IN.saveClaimFile(c, req.subject, req.body);
  await c.query('INSERT INTO insurance.claim_file (claim_id, file_id) VALUES ($1, $2)', [x.claim_id, fileId]);
  await IN.event(c, 'claim', x.claim_id, 'file_added', actor(me), str(req.body && req.body.filename).slice(0, 120) || null);
  return { file_id: fileId, files: await IN.claimFiles(c, x.claim_id) };
}), 201));

router.get('/claims/:id/files/:fileId', IN.fileRoute((req, res) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const x = await myClaim(c, me, idOf(req, 'claim'));
  return IN.sendClaimFile(c, res, x.claim_id, req.params.fileId);
})));

router.post('/claims/:id/reply', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const x = await myClaim(c, me, idOf(req, 'claim'), true);
  if (x.status !== 'info_requested') fail(409, 'status_conflict', { current_status: x.status });
  const msg = IN.text(req.body, 'message', { min: 2, max: 1000, required: true });
  await c.query(`UPDATE insurance.claim SET status = 'submitted', holder_reply = $2, updated_at = now() WHERE claim_id = $1`, [x.claim_id, msg]);
  await IN.event(c, 'claim', x.claim_id, 'replied', actor(me), msg);
  return { status: 'submitted' };
})));

router.post('/claims/:id/withdraw', route((req) => db(req, async (c) => {
  const me = await IN.applicant(c, req);
  const x = await myClaim(c, me, idOf(req, 'claim'), true);
  if (!['submitted', 'info_requested'].includes(x.status)) fail(409, 'status_conflict', { current_status: x.status });
  await c.query(`UPDATE insurance.claim SET status = 'withdrawn', updated_at = now() WHERE claim_id = $1`, [x.claim_id]);
  await IN.event(c, 'claim', x.claim_id, 'withdrawn', actor(me));
  return { status: 'withdrawn' };
})));

module.exports = router;
