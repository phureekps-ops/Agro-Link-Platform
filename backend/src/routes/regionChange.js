const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const RG = require('../lib/provincialRegion');

/**
 * Provincial Portal ระยะ 4 ส่วนที่ 1 — ขอเปลี่ยนจังหวัดของสมาชิก (db/grant_provincial_agent_p5.sql)
 *
 * สมาชิก (บัญชีเกษตรกร หรือบัญชีองค์กร — พนักงานรายคนขอแทนองค์กรไม่ได้) · mount ที่ /region-change
 *   GET  /region-change                 จังหวัดปัจจุบัน + คำขอล่าสุด + ประวัติ
 *   POST /region-change                 { to_region: TH-xx, to_district?: TH-xx-nn, reason, evidence_url? }
 *   POST /region-change/:id/cancel      ยกเลิกคำขอที่รอตรวจ
 *
 * ส่วนกลาง · mount ที่ /admin
 *   GET  /admin/region-changes?status=pending|approved|rejected|cancelled|all
 *   POST /admin/region-changes/:id/approve { note? } · /reject { note }
 *   POST /admin/region-direct           { subject_type, subject_id, to_region, to_district?, note } แก้ตรง (เช่น เติมจังหวัดที่ขาด)
 *   GET  /admin/region-history?subject_type=&subject_id=
 *
 * มีผลตั้งแต่เวลาที่อนุมัติ — ค่าธรรมเนียม/ธุรกรรมก่อนหน้ายังนับให้จังหวัดเดิม (provincial.region_at)
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const REQ_COLS = `r.request_id, r.subject_type, r.subject_id, r.subject_name, r.from_region, pf.province_name_th AS from_name, r.from_district,
  r.to_region, pt.province_name_th AS to_name, r.to_district, r.reason, r.evidence_url, r.status, r.created_at, r.decided_at, r.decision_note`;
const REQ_FROM = `provincial.region_change_request r LEFT JOIN registry.province pf ON pf.iso_code = r.from_region LEFT JOIN registry.province pt ON pt.iso_code = r.to_region`;

/* ---------------------------------------------------------------- สมาชิก */
const member = express.Router();
member.use(requireAuth);
function me(req) {
  const { subjectType, subjectId } = req.subject;
  if (subjectType === 'organization_member') fail(403, 'owner_only');
  if (!RG.TABLE[subjectType]) fail(403, 'member_subject_required');
  return { type: subjectType, id: subjectId };
}
const mdb = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);

member.get('/', route((req) => { const m = me(req); return mdb(req, async (c) => {
  const s = await RG.subject(c, m.type, m.id);
  if (!s) fail(404, 'subject_not_found');
  const p = s.region_code ? (await c.query('SELECT province_name_th FROM registry.province WHERE iso_code = $1', [s.region_code])).rows[0] : null;
  const requests = (await c.query(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE r.subject_type = $1 AND r.subject_id = $2 ORDER BY r.created_at DESC LIMIT 10`, [m.type, m.id])).rows;
  return {
    subject: { type: m.type, name: s.name, region_code: s.region_code, region_name: p ? p.province_name_th : null, district_code: s.district_code },
    pending: requests.find((r) => r.status === 'pending') || null, requests, history: await RG.history(c, m.type, m.id),
  };
}); }));

member.post('/', route((req) => { const m = me(req); return mdb(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const s = await RG.subject(c, m.type, m.id, true);
  if (!s) fail(404, 'subject_not_found');
  const tg = await RG.target(c, b.to_region, b.to_district);
  if (s.region_code === tg.region && (s.district_code || null) === tg.district) fail(409, 'no_change');
  const reason = PV.str(b.reason);
  if (reason.length < 5 || reason.length > 500) fail(400, 'invalid_input', { field: 'reason' });
  const ev = PV.str(b.evidence_url) || null;
  if (ev && (ev.length > 500 || !/^https:\/\/\S+$/i.test(ev))) fail(400, 'invalid_input', { field: 'evidence_url' });
  let r;
  try {
    r = (await c.query(
      `INSERT INTO provincial.region_change_request (subject_type, subject_id, subject_name, from_region, from_district, to_region, to_district, reason, evidence_url, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING request_id`,
      [m.type, m.id, s.name, s.region_code, s.district_code, tg.region, tg.district, reason, ev, `${m.type}:${m.id}`],
    )).rows[0];
  } catch (err) {
    if (err.code === '23505') fail(409, 'pending_exists');
    throw err;
  }
  await logAccess(c, 'write', 'provincial.region_change_request', r.request_id);
  return { request_id: r.request_id, status: 'pending' };
})); }, 201));

member.post('/:id/cancel', route((req) => { const m = me(req); return mdb(req, async (c) => {
  if (!UUID_RE.test(req.params.id)) fail(404, 'request_not_found');
  const r = (await c.query(
    `UPDATE provincial.region_change_request SET status = 'cancelled', decided_at = now(), decided_by = $3
      WHERE request_id = $1 AND subject_type = $2 AND subject_id = $4 AND status = 'pending' RETURNING request_id`,
    [req.params.id, m.type, `${m.type}:${m.id}`, m.id],
  )).rows[0];
  if (!r) fail(404, 'request_not_found');
  return { ok: true, status: 'cancelled' };
}); }));

/* ---------------------------------------------------------------- ส่วนกลาง */
const admin = express.Router();
admin.use(['/region-changes', '/region-direct', '/region-history'], requireAuth, requirePlatform);
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;

admin.get('/region-changes', route((req) => adb(req, async (c) => {
  const st = PV.str(req.query.status) || 'pending';
  if (!['pending', 'approved', 'rejected', 'cancelled', 'all'].includes(st)) fail(400, 'invalid_input', { field: 'status' });
  const rows = (await c.query(
    `SELECT ${REQ_COLS},
            (SELECT string_agg(a.org_name, ', ' ORDER BY t.created_at) FROM provincial.territory t JOIN identity.organization a ON a.org_id = t.agent_org_id
              WHERE t.province_code = pf.province_code AND t.status <> 'ended') AS from_agent,
            (SELECT string_agg(a.org_name, ', ' ORDER BY t.created_at) FROM provincial.territory t JOIN identity.organization a ON a.org_id = t.agent_org_id
              WHERE t.province_code = pt.province_code AND t.status <> 'ended') AS to_agent
       FROM ${REQ_FROM} WHERE ($1 = 'all' OR r.status = $1) ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 300`, [st],
  )).rows;
  return { requests: rows };
})));

async function decide(c, req, approve) {
  if (!UUID_RE.test(req.params.id)) fail(404, 'request_not_found');
  const r = (await c.query('SELECT * FROM provincial.region_change_request WHERE request_id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!r) fail(404, 'request_not_found');
  if (r.status !== 'pending') fail(409, 'request_not_pending');
  const note = PV.str(req.body && req.body.note) || null;
  if (note && note.length > 500) fail(400, 'invalid_input', { field: 'note' });
  let out = {};
  if (approve) {
    const s = await RG.subject(c, r.subject_type, r.subject_id, true);
    if (!s) fail(404, 'subject_not_found');
    // จังหวัดถูกเปลี่ยนไปแล้วหลังยื่นคำขอ (เช่น ส่วนกลางแก้ตรง) — ให้สมาชิกยื่นใหม่
    if ((s.region_code || null) !== (r.from_region || null)) fail(409, 'region_changed_since_request');
    out = await RG.applyChange(c, { type: r.subject_type, id: r.subject_id, region: r.to_region, district: r.to_district, source: 'request', requestId: r.request_id, note, by: by(req) });
  } else if (!note || note.length < 2) fail(400, 'invalid_input', { field: 'note' });
  await c.query(`UPDATE provincial.region_change_request SET status = $2, decided_at = now(), decided_by = $3, decision_note = $4 WHERE request_id = $1`,
    [r.request_id, approve ? 'approved' : 'rejected', by(req), note]);
  await logAccess(c, 'write', 'provincial.region_change_request', r.request_id);
  return { ok: true, status: approve ? 'approved' : 'rejected', ...out };
}
admin.post('/region-changes/:id/approve', route((req) => adb(req, (c) => txn(c, () => decide(c, req, true)))));
admin.post('/region-changes/:id/reject', route((req) => adb(req, (c) => txn(c, () => decide(c, req, false)))));

admin.post('/region-direct', route((req) => adb(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const type = PV.str(b.subject_type);
  if (!RG.TABLE[type]) fail(400, 'invalid_input', { field: 'subject_type' });
  if (!UUID_RE.test(String(b.subject_id || ''))) fail(400, 'invalid_input', { field: 'subject_id' });
  const note = PV.str(b.note);
  if (note.length < 2 || note.length > 500) fail(400, 'invalid_input', { field: 'note' });
  const tg = await RG.target(c, b.to_region, b.to_district);
  const pending = (await c.query(`SELECT 1 FROM provincial.region_change_request WHERE subject_type = $1 AND subject_id = $2 AND status = 'pending'`, [type, b.subject_id])).rows[0];
  if (pending) fail(409, 'pending_exists');
  const out = await RG.applyChange(c, { type, id: b.subject_id, region: tg.region, district: tg.district, source: 'admin', note, by: by(req) });
  await logAccess(c, 'write', 'provincial.region_history', null);
  return { ok: true, ...out };
}))));

admin.get('/region-history', route((req) => adb(req, async (c) => {
  const type = PV.str(req.query.subject_type);
  if (!RG.TABLE[type] || !UUID_RE.test(PV.str(req.query.subject_id))) fail(400, 'invalid_input', { field: 'subject' });
  const s = await RG.subject(c, type, req.query.subject_id);
  if (!s) fail(404, 'subject_not_found');
  return { subject: s, history: await RG.history(c, type, s.id) };
})));

/* ---------------------------------------------------------------- ความยินยอมแสดงชื่อบนหน้าเว็บจังหวัด (ระยะ 4 ส่วนที่ 2 · p6)
 *   GET /listing-consent · PUT /listing-consent { consented: bool, tagline? } — บัญชีองค์กรเท่านั้น (ผู้ดูแลบัญชี) · ถอนได้ทุกเมื่อ มีผลทันที
 */
const consent = express.Router();
consent.use(requireAuth);
function orgOnly(req) {
  if (req.subject.subjectType === 'organization_member') fail(403, 'owner_only');
  if (req.subject.subjectType !== 'organization') fail(403, 'organization_only');
}
consent.get('/', route((req) => { orgOnly(req); return mdb(req, async (c) => {
  const o = (await c.query(
    `SELECT o.org_name, o.org_type, o.region_code, o.kyb_status, p.province_name_th, p.slug
       FROM identity.organization o LEFT JOIN registry.province p ON p.iso_code = o.region_code WHERE o.org_id = $1`, [req.subject.subjectId],
  )).rows[0];
  if (!o) fail(404, 'subject_not_found');
  const lc = (await c.query('SELECT consented, tagline, consented_at, withdrawn_at FROM provincial.listing_consent WHERE org_id = $1', [req.subject.subjectId])).rows[0];
  return { org_name: o.org_name, org_type_th: PV.ORG_TYPE_TH[o.org_type] || o.org_type, province_name_th: o.province_name_th, slug: o.slug, kyb_status: o.kyb_status,
    consented: Boolean(lc && lc.consented), tagline: lc ? lc.tagline : null, consented_at: lc ? lc.consented_at : null, withdrawn_at: lc ? lc.withdrawn_at : null,
    shows: ['ชื่อองค์กร', 'ประเภทองค์กร', 'อำเภอ', 'คำแนะนำสั้น ๆ (ถ้าใส่)'] };
}); }));
consent.put('/', route((req) => { orgOnly(req); return mdb(req, (c) => txn(c, async () => {
  const b = req.body || {};
  if (typeof b.consented !== 'boolean') fail(400, 'invalid_input', { field: 'consented' });
  const tagline = PV.str(b.tagline) || null;
  if (tagline && tagline.length > 120) fail(400, 'invalid_input', { field: 'tagline' });
  const actor = `organization:${req.subject.subjectId}`;
  await c.query(
    `INSERT INTO provincial.listing_consent (org_id, consented, tagline, consented_at, withdrawn_at, updated_by)
     VALUES ($1, $2, $3, CASE WHEN $2 THEN now() END, CASE WHEN NOT $2 THEN now() END, $4)
     ON CONFLICT (org_id) DO UPDATE SET consented = EXCLUDED.consented, tagline = EXCLUDED.tagline,
       consented_at = CASE WHEN EXCLUDED.consented AND NOT provincial.listing_consent.consented THEN now() ELSE provincial.listing_consent.consented_at END,
       withdrawn_at = CASE WHEN NOT EXCLUDED.consented AND provincial.listing_consent.consented THEN now() ELSE provincial.listing_consent.withdrawn_at END,
       updated_by = EXCLUDED.updated_by, updated_at = now()`, [req.subject.subjectId, b.consented, tagline, actor],
  );
  await c.query('INSERT INTO provincial.listing_consent_log (org_id, consented, tagline, actor) VALUES ($1, $2, $3, $4)', [req.subject.subjectId, b.consented, tagline, actor]);
  await logAccess(c, 'write', 'provincial.listing_consent', req.subject.subjectId);
  return { ok: true, consented: b.consented, tagline };
})); }));

module.exports = { member, admin, consent };
