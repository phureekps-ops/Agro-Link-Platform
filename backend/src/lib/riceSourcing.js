/**
 * หยงดิจิทัล — รอบจัดหาข้าวสารจากหลายโรงสีส่งผู้ส่งออก (backend/db/grant_rice_sourcing.sql)
 *
 *   allocate(...)        จัดสรรจากต้นทุนถึงโกดังต่ำสุด (ราคาหน้าโรงสี + ค่าขนส่งต่ำสุดของต้นทาง) — ฟังก์ชันล้วน
 *   checkManual(...)     ตรวจผลจัดสรรที่ผู้ส่งออกปรับเอง
 *   proposeAllocation()  ปิดรับข้อเสนอแล้วสร้างข้อเสนอผลจัดสรร (state = proposed)
 *   backfill()           โรงสีปฏิเสธ/หมดเวลา → เลื่อนรายถัดไปขึ้นมาแทน (state = pending_mill)
 *   finalizeIfDone()     ไม่มีรายที่รอโรงสียืนยันแล้ว → ออกสัญญา/ใบสั่งซื้อรายโรงสี → completed
 *   sweep()              งานตั้งเวลา (ทุก 1 นาที): ปิดรอบที่ถึงเวลา + หมดเวลายืนยันของโรงสี
 *   scoreOffers(...)     คะแนนจับคู่ (grant_rice_procurement.sql) S = 0.30Q + 0.25P + 0.15D + 0.15A + 0.15R — ฟังก์ชันล้วน
 *
 * วิธีจัดสรรของรอบ (allocation_method): 'landed_cost' = ต้นทุนถึงโกดังต่ำสุดก่อน (เดิม) · 'score' = คะแนนจับคู่สูงสุดก่อน
 * เงื่อนไขบังคับ (ไม่ผ่าน = ไม่จัดสรรแม้คะแนนสูง): ต้องรู้ค่าขนส่ง (ราคาหน้าโรงสี) · ล็อตที่ไม่ผ่านคุณภาพ ·
 * ปริมาณขั้นต่ำ · จำนวนผู้ขายสูงสุด · สัดส่วนสูงสุดต่อราย · ไม่เกิน Free Stock ของล็อต (ตรวจตอนเสนอและตอนจอง)
 * คำว่า "โรงสี" (mill) ในโค้ดหมายถึงผู้ขายทุกประเภท: โรงสี / สหกรณ์ / ผู้รวบรวม / ผู้ขายวัตถุดิบอาหารสัตว์
 *
 * ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F2 (grant_feed_procurement_f2.sql): ประเมินเทคนิคก่อนราคา — ข้อเสนอที่ผู้ซื้อตัดสิน "ไม่ผ่าน"
 * ไม่ถูกจัดสรร · รอบที่เปิด technical_eval จัดสรรเฉพาะข้อเสนอที่ "ผ่าน" · คะแนนคุณภาพของสินค้าที่ไม่มีล็อตข้าว
 * ใช้ค่าที่ผู้ขายแจ้งเทียบข้อกำหนดของผู้ซื้อ (declaredCheck)
 */
const EPS = 1e-9;
const r2 = (n) => Math.round(Number(n) * 100) / 100;

/**
 * offers: [{ offerId, millOrgId, priceBasis, unitPrice, maxQty, minQty, transportPerUnit (null = ไม่มีผู้เสนอ), submittedAt }]
 * quantity: ปริมาณที่ต้องการ · already: [{ millOrgId, quantity }] ที่จัดสรรไว้แล้ว (ตอนเลื่อนรายถัดไป)
 * คืน { lines, skipped, shortfall } — lines เรียงตามต้นทุนถึงโกดัง
 */
const landedOf = (o) => (o.priceBasis === 'delivered' ? Number(o.unitPrice)
  : (o.transportPerUnit == null ? null : Number(o.unitPrice) + Number(o.transportPerUnit)));

/** น้ำหนักคะแนนจับคู่ตามเอกสารออกแบบ */
const SCORE_WEIGHTS = { Q: 0.30, P: 0.25, D: 0.15, A: 0.15, R: 0.15 };
/**
 * ค่าคุณภาพที่ผู้ขายแจ้ง เทียบข้อกำหนดของผู้ซื้อ [{ key, min, max, required }]
 * → { complete (ครบทุกค่าที่บังคับ), outOfSpec: [key] }
 */
function declaredCheck(requirements, declared) {
  const reqs = Array.isArray(requirements) ? requirements : [];
  const d = declared || {};
  const outOfSpec = [];
  let complete = reqs.length > 0;
  reqs.forEach((q) => {
    const raw = d[q.key];
    if (raw === undefined || raw === null || raw === '') { if (q.required !== false) complete = false; return; }
    const v = Number(raw);
    if ((q.min !== null && q.min !== undefined && v < Number(q.min)) || (q.max !== null && q.max !== undefined && v > Number(q.max))) outOfSpec.push(q.key);
  });
  return { complete, outOfSpec };
}
/**
 * คะแนนคุณภาพ: ผู้ซื้อประเมินเทคนิคผ่าน 100 · ล็อตข้าว (ตรวจแล้ว+ผ่าน 100 · ตรวจแล้ว 90 · แจ้งเอง 70) ·
 * สินค้าอื่น: แจ้งครบและอยู่ในเกณฑ์ 85 · มีค่านอกเกณฑ์ 50 · ไม่มีข้อมูล 60
 */
function qualityScore(o) {
  if (o.technicalStatus === 'pass') return 100;
  if (!o.lotId) {
    if (o.declared && o.declared.outOfSpec.length) return 50;
    if (o.declared && o.declared.complete) return 85;
    return 60;
  }
  if (o.verification === 'verified') return o.qualityStatus === 'passed' ? 100 : 90;
  return 70;
}
/** ประวัติ: ยืนยันปริมาณที่ได้รับจัดสรร / ทั้งหมดที่ตัดสินแล้ว · ยังไม่มีประวัติ = 70 */
function recordScore(h) {
  const n = h ? Number(h.accepted || 0) + Number(h.declined || 0) + Number(h.expired || 0) : 0;
  return n ? (100 * Number(h.accepted || 0)) / n : 70;
}

/**
 * offers ต้องมี landed แล้ว (ผ่านเงื่อนไขค่าขนส่ง) → เพิ่ม score + scoreDetail { Q, P, D, A, R }
 * P = ต้นทุนถึงโกดังต่ำสุด / ของรายนี้ · D = ค่าขนส่งต่ำสุด / ของรายนี้ (ราคาส่งถึง = 100) · A = ปริมาณที่เสนอ / ที่ต้องการ (ไม่เกิน 100)
 */
function scoreOffers({ quantity, offers }) {
  const minLanded = Math.min(...offers.map((o) => o.landed));
  const transports = offers.filter((o) => o.priceBasis !== 'delivered').map((o) => Number(o.transportPerUnit));
  const minTransport = transports.length ? Math.min(...transports) : 0;
  return offers.map((o) => {
    const Q = qualityScore(o);
    const P = o.landed > 0 ? (100 * minLanded) / o.landed : 100;
    let D = 100;
    if (o.priceBasis !== 'delivered') D = Number(o.transportPerUnit) > 0 ? (100 * minTransport) / Number(o.transportPerUnit) : 100;
    const A = Math.min(100, (100 * Number(o.maxQty)) / Number(quantity));
    const R = recordScore(o.history);
    const detail = { Q: r2(Q), P: r2(P), D: r2(D), A: r2(A), R: r2(R) };
    const score = r2(SCORE_WEIGHTS.Q * Q + SCORE_WEIGHTS.P * P + SCORE_WEIGHTS.D * D + SCORE_WEIGHTS.A * A + SCORE_WEIGHTS.R * R);
    return { ...o, score, scoreDetail: detail };
  });
}

function allocate({ quantity, minLot = 0, maxMills = null, maxSharePercent = null, offers, already = [], method = 'landed_cost', technicalEval = false }) {
  const skipped = [];
  let ranked = [];
  offers.forEach((o) => {
    const landed = landedOf(o);
    if (landed == null) skipped.push({ offerId: o.offerId, reason: 'no_transport_quote' });
    else if (o.qualityStatus === 'failed') skipped.push({ offerId: o.offerId, reason: 'quality_failed' });
    else if (o.technicalStatus === 'fail') skipped.push({ offerId: o.offerId, reason: 'technical_failed' });
    else if (technicalEval && o.technicalStatus !== 'pass') skipped.push({ offerId: o.offerId, reason: 'technical_pending' });
    else ranked.push({ ...o, landed: r2(landed) });
  });
  if (ranked.length) ranked = scoreOffers({ quantity, offers: ranked });
  const byTime = (a, b) => new Date(a.submittedAt) - new Date(b.submittedAt);
  if (method === 'score') ranked.sort((a, b) => b.score - a.score || a.landed - b.landed || byTime(a, b));
  else ranked.sort((a, b) => a.landed - b.landed || byTime(a, b));
  let remaining = r2(Number(quantity) - already.reduce((s, a) => s + Number(a.quantity), 0));
  let mills = new Set(already.map((a) => a.millOrgId)).size;
  const shareCap = maxSharePercent ? r2((Number(quantity) * Number(maxSharePercent)) / 100) : Infinity;
  const lines = [];
  ranked.forEach((o) => {
    if (remaining <= EPS) return;
    if (maxMills && mills >= maxMills) { skipped.push({ offerId: o.offerId, reason: 'max_mills' }); return; }
    const take = r2(Math.min(Number(o.maxQty), shareCap, remaining));
    const need = Math.max(Number(o.minQty || 0), Number(minLot || 0));
    if (take + EPS < need || take <= 0) { skipped.push({ offerId: o.offerId, reason: 'below_min', possible: take, need }); return; }
    lines.push({
      offerId: o.offerId, millOrgId: o.millOrgId, quantity: take, priceBasis: o.priceBasis, unitPrice: r2(o.unitPrice),
      transportPerUnit: o.priceBasis === 'delivered' ? null : r2(o.transportPerUnit), transportQuoteId: o.transportQuoteId || null,
      landed: o.landed, score: o.score, scoreDetail: o.scoreDetail, lotId: o.lotId || null,
    });
    remaining = r2(remaining - take);
    mills += 1;
  });
  return { lines, skipped, shortfall: Math.max(remaining, 0) };
}

/** ผู้ส่งออกปรับเอง: lines [{ offerId, quantity }] → { errors, lines (เติมราคา/ต้นทุน), total, shortfall } */
function checkManual({ quantity, minLot = 0, maxMills = null, maxSharePercent = null, offers, lines, technicalEval = false }) {
  const byId = new Map(offers.map((o) => [o.offerId, o]));
  const errors = [];
  const seen = new Set();
  const shareCap = maxSharePercent ? r2((Number(quantity) * Number(maxSharePercent)) / 100) : Infinity;
  const out = [];
  lines.forEach((l) => {
    const o = byId.get(l.offerId);
    const q = r2(l.quantity);
    if (!o) { errors.push({ code: 'offer_not_found', offerId: l.offerId }); return; }
    if (seen.has(l.offerId)) { errors.push({ code: 'duplicate_offer', offerId: l.offerId }); return; }
    seen.add(l.offerId);
    if (!(q > 0)) { errors.push({ code: 'invalid_quantity', offerId: l.offerId }); return; }
    if (q > Number(o.maxQty) + EPS) errors.push({ code: 'over_offer_max', offerId: l.offerId, max: Number(o.maxQty) });
    if (q > shareCap + EPS) errors.push({ code: 'over_share_cap', offerId: l.offerId, max: shareCap });
    const need = Math.max(Number(o.minQty || 0), Number(minLot || 0));
    if (q + EPS < need) errors.push({ code: 'below_min', offerId: l.offerId, need });
    const transport = o.priceBasis === 'delivered' ? null : (o.transportPerUnit == null ? null : r2(o.transportPerUnit));
    out.push({
      offerId: o.offerId, millOrgId: o.millOrgId, quantity: q, priceBasis: o.priceBasis, unitPrice: r2(o.unitPrice),
      transportPerUnit: transport, transportQuoteId: o.transportQuoteId || null,
      landed: r2(Number(o.unitPrice) + Number(transport || 0)), noTransportQuote: o.priceBasis !== 'delivered' && transport == null,
      lotId: o.lotId || null,
    });
    if (o.qualityStatus === 'failed') errors.push({ code: 'quality_failed', offerId: l.offerId });
    if (o.technicalStatus === 'fail') errors.push({ code: 'technical_failed', offerId: l.offerId });
    else if (technicalEval && o.technicalStatus !== 'pass') errors.push({ code: 'technical_pending', offerId: l.offerId });
  });
  if (maxMills && out.length > maxMills) errors.push({ code: 'over_max_mills', max: maxMills });
  const total = r2(out.reduce((s, l) => s + l.quantity, 0));
  if (total > Number(quantity) + EPS) errors.push({ code: 'over_round_quantity', total, quantity: Number(quantity) });
  return { errors, lines: out, total, shortfall: Math.max(r2(Number(quantity) - total), 0) };
}

// ---------------------------------------------------------------- ฐานข้อมูล

/** ข้อเสนอที่ใช้งานอยู่ของรอบ + ค่าขนส่งต่ำสุดของแต่ละต้นทาง */
async function loadOffers(client, roundId) {
  return (await client.query(
    `SELECT o.offer_id, o.mill_org_id, o.price_basis, o.unit_price, o.max_qty, o.min_qty, o.submitted_at,
            q.quote_id, q.price_per_unit, o.lot_id, l.verification, l.quality_status,
            h.accepted AS h_accepted, h.declined AS h_declined, h.expired AS h_expired,
            o.technical_status, o.quality_declared, o.listing_id, r.quality_requirements
       FROM procurement.sourcing_offer o
       JOIN procurement.sourcing_round r ON r.round_id = o.round_id
       LEFT JOIN LATERAL (SELECT quote_id, price_per_unit FROM procurement.sourcing_transport_quote
                           WHERE offer_id = o.offer_id AND status = 'active' ORDER BY price_per_unit, updated_at LIMIT 1) q ON true
       LEFT JOIN procurement.rice_lot l ON l.lot_id = o.lot_id
       LEFT JOIN procurement.rice_supplier_record h ON h.supplier_org_id = o.mill_org_id
      WHERE o.round_id = $1 AND o.status = 'active'`, [roundId],
  )).rows.map((o) => ({
    offerId: o.offer_id, millOrgId: o.mill_org_id, priceBasis: o.price_basis, unitPrice: Number(o.unit_price),
    maxQty: Number(o.max_qty), minQty: Number(o.min_qty), submittedAt: o.submitted_at,
    transportPerUnit: o.price_per_unit == null ? null : Number(o.price_per_unit), transportQuoteId: o.quote_id,
    lotId: o.lot_id, verification: o.verification || null, qualityStatus: o.quality_status || null,
    history: { accepted: o.h_accepted || 0, declined: o.h_declined || 0, expired: o.h_expired || 0 },
    technicalStatus: o.technical_status, listingId: o.listing_id,
    declared: (o.quality_requirements || []).length ? declaredCheck(o.quality_requirements, o.quality_declared) : null,
  }));
}

const roundParams = (r) => ({
  quantity: Number(r.quantity), minLot: Number(r.min_lot), maxMills: r.max_mills,
  maxSharePercent: r.max_share_percent == null ? null : Number(r.max_share_percent),
  method: r.allocation_method || 'landed_cost',
  technicalEval: r.technical_eval === true,
});

async function insertLines(client, roundId, lines, { source, state, deadline = null }) {
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      `INSERT INTO procurement.sourcing_allocation
         (round_id, offer_id, mill_org_id, quantity, price_basis, unit_price, transport_per_unit, transport_quote_id,
          landed_per_unit, source, state, mill_deadline, score, score_detail, lot_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [roundId, l.offerId, l.millOrgId, l.quantity, l.priceBasis, l.unitPrice, l.transportPerUnit, l.transportQuoteId,
        l.landed, source, state, deadline, l.score == null ? null : l.score, l.scoreDetail ? JSON.stringify(l.scoreDetail) : null,
        l.lotId || null],
    );
  }
}

/** ปิดรับข้อเสนอ → ข้อเสนอผลจัดสรรอัตโนมัติ (ล้างข้อเสนอผลจัดสรรเดิมที่ยังไม่ยืนยัน) */
async function proposeAllocation(client, round) {
  await client.query(`DELETE FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [round.round_id]);
  const offers = await loadOffers(client, round.round_id);
  const res = allocate({ ...roundParams(round), offers });
  await insertLines(client, round.round_id, res.lines, { source: 'auto', state: 'proposed' });
  await client.query(
    `UPDATE procurement.sourcing_round SET status = 'allocating', allocation_proposed_at = now(), updated_at = now()
      WHERE round_id = $1`, [round.round_id],
  );
  return res;
}

/** โรงสีปฏิเสธ/หมดเวลา → เติมส่วนที่ขาดจากข้อเสนอที่ยังไม่เคยได้รับจัดสรร */
async function backfill(client, round) {
  const held = (await client.query(
    `SELECT offer_id, mill_org_id, quantity, state FROM procurement.sourcing_allocation
      WHERE round_id = $1 AND state <> 'proposed'`, [round.round_id],
  )).rows;
  const used = new Set(held.map((h) => h.offer_id));
  const already = held.filter((h) => ['accepted', 'pending_mill'].includes(h.state))
    .map((h) => ({ millOrgId: h.mill_org_id, quantity: Number(h.quantity) }));
  const offers = (await loadOffers(client, round.round_id)).filter((o) => !used.has(o.offerId));
  const res = allocate({ ...roundParams(round), offers, already });
  if (res.lines.length) {
    const deadline = new Date(Date.now() + Number(round.mill_confirm_hours) * 3600e3).toISOString();
    await insertLines(client, round.round_id, res.lines, { source: 'backfill', state: 'pending_mill', deadline });
  }
  return res.lines.length;
}

/** ไม่มีรายที่รอโรงสียืนยัน → ออกสัญญา/ใบสั่งซื้อรายโรงสี → completed (ไม่มีรายที่รับ = ยกเลิก) */
async function finalizeIfDone(client, roundId) {
  const s = (await client.query(
    `SELECT count(*) FILTER (WHERE state = 'pending_mill')::int AS pending,
            count(*) FILTER (WHERE state = 'accepted')::int AS accepted
       FROM procurement.sourcing_allocation WHERE round_id = $1`, [roundId],
  )).rows[0];
  if (s.pending) return null;
  if (!s.accepted) {
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(),
              cancel_reason = 'ไม่มีโรงสียืนยันปริมาณที่ได้รับจัดสรร', updated_at = now()
        WHERE round_id = $1 AND status = 'awaiting_mills'`, [roundId],
    );
    return 'cancelled';
  }
  const n = (await client.query('SELECT procurement.issue_sourcing_documents($1) AS n', [roundId])).rows[0].n;
  await client.query(
    `UPDATE procurement.sourcing_round SET status = 'completed', completed_at = now(), updated_at = now()
      WHERE round_id = $1 AND status = 'awaiting_mills'`, [roundId],
  );
  // SDS R2: ใบสั่งซื้อหลักรวมทุกผู้ขาย + v1 (grant_rice_master_po_r2.sql) — ยังไม่รัน SQL = ข้าม (งานตั้งเวลาสร้างย้อนหลังให้)
  const hasMaster = (await client.query(`SELECT to_regclass('procurement.master_po') IS NOT NULL AS ok`)).rows[0].ok;
  // eslint-disable-next-line global-require
  if (hasMaster) await require('./riceMasterPo').ensureMaster(client, roundId);
  return { completed: true, documents: n };
}

/** ปฏิเสธ/หมดเวลาแล้ว: เลื่อนรายถัดไป และปิดรอบถ้าจบ */
async function afterMillDecline(client, roundId) {
  const round = (await client.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1', [roundId])).rows[0];
  if (!round || round.status !== 'awaiting_mills') return null;
  await backfill(client, round);
  return finalizeIfDone(client, roundId);
}

/** หนึ่งรอบของงานตั้งเวลา (และเรียกแบบ lazy ตอนเปิดหน้า) — ทีละรอบในธุรกรรม · ผู้เรียกต้องอยู่ในโหมด autocommit */
async function sweep(client, { roundIds = null } = {}) {
  const tx = async (fn) => {
    await client.query('BEGIN');
    try { const v = await fn(); await client.query('COMMIT'); return v; } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  };
  let closed = 0;
  let expired = 0;
  const due = (await client.query(
    `SELECT round_id FROM procurement.sourcing_round
      WHERE status = 'open' AND closes_at <= now() AND ($1::uuid[] IS NULL OR round_id = ANY($1::uuid[]))
      ORDER BY closes_at LIMIT 50`, [roundIds],
  )).rows;
  for (const { round_id: id } of due) {
    // eslint-disable-next-line no-await-in-loop
    closed += await tx(async () => {
      const r = (await client.query(
        `SELECT * FROM procurement.sourcing_round WHERE round_id = $1 AND status = 'open' AND closes_at <= now() FOR UPDATE SKIP LOCKED`, [id],
      )).rows[0];
      if (!r) return 0;
      await proposeAllocation(client, r);
      return 1;
    });
  }
  const late = (await client.query(
    `SELECT DISTINCT a.round_id FROM procurement.sourcing_allocation a
       JOIN procurement.sourcing_round r ON r.round_id = a.round_id
      WHERE a.state = 'pending_mill' AND a.mill_deadline <= now() AND r.status = 'awaiting_mills'
        AND ($1::uuid[] IS NULL OR a.round_id = ANY($1::uuid[]))
      LIMIT 50`, [roundIds],
  )).rows;
  for (const { round_id: id } of late) {
    // eslint-disable-next-line no-await-in-loop
    await tx(async () => {
      const r = (await client.query(
        `SELECT round_id FROM procurement.sourcing_round WHERE round_id = $1 AND status = 'awaiting_mills' FOR UPDATE SKIP LOCKED`, [id],
      )).rows[0];
      if (!r) return;
      const x = await client.query(
        `UPDATE procurement.sourcing_allocation SET state = 'expired', mill_decided_at = now()
          WHERE round_id = $1 AND state = 'pending_mill' AND mill_deadline <= now()`, [id],
      );
      expired += x.rowCount;
      await afterMillDecline(client, id);
    });
  }
  return { closed, expired };
}

let started = false;
function start() {
  if (started) return;
  started = true;
  // eslint-disable-next-line global-require
  const { withSessionContext } = require('../db/pool');
  // eslint-disable-next-line global-require
  require('./jobs').schedule('rice-sourcing', 60e3, () => withSessionContext('platform', null, (c) => sweep(c)), { firstDelayMs: 20e3 });
}

module.exports = {
  allocate, checkManual, scoreOffers, declaredCheck, SCORE_WEIGHTS, loadOffers, roundParams, insertLines, proposeAllocation, backfill, finalizeIfDone,
  afterMillDecline, sweep, start, r2,
};
