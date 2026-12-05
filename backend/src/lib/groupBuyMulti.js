/**
 * ประมูลรวมออเดอร์แบบผู้ขายหลายราย หลายคลัง (ระยะ 3 ส่วน A — backend/db/grant_group_buy_multi_seller.sql)
 * - readSupplyOffer(): ตรวจข้อเสนอรายคลังจากผู้ขาย
 * - closeMultiSellerAuction(): ปิดตลาด → ตัวคำนวณ (lib/groupBuyOptimizer.js) → ผลจัดสรรรออนุมัติ
 * เรียกจาก closeAndAwardAuction() ใน routes/procurement.js (ในธุรกรรมของผู้เรียก)
 */
const { comparePlans } = require('./groupBuyOptimizer');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n) => Math.round(Number(n) * 100) / 100;

let strategyColumn = null; // ยังไม่ได้รัน migration = ทุกรอบเป็นแบบเดิม
async function hasStrategyColumn(client) {
  if (strategyColumn === null) {
    strategyColumn = (await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = 'procurement' AND table_name = 'group_buy' AND column_name = 'award_strategy'`,
    )).rows.length > 0;
  }
  return strategyColumn;
}

/** รอบผู้ขายหลายรายของ RFQ นี้ (หรือ null) */
async function multiRoundOfRfq(client, rfqId) {
  if (!(await hasStrategyColumn(client))) return null;
  return (await client.query(
    `SELECT group_buy_id, approval_hours, pricing_mode, target_unit FROM procurement.group_buy
      WHERE converted_rfq_id = $1 AND award_mode = 'per_buyer' AND award_strategy = 'multi'`, [rfqId],
  )).rows[0] || null;
}

/**
 * body: { warehouse_name, warehouse_province, capacity_qty, min_qty?, product_unit_price? (Mode A), note?,
 *         lines: [{ participant_id, delivered_unit_price } | { participant_id, transport_unit_price } (Mode A)] }
 * ราคาเฉพาะปลายทางที่ส่งได้ (อย่างน้อย 1 ปลายทาง) · คืน { value } หรือ { error }
 */
function readSupplyOffer(body, split) {
  const b = body || {};
  const name = String(b.warehouse_name || '').trim();
  const province = String(b.warehouse_province || '').trim();
  const cap = Number(b.capacity_qty);
  const min = b.min_qty === undefined || b.min_qty === null || b.min_qty === '' ? null : Number(b.min_qty);
  if (name.length < 2 || name.length > 120) return { error: 'invalid_warehouse_name' };
  if (province.length < 2 || province.length > 100) return { error: 'invalid_warehouse_province' };
  if (!Number.isFinite(cap) || cap <= 0) return { error: 'invalid_capacity_qty' };
  if (min !== null && (!Number.isFinite(min) || min < 0 || min > cap)) return { error: 'invalid_min_qty' };
  const product = split ? Number(b.product_unit_price) : null;
  if (split && (!Number.isFinite(product) || product <= 0)) return { error: 'invalid_product_unit_price' };
  if (!split && b.product_unit_price !== undefined && b.product_unit_price !== null && b.product_unit_price !== '') {
    return { error: 'product_price_only_for_split_pricing' };
  }
  if (!Array.isArray(b.lines) || !b.lines.length) return { error: 'destination_prices_required' };
  const seen = new Set();
  const lines = [];
  for (const l of b.lines) {
    if (!l || !UUID_RE.test(String(l.participant_id)) || seen.has(String(l.participant_id))) return { error: 'invalid_destination_price' };
    seen.add(String(l.participant_id));
    if (split) {
      const t = Number(l.transport_unit_price);
      if (l.delivered_unit_price !== undefined || l.transport_unit_price === undefined || l.transport_unit_price === null
        || l.transport_unit_price === '' || !Number.isFinite(t) || t < 0) return { error: 'invalid_transport_unit_price' };
      lines.push({ participantId: String(l.participant_id), delivered: r2(r2(product) + r2(t)), transport: r2(t) });
    } else {
      const p = Number(l.delivered_unit_price);
      if (!Number.isFinite(p) || p <= 0) return { error: 'invalid_destination_price' };
      lines.push({ participantId: String(l.participant_id), delivered: r2(p), transport: null });
    }
  }
  return {
    value: {
      name, province, capacity: r2(cap), minQty: min === null ? null : r2(min), product: split ? r2(product) : null,
      note: b.note ? String(b.note).trim().slice(0, 500) : null, lines,
    },
  };
}

/** ปิดตลาดรอบผู้ขายหลายราย — คืนผลแบบเดียวกับ closeAndAwardAuction() */
async function closeMultiSellerAuction(client, auction, gb) {
  const buyers = (await client.query(
    `SELECT p.participant_id, p.org_id, p.requested_qty, p.baseline_unit_price, o.org_name
       FROM procurement.group_buy_participant p JOIN identity.organization o ON o.org_id = p.org_id
      WHERE p.group_buy_id = $1 AND p.status = 'joined'`, [gb.group_buy_id],
  )).rows;
  const offers = (await client.query(
    `SELECT so.offer_id, so.seller_org_id, so.warehouse_name, so.warehouse_province, so.capacity_qty, so.min_qty,
            so.product_unit_price, s.org_name AS seller_name,
            COALESCE(json_agg(json_build_object('participant_id', l.participant_id, 'delivered', l.delivered_unit_price,
                     'transport', l.transport_unit_price)) FILTER (WHERE l.participant_id IS NOT NULL), '[]') AS lines
       FROM procurement.group_buy_supply_offer so
       JOIN identity.organization s ON s.org_id = so.seller_org_id
       LEFT JOIN procurement.group_buy_supply_offer_line l ON l.offer_id = so.offer_id
      WHERE so.auction_id = $1 AND so.status = 'active'
      GROUP BY so.offer_id, s.org_name`, [auction.auction_id],
  )).rows;
  const closeNoAward = async () => {
    const { rows } = await client.query(
      `UPDATE procurement.auction SET status = 'closed', closed_at = now() WHERE auction_id = $1
        RETURNING auction_id, rfq_id, status, closed_at, winning_bid_id`, [auction.auction_id],
    );
    return { auction: rows[0], awarded: false };
  };
  if (!offers.length || !buyers.length) return closeNoAward();

  const byOffer = new Map(offers.map((o) => [o.offer_id, o]));
  const cmp = comparePlans({
    destinations: buyers.map((b) => ({ id: b.participant_id, qty: Number(b.requested_qty) })),
    offers: offers.map((o) => ({
      id: o.offer_id, sellerId: o.seller_org_id, capacity: Number(o.capacity_qty), minQty: Number(o.min_qty || 0),
      cost: Object.fromEntries(o.lines.map((l) => [l.participant_id, Number(l.delivered)])),
    })),
    baselines: Object.fromEntries(buyers.filter((b) => b.baseline_unit_price).map((b) => [b.participant_id, Number(b.baseline_unit_price)])),
  });
  const { plan } = cmp;
  if (!plan.assignments.length) return closeNoAward();

  const { rows: au } = await client.query(
    `UPDATE procurement.auction SET status = 'awarded', closed_at = now() WHERE auction_id = $1
      RETURNING auction_id, rfq_id, status, closed_at, winning_bid_id`, [auction.auction_id],
  );
  const unit = (await client.query('SELECT quantity_unit FROM procurement.rfq WHERE rfq_id = $1', [auction.rfq_id])).rows[0].quantity_unit
    || gb.target_unit;
  const buyerOf = new Map(buyers.map((b) => [b.participant_id, b]));
  const sellerName = new Map(offers.map((o) => [o.seller_org_id, o.seller_name]));

  // บรรทัดรายผู้ซื้อ × ข้อเสนอ (Mode A: ราคาสินค้าของคลัง + ค่าขนส่งต่อหน่วยของปลายทาง)
  const lines = plan.assignments.map((a) => {
    const o = byOffer.get(a.offerId);
    const l = o.lines.find((x) => x.participant_id === a.destId);
    const split = o.product_unit_price !== null;
    const qty = a.qty;
    const transportAmount = split ? r2(qty * Number(l.transport)) : null;
    const amount = split ? r2(qty * Number(o.product_unit_price)) + transportAmount : r2(qty * Number(l.delivered));
    return {
      participantId: a.destId, buyerOrgId: buyerOf.get(a.destId).org_id, sellerOrgId: o.seller_org_id, offerId: o.offer_id,
      qty, delivered: Number(l.delivered), product: split ? Number(o.product_unit_price) : null,
      transport: split ? Number(l.transport) : null, transportAmount, amount: r2(amount),
      warehouse: o.warehouse_name, province: o.warehouse_province, split: a.split,
    };
  });
  const sellers = new Map();
  lines.forEach((l) => {
    const s = sellers.get(l.sellerOrgId) || { qty: 0, amount: 0 };
    s.qty += l.qty; s.amount += l.amount;
    sellers.set(l.sellerOrgId, s);
  });
  const goods = lines.filter((l) => l.product !== null);
  const totalQty = lines.reduce((t, l) => t + l.qty, 0);
  const totalAmount = r2(lines.reduce((t, l) => t + l.amount, 0));
  const best = cmp.alternatives.best_single_seller;
  const planJson = {
    method: plan.method,
    offers_count: offers.length,
    sellers_count: sellers.size,
    total_qty: totalQty,
    total_cost: totalAmount,
    avg_landed_price: totalQty ? r2(totalAmount / totalQty) : null,
    avg_product_price: goods.length ? r2(goods.reduce((t, l) => t + l.product * l.qty, 0) / goods.reduce((t, l) => t + l.qty, 0)) : null,
    shortfall: plan.shortfall.map((s) => ({ participant_id: s.destId, buyer_name: buyerOf.get(s.destId).org_name, qty: s.qty })),
    excluded_offers: plan.excludedOffers.map((e) => ({
      offer_id: e.offerId, seller_name: byOffer.get(e.offerId).seller_name, warehouse_name: byOffer.get(e.offerId).warehouse_name,
      reason: e.reason, allocated: e.allocated, min_qty: e.min_qty,
    })),
    split_destinations: [...new Set(lines.filter((l) => l.split).map((l) => l.participantId))].length,
    alternatives: {
      best_single_seller: best ? {
        seller_org_id: best.seller_id, seller_name: sellerName.get(best.seller_id), total_cost: best.total_cost, extra_cost: best.extra_cost,
      } : null,
    },
    baseline: cmp.baseline,
  };

  const hours = Number(gb.approval_hours) || 48;
  await client.query(
    `INSERT INTO procurement.group_buy_award
       (group_buy_id, auction_id, winning_bid_id, seller_org_id, main_contract_id, committed_offer_id, approval_deadline, strategy, plan)
     VALUES ($1, $2, NULL, NULL, NULL, NULL, now() + make_interval(hours => $3), 'multi', $4)
     ON CONFLICT (group_buy_id) DO NOTHING`,
    [gb.group_buy_id, auction.auction_id, hours, JSON.stringify(planJson)],
  );
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      `INSERT INTO procurement.group_buy_award_line
         (group_buy_id, participant_id, buyer_org_id, quantity, quantity_unit, delivered_unit_price, amount,
          product_unit_price, transport_unit_price, transport_amount, seller_org_id, supply_offer_id, warehouse_name, warehouse_province, split)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [gb.group_buy_id, l.participantId, l.buyerOrgId, l.qty, unit, l.delivered, l.amount, l.product, l.transport, l.transportAmount,
        l.sellerOrgId, l.offerId, l.warehouse, l.province, l.split],
    );
  }
  for (const [sellerId, s] of sellers) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      `INSERT INTO procurement.group_buy_award_seller (group_buy_id, seller_org_id, allocated_qty, allocated_amount, committed_offer_id)
       VALUES ($1, $2, $3, $4, (SELECT ts.offer_id FROM procurement.transport_selection ts
                                  JOIN procurement.transport_offer t ON t.offer_id = ts.offer_id AND t.status = 'active'
                                 WHERE ts.auction_id = $5 AND ts.seller_org_id = $2))`,
      [gb.group_buy_id, sellerId, r2(s.qty), r2(s.amount), auction.auction_id],
    );
  }
  return { auction: au[0], awarded: true, strategy: 'multi', lines: lines.length };
}

module.exports = { readSupplyOffer, closeMultiSellerAuction, multiRoundOfRfq, hasStrategyColumn };
