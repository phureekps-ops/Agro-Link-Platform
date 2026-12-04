/**
 * ราคาส่งถึงรายปลายทาง (PRD v2.0 Mode B) สำหรับประมูลรวมออเดอร์แบบส่งถึงผู้ซื้อแต่ละราย
 * (backend/db/grant_group_buy_approval.sql) — ใช้ใน POST /procurement/auctions/:id/bids
 *
 * ผู้ขายส่ง destination_prices: [{ participant_id, delivered_unit_price }] ให้ครบทุกผู้ซื้อ
 * → ราคาของการเสนอ (bid_price) = ต้นทุนรวมถึงปลายทาง ÷ ปริมาณรวม (ค่าเฉลี่ยถ่วงน้ำหนัก)
 *   ทำให้การจัดอันดับ/ตัดสินผู้ชนะแบบเดิม (ราคาต่ำสุด) = ต้นทุนรวมถึงปลายทางต่ำสุด
 * ไม่ส่ง destination_prices = ราคาเดียวทุกปลายทาง (แบบเดิม)
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function perBuyerGroupBuyId(client, rfqId) {
  const r = await client.query(
    `SELECT group_buy_id FROM procurement.group_buy WHERE converted_rfq_id = $1 AND award_mode = 'per_buyer'`,
    [rfqId],
  );
  return r.rows[0] ? r.rows[0].group_buy_id : null;
}

/** คืน { bidPrice, lines, totalQty, totalAmount } หรือ { error, detail? } */
async function priceDestinationBid(client, groupBuyId, destinationPrices) {
  if (!Array.isArray(destinationPrices) || !destinationPrices.length) return { error: 'destination_prices_required' };
  const buyers = (await client.query(
    `SELECT p.participant_id, p.requested_qty, o.org_name
       FROM procurement.group_buy_participant p JOIN identity.organization o ON o.org_id = p.org_id
      WHERE p.group_buy_id = $1 AND p.status = 'joined'`,
    [groupBuyId],
  )).rows;
  const byId = new Map();
  for (const d of destinationPrices) {
    const price = Number(d && d.delivered_unit_price);
    if (!d || !UUID_RE.test(String(d.participant_id)) || !Number.isFinite(price) || price <= 0) {
      return { error: 'invalid_destination_price' };
    }
    byId.set(String(d.participant_id), Math.round(price * 100) / 100);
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
      'INSERT INTO procurement.auction_bid_destination (bid_id, participant_id, delivered_unit_price) VALUES ($1, $2, $3)',
      [bidId, l.participantId, l.price],
    );
  }
}

module.exports = { perBuyerGroupBuyId, priceDestinationBid, saveDestinationLines };
