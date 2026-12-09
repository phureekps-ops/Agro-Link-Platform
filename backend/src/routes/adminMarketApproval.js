const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const MA = require('../lib/marketApproval');

/**
 * ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (db/grant_market_open_approval.sql) · mount ที่ /admin
 *   GET  /admin/market-open-requests?status=pending|approved|rejected|withdrawn   (ว่าง = ทุกสถานะ)
 *        รายละเอียดครบสำหรับตัดสินใจ: สหกรณ์ แพ็กเกจ สินค้า ปริมาณ ราคาเป้าหมาย ช่วงส่งมอบ/สถานที่ วิธีจัดซื้อ ระยะเวลาเปิดตลาด รูปแบบราคา
 *   GET  /admin/market-open-requests/:id/sellers?q=&all=1&only_product=1  ตารางผู้ขายที่เชิญได้ (ผู้มีสินค้าที่จะประมูลขึ้นก่อน)
 *   POST /admin/market-open-requests/:id/approve { note?, starts_at?, closes_at?, invite_org_ids? }
 *        ทีมงานผู้ตั้งตลาดกำหนดวัน-เวลาเปิด/ปิด (ว่าง = ตามคำขอ) และเลือกผู้ขายที่เข้าร่วม (ว่าง = ทุกรายที่มีคุณสมบัติ)
 *        → อีเมลแจ้งผู้ซื้อ + ผู้ขายทุกราย (lib/marketNotify.js)
 *   POST /admin/market-open-requests/:id/reject  { note }    ต้องมีเหตุผล — สหกรณ์เห็นเหตุผล
 */
const router = express.Router();
router.use('/market-open-requests', requireAuth, requirePlatform);
router.use('/market-standards', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));

router.get('/market-open-requests', async (req, res, next) => {
  const status = str(req.query.status);
  try {
    if (status && !['pending', 'approved', 'rejected', 'withdrawn'].includes(status)) throw MA.httpErr(400, 'invalid_status');
    const out = await db(req, async (c) => {
      const rows = (await c.query(
        `SELECT q.request_id, q.kind, q.org_id, o.org_name, o.region_code, cp.tier AS plan_tier, q.status, q.duration_minutes, q.bid_visibility,
                q.requested_starts_at, q.decision_note, q.decided_at, q.decided_by, q.created_at, q.opened_starts_at, q.opened_closes_at,
                -- RFQ
                f.rfq_id, f.title, f.category, f.description, f.quantity AS rfq_quantity, f.quantity_unit, f.target_price AS rfq_target_price,
                f.delivery_location, to_char(f.needed_by_date, 'YYYY-MM-DD') AS needed_by_date, f.status AS rfq_status,
                (SELECT count(*)::int FROM procurement.rfq_quote x WHERE x.rfq_id = f.rfq_id) AS quote_count,
                -- ความต้องการซื้อ (ตลาดข้าว/วัตถุดิบ/ปุ๋ย)
                r.round_id, r.round_no, r.product_description, r.quantity AS round_tons, r.original_unit, r.original_quantity, r.grade,
                cm.name_th AS commodity_name, cm.domain AS commodity_domain, r.target_price AS round_target_price,
                to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
                r.delivery_province, r.procurement_method, r.allocation_method, r.supplier_types, r.payment_terms, r.status AS round_status,
                (SELECT count(*)::int FROM procurement.sourcing_round_invite i WHERE i.round_id = r.round_id) AS invited_count,
                cardinality(q.invited_org_ids) AS admin_invited_count,
                (SELECT json_build_object('sent', count(*) FILTER (WHERE n.status = 'sent'), 'pending', count(*) FILTER (WHERE n.status = 'pending'),
                        'no_email', count(*) FILTER (WHERE n.status = 'no_email'), 'failed', count(*) FILTER (WHERE n.status = 'failed'),
                        'expired', count(*) FILTER (WHERE n.status = 'expired'), 'total', count(*))
                   FROM procurement.market_notice n WHERE n.request_id = q.request_id) AS notices
           FROM procurement.market_open_request q
           JOIN identity.organization o ON o.org_id = q.org_id
           LEFT JOIN saas.coop_plan cp ON cp.org_id = q.org_id
           LEFT JOIN procurement.rfq f ON f.rfq_id = q.rfq_id
           LEFT JOIN procurement.sourcing_round r ON r.round_id = q.round_id
           LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
          WHERE ($1 = '' OR q.status = $1) AND NOT q.auto_opened
          ORDER BY (q.status = 'pending') DESC, q.created_at ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT 300`, [status],
      )).rows;
      const pending = (await c.query(`SELECT count(*)::int AS n FROM procurement.market_open_request WHERE status = 'pending'`)).rows[0].n;
      await logAccess(c, 'read', 'procurement.market_open_request', null);
      return { pending, requests: rows };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

/** GET /admin/market-open-requests/:id/sellers?q=&all=1 — ผู้ขายที่เลือกเชิญได้ (all = ทุกประเภทองค์กร เฉพาะ RFQ) + มีอีเมลแจ้งเตือนหรือยัง */
router.get('/market-open-requests/:id/sellers', async (req, res, next) => {
  try {
    if (!UUID_RE.test(str(req.params.id))) throw MA.httpErr(404, 'request_not_found');
    const out = await db(req, async (c) => {
      return MA.sellerCandidates(c, req.params.id, { q: str(req.query.q), all: str(req.query.all) === '1', onlyProduct: str(req.query.only_product) === '1' });
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

async function decide(req, res, next, action) {
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  try {
    if (!UUID_RE.test(str(req.params.id))) throw MA.httpErr(404, 'request_not_found');
    if (action === 'reject' && !note) throw MA.httpErr(400, 'note_required');
    const out = await db(req, async (c) => {
      await c.query('BEGIN');
      try {
        const b = req.body || {};
        const r = action === 'approve'
          ? await MA.approve(c, req.params.id, {
            by: by(req), note, startsAt: str(b.starts_at) || null, closesAt: str(b.closes_at) || null,
            inviteIds: Array.isArray(b.invite_org_ids) ? b.invite_org_ids : (b.invite_org_ids == null ? null : b.invite_org_ids),
          })
          : await MA.reject(c, req.params.id, { by: by(req), note });
        await logAccess(c, 'write', 'procurement.market_open_request', r.request_id);
        await c.query('COMMIT');
        return {
          request_id: r.request_id, status: r.status, auction_id: r.auction_id, opened_starts_at: r.opened_starts_at, opened_closes_at: r.opened_closes_at,
          invited_count: (r.invited_org_ids || []).length, notices: r.notices || null,
        };
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
}
router.post('/market-open-requests/:id/approve', (req, res, next) => decide(req, res, next, 'approve'));
router.post('/market-open-requests/:id/reject', (req, res, next) => decide(req, res, next, 'reject'));

/**
 * คลังมาตรฐานสินค้า (grant_market_terms.sql) — ระบบแนบให้ตลาดที่สินค้าตรงกันอัตโนมัติ
 *   GET  /admin/market-standards?q=&all=1 · POST /admin/market-standards · PUT /admin/market-standards/:id
 *   POST /admin/market-standards/:id/file { filename, content_type, file_base64 } | { remove: true } · GET /admin/market-standards/:id/file
 */
// eslint-disable-next-line global-require
const MT = require('../lib/marketTerms');
const writeStd = async (req, fn) => db(req, async (c) => {
  await c.query('BEGIN');
  try {
    const out = await fn(c);
    await logAccess(c, 'write', 'procurement.market_standard', null);
    await c.query('COMMIT');
    return out;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
});
router.get('/market-standards', async (req, res, next) => {
  try { res.json(await db(req, (c) => MT.listStandards(c, { q: req.query.q, all: str(req.query.all) === '1' }))); } catch (err) { send(res, next, err); }
});
router.post('/market-standards', async (req, res, next) => {
  try { res.status(201).json(await writeStd(req, (c) => MT.saveStandard(c, null, req.body, by(req)))); } catch (err) { send(res, next, err); }
});
router.put('/market-standards/:id', async (req, res, next) => {
  try {
    if (!UUID_RE.test(str(req.params.id))) throw MA.httpErr(404, 'standard_not_found');
    res.json(await writeStd(req, (c) => MT.saveStandard(c, req.params.id, req.body, by(req))));
  } catch (err) { send(res, next, err); }
});
router.post('/market-standards/:id/file', async (req, res, next) => {
  try { res.json({ file_id: await writeStd(req, (c) => MT.setStandardFile(c, req.params.id, req.body || {}, by(req))) }); } catch (err) { send(res, next, err); }
});
router.get('/market-standards/:id/file', async (req, res, next) => {
  try {
    if (!UUID_RE.test(str(req.params.id))) throw MA.httpErr(404, 'standard_not_found');
    const f = await db(req, async (c) => (await c.query(
      `SELECT f.original_filename, f.content_type, f.storage_path FROM procurement.market_standard s JOIN storage.file_object f ON f.file_id = s.file_id WHERE s.standard_id = $1`, [req.params.id],
    )).rows[0]);
    if (!f) throw MA.httpErr(404, 'file_not_found');
    // eslint-disable-next-line global-require
    const buf = await require('../lib/storage').readFile(f.storage_path);
    res.set('Content-Type', f.content_type).set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.original_filename)}`).send(buf);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
