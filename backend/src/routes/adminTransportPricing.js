const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const FP = require('../lib/freightPricing');
const GA = require('../lib/marketGather');
const QS = require('../lib/queueShip');

/**
 * ทีมงานตั้งราคาค่าขนส่งและค่าธรรมเนียมขนส่ง (db/grant_transport_network_p1.sql) · mount ที่ /admin
 *   GET  /admin/transport-pricing?history=1        ช่วงราคา + ค่าบริการเพิ่มเติม + อัตราค่าธรรมเนียม (history=1 รวมแถวที่ปิดแล้ว)
 *   POST /admin/freight-pricing-rules              { vehicle_class, min_km, max_km?, base_price, price_per_km, effective_from?, note? }
 *   PUT  /admin/freight-pricing-rules/:id          แก้ = ปิดแถวเดิม (active=false · effective_to=วันนี้ · replaced_by) + เพิ่มแถวใหม่ (เก็บประวัติ)
 *   POST /admin/freight-pricing-rules/:id/deactivate
 *   POST /admin/freight-surcharges · PUT /admin/freight-surcharges/:id · POST .../:id/deactivate   { code, name_th, unit, amount, vehicle_class? }
 *   POST /admin/transport-fee-rules · PUT /admin/transport-fee-rules/:id · POST .../:id/deactivate
 *        { job_type: all|direct|multi_stop|cross_border|heavy|procurement|group_buy, fee_basis?: freight|trip, truck_tier?: all|regular|general, carrier_org_id?, fee_percent, min_fee?, max_fee?, effective_from?, note? }
 *   GET  /admin/transport-carriers?q=              ผู้ขนส่ง (สำหรับอัตราพิเศษตามสัญญา)
 *   GET/PUT /admin/transport-fee-config            { promptpay_id?, promptpay_name?, overdue_grace_days, block_on_overdue } (grant_transport_network_p3.sql)
 * อัตราที่ใช้กับงานที่ยืนยันแล้วถูกบันทึกไว้กับงาน — แก้อัตราไม่กระทบงานเดิม
 */
const router = express.Router();
for (const p of ['/transport-pricing', '/freight-pricing-rules', '/freight-surcharges', '/transport-fee-rules', '/transport-carriers', '/transport-fee-config', '/transport-service-fees', '/transport-gather-rate']) {
  router.use(p, requireAuth, requirePlatform);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));
const bad = (error, extra) => { throw FP.httpErr(400, error, extra); };
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const n = (v) => (v === null || v === undefined ? null : Number(v));
const optNum = (v, field, max) => {
  if (v === undefined || v === null || v === '') return null;
  const x = Number(v);
  if (!Number.isFinite(x) || x < 0 || x > max) bad('invalid_input', { field });
  return Math.round(x * 100) / 100;
};
const reqNum = (v, field, max) => { const x = optNum(v, field, max); if (x === null) bad('invalid_input', { field }); return x; };
const optDate = (v) => {
  const s = str(v);
  if (!s) return null;
  if (!DATE_RE.test(s)) bad('invalid_input', { field: 'effective_from' });
  return s;
};
const note = (v) => { const s = str(v); if (s.length > 500) bad('invalid_input', { field: 'note' }); return s || null; };
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}

// ------------------------------------------------------------------ อัตราตามบริการ (grant_transport_service_fee_sf1.sql)
/** ฝากส่งรายกล่องที่คิวรถตั้งได้เมื่อรัน grant_market_queue_ship_qs1.sql แล้ว · ยังไม่เคยตั้ง = 0 ไม่คิด */
const feeKeys = async (c) => { const boxes = await QS.ready(c); return Object.keys(FP.SERVICE_TH).filter((k) => boxes || k !== 'queue_parcel'); };
/** ready=false = ยังไม่ได้รัน SQL ใช้อัตราเริ่มต้น แก้ไม่ได้ */
async function serviceFeeView(c) {
  const ready = await FP.hasServiceFees(c); const rates = await FP.serviceFees(c); const keys = await feeKeys(c);
  const rows = ready ? (await c.query(`SELECT service_key, fee_percent::float8 AS fee_percent, active, note, created_by, created_at, closed_at FROM procurement.transport_service_fee ORDER BY created_at DESC, closed_at DESC NULLS FIRST LIMIT 60`)).rows : [];
  return { ready, rates: keys.map((k) => { const r = rows.find((x) => x.active && x.service_key === k); return { key: k, name_th: FP.SERVICE_TH[k], fee_percent: rates[k] ?? 0, since: r ? r.created_at : null, by: r ? r.created_by : null }; }),
    history: rows.map((r) => ({ ...r, name_th: FP.SERVICE_TH[r.service_key] })) };
}
/** PUT /admin/transport-service-fees { rates: { pickup: 8, … }, note? } — ส่งเฉพาะที่แก้ได้ · ใช้กับงานที่ได้ผู้ขนส่งหลังบันทึก */
router.put('/transport-service-fees', async (req, res, next) => {
  try {
    res.json(await db(req, (c) => txn(c, async () => {
      if (!(await FP.hasServiceFees(c))) throw FP.httpErr(503, 'service_fee_not_ready');
      const keys = await feeKeys(c); const b = req.body || {}; const why = note(b.note); const want = Object.entries(b.rates && typeof b.rates === 'object' ? b.rates : {});
      if (!want.length || want.some(([k]) => !keys.includes(k))) bad('invalid_input', { field: 'rates' });
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('transport_service_fee'))`);
      const now = await FP.serviceFees(c);
      for (const [k, v] of want) {
        const pct = reqNum(v, `rates.${k}`, 20);
        if (pct === (now[k] ?? 0)) continue;
        // eslint-disable-next-line no-await-in-loop
        await c.query('UPDATE procurement.transport_service_fee SET active = false, closed_by = $2, closed_at = now() WHERE service_key = $1 AND active', [k, by(req)]);
        // eslint-disable-next-line no-await-in-loop
        await c.query('INSERT INTO procurement.transport_service_fee (service_key, fee_percent, note, created_by) VALUES ($1, $2, $3, $4)', [k, pct, why, by(req)]);
      }
      await logAccess(c, 'write', 'procurement.transport_service_fee', null);
      return serviceFeeView(c);
    })));
  } catch (err) { send(res, next, err); }
});

/** PUT /admin/transport-gather-rate { percent: 0–20, note? } ค่ารวบรวมสินค้าจากผู้ซื้อ (lib/marketGather.js) — 0 = ไม่คิด · ใช้กับรถที่เรียกหลังบันทึก */
router.put('/transport-gather-rate', async (req, res, next) => {
  try { res.json(await db(req, (c) => txn(c, async () => { const b = req.body || {}; await GA.setRate(c, reqNum(b.percent, 'percent', 20), note(b.note), by(req)); await logAccess(c, 'write', 'market.gather_rate', null); return GA.admin(c); }))); } catch (err) { send(res, next, err); }
});

// ------------------------------------------------------------------ อ่าน
router.get('/transport-pricing', async (req, res, next) => {
  const all = str(req.query.history) === '1';
  try {
    const out = await db(req, async (c) => {
      const where = all ? '' : 'WHERE x.active';
      const pricing = (await c.query(
        `SELECT x.rule_id, x.vehicle_class, x.min_km, x.max_km, x.base_price, x.price_per_km, to_char(x.effective_from, 'YYYY-MM-DD') AS effective_from,
                to_char(x.effective_to, 'YYYY-MM-DD') AS effective_to, x.active, x.note, x.created_by, x.created_at
           FROM procurement.freight_pricing_rule x ${where} ORDER BY x.vehicle_class, x.min_km, x.created_at DESC`,
      )).rows.map((r) => ({ ...r, min_km: n(r.min_km), max_km: n(r.max_km), base_price: n(r.base_price), price_per_km: n(r.price_per_km), vehicle_name: FP.VEHICLE_TH[r.vehicle_class] }));
      const surcharges = (await c.query(
        `SELECT x.surcharge_id, x.code, x.name_th, x.unit, x.amount, x.vehicle_class, x.active, x.created_by, x.created_at
           FROM procurement.freight_surcharge x ${where} ORDER BY x.name_th, x.created_at DESC`,
      )).rows.map((r) => ({ ...r, amount: n(r.amount) }));
      const ready = await FP.hasServiceFees(c);
      const fees = (await c.query(
        `SELECT x.rule_id, ${ready ? 'x.before_service' : 'false'} AS before_service, x.job_type, x.carrier_org_id, o.org_name AS carrier_name, x.fee_percent, x.min_fee, x.max_fee, x.fee_basis, x.truck_tier,
                to_char(x.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(x.effective_to, 'YYYY-MM-DD') AS effective_to,
                x.active, x.note, x.created_by, x.created_at
           FROM procurement.transport_fee_rule x LEFT JOIN identity.organization o ON o.org_id = x.carrier_org_id
           ${where} ORDER BY (x.carrier_org_id IS NOT NULL), x.job_type, x.truck_tier, x.created_at DESC`,
      )).rows.map((r) => ({ ...r, fee_percent: n(r.fee_percent), min_fee: n(r.min_fee), max_fee: n(r.max_fee) }));
      return { service_fees: await serviceFeeView(c), gather: await GA.admin(c), pricing_rules: pricing, surcharges, fee_rules: fees, vehicle_classes: FP.VEHICLE_TH, job_types: FP.JOB_TYPES, units: FP.UNITS };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/transport-carriers', async (req, res, next) => {
  const q = str(req.query.q).slice(0, 100);
  try {
    const rows = await db(req, async (c) => (await c.query(
      `SELECT o.org_id, o.org_name, o.region_code FROM identity.organization o
        WHERE (o.org_type = 'Logistics' OR EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id = o.org_id AND r.role_type = 'Logistics' AND r.status = 'Verified'))
          AND ($1 = '' OR o.org_name ILIKE '%' || $1 || '%')
        ORDER BY o.org_name LIMIT 30`, [q],
    )).rows);
    res.json(rows);
  } catch (err) { send(res, next, err); }
});

// ------------------------------------------------------------------ ช่วงราคาค่าขนส่ง
function cleanBand(b) {
  const vc = str(b.vehicle_class);
  if (!FP.VEHICLE_CLASSES.includes(vc)) bad('invalid_input', { field: 'vehicle_class' });
  const minKm = reqNum(b.min_km === undefined || b.min_km === '' ? 0 : b.min_km, 'min_km', 5000);
  const maxKm = optNum(b.max_km, 'max_km', 5000);
  if (maxKm !== null && maxKm <= minKm) bad('invalid_input', { field: 'max_km' });
  const base = reqNum(b.base_price === undefined || b.base_price === '' ? 0 : b.base_price, 'base_price', 1e7);
  const perKm = reqNum(b.price_per_km === undefined || b.price_per_km === '' ? 0 : b.price_per_km, 'price_per_km', 1e5);
  if (!(base > 0 || perKm > 0)) bad('invalid_input', { field: 'base_price' });
  return { vc, minKm, maxKm, base, perKm, from: optDate(b.effective_from), note: note(b.note) };
}
async function bandOverlap(c, x, exceptId) {
  const hit = (await c.query(
    `SELECT rule_id, min_km, max_km FROM procurement.freight_pricing_rule
      WHERE active AND vehicle_class = $1 AND ($4::uuid IS NULL OR rule_id <> $4::uuid)
        AND (max_km IS NULL OR $2 < max_km) AND ($3::numeric IS NULL OR min_km < $3)
      LIMIT 1`, [x.vc, x.minKm, x.maxKm, exceptId || null],
  )).rows[0];
  if (hit) throw FP.httpErr(409, 'pricing_band_overlap', { rule_id: hit.rule_id, min_km: n(hit.min_km), max_km: n(hit.max_km) });
}
const insertBand = async (c, x, who) => (await c.query(
  `INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, max_km, base_price, price_per_km, effective_from, note, created_by)
   VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, ${TODAY}), $7, $8) RETURNING rule_id`,
  [x.vc, x.minKm, x.maxKm, x.base, x.perKm, x.from, x.note, who],
)).rows[0];

router.post('/freight-pricing-rules', async (req, res, next) => {
  try {
    const out = await db(req, (c) => txn(c, async () => {
      const x = cleanBand(req.body || {});
      await bandOverlap(c, x, null);
      const r = await insertBand(c, x, by(req));
      await logAccess(c, 'write', 'procurement.freight_pricing_rule', r.rule_id);
      return r;
    }));
    res.status(201).json(out);
  } catch (err) { send(res, next, err); }
});

/** แก้แถว = ปิดแถวเดิม + เพิ่มแถวใหม่ (ประวัติยังอยู่) */
async function replaceRow(req, res, next, table, idCol, clean, check, insert) {
  const id = str(req.params.id);
  try {
    if (!UUID_RE.test(id)) throw FP.httpErr(404, 'not_found');
    const out = await db(req, (c) => txn(c, async () => {
      const old = (await c.query(`SELECT ${idCol}, active FROM procurement.${table} WHERE ${idCol} = $1 FOR UPDATE`, [id])).rows[0];
      if (!old) throw FP.httpErr(404, 'not_found');
      if (!old.active) throw FP.httpErr(409, 'already_inactive');
      const x = clean(req.body || {});
      if (check) await check(c, x, id);
      await c.query(`UPDATE procurement.${table} SET active = false, updated_at = now() WHERE ${idCol} = $1`, [id]);
      if (table !== 'freight_surcharge') {
        await c.query(`UPDATE procurement.${table} SET effective_to = GREATEST(effective_from, ${TODAY}) WHERE ${idCol} = $1`, [id]);
      }
      const r = await insert(c, x, by(req));
      await c.query(`UPDATE procurement.${table} SET replaced_by = $2 WHERE ${idCol} = $1`, [id, r[idCol]]);
      await logAccess(c, 'write', `procurement.${table}`, id);
      return r;
    }));
    res.json(out);
  } catch (err) { send(res, next, err); }
}
async function deactivateRow(req, res, next, table, idCol) {
  const id = str(req.params.id);
  try {
    if (!UUID_RE.test(id)) throw FP.httpErr(404, 'not_found');
    const out = await db(req, async (c) => {
      const r = (await c.query(
        `UPDATE procurement.${table} SET active = false, updated_at = now() WHERE ${idCol} = $1 AND active RETURNING ${idCol}`, [id],
      )).rows[0];
      if (!r) throw FP.httpErr(404, 'not_found');
      await logAccess(c, 'write', `procurement.${table}`, id);
      return { ok: true };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
}

router.put('/freight-pricing-rules/:id', (req, res, next) => replaceRow(req, res, next, 'freight_pricing_rule', 'rule_id', cleanBand, bandOverlap, insertBand));
router.post('/freight-pricing-rules/:id/deactivate', (req, res, next) => deactivateRow(req, res, next, 'freight_pricing_rule', 'rule_id'));

// ------------------------------------------------------------------ ค่าบริการเพิ่มเติม
function cleanSurcharge(b) {
  const code = str(b.code).toLowerCase();
  if (!/^[a-z0-9_]{2,40}$/.test(code)) bad('invalid_input', { field: 'code' });
  const name = str(b.name_th);
  if (name.length < 2 || name.length > 120) bad('invalid_input', { field: 'name_th' });
  const unit = str(b.unit);
  if (!FP.UNITS.includes(unit)) bad('invalid_input', { field: 'unit' });
  const vc = str(b.vehicle_class) || null;
  if (vc && !FP.VEHICLE_CLASSES.includes(vc)) bad('invalid_input', { field: 'vehicle_class' });
  return { code, name, unit, amount: reqNum(b.amount, 'amount', 1e6), vc };
}
async function surchargeDup(c, x, exceptId) {
  const hit = (await c.query(
    `SELECT 1 FROM procurement.freight_surcharge WHERE active AND code = $1 AND COALESCE(vehicle_class, '*') = COALESCE($2, '*')
        AND ($3::uuid IS NULL OR surcharge_id <> $3::uuid)`, [x.code, x.vc, exceptId || null],
  )).rows[0];
  if (hit) throw FP.httpErr(409, 'surcharge_code_taken');
}
const insertSurcharge = async (c, x, who) => (await c.query(
  `INSERT INTO procurement.freight_surcharge (code, name_th, unit, amount, vehicle_class, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING surcharge_id`,
  [x.code, x.name, x.unit, x.amount, x.vc, who],
)).rows[0];
router.post('/freight-surcharges', async (req, res, next) => {
  try {
    const out = await db(req, (c) => txn(c, async () => {
      const x = cleanSurcharge(req.body || {});
      await surchargeDup(c, x, null);
      const r = await insertSurcharge(c, x, by(req));
      await logAccess(c, 'write', 'procurement.freight_surcharge', r.surcharge_id);
      return r;
    }));
    res.status(201).json(out);
  } catch (err) { send(res, next, err); }
});
router.put('/freight-surcharges/:id', (req, res, next) => replaceRow(req, res, next, 'freight_surcharge', 'surcharge_id', cleanSurcharge, surchargeDup, insertSurcharge));
router.post('/freight-surcharges/:id/deactivate', (req, res, next) => deactivateRow(req, res, next, 'freight_surcharge', 'surcharge_id'));

// ------------------------------------------------------------------ ค่าธรรมเนียมขนส่ง
function cleanFee(b) {
  const jobType = str(b.job_type) || 'all';
  if (!FP.JOB_TYPES.includes(jobType)) bad('invalid_input', { field: 'job_type' });
  const carrier = str(b.carrier_org_id) || null;
  if (carrier && !UUID_RE.test(carrier)) bad('invalid_input', { field: 'carrier_org_id' });
  const pct = reqNum(b.fee_percent, 'fee_percent', 20);
  const minFee = optNum(b.min_fee, 'min_fee', 1e7);
  const maxFee = optNum(b.max_fee, 'max_fee', 1e7);
  if (minFee !== null && maxFee !== null && maxFee < minFee) bad('invalid_input', { field: 'max_fee' });
  const basis = str(b.fee_basis) || 'freight'; if (!FP.FEE_BASES.includes(basis)) bad('invalid_input', { field: 'fee_basis' });
  const tier = str(b.truck_tier) || 'all'; if (!['all', 'regular', 'general'].includes(tier)) bad('invalid_input', { field: 'truck_tier' });
  // ใช้ก่อนอัตราตามบริการ: เฉพาะอัตราที่ระบุผู้ขนส่ง ประเภทงาน หรือแบบรถ · งานจัดซื้อ/ซื้อรวมใช้ตารางนี้อยู่แล้ว
  const first = b.before_service === true && !['procurement', 'group_buy'].includes(jobType) && (jobType !== 'all' || Boolean(carrier) || tier !== 'all');
  return { first, tier, basis, jobType, carrier, pct, minFee, maxFee, from: optDate(b.effective_from), note: note(b.note) };
}
async function feeDup(c, x, exceptId) {
  // อัตราทั่วไป (ทุกงาน ทุกราย ทุกคัน) ต้องมีเสมอ — แก้ให้เป็นอัตราเฉพาะไม่ได้
  if (exceptId && (x.jobType !== 'all' || x.carrier || x.tier !== 'all') && (await c.query(`SELECT 1 FROM procurement.transport_fee_rule WHERE rule_id = $1 AND job_type = 'all' AND carrier_org_id IS NULL AND truck_tier = 'all'`, [exceptId])).rowCount) throw FP.httpErr(409, 'default_fee_rule_required');
  if (x.carrier) {
    const org = (await c.query('SELECT 1 FROM identity.organization WHERE org_id = $1', [x.carrier])).rows[0];
    if (!org) throw FP.httpErr(400, 'invalid_input', { field: 'carrier_org_id' });
  }
  const hit = (await c.query(
    `SELECT rule_id FROM procurement.transport_fee_rule WHERE active AND job_type = $1 AND carrier_org_id IS NOT DISTINCT FROM $2::uuid
        AND ($3::uuid IS NULL OR rule_id <> $3::uuid) AND truck_tier = $4`, [x.jobType, x.carrier, exceptId || null, x.tier],
  )).rows[0];
  if (hit) throw FP.httpErr(409, 'fee_rule_exists', { rule_id: hit.rule_id });
}
const insertFee = async (c, x, who) => {
  const r = await insertFeeRow(c, x, who);
  if (x.first) { if (!(await FP.hasServiceFees(c))) throw FP.httpErr(503, 'service_fee_not_ready'); await c.query('UPDATE procurement.transport_fee_rule SET before_service = true WHERE rule_id = $1', [r.rule_id]); }
  return r;
};
const insertFeeRow = async (c, x, who) => (await c.query(
  `INSERT INTO procurement.transport_fee_rule (job_type, carrier_org_id, fee_percent, min_fee, max_fee, effective_from, note, created_by, fee_basis, truck_tier)
   VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, ${TODAY}), $7, $8, $9, $10) RETURNING rule_id`,
  [x.jobType, x.carrier, x.pct, x.minFee, x.maxFee, x.from, x.note, who, x.basis, x.tier],
)).rows[0];
router.post('/transport-fee-rules', async (req, res, next) => {
  try {
    const out = await db(req, (c) => txn(c, async () => {
      const x = cleanFee(req.body || {});
      await feeDup(c, x, null);
      const r = await insertFee(c, x, by(req));
      await logAccess(c, 'write', 'procurement.transport_fee_rule', r.rule_id);
      return r;
    }));
    res.status(201).json(out);
  } catch (err) { send(res, next, err); }
});
router.put('/transport-fee-rules/:id', (req, res, next) => replaceRow(req, res, next, 'transport_fee_rule', 'rule_id', cleanFee, feeDup, insertFee));
// ต้องมีอัตราทั่วไป (ทุกงาน · ไม่ระบุผู้ขนส่ง) อย่างน้อย 1 แถวเสมอ — ปิดไม่ได้ ให้แก้อัตราแทน (ตั้ง 0% ได้)
router.post('/transport-fee-rules/:id/deactivate', async (req, res, next) => {
  try {
    if (UUID_RE.test(str(req.params.id))) {
      const row = await db(req, async (c) => (await c.query(
        'SELECT job_type, carrier_org_id, truck_tier FROM procurement.transport_fee_rule WHERE rule_id = $1 AND active', [req.params.id],
      )).rows[0]);
      if (row && row.job_type === 'all' && !row.carrier_org_id && row.truck_tier === 'all') throw FP.httpErr(409, 'default_fee_rule_required');
    }
  } catch (err) { send(res, next, err); return; }
  deactivateRow(req, res, next, 'transport_fee_rule', 'rule_id');
});

// ------------------------------------------------------------------ การชำระค่าธรรมเนียม (พร้อมเพย์ · ผ่อนผัน · ระงับงานใหม่)
router.get('/transport-fee-config', async (req, res, next) => {
  try {
    res.json(await db(req, async (c) => (await c.query(
      'SELECT promptpay_id, promptpay_name, overdue_grace_days, block_on_overdue, updated_by, updated_at FROM procurement.transport_fee_config WHERE id',
    )).rows[0] || {}));
  } catch (err) { send(res, next, err); }
});
router.put('/transport-fee-config', async (req, res, next) => {
  const b = req.body || {};
  try {
    const pp = str(b.promptpay_id).replace(/[\s-]/g, '') || null;
    if (pp && !/^(0[0-9]{9}|[0-9]{13})$/.test(pp)) bad('invalid_input', { field: 'promptpay_id' });
    const name = str(b.promptpay_name) || null;
    if (name && name.length > 200) bad('invalid_input', { field: 'promptpay_name' });
    const grace = Number(b.overdue_grace_days);
    if (!Number.isInteger(grace) || grace < 0 || grace > 90) bad('invalid_input', { field: 'overdue_grace_days' });
    const block = b.block_on_overdue !== false;
    const out = await db(req, async (c) => {
      const r = (await c.query(
        `INSERT INTO procurement.transport_fee_config (id, promptpay_id, promptpay_name, overdue_grace_days, block_on_overdue, updated_by, updated_at)
         VALUES (true, $1, $2, $3, $4, $5, now())
         ON CONFLICT (id) DO UPDATE SET promptpay_id = EXCLUDED.promptpay_id, promptpay_name = EXCLUDED.promptpay_name,
           overdue_grace_days = EXCLUDED.overdue_grace_days, block_on_overdue = EXCLUDED.block_on_overdue, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING promptpay_id, promptpay_name, overdue_grace_days, block_on_overdue, updated_at`, [pp, name, grace, block, by(req)],
      )).rows[0];
      await logAccess(c, 'write', 'procurement.transport_fee_config', null);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
