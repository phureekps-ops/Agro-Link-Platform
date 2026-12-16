/**
 * ข้อมูลราคาตลาด (F4 — db/grant_price_intelligence_f4.sql) — คำนวณจากธุรกรรมในระบบจัดซื้อ
 *
 * ชนิดราคา (kind):
 *   traded   ราคาซื้อขายสำเร็จ: ผลจัดสรรที่ผู้ขายยืนยัน · ส่งถึงเทียบเท่า (delivered) = ราคาส่งถึง หรือ ราคาหน้าคลัง + ค่าขนส่งที่ตกลง ·
 *            หน้าแหล่ง (ex_source) = ราคาหน้าคลังที่ตกลง · net = หลังหักคุณภาพของเที่ยวที่รับแล้ว (F3)
 *   offer    ราคาเสนอขาย: ข้อเสนอของรอบที่ปิดรับแล้วเท่านั้น (ไม่นับซื้อตรง/งวดตามสัญญา)
 *   bid      ราคาเป้าหมายของผู้ซื้อ (ส่งถึง)
 *   listing  ราคาชี้นำของสินค้าพร้อมขาย
 *   freight  ค่าขนส่งต่อตันที่ตกลง (ตามจังหวัดต้นทาง)
 * หน่วย: บาท/ตัน ทุกชนิด (ระบบเก็บปริมาณเป็นตัน) · พื้นที่: ส่งถึง = จังหวัดปลายทาง · หน้าแหล่ง = จังหวัดต้นทาง/คลัง
 *
 * ความลับทางการค้า: สมาชิกเห็นค่าสรุปเมื่อมีแหล่งข้อมูลอย่างน้อย MIN_SOURCES องค์กร
 *   traded: ผู้ขาย ≥ 3 และ ผู้ซื้อ ≥ 3 · offer/listing: ผู้ขาย ≥ 3 · bid: ผู้ซื้อ ≥ 3 · freight: ผู้ขนส่ง ≥ 3
 * ไม่แสดงค่าต่ำสุด/สูงสุด (เป็นราคาขององค์กรเดียว) — แสดงเฉลี่ยถ่วงปริมาณ มัธยฐาน และช่วง 25–75%
 */
const MIN_SOURCES = 3;
const KINDS = ['traded', 'offer', 'bid', 'listing', 'freight'];

const OBS_SQL = `
  WITH obs AS (
    SELECT 'traded'::text AS kind, r.commodity_id, r.grade, 'delivered'::text AS basis, r.delivery_province AS province,
           CASE WHEN a.price_basis = 'delivered' THEN a.unit_price WHEN a.transport_per_unit IS NOT NULL THEN a.unit_price + a.transport_per_unit END AS price,
           a.quantity AS qty, a.mill_org_id AS seller_id, r.exporter_org_id AS buyer_id, COALESCE(a.mill_decided_at, a.created_at) AS at,
           (SELECT SUM(d.quantity * d.quality_deduction_percent) / NULLIF(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d
             WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed') AS deduct_pct
      FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
     WHERE a.state = 'accepted'
    UNION ALL
    SELECT 'traded', r.commodity_id, r.grade, 'ex_source', o.origin_province, a.unit_price, a.quantity, a.mill_org_id, r.exporter_org_id,
           COALESCE(a.mill_decided_at, a.created_at),
           (SELECT SUM(d.quantity * d.quality_deduction_percent) / NULLIF(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d
             WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed')
      FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
     WHERE a.state = 'accepted' AND a.price_basis = 'ex_mill'
    UNION ALL
    SELECT 'offer', r.commodity_id, r.grade, CASE WHEN o.price_basis = 'delivered' THEN 'delivered' ELSE 'ex_source' END,
           CASE WHEN o.price_basis = 'delivered' THEN r.delivery_province ELSE o.origin_province END, o.unit_price, o.max_qty, o.mill_org_id, r.exporter_org_id,
           o.updated_at, NULL::numeric
      FROM procurement.sourcing_offer o JOIN procurement.sourcing_round r ON r.round_id = o.round_id
     WHERE o.status <> 'withdrawn' AND r.status NOT IN ('pending_exporter', 'open') AND r.procurement_method NOT IN ('direct', 'framework')
    UNION ALL
    SELECT 'bid', r.commodity_id, r.grade, 'delivered', r.delivery_province, r.target_price, r.quantity, NULL::uuid, r.exporter_org_id, r.created_at, NULL
      FROM procurement.sourcing_round r
     WHERE r.target_price IS NOT NULL AND r.procurement_method NOT IN ('direct', 'framework') AND r.status <> 'pending_exporter'
    UNION ALL
    SELECT 'listing', l.commodity_id, l.grade, CASE WHEN l.price_basis = 'delivered' THEN 'delivered' ELSE 'ex_source' END, l.province, l.price_indication,
           l.available_tons, l.org_id, NULL::uuid, l.updated_at, NULL
      FROM procurement.supply_listing l
     WHERE l.price_indication IS NOT NULL AND l.status <> 'closed'
    UNION ALL
    SELECT 'freight', r.commodity_id, r.grade, 'ex_source', o.origin_province, a.transport_per_unit, a.quantity, tq.carrier_org_id, r.exporter_org_id,
           COALESCE(a.mill_decided_at, a.created_at), NULL
      FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
      JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id JOIN procurement.sourcing_transport_quote tq ON tq.quote_id = a.transport_quote_id
     WHERE a.state = 'accepted' AND a.price_basis = 'ex_mill' AND a.transport_per_unit IS NOT NULL
  ), f AS (
    SELECT * FROM obs
     WHERE price IS NOT NULL AND price > 0 AND commodity_id = $1
       AND NOT procurement.is_demo_org(seller_id) AND NOT procurement.is_demo_org(buyer_id) -- ไม่นับธุรกรรมตัวอย่าง (DEMO)
       AND ($2::text IS NULL OR province = $2) AND ($3::text IS NULL OR lower(grade) = lower($3))
       AND at >= $4::timestamptz AND at < $5::timestamptz
  )`;

const STATS = `count(*)::int AS n, count(DISTINCT seller_id)::int AS sellers, count(DISTINCT buyer_id)::int AS buyers,
  round(SUM(price * COALESCE(qty, 1)) / NULLIF(SUM(COALESCE(qty, 1)), 0), 2) AS avg,
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY price)::numeric, 2) AS median,
  round(percentile_cont(0.25) WITHIN GROUP (ORDER BY price)::numeric, 2) AS p25,
  round(percentile_cont(0.75) WITHIN GROUP (ORDER BY price)::numeric, 2) AS p75,
  round(SUM(qty), 3) AS qty,
  round(SUM(price * (1 - COALESCE(deduct_pct, 0) / 100) * COALESCE(qty, 1)) / NULLIF(SUM(COALESCE(qty, 1)), 0), 2) AS net_avg`;

/** พอให้เปิดเผยหรือไม่ */
function enough(kind, x, min = MIN_SOURCES) {
  if (kind === 'traded') return x.sellers >= min && x.buyers >= min;
  if (kind === 'bid') return x.buyers >= min;
  return x.sellers >= min;
}
/** ค่าสรุปที่ส่งให้ผู้ใช้ — สมาชิก: ซ่อนเมื่อแหล่งไม่พอ และไม่ส่งจำนวนองค์กร · ทีมงาน: เห็นทั้งหมด */
function shapeStats(kind, x, { admin = false } = {}) {
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const ok = enough(kind, x);
  if (!admin && !ok) return { suppressed: true };
  const out = {
    suppressed: false, avg: num(x.avg), median: num(x.median), p25: num(x.p25), p75: num(x.p75), qty: num(x.qty),
    net_avg: kind === 'traded' ? num(x.net_avg) : null,
  };
  if (admin) Object.assign(out, { n: x.n, sellers: x.sellers, buyers: x.buyers, below_threshold: !ok });
  return out;
}

/**
 * summary(c, { commodityId, province, grade, days, months, admin })
 * → { summary: { [kind]: { delivered, ex_source } }, trend: [{ month, [kind]: { delivered, ex_source } }], provinces, grades, references }
 */
async function summary(c, {
  commodityId, province = null, grade = null, days = 90, months = 12, admin = false,
}) {
  const now = new Date();
  const since = new Date(now.getTime() - days * 864e5).toISOString();
  const end = new Date(now.getTime() + 864e5).toISOString();
  const rows = (await c.query(`${OBS_SQL} SELECT kind, basis, ${STATS} FROM f GROUP BY kind, basis`, [commodityId, province, grade, since, end])).rows;
  const sum = {};
  KINDS.forEach((k) => { sum[k] = { delivered: null, ex_source: null }; });
  rows.forEach((x) => { sum[x.kind][x.basis] = shapeStats(x.kind, x, { admin }); });

  const tStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1)).toISOString();
  const trendRows = (await c.query(
    `${OBS_SQL} SELECT to_char(date_trunc('month', at AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM') AS month, kind, basis, ${STATS}
       FROM f GROUP BY 1, kind, basis ORDER BY 1`, [commodityId, province, grade, tStart, end],
  )).rows;
  const byMonth = new Map();
  for (let i = 0; i < months; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1) + i, 1));
    byMonth.set(d.toISOString().slice(0, 7), { month: d.toISOString().slice(0, 7) });
  }
  trendRows.forEach((x) => {
    const m = byMonth.get(x.month);
    if (!m) return;
    if (!m[x.kind]) m[x.kind] = { delivered: null, ex_source: null };
    m[x.kind][x.basis] = shapeStats(x.kind, x, { admin });
  });

  // ตัวเลือกพื้นที่/เกรดที่มีข้อมูล (เฉพาะชื่อ ไม่มีราคา)
  const opts = (await c.query(
    `${OBS_SQL} SELECT array_remove(array_agg(DISTINCT province ORDER BY province), NULL) AS provinces,
            array_remove(array_agg(DISTINCT grade ORDER BY grade), NULL) AS grades FROM f`, [commodityId, null, null, tStart, end],
  )).rows[0];
  const references = (await c.query(
    `SELECT ref_id, grade, province, price_type, delivery_terms, unit_price, original_currency, original_price, original_unit,
            to_char(price_date, 'YYYY-MM-DD') AS price_date, source, note
       FROM procurement.price_reference WHERE commodity_id = $1 AND status = 'active'
        AND ($2::text IS NULL OR province IS NULL OR province = $2)
      ORDER BY price_date DESC, created_at DESC LIMIT 30`, [commodityId, province],
  )).rows.map((x) => ({ ...x, unit_price: Number(x.unit_price), original_price: x.original_price === null ? null : Number(x.original_price) }));
  return {
    min_sources: MIN_SOURCES, days, months, summary: sum, trend: [...byMonth.values()],
    provinces: opts.provinces || [], grades: opts.grades || [], references,
  };
}

/** ภาพรวมทุกสินค้า: ราคาซื้อขายสำเร็จ/เสนอขาย/ชี้นำ ช่วงล่าสุดเทียบช่วงก่อนหน้า (ยาวเท่ากัน) */
async function overview(c, { days = 90, admin = false } = {}) {
  const now = Date.now();
  const cur = new Date(now - days * 864e5).toISOString();
  const prev = new Date(now - 2 * days * 864e5).toISOString();
  const end = new Date(now + 864e5).toISOString();
  const coms = (await c.query(`SELECT commodity_id, code, name_th, domain FROM procurement.commodity WHERE active ORDER BY sort_order`)).rows;
  const out = [];
  for (const cm of coms) {
    // eslint-disable-next-line no-await-in-loop
    const rows = (await c.query(
      `${OBS_SQL} SELECT CASE WHEN at >= $6::timestamptz THEN 'cur' ELSE 'prev' END AS period, kind, basis, ${STATS}
         FROM f WHERE kind IN ('traded', 'offer', 'listing') GROUP BY 1, kind, basis`, [cm.commodity_id, null, null, prev, end, cur],
    )).rows;
    if (!rows.length) continue; // eslint-disable-line no-continue
    const item = { ...cm, cur: {}, prev: {} };
    rows.forEach((x) => {
      item[x.period][`${x.kind}_${x.basis}`] = shapeStats(x.kind, x, { admin });
    });
    out.push(item);
  }
  return { days, min_sources: MIN_SOURCES, commodities: out };
}

module.exports = { summary, overview, enough, shapeStats, MIN_SOURCES, KINDS };
