/**
 * ใบสั่งซื้อหลัก (Master PO) — Rice Procurement SDS R2 (db/grant_rice_master_po_r2.sql)
 *
 *   ensureMaster(c, roundId)        สร้างใบหลัก + v1 เมื่อรอบมีใบสั่งซื้อรายผู้ขายแล้ว (เรียกซ้ำได้ · ย้อนหลังให้รอบเดิม)
 *                                   ตอนสร้าง: เงื่อนไขที่ตกลง (agreed_terms) ของแต่ละรายการ = เงื่อนไขที่ต่อรองไว้ (R1) หรือค่าของรอบ
 *                                   จองสต็อกถึง reserved_until = วันสิ้นสุดส่งมอบ + GRACE_DAYS · ใบสั่งซื้อรายผู้ขายได้ needed_by_date
 *   lineRows(c, roundId)            รายการของใบหลัก (ใบสั่งซื้อรายผู้ขาย) + ยอดส่ง + การจอง
 *   snapshotOf(c, master)           สำเนาทั้งใบ ณ ตอนนี้ (เก็บเป็นเวอร์ชัน)
 *   addVersion(c, master, note, a)  เพิ่มเวอร์ชัน (+1) — ใช้ตอนอนุมัติการแก้ไข
 *   expireReservations(c)           เลยวันจองแล้วยังส่งไม่ครบ = ปล่อยยอดจองคืนสต็อก (release) — งานตั้งเวลา
 *   reservedUntil(deliveryTo)       วันหมดอายุการจอง
 */
const RL = require('./riceLots');

const GRACE_DAYS = 7;
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const dateStr = (d) => {
  if (!d) return null;
  if (d instanceof Date) return new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
  return String(d).slice(0, 10);
};
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const reservedUntil = (deliveryTo) => (deliveryTo ? addDays(deliveryTo, GRACE_DAYS) : null);
const TERM_KEYS = ['delivery_from', 'delivery_to', 'packaging', 'transport_terms', 'quality_terms'];

/** เงื่อนไขที่ตกลงของรายการ: ที่บันทึกไว้แล้ว > ที่ต่อรองในข้อเสนอ > ค่าของรอบ */
function termsOf(a, r) {
  const at = a.agreed_terms || {};
  const nt = a.negotiated_terms || {};
  const pick = (k, fallback) => (at[k] !== undefined ? at[k] : (nt[k] !== undefined ? nt[k] : fallback));
  return {
    delivery_from: pick('delivery_from', dateStr(r.delivery_from)),
    delivery_to: pick('delivery_to', dateStr(r.delivery_to)),
    packaging: pick('packaging', r.packaging || null),
    transport_terms: pick('transport_terms', null),
    quality_terms: pick('quality_terms', null),
  };
}

async function lineRows(c, roundId) {
  return (await c.query(
    `SELECT a.allocation_id, a.offer_id, a.mill_org_id AS supplier_org_id, m.org_name AS supplier_name, o.supplier_type, a.quantity, a.unit_price,
            a.price_basis, a.transport_per_unit, a.landed_per_unit, a.lot_id, lot.lot_no, a.lot_reserved, a.reserved_until, a.reservation_released_at,
            a.agreed_terms, o.negotiated_terms, a.po_id, po.po_number, po.status AS po_status, a.state,
            (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d
              WHERE d.allocation_id = a.allocation_id AND d.status NOT IN ('disputed', 'rejected')) AS shipped_qty,
            (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d
              WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed') AS received_qty,
            (SELECT count(*)::int FROM procurement.rice_invoice i
              WHERE i.allocation_id = a.allocation_id AND i.kind = 'rice' AND i.status <> 'cancelled') AS invoice_count
       FROM procurement.sourcing_allocation a
       JOIN procurement.purchase_order po ON po.po_id = a.po_id
       JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
       JOIN identity.organization m ON m.org_id = a.mill_org_id
       LEFT JOIN procurement.rice_lot lot ON lot.lot_id = a.lot_id
      WHERE a.round_id = $1 AND a.po_id IS NOT NULL
      ORDER BY a.landed_per_unit, a.created_at`, [roundId],
  )).rows;
}

async function snapshotOf(c, master) {
  const r = (await c.query(
    `SELECT r.*, b.org_name AS buyer_name FROM procurement.sourcing_round r JOIN identity.organization b ON b.org_id = r.exporter_org_id
      WHERE r.round_id = $1`, [master.round_id],
  )).rows[0];
  const lines = (await lineRows(c, master.round_id)).map((a) => ({
    allocation_id: a.allocation_id, po_number: a.po_number, po_status: a.po_status, supplier_org_id: a.supplier_org_id,
    supplier_name: a.supplier_name, supplier_type: a.supplier_type, quantity: r2(a.quantity), unit_price: r2(a.unit_price),
    price_basis: a.price_basis, amount: r2(Number(a.quantity) * Number(a.unit_price)), lot_no: a.lot_no || null,
    terms: termsOf(a, r), reserved_until: dateStr(a.reserved_until),
  }));
  const live = lines.filter((l) => l.po_status !== 'cancelled');
  return {
    master_no: master.master_no, version: master.version, round_no: r.round_no, product_description: r.product_description,
    buyer_org_id: r.exporter_org_id, buyer_name: r.buyer_name, quantity_unit: r.quantity_unit, required_quantity: r2(r.quantity),
    delivery_address: r.delivery_address || null, delivery_province: r.delivery_province || null, payment_terms: r.payment_terms || null,
    lines,
    totals: { quantity: r2(live.reduce((s, l) => s + l.quantity, 0)), amount: r2(live.reduce((s, l) => s + l.amount, 0)), suppliers: live.length },
    captured_at: new Date().toISOString(),
  };
}

async function addVersion(c, master, note, amendmentId = null) {
  const m = (await c.query(
    `UPDATE procurement.master_po SET version = version + 1, updated_at = now() WHERE master_id = $1 RETURNING *`, [master.master_id],
  )).rows[0];
  const snap = await snapshotOf(c, m);
  await c.query(
    `INSERT INTO procurement.master_po_version (master_id, version, snapshot, change_note, amendment_id) VALUES ($1, $2, $3, $4, $5)`,
    [m.master_id, m.version, JSON.stringify(snap), note || null, amendmentId],
  );
  return m;
}

async function ensureMaster(c, roundId) {
  const existing = (await c.query('SELECT * FROM procurement.master_po WHERE round_id = $1', [roundId])).rows[0];
  if (existing) return existing;
  // ล็อกรอบก่อนแตะผลจัดสรร/ใบสั่งซื้อ — ลำดับเดียวกับการยืนยันของผู้ขาย (กัน deadlock)
  const r = (await c.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [roundId])).rows[0];
  if (!r) return null;
  const lines = await lineRows(c, roundId);
  if (!lines.length) return null;
  // เงื่อนไขที่ตกลงของแต่ละรายการ + วันหมดอายุการจอง + วันที่ต้องการของใบสั่งซื้อรายผู้ขาย
  for (const a of lines) {
    if (a.agreed_terms && Object.keys(a.agreed_terms).length) continue; // eslint-disable-line no-continue
    const t = termsOf(a, r);
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      `UPDATE procurement.sourcing_allocation SET agreed_terms = $2, reserved_until = COALESCE(reserved_until, $3::date) WHERE allocation_id = $1`,
      [a.allocation_id, JSON.stringify(t), reservedUntil(t.delivery_to)],
    );
    // eslint-disable-next-line no-await-in-loop
    await c.query('UPDATE procurement.purchase_order SET needed_by_date = COALESCE(needed_by_date, $2::date) WHERE po_id = $1', [a.po_id, t.delivery_to]);
  }
  const ins = (await c.query(
    `INSERT INTO procurement.master_po (master_no, round_id, buyer_org_id)
     VALUES ('MPO-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)), $1, $2)
     ON CONFLICT (round_id) DO NOTHING RETURNING *`, [roundId, r.exporter_org_id],
  )).rows[0];
  if (!ins) return (await c.query('SELECT * FROM procurement.master_po WHERE round_id = $1', [roundId])).rows[0];
  const snap = await snapshotOf(c, ins);
  await c.query(
    `INSERT INTO procurement.master_po_version (master_id, version, snapshot, change_note) VALUES ($1, 1, $2, $3)`,
    [ins.master_id, JSON.stringify(snap), 'ออกใบสั่งซื้อหลัก'],
  );
  return ins;
}

/** ปล่อยยอดจองที่เลยวันหมดอายุ (ส่วนที่ยังไม่ส่ง) คืนสต็อก — ผู้เรียกจัดการธุรกรรมเอง (ทีละรายการ) */
async function expireReservations(c, { allocationIds = null, limit = 100 } = {}) {
  const due = (await c.query(
    `SELECT allocation_id FROM procurement.sourcing_allocation
      WHERE lot_id IS NOT NULL AND lot_reserved > 0 AND reservation_released_at IS NULL
        AND reserved_until IS NOT NULL AND reserved_until < $1::date
        AND ($2::uuid[] IS NULL OR allocation_id = ANY($2::uuid[]))
      LIMIT $3`, [todayBkk(), allocationIds, limit],
  )).rows;
  let n = 0;
  for (const { allocation_id: id } of due) {
    /* eslint-disable no-await-in-loop */
    await c.query('BEGIN');
    try {
      const a = (await c.query(
        `SELECT * FROM procurement.sourcing_allocation WHERE allocation_id = $1 AND lot_reserved > 0 AND reservation_released_at IS NULL
            AND reserved_until < $2::date FOR UPDATE SKIP LOCKED`, [id, todayBkk()],
      )).rows[0];
      if (a) {
        await RL.move(c, a.lot_id, 'release', {
          qty: Number(a.lot_reserved), refType: 'sourcing_allocation', refId: a.allocation_id, actorType: 'system', actorId: null,
          reason: `การจองหมดอายุ (จองถึง ${dateStr(a.reserved_until)})`,
        });
        await c.query('UPDATE procurement.sourcing_allocation SET lot_reserved = 0, reservation_released_at = now() WHERE allocation_id = $1', [id]);
        n += 1;
      }
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    /* eslint-enable no-await-in-loop */
  }
  return n;
}

/** รอบที่มีใบสั่งซื้อแล้วแต่ยังไม่มีใบหลัก (ย้อนหลัง) */
async function backfillMasters(c, limit = 50, orgId = null) {
  const rows = (await c.query(
    `SELECT DISTINCT a.round_id FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
      WHERE a.po_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM procurement.master_po m WHERE m.round_id = a.round_id)
        AND ($2::uuid IS NULL OR r.exporter_org_id = $2 OR r.broker_org_id = $2 OR a.mill_org_id = $2) LIMIT $1`, [limit, orgId],
  )).rows;
  for (const { round_id: id } of rows) {
    /* eslint-disable no-await-in-loop */
    await c.query('BEGIN');
    try { await ensureMaster(c, id); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    /* eslint-enable no-await-in-loop */
  }
  return rows.length;
}

let started = false;
function start() {
  if (started) return;
  started = true;
  // eslint-disable-next-line global-require
  const { withSessionContext } = require('../db/pool');
  // eslint-disable-next-line global-require
  require('./jobs').schedule('rice-master-po', 10 * 60e3, () => withSessionContext('platform', null, async (c) => {
    await backfillMasters(c);
    await expireReservations(c);
  }), { firstDelayMs: 45e3 });
}

module.exports = {
  GRACE_DAYS, TERM_KEYS, termsOf, lineRows, snapshotOf, addVersion, ensureMaster, expireReservations, backfillMasters, reservedUntil, dateStr, todayBkk, start,
};
