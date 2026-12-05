/**
 * ราคาส่งถึงรายปลายทาง (PRD v2.0 Mode B) สำหรับประมูลรวมออเดอร์แบบส่งถึงผู้ซื้อแต่ละราย
 * (backend/db/grant_group_buy_approval.sql) — ใช้ใน POST /procurement/auctions/:id/bids
 *
 * ผู้ขายส่ง destination_prices: [{ participant_id, delivered_unit_price }] ให้ครบทุกผู้ซื้อ
 * → ราคาของการเสนอ (bid_price) = ต้นทุนรวมถึงปลายทาง ÷ ปริมาณรวม (ค่าเฉลี่ยถ่วงน้ำหนัก)
 *   ทำให้การจัดอันดับ/ตัดสินผู้ชนะแบบเดิม (ราคาต่ำสุด) = ต้นทุนรวมถึงปลายทางต่ำสุด
 * ไม่ส่ง destination_prices = ราคาเดียวทุกปลายทาง (แบบเดิม)
 *
 * Mode A (group_buy.pricing_mode = 'split', grant_group_buy_pricing_mode.sql): ผู้ขายส่ง product_unit_price
 * (ราคาสินค้ากลาง ราคาเดียวทุกผู้ซื้อ) + destination_prices: [{ participant_id, transport_unit_price }] (ค่าขนส่งต่อหน่วย ≥ 0)
 * → ราคาส่งถึงของแต่ละราย = ราคาสินค้า + ค่าขนส่ง แล้วจัดอันดับเหมือน Mode B
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const r2 = (n) => Math.round(Number(n) * 100) / 100;

async function perBuyerGroupBuyId(client, rfqId) {
  const r = await perBuyerGroupBuy(client, rfqId);
  return r ? r.group_buy_id : null;
}

/** { group_buy_id, pricing_mode } ของรอบแบบส่งถึงผู้ซื้อแต่ละราย (ต้องรัน grant_group_buy_pricing_mode.sql ก่อน) */
async function perBuyerGroupBuy(client, rfqId) {
  const r = await client.query(
    `SELECT group_buy_id, pricing_mode FROM procurement.group_buy WHERE converted_rfq_id = $1 AND award_mode = 'per_buyer'`,
    [rfqId],
  );
  return r.rows[0] || null;
}

/**
 * คืน { bidPrice, lines, totalQty, totalAmount } หรือ { error, detail? }
 * opts.split = Mode A → opts.productUnitPrice ราคาสินค้ากลาง + transport_unit_price ต่อผู้ซื้อ
 */
async function priceDestinationBid(client, groupBuyId, destinationPrices, opts = {}) {
  if (!Array.isArray(destinationPrices) || !destinationPrices.length) {
    return { error: opts.split ? 'transport_prices_required' : 'destination_prices_required' };
  }
  const product = opts.split ? Number(opts.productUnitPrice) : null;
  if (opts.split && (!Number.isFinite(product) || product <= 0)) return { error: 'invalid_product_unit_price' };
  const buyers = (await client.query(
    `SELECT p.participant_id, p.requested_qty, o.org_name
       FROM procurement.group_buy_participant p JOIN identity.organization o ON o.org_id = p.org_id
      WHERE p.group_buy_id = $1 AND p.status = 'joined'`,
    [groupBuyId],
  )).rows;
  const byId = new Map();
  const transportById = new Map();
  for (const d of destinationPrices) {
    if (!d || !UUID_RE.test(String(d.participant_id))) return { error: 'invalid_destination_price' };
    if (opts.split) {
      // ค่าขนส่งต่อหน่วย (0 ได้ = ไม่คิดค่าขนส่งปลายทางนี้) · ห้ามส่งราคาส่งถึงมาปนเพื่อไม่ให้คิดค่าขนส่งซ้ำ
      const t = Number(d.transport_unit_price);
      if (d.delivered_unit_price !== undefined || d.transport_unit_price === undefined || d.transport_unit_price === null
        || d.transport_unit_price === '' || !Number.isFinite(t) || t < 0) {
        return { error: 'invalid_transport_unit_price' };
      }
      transportById.set(String(d.participant_id), r2(t));
      byId.set(String(d.participant_id), r2(r2(product) + r2(t)));
    } else {
      const price = Number(d.delivered_unit_price);
      if (!Number.isFinite(price) || price <= 0) return { error: 'invalid_destination_price' };
      byId.set(String(d.participant_id), r2(price));
    }
  }
  const missing = buyers.filter((b) => !byId.has(b.participant_id));
  if (missing.length || byId.size !== buyers.length) {
    return { error: 'price_required_for_every_buyer', detail: missing.map((b) => b.org_name) };
  }
  let totalQty = 0;
  let totalAmount = 0;
  const lines = buyers.map((b) => {
    const qty = Number(b.requested_qty);
    const price = byId.get(b.participant_id);
    totalQty += qty;
    if (opts.split) {
      const t = transportById.get(b.participant_id);
      totalAmount += r2(qty * r2(product)) + r2(qty * t);
      return { participantId: b.participant_id, price, product: r2(product), transport: t };
    }
    totalAmount += qty * price;
    return { participantId: b.participant_id, price };
  });
  const bidPrice = Math.round((totalAmount / totalQty) * 100) / 100;
  return { bidPrice, lines, totalQty, totalAmount: Math.round(totalAmount * 100) / 100 };
}

async function saveDestinationLines(client, bidId, lines) {
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      l.product === undefined
        ? 'INSERT INTO procurement.auction_bid_destination (bid_id, participant_id, delivered_unit_price) VALUES ($1, $2, $3)'
        : `INSERT INTO procurement.auction_bid_destination (bid_id, participant_id, delivered_unit_price, product_unit_price, transport_unit_price)
           VALUES ($1, $2, $3, $4, $5)`,
      l.product === undefined ? [bidId, l.participantId, l.price] : [bidId, l.participantId, l.price, l.product, l.transport],
    );
  }
}

module.exports = { perBuyerGroupBuyId, perBuyerGroupBuy, priceDestinationBid, saveDestinationLines };
