const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const Q = require('../lib/groupBuyQuality');
const D = require('../lib/groupBuyDispute');

const router = express.Router();

/**
 * ตรวจรับคุณภาพ + ปรับราคาตามสูตร — Collective Procurement ระยะ 2 ส่วน A (backend/db/grant_group_buy_quality.sql)
 * ต่อใบส่งสินค้า (group_buy_delivery_note) ระหว่างผู้ขายกับผู้ซื้อรายนั้น
 *
 *   GET  /delivery-notes/:id/quality                    น้ำหนัก ตัวอย่าง ผลตรวจ ผลการตรวจรับ + สเปก/สูตรที่ล็อกไว้
 *   POST /delivery-notes/:id/weighings                  ชั่ง/นับปริมาณ: ต้นทาง = ผู้ขาย · ปลายทาง = ผู้ซื้อ (แก้ = เพิ่มรายการใหม่)
 *   POST /delivery-notes/:id/samples                    เก็บตัวอย่างพร้อมเลขซีล (ต้นทาง = ผู้ขาย · ปลายทาง = ผู้ซื้อ)
 *   POST /quality-samples/:id/acknowledge               อีกฝ่ายรับทราบเลขซีล
 *   POST /delivery-notes/:id/quality-results            บันทึกผลตรวจ { sample_id?, values, tested_by: self|lab, lab_name?, report_url? }
 *   POST /delivery-notes/:id/quality-decision           ผู้ขาย: accept | dispute { note } · ผู้ซื้อ: waive (ยอมรับโดยไม่หักราคาคุณภาพ)
 *   (ส่วน B) ผลการตรวจรับเป็น "เจรจา" → เปิดห้องเจรจาเอง (routes/groupBuyDispute.js) · ผลแล็บอิสระที่ตกลงกัน: { agreed_lab: true } = ผูกพัน
 *
 * ผลการตรวจรับคำนวณจากน้ำหนักปลายทาง (+ ต้นทาง) และผลตรวจล่าสุดที่ผู้ซื้อบันทึก (ของตนเองหรือจากแล็บ)
 * ผลของผู้ขายใช้เทียบเท่านั้น · A ยอมรับอัตโนมัติ · B/C รอผู้ขาย (ไม่ตอบภายในเวลา = ยอมรับ) · D ต้องเจรจา
 * ยอมรับแล้วแก้ไม่ได้ · วางบิล (POST /procurement/invoices) ใช้ยอดหลังตรวจรับ
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
// ทั้งคำขอในธุรกรรมเดียว — เขียนหลายตารางแล้วผิดพลาดกลางทาง = ย้อนทั้งหมด (และ FOR UPDATE มีผลจริง)
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, async (client) => {
  await client.query('BEGIN');
  try {
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
});
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const optUrl = (v, error) => {
  const u = str(v);
  if (!u) return null;
  if (!/^https:\/\//i.test(u) || u.length > 1000) fail(400, error);
  return u;
};

/** ผลการตรวจรับที่ผู้ขายไม่ตอบภายในเวลา → ถือว่ายอมรับ (เรียกจากงานตั้งเวลาและแบบ lazy) */
async function settleDeemed(client, noteIds = null) {
  const r = await client.query(
    `UPDATE procurement.quality_settlement SET status = 'accepted', accepted_how = 'deemed', accepted_at = now()
      WHERE status = 'awaiting_seller' AND seller_response_due <= now()
        AND ($1::uuid[] IS NULL OR delivery_note_id = ANY($1::uuid[]))`, [noteIds],
  );
  return r.rowCount;
}

async function loadNote(client, noteId, me) {
  needUuid(noteId, 'delivery_note_not_found');
  const n = (await client.query(
    `SELECT dn.delivery_note_id, dn.delivery_note_no, dn.group_buy_id, dn.buyer_org_id, dn.seller_org_id, dn.quantity,
            dn.quantity_unit, dn.unit_price, dn.amount, dn.status, dn.product_description, gb.spec_id,
            ps.spec_code, ps.version AS spec_version, ps.name AS spec_name, ps.parameters, ps.price_adjustment,
            b.org_name AS buyer_name, s.org_name AS seller_name
       FROM procurement.group_buy_delivery_note dn
       JOIN procurement.group_buy gb ON gb.group_buy_id = dn.group_buy_id
       LEFT JOIN procurement.product_spec ps ON ps.spec_id = gb.spec_id
       JOIN identity.organization b ON b.org_id = dn.buyer_org_id
       JOIN identity.organization s ON s.org_id = dn.seller_org_id
      WHERE dn.delivery_note_id = $1`, [noteId],
  )).rows[0];
  if (!n || (n.buyer_org_id !== me && n.seller_org_id !== me)) fail(404, 'delivery_note_not_found');
  n.side = n.buyer_org_id === me ? 'buyer' : 'seller';
  n.spec = n.spec_id ? { parameters: n.parameters || [], price_adjustment: n.price_adjustment } : null;
  return n;
}

const latest = async (client, sql, params) => (await client.query(sql, params)).rows[0] || null;

/**
 * คำนวณ/ปรับข้อเสนอการตรวจรับใหม่ (ยังไม่ยอมรับเท่านั้น) — ต้องมีปริมาณปลายทาง และผลตรวจถ้าสเปกมีเกณฑ์
 * opts.result = ผลที่ใช้คำนวณ (ค่าเริ่มต้น: ผลล่าสุดที่ผู้ซื้อบันทึก) · opts.binding = ผลแล็บอิสระที่ตกลงกัน (ไม่ใช่ D = สิ้นสุดทันที)
 */
async function refreshSettlement(client, n, opts = {}) {
  const cur = (await client.query('SELECT * FROM procurement.quality_settlement WHERE delivery_note_id = $1 FOR UPDATE', [n.delivery_note_id])).rows[0];
  if (cur && cur.status === 'accepted') return cur;
  const origin = await latest(client, `SELECT net_quantity FROM procurement.delivery_weighing WHERE delivery_note_id = $1 AND stage = 'origin'
    ORDER BY recorded_at DESC LIMIT 1`, [n.delivery_note_id]);
  const dest = await latest(client, `SELECT net_quantity FROM procurement.delivery_weighing WHERE delivery_note_id = $1 AND stage = 'destination'
    ORDER BY recorded_at DESC LIMIT 1`, [n.delivery_note_id]);
  if (!dest) return cur || null;
  const result = opts.result || await latest(client, `SELECT result_id, measured_values FROM procurement.quality_result
    WHERE delivery_note_id = $1 AND recorded_by_org_id = $2 ORDER BY recorded_at DESC LIMIT 1`, [n.delivery_note_id, n.buyer_org_id]);
  const has = (v) => v !== null && v !== undefined && v !== '';
  const measured = !!(n.spec && n.spec.parameters.some((p) => has(p.min) || has(p.max)));
  if (measured && !result) return cur || null;
  const p = Q.propose({
    spec: measured ? n.spec : null, unitPrice: n.unit_price, ordered: n.quantity,
    origin: origin ? origin.net_quantity : null, destination: dest.net_quantity, values: result ? result.measured_values : {},
  });
  if (p.missing.length) return cur || null;
  if (opts.binding && p.status !== 'negotiation') p.status = 'accepted';
  const how = p.status !== 'accepted' ? null : (opts.binding ? 'lab_binding' : 'auto');
  const due = p.status === 'awaiting_seller' ? new Date(Date.now() + p.seller_response_hours * 3600e3).toISOString() : null;
  const vals = [n.delivery_note_id, n.spec_id, result ? result.result_id : null, n.quantity, origin ? origin.net_quantity : null,
    dest.net_quantity, p.payable_quantity, p.quantity_basis, n.unit_price, p.quality_class, p.deduction_percent,
    p.adjusted_unit_price, p.adjusted_amount, p.status, due, how];
  const row = (await client.query(
    `INSERT INTO procurement.quality_settlement
       (delivery_note_id, spec_id, result_id, ordered_quantity, origin_quantity, destination_quantity, payable_quantity,
        quantity_basis, unit_price, quality_class, deduction_percent, adjusted_unit_price, adjusted_amount, status,
        seller_response_due, accepted_how, accepted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CASE WHEN $14 = 'accepted' THEN now() END)
     ON CONFLICT (delivery_note_id) DO UPDATE SET
       spec_id = EXCLUDED.spec_id, result_id = EXCLUDED.result_id, ordered_quantity = EXCLUDED.ordered_quantity,
       origin_quantity = EXCLUDED.origin_quantity, destination_quantity = EXCLUDED.destination_quantity,
       payable_quantity = EXCLUDED.payable_quantity, quantity_basis = EXCLUDED.quantity_basis, unit_price = EXCLUDED.unit_price,
       quality_class = EXCLUDED.quality_class, deduction_percent = EXCLUDED.deduction_percent,
       adjusted_unit_price = EXCLUDED.adjusted_unit_price, adjusted_amount = EXCLUDED.adjusted_amount, status = EXCLUDED.status,
       seller_response_due = EXCLUDED.seller_response_due, accepted_how = EXCLUDED.accepted_how, accepted_at = EXCLUDED.accepted_at,
       dispute_note = NULL, proposed_at = now(), revision = procurement.quality_settlement.revision + 1
     RETURNING *`, vals,
  )).rows[0];
  if (row.status === 'negotiation') await D.ensureDispute(client, n.delivery_note_id, 'system', null);
  if (row.status === 'accepted') {
    await D.resolveDispute(client, n.delivery_note_id, opts.binding ? 'lab' : 'negotiated', 'system',
      opts.binding ? `ผลแล็บอิสระ Class ${row.quality_class || '-'} — สิ้นสุดตามสูตรที่ล็อกไว้` : 'ผลตรวจใหม่ผ่านเกณฑ์');
  }
  return row;
}

async function qualityView(client, n) {
  await settleDeemed(client, [n.delivery_note_id]);
  const weighings = (await client.query(
    `SELECT w.weighing_id, w.stage, w.net_quantity, w.method, w.ticket_no, w.weighbridge, w.evidence_url, w.note, w.supersedes_id,
            w.recorded_at, o.org_name AS recorded_by
       FROM procurement.delivery_weighing w JOIN identity.organization o ON o.org_id = w.recorded_by_org_id
      WHERE w.delivery_note_id = $1 ORDER BY w.recorded_at`, [n.delivery_note_id],
  )).rows;
  const samples = (await client.query(
    `SELECT sm.sample_id, sm.stage, sm.seal_no, sm.kept_by, sm.witness_name, sm.note, sm.taken_at, sm.acknowledged_at,
            o.org_name AS taken_by, (sm.taken_by_org_id = $2) AS mine
       FROM procurement.quality_sample sm JOIN identity.organization o ON o.org_id = sm.taken_by_org_id
      WHERE sm.delivery_note_id = $1 ORDER BY sm.taken_at`, [n.delivery_note_id, n.side === 'buyer' ? n.buyer_org_id : n.seller_org_id],
  )).rows;
  const results = (await client.query(
    `SELECT r.result_id, r.sample_id, sm.seal_no, r.tested_by, r.lab_name, r.report_url, r.measured_values, r.quality_class,
            r.deduction_percent, r.evaluation, r.note, r.recorded_at, o.org_name AS recorded_by,
            (r.recorded_by_org_id = $2) AS by_buyer
       FROM procurement.quality_result r JOIN identity.organization o ON o.org_id = r.recorded_by_org_id
       LEFT JOIN procurement.quality_sample sm ON sm.sample_id = r.sample_id
      WHERE r.delivery_note_id = $1 ORDER BY r.recorded_at DESC`, [n.delivery_note_id, n.buyer_org_id],
  )).rows;
  const settlement = (await client.query('SELECT * FROM procurement.quality_settlement WHERE delivery_note_id = $1', [n.delivery_note_id])).rows[0] || null;
  const dispute = await D.disputeView(client, n.delivery_note_id);
  const claims = (await client.query(
    `SELECT ${D.CLAIM_COLS} FROM procurement.quality_claim c WHERE c.delivery_note_id = $1 ORDER BY c.created_at DESC`, [n.delivery_note_id],
  )).rows;
  const counterpart = n.side === 'buyer' ? n.seller_org_id : n.buyer_org_id;
  const fair = (await D.fairness(client, [counterpart]))[counterpart];
  return {
    dispute, claims, counterpart_fairness: n.side === 'buyer' ? fair.seller : fair.buyer,
    delivery_note_id: n.delivery_note_id, delivery_note_no: n.delivery_note_no, my_side: n.side, status: n.status,
    product_description: n.product_description, quantity: n.quantity, quantity_unit: n.quantity_unit, unit_price: n.unit_price,
    amount: n.amount, buyer_name: n.buyer_name, seller_name: n.seller_name,
    spec: n.spec_id ? {
      spec_code: n.spec_code, version: n.spec_version, name: n.spec_name, parameters: n.parameters || [],
      price_adjustment: n.price_adjustment, rules: Q.rules(n.spec), has_price_rules: Q.hasPriceRules(n.spec),
    } : null,
    weighings, samples, results, settlement,
  };
}

router.get('/delivery-notes/:id/quality', wrap(async (req, res) => {
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    await logAccess(client, 'read', 'procurement.quality_settlement', n.delivery_note_id);
    return qualityView(client, n);
  });
  res.json(out);
}));

async function notSettled(client, n) {
  await settleDeemed(client, [n.delivery_note_id]);
  const s = (await client.query('SELECT status FROM procurement.quality_settlement WHERE delivery_note_id = $1', [n.delivery_note_id])).rows[0];
  if (s && s.status === 'accepted') fail(409, 'quality_settled');
  if (n.status === 'cancelled') fail(409, 'delivery_note_cancelled');
}

router.post('/delivery-notes/:id/weighings', wrap(async (req, res) => {
  const b = req.body || {};
  const stage = str(b.stage);
  if (!['origin', 'destination'].includes(stage)) fail(400, 'invalid_stage');
  const qty = Number(b.net_quantity);
  if (!Number.isFinite(qty) || qty < 0 || qty > 1e7) fail(400, 'invalid_net_quantity');
  const method = str(b.method) || 'weighbridge';
  if (!['weighbridge', 'count', 'other'].includes(method)) fail(400, 'invalid_method');
  const ticket = str(b.ticket_no) || null;
  const bridge = str(b.weighbridge) || null;
  const note = str(b.note) || null;
  if ((ticket && ticket.length > 60) || (bridge && bridge.length > 120) || (note && note.length > 500)) fail(400, 'invalid_weighing_text');
  const url = optUrl(b.evidence_url, 'invalid_evidence_url');
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    if ((stage === 'origin' && n.side !== 'seller') || (stage === 'destination' && n.side !== 'buyer')) fail(403, `${stage}_weighing_by_${stage === 'origin' ? 'seller' : 'buyer'}`);
    await notSettled(client, n);
    const prev = (await client.query(
      `SELECT weighing_id FROM procurement.delivery_weighing WHERE delivery_note_id = $1 AND stage = $2 ORDER BY recorded_at DESC LIMIT 1`,
      [n.delivery_note_id, stage],
    )).rows[0];
    const w = (await client.query(
      `INSERT INTO procurement.delivery_weighing
         (delivery_note_id, stage, net_quantity, method, ticket_no, weighbridge, evidence_url, note, supersedes_id, recorded_by_org_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING weighing_id, stage, net_quantity, recorded_at`,
      [n.delivery_note_id, stage, qty, method, ticket, bridge, url, note, prev ? prev.weighing_id : null, req.subject.subjectId],
    )).rows[0];
    const settlement = await refreshSettlement(client, n);
    await logAccess(client, 'write', 'procurement.delivery_weighing', w.weighing_id);
    return { weighing: w, settlement };
  });
  res.status(201).json(out);
}));

router.post('/delivery-notes/:id/samples', wrap(async (req, res) => {
  const b = req.body || {};
  const stage = str(b.stage);
  const seal = str(b.seal_no);
  const keptBy = str(b.kept_by) || 'buyer';
  const witness = str(b.witness_name) || null;
  const note = str(b.note) || null;
  if (!['origin', 'destination'].includes(stage)) fail(400, 'invalid_stage');
  if (seal.length < 2 || seal.length > 60) fail(400, 'invalid_seal_no');
  if (!['buyer', 'seller', 'carrier', 'lab'].includes(keptBy)) fail(400, 'invalid_kept_by');
  if ((witness && witness.length > 120) || (note && note.length > 500)) fail(400, 'invalid_sample_text');
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    if ((stage === 'origin' && n.side !== 'seller') || (stage === 'destination' && n.side !== 'buyer')) fail(403, `${stage}_sample_by_${stage === 'origin' ? 'seller' : 'buyer'}`);
    await notSettled(client, n);
    const dup = (await client.query('SELECT 1 FROM procurement.quality_sample WHERE delivery_note_id = $1 AND seal_no = $2', [n.delivery_note_id, seal])).rows[0];
    if (dup) fail(409, 'seal_no_exists');
    const s = (await client.query(
      `INSERT INTO procurement.quality_sample (delivery_note_id, stage, seal_no, kept_by, witness_name, note, taken_by_org_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING sample_id, stage, seal_no, kept_by, taken_at`,
      [n.delivery_note_id, stage, seal, keptBy, witness, note, req.subject.subjectId],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.quality_sample', s.sample_id);
    return s;
  });
  res.status(201).json(out);
}));

router.post('/quality-samples/:id/acknowledge', wrap(async (req, res) => {
  needUuid(req.params.id, 'sample_not_found');
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const s = (await client.query('SELECT sample_id, delivery_note_id, taken_by_org_id, acknowledged_at FROM procurement.quality_sample WHERE sample_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!s) fail(404, 'sample_not_found');
    await loadNote(client, s.delivery_note_id, me);
    if (s.taken_by_org_id === me) fail(409, 'cannot_acknowledge_own_sample');
    if (s.acknowledged_at) fail(409, 'sample_already_acknowledged');
    await client.query('UPDATE procurement.quality_sample SET acknowledged_by_org_id = $2, acknowledged_at = now() WHERE sample_id = $1', [s.sample_id, me]);
    await logAccess(client, 'write', 'procurement.quality_sample', s.sample_id);
    return { sample_id: s.sample_id, acknowledged: true };
  });
  res.json(out);
}));

router.post('/delivery-notes/:id/quality-results', wrap(async (req, res) => {
  const b = req.body || {};
  const testedBy = str(b.tested_by) || 'self';
  if (!['self', 'lab'].includes(testedBy)) fail(400, 'invalid_tested_by');
  const lab = str(b.lab_name) || null;
  // แล็บอิสระที่ตกลงกันในห้องเจรจา (agreed_lab) ใช้ชื่อแล็บจากข้อตกลง
  if (testedBy === 'lab' && b.agreed_lab !== true && (!lab || lab.length > 200)) fail(400, 'lab_name_required');
  const reportUrl = optUrl(b.report_url, 'invalid_report_url');
  const note = str(b.note) || null;
  if (note && note.length > 500) fail(400, 'invalid_note');
  const raw = b.values && typeof b.values === 'object' && !Array.isArray(b.values) ? b.values : null;
  if (!raw) fail(400, 'values_required');
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    if (!n.spec || !n.spec.parameters.length) fail(409, 'round_has_no_spec');
    await notSettled(client, n);
    const keys = new Set(n.spec.parameters.map((p) => p.key));
    const values = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v === '' || v === null || v === undefined) continue;
      if (!keys.has(k)) fail(400, 'unknown_parameter', { key: k });
      const x = Number(v);
      if (!Number.isFinite(x) || Math.abs(x) > 1e9) fail(400, 'invalid_value', { key: k });
      values[k] = x;
    }
    if (!Object.keys(values).length) fail(400, 'values_required');
    let sampleId = null;
    if (b.sample_id) {
      needUuid(b.sample_id, 'sample_not_found');
      const s = (await client.query('SELECT sample_id FROM procurement.quality_sample WHERE sample_id = $1 AND delivery_note_id = $2', [b.sample_id, n.delivery_note_id])).rows[0];
      if (!s) fail(404, 'sample_not_found');
      sampleId = s.sample_id;
    }
    const agreedLab = b.agreed_lab === true;
    let dispute = null;
    if (agreedLab) {
      dispute = (await client.query('SELECT * FROM procurement.quality_dispute WHERE delivery_note_id = $1 FOR UPDATE', [n.delivery_note_id])).rows[0];
      if (!dispute || dispute.status !== 'lab_pending') fail(409, 'no_agreed_lab');
      if (testedBy !== 'lab') fail(400, 'invalid_tested_by');
    }
    const ev = Q.evaluate(n.spec, values);
    const r = (await client.query(
      `INSERT INTO procurement.quality_result
         (delivery_note_id, sample_id, tested_by, lab_name, report_url, measured_values, quality_class, deduction_percent,
          evaluation, note, recorded_by_org_id)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb, $10, $11)
       RETURNING result_id, quality_class, deduction_percent, recorded_at`,
      [n.delivery_note_id, sampleId, testedBy === 'lab' ? 'lab' : n.side, testedBy === 'lab' ? (agreedLab ? dispute.lab_name : lab) : null, reportUrl,
        JSON.stringify(values), ev.missing.length ? null : ev.quality_class, ev.deduction_percent, JSON.stringify(ev.lines), note,
        req.subject.subjectId],
    )).rows[0];
    let settlement = null;
    if (agreedLab) {
      // ผลแล็บอิสระที่ทั้งสองฝ่ายตกลง: ผูกพัน — ใครบันทึกก็ได้
      await client.query(
        `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message, org_id)
         VALUES ($1, $2, 'lab_result', $3, $4)`,
        [dispute.dispute_id, n.side, `ผล ${dispute.lab_name}: Class ${ev.missing.length ? '-' : ev.quality_class} หัก ${ev.deduction_percent}%`, req.subject.subjectId],
      );
      settlement = await refreshSettlement(client, n, { result: { result_id: r.result_id, measured_values: values }, binding: true });
      if (!settlement || settlement.status !== 'accepted') {
        await client.query(`UPDATE procurement.quality_dispute SET status = 'open' WHERE dispute_id = $1 AND status = 'lab_pending'`, [dispute.dispute_id]);
      }
    } else if (n.side === 'buyer') {
      const d = (await client.query(`SELECT status FROM procurement.quality_dispute WHERE delivery_note_id = $1`, [n.delivery_note_id])).rows[0];
      // ระหว่างรอผลแล็บอิสระ ผลของผู้ซื้อเองไม่เปลี่ยนข้อเสนอ
      if (!d || d.status !== 'lab_pending') settlement = await refreshSettlement(client, n);
    }
    await logAccess(client, 'write', 'procurement.quality_result', r.result_id);
    return { result: { ...r, missing: ev.missing, lines: ev.lines }, settlement };
  });
  res.status(201).json(out);
}));

router.post('/delivery-notes/:id/quality-decision', wrap(async (req, res) => {
  const action = str(req.body && req.body.action);
  const note = str(req.body && req.body.note) || null;
  if (!['accept', 'dispute', 'waive'].includes(action)) fail(400, 'invalid_action');
  if (note && note.length > 1000) fail(400, 'invalid_note');
  const out = await db(req, async (client) => {
    const n = await loadNote(client, req.params.id, req.subject.subjectId);
    await settleDeemed(client, [n.delivery_note_id]);
    const s = (await client.query('SELECT * FROM procurement.quality_settlement WHERE delivery_note_id = $1 FOR UPDATE', [n.delivery_note_id])).rows[0];
    if (!s) fail(409, 'quality_not_proposed');
    if (s.status === 'accepted') fail(409, 'quality_settled');
    let row;
    if (action === 'accept') {
      if (n.side !== 'seller') fail(403, 'seller_only');
      row = (await client.query(
        `UPDATE procurement.quality_settlement SET status = 'accepted', accepted_how = 'seller', accepted_at = now()
          WHERE delivery_note_id = $1 RETURNING *`, [n.delivery_note_id],
      )).rows[0];
      await D.resolveDispute(client, n.delivery_note_id, 'seller_accepted', 'seller', note || 'ผู้ขายยอมรับผลการตรวจรับ');
    } else if (action === 'dispute') {
      if (n.side !== 'seller') fail(403, 'seller_only');
      if (s.status !== 'awaiting_seller') fail(409, 'quality_not_awaiting_seller');
      if (!note) fail(400, 'reason_required');
      row = (await client.query(
        `UPDATE procurement.quality_settlement SET status = 'negotiation', dispute_note = $2, seller_response_due = NULL
          WHERE delivery_note_id = $1 RETURNING *`, [n.delivery_note_id, note],
      )).rows[0];
      await D.ensureDispute(client, n.delivery_note_id, 'seller', note);
    } else {
      // ผู้ซื้อยอมรับโดยไม่หักราคาคุณภาพ (ปริมาณที่จ่ายยังเป็นไปตามน้ำหนัก)
      if (n.side !== 'buyer') fail(403, 'buyer_only');
      row = (await client.query(
        `UPDATE procurement.quality_settlement
            SET status = 'accepted', accepted_how = 'buyer_waived', accepted_at = now(), deduction_percent = 0,
                adjusted_unit_price = unit_price, adjusted_amount = round(payable_quantity * unit_price, 2), dispute_note = $2
          WHERE delivery_note_id = $1 RETURNING *`, [n.delivery_note_id, note],
      )).rows[0];
      await D.resolveDispute(client, n.delivery_note_id, 'buyer_waived', 'buyer', note || 'ผู้ซื้อยอมรับโดยไม่หักราคาคุณภาพ');
    }
    await logAccess(client, 'write', 'procurement.quality_settlement', n.delivery_note_id);
    return row;
  });
  res.json(out);
}));

module.exports = router;
module.exports.settleDeemed = settleDeemed;
module.exports.loadNote = loadNote;
module.exports.qualityView = qualityView;
