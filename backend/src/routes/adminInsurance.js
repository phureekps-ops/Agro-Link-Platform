const express = require('express');

const { withSessionContext, withServiceRole } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const IN = require('../lib/insurance');

/**
 * พอร์ทัลบริษัทประกันภัย — ทีมงาน + หน้าสาธารณะ (db/grant_insurance_i1.sql)
 * admin · mount ที่ /admin
 *   GET  /admin/insurance/settings · PUT { fee_percent, due_days, payment_instructions }   อัตราค่าธรรมเนียม AgroLink (% ของเบี้ย) — มีผลกับกรมธรรม์ที่ออกหลังจากนี้
 *   GET  /admin/insurance/overview                     สรุปรายบริษัท
 *   GET  /admin/insurance/fees?status=                 ค่าธรรมเนียมจากบริษัทประกัน
 *   POST /admin/insurance/fees/:id/confirm | reject { note } | waive { note }
 * pub · mount ที่ /public/insurance
 *   GET  /public/insurance/products                   แบบประกันที่เปิดรับ (ไม่ต้องเข้าสู่ระบบ)
 */
const admin = express.Router();
admin.use('/insurance', requireAuth, requirePlatform);
const { fail, str, route, UUID_RE } = IN;
const pdb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;

admin.get('/insurance/settings', route((req) => pdb(req, (c) => IN.settings(c))));

admin.put('/insurance/settings', route((req) => pdb(req, async (c) => {
  const b = req.body || {};
  const pct = Number(b.fee_percent);
  if (!Number.isFinite(pct) || pct < 0 || pct > 50 || Math.round(pct * 100) !== pct * 100) fail(400, 'invalid_input', { field: 'fee_percent' });
  const days = Number(b.due_days);
  if (!Number.isInteger(days) || days < 1 || days > 120) fail(400, 'invalid_input', { field: 'due_days' });
  const ins = IN.text(b, 'payment_instructions', { max: 1000 });
  await c.query('UPDATE insurance.settings SET fee_percent = $1, due_days = $2, payment_instructions = $3, updated_by = $4, updated_at = now() WHERE id = 1',
    [pct, days, ins, by(req)]);
  return IN.settings(c);
})));

admin.get('/insurance/overview', route((req) => pdb(req, async (c) => {
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.kyb_status,
            (SELECT count(*)::int FROM insurance.product p WHERE p.insurer_org_id = o.org_id AND p.status = 'published') AS products,
            (SELECT count(*)::int FROM insurance.application a WHERE a.insurer_org_id = o.org_id AND a.status IN ('submitted', 'info_requested')) AS pending_apps,
            (SELECT count(*)::int FROM insurance.policy pl WHERE pl.insurer_org_id = o.org_id AND pl.status = 'active' AND pl.ends_on >= current_date) AS active_policies,
            (SELECT coalesce(sum(pl.premium), 0)::float FROM insurance.policy pl WHERE pl.insurer_org_id = o.org_id) AS premium_total,
            (SELECT coalesce(sum(cl.approved_amount), 0)::float FROM insurance.claim cl WHERE cl.insurer_org_id = o.org_id AND cl.status = 'paid') AS claims_paid,
            (SELECT count(*)::int FROM insurance.claim cl WHERE cl.insurer_org_id = o.org_id AND cl.status IN ('submitted', 'info_requested')) AS open_claims,
            (SELECT coalesce(sum(fc.fee_amount), 0)::float FROM insurance.fee_charge fc WHERE fc.insurer_org_id = o.org_id AND fc.status IN ('due', 'reported')) AS fees_outstanding
       FROM identity.organization o
      WHERE o.org_type = 'InsuranceCompany' OR EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id = o.org_id AND r.role_type = 'InsuranceCompany')
      ORDER BY o.org_name`,
  )).rows;
  return { insurers: rows, settings: await IN.settings(c) };
})));

admin.get('/insurance/fees', route((req) => pdb(req, async (c) => {
  const st = str(req.query.status);
  if (st && !IN.FEE_TH[st]) fail(400, 'invalid_input', { field: 'status' });
  const rows = (await c.query(
    `SELECT fc.charge_id, fc.charge_no, o.org_name AS insurer_name, pl.policy_no, pv.province_name_th, fc.base_amount::float AS base_amount,
            fc.fee_percent::float AS fee_percent, fc.fee_amount::float AS fee_amount, fc.status, to_char(fc.due_date, 'YYYY-MM-DD') AS due_date,
            to_char(fc.paid_on, 'YYYY-MM-DD') AS paid_on, fc.bank_ref, fc.evidence_url, fc.report_note, fc.reported_at, fc.decided_at, fc.decision_note, fc.created_at
       FROM insurance.fee_charge fc JOIN identity.organization o ON o.org_id = fc.insurer_org_id JOIN insurance.policy pl ON pl.policy_id = fc.policy_id
       LEFT JOIN registry.province pv ON pv.iso_code = fc.region_code
      WHERE ($1 = '' OR fc.status = $1)
      ORDER BY CASE fc.status WHEN 'reported' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, fc.due_date, fc.created_at DESC LIMIT 1000`, [st],
  )).rows.map((r) => ({ ...r, status_th: IN.FEE_TH[r.status] }));
  return { fees: rows };
})));

const FROM = { confirm: ['reported', 'due'], reject: ['reported'], waive: ['due', 'reported'] };
const TO = { confirm: 'paid', reject: 'due', waive: 'waived' };
['confirm', 'reject', 'waive'].forEach((action) => {
  admin.post(`/insurance/fees/:id/${action}`, route((req) => pdb(req, async (c) => {
    const id = str(req.params.id);
    if (!UUID_RE.test(id)) fail(404, 'charge_not_found');
    const note = IN.text(req.body, 'note', { max: 500 });
    if (action !== 'confirm' && !note) fail(400, 'note_required');
    const cur = (await c.query('SELECT status, paid_on FROM insurance.fee_charge WHERE charge_id = $1 FOR UPDATE', [id])).rows[0];
    if (!cur) fail(404, 'charge_not_found');
    if (!FROM[action].includes(cur.status)) fail(409, 'charge_status_conflict', { current_status: cur.status });
    if (action === 'reject') {
      await c.query(`UPDATE insurance.fee_charge SET status = 'due', paid_on = NULL, bank_ref = NULL, evidence_url = NULL, reported_at = NULL,
                            decision_note = $2, decided_by = $3 WHERE charge_id = $1`, [id, note, by(req)]);
    } else {
      await c.query(`UPDATE insurance.fee_charge SET status = $2, paid_on = CASE WHEN $2 = 'paid' THEN COALESCE(paid_on, current_date) ELSE paid_on END,
                            decided_at = now(), decided_by = $3, decision_note = $4 WHERE charge_id = $1`, [id, TO[action], by(req), note]);
    }
    await IN.event(c, 'fee', id, TO[action] === 'due' ? 'report_rejected' : TO[action], by(req), note);
    return { status: TO[action] };
  })));
});

const pub = express.Router();
pub.get('/products', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(await withServiceRole(async (c) => {
      const rows = (await c.query(
        `SELECT p.product_id, p.name, p.category, p.commodity_note, p.perils, p.description, p.premium_note, p.sum_insured_min::float AS sum_insured_min,
                p.sum_insured_max::float AS sum_insured_max, p.term_months, p.applicant_types, o.org_name AS insurer_name,
                (SELECT array_agg(pv.province_name_th ORDER BY pv.province_name_th) FROM registry.province pv WHERE pv.province_code = ANY(p.provinces)) AS province_names
           FROM insurance.product p JOIN identity.organization o ON o.org_id = p.insurer_org_id
          WHERE p.status = 'published' AND o.kyb_status = 'Verified' ORDER BY p.published_at DESC LIMIT 200`,
      )).rows;
      return { products: rows.map((r) => ({ ...r, category_th: IN.CATEGORY_TH[r.category], province_names: r.province_names || [] })) };
    }));
  } catch (err) {
    if (err && err.code === '42P01') return res.json({ products: [] }); // ยังไม่ได้รัน grant_insurance_i1.sql
    return next(err);
  }
});

module.exports = { admin, pub };
