/**
 * ข้อโต้แย้งการตรวจรับ + เคลม + คะแนนความเป็นธรรม (ระยะ 2 ส่วน B — backend/db/grant_group_buy_dispute.sql)
 * ใช้ร่วมกันระหว่าง routes/groupBuyDispute.js (ผู้ซื้อ/ผู้ขาย), routes/groupBuyQuality.js และ routes/admin.js (ชี้ขาด)
 */
const r2 = (n) => Math.round(Number(n) * 100) / 100;

/** เปิดห้องเจรจาของใบส่งสินค้า (ถ้ายังไม่มี) — เรียกเมื่อผลการตรวจรับเป็น negotiation */
async function ensureDispute(client, noteId, side, reason) {
  const row = (await client.query(
    `INSERT INTO procurement.quality_dispute (delivery_note_id, opened_by_side, reason) VALUES ($1, $2, $3)
     ON CONFLICT (delivery_note_id) DO NOTHING RETURNING dispute_id`, [noteId, side, reason || null],
  )).rows[0];
  if (row) {
    await client.query(
      `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message) VALUES ($1, $2, 'message', $3)`,
      [row.dispute_id, side, reason || (side === 'system' ? 'ผลตรวจเป็น Class D — ต้องเจรจาก่อน ห้ามปฏิเสธสินค้าทันที' : 'ขอเจรจาผลการตรวจรับ')],
    );
    return row.dispute_id;
  }
  // มีอยู่แล้ว (เช่น หลังผลแล็บเป็น D) → กลับมาเปิด
  const d = (await client.query('SELECT dispute_id, status FROM procurement.quality_dispute WHERE delivery_note_id = $1', [noteId])).rows[0];
  if (d && d.status === 'lab_pending') {
    await client.query(`UPDATE procurement.quality_dispute SET status = 'open' WHERE dispute_id = $1`, [d.dispute_id]);
  }
  return d ? d.dispute_id : null;
}

async function resolveDispute(client, noteId, resolution, side, message) {
  const d = (await client.query(
    `UPDATE procurement.quality_dispute SET status = 'resolved', resolution = $2, resolved_at = now()
      WHERE delivery_note_id = $1 AND status <> 'resolved' RETURNING dispute_id`, [noteId, resolution],
  )).rows[0];
  if (d) {
    await client.query(
      `UPDATE procurement.quality_dispute_event SET proposal_status = 'superseded' WHERE dispute_id = $1 AND proposal_status = 'open'`, [d.dispute_id],
    );
    await client.query(
      `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message) VALUES ($1, $2, 'resolved', $3)`,
      [d.dispute_id, side, message || null],
    );
  }
  return d ? d.dispute_id : null;
}

/**
 * ผลการตรวจรับสิ้นสุดตามที่ตกลง/ชี้ขาด: ราคาต่อหน่วย × ปริมาณที่จ่าย (หักปริมาณที่คืนแล้ว)
 * ราคาต่อหน่วยไม่เกินราคาในใบสั่งซื้อ · ปริมาณไม่เกินที่สั่ง
 */
async function applyOutcome(client, noteId, { unitPrice, quantity, returnQuantity = 0, how, resolution, side, message }) {
  const s = (await client.query('SELECT * FROM procurement.quality_settlement WHERE delivery_note_id = $1 FOR UPDATE', [noteId])).rows[0];
  if (!s) return { error: 'quality_not_proposed' };
  if (s.status === 'accepted') return { error: 'quality_settled' };
  const p = Number(unitPrice);
  const q = Number(quantity);
  const ret = Number(returnQuantity || 0);
  if (!(p >= 0) || p > Number(s.unit_price) + 1e-9) return { error: 'invalid_unit_price', max: Number(s.unit_price) };
  if (!(q >= 0) || q + ret > Number(s.ordered_quantity) + 1e-9) return { error: 'invalid_quantity', max: Number(s.ordered_quantity) };
  const row = (await client.query(
    `UPDATE procurement.quality_settlement
        SET status = 'accepted', accepted_how = $2, accepted_at = now(), adjusted_unit_price = $3, payable_quantity = $4,
            return_quantity = $5, adjusted_amount = round($3::numeric * $4::numeric, 2),
            deduction_percent = CASE WHEN unit_price > 0 THEN round((1 - $3::numeric / unit_price) * 100, 4) ELSE 0 END,
            quantity_basis = CASE WHEN $5::numeric > 0 THEN 'destination' ELSE quantity_basis END
      WHERE delivery_note_id = $1 RETURNING *`, [noteId, how, r2(p), q, ret],
  )).rows[0];
  await resolveDispute(client, noteId, resolution, side, message);
  return { settlement: row };
}

/** ข้อพิพาท/เคลมที่เลยกำหนด → ส่งทีมงาน AgroLink ชี้ขาด (งานตั้งเวลา) */
async function escalateOverdue(client) {
  const d = await client.query(
    `UPDATE procurement.quality_dispute SET status = 'escalated', escalated_at = now(), escalated_by = 'system'
      WHERE status IN ('open', 'lab_pending') AND due_at <= now() RETURNING dispute_id`,
  );
  for (const row of d.rows) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message) VALUES ($1, 'system', 'escalate', 'เลยกำหนด 30 วัน — ส่งทีมงาน AgroLink ชี้ขาด')`,
      [row.dispute_id],
    );
  }
  const c = await client.query(
    `UPDATE procurement.quality_claim SET status = 'escalated', escalated_at = now()
      WHERE status = 'open' AND respond_due_at <= now()`,
  );
  return { disputes: d.rowCount, claims: c.rowCount };
}

async function disputeView(client, noteId) {
  const d = (await client.query('SELECT * FROM procurement.quality_dispute WHERE delivery_note_id = $1', [noteId])).rows[0];
  if (!d) return null;
  const events = (await client.query(
    `SELECT e.event_id, e.side, e.kind, e.message, e.unit_price, e.quantity, e.return_quantity, e.lab_name, e.lab_contact,
            e.proposal_status, e.responds_to, e.created_at, o.org_name
       FROM procurement.quality_dispute_event e LEFT JOIN identity.organization o ON o.org_id = e.org_id
      WHERE e.dispute_id = $1 ORDER BY e.created_at`, [d.dispute_id],
  )).rows;
  return { ...d, events };
}

const CLAIM_COLS = `c.claim_id, c.claim_no, c.delivery_note_id, c.claim_type, c.reason, c.amount_requested, c.evidence_url, c.status,
  c.amount_agreed, c.seller_note, c.admin_note, c.respond_due_at, c.responded_at, c.escalated_at, c.decided_at, c.closed_at, c.created_at`;

// ---------------------------------------------------------------- คะแนนความเป็นธรรม

/**
 * fairness(client, orgIds) → { [orgId]: { seller: {...}, buyer: {...} } }
 * ผู้ขาย (100): สินค้าตามสเปก (Class A/B หรือไม่ขาดน้ำหนัก) 40 · ไม่ถูกเปิดข้อพิพาท 20 · ไม่ถูกเคลมสำเร็จ 20 · ตอบผลหักราคาทันเวลา 20
 * ผู้ซื้อ (100): ไม่เคลมโดยไม่มีมูล (ถูกปฏิเสธ/ชี้ขาด 0 บาท) 40 · จ่ายตรงกำหนด 60 · ยังไม่มีใบแจ้งหนี้ = นับเต็ม
 */
async function fairness(client, orgIds) {
  const ids = [...new Set((orgIds || []).filter(Boolean))];
  const out = {};
  if (!ids.length) return out;
  const seller = (await client.query(
    `SELECT dn.seller_org_id AS org_id, count(*)::int AS n,
            count(*) FILTER (WHERE qs.quality_class IN ('A', 'B')
              OR (qs.quality_class IS NULL AND qs.return_quantity = 0 AND qs.payable_quantity >= qs.ordered_quantity * 0.995))::int AS ok,
            count(*) FILTER (WHERE qs.accepted_how = 'deemed')::int AS deemed,
            (SELECT count(*)::int FROM procurement.quality_dispute d JOIN procurement.group_buy_delivery_note x ON x.delivery_note_id = d.delivery_note_id
              WHERE x.seller_org_id = dn.seller_org_id) AS disputes,
            (SELECT count(*)::int FROM procurement.quality_claim c WHERE c.seller_org_id = dn.seller_org_id
              AND COALESCE(c.amount_agreed, 0) > 0 AND c.status IN ('accepted', 'partially_accepted', 'decided', 'closed')) AS claims
       FROM procurement.quality_settlement qs JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = qs.delivery_note_id
      WHERE qs.status = 'accepted' AND dn.seller_org_id = ANY($1::uuid[]) GROUP BY dn.seller_org_id`, [ids],
  )).rows;
  const buyer = (await client.query(
    `SELECT dn.buyer_org_id AS org_id, count(*)::int AS n,
            (SELECT count(*)::int FROM procurement.quality_claim c WHERE c.buyer_org_id = dn.buyer_org_id
              AND (c.status = 'rejected' OR (c.status IN ('decided', 'closed') AND COALESCE(c.amount_agreed, 0) = 0))) AS unfounded,
            (SELECT count(*)::int FROM procurement.invoice i JOIN procurement.group_buy_delivery_note x ON x.po_id = i.po_id
              WHERE x.buyer_org_id = dn.buyer_org_id AND (i.status = 'paid' OR i.due_date < CURRENT_DATE)) AS invoiced,
            (SELECT count(*)::int FROM procurement.invoice i JOIN procurement.group_buy_delivery_note x ON x.po_id = i.po_id
              WHERE x.buyer_org_id = dn.buyer_org_id AND i.status = 'paid' AND (i.due_date IS NULL OR i.paid_at::date <= i.due_date)) AS on_time
       FROM procurement.quality_settlement qs JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = qs.delivery_note_id
      WHERE qs.status = 'accepted' AND dn.buyer_org_id = ANY($1::uuid[]) GROUP BY dn.buyer_org_id`, [ids],
  )).rows;
  const share = (good, n) => (n > 0 ? Math.max(0, Math.min(1, good / n)) : 1);
  ids.forEach((id) => { out[id] = { seller: { n: 0, score: null }, buyer: { n: 0, score: null } }; });
  seller.forEach((s) => {
    const parts = {
      quality: share(s.ok, s.n), no_dispute: share(s.n - s.disputes, s.n), no_claim: share(s.n - s.claims, s.n), responsive: share(s.n - s.deemed, s.n),
    };
    out[s.org_id].seller = {
      n: s.n, score: Math.round(100 * (0.4 * parts.quality + 0.2 * parts.no_dispute + 0.2 * parts.no_claim + 0.2 * parts.responsive)),
      ok: s.ok, disputes: s.disputes, claims_upheld: s.claims, deemed: s.deemed,
    };
  });
  buyer.forEach((b) => {
    const parts = { founded: share(b.n - b.unfounded, b.n), on_time: b.invoiced ? share(b.on_time, b.invoiced) : 1 };
    out[b.org_id].buyer = {
      n: b.n, score: Math.round(100 * (0.4 * parts.founded + 0.6 * parts.on_time)), unfounded_claims: b.unfounded, invoiced: b.invoiced, paid_on_time: b.on_time,
    };
  });
  return out;
}

module.exports = { ensureDispute, resolveDispute, applyOutcome, escalateOverdue, disputeView, fairness, CLAIM_COLS, r2 };
