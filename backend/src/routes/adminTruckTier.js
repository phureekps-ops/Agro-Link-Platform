const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const FN = require('../lib/finance');
const FP = require('../lib/freightPricing');
const { fail, str, needUuid, wrap, txn } = require('../lib/logisticsCommon');

/**
 * รถประจำ / รถทั่วไป (db/grant_truck_tier_tq1.sql) · mount ที่ /admin
 *   GET /admin/truck-tiers                    อัตราที่ใช้อยู่ทั้งหมด + จำนวนรถแต่ละแบบ + อัตราเฉพาะที่มาก่อน
 *   PUT /admin/truck-tiers/settings           { bid_regular_minutes, fee: { regular, general } (ว่าง = ใช้อัตราตามบริการ/อัตรากลาง), fee_first (true = ใช้ก่อนอัตราตามบริการ), rates: { pickup|6w|10w|trailer: { monthly_fee, yearly_fee, regular_monthly_fee, regular_yearly_fee, entry_fee?, regular_entry_fee? } },
 *                                               share: { fee, member } (ร้อยละให้เจ้าของคิว) }   ส่งเฉพาะส่วนที่แก้ได้
 *   GET /admin/truck-tiers/vehicles?q=&tier=  รายชื่อรถ + เหตุผลที่เป็นรถประจำ
 *   PUT /admin/truck-tiers/vehicles/:id       { tier: auto|regular|general, reason }
 * เปลี่ยนอัตรามีผลกับงานและการแจ้งโอนครั้งต่อไป · งานที่ได้ผู้ขนส่งแล้วใช้อัตราที่ล็อกไว้
 */
const admin = express.Router();
admin.use('/truck-tiers', requireAuth, requirePlatform);
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const actor = (req) => `admin:${req.subject.adminId || 'platform'}`;
const CLASSES = ['motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'];
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const COMMON = `active AND carrier_org_id IS NULL AND job_type = 'all'`;
const num = (v, field, max, { empty = false } = {}) => {
  const s = str(v); if (!s) { if (empty) return null; fail(400, 'invalid_input', { field }); }
  const x = Number(s); if (!Number.isFinite(x) || x < 0 || x > max) fail(400, 'invalid_input', { field });
  return Math.round(x * 100) / 100;
};

async function read(c) {
  const ready = await FP.hasServiceFees(c); const first = ready ? 'before_service' : 'false AS before_service';
  const rows = (await c.query(`SELECT ${first}, truck_tier, fee_percent::float8 AS p FROM procurement.transport_fee_rule WHERE ${COMMON} AND effective_from <= ${TODAY} ORDER BY created_at DESC`)).rows;
  const of = (t) => { const r = rows.find((x) => x.truck_tier === t); return r ? r.p : null; };
  const m = (await c.query(`SELECT required, grace_days, entry_required, to_char(entry_from, 'YYYY-MM-DD') AS entry_from FROM procurement.carrier_membership_config WHERE id`)).rows[0];
  const share = (await c.query(`SELECT kind, percent::float8 AS p FROM logistics.share_rule WHERE active AND target_id IS NULL AND kind IN ('queue', 'member')`)).rows; const sh = (k) => (share.find((x) => x.kind === k) || { p: 0 }).p;
  return {
    bid_regular_minutes: (await c.query('SELECT bid_regular_minutes AS m FROM logistics.transport_settings')).rows[0].m,
    fee: { common: of('all'), regular: of('regular'), general: of('general'), first: rows.some((x) => x.before_service), service_ready: ready, service: Object.entries(await FP.serviceFees(c)).map(([k, p]) => ({ name_th: FP.SERVICE_TH[k], fee_percent: p })) },
    rates: (await c.query(`SELECT wheel_class, monthly_fee::float8 AS monthly_fee, yearly_fee::float8 AS yearly_fee, regular_monthly_fee::float8 AS regular_monthly_fee, regular_yearly_fee::float8 AS regular_yearly_fee, entry_fee::float8 AS entry_fee, regular_entry_fee::float8 AS regular_entry_fee
                             FROM procurement.carrier_membership_rate ORDER BY array_position(ARRAY['motorcycle','car','suv','pickup','6w','10w','trailer'], wheel_class)`)).rows,
    membership: m, share: { fee: sh('queue'), member: sh('member') },
    counts: (await c.query(`SELECT count(*) FILTER (WHERE t = 'regular')::int AS regular, count(*) FILTER (WHERE t = 'general')::int AS general, count(*) FILTER (WHERE s)::int AS manual
                              FROM (SELECT logistics.truck_tier(v.carrier_vehicle_id) AS t, EXISTS (SELECT 1 FROM logistics.truck_tier_set z WHERE z.carrier_vehicle_id = v.carrier_vehicle_id) AS s
                                      FROM logistics.carrier_vehicle v WHERE v.status = 'active' AND NOT procurement.is_demo_org(v.org_id)) x`)).rows[0],
    // อัตราเฉพาะที่ใช้ก่อนอัตราในหน้านี้ (ผู้ขนส่งรายนั้น หรือประเภทงานนั้น)
    special: (await c.query(`SELECT ${ready ? 'x.before_service' : 'false AS before_service'}, x.job_type, x.truck_tier, x.fee_percent::float8 AS fee_percent, o.org_name AS carrier_name FROM procurement.transport_fee_rule x LEFT JOIN identity.organization o ON o.org_id = x.carrier_org_id
                              WHERE x.active AND NOT (x.carrier_org_id IS NULL AND x.job_type = 'all') ORDER BY o.org_name NULLS FIRST, x.job_type LIMIT 50`)).rows,
  };
}
admin.get('/truck-tiers', wrap((req) => db(req, read)));

/** ค่าบริหารของรถแบบหนึ่ง: เปลี่ยน = ปิดแถวเดิมแล้วเพิ่มแถวใหม่ (เก็บประวัติ) · null = กลับไปใช้อัตรากลาง */
async function setFee(c, tier, pct, by, first) {
  const old = (await c.query(`SELECT * FROM procurement.transport_fee_rule WHERE ${COMMON} AND truck_tier = $1 ORDER BY created_at DESC FOR UPDATE`, [tier])).rows;
  const lead = first === undefined ? Boolean(old[0] && old[0].before_service) : first;
  if (old.length === 1 && pct !== null && Number(old[0].fee_percent) === pct && Boolean(old[0].before_service) === lead) return;
  if (!old.length && pct === null) return;
  const from = old[0] || (await c.query(`SELECT * FROM procurement.transport_fee_rule WHERE ${COMMON} AND truck_tier = 'all' ORDER BY created_at DESC LIMIT 1`)).rows[0] || {};
  let id = null;
  if (pct !== null) {
    id = (await c.query(`INSERT INTO procurement.transport_fee_rule (job_type, fee_percent, min_fee, max_fee, fee_basis, truck_tier, note, created_by) VALUES ('all', $1, $2, $3, $4, $5, $6, $7) RETURNING rule_id`,
      [pct, from.min_fee ?? null, from.max_fee ?? null, from.fee_basis || 'freight', tier, tier === 'regular' ? 'รถประจำ' : 'รถทั่วไป', by])).rows[0].rule_id;
  }
  if (id && lead) await c.query('UPDATE procurement.transport_fee_rule SET before_service = true WHERE rule_id = $1', [id]);
  if (old.length) await c.query(`UPDATE procurement.transport_fee_rule SET active = false, effective_to = GREATEST(effective_from, ${TODAY}), replaced_by = $2, updated_at = now() WHERE rule_id = ANY($1::uuid[])`, [old.map((r) => r.rule_id), id]);
}
admin.put('/truck-tiers/settings', wrap((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {}; const by = actor(req);
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('truck_tier_settings'))`);
  if (b.bid_regular_minutes !== undefined) {
    const m = num(b.bid_regular_minutes, 'bid_regular_minutes', 1440); if (!Number.isInteger(m)) fail(400, 'invalid_input', { field: 'bid_regular_minutes' });
    await c.query('UPDATE logistics.transport_settings SET bid_regular_minutes = $1, updated_by = $2, updated_at = now()', [m, by]);
  }
  const first = b.fee_first === undefined ? undefined : b.fee_first === true; if (first && !(await FP.hasServiceFees(c))) fail(503, 'service_fee_not_ready');
  if (b.fee !== undefined) for (const t of ['regular', 'general']) if ((b.fee || {})[t] !== undefined) await setFee(c, t, num(b.fee[t], `fee_${t}`, 20, { empty: true }), by, first); // eslint-disable-line no-await-in-loop
  if (b.rates !== undefined) {
    for (const [k, r] of Object.entries(b.rates || {})) {
      if (!CLASSES.includes(k)) fail(400, 'invalid_wheel_class', { valid: CLASSES });
      const v = [num(r.monthly_fee, 'monthly_fee', 1e7), num(r.yearly_fee, 'yearly_fee', 1e7), num(r.regular_monthly_fee, 'regular_monthly_fee', 1e7, { empty: true }), num(r.regular_yearly_fee, 'regular_yearly_fee', 1e7, { empty: true })];
      // eslint-disable-next-line no-await-in-loop
      await c.query('UPDATE procurement.carrier_membership_rate SET monthly_fee = $2, yearly_fee = $3, regular_monthly_fee = $4, regular_yearly_fee = $5, updated_at = now() WHERE wheel_class = $1', [k, ...v]);
      // eslint-disable-next-line no-await-in-loop
      if (r.entry_fee !== undefined) await c.query('UPDATE procurement.carrier_membership_rate SET entry_fee = $2, regular_entry_fee = $3 WHERE wheel_class = $1', [k, num(r.entry_fee, 'entry_fee', 1e7), num(r.regular_entry_fee, 'regular_entry_fee', 1e7, { empty: true })]);
    }
    if ((await c.query(`SELECT 1 FROM procurement.carrier_membership_config WHERE id AND required AND NOT EXISTS (SELECT 1 FROM procurement.carrier_membership_rate WHERE GREATEST(monthly_fee, yearly_fee, regular_monthly_fee, regular_yearly_fee) > 0)`)).rowCount) fail(400, 'membership_fee_required');
    if ((await c.query(`SELECT 1 FROM procurement.carrier_membership_config WHERE id AND entry_required AND NOT EXISTS (SELECT 1 FROM procurement.carrier_membership_rate WHERE GREATEST(entry_fee, regular_entry_fee) > 0)`)).rowCount) fail(400, 'entry_fee_required');
  }
  if (b.share !== undefined) {
    for (const [k, kind] of [['fee', 'queue'], ['member', 'member']]) {
      if ((b.share || {})[k] === undefined) continue;
      const pct = num(b.share[k], `share_${k}`, 100);
      // eslint-disable-next-line no-await-in-loop
      const now = (await c.query('SELECT percent::float8 AS p FROM logistics.share_rule WHERE active AND kind = $1 AND target_id IS NULL', [kind])).rows[0];
      if (!now || now.p !== pct) await FN.setShareRule(c, { actor: by }, { kind, percent: pct }); // eslint-disable-line no-await-in-loop
    }
  }
  await logAccess(c, 'write', 'logistics.truck_tier_settings', null);
  return read(c);
}))));

admin.get('/truck-tiers/vehicles', wrap((req) => db(req, async (c) => {
  const tier = str(req.query.tier); if (tier && !['regular', 'general', 'manual'].includes(tier)) fail(400, 'invalid_tier');
  return { vehicles: (await c.query(
    `SELECT * FROM (SELECT v.carrier_vehicle_id, v.license_plate, v.plate_province, v.wheel_class, o.org_name, logistics.truck_tier(v.carrier_vehicle_id) AS tier, s.tier AS manual, s.reason, s.set_at, to_char(vm.paid_until, 'YYYY-MM-DD') AS paid_until,
              (SELECT string_agg(DISTINCT x.name, ' · ') FROM (SELECT q.name FROM logistics.truck_queue_member m JOIN logistics.truck_queue q ON q.queue_id = m.queue_id WHERE m.carrier_vehicle_id = v.carrier_vehicle_id AND m.status = 'active' AND m.member_type <> 'temporary' AND q.status = 'active'
                  UNION ALL SELECT r.name FROM logistics.route_truck t JOIN logistics.transport_route r ON r.route_id = t.route_id WHERE t.carrier_vehicle_id = v.carrier_vehicle_id AND t.status = 'active' AND r.status = 'active') x) AS places
         FROM logistics.carrier_vehicle v JOIN identity.organization o ON o.org_id = v.org_id LEFT JOIN logistics.truck_tier_set s ON s.carrier_vehicle_id = v.carrier_vehicle_id LEFT JOIN procurement.carrier_vehicle_membership vm ON vm.carrier_vehicle_id = v.carrier_vehicle_id
        WHERE v.status = 'active' AND NOT procurement.is_demo_org(v.org_id) AND ($1 = '' OR v.license_plate ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%')) z
      WHERE $2 = '' OR ($2 = 'manual' AND z.manual IS NOT NULL) OR z.tier = $2 ORDER BY (z.tier = 'general'), z.org_name, z.license_plate LIMIT 100`, [str(req.query.q).slice(0, 80), tier],
  )).rows };
})));
admin.put('/truck-tiers/vehicles/:id', wrap((req) => db(req, (c) => txn(c, async () => {
  needUuid(req.params.id, 'vehicle_not_found'); const b = req.body || {}; const tier = str(b.tier);
  if (!['auto', 'regular', 'general'].includes(tier)) fail(400, 'invalid_tier');
  if (!(await c.query('SELECT 1 FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [req.params.id])).rowCount) fail(404, 'vehicle_not_found');
  if (tier === 'auto') await c.query('DELETE FROM logistics.truck_tier_set WHERE carrier_vehicle_id = $1', [req.params.id]);
  else {
    const why = str(b.reason); if (why.length < 3 || why.length > 300) fail(400, 'reason_required');
    await c.query(`INSERT INTO logistics.truck_tier_set (carrier_vehicle_id, tier, reason, set_by) VALUES ($1, $2, $3, $4) ON CONFLICT (carrier_vehicle_id) DO UPDATE SET tier = EXCLUDED.tier, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by, set_at = now()`, [req.params.id, tier, why, actor(req)]);
  }
  await logAccess(c, 'write', 'logistics.truck_tier_set', req.params.id);
  return { ok: true, tier: (await c.query('SELECT logistics.truck_tier($1) AS t', [req.params.id])).rows[0].t };
}))));

module.exports = { admin };
