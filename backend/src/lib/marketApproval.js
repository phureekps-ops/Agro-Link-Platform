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

/** ทีมงานอนุมัติ — client อยู่ในธุรกรรมแล้ว */
async function approve(c, requestId, { by, note }) {
  const q = (await c.query(`SELECT * FROM procurement.market_open_request WHERE request_id = $1 FOR UPDATE`, [requestId])).rows[0];
  if (!q) throw httpErr(404, 'request_not_found');
  if (q.status !== 'pending') throw httpErr(409, 'request_not_pending', { current_status: q.status });
  let startsAt = new Date();
  let closesAt;
  let auctionId = null;
  if (q.kind === 'rfq_auction') {
    const r = (await c.query('SELECT status FROM procurement.rfq WHERE rfq_id = $1 FOR UPDATE', [q.rfq_id])).rows[0];
    if (!r || r.status !== 'open') throw httpErr(409, 'rfq_not_open', { current_status: r ? r.status : null });
    if ((await c.query('SELECT 1 FROM procurement.auction WHERE rfq_id = $1', [q.rfq_id])).rows[0]) throw httpErr(409, 'auction_already_exists');
    closesAt = new Date(startsAt.getTime() + q.duration_minutes * 60e3);
    auctionId = (await c.query(
      `INSERT INTO procurement.auction (rfq_id, starts_at, closes_at, bid_visibility) VALUES ($1, $2, $3, $4) RETURNING auction_id`,
      [q.rfq_id, startsAt.toISOString(), closesAt.toISOString(), q.bid_visibility],
    )).rows[0].auction_id;
  } else {
    const r = (await c.query('SELECT status FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [q.round_id])).rows[0];
    if (!r || r.status !== 'pending_approval') throw httpErr(409, 'round_not_pending_approval', { current_status: r ? r.status : null });
    if (q.requested_starts_at && new Date(q.requested_starts_at).getTime() > Date.now()) startsAt = new Date(q.requested_starts_at);
    closesAt = new Date(startsAt.getTime() + q.duration_minutes * 60e3);
    await c.query(
      `UPDATE procurement.sourcing_round SET status = 'open', starts_at = $2, closes_at = $3, exporter_accepted_at = now(), updated_at = now()
        WHERE round_id = $1`, [q.round_id, startsAt.toISOString(), closesAt.toISOString()],
    );
  }
  return (await c.query(
    `UPDATE procurement.market_open_request SET status = 'approved', decided_at = now(), decided_by = $2, decision_note = $3, auction_id = $4,
            opened_starts_at = $5, opened_closes_at = $6 WHERE request_id = $1 RETURNING *`,
    [requestId, by, note || null, auctionId, startsAt.toISOString(), closesAt.toISOString()],
  )).rows[0];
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

module.exports = { needsApproval, requestRfqAuction, requestRound, approve, reject, withdraw, httpErr };
