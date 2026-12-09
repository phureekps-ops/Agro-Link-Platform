/**
 * ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (db/grant_market_open_approval.sql)
 *   rfq_auction    — POST /procurement/auctions ของสหกรณ์ = คำขอ · อนุมัติแล้วสร้าง procurement.auction เริ่มตอนอนุมัติ
 *   sourcing_round — POST /ricetrade/requirements ของสหกรณ์ = รอบสถานะ pending_approval · อนุมัติแล้วเปิดรับข้อเสนอ
 */
const CP = require('./coopPlan');

const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });

/** สหกรณ์ (บทบาท Cooperative ที่ยืนยันแล้ว) ต้องขออนุมัติทุกครั้ง · องค์กรอื่นเปิดได้ตามเดิม */
const needsApproval = (c, orgId) => CP.isCooperative(c, orgId);

async function requestRfqAuction(c, { orgId, rfqId, durationMinutes, bidVisibility }) {
  const pending = (await c.query(`SELECT request_id FROM procurement.market_open_request WHERE rfq_id = $1 AND status = 'pending'`, [rfqId])).rows[0];
  if (pending) throw httpErr(409, 'auction_request_pending');
  return (await c.query(
    `INSERT INTO procurement.market_open_request (kind, org_id, rfq_id, duration_minutes, bid_visibility)
     VALUES ('rfq_auction', $1, $2, $3, $4) RETURNING request_id, kind, status, duration_minutes, bid_visibility, created_at`,
    [orgId, rfqId, durationMinutes, bidVisibility],
  )).rows[0];
}

async function requestRound(c, { orgId, roundId, durationMinutes, requestedStartsAt }) {
  return (await c.query(
    `INSERT INTO procurement.market_open_request (kind, org_id, round_id, duration_minutes, requested_starts_at)
     VALUES ('sourcing_round', $1, $2, $3, $4) RETURNING request_id, kind, status, duration_minutes, created_at`,
    [orgId, roundId, durationMinutes, requestedStartsAt],
  )).rows[0];
}

/** ประเภทผู้ขายที่ทีมงานเห็นเป็นตัวเลือกแรกตามหมวดของประกาศ RFQ (other = ทุกองค์กร) */
const RFQ_SELLER_ROLES = {
  input_product: ['InputSupplier', 'FeedSupplier'],
  produce: ['Mill', 'Cooperative', 'RiceCollector'],
  processed_good: ['Mill', 'Cooperative', 'InputSupplier', 'FeedSupplier', 'AgriCommunityEnterprise'],
  machinery_service: ['MachineryService', 'DryingYardService', 'TractorService', 'DroneService', 'HarvesterService', 'TruckService'],
  logistics_transport: ['Logistics'],
  other: null,
};
const MAX_INVITES = 100;
const DAY = 864e5;

async function loadRequest(c, requestId, lock = false) {
  const q = (await c.query(`SELECT * FROM procurement.market_open_request WHERE request_id = $1${lock ? ' FOR UPDATE' : ''}`, [requestId])).rows[0];
  if (!q) throw httpErr(404, 'request_not_found');
  return q;
}
/** บทบาทผู้ขายที่เข้าร่วมได้ของคำขอนี้ (null = ทุกบทบาท) */
async function sellerRoles(c, q) {
  if (q.kind === 'sourcing_round') {
    return (await c.query('SELECT supplier_types FROM procurement.sourcing_round WHERE round_id = $1', [q.round_id])).rows[0].supplier_types || ['Mill'];
  }
  const cat = (await c.query('SELECT category FROM procurement.rfq WHERE rfq_id = $1', [q.rfq_id])).rows[0].category;
  return RFQ_SELLER_ROLES[cat] === undefined ? null : RFQ_SELLER_ROLES[cat];
}

/**
 * ผู้ขายที่ทีมงานเลือกเชิญได้ (ยืนยันตัวตนแล้ว · ไม่ใช่ผู้ขอ) · q = ค้นชื่อ · all = ไม่กรองตามบทบาท (เฉพาะ RFQ)
 * ความต้องการซื้อ: เรียงผู้ที่ประกาศสินค้านี้ก่อน + บอกว่ามีเอกสารกำกับ (ใบอนุญาต) หรือยังถ้าสินค้าต้องมี
 */
async function sellerCandidates(c, requestId, { q = '', all = false } = {}) {
  const r = await loadRequest(c, requestId);
  const roles = all && r.kind === 'rfq_auction' ? null : await sellerRoles(c, r);
  let invited = r.invited_org_ids || [];
  let commodityId = null;
  if (r.kind === 'sourcing_round') {
    const rd = (await c.query('SELECT commodity_id FROM procurement.sourcing_round WHERE round_id = $1', [r.round_id])).rows[0];
    commodityId = rd.commodity_id;
    if (!invited.length) invited = (await c.query('SELECT supplier_org_id FROM procurement.sourcing_round_invite WHERE round_id = $1', [r.round_id])).rows.map((x) => x.supplier_org_id);
  }
  const hasListing = commodityId && (await c.query("SELECT to_regclass('procurement.supply_listing') IS NOT NULL AS ok")).rows[0].ok;
  const hasDocs = (await c.query("SELECT to_regclass('procurement.supplier_compliance_doc') IS NOT NULL AS ok")).rows[0].ok;
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.region_code, array_agg(DISTINCT x.role_type) AS roles,
            ${hasListing ? `COALESCE((SELECT SUM(l.available_tons) FROM procurement.supply_listing l WHERE l.org_id = o.org_id AND l.status = 'active' AND l.commodity_id = $4::uuid), 0)` : '($4::uuid IS NULL AND false)::int'} AS listed_tons,
            ${hasDocs ? `EXISTS (SELECT 1 FROM procurement.supplier_compliance_doc d WHERE d.org_id = o.org_id AND d.kind = 'sales_license' AND d.status = 'verified')` : 'false'} AS has_license,
            o.org_id = ANY($5::uuid[]) AS invited
       FROM identity.organization o JOIN identity.organization_role x ON x.org_id = o.org_id AND x.status = 'Verified'
      WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND ($2::text[] IS NULL OR x.role_type = ANY($2::text[]))
        AND ($3 = '' OR o.org_name ILIKE '%' || $3 || '%')
      GROUP BY o.org_id, o.org_name, o.region_code
      ORDER BY (o.org_id = ANY($5::uuid[])) DESC, listed_tons DESC, o.org_name LIMIT 200`,
    [r.org_id, roles, String(q || '').slice(0, 80), commodityId, invited],
  )).rows;
  return { kind: r.kind, roles, invited_count: invited.length, sellers: rows.map((x) => ({ ...x, listed_tons: Number(x.listed_tons) })) };
}

/** ตรวจรายชื่อผู้ขายที่ทีมงานเลือก: ยืนยันแล้ว · ไม่ใช่ผู้ขอ · บทบาทตรงกับคำขอ (RFQ หมวด other/ทุกประเภท = องค์กรใดก็ได้) */
async function checkInvites(c, q, ids) {
  if (ids === null || ids === undefined) return null;
  if (!Array.isArray(ids)) throw httpErr(400, 'invalid_invite_org_ids');
  const list = [...new Set(ids.map(String))];
  if (!list.length || list.length > MAX_INVITES || !list.every((x) => /^[0-9a-f-]{36}$/i.test(x))) throw httpErr(400, 'invalid_invite_org_ids', { max: MAX_INVITES });
  if (list.includes(q.org_id)) throw httpErr(400, 'cannot_invite_requester');
  const roles = q.kind === 'sourcing_round' ? await sellerRoles(c, q) : null;
  const n = (await c.query(
    `SELECT count(DISTINCT o.org_id)::int AS n FROM identity.organization o JOIN identity.organization_role x ON x.org_id = o.org_id AND x.status = 'Verified'
      WHERE o.org_id = ANY($1::uuid[]) AND o.kyb_status = 'Verified' AND ($2::text[] IS NULL OR x.role_type = ANY($2::text[]))`, [list, roles],
  )).rows[0].n;
  if (n !== list.length) throw httpErr(400, 'invalid_invited_seller');
  return list;
}

/** เวลาเปิด/ปิดที่ทีมงานกำหนด (ว่าง = ตามที่สหกรณ์ขอ) · เริ่มย้อนหลังไม่ได้ (เผื่อ 2 นาที) · ไม่เกิน 90 วันข้างหน้า · เปิดอย่างน้อย 5 นาที ไม่เกิน 30 วัน */
function schedule(q, startsAtRaw, closesAtRaw) {
  const now = Date.now();
  let startsAt;
  if (startsAtRaw) {
    startsAt = new Date(startsAtRaw);
    if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() < now - 120e3 || startsAt.getTime() > now + 90 * DAY) throw httpErr(400, 'invalid_starts_at');
    if (startsAt.getTime() < now) startsAt = new Date(now);
  } else {
    startsAt = q.requested_starts_at && new Date(q.requested_starts_at).getTime() > now ? new Date(q.requested_starts_at) : new Date(now);
  }
  let closesAt;
  if (closesAtRaw) {
    closesAt = new Date(closesAtRaw);
    if (Number.isNaN(closesAt.getTime())) throw httpErr(400, 'invalid_closes_at');
  } else closesAt = new Date(startsAt.getTime() + q.duration_minutes * 60e3);
  const mins = (closesAt.getTime() - startsAt.getTime()) / 60e3;
  if (mins < 5 || mins > 43200) throw httpErr(400, 'invalid_closes_at', { min_minutes: 5, max_days: 30 });
  return { startsAt, closesAt };
}

/**
 * ทีมงานอนุมัติ — client อยู่ในธุรกรรมแล้ว
 *   startsAt/closesAt: วัน-เวลาเปิด/ปิดตลาดที่ทีมงานกำหนด (ว่าง = ตามคำขอ) · inviteIds: ผู้ขายที่เข้าร่วมได้ (null/ว่าง = ทุกรายที่มีคุณสมบัติ)
 *   ประมูล RFQ ที่ทีมงานอนุมัติปิดตามเวลาที่ประกาศเท่านั้น (scheduled_by)
 */
async function approve(c, requestId, { by, note, startsAt: sRaw, closesAt: cRaw, inviteIds }) {
  const q = await loadRequest(c, requestId, true);
  if (q.status !== 'pending') throw httpErr(409, 'request_not_pending', { current_status: q.status });
  const { startsAt, closesAt } = schedule(q, sRaw, cRaw);
  const invites = await checkInvites(c, q, inviteIds && inviteIds.length === 0 ? null : inviteIds);
  let auctionId = null;
  if (q.kind === 'rfq_auction') {
    const r = (await c.query('SELECT status FROM procurement.rfq WHERE rfq_id = $1 FOR UPDATE', [q.rfq_id])).rows[0];
    if (!r || r.status !== 'open') throw httpErr(409, 'rfq_not_open', { current_status: r ? r.status : null });
    if ((await c.query('SELECT 1 FROM procurement.auction WHERE rfq_id = $1', [q.rfq_id])).rows[0]) throw httpErr(409, 'auction_already_exists');
    auctionId = (await c.query(
      `INSERT INTO procurement.auction (rfq_id, starts_at, closes_at, bid_visibility, invite_only, scheduled_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING auction_id`,
      [q.rfq_id, startsAt.toISOString(), closesAt.toISOString(), q.bid_visibility, !!invites, by],
    )).rows[0].auction_id;
    for (const org of invites || []) {
      // eslint-disable-next-line no-await-in-loop
      await c.query('INSERT INTO procurement.auction_invite (auction_id, org_id, invited_by) VALUES ($1, $2, $3)', [auctionId, org, by]);
    }
  } else {
    const r = (await c.query('SELECT status FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [q.round_id])).rows[0];
    if (!r || r.status !== 'pending_approval') throw httpErr(409, 'round_not_pending_approval', { current_status: r ? r.status : null });
    if (invites) {
      await c.query('DELETE FROM procurement.sourcing_round_invite WHERE round_id = $1', [q.round_id]);
      for (const org of invites) {
        // eslint-disable-next-line no-await-in-loop
        await c.query('INSERT INTO procurement.sourcing_round_invite (round_id, supplier_org_id) VALUES ($1, $2)', [q.round_id, org]);
      }
    }
    await c.query(
      `UPDATE procurement.sourcing_round SET status = 'open', starts_at = $2, closes_at = $3, duration_minutes = $4, exporter_accepted_at = now(),
              invite_only = invite_only OR $5, updated_at = now()
        WHERE round_id = $1`,
      [q.round_id, startsAt.toISOString(), closesAt.toISOString(), Math.round((closesAt.getTime() - startsAt.getTime()) / 60e3), !!invites],
    );
  }
  const row = (await c.query(
    `UPDATE procurement.market_open_request SET status = 'approved', decided_at = now(), decided_by = $2, decision_note = $3, auction_id = $4,
            opened_starts_at = $5, opened_closes_at = $6, invited_org_ids = $7 WHERE request_id = $1 RETURNING *`,
    [requestId, by, note || null, auctionId, startsAt.toISOString(), closesAt.toISOString(), invites || []],
  )).rows[0];
  // อีเมลแจ้งผู้ซื้อ + ผู้ขายทุกราย (lib/marketNotify.js) — ในธุรกรรมเดียวกัน · ส่งจริงโดยงานตั้งเวลา
  // eslint-disable-next-line global-require
  row.notices = await require('./marketNotify').enqueue(c, row, { invites, roles: await sellerRoles(c, row), closesAt });
  return row;
}

/** ทีมงานไม่อนุมัติ — RFQ ยังรับใบเสนอราคาปกติ ขอใหม่ได้ · รอบความต้องการซื้อถูกยกเลิกพร้อมเหตุผล */
async function reject(c, requestId, { by, note }) {
  const q = (await c.query(`SELECT * FROM procurement.market_open_request WHERE request_id = $1 FOR UPDATE`, [requestId])).rows[0];
  if (!q) throw httpErr(404, 'request_not_found');
  if (q.status !== 'pending') throw httpErr(409, 'request_not_pending', { current_status: q.status });
  if (q.kind === 'sourcing_round') {
    await c.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now()
        WHERE round_id = $1 AND status = 'pending_approval'`, [q.round_id, `ทีมงานไม่อนุมัติการเปิดตลาด: ${note}`.slice(0, 500)],
    );
  }
  return (await c.query(
    `UPDATE procurement.market_open_request SET status = 'rejected', decided_at = now(), decided_by = $2, decision_note = $3 WHERE request_id = $1 RETURNING *`,
    [requestId, by, note],
  )).rows[0];
}

/** สหกรณ์ถอนคำขอเอง */
async function withdraw(c, requestId, orgId) {
  const q = (await c.query(`SELECT * FROM procurement.market_open_request WHERE request_id = $1 AND org_id = $2 FOR UPDATE`, [requestId, orgId])).rows[0];
  if (!q) throw httpErr(404, 'request_not_found');
  if (q.status !== 'pending') throw httpErr(409, 'request_not_pending', { current_status: q.status });
  if (q.kind === 'sourcing_round') {
    await c.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'สหกรณ์ถอนคำขอเปิดตลาด', updated_at = now()
        WHERE round_id = $1 AND status = 'pending_approval'`, [q.round_id],
    );
  }
  return (await c.query(`UPDATE procurement.market_open_request SET status = 'withdrawn', decided_at = now(), decided_by = 'coop' WHERE request_id = $1 RETURNING *`, [requestId])).rows[0];
}

module.exports = { needsApproval, requestRfqAuction, requestRound, approve, reject, withdraw, sellerCandidates, httpErr };
