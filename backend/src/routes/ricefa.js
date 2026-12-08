const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const CM = require('../lib/commodity');
const RS = require('../lib/riceSourcing');
const SC = require('../lib/supplierCompliance');
const {
  loadMe, need, txn, readQualityRequirements,
} = require('./ricetrade');

const router = express.Router();

/**
 * ระบบจัดซื้อ P3 (db/grant_framework_agreement_p3.sql) — สัญญาระยะยาว + สั่งซื้อเป็นงวด · ใช้ได้ทุกสินค้า · mount ที่ /ricetrade
 *
 *   GET  /frameworks                                ผู้ซื้อ/ผู้ขาย: สัญญาของตน + ราคาที่มีผล + ยอดสั่ง/ส่งมอบ + งวด
 *   POST /frameworks                                ผู้ซื้อ: เสนอสัญญา { supplier_org_id | from_allocation_id, commodity_id, grade?, title?, unit_price,
 *                                                   price_basis, max_qty, unit_code?, min_qty?, valid_from, valid_to, call_off_min_qty?, lead_days?,
 *                                                   confirm_hours?, quality_requirements?, payment_terms?, packaging?, notes? }
 *   POST /frameworks/:id/respond                    ผู้ขาย: { accept, origin_address, origin_province, registration_doc_id?, note }
 *   POST /frameworks/:id/withdraw                   ผู้ซื้อ: ถอนข้อเสนอสัญญาที่ผู้ขายยังไม่ตอบ
 *   POST /frameworks/:id/terminate                  ผู้ซื้อ/ผู้ขาย: ยุติ { reason } — สั่งงวดใหม่ไม่ได้ งวดที่ออกใบสั่งซื้อแล้วดำเนินต่อ
 *   POST /frameworks/:id/prices                     ผู้ซื้อ/ผู้ขาย: เสนอปรับราคา { unit_price, effective_from, note? } (ค้างได้ครั้งละ 1)
 *   POST /frameworks/:id/prices/:priceId/respond    อีกฝ่าย: { accept, note? }
 *   POST /frameworks/:id/call-offs                  ผู้ซื้อ: สั่งงวด { quantity, unit_code?, delivery_from, delivery_to, receiving_point_id, note? }
 *                                                   → รายการซื้อ (procurement_method = framework) ราคาที่มีผลวันนี้ → ผู้ขายยืนยันที่ /allocations/:id/decision
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const { str, optNum } = CM;
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const PRICE_NOW = `(SELECT p.unit_price FROM procurement.framework_price p WHERE p.fa_id = f.fa_id AND p.status = 'accepted'
    AND p.effective_from <= GREATEST(f.valid_from, (now() AT TIME ZONE 'Asia/Bangkok')::date) ORDER BY p.effective_from DESC, p.created_at DESC LIMIT 1)`;
const CALLED = `(SELECT COALESCE(SUM(r.quantity), 0) FROM procurement.sourcing_round r WHERE r.framework_id = f.fa_id AND r.status <> 'cancelled')`;
const FA_COLS = `f.fa_id, f.fa_no, f.buyer_org_id, b.org_name AS buyer_name, f.supplier_org_id, s.org_name AS supplier_name, f.commodity_id,
  cm.code AS commodity_code, cm.name_th AS commodity_name, cm.domain AS commodity_domain, cm.compliance_required, f.grade, f.title, f.price_basis,
  f.max_tons, f.min_tons, f.original_unit, to_char(f.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(f.valid_to, 'YYYY-MM-DD') AS valid_to,
  f.call_off_min_tons, f.lead_days, f.confirm_hours, f.quality_requirements, f.payment_terms, f.packaging, f.notes, f.registration_doc_id,
  reg.doc_no AS registration_no, to_char(reg.expires_on, 'YYYY-MM-DD') AS registration_expires_on, f.origin_address, f.origin_province,
  f.source_allocation_id, f.status, f.respond_note, f.responded_at, f.terminated_by, f.terminate_reason, f.terminated_at, f.created_at,
  (f.status = 'active' AND f.valid_to < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS expired, ${PRICE_NOW} AS current_price, ${CALLED} AS called_tons,
  (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
    WHERE r.framework_id = f.fa_id AND d.status = 'confirmed') AS delivered_tons,
  (SELECT COALESCE(json_agg(json_build_object('price_id', p.price_id, 'unit_price', p.unit_price, 'effective_from', to_char(p.effective_from, 'YYYY-MM-DD'),
     'proposed_by', p.proposed_by, 'note', p.note, 'status', p.status, 'respond_note', p.respond_note, 'created_at', p.created_at) ORDER BY p.created_at), '[]'::json)
     FROM procurement.framework_price p WHERE p.fa_id = f.fa_id) AS prices,
  (SELECT COALESCE(json_agg(json_build_object('round_id', r.round_id, 'round_no', r.round_no, 'quantity', r.quantity, 'status', r.status,
     'delivery_from', to_char(r.delivery_from, 'YYYY-MM-DD'), 'delivery_to', to_char(r.delivery_to, 'YYYY-MM-DD'), 'unit_price', r.target_price,
     'po_number', (SELECT po.po_number FROM procurement.sourcing_allocation a JOIN procurement.purchase_order po ON po.po_id = a.po_id WHERE a.round_id = r.round_id LIMIT 1),
     'allocation_state', (SELECT a.state FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id ORDER BY a.created_at DESC LIMIT 1),
     'delivered', (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.round_id = r.round_id AND d.status = 'confirmed'),
     'created_at', r.created_at) ORDER BY r.created_at DESC), '[]'::json)
     FROM procurement.sourcing_round r WHERE r.framework_id = f.fa_id) AS call_offs`;
const FA_FROM = `procurement.framework_agreement f
  JOIN identity.organization b ON b.org_id = f.buyer_org_id
  JOIN identity.organization s ON s.org_id = f.supplier_org_id
  JOIN procurement.commodity cm ON cm.commodity_id = f.commodity_id
  LEFT JOIN procurement.supplier_compliance_doc reg ON reg.doc_id = f.registration_doc_id`;
const faOut = (f, me) => ({
  ...f, my_role: f.buyer_org_id === me ? 'buyer' : 'supplier',
  remaining_tons: r3(Math.max(0, Number(f.max_tons) - Number(f.called_tons))),
});
const loadFa = async (c, id) => (await c.query(`SELECT ${FA_COLS} FROM ${FA_FROM} WHERE f.fa_id = $1`, [id])).rows[0];
async function lockFa(c, me, id) {
  if (!UUID_RE.test(String(id || ''))) fail(404, 'framework_not_found');
  const f = (await c.query(`SELECT *, to_char(valid_to, 'YYYY-MM-DD') AS valid_to_text FROM procurement.framework_agreement WHERE fa_id = $1 FOR UPDATE`, [id])).rows[0];
  if (!f || (f.buyer_org_id !== me && f.supplier_org_id !== me)) fail(404, 'framework_not_found');
  return { f, role: f.buyer_org_id === me ? 'buyer' : 'supplier' };
}

router.get('/frameworks', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => (await c.query(
    `SELECT ${FA_COLS} FROM ${FA_FROM} WHERE (f.buyer_org_id = $1 OR f.supplier_org_id = $1) AND f.status <> 'withdrawn'
      ORDER BY (f.status = 'proposed') DESC, (f.status = 'active') DESC, f.created_at DESC LIMIT 200`, [me],
  )).rows.map((f) => faOut(f, me)));
  res.json(out);
}));

// ---------------------------------------------------------------- เสนอสัญญา (ผู้ซื้อ)
router.post('/frameworks', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return txn(c, async () => {
      // ต่อจากรายการซื้อที่ผู้ขายยืนยันแล้ว: ใช้ผู้ขาย สินค้า เกรด ราคา ข้อกำหนดคุณภาพ เงื่อนไขชำระ ของรายการนั้นเป็นค่าเริ่มต้น
      let src = null;
      if (b.from_allocation_id) {
        if (!UUID_RE.test(String(b.from_allocation_id))) fail(404, 'allocation_not_found');
        src = (await c.query(
          `SELECT a.allocation_id, a.mill_org_id, a.unit_price, a.price_basis, r.commodity_id, r.grade, r.quality_requirements, r.payment_terms, r.packaging,
                  o.origin_address, o.origin_province
             FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
             JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
            WHERE a.allocation_id = $1 AND r.exporter_org_id = $2 AND a.state = 'accepted'`, [b.from_allocation_id, me],
        )).rows[0];
        if (!src) fail(404, 'allocation_not_found');
      }
      const supplierId = str(b.supplier_org_id) || (src && src.mill_org_id);
      if (!UUID_RE.test(supplierId || '')) fail(400, 'supplier_required');
      if (supplierId === me) fail(400, 'invalid_supplier');
      const sup = await loadMe(c, supplierId).catch(() => null);
      if (!sup || !sup.supplier_types.length) fail(400, 'supplier_not_verified');
      const cid = str(b.commodity_id) || (src && src.commodity_id);
      if (!cid) fail(400, 'commodity_not_found');
      const com = await CM.loadCommodity(c, cid);
      const v = {
        grade: str(b.grade) || (src && src.grade) || null, unitPrice: Number(b.unit_price ?? (src && src.unit_price)),
        basis: str(b.price_basis) || (src && src.price_basis) || 'delivered', unit: str(b.unit_code) || 'ton',
        from: str(b.valid_from), to: str(b.valid_to), lead: optNum(b.lead_days) ?? 0, confirm: optNum(b.confirm_hours) ?? 24,
        payment: str(b.payment_terms) || (src && src.payment_terms) || null, packaging: str(b.packaging) || (src && src.packaging) || null,
        notes: str(b.notes) || null,
      };
      v.title = str(b.title) || `${com.name_th}${v.grade ? ` ${v.grade}` : ''}`;
      if (v.grade && v.grade.length > 80) fail(400, 'invalid_grade');
      if (v.title.length > 200) fail(400, 'invalid_title');
      if (!(v.unitPrice > 0 && v.unitPrice < 1e7)) fail(400, 'invalid_unit_price');
      if (!['delivered', 'ex_mill'].includes(v.basis)) fail(400, 'invalid_price_basis');
      if (!DATE_RE.test(v.from) || !DATE_RE.test(v.to) || v.from < todayBkk() || v.to < v.from || v.to > addDays(v.from, 1096)) fail(400, 'invalid_validity');
      if (!Number.isInteger(v.lead) || v.lead < 0 || v.lead > 60) fail(400, 'invalid_lead_days');
      if (!Number.isInteger(v.confirm) || v.confirm < 1 || v.confirm > 168) fail(400, 'invalid_confirm_hours');
      if (v.payment && v.payment.length > 500) fail(400, 'invalid_payment_terms');
      if (v.packaging && v.packaging.length > 300) fail(400, 'invalid_packaging');
      if (v.notes && v.notes.length > 1000) fail(400, 'invalid_notes');
      const maxTons = CM.toTons(com, v.unit, Number(b.max_qty));
      if (!(maxTons > 0)) fail(400, 'invalid_max_qty');
      const minTons = optNum(b.min_qty) === null ? null : CM.toTons(com, v.unit, Number(b.min_qty));
      if (minTons !== null && !(minTons >= 0 && minTons <= maxTons)) fail(400, 'invalid_min_qty');
      const callMin = optNum(b.call_off_min_qty) === null ? 0 : CM.toTons(com, v.unit, Number(b.call_off_min_qty));
      if (!(callMin >= 0 && callMin <= maxTons)) fail(400, 'invalid_call_off_min_qty');
      const quality = b.quality_requirements === undefined && src && src.commodity_id === com.commodity_id
        ? (src.quality_requirements || []) : readQualityRequirements(com, b.quality_requirements);
      const f = (await c.query(
        `INSERT INTO procurement.framework_agreement (fa_no, buyer_org_id, supplier_org_id, commodity_id, grade, title, price_basis, max_tons, min_tons,
           original_unit, valid_from, valid_to, call_off_min_tons, lead_days, confirm_hours, quality_requirements, payment_terms, packaging, notes,
           source_allocation_id, origin_address, origin_province)
         VALUES ('FA-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.framework_agreement_seq')::text, 6, '0'),
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) RETURNING fa_id`,
        [me, supplierId, com.commodity_id, v.grade, v.title, v.basis, maxTons, minTons, v.unit, v.from, v.to, callMin, v.lead, v.confirm,
          JSON.stringify(quality), v.payment, v.packaging, v.notes, src ? src.allocation_id : null, src ? src.origin_address : null, src ? src.origin_province : null],
      )).rows[0];
      await c.query(
        `INSERT INTO procurement.framework_price (fa_id, unit_price, effective_from, proposed_by, status, note) VALUES ($1, $2, $3, $4, 'accepted', 'ราคาตั้งต้นของสัญญา')`,
        [f.fa_id, v.unitPrice, v.from, me],
      );
      await logAccess(c, 'write', 'procurement.framework_agreement', f.fa_id);
      return faOut(await loadFa(c, f.fa_id), me);
    });
  });
  res.status(201).json(out);
}));

// ---------------------------------------------------------------- ผู้ขายตอบ · ถอน · ยุติ
router.post('/frameworks/:id/respond', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  if (typeof b.accept !== 'boolean') fail(400, 'accept_required');
  const note = str(b.note).slice(0, 500) || null;
  if (!b.accept && !note) fail(400, 'reason_required');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return txn(c, async () => {
      const { f, role } = await lockFa(c, me, req.params.id);
      if (role !== 'supplier') fail(403, 'supplier_only');
      if (f.status !== 'proposed') fail(409, 'framework_not_proposed', { status: f.status });
      if (!b.accept) {
        await c.query(`UPDATE procurement.framework_agreement SET status = 'declined', respond_note = $2, responded_at = now(), updated_at = now() WHERE fa_id = $1`, [f.fa_id, note]);
      } else {
        const origin = str(b.origin_address) || f.origin_address || '';
        const province = str(b.origin_province) || f.origin_province || '';
        if (origin.length < 5 || origin.length > 500) fail(400, 'invalid_origin_address');
        if (province.length < 2 || province.length > 100) fail(400, 'invalid_origin_province');
        if (f.valid_to_text < todayBkk()) fail(409, 'framework_expired');
        // ปุ๋ย P2: สินค้าที่ต้องมีเอกสารกำกับ — ใบอนุญาตที่ใช้ได้ + ทะเบียนผลิตภัณฑ์ของสินค้านี้
        const req0 = (await c.query('SELECT compliance_required FROM procurement.commodity WHERE commodity_id = $1', [f.commodity_id])).rows[0].compliance_required;
        const reg = req0 ? (await SC.checkSupplier(c, me, f.commodity_id, str(b.registration_doc_id) || null)).registration.doc_id : null;
        await c.query(
          `UPDATE procurement.framework_agreement SET status = 'active', respond_note = $2, responded_at = now(), origin_address = $3, origin_province = $4,
                  registration_doc_id = $5, updated_at = now() WHERE fa_id = $1`, [f.fa_id, note, origin, province, reg],
        );
      }
      await logAccess(c, 'write', 'procurement.framework_agreement', f.fa_id);
      return faOut(await loadFa(c, f.fa_id), me);
    });
  });
  res.json(out);
}));

router.post('/frameworks/:id/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { f, role } = await lockFa(c, me, req.params.id);
    if (role !== 'buyer') fail(403, 'buyer_only');
    if (f.status !== 'proposed') fail(409, 'framework_not_proposed', { status: f.status });
    await c.query(`UPDATE procurement.framework_agreement SET status = 'withdrawn', updated_at = now() WHERE fa_id = $1`, [f.fa_id]);
    await logAccess(c, 'write', 'procurement.framework_agreement', f.fa_id);
    return { status: 'withdrawn' };
  }));
  res.json(out);
}));

router.post('/frameworks/:id/terminate', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const reason = str(req.body && req.body.reason);
  if (reason.length < 2 || reason.length > 500) fail(400, 'reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const { f } = await lockFa(c, me, req.params.id);
    if (f.status !== 'active') fail(409, 'framework_not_active', { status: f.status });
    await c.query(
      `UPDATE procurement.framework_agreement SET status = 'terminated', terminated_by = $2, terminate_reason = $3, terminated_at = now(), updated_at = now()
        WHERE fa_id = $1`, [f.fa_id, me, reason],
    );
    await c.query(`UPDATE procurement.framework_price SET status = 'cancelled' WHERE fa_id = $1 AND status = 'proposed'`, [f.fa_id]);
    await logAccess(c, 'write', 'procurement.framework_agreement', f.fa_id);
    return faOut(await loadFa(c, f.fa_id), me);
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- ปรับราคา
router.post('/frameworks/:id/prices', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const price = Number(b.unit_price);
  const eff = str(b.effective_from);
  const note = str(b.note).slice(0, 500) || null;
  if (!(price > 0 && price < 1e7)) fail(400, 'invalid_unit_price');
  if (!DATE_RE.test(eff) || eff < todayBkk()) fail(400, 'invalid_effective_from');
  const out = await db(req, async (c) => txn(c, async () => {
    const { f } = await lockFa(c, me, req.params.id);
    if (f.status !== 'active') fail(409, 'framework_not_active', { status: f.status });
    if (eff > f.valid_to_text) fail(400, 'invalid_effective_from');
    const pending = (await c.query(`SELECT 1 FROM procurement.framework_price WHERE fa_id = $1 AND status = 'proposed'`, [f.fa_id])).rows[0];
    if (pending) fail(409, 'price_change_pending');
    await c.query(
      `INSERT INTO procurement.framework_price (fa_id, unit_price, effective_from, proposed_by, note) VALUES ($1, $2, $3, $4, $5)`, [f.fa_id, price, eff, me, note],
    );
    await logAccess(c, 'write', 'procurement.framework_agreement', f.fa_id);
    return faOut(await loadFa(c, f.fa_id), me);
  }));
  res.status(201).json(out);
}));

router.post('/frameworks/:id/prices/:priceId/respond', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  if (typeof b.accept !== 'boolean') fail(400, 'accept_required');
  if (!UUID_RE.test(req.params.priceId)) fail(404, 'price_not_found');
  const note = str(b.note).slice(0, 500) || null;
  const out = await db(req, async (c) => txn(c, async () => {
    const { f } = await lockFa(c, me, req.params.id);
    const p = (await c.query(`SELECT * FROM procurement.framework_price WHERE price_id = $1 AND fa_id = $2 FOR UPDATE`, [req.params.priceId, f.fa_id])).rows[0];
    if (!p || p.status !== 'proposed') fail(404, 'price_not_found');
    if (p.proposed_by === me) fail(403, 'cannot_respond_own_proposal');
    if (f.status !== 'active') fail(409, 'framework_not_active', { status: f.status });
    // วันเริ่มใช้ผ่านไปแล้วตอนยอมรับ = มีผลตั้งแต่วันที่ยอมรับ (ไม่ย้อนหลังกับงวดที่สั่งไปแล้ว)
    await c.query(
      `UPDATE procurement.framework_price SET status = $2, respond_note = $3, responded_at = now(),
              effective_from = CASE WHEN $2 = 'accepted' THEN GREATEST(effective_from, (now() AT TIME ZONE 'Asia/Bangkok')::date) ELSE effective_from END
        WHERE price_id = $1`, [p.price_id, b.accept ? 'accepted' : 'rejected', note],
    );
    await logAccess(c, 'write', 'procurement.framework_agreement', f.fa_id);
    return faOut(await loadFa(c, f.fa_id), me);
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- สั่งงวด (ผู้ซื้อ)
router.post('/frameworks/:id/call-offs', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const from = str(b.delivery_from);
  const to = str(b.delivery_to);
  const note = str(b.note) || null;
  if (note && note.length > 1000) fail(400, 'invalid_notes');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return txn(c, async () => {
      const { f, role } = await lockFa(c, me, req.params.id);
      if (role !== 'buyer') fail(403, 'buyer_only');
      if (f.status !== 'active') fail(409, 'framework_not_active', { status: f.status });
      const fa = await loadFa(c, f.fa_id);
      const today = todayBkk();
      if (fa.valid_to < today) fail(409, 'framework_expired');
      const earliest = [addDays(today, fa.lead_days), fa.valid_from].sort()[1];
      if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) fail(400, 'invalid_delivery_window');
      if (from < earliest) fail(400, 'call_off_too_soon', { earliest });
      if (to > fa.valid_to) fail(400, 'call_off_after_validity', { valid_to: fa.valid_to });
      const com = await CM.loadCommodity(c, fa.commodity_id);
      const qty = Number(b.quantity);
      const unit = str(b.unit_code) || 'ton';
      const tons = CM.toTons(com, unit, qty);
      if (!(tons > 0)) fail(400, 'invalid_quantity');
      if (tons + 1e-9 < Number(fa.call_off_min_tons)) fail(400, 'below_call_off_min', { min_tons: Number(fa.call_off_min_tons) });
      const remaining = r3(Number(fa.max_tons) - Number(fa.called_tons));
      if (tons > remaining + 1e-9) fail(409, 'exceeds_framework', { remaining_tons: remaining });
      const sup = await loadMe(c, fa.supplier_org_id);
      if (!sup.supplier_types.length) fail(409, 'supplier_not_verified');
      // ปุ๋ย P2: ตรวจเอกสารของผู้ขายทุกงวด (ตรวจซ้ำอีกครั้งตอนผู้ขายยืนยัน)
      if (com.compliance_required) await SC.checkSupplier(c, fa.supplier_org_id, fa.commodity_id, fa.registration_doc_id);
      const pointId = str(b.receiving_point_id);
      if (!UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
      const pt = (await c.query('SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me])).rows[0];
      if (!pt) fail(400, 'receiving_point_not_found');
      const price = Number(fa.current_price);
      const r = (await c.query(
        `INSERT INTO procurement.sourcing_round
           (round_no, exporter_org_id, product_description, quantity, delivery_from, delivery_to, packaging, payment_terms, notes,
            commission_type, commission_value, min_lot, duration_minutes, mill_confirm_hours, receiving_point_id, receiving_snapshot,
            delivery_address, delivery_province, status, starts_at, closes_at, exporter_accepted_at, allocation_proposed_at,
            exporter_confirmed_at, opened_by, buyer_type, product_form, target_price, supplier_types, allocation_method,
            commodity_id, grade, original_unit, original_quantity, procurement_method, technical_eval, spec_id, quality_requirements, framework_id)
         VALUES ('RQ-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
                 $1, $2, $3, $4, $5, $6, $7, $8, 'per_ton', 0, 0, 5, $9, $10, procurement.receiving_point_snapshot($10), $11, $12,
                 'awaiting_mills', now(), now() + interval '5 minutes', now(), now(), now(), 'buyer', 'domestic', $13, $14, $15, 'landed_cost',
                 $16, $17, $18, $19, 'framework', false, $20, $21, $22)
         RETURNING round_id, round_no, status, quantity`,
        [me, `${fa.title} — งวดตามสัญญา ${fa.fa_no}`, tons, from, to, fa.packaging, fa.payment_terms, note, fa.confirm_hours, pt.point_id, pt.address, pt.province,
          com.domain === 'rice' ? 'milled' : null, price, [sup.supplier_types[0]], fa.commodity_id, fa.grade, unit, qty, com.spec_id || null,
          JSON.stringify(fa.quality_requirements || []), fa.fa_id],
      )).rows[0];
      await c.query('INSERT INTO procurement.sourcing_round_invite (round_id, supplier_org_id) VALUES ($1, $2)', [r.round_id, fa.supplier_org_id]);
      const o = (await c.query(
        `INSERT INTO procurement.sourcing_offer (round_id, mill_org_id, price_basis, unit_price, max_qty, min_qty, origin_address, origin_province,
           note, supplier_type, technical_status, technical_note, technical_at, registration_doc_id)
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9, 'pass', 'ตามสัญญาระยะยาว', now(), $10) RETURNING offer_id`,
        [r.round_id, fa.supplier_org_id, fa.price_basis, price, tons, fa.origin_address, fa.origin_province, `งวดตามสัญญา ${fa.fa_no}`,
          sup.supplier_types[0], fa.registration_doc_id],
      )).rows[0];
      await c.query('INSERT INTO procurement.sourcing_offer_bid (offer_id, round_id, unit_price, max_qty, price_basis) VALUES ($1, $2, $3, $4, $5)',
        [o.offer_id, r.round_id, price, tons, fa.price_basis]);
      const deadline = new Date(Date.now() + Number(fa.confirm_hours) * 3600e3).toISOString();
      await RS.insertLines(c, r.round_id, [{
        offerId: o.offer_id, millOrgId: fa.supplier_org_id, quantity: tons, priceBasis: fa.price_basis, unitPrice: price, transportPerUnit: null,
        transportQuoteId: null, landed: price, score: null, scoreDetail: null, lotId: null,
      }], { source: 'manual', state: 'pending_mill', deadline });
      await logAccess(c, 'write', 'procurement.sourcing_round', r.round_id);
      return { ...r, unit_price: price, mill_deadline: deadline, remaining_tons: r3(remaining - tons) };
    });
  });
  res.status(201).json(out);
}));

module.exports = router;
