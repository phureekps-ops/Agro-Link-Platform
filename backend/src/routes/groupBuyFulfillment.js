const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { SPEC_COLUMNS } = require('../lib/collectiveMasterData');
const { loadTripsByBooking, loadShipmentsByNote } = require('../lib/groupBuyShipment');
// ประมูลรวมออเดอร์ปิดตามเวลาเท่านั้น → ปิด/ตัดสินผู้ชนะของรอบที่หมดเวลาเมื่อมีผู้เปิดดู (ไม่มี cron)
const { settleExpiredGroupBuyAuctions } = require('./procurement');

const router = express.Router();

/**
 * ประมูลรวมออเดอร์ — ประกาศ / ผู้ขนส่ง / ใบส่งสินค้า (backend/db/grant_group_buy_fulfillment.sql)
 * mounted at '/procurement' ก่อน groupbuy.js (groupbuy.js กันทุกคำขอที่ผ่านให้เป็นสหกรณ์เท่านั้น
 * แต่ endpoint ที่นี่ใช้โดยผู้ขายและผู้ขนส่งด้วย)
 *
 *   GET  /group-buy-auctions/:auctionId                ประกาศ: ผู้ซื้อทุกราย (ชื่อ ที่อยู่ ปริมาณ) + ข้อเสนอขนส่ง
 *   POST /group-buy-auctions/:auctionId/transport-selection   ผู้ขายเลือกผู้ขนส่งไว้ล่วงหน้า
 *   GET  /transport/announcements                       ผู้ขนส่ง (สมาชิก): ประกาศที่ยังไม่ปิด
 *   PUT  /transport/announcements/:auctionId/offer      ผู้ขนส่ง: เสนอ/แก้ค่าขนส่งต่อปลายทาง
 *   POST /transport/announcements/:auctionId/offer/withdraw
 *   POST /group-buys/:id/transport-booking              ผู้ขายที่ชนะ: เรียกใช้บริการผู้ขนส่ง
 *   POST /transport-bookings/:id/cancel                 ผู้ขาย: ยกเลิกการเรียกใช้ (ก่อนออกเดินทาง)
 *   GET  /transport/bookings                            ผู้ขนส่ง: งานที่ถูกเรียกใช้
 *   POST /transport/bookings/:id/status                 ผู้ขนส่ง: รับงาน/ปฏิเสธ/ออกเดินทาง/ส่งถึง
 *   GET  /delivery-notes/mine                           ผู้ขาย/ผู้ซื้อ/ผู้ขนส่ง
 *   POST /delivery-notes/:id/dispatch                   ผู้ขาย: บันทึกส่งของออกเอง (รถเที่ยวเปล่า/ขนส่งเอง)
 *   GET  /group-buys/:id/award                          ใบแจ้งต้นทุน/ผลประมูล (ผู้ซื้อเห็นของตน · หัวขบวน/ผู้ขายเห็นทุกราย)
 *   POST /group-buys/:id/award/decision                 ผู้ซื้อ: อนุมัติ/ไม่อนุมัติต้นทุนของตน
 *   POST /group-buys/:id/award/seller-decision          ผู้ขาย: ยืนยันขายตามปริมาณที่เหลือ (มีผู้ซื้อไม่อนุมัติ)
 *   POST /group-buys/:id/award/confirm                  หัวขบวน: ยืนยันแผนกลุ่ม → ออกเอกสารรายผู้ซื้อ
 *   GET  /group-buy-awards/mine                         ผู้ขาย: ผลประมูลที่ชนะ
 *   GET  /seller-fees/mine                              ผู้ขาย: ค่าธรรมเนียมการขายที่ต้องจ่าย AgroLink (grant_seller_fee.sql)
 *   POST /seller-fees/:id/report                        ผู้ขาย: แจ้งโอนค่าธรรมเนียม (เลขอ้างอิง) → ทีมงานยืนยัน
 *   GET  /product-specs                                 คลังสเปกกลาง: สเปกที่เปิดใช้ (ทุกองค์กร)
 *   GET  /product-specs/:id                             สเปกรายเวอร์ชัน (ไม่รวมฉบับร่าง)
 *
 * เงื่อนไขการใช้ผู้ขนส่ง (2026-12-02):
 *   - ค่าธรรมเนียมแพลตฟอร์ม (ทีมงานตั้งอัตราได้ — transport_fee_rule · ค่าเริ่มต้น 5%) ของค่าขนส่งที่ผู้ขนส่งเรียกเก็บ — บันทึกในแต่ละงาน
 *   - ผู้ชนะต้องเรียกใช้ผู้ขนส่งที่เลือกไว้ตอนปิดประมูล (group_buy.committed_offer_id) ไม่น้อยกว่า
 *     transport_min_share_percent (80%) ของปริมาณที่ประมูลได้ ส่วนที่เหลือหารถเที่ยวเปล่า/ขนส่งเองได้
 *     หลังจากครอบคลุมครบ 80% แล้ว · ถ้าผู้ขนส่งรายนั้นปฏิเสธงาน เงื่อนไขสิ้นผล
 */
router.use(requireAuth, requireOrganization);

// ค่าธรรมเนียมแพลตฟอร์มที่เก็บจากผู้ให้บริการขนส่ง (% ของค่าขนส่งที่เรียกเก็บจากผู้ใช้บริการ)
const FP = require('../lib/freightPricing');
const ACTIVE_BOOKING = ['requested', 'accepted', 'in_transit', 'delivered'];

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
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };

async function verifiedOrg(client, orgId) {
  const o = (await client.query('SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1', [orgId])).rows[0];
  if (!o) fail(403, 'organization_subject_required');
  if (o.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { org_name: o.org_name });
  return o;
}
async function isCarrier(client, orgId) {
  return (await client.query('SELECT procurement.is_transport_member($1) AS ok', [orgId])).rows[0].ok;
}
/**
 * งานใหม่ (ประกาศ/เสนอค่าขนส่ง) ต้องเป็นสมาชิก · งานที่ได้รับแล้ว (provider: true) แค่เป็นผู้ให้บริการขนส่ง
 * — เปิดเก็บค่าสมาชิกแล้วสมาชิกภาพหมดอายุ ไม่ตัดงานที่กำลังทำ (grant_carrier_membership.sql)
 */
async function requireCarrier(client, orgId, { provider = false, feeCheck = true } = {}) {
  const st = (await client.query('SELECT procurement.transport_member_status($1) AS s', [orgId])).rows[0].s;
  if (st === 'not_provider') fail(403, 'not_transport_member');
  if (!provider && st !== 'member') fail(403, 'transport_membership_required');
  if (!provider && feeCheck && (await client.query('SELECT procurement.transport_fee_blocked($1) AS b', [orgId])).rows[0].b) {
    const amt = (await client.query('SELECT procurement.transport_fee_overdue($1) AS a', [orgId])).rows[0].a;
    fail(403, 'transport_fee_overdue', { overdue_amount: Number(amt) });
  }
}

/** ประกาศประมูลรวมออเดอร์ + ผู้ซื้อทุกราย */
async function loadAnnouncement(client, auctionId) {
  const gbOf = (await client.query(
    `SELECT gb.group_buy_id FROM procurement.auction a JOIN procurement.group_buy gb ON gb.converted_rfq_id = a.rfq_id
      WHERE a.auction_id = $1`, [auctionId],
  )).rows[0];
  if (gbOf) await settleExpiredGroupBuyAuctions(client, [gbOf.group_buy_id]);
  const a = (await client.query(
    `SELECT a.auction_id, a.starts_at, a.closes_at, a.status, a.bid_visibility, a.winning_bid_id,
            gb.group_buy_id, gb.product_description, gb.target_unit, gb.category, gb.award_mode,
            gb.transport_min_share_percent, gb.spec_id, gb.pricing_mode, gb.award_strategy,
            r.quantity AS total_quantity, lo.org_name AS lead_org_name
       FROM procurement.auction a
       JOIN procurement.rfq r ON r.rfq_id = a.rfq_id
       JOIN procurement.group_buy gb ON gb.converted_rfq_id = r.rfq_id
       LEFT JOIN identity.organization lo ON lo.org_id = gb.lead_org_id
      WHERE a.auction_id = $1`, [auctionId],
  )).rows[0];
  if (!a) fail(404, 'group_buy_auction_not_found');
  const now = Date.now();
  a.is_scheduled = a.status === 'open' && new Date(a.starts_at).getTime() > now;
  a.accepting_offers = a.status === 'open' && new Date(a.closes_at).getTime() > now;
  a.price_terms = a.pricing_mode === 'split'
    ? 'ราคากลาง + ค่าขนส่งแยก (Mode A): ราคาสินค้าราคาเดียวทุกผู้ซื้อ + ค่าขนส่งต่อหน่วยแยกรายปลายทาง · จัดอันดับจากต้นทุนรวมถึงปลายทาง'
    : 'ราคาที่เสนอเป็นราคาส่งถึงที่อยู่ของผู้ซื้อแต่ละราย (รวมค่าขนส่งแล้ว)';
  // อัตราทั่วไปของงานประมูลรวมออเดอร์ (ทีมงานตั้ง — grant_transport_network_p1.sql) · อัตราพิเศษรายผู้ขนส่งคิดตอนเรียกใช้งานขนส่ง
  a.platform_fee_percent = Number(((await FP.findFeeRule(client, { jobType: 'group_buy' })) || { fee_percent: 0 }).fee_percent);
  if (a.award_strategy === 'multi') {
    a.price_terms += ' · ผู้ขายหลายราย: เสนอเป็นรายคลัง (กำลังจัดส่ง + ราคาเฉพาะปลายทางที่ส่งได้) ระบบคำนวณแผนต้นทุนรวมต่ำสุด ปกติผู้ขายรายเดียวต่อปลายทาง (แบ่งเมื่อกำลังจัดส่งไม่พอ ให้น้อยที่สุด)';
  }
  a.spec = a.spec_id ? (await client.query(
    `SELECT ${SPEC_COLUMNS} FROM procurement.product_spec WHERE spec_id = $1`, [a.spec_id],
  )).rows[0] || null : null;
  // receiving_snapshot = เงื่อนไขจุดรับของ (วัน/เวลา รถใหญ่สุด เครื่องชั่ง) — ผู้ขาย/ผู้ขนส่งใช้ประกอบการเสนอราคา
  const buyers = (await client.query(
    `SELECT p.participant_id, o.org_name, p.delivery_address, p.delivery_province, p.requested_qty AS quantity,
            p.receiving_snapshot
       FROM procurement.group_buy_participant p
       JOIN identity.organization o ON o.org_id = p.org_id
      WHERE p.group_buy_id = $1 AND p.status = 'joined'
      ORDER BY p.requested_qty DESC, o.org_name`, [a.group_buy_id],
  )).rows;
  return { ...a, buyers };
}

/** คะแนนความเป็นธรรมของผู้ซื้อแต่ละราย (ให้ผู้ขายเห็นในประกาศ) — grant_group_buy_dispute.sql · ยังไม่ได้รัน migration = ข้าม */
async function withBuyerFairness(client, ann) {
  try {
    const ids = (await client.query(
      `SELECT participant_id, org_id FROM procurement.group_buy_participant WHERE group_buy_id = $1`, [ann.group_buy_id],
    )).rows;
    // eslint-disable-next-line global-require
    const f = await require('../lib/groupBuyDispute').fairness(client, ids.map((x) => x.org_id));
    const byP = new Map(ids.map((x) => [x.participant_id, f[x.org_id] ? f[x.org_id].buyer : null]));
    return { ...ann, buyers: ann.buyers.map((b) => ({ ...b, fairness: byP.get(b.participant_id) || null })) };
  } catch (e) {
    return ann;
  }
}

async function loadOffers(client, auctionId, onlyCarrierId) {
  const params = [auctionId];
  let filter = "AND o.status = 'active'";
  if (onlyCarrierId) { params.push(onlyCarrierId); filter = `AND o.carrier_org_id = $${params.length}`; }
  const offers = (await client.query(
    `SELECT o.offer_id, o.carrier_org_id, c.org_name AS carrier_name, o.origin_province, o.vehicle_type,
            o.available_from, o.note, o.total_price, o.status, o.updated_at,
            COALESCE(json_agg(json_build_object('participant_id', l.participant_id, 'price', l.price))
                     FILTER (WHERE l.participant_id IS NOT NULL), '[]') AS lines
       FROM procurement.transport_offer o
       JOIN identity.organization c ON c.org_id = o.carrier_org_id
       LEFT JOIN procurement.transport_offer_line l ON l.offer_id = o.offer_id
      WHERE o.auction_id = $1 ${filter}
      GROUP BY o.offer_id, c.org_name
      ORDER BY o.total_price ASC`, params,
  )).rows;
  return offers;
}

// ---------------------------------------------------------------- คลังสเปกกลาง (อ่านอย่างเดียว)

router.get('/product-specs', wrap(async (req, res) => {
  const category = req.query.category ? String(req.query.category) : null;
  const rows = await db(req, async (client) => (await client.query(
    `SELECT ${SPEC_COLUMNS} FROM procurement.product_spec
      WHERE status = 'active' AND ($1::text IS NULL OR category = $1)
      ORDER BY spec_code`, [category],
  )).rows);
  res.json(rows);
}));

router.get('/product-specs/:id', wrap(async (req, res) => {
  needUuid(req.params.id, 'spec_not_found');
  const row = await db(req, async (client) => (await client.query(
    `SELECT ${SPEC_COLUMNS} FROM procurement.product_spec WHERE spec_id = $1 AND status <> 'draft'`, [req.params.id],
  )).rows[0]);
  if (!row) fail(404, 'spec_not_found');
  res.json(row);
}));

// ---------------------------------------------------------------- ประกาศ (ผู้ขาย/ทุกองค์กรที่ผ่าน KYB)

router.get('/group-buy-auctions/:auctionId', wrap(async (req, res) => {
  needUuid(req.params.auctionId, 'group_buy_auction_not_found');
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    await verifiedOrg(client, me);
    const ann = await loadAnnouncement(client, req.params.auctionId);
    const carrier = await isCarrier(client, me);
    const offers = await loadOffers(client, ann.auction_id, carrier ? me : null);
    const sel = (await client.query(
      'SELECT offer_id FROM procurement.transport_selection WHERE auction_id = $1 AND seller_org_id = $2',
      [ann.auction_id, me],
    )).rows[0];
    await logAccess(client, 'read', 'procurement.group_buy', ann.group_buy_id);
    // ค่าธรรมเนียมการขาย (ล็อกกับรอบแล้ว) — แสดงให้ผู้ขายก่อนเสนอราคา · ไม่แสดงให้ผู้ซื้อในรอบ
    const isBuyer = (await client.query(
      `SELECT 1 FROM procurement.group_buy_participant WHERE group_buy_id = $1 AND org_id = $2
        UNION SELECT 1 FROM procurement.group_buy WHERE group_buy_id = $1 AND lead_org_id = $2`, [ann.group_buy_id, me],
    )).rows.length > 0;
    const fee = isBuyer ? null : (await client.query(
      'SELECT seller_fee_percent FROM procurement.group_buy WHERE group_buy_id = $1', [ann.group_buy_id],
    )).rows[0].seller_fee_percent;
    const annF = isBuyer ? ann : await withBuyerFairness(client, ann);
    const mySupply = ann.award_strategy === 'multi' && !isBuyer ? await loadSupplyOffers(client, ann.auction_id, me) : undefined;
    return {
      ...annF, transport_offers: offers, my_transport_offer_id: sel ? sel.offer_id : null, is_carrier: carrier,
      ...(mySupply ? { my_supply_offers: mySupply } : {}),
      ...(isBuyer ? {} : { seller_fee_percent: fee === null ? null : Number(fee) }),
    };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ข้อเสนอรายคลัง (ผู้ขายหลายราย — grant_group_buy_multi_seller.sql)

async function loadSupplyOffers(client, auctionId, sellerId) {
  return (await client.query(
    `SELECT so.offer_id, so.warehouse_name, so.warehouse_province, so.capacity_qty, so.min_qty, so.product_unit_price, so.note,
            so.status, so.updated_at,
            COALESCE(json_agg(json_build_object('participant_id', l.participant_id, 'delivered_unit_price', l.delivered_unit_price,
                     'transport_unit_price', l.transport_unit_price)) FILTER (WHERE l.participant_id IS NOT NULL), '[]') AS lines
       FROM procurement.group_buy_supply_offer so
       LEFT JOIN procurement.group_buy_supply_offer_line l ON l.offer_id = so.offer_id
      WHERE so.auction_id = $1 AND so.seller_org_id = $2 AND so.status = 'active'
      GROUP BY so.offer_id ORDER BY so.created_at`, [auctionId, sellerId],
  )).rows;
}

/**
 * PUT /procurement/group-buy-auctions/:auctionId/supply-offers — ผู้ขายเพิ่ม/แก้ข้อเสนอรายคลัง (ส่ง offer_id = แก้)
 * { offer_id?, warehouse_name, warehouse_province, capacity_qty, min_qty?, product_unit_price? (Mode A), note?,
 *   lines: [{ participant_id, delivered_unit_price }] หรือ Mode A [{ participant_id, transport_unit_price }] }
 * ประมูลแบบปิด: ผู้ขายรายอื่นไม่เห็นจนปิดตลาด · แก้/ถอนได้จนหมดเวลา
 */
router.put('/group-buy-auctions/:auctionId/supply-offers', wrap(async (req, res) => {
  needUuid(req.params.auctionId, 'group_buy_auction_not_found');
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    await verifiedOrg(client, me);
    const ann = await loadAnnouncement(client, req.params.auctionId);
    if (ann.award_strategy !== 'multi') fail(409, 'not_a_multi_seller_round');
    if (!ann.accepting_offers) fail(409, 'auction_closed');
    if (ann.is_scheduled) fail(409, 'auction_not_started', { starts_at: ann.starts_at });
    const isBuyer = (await client.query(
      `SELECT 1 FROM procurement.group_buy_participant WHERE group_buy_id = $1 AND org_id = $2 AND status = 'joined'
        UNION SELECT 1 FROM procurement.group_buy WHERE group_buy_id = $1 AND lead_org_id = $2`, [ann.group_buy_id, me],
    )).rows.length > 0;
    if (isBuyer) fail(403, 'buyer_cannot_offer');
    // eslint-disable-next-line global-require
    const parsed = require('../lib/groupBuyMulti').readSupplyOffer(req.body, ann.pricing_mode === 'split');
    if (parsed.error) fail(400, parsed.error);
    const v = parsed.value;
    const known = new Set(ann.buyers.map((x) => x.participant_id));
    if (v.lines.some((l) => !known.has(l.participantId))) fail(400, 'invalid_destination_price');
    const offerId = req.body && req.body.offer_id;
    await client.query('BEGIN');
    try {
      let id;
      if (offerId) {
        needUuid(offerId, 'supply_offer_not_found');
        const cur = (await client.query(
          `SELECT offer_id FROM procurement.group_buy_supply_offer WHERE offer_id = $1 AND auction_id = $2 AND seller_org_id = $3 AND status = 'active' FOR UPDATE`,
          [offerId, ann.auction_id, me],
        )).rows[0];
        if (!cur) fail(404, 'supply_offer_not_found');
        await client.query(
          `UPDATE procurement.group_buy_supply_offer
              SET warehouse_name = $2, warehouse_province = $3, capacity_qty = $4, min_qty = $5, product_unit_price = $6, note = $7, updated_at = now()
            WHERE offer_id = $1`, [offerId, v.name, v.province, v.capacity, v.minQty, v.product, v.note],
        );
        await client.query('DELETE FROM procurement.group_buy_supply_offer_line WHERE offer_id = $1', [offerId]);
        id = offerId;
      } else {
        id = (await client.query(
          `INSERT INTO procurement.group_buy_supply_offer
             (group_buy_id, auction_id, seller_org_id, warehouse_name, warehouse_province, capacity_qty, min_qty, product_unit_price, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING offer_id`,
          [ann.group_buy_id, ann.auction_id, me, v.name, v.province, v.capacity, v.minQty, v.product, v.note],
        )).rows[0].offer_id;
      }
      for (const l of v.lines) {
        // eslint-disable-next-line no-await-in-loop
        await client.query(
          `INSERT INTO procurement.group_buy_supply_offer_line (offer_id, participant_id, delivered_unit_price, transport_unit_price)
           VALUES ($1, $2, $3, $4)`, [id, l.participantId, l.delivered, l.transport],
        );
      }
      await client.query('COMMIT');
      await logAccess(client, 'write', 'procurement.group_buy_supply_offer', id);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.code === '23505') fail(409, 'warehouse_already_offered');
      throw err;
    }
    return { my_supply_offers: await loadSupplyOffers(client, ann.auction_id, me) };
  });
  res.json(out);
}));

router.post('/group-buy-auctions/:auctionId/supply-offers/:offerId/withdraw', wrap(async (req, res) => {
  needUuid(req.params.auctionId, 'group_buy_auction_not_found');
  needUuid(req.params.offerId, 'supply_offer_not_found');
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const ann = await loadAnnouncement(client, req.params.auctionId);
    if (!ann.accepting_offers) fail(409, 'auction_closed');
    const r = await client.query(
      `UPDATE procurement.group_buy_supply_offer SET status = 'withdrawn', updated_at = now()
        WHERE offer_id = $1 AND auction_id = $2 AND seller_org_id = $3 AND status = 'active'`,
      [req.params.offerId, ann.auction_id, me],
    );
    if (!r.rowCount) fail(404, 'supply_offer_not_found');
    await logAccess(client, 'write', 'procurement.group_buy_supply_offer', req.params.offerId);
    return { my_supply_offers: await loadSupplyOffers(client, ann.auction_id, me) };
  });
  res.json(out);
}));

router.post('/group-buy-auctions/:auctionId/transport-selection', wrap(async (req, res) => {
  needUuid(req.params.auctionId, 'group_buy_auction_not_found');
  const me = req.subject.subjectId;
  const offerId = req.body && req.body.offer_id;
  const out = await db(req, async (client) => {
    await verifiedOrg(client, me);
    const ann = await loadAnnouncement(client, req.params.auctionId);
    if (!ann.accepting_offers) fail(409, 'auction_closed');
    if (!offerId) {
      await client.query('DELETE FROM procurement.transport_selection WHERE auction_id = $1 AND seller_org_id = $2', [ann.auction_id, me]);
      return { offer_id: null };
    }
    needUuid(offerId, 'transport_offer_not_found');
    const offer = (await client.query(
      `SELECT offer_id, carrier_org_id FROM procurement.transport_offer WHERE offer_id = $1 AND auction_id = $2 AND status = 'active'`,
      [offerId, ann.auction_id],
    )).rows[0];
    if (!offer) fail(404, 'transport_offer_not_found');
    if (offer.carrier_org_id === me) fail(409, 'cannot_select_own_offer');
    await client.query(
      `INSERT INTO procurement.transport_selection (auction_id, seller_org_id, offer_id) VALUES ($1, $2, $3)
       ON CONFLICT (auction_id, seller_org_id) DO UPDATE SET offer_id = EXCLUDED.offer_id, selected_at = now()`,
      [ann.auction_id, me, offerId],
    );
    return { offer_id: offerId };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ขนส่ง

router.get('/transport/announcements', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    await verifiedOrg(client, me);
    // ดูประกาศได้แม้ค้างค่าธรรมเนียม (หน้าเดียวกันมีรายการค้างให้แจ้งโอน) · การเสนอราคาถูกระงับ
    await requireCarrier(client, me, { feeCheck: false });
    const ids = (await client.query(
      `SELECT a.auction_id FROM procurement.auction a
         JOIN procurement.group_buy gb ON gb.converted_rfq_id = a.rfq_id
        WHERE gb.award_mode = 'per_buyer' AND a.status = 'open' AND a.closes_at > now()
        ORDER BY a.starts_at ASC`,
    )).rows;
    const list = [];
    for (const { auction_id: id } of ids) {
      // eslint-disable-next-line no-await-in-loop
      const ann = await loadAnnouncement(client, id);
      // eslint-disable-next-line no-await-in-loop
      const mine = await loadOffers(client, id, me);
      list.push({ ...ann, my_offer: mine[0] || null });
    }
    return list;
  });
  res.json(out);
}));

router.put('/transport/announcements/:auctionId/offer', wrap(async (req, res) => {
  needUuid(req.params.auctionId, 'group_buy_auction_not_found');
  const me = req.subject.subjectId;
  const b = req.body || {};
  const origin = String(b.origin_province || '').trim();
  if (origin.length < 2 || origin.length > 100) fail(400, 'invalid_origin_province');
  const vehicle = b.vehicle_type ? String(b.vehicle_type).trim().slice(0, 100) : null;
  const note = b.note ? String(b.note).trim().slice(0, 1000) : null;
  let availableFrom = null;
  if (b.available_from) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.available_from))) fail(400, 'invalid_available_from');
    availableFrom = String(b.available_from);
  }
  if (!Array.isArray(b.prices) || !b.prices.length) fail(400, 'prices_required');

  const out = await db(req, async (client) => {
    await verifiedOrg(client, me);
    await requireCarrier(client, me);
    const ann = await loadAnnouncement(client, req.params.auctionId);
    if (ann.award_mode !== 'per_buyer') fail(409, 'not_a_delivered_price_round');
    if (!ann.accepting_offers) fail(409, 'auction_closed');
    const byId = new Map();
    for (const p of b.prices) {
      const price = Number(p && p.price);
      if (!p || !UUID_RE.test(String(p.participant_id)) || !Number.isFinite(price) || price <= 0) fail(400, 'invalid_price_line');
      byId.set(String(p.participant_id), Math.round(price * 100) / 100);
    }
    // ต้องเสนอครบทุกปลายทาง — ผู้ขายที่ชนะต้องส่งของให้ผู้ซื้อทุกราย
    const missing = ann.buyers.filter((x) => !byId.has(x.participant_id));
    if (missing.length || byId.size !== ann.buyers.length) {
      fail(400, 'price_required_for_every_destination', { missing: missing.map((x) => x.org_name) });
    }
    const total = [...byId.values()].reduce((s, v) => s + v, 0);
    const offer = (await client.query(
      `INSERT INTO procurement.transport_offer
         (auction_id, carrier_org_id, origin_province, vehicle_type, available_from, note, total_price)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (auction_id, carrier_org_id) DO UPDATE SET
         origin_province = EXCLUDED.origin_province, vehicle_type = EXCLUDED.vehicle_type,
         available_from = EXCLUDED.available_from, note = EXCLUDED.note, total_price = EXCLUDED.total_price,
         status = 'active', updated_at = now()
       RETURNING offer_id`,
      [ann.auction_id, me, origin, vehicle, availableFrom, note, total],
    )).rows[0];
    await client.query('DELETE FROM procurement.transport_offer_line WHERE offer_id = $1', [offer.offer_id]);
    for (const [pid, price] of byId) {
      // eslint-disable-next-line no-await-in-loop
      await client.query('INSERT INTO procurement.transport_offer_line (offer_id, participant_id, price) VALUES ($1, $2, $3)', [offer.offer_id, pid, price]);
    }
    await logAccess(client, 'write', 'procurement.transport_offer', offer.offer_id);
    return (await loadOffers(client, ann.auction_id, me))[0];
  });
  res.json(out);
}));

router.post('/transport/announcements/:auctionId/offer/withdraw', wrap(async (req, res) => {
  needUuid(req.params.auctionId, 'group_buy_auction_not_found');
  const me = req.subject.subjectId;
  await db(req, async (client) => {
    await requireCarrier(client, me, { provider: true });
    const ann = await loadAnnouncement(client, req.params.auctionId);
    if (!ann.accepting_offers) fail(409, 'auction_closed');
    const o = (await client.query(
      `UPDATE procurement.transport_offer SET status = 'withdrawn', updated_at = now()
        WHERE auction_id = $1 AND carrier_org_id = $2 AND status = 'active' RETURNING offer_id`,
      [ann.auction_id, me],
    )).rows[0];
    if (!o) fail(404, 'transport_offer_not_found');
    await client.query('DELETE FROM procurement.transport_selection WHERE offer_id = $1', [o.offer_id]);
    await logAccess(client, 'write', 'procurement.transport_offer', o.offer_id);
  });
  res.json({ status: 'withdrawn' });
}));

// ---------------------------------------------------------------- เรียกใช้บริการขนส่ง (ผู้ขายที่ชนะ)

/**
 * สถานะเงื่อนไข "ใช้ผู้ขนส่งที่ตกลงไว้ ≥ 80%" ของผู้ขายในรอบนี้
 * คืน { active, committedOfferId, minQty, committedQty, totalQty }
 */
async function commitmentState(client, groupBuyId, sellerId) {
  // ผู้ขายหลายราย: ผู้ขนส่งที่ตกลงไว้เป็นของผู้ขายแต่ละราย (group_buy_award_seller)
  const gb = (await client.query(
    `SELECT COALESCE(s.committed_offer_id, CASE WHEN s.seller_org_id IS NULL THEN g.committed_offer_id END) AS committed_offer_id,
            g.transport_min_share_percent
       FROM procurement.group_buy g
       LEFT JOIN procurement.group_buy_award_seller s ON s.group_buy_id = g.group_buy_id AND s.seller_org_id = $2
      WHERE g.group_buy_id = $1`, [groupBuyId, sellerId],
  )).rows[0];
  const totalQty = Number((await client.query(
    `SELECT COALESCE(SUM(quantity), 0) AS q FROM procurement.group_buy_delivery_note
      WHERE group_buy_id = $1 AND seller_org_id = $2 AND status <> 'cancelled'`, [groupBuyId, sellerId],
  )).rows[0].q);
  const minQty = Math.round(totalQty * Number(gb.transport_min_share_percent)) / 100;
  if (!gb.committed_offer_id) return { active: false, totalQty, minQty, committedQty: 0, committedOfferId: null };
  const declined = (await client.query(
    `SELECT 1 FROM procurement.transport_booking WHERE group_buy_id = $1 AND offer_id = $2 AND status = 'declined' LIMIT 1`,
    [groupBuyId, gb.committed_offer_id],
  )).rows.length > 0;
  const committedQty = Number((await client.query(
    `SELECT COALESCE(SUM(dn.quantity), 0) AS q FROM procurement.group_buy_delivery_note dn
       JOIN procurement.transport_booking b ON b.booking_id = dn.booking_id
      WHERE dn.group_buy_id = $1 AND dn.status <> 'cancelled' AND b.offer_id = $2 AND b.status = ANY($3)`,
    [groupBuyId, gb.committed_offer_id, ACTIVE_BOOKING],
  )).rows[0].q);
  return { active: !declined, committedOfferId: gb.committed_offer_id, minQty, committedQty, totalQty };
}

/**
 * POST /procurement/group-buys/:id/transport-booking
 * Body { offer_id?, delivery_note_ids?, pickup_note? } — ไม่ระบุ offer = ผู้ขนส่งที่ตกลงไว้/ที่เลือกไว้,
 * ไม่ระบุ delivery_note_ids = ทุกใบที่ยังไม่ได้จองและยังไม่ส่งออก
 */
router.post('/group-buys/:id/transport-booking', wrap(async (req, res) => {
  needUuid(req.params.id, 'group_buy_not_found');
  const me = req.subject.subjectId;
  const b = req.body || {};
  const out = await db(req, async (client) => {
    await verifiedOrg(client, me);
    const notes = (await client.query(
      `SELECT dn.delivery_note_id, dn.participant_id, dn.quantity, dn.status,
              (bk.booking_id IS NOT NULL AND bk.status = ANY($3)) AS booked
         FROM procurement.group_buy_delivery_note dn
         LEFT JOIN procurement.transport_booking bk ON bk.booking_id = dn.booking_id
        WHERE dn.group_buy_id = $1 AND dn.seller_org_id = $2 AND dn.status <> 'cancelled'`,
      [req.params.id, me, ACTIVE_BOOKING],
    )).rows;
    if (!notes.length) fail(404, 'no_delivery_notes_for_seller');
    let chosen;
    if (Array.isArray(b.delivery_note_ids) && b.delivery_note_ids.length) {
      const ids = new Set(b.delivery_note_ids.map(String));
      chosen = notes.filter((n) => ids.has(n.delivery_note_id));
      if (chosen.length !== ids.size) fail(404, 'delivery_note_not_found');
      if (chosen.some((n) => n.booked)) fail(409, 'delivery_note_already_booked');
      if (chosen.some((n) => n.status !== 'issued')) fail(409, 'delivery_note_already_dispatched');
    } else {
      chosen = notes.filter((n) => !n.booked && n.status === 'issued');
    }
    if (!chosen.length) fail(409, 'nothing_to_book');

    const au = (await client.query(
      `SELECT a.auction_id FROM procurement.group_buy gb JOIN procurement.auction a ON a.rfq_id = gb.converted_rfq_id
        WHERE gb.group_buy_id = $1`, [req.params.id],
    )).rows[0];
    const cs = await commitmentState(client, req.params.id, me);
    let offerId = b.offer_id || cs.committedOfferId;
    if (!offerId) {
      const sel = (await client.query(
        'SELECT offer_id FROM procurement.transport_selection WHERE auction_id = $1 AND seller_org_id = $2',
        [au.auction_id, me],
      )).rows[0];
      if (!sel) fail(400, 'offer_id_required');
      offerId = sel.offer_id;
    }
    needUuid(offerId, 'transport_offer_not_found');
    const offer = (await client.query(
      `SELECT offer_id, carrier_org_id, status FROM procurement.transport_offer WHERE offer_id = $1 AND auction_id = $2`,
      [offerId, au.auction_id],
    )).rows[0];
    // ข้อเสนอที่ตกลงไว้ตอนปิดประมูลยังใช้ได้แม้ผู้ขนส่งจะถอนประกาศภายหลัง · รายอื่นต้องยังเปิดอยู่
    if (!offer || (offer.status !== 'active' && offerId !== cs.committedOfferId)) fail(404, 'transport_offer_not_found');
    // ผู้ขนส่งที่ชนะไว้แล้ว: ตรวจแค่ยังเป็นผู้ให้บริการ (สมาชิกภาพหมดอายุหลังเสนอราคาไม่ตัดสิทธิ์งานที่ผู้ขายเลือกไว้)
    if (!(await client.query('SELECT procurement.is_transport_provider($1) AS ok', [offer.carrier_org_id])).rows[0].ok) {
      fail(409, 'carrier_no_longer_member');
    }

    // เงื่อนไข ≥ 80% กับผู้ขนส่งที่ตกลงไว้
    const thisQty = chosen.reduce((s2, n) => s2 + Number(n.quantity), 0);
    if (cs.active) {
      const afterQty = cs.committedQty + (offerId === cs.committedOfferId ? thisQty : 0);
      if (afterQty + 1e-9 < cs.minQty) {
        fail(409, 'transport_commitment_not_met', {
          required_qty: cs.minQty, committed_qty: cs.committedQty, this_qty: thisQty, total_qty: cs.totalQty,
        });
      }
    }

    const prices = new Map((await client.query(
      'SELECT participant_id, price FROM procurement.transport_offer_line WHERE offer_id = $1', [offerId],
    )).rows.map((r) => [r.participant_id, Number(r.price)]));
    const total = Math.round(chosen.reduce((s2, n) => s2 + (prices.get(n.participant_id) || 0), 0) * 100) / 100;
    const feeR = await FP.resolveFee(client, { amount: total, jobType: 'group_buy', carrierOrgId: offer.carrier_org_id });
    const fee = feeR.fee_amount;
    const pickup = b.pickup_note ? String(b.pickup_note).trim().slice(0, 1000) : null;
    const booking = (await client.query(
      `INSERT INTO procurement.transport_booking
         (group_buy_id, offer_id, seller_org_id, carrier_org_id, total_price, pickup_note, quantity, platform_fee_percent, platform_fee_amount)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING booking_id, status, total_price, quantity, platform_fee_percent, platform_fee_amount, requested_at`,
      [req.params.id, offerId, me, offer.carrier_org_id, total, pickup, thisQty, feeR.fee_percent, fee],
    )).rows[0];
    for (const n of chosen) {
      // eslint-disable-next-line no-await-in-loop
      await client.query(
        'UPDATE procurement.group_buy_delivery_note SET booking_id = $2, transport_price = $3, transport_note = NULL WHERE delivery_note_id = $1',
        [n.delivery_note_id, booking.booking_id, prices.get(n.participant_id) || null],
      );
    }
    await logAccess(client, 'write', 'procurement.transport_booking', booking.booking_id);
    return booking;
  });
  res.status(201).json(out);
}));

router.post('/transport-bookings/:id/cancel', wrap(async (req, res) => {
  needUuid(req.params.id, 'transport_booking_not_found');
  const me = req.subject.subjectId;
  await db(req, async (client) => {
    const bk = (await client.query(
      `UPDATE procurement.transport_booking SET status = 'cancelled', updated_at = now()
        WHERE booking_id = $1 AND seller_org_id = $2 AND status IN ('requested', 'accepted') RETURNING booking_id`,
      [req.params.id, me],
    )).rows[0];
    if (!bk) fail(409, 'transport_booking_not_cancellable');
    // เที่ยวรถที่ผู้ขนส่งวางแผนไว้ (ยังไม่ออกเดินทาง) ยกเลิกตาม
    await client.query(
      `UPDATE procurement.shipment_stop SET status = 'cancelled'
        WHERE trip_id IN (SELECT trip_id FROM procurement.shipment_trip WHERE booking_id = $1 AND status IN ('planned', 'loading'))`,
      [bk.booking_id],
    ).catch((e) => { if (e.code !== '42P01') throw e; });
    await client.query(
      `UPDATE procurement.shipment_trip SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'ผู้ขายยกเลิกการเรียกใช้', updated_at = now()
        WHERE booking_id = $1 AND status IN ('planned', 'loading')`, [bk.booking_id],
    ).catch((e) => { if (e.code !== '42P01') throw e; });
    // ใบส่งสินค้ากลับมาเรียกใช้ผู้ขนส่ง/ส่งเองได้ใหม่
    await client.query('UPDATE procurement.group_buy_delivery_note SET booking_id = NULL WHERE booking_id = $1', [bk.booking_id]);
    await logAccess(client, 'write', 'procurement.transport_booking', bk.booking_id);
  });
  res.json({ status: 'cancelled' });
}));

const CARRIER_NEXT = { requested: ['accepted', 'declined'], accepted: ['in_transit'], in_transit: ['delivered'] };

router.get('/transport/bookings', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    await requireCarrier(client, me, { provider: true });
    const bookings = (await client.query(
      `SELECT b.booking_id, b.group_buy_id, b.status, b.total_price, b.pickup_note, b.status_note, b.requested_at, b.updated_at,
              b.quantity, b.platform_fee_percent, b.platform_fee_amount,
              (b.total_price - COALESCE(b.platform_fee_amount, 0)) AS carrier_net_amount,
              b.paid_at, b.payment_method, to_char(b.paid_on, 'YYYY-MM-DD') AS paid_on, b.payment_ref,
              tf.charge_id AS fee_charge_id, tf.status AS fee_status, tf.settled_via AS fee_settled_via,
              s.org_name AS seller_name, gb.product_description, gb.target_unit, o.origin_province
         FROM procurement.transport_booking b
         JOIN identity.organization s ON s.org_id = b.seller_org_id
         JOIN procurement.group_buy gb ON gb.group_buy_id = b.group_buy_id
         JOIN procurement.transport_offer o ON o.offer_id = b.offer_id
         LEFT JOIN procurement.transport_fee_charge tf ON tf.booking_id = b.booking_id
        WHERE b.carrier_org_id = $1
        ORDER BY b.requested_at DESC LIMIT 200`, [me],
    )).rows;
    for (const bk of bookings) {
      // ปลายทางพร้อมผู้ติดต่อ — ผู้ขนส่งต้องใช้ติดต่อส่งของ
      // eslint-disable-next-line no-await-in-loop
      bk.stops = (await client.query(
        `SELECT dn.delivery_note_no, o.org_name AS buyer_name, dn.delivery_address, dn.delivery_province,
                dn.contact_name, dn.contact_phone, dn.quantity, dn.quantity_unit, dn.transport_price, dn.status,
                dn.receiving_snapshot, dn.delivery_note_id,
                COALESCE((SELECT SUM(s.quantity) FROM procurement.shipment_stop s
                           WHERE s.delivery_note_id = dn.delivery_note_id AND s.status NOT IN ('cancelled', 'failed')), 0) AS planned_qty
           FROM procurement.group_buy_delivery_note dn JOIN identity.organization o ON o.org_id = dn.buyer_org_id
          WHERE dn.booking_id = $1 ORDER BY dn.quantity DESC`, [bk.booking_id],
      )).rows;
    }
    // แผนเที่ยวรถ (grant_group_buy_shipment.sql)
    const trips = await loadTripsByBooking(client, bookings.map((bk) => bk.booking_id));
    bookings.forEach((bk) => { bk.trips = trips.get(bk.booking_id) || []; });
    return bookings;
  });
  res.json(out);
}));

router.post('/transport/bookings/:id/status', wrap(async (req, res) => {
  needUuid(req.params.id, 'transport_booking_not_found');
  const me = req.subject.subjectId;
  const next = String((req.body && req.body.status) || '');
  const note = req.body && req.body.note ? String(req.body.note).trim().slice(0, 1000) : null;
  const out = await db(req, async (client) => {
    await requireCarrier(client, me, { provider: true });
    const bk = (await client.query(
      'SELECT booking_id, status FROM procurement.transport_booking WHERE booking_id = $1 AND carrier_org_id = $2 FOR UPDATE',
      [req.params.id, me],
    )).rows[0];
    if (!bk) fail(404, 'transport_booking_not_found');
    if (!(CARRIER_NEXT[bk.status] || []).includes(next)) fail(409, 'invalid_status_transition', { current_status: bk.status });
    // มีแผนเที่ยวรถแล้ว → ออกเดินทาง/ส่งถึง บันทึกที่เที่ยวรถแต่ละเที่ยว (งานขนส่งเปลี่ยนสถานะตามเอง)
    if (['in_transit', 'delivered'].includes(next)) {
      const hasTrips = (await client.query(
        `SELECT 1 FROM procurement.shipment_trip WHERE booking_id = $1 AND status <> 'cancelled' LIMIT 1`, [bk.booking_id],
      )).rows.length > 0;
      if (hasTrips) fail(409, 'booking_managed_by_trips');
    }
    await client.query(
      'UPDATE procurement.transport_booking SET status = $2, status_note = COALESCE($3, status_note), updated_at = now() WHERE booking_id = $1',
      [bk.booking_id, next, note],
    );
    if (next === 'declined') {
      await client.query('UPDATE procurement.group_buy_delivery_note SET booking_id = NULL WHERE booking_id = $1', [bk.booking_id]);
    }
    // ออกเดินทาง = ผู้ขายส่งของออกแล้ว (ใบส่งสินค้า → dispatched)
    if (next === 'in_transit') {
      await client.query(
        `UPDATE procurement.group_buy_delivery_note SET status = 'dispatched', dispatched_at = now()
          WHERE booking_id = $1 AND status = 'issued'`, [bk.booking_id],
      );
    }
    await logAccess(client, 'write', 'procurement.transport_booking', bk.booking_id);
    return { status: next };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ใบส่งสินค้า

router.get('/delivery-notes/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const rows = await db(req, async (client) => {
    const list = (await client.query(
    `SELECT dn.delivery_note_id, dn.delivery_note_no, dn.group_buy_id, dn.product_description, dn.quantity, dn.quantity_unit,
            dn.unit_price, dn.amount, dn.delivery_address, dn.delivery_province, dn.contact_name, dn.contact_phone,
            dn.status, dn.issued_at, dn.dispatched_at, dn.delivered_at, dn.transport_price, dn.transport_note,
            dn.pricing_mode, dn.transport_unit_charge, dn.transport_charge,
            dn.dispatch_vehicle_plate, dn.dispatch_driver_name, dn.dispatch_driver_phone, dn.dispatch_eta,
            bk.offer_id AS booking_offer_id, bk.platform_fee_percent,
            COALESCE(aws.committed_offer_id, CASE WHEN aws.seller_org_id IS NULL THEN gbx.committed_offer_id END) AS committed_offer_id,
            gbx.transport_min_share_percent,
            cc.org_name AS committed_carrier_name,
            EXISTS (SELECT 1 FROM procurement.transport_booking xb WHERE xb.group_buy_id = dn.group_buy_id
                     AND xb.offer_id = COALESCE(aws.committed_offer_id, CASE WHEN aws.seller_org_id IS NULL THEN gbx.committed_offer_id END)
                     AND xb.status = 'declined') AS commitment_void,
            po.po_number, po.po_id, b.name AS buyer_name, b.tax_id AS buyer_tax_id, s.org_name AS seller_name, s.tax_id AS seller_tax_id,
            bk.booking_id, bk.status AS booking_status, c.org_name AS carrier_name,
            bk.total_price AS booking_total_price, bk.paid_at AS booking_paid_at, bk.payment_method AS booking_payment_method,
            (dn.seller_org_id = $1) AS is_seller, (dn.buyer_org_id = $1) AS is_buyer,
            dn.receiving_snapshot, ps.spec_code, ps.version AS spec_version, ps.name AS spec_name,
            ps.parameters AS spec_parameters, ps.standard_reference AS spec_standard_reference,
            qs.status AS quality_status, qs.quality_class, qs.adjusted_amount AS quality_amount, qs.payable_quantity AS quality_quantity
       FROM procurement.group_buy_delivery_note dn
       LEFT JOIN procurement.quality_settlement qs ON qs.delivery_note_id = dn.delivery_note_id
       JOIN procurement.purchase_order po ON po.po_id = dn.po_id
       JOIN LATERAL (SELECT org_name AS name, tax_id FROM identity.organization WHERE org_id = dn.buyer_org_id) b ON true
       JOIN identity.organization s ON s.org_id = dn.seller_org_id
       LEFT JOIN procurement.transport_booking bk ON bk.booking_id = dn.booking_id
       LEFT JOIN identity.organization c ON c.org_id = bk.carrier_org_id
       JOIN procurement.group_buy gbx ON gbx.group_buy_id = dn.group_buy_id
       LEFT JOIN procurement.group_buy_award_seller aws ON aws.group_buy_id = dn.group_buy_id AND aws.seller_org_id = dn.seller_org_id
       LEFT JOIN procurement.transport_offer co
              ON co.offer_id = COALESCE(aws.committed_offer_id, CASE WHEN aws.seller_org_id IS NULL THEN gbx.committed_offer_id END)
       LEFT JOIN identity.organization cc ON cc.org_id = co.carrier_org_id
       LEFT JOIN procurement.product_spec ps ON ps.spec_id = gbx.spec_id
      WHERE dn.seller_org_id = $1 OR dn.buyer_org_id = $1
      ORDER BY dn.issued_at DESC, dn.quantity DESC
      LIMIT 500`, [me],
    )).rows;
    // การจัดส่งตามแผนเที่ยวรถของผู้ขนส่ง (สถานะ เวลาถึงโดยประมาณ ทะเบียนรถ คนขับ) — grant_group_buy_shipment.sql
    const ships = await loadShipmentsByNote(client, list.map((n) => n.delivery_note_id));
    list.forEach((n) => { n.shipments = ships.get(n.delivery_note_id) || []; });
    return list;
  });
  res.json(rows);
}));

/**
 * POST /procurement/delivery-notes/:id/dispatch { transport_note?, vehicle_plate?, driver_name?, driver_phone?, eta? }
 * — ผู้ขายส่งของออกเอง
 * (รถเที่ยวเปล่า/รถของตนเอง) สำหรับใบที่ไม่ได้เรียกใช้ผู้ขนส่งผ่านระบบ — ทำได้เมื่อเรียกใช้ผู้ขนส่ง
 * ที่ตกลงไว้ครบ 80% ของปริมาณแล้ว (หรือไม่มีผู้ขนส่งที่ตกลงไว้ / ผู้ขนส่งปฏิเสธงาน)
 */
router.post('/delivery-notes/:id/dispatch', wrap(async (req, res) => {
  needUuid(req.params.id, 'delivery_note_not_found');
  const me = req.subject.subjectId;
  const b = req.body || {};
  const note = b.transport_note ? String(b.transport_note).trim().slice(0, 500) : null;
  // รถ/คนขับ/เวลาถึงโดยประมาณ (grant_group_buy_shipment.sql) — ผู้ซื้อเห็นในใบส่งสินค้าเพื่อเตรียมรับของ
  const plate = b.vehicle_plate ? String(b.vehicle_plate).trim() : null;
  const driverName = b.driver_name ? String(b.driver_name).trim() : null;
  const driverPhone = b.driver_phone ? String(b.driver_phone).replace(/[\s-]/g, '') : null;
  const eta = b.eta ? new Date(b.eta) : null;
  if (plate && plate.length > 40) fail(400, 'invalid_vehicle_plate');
  if (driverName && driverName.length > 120) fail(400, 'invalid_driver_name');
  if (driverPhone && !/^\+?\d{9,12}$/.test(driverPhone)) fail(400, 'invalid_driver_phone');
  if (eta && (Number.isNaN(eta.getTime()) || eta.getTime() > Date.now() + 30 * 864e5)) fail(400, 'invalid_eta');
  await db(req, async (client) => {
    const dn = (await client.query(
      `SELECT dn.delivery_note_id, dn.group_buy_id, dn.status, (bk.booking_id IS NOT NULL AND bk.status = ANY($3)) AS booked
         FROM procurement.group_buy_delivery_note dn
         LEFT JOIN procurement.transport_booking bk ON bk.booking_id = dn.booking_id
        WHERE dn.delivery_note_id = $1 AND dn.seller_org_id = $2`, [req.params.id, me, ACTIVE_BOOKING],
    )).rows[0];
    if (!dn) fail(404, 'delivery_note_not_found');
    if (dn.status !== 'issued') fail(409, 'delivery_note_not_dispatchable');
    if (dn.booked) fail(409, 'delivery_note_booked_with_carrier');
    const cs = await commitmentState(client, dn.group_buy_id, me);
    if (cs.active && cs.committedQty + 1e-9 < cs.minQty) {
      fail(409, 'transport_commitment_not_met', { required_qty: cs.minQty, committed_qty: cs.committedQty, total_qty: cs.totalQty });
    }
    await client.query(
      `UPDATE procurement.group_buy_delivery_note SET status = 'dispatched', dispatched_at = now(), transport_note = $2,
              dispatch_vehicle_plate = $3, dispatch_driver_name = $4, dispatch_driver_phone = $5, dispatch_eta = $6
        WHERE delivery_note_id = $1`, [dn.delivery_note_id, note, plate, driverName, driverPhone, eta ? eta.toISOString() : null],
    );
    await logAccess(client, 'write', 'procurement.group_buy_delivery_note', dn.delivery_note_id);
  });
  res.json({ status: 'dispatched' });
}));

// ---------------------------------------------------------------- ผลประมูล: ใบแจ้งต้นทุน อนุมัติรายผู้ซื้อ ยืนยันกลุ่ม
// (backend/db/grant_group_buy_approval.sql) ปิดประมูลแล้ว → ผู้ซื้อแต่ละรายอนุมัติต้นทุนของตน →
// ผู้ขายยืนยันกรณีปริมาณลดลง → สหกรณ์หัวขบวนยืนยันแผนกลุ่ม → ออกสัญญา/PO/ใบส่งสินค้า

const AWARD_SELECT = `
  SELECT aw.group_buy_id, aw.status, aw.approval_deadline, aw.seller_decision, aw.seller_decided_at, aw.seller_note,
         aw.confirmed_at, aw.cancelled_reason, aw.created_at, aw.seller_org_id,
         s.org_name AS seller_name, gb.product_description, gb.target_unit, gb.lead_org_id, lo.org_name AS lead_org_name, gb.pricing_mode,
         aw.strategy, aw.plan,
         b.bid_price AS average_delivered_price, co.org_name AS committed_carrier_name
    FROM procurement.group_buy_award aw
    JOIN procurement.group_buy gb ON gb.group_buy_id = aw.group_buy_id
    LEFT JOIN identity.organization s ON s.org_id = aw.seller_org_id
    LEFT JOIN identity.organization lo ON lo.org_id = gb.lead_org_id
    LEFT JOIN procurement.auction_bid b ON b.bid_id = aw.winning_bid_id
    LEFT JOIN procurement.transport_offer t ON t.offer_id = aw.committed_offer_id
    LEFT JOIN identity.organization co ON co.org_id = t.carrier_org_id`;

async function loadAward(client, groupBuyId, me) {
  await settleExpiredGroupBuyAuctions(client, [groupBuyId]);
  await client.query('SELECT procurement.refresh_group_buy_award($1)', [groupBuyId]);
  const aw = (await client.query(`${AWARD_SELECT} WHERE aw.group_buy_id = $1`, [groupBuyId])).rows[0];
  if (!aw) fail(404, 'award_not_found');
  const lines = (await client.query(
    `SELECT al.participant_id, al.buyer_org_id, o.org_name AS buyer_name, al.quantity, al.quantity_unit,
            al.delivered_unit_price, al.amount, al.decision, al.decided_at, al.decision_note,
            al.product_unit_price, al.transport_unit_price, al.transport_amount,
            p.delivery_address, p.delivery_province,
            al.line_id, al.seller_org_id AS line_seller_org_id, so.org_name AS line_seller_name, al.warehouse_name, al.warehouse_province, al.split
       FROM procurement.group_buy_award_line al
       JOIN identity.organization o ON o.org_id = al.buyer_org_id
       LEFT JOIN identity.organization so ON so.org_id = al.seller_org_id
       JOIN procurement.group_buy_participant p ON p.participant_id = al.participant_id
      WHERE al.group_buy_id = $1 ORDER BY al.quantity DESC`, [groupBuyId],
  )).rows;
  const multi = aw.strategy === 'multi';
  // ผู้ขายหลายราย: ผู้ขายแต่ละรายเห็นเฉพาะส่วนของตน · หัวขบวนเห็นทั้งแผน (grant_group_buy_multi_seller.sql)
  const sellerRows = multi ? (await client.query(
    `SELECT s.seller_org_id, o.org_name AS seller_name, s.allocated_qty, s.allocated_amount, s.approved_qty, s.status,
            s.decided_at, s.note, c.org_name AS committed_carrier_name
       FROM procurement.group_buy_award_seller s JOIN identity.organization o ON o.org_id = s.seller_org_id
       LEFT JOIN procurement.transport_offer t ON t.offer_id = s.committed_offer_id
       LEFT JOIN identity.organization c ON c.org_id = t.carrier_org_id
      WHERE s.group_buy_id = $1 ORDER BY s.allocated_qty DESC`, [groupBuyId],
  )).rows : [];
  const mySeller = sellerRows.find((s) => s.seller_org_id === me) || null;
  const isSeller = multi ? !!mySeller : aw.seller_org_id === me;
  const isLead = aw.lead_org_id === me;
  const myLines = lines.filter((l) => l.buyer_org_id === me);
  const mine = myLines[0] || null;
  if (!isSeller && !isLead && !mine) fail(404, 'award_not_found');
  const summary = {
    buyers: lines.length,
    approved: lines.filter((l) => l.decision === 'approved').length,
    pending: lines.filter((l) => l.decision === 'pending').length,
    declined: lines.filter((l) => ['declined', 'expired'].includes(l.decision)).length,
    total_quantity: lines.reduce((t, l) => t + Number(l.quantity), 0),
    approved_quantity: lines.filter((l) => l.decision === 'approved').reduce((t, l) => t + Number(l.quantity), 0),
  };
  // ค่าธรรมเนียมการขายเห็นเฉพาะผู้ขาย (ผู้ซื้อ/หัวขบวนไม่เห็น)
  const fee = isSeller ? (await client.query(
    'SELECT seller_fee_percent FROM procurement.group_buy WHERE group_buy_id = $1', [groupBuyId],
  )).rows[0].seller_fee_percent : null;
  let sellerFairness = null;
  try {
    // eslint-disable-next-line global-require
    sellerFairness = (await require('../lib/groupBuyDispute').fairness(client, [aw.seller_org_id]))[aw.seller_org_id].seller;
  } catch (e) { sellerFairness = null; }
  if (multi) {
    const plan = aw.plan || {};
    // ผู้ซื้อเห็นราคาเฉลี่ยของรอบ (ความโปร่งใส) · หัวขบวนเห็นแผนเทียบทางเลือก (ไม่มีราคาฐานรายสหกรณ์) · ผู้ขายไม่เห็นแผนของผู้อื่น
    const publicPlan = { avg_landed_price: plan.avg_landed_price, avg_product_price: plan.avg_product_price, sellers_count: plan.sellers_count };
    let visibleLines = myLines;
    if (isLead) visibleLines = lines;
    else if (isSeller) visibleLines = [...lines.filter((l) => l.line_seller_org_id === me), ...myLines.filter((l) => l.line_seller_org_id !== me)];
    let fairMap = {};
    try {
      // eslint-disable-next-line global-require
      fairMap = await require('../lib/groupBuyDispute').fairness(client, sellerRows.map((s) => s.seller_org_id));
    } catch (e) { fairMap = {}; }
    return {
      ...aw, plan: isLead ? plan : (isSeller ? null : publicPlan), public_plan: publicPlan,
      seller_name: isSeller ? mySeller.seller_name : null,
      is_seller: isSeller, is_lead: isLead, summary,
      sellers: (isLead ? sellerRows : (mySeller ? [mySeller] : sellerRows.filter((s) => myLines.some((l) => l.line_seller_org_id === s.seller_org_id))))
        .map((s) => ({ ...s, fairness: fairMap[s.seller_org_id] ? fairMap[s.seller_org_id].seller : null })),
      my_seller: mySeller,
      ...(isSeller ? { seller_fee_percent: fee === null ? null : Number(fee) } : {}),
      lines: visibleLines,
      my_line: mine,
      my_lines: myLines,
    };
  }
  return {
    ...aw, is_seller: isSeller, is_lead: isLead, summary, seller_fairness: sellerFairness,
    ...(isSeller ? { seller_fee_percent: fee === null ? null : Number(fee) } : {}),
    // ผู้ซื้อทั่วไปเห็นเฉพาะต้นทุนของตน · หัวขบวนและผู้ขายเห็นทุกราย
    lines: isSeller || isLead ? lines : [mine],
    my_line: mine,
    my_lines: myLines,
  };
}

router.get('/group-buys/:id/award', wrap(async (req, res) => {
  needUuid(req.params.id, 'award_not_found');
  res.json(await db(req, (client) => loadAward(client, req.params.id, req.subject.subjectId)));
}));

router.post('/group-buys/:id/award/decision', wrap(async (req, res) => {
  needUuid(req.params.id, 'award_not_found');
  const me = req.subject.subjectId;
  const decision = String((req.body && req.body.decision) || '');
  if (!['approve', 'decline'].includes(decision)) fail(400, 'invalid_decision');
  const note = req.body && req.body.note ? String(req.body.note).trim().slice(0, 1000) : null;
  if (decision === 'decline' && !note) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    await client.query('SELECT procurement.refresh_group_buy_award($1)', [req.params.id]);
    const aw = (await client.query('SELECT status FROM procurement.group_buy_award WHERE group_buy_id = $1', [req.params.id])).rows[0];
    if (!aw) fail(404, 'award_not_found');
    if (aw.status !== 'pending_approval') fail(409, 'approval_closed', { current_status: aw.status });
    const upd = await client.query(
      `UPDATE procurement.group_buy_award_line SET decision = $3, decided_at = now(), decision_note = $4
        WHERE group_buy_id = $1 AND buyer_org_id = $2 AND decision = 'pending' RETURNING participant_id`,
      [req.params.id, me, decision === 'approve' ? 'approved' : 'declined', note],
    );
    if (!upd.rowCount) {
      const has = (await client.query('SELECT decision FROM procurement.group_buy_award_line WHERE group_buy_id = $1 AND buyer_org_id = $2', [req.params.id, me])).rows[0];
      if (!has) fail(404, 'award_not_found');
      fail(409, 'already_decided', { decision: has.decision });
    }
    await logAccess(client, 'write', 'procurement.group_buy_award_line', upd.rows[0].participant_id);
    return loadAward(client, req.params.id, me);
  });
  res.json(out);
}));

async function businessCall(client, sql, params, code) {
  try {
    return (await client.query(sql, params)).rows[0];
  } catch (e) {
    if (e.code === 'P0001') fail(409, code, { detail: e.message });
    throw e;
  }
}

router.post('/group-buys/:id/award/seller-decision', wrap(async (req, res) => {
  needUuid(req.params.id, 'award_not_found');
  const me = req.subject.subjectId;
  const accept = req.body && req.body.accept === true;
  const note = req.body && req.body.note ? String(req.body.note).trim().slice(0, 1000) : null;
  const out = await db(req, async (client) => {
    await businessCall(client, 'SELECT procurement.seller_decide_group_buy_award($1, $2, $3, $4) AS status',
      [req.params.id, me, accept, note], 'cannot_decide_award');
    await logAccess(client, 'write', 'procurement.group_buy_award', req.params.id);
    return loadAward(client, req.params.id, me);
  });
  res.json(out);
}));

router.post('/group-buys/:id/award/confirm', wrap(async (req, res) => {
  needUuid(req.params.id, 'award_not_found');
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const r = await businessCall(client, 'SELECT procurement.confirm_group_buy_award($1, $2) AS n',
      [req.params.id, me], 'cannot_confirm_award');
    await logAccess(client, 'write', 'procurement.group_buy_award', req.params.id);
    return { delivery_notes: r.n, award: await loadAward(client, req.params.id, me) };
  });
  res.json(out);
}));

/** GET /procurement/group-buy-awards/mine — ผู้ขาย: ผลประมูลรวมออเดอร์ที่ตนชนะ (ล่าสุดก่อน) */
router.get('/group-buy-awards/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    // รอบที่ตนเสนอราคาไว้และหมดเวลาแล้ว → ปิด/ตัดสินก่อน เพื่อให้ผู้ชนะเห็นผลทันที
    const bidRounds = (await client.query(
      `SELECT DISTINCT gb.group_buy_id FROM procurement.auction_bid b
         JOIN procurement.auction a ON a.auction_id = b.auction_id
         JOIN procurement.group_buy gb ON gb.converted_rfq_id = a.rfq_id
        WHERE b.bidder_org_id = $1 AND a.status = 'open' AND a.closes_at <= now()
        UNION
       SELECT DISTINCT so.group_buy_id FROM procurement.group_buy_supply_offer so
         JOIN procurement.auction a ON a.auction_id = so.auction_id
        WHERE so.seller_org_id = $1 AND a.status = 'open' AND a.closes_at <= now()`, [me],
    )).rows.map((r) => r.group_buy_id);
    await settleExpiredGroupBuyAuctions(client, bidRounds);
    const ids = (await client.query(
      `SELECT aw.group_buy_id FROM procurement.group_buy_award aw
        WHERE aw.seller_org_id = $1
           OR EXISTS (SELECT 1 FROM procurement.group_buy_award_seller s WHERE s.group_buy_id = aw.group_buy_id AND s.seller_org_id = $1)
        ORDER BY aw.created_at DESC LIMIT 50`, [me],
    )).rows;
    const list = [];
    for (const { group_buy_id: id } of ids) {
      // eslint-disable-next-line no-await-in-loop
      list.push(await loadAward(client, id, me));
    }
    return list;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ค่าธรรมเนียมการขาย (ผู้ขาย)

const FEE_COLS = `c.charge_id, c.charge_no, c.group_buy_id, gb.product_description, inv.invoice_no, c.base_amount, c.settled_via,
  c.fee_percent, c.fee_amount, c.status, to_char(c.due_date, 'YYYY-MM-DD') AS due_date, to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on,
  c.bank_ref, c.evidence_url, c.report_note, c.reported_at, c.decided_at, c.decision_note, c.created_at`;

router.get('/seller-fees/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const charges = (await client.query(
      `SELECT ${FEE_COLS} FROM procurement.seller_fee_charge c
         JOIN procurement.group_buy gb ON gb.group_buy_id = c.group_buy_id
         JOIN procurement.invoice inv ON inv.invoice_id = c.invoice_id
        WHERE c.seller_org_id = $1
        ORDER BY CASE c.status WHEN 'due' THEN 0 WHEN 'reported' THEN 1 ELSE 2 END, c.due_date, c.created_at DESC
        LIMIT 200`, [me],
    )).rows;
    const cfg = (await client.query('SELECT payment_instructions, due_days FROM procurement.seller_fee_config WHERE id')).rows[0] || {};
    const outstanding = charges.filter((c) => ['due', 'reported'].includes(c.status)).reduce((t, c) => t + Number(c.fee_amount), 0);
    return { charges, payment_instructions: cfg.payment_instructions || null, due_days: cfg.due_days || 15, outstanding: Math.round(outstanding * 100) / 100 };
  });
  res.json(out);
}));

router.post('/seller-fees/:id/report', wrap(async (req, res) => {
  needUuid(req.params.id, 'charge_not_found');
  const me = req.subject.subjectId;
  const b = req.body || {};
  const bankRef = String(b.bank_ref || '').trim();
  const paidOn = String(b.paid_on || '').trim();
  const url = b.evidence_url ? String(b.evidence_url).trim() : null;
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  if (bankRef.length < 2 || bankRef.length > 120) fail(400, 'invalid_bank_ref');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) fail(400, 'invalid_paid_on');
  if (url && !/^https:\/\//i.test(url)) fail(400, 'invalid_evidence_url');
  const out = await db(req, async (client) => {
    const c = (await client.query(
      'SELECT seller_org_id, status FROM procurement.seller_fee_charge WHERE charge_id = $1 FOR UPDATE', [req.params.id],
    )).rows[0];
    if (!c || c.seller_org_id !== me) fail(404, 'charge_not_found');
    if (c.status !== 'due') fail(409, 'charge_not_due', { current_status: c.status });
    const r = (await client.query(
      `UPDATE procurement.seller_fee_charge
          SET status = 'reported', paid_on = $2, bank_ref = $3, evidence_url = $4, report_note = $5, reported_at = now(),
              decision_note = NULL
        WHERE charge_id = $1 RETURNING charge_id, charge_no, status`, [req.params.id, paidOn, bankRef, url, note],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.seller_fee_charge', req.params.id);
    return r;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ค่าขนส่ง + ค่าธรรมเนียมขนส่ง (grant_platform_fee_auto.sql)

/**
 * POST /procurement/transport/bookings/:id/pay — ผู้ขายชำระค่าขนส่งของงานที่ส่งถึงแล้ว
 *   { method: 'ledger' } → โอนผ่านบัญชี AgroLink: ผู้ขนส่งได้เต็มจำนวน แล้วระบบหักค่าธรรมเนียมขนส่งจากผู้ขนส่งอัตโนมัติ
 *   { method: 'offline', paid_on, bank_ref } → บันทึกว่าโอนนอกระบบแล้ว (ผู้ขนส่งแจ้งโอนค่าธรรมเนียมเอง)
 */
const PAY_ERRORS = {
  transport_booking_not_found: [404, 'transport_booking_not_found'],
  booking_not_delivered: [409, 'booking_not_delivered'],
  booking_already_paid: [409, 'booking_already_paid'],
  settlement_account_missing: [409, 'settlement_account_missing'],
};
router.post('/transport/bookings/:id/pay', wrap(async (req, res) => {
  needUuid(req.params.id, 'transport_booking_not_found');
  const me = req.subject.subjectId;
  const b = req.body || {};
  const method = String(b.method || '');
  if (!['ledger', 'offline'].includes(method)) fail(400, 'invalid_payment_method', { valid: ['ledger', 'offline'] });
  if (method === 'ledger') {
    try {
      const out = await db(req, async (client) => {
        const r = (await client.query('SELECT procurement.pay_transport_booking($1, $2) AS r', [req.params.id, me])).rows[0].r;
        await logAccess(client, 'write', 'procurement.transport_booking', req.params.id);
        return r;
      });
      return res.json(out);
    } catch (err) {
      const msg = String(err.message || '');
      const hit = Object.keys(PAY_ERRORS).find((k) => msg.includes(k));
      if (hit) fail(...PAY_ERRORS[hit]);
      if (/ยอดคงเหลือไม่เพียงพอ/.test(msg)) fail(409, 'insufficient_balance');
      throw err;
    }
  }
  const ref = String(b.bank_ref || '').trim();
  const paidOn = String(b.paid_on || '').trim();
  if (ref.length < 2 || ref.length > 120) fail(400, 'invalid_bank_ref');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) fail(400, 'invalid_paid_on');
  const out = await db(req, async (client) => {
    const bk = (await client.query(
      'SELECT booking_id, status, paid_at FROM procurement.transport_booking WHERE booking_id = $1 AND seller_org_id = $2 FOR UPDATE',
      [req.params.id, me],
    )).rows[0];
    if (!bk) fail(404, 'transport_booking_not_found');
    if (!['accepted', 'in_transit', 'delivered'].includes(bk.status)) fail(409, 'booking_not_payable', { current_status: bk.status });
    if (bk.paid_at) fail(409, 'booking_already_paid');
    const r = (await client.query(
      `UPDATE procurement.transport_booking
          SET paid_at = now(), payment_method = 'offline', payment_ref = $2, paid_on = $3, updated_at = now()
        WHERE booking_id = $1 RETURNING booking_id, payment_method, payment_ref, to_char(paid_on, 'YYYY-MM-DD') AS paid_on`,
      [bk.booking_id, ref, paidOn],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.transport_booking', bk.booking_id);
    return r;
  });
  return res.json(out);
}));

const TFEE_COLS = `c.charge_id, c.charge_no, c.booking_id, c.group_buy_id, c.job_id, j.job_no,
  COALESCE(gb.product_description, 'งานเรียกรถ ' || j.job_no || ' · ' || j.cargo_desc) AS product_description, COALESCE(s.org_name, ro.org_name, rf.full_name) AS seller_name,
  c.base_amount, c.fee_percent, c.fee_amount, c.status, c.settled_via, to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
  to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on, c.bank_ref, c.evidence_url, c.report_note, c.reported_at, c.decided_at,
  c.decision_note, c.created_at, bk.payment_method AS booking_payment_method, bk.paid_at AS booking_paid_at`;

/** GET /procurement/transport-fees/mine — ผู้ขนส่ง: ค่าธรรมเนียมขนส่งที่ต้องจ่าย AgroLink */
router.get('/transport-fees/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const charges = (await client.query(
      `SELECT ${TFEE_COLS} FROM procurement.transport_fee_charge c
         LEFT JOIN procurement.group_buy gb ON gb.group_buy_id = c.group_buy_id
         LEFT JOIN procurement.transport_booking bk ON bk.booking_id = c.booking_id
         LEFT JOIN identity.organization s ON s.org_id = bk.seller_org_id
         LEFT JOIN procurement.transport_job j ON j.job_id = c.job_id
         LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id
         LEFT JOIN identity.farmer rf ON rf.farmer_id = j.requester_farmer_id
        WHERE c.carrier_org_id = $1
        ORDER BY CASE c.status WHEN 'due' THEN 0 WHEN 'reported' THEN 1 ELSE 2 END, c.due_date, c.created_at DESC
        LIMIT 200`, [me],
    )).rows;
    const cfg = (await client.query('SELECT payment_instructions, due_days FROM procurement.seller_fee_config WHERE id')).rows[0] || {};
    const outstanding = charges.filter((c) => ['due', 'reported'].includes(c.status)).reduce((t, c) => t + Number(c.fee_amount), 0);
    return { charges, payment_instructions: cfg.payment_instructions || null, due_days: cfg.due_days || 15, outstanding: Math.round(outstanding * 100) / 100 };
  });
  res.json(out);
}));

/** POST /procurement/transport-fees/:id/report — ผู้ขนส่งแจ้งโอนค่าธรรมเนียม { paid_on, bank_ref, evidence_url?, note? } */
router.post('/transport-fees/:id/report', wrap(async (req, res) => {
  needUuid(req.params.id, 'charge_not_found');
  const me = req.subject.subjectId;
  const b = req.body || {};
  const bankRef = String(b.bank_ref || '').trim();
  const paidOn = String(b.paid_on || '').trim();
  const url = b.evidence_url ? String(b.evidence_url).trim() : null;
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  if (bankRef.length < 2 || bankRef.length > 120) fail(400, 'invalid_bank_ref');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) fail(400, 'invalid_paid_on');
  if (url && !/^https:\/\//i.test(url)) fail(400, 'invalid_evidence_url');
  const out = await db(req, async (client) => {
    const c = (await client.query(
      'SELECT carrier_org_id, status FROM procurement.transport_fee_charge WHERE charge_id = $1 FOR UPDATE', [req.params.id],
    )).rows[0];
    if (!c || c.carrier_org_id !== me) fail(404, 'charge_not_found');
    if (c.status !== 'due') fail(409, 'charge_not_due', { current_status: c.status });
    const r = (await client.query(
      `UPDATE procurement.transport_fee_charge
          SET status = 'reported', paid_on = $2, bank_ref = $3, evidence_url = $4, report_note = $5, reported_at = now(),
              decision_note = NULL
        WHERE charge_id = $1 RETURNING charge_id, charge_no, status`, [req.params.id, paidOn, bankRef, url, note],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.transport_fee_charge', req.params.id);
    return r;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ค่าสมาชิกผู้ขนส่ง รายคัน (grant_carrier_membership.sql)

const bkkToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const MEMBERSHIP_PAY_COLS = `p.payment_id, p.payment_no, p.plan, p.periods, p.amount, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.bank_ref,
  p.evidence_url, p.note, p.status, p.decided_at, p.decision_note, p.created_at,
  COALESCE((SELECT json_agg(json_build_object('carrier_vehicle_id', pv.carrier_vehicle_id, 'license_plate', pv.license_plate,
            'wheel_class', pv.wheel_class, 'truck_tier', pv.truck_tier, 'unit_fee', pv.unit_fee, 'amount', pv.amount, 'entry_amount', pv.entry_amount,
            'period_from', to_char(pv.period_from, 'YYYY-MM-DD'), 'period_to', to_char(pv.period_to, 'YYYY-MM-DD')) ORDER BY pv.license_plate)
       FROM procurement.carrier_membership_payment_vehicle pv WHERE pv.payment_id = p.payment_id), '[]') AS vehicles`;

async function membershipRates(client) {
  const rows = (await client.query('SELECT wheel_class, monthly_fee, yearly_fee, regular_monthly_fee, regular_yearly_fee, entry_fee, regular_entry_fee FROM procurement.carrier_membership_rate')).rows;
  // regular = อัตรารถประจำ (ไม่ได้ตั้ง = เท่ารถทั่วไป)
  return Object.fromEntries(rows.map((r) => [r.wheel_class, { monthly: Number(r.monthly_fee), yearly: Number(r.yearly_fee), entry: Number(r.entry_fee),
    regular: { monthly: Number(r.regular_monthly_fee ?? r.monthly_fee), yearly: Number(r.regular_yearly_fee ?? r.yearly_fee), entry: Number(r.regular_entry_fee ?? r.entry_fee) } }]));
}

/** GET /procurement/carrier-membership/mine — สถานะสมาชิก อัตรารายคัน รถแต่ละคัน (ชำระถึง) วิธีชำระ ประวัติแจ้งโอน */
router.get('/carrier-membership/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    await requireCarrier(client, me, { provider: true });
    const cfg = (await client.query(`SELECT required, grace_days, payment_instructions, entry_required, to_char(entry_from, 'YYYY-MM-DD') AS entry_from FROM procurement.carrier_membership_config WHERE id`)).rows[0];
    const org = (await client.query('SELECT waived, status, note FROM procurement.carrier_membership WHERE org_id = $1', [me])).rows[0] || null;
    const status = (await client.query('SELECT procurement.transport_member_status($1) AS s', [me])).rows[0].s;
    const fallback = (await client.query('SELECT payment_instructions FROM procurement.seller_fee_config WHERE id')).rows[0] || {};
    const vehicles = (await client.query(
      `SELECT v.carrier_vehicle_id, v.license_plate, v.plate_province, v.vehicle_type, v.wheel_class, logistics.truck_tier(v.carrier_vehicle_id) AS truck_tier,
              vm.plan, to_char(vm.paid_until, 'YYYY-MM-DD') AS paid_until, procurement.vehicle_membership_ok(v.carrier_vehicle_id) AS covered,
              procurement.vehicle_entry_due(v.carrier_vehicle_id)::float8 AS entry_due, to_char(vm.entry_paid_on, 'YYYY-MM-DD') AS entry_paid_on
         FROM logistics.carrier_vehicle v
         LEFT JOIN procurement.carrier_vehicle_membership vm ON vm.carrier_vehicle_id = v.carrier_vehicle_id
        WHERE v.org_id = $1 AND v.status = 'active' ORDER BY v.wheel_class NULLS LAST, v.license_plate`, [me],
    )).rows;
    const payments = (await client.query(
      `SELECT ${MEMBERSHIP_PAY_COLS} FROM procurement.carrier_membership_payment p WHERE p.org_id = $1 ORDER BY p.created_at DESC LIMIT 30`, [me],
    )).rows;
    return {
      required: cfg.required, entry_required: cfg.entry_required, entry_from: cfg.entry_from, grace_days: cfg.grace_days, rates: await membershipRates(client),
      payment_instructions: cfg.payment_instructions || fallback.payment_instructions || null,
      waived: !!(org && org.waived), suspended: !!(org && org.status === 'suspended'), suspend_note: org && org.status === 'suspended' ? org.note : null,
      is_member: status === 'member', vehicles, payments, today: bkkToday(),
    };
  });
  res.json(out);
}));

/**
 * POST /procurement/carrier-membership/payments
 *   { plan: monthly|yearly|entry, periods 1–12, vehicle_ids: [...], paid_on, bank_ref, evidence_url?, note? }
 * ยอด = Σ อัตรารายคันตามขนาดรถและแบบ (รถประจำ/รถทั่วไป) × จำนวนงวด + ค่าแรกเข้าของรถที่ยังไม่จ่าย (คำนวณที่ระบบ)
 * plan = entry: จ่ายเฉพาะค่าแรกเข้า (เปิดเก็บค่าแรกเข้าแต่ไม่เก็บรายเดือน หรือรถประเภทที่รายเดือนฟรี)
 */
router.post('/carrier-membership/payments', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const plan = String(b.plan || '');
  const periods = plan === 'entry' ? 1 : Number(b.periods);
  const ids = Array.isArray(b.vehicle_ids) ? [...new Set(b.vehicle_ids.map(String))] : [];
  const bankRef = String(b.bank_ref || '').trim();
  const paidOn = String(b.paid_on || '').trim();
  const url = b.evidence_url ? String(b.evidence_url).trim() : null;
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  if (!['monthly', 'yearly', 'entry'].includes(plan)) fail(400, 'invalid_plan', { valid: ['monthly', 'yearly', 'entry'] });
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) fail(400, 'invalid_periods', { min: 1, max: 12 });
  if (!ids.length || ids.length > 200 || ids.some((x) => !UUID_RE.test(x))) fail(400, 'vehicles_required');
  if (bankRef.length < 2 || bankRef.length > 120) fail(400, 'invalid_bank_ref');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > bkkToday()) fail(400, 'invalid_paid_on');
  if (url && !/^https:\/\//i.test(url)) fail(400, 'invalid_evidence_url');
  const out = await db(req, async (client) => {
    await requireCarrier(client, me, { provider: true });
    const vehicles = (await client.query(
      `SELECT carrier_vehicle_id, license_plate, wheel_class, logistics.truck_tier(carrier_vehicle_id) AS truck_tier, procurement.vehicle_entry_due(carrier_vehicle_id)::float8 AS entry FROM logistics.carrier_vehicle
        WHERE carrier_vehicle_id = ANY($1::uuid[]) AND org_id = $2 AND status = 'active'`, [ids, me],
    )).rows;
    if (vehicles.length !== ids.length) fail(404, 'vehicle_not_found');
    const noClass = vehicles.filter((v) => !v.wheel_class);
    if (noClass.length) fail(409, 'vehicle_class_required', { plates: noClass.map((v) => v.license_plate) });
    const rates = await membershipRates(client);
    const lines = vehicles.map((v) => { const r = rates[v.wheel_class] || {}; const unit = plan === 'entry' ? v.entry : (v.truck_tier === 'regular' ? r.regular || {} : r)[plan] || 0; return { ...v, unit, total: Math.round((plan === 'entry' ? v.entry : unit * periods + v.entry) * 100) / 100 }; });
    const free = lines.filter((l) => !(l.unit > 0));
    if (free.length && plan === 'entry') fail(409, 'entry_not_due', { plates: free.map((l) => l.license_plate) });
    if (free.length) fail(409, 'membership_fee_not_set', { plan, wheel_classes: [...new Set(free.map((l) => l.wheel_class))] });
    const amount = Math.round(lines.reduce((t, l) => t + l.total, 0) * 100) / 100;
    let row;
    // แจ้งโอน + รายการรถ ในธุรกรรมเดียว
    await client.query('BEGIN');
    try {
      row = (await client.query(
        `INSERT INTO procurement.carrier_membership_payment (payment_no, org_id, plan, periods, amount, paid_on, bank_ref, evidence_url, note)
         VALUES ('CM-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
                 $1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING payment_id`,
        [me, plan, periods, amount, paidOn, bankRef, url, note],
      )).rows[0];
      for (const l of lines) {
        // eslint-disable-next-line no-await-in-loop
        await client.query(
          `INSERT INTO procurement.carrier_membership_payment_vehicle (payment_id, carrier_vehicle_id, wheel_class, license_plate, unit_fee, amount, truck_tier, entry_amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [row.payment_id, l.carrier_vehicle_id, l.wheel_class, l.license_plate, l.unit, l.total, l.truck_tier, l.entry],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') fail(409, 'membership_payment_pending');
      throw err;
    }
    await logAccess(client, 'write', 'procurement.carrier_membership_payment', row.payment_id);
    return (await client.query(`SELECT ${MEMBERSHIP_PAY_COLS} FROM procurement.carrier_membership_payment p WHERE p.payment_id = $1`, [row.payment_id])).rows[0];
  });
  res.status(201).json(out);
}));

module.exports = router;
