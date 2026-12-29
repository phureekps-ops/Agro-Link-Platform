const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { readReceivingPoint, POINT_COLUMNS } = require('../lib/collectiveMasterData');
const RS = require('../lib/riceSourcing');
const MA = require('../lib/marketApproval');
const MT = require('../lib/marketTerms');
const RL = require('../lib/riceLots');
const RO = require('../lib/riceOps');
const CM = require('../lib/commodity');
const DQ = require('../lib/deliveryQuality');
const SC = require('../lib/supplierCompliance');
const objectStorage = require('../lib/storage');

const router = express.Router();

/**
 * หยงดิจิทัล — รอบจัดหาข้าวสารจากหลายโรงสีส่งผู้ส่งออก (backend/db/grant_rice_sourcing.sql) · mounted at '/ricetrade'
 * พอร์ทัลเดียวใช้ร่วม 4 บทบาท (frontend/ricetrade/): หยง (RiceBroker) · ผู้ส่งออก (Buyer) · โรงสี (Mill) · ผู้ขนส่งสมาชิก
 *
 *   GET  /me                                    องค์กร บทบาท สถานะค่าสมาชิกหยง
 *   GET  /exporters?q=                          หยง: ค้นหาผู้ส่งออก (ผู้ซื้อที่ผ่าน KYB)
 *   POST /rounds                                หยง: เปิดรอบ (ต้องมีสมาชิกภาพที่ยังไม่หมดอายุ)
 *   GET  /rounds/mine                           หยง/ผู้ส่งออก: รอบของตน
 *   GET  /rounds/:id                            รายละเอียดตามบทบาท (ผู้ส่งออกไม่เห็นค่านายหน้า · ราคาโรงสีปิดจนปิดรับ)
 *   POST /rounds/:id/accept|decline             ผู้ส่งออก: ตอบรับ (เลือกจุดรับข้าว) / ปฏิเสธ
 *   POST /rounds/:id/cancel                     หยง: ยกเลิก (ก่อนผู้ส่งออกยืนยันผลจัดสรร)
 *   PUT  /rounds/:id/allocation                 ผู้ส่งออก: ปรับผลจัดสรร { lines: [{ offer_id, quantity }] }
 *   POST /rounds/:id/allocation/auto            ผู้ส่งออก/หยง: คำนวณผลจัดสรรอัตโนมัติใหม่ (เช่น มีค่าขนส่งเพิ่ม)
 *   POST /rounds/:id/allocation/confirm         ผู้ส่งออก: ยืนยัน → ส่งให้โรงสียืนยันปริมาณ
 *   GET/POST /receiving-points, PUT /receiving-points/:id, POST /receiving-points/:id/deactivate   ผู้ส่งออก
 *   GET  /market                                โรงสี: รอบที่เปิดรับข้อเสนอ (รวมประกาศล่วงหน้า)
 *   PUT  /rounds/:id/offer · POST /rounds/:id/offer/withdraw   โรงสี
 *   GET  /allocations/mine · POST /allocations/:id/decision     โรงสี: ยืนยัน/ปฏิเสธปริมาณที่ได้รับจัดสรร
 *   GET  /transport/rounds · PUT /offers/:id/transport-quote · POST /offers/:id/transport-quote/withdraw   ผู้ขนส่ง
 *
 * ระบบรวบรวมข้าว ระยะ 1 (db/grant_rice_procurement.sql) — ผู้ขาย = โรงสี (Mill) / สหกรณ์ (Cooperative) / ผู้รวบรวม (RiceCollector)
 *   POST /requirements                          ผู้ซื้อ (ส่งออก/ในประเทศ): เปิดความต้องการซื้อเอง ไม่ผ่านหยง → เปิดรับข้อเสนอทันที
 *   GET/POST /lots, PUT /lots/:id, POST /lots/:id/adjust|block|unblock|close, GET /lots/:id/movements   ผู้ขาย: สต็อกรายล็อต
 *   POST /allocations/:id/deliveries            ผู้ขาย: บันทึกการส่งมอบแต่ละเที่ยว (ส่งบางส่วนได้ ไม่เกินปริมาณในใบสั่งซื้อ)
 *   POST /deliveries/:id/decision               ผู้ซื้อ: รับเต็ม / รับแบบมีเงื่อนไข (หัก %) / ปฏิเสธ / โต้แย้ง (F3 — ดู routes/ricequality.js ด้วย)
 *
 * ระยะ 2 (db/grant_rice_procurement_phase2.sql)
 *   GET/POST /centers, PUT /centers/:id, POST /centers/:id/deactivate     จุดรวบรวมข้าว (ความจุ สต็อก พื้นที่ว่าง)
 *   POST /lots/process                          รวม/ผสม/สี/ปรับปรุง → ล็อตใหม่ (จำล็อตต้นทาง + อัตราสูญเสีย)
 *   GET  /lots/:id/trace                        สายล็อตต้นทาง/ปลายทาง
 *   POST /lots/:id/quality-tests                ผู้ขายบันทึกผลตรวจของล็อตตน (ข้าวเปลือก/ข้าวสาร)
 *   POST /deliveries/:id/tickets                ใบชั่ง: ต้นทาง (ผู้ขาย) / ปลายทาง (ผู้ซื้อ) — ต่างกันเกินเกณฑ์ = ติดธงรอทีมงาน
 *   POST /deliveries/:id/quality-tests          ผู้ซื้อตรวจรับคุณภาพปลายทาง
 *   GET  /files/:id                             ไฟล์หลักฐานที่ผูกกับรอบ/ล็อต (คู่สัญญาเปิดได้)
 * ไฟล์ภาพ/ผลแล็บ: อัปโหลดที่ POST /storage/upload ก่อน แล้วส่ง file_id มากับรายการ (photo_file_ids / lab_report_file_ids)
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof HttpError || err instanceof RL.LotError || err instanceof RO.OpsError
      || (err && Number.isInteger(err.status) && err.body && err.body.error)) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const optNum = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const txn = async (client, fn) => {
  await client.query('BEGIN');
  try { const r = await fn(); await client.query('COMMIT'); return r; } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
};

/** องค์กร + บทบาทที่ยืนยันแล้ว + ผู้ขนส่งสมาชิก + ค่าสมาชิกหยง */
async function loadMe(client, orgId) {
  const org = (await client.query(
    'SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1', [orgId],
  )).rows[0];
  if (!org) fail(403, 'organization_subject_required');
  const roles = (await client.query(
    `SELECT role_type FROM identity.organization_role WHERE org_id = $1 AND status = 'Verified'`, [orgId],
  )).rows.map((r) => r.role_type);
  const verified = org.kyb_status === 'Verified';
  const carrier = verified && (await client.query('SELECT procurement.is_transport_member($1) AS ok', [orgId])).rows[0].ok;
  const m = (await client.query(
    `SELECT monthly_fee, to_char(paid_until, 'YYYY-MM-DD') AS paid_until, status, note FROM procurement.broker_membership WHERE org_id = $1`,
    [orgId],
  )).rows[0] || null;
  const membershipActive = !!(m && m.status === 'active' && m.paid_until && m.paid_until >= todayBkk());
  const supplierTypes = verified ? SUPPLIER_TYPES.filter((t) => roles.includes(t)) : [];
  return {
    org,
    kyb_verified: verified,
    roles: {
      broker: verified && roles.includes('RiceBroker'),
      exporter: verified && roles.includes('Buyer'),
      mill: verified && roles.includes('Mill'),
      cooperative: verified && roles.includes('Cooperative'),
      collector: verified && roles.includes('RiceCollector'),
      feed_supplier: verified && roles.includes('FeedSupplier'),
      input_supplier: verified && roles.includes('InputSupplier'),
      supplier: supplierTypes.length > 0,
      carrier: !!carrier,
      lender: verified && roles.includes('Lender'),
      // SDS R4: ผู้ตรวจคุณภาพภายนอก (grant_rice_roles_r4.sql)
      inspector: verified && roles.includes('QualityInspector'),
    },
    supplier_types: supplierTypes,
    membership: m ? { ...m, active: membershipActive } : null,
  };
}
/** ประเภทผู้ขายข้าวที่ผู้ซื้อเลือกรับข้อเสนอได้ */
// FeedSupplier (grant_feed_procurement_f1.sql): ผู้ขายวัตถุดิบอาหารสัตว์ — บทบาทรวมของผู้นำเข้า ผู้ค้าส่ง โรงงานแปรรูป กลุ่มเกษตรกร
// InputSupplier (grant_fertilizer_procurement_p1.sql): ผู้จำหน่ายปัจจัยการผลิต (บทบาทเดิมของแพลตฟอร์ม) เสนอขายปุ๋ยในความต้องการซื้อ
const SUPPLIER_TYPES = ['Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier', 'InputSupplier'];
/** ผู้ขายรายนี้เสนอในรอบนี้ได้ด้วยบทบาทใด (null = ไม่ได้) */
const eligibleAs = (me, r) => (me.supplier_types || []).find((t) => (r.supplier_types || ['Mill']).includes(t)) || null;
/** เสนอในรอบนี้ได้ด้วยบทบาทใด — รอบเชิญเฉพาะราย/ซื้อตรง: ต้องอยู่ในรายชื่อที่ผู้ซื้อเชิญ (grant_feed_procurement_f2.sql) */
async function offerAs(client, who, r) {
  // invite_only = ทีมงานผู้ตั้งตลาดเลือกผู้ขายไว้ตอนอนุมัติ (grant_market_open_schedule.sql) — ใช้รายชื่อเชิญทุกวิธีจัดซื้อ
  if (r.invite_only || ['invited', 'direct', 'framework'].includes(r.procurement_method)) {
    if (!(who.supplier_types || []).length) return null;
    const inv = (await client.query(
      'SELECT 1 FROM procurement.sourcing_round_invite WHERE round_id = $1 AND supplier_org_id = $2', [r.round_id, who.org.org_id],
    )).rows[0];
    return inv ? (eligibleAs(who, r) || who.supplier_types[0]) : null;
  }
  return eligibleAs(who, r);
}
const need = (me, role) => {
  if (!me.kyb_verified) fail(403, 'kyb_not_verified');
  if (!me.roles[role]) fail(403, `not_${role}`);
};

const ROUND_COLS = `r.round_id, r.round_no, r.broker_org_id, r.exporter_org_id, r.spec_id, r.product_description, r.quantity,
  r.quantity_unit, to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
  r.vessel_note, r.packaging, r.payment_terms, r.deduction_terms, r.commission_type, r.commission_value, r.min_lot,
  r.max_mills, r.max_share_percent, r.duration_minutes, r.mill_confirm_hours, r.receiving_point_id, r.receiving_snapshot,
  r.delivery_address, r.delivery_province, r.status, r.starts_at, r.closes_at, r.exporter_accepted_at,
  r.allocation_proposed_at, r.exporter_confirmed_at, r.completed_at, r.cancelled_at, r.cancel_reason, r.created_at,
  b.org_name AS broker_name, e.org_name AS exporter_name, ps.spec_code, ps.version AS spec_version, ps.name AS spec_name,
  ps.parameters AS spec_parameters, r.parent_round_id, r.opened_by, pr.round_no AS parent_round_no,
  r.buyer_type, r.product_form, r.rice_type, r.variety, r.target_price, r.price_basis_pref, r.supplier_types,
  r.allocation_method, r.contract_kind, r.finance_required, r.notes, r.weight_tolerance_percent,
  r.commodity_id, cm.code AS commodity_code, cm.name_th AS commodity_name, cm.domain AS commodity_domain, r.grade, r.original_unit,
  r.original_quantity, r.procurement_method, r.quality_requirements, r.technical_eval, r.auction_min_decrement, r.auction_extend_minutes,
  r.forecast_id, COALESCE(cm.compliance_required, false) AS compliance_required, r.invite_only,
  (SELECT mq.request_id FROM procurement.market_open_request mq WHERE mq.round_id = r.round_id ORDER BY mq.created_at DESC LIMIT 1) AS market_request_id`;
const ROUND_FROM = `procurement.sourcing_round r
  LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
  LEFT JOIN identity.organization b ON b.org_id = r.broker_org_id
  JOIN identity.organization e ON e.org_id = r.exporter_org_id
  LEFT JOIN procurement.product_spec ps ON ps.spec_id = r.spec_id
  LEFT JOIN procurement.sourcing_round pr ON pr.round_id = r.parent_round_id`;

const commissionOf = (r, qty, price) => (r.commission_type === 'percent'
  ? RS.r2((Number(qty) * Number(price) * Number(r.commission_value)) / 100)
  : RS.r2(Number(qty) * Number(r.commission_value)));

/** ซ่อนข้อมูลตามบทบาท: ผู้ส่งออกไม่เห็นค่านายหน้า · โรงสี/ผู้ขนส่งไม่เห็นชื่อผู้ส่งออกจนได้รับจัดสรร */
function shape(r, view) {
  const out = { ...r, is_scheduled: r.status === 'open' && r.starts_at && new Date(r.starts_at).getTime() > Date.now() };
  if (view === 'exporter') { delete out.commission_type; delete out.commission_value; }
  if (view === 'mill' || view === 'carrier') { out.exporter_name = null; out.exporter_org_id = null; delete out.target_price; }
  if (view === 'carrier') { delete out.commission_type; delete out.commission_value; }
  return out;
}

async function loadRound(client, id) {
  needUuid(id, 'round_not_found');
  const r = (await client.query(`SELECT ${ROUND_COLS} FROM ${ROUND_FROM} WHERE r.round_id = $1`, [id])).rows[0];
  if (!r) fail(404, 'round_not_found');
  return r;
}

/** ข้อเสนอโรงสี + ค่าขนส่งต่ำสุด + จำนวนผู้เสนอค่าขนส่ง */
async function offerRows(client, roundId) {
  return (await client.query(
    `SELECT o.offer_id, o.mill_org_id, m.org_name AS mill_name, o.price_basis, o.unit_price, o.max_qty, o.min_qty,
            o.origin_address, o.origin_province, o.note, o.status, o.submitted_at, o.updated_at,
            o.technical_status, o.technical_note, o.technical_at, o.quality_declared, o.listing_id, o.supplier_type,
            (SELECT count(*)::int FROM procurement.sourcing_offer_bid bd WHERE bd.offer_id = o.offer_id) AS bid_count,
            -- ปุ๋ย P2: ทะเบียนที่อ้าง + ใบอนุญาตที่ใช้ได้ของผู้ขาย (ผู้ซื้อตรวจสอบได้)
            (SELECT json_build_object('doc_id', d.doc_id, 'doc_no', d.doc_no, 'product_name', d.product_name, 'issuer', d.issuer,
                    'expires_on', to_char(d.expires_on, 'YYYY-MM-DD'), 'status', d.status, 'valid', ${SC.VALID_SQL},
                    'files', (SELECT COALESCE(json_agg(f.file_id), '[]'::json) FROM procurement.supplier_compliance_file f WHERE f.doc_id = d.doc_id))
               FROM procurement.supplier_compliance_doc d WHERE d.doc_id = o.registration_doc_id) AS registration,
            (SELECT json_build_object('doc_id', d.doc_id, 'kind', d.kind, 'doc_no', d.doc_no, 'issuer', d.issuer, 'expires_on', to_char(d.expires_on, 'YYYY-MM-DD'),
                    'files', (SELECT COALESCE(json_agg(f.file_id), '[]'::json) FROM procurement.supplier_compliance_file f WHERE f.doc_id = d.doc_id))
               FROM procurement.supplier_compliance_doc d WHERE d.org_id = o.mill_org_id AND d.kind = ANY('{sales_license,production_license,import_license}'::text[])
                AND ${SC.VALID_SQL} ORDER BY d.expires_on DESC NULLS FIRST LIMIT 1) AS license,
            q.price_per_unit AS best_transport, q.carrier_name AS best_carrier,
            (SELECT count(*)::int FROM procurement.sourcing_transport_quote x WHERE x.offer_id = o.offer_id AND x.status = 'active') AS transport_quotes
       FROM procurement.sourcing_offer o
       JOIN identity.organization m ON m.org_id = o.mill_org_id
       LEFT JOIN LATERAL (SELECT t.price_per_unit, c.org_name AS carrier_name FROM procurement.sourcing_transport_quote t
                            JOIN identity.organization c ON c.org_id = t.carrier_org_id
                           WHERE t.offer_id = o.offer_id AND t.status = 'active' ORDER BY t.price_per_unit LIMIT 1) q ON true
      WHERE o.round_id = $1 ORDER BY o.submitted_at`, [roundId],
  )).rows;
}

async function allocationRows(client, roundId, millOrgId = null) {
  return (await client.query(
    `SELECT a.allocation_id, a.offer_id, a.mill_org_id, m.org_name AS mill_name, a.quantity, a.price_basis, a.unit_price,
            a.transport_per_unit, a.landed_per_unit, a.source, a.state, a.mill_deadline, a.mill_decided_at, a.decision_note,
            a.contract_id, po.po_number, a.po_id, o.origin_province, c.org_name AS transport_carrier,
            a.score, a.score_detail, a.lot_id, lot.lot_no, lot.verification AS lot_verification, o.supplier_type,
            ${DELIVERY_SUMS}
       FROM procurement.sourcing_allocation a
       LEFT JOIN procurement.rice_lot lot ON lot.lot_id = a.lot_id
       JOIN identity.organization m ON m.org_id = a.mill_org_id
       JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
       LEFT JOIN procurement.sourcing_transport_quote tq ON tq.quote_id = a.transport_quote_id
       LEFT JOIN identity.organization c ON c.org_id = tq.carrier_org_id
      WHERE a.round_id = $1 AND ($2::uuid IS NULL OR a.mill_org_id = $2)
      ORDER BY a.landed_per_unit, a.created_at`, [roundId, millOrgId],
  )).rows;
}

const sealed = (r) => ['pending_approval', 'pending_exporter', 'open'].includes(r.status);

/** ยอดส่งมอบของผลจัดสรร (ใช้ alias a) */
const DELIVERY_SUMS = `(SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d
                         WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed') AS delivered_confirmed,
              (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d
                WHERE d.allocation_id = a.allocation_id AND d.status = 'recorded') AS delivered_pending`;
async function deliveryRows(client, roundId, millOrgId = null) {
  return (await client.query(
    `SELECT d.delivery_id, d.allocation_id, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, d.quantity, d.ticket_ref,
            d.vehicle_plate, d.note, d.status, d.recorded_at, d.buyer_decided_at, d.buyer_note, m.org_name AS supplier_name,
            d.weight_flag, d.weight_diff_percent, d.weight_review_note, d.weight_reviewed_at, d.received_by, d.received_at,
            d.acceptance, d.quality_deduction_percent, d.conditional_percent, d.conditional_note, d.conditional_at,
            d.reject_reason, d.rejected_at, d.returned_at, d.return_note, d.lot_no, to_char(d.manufactured_on, 'YYYY-MM-DD') AS manufactured_on,
            (SELECT json_build_object('trip_id', x.trip_id, 'trip_seq', x.trip_seq, 'order_no', t.order_no, 'carrier_name', co.org_name, 'vehicle', x.vehicle_snapshot,
                    'driver', x.driver_snapshot, 'status', x.status, 'departed_at', x.departed_at, 'arrived_at', x.arrived_at)
               FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
               LEFT JOIN identity.organization co ON co.org_id = t.carrier_org_id WHERE x.delivery_id = d.delivery_id) AS trip,
            (SELECT COALESCE(json_agg(json_build_object('inspection_id', i.inspection_id, 'side', i.side, 'sample_id', i.sample_id,
                     'lot_ref', i.lot_ref, 'measured', i.measured, 'evaluation', i.evaluation, 'quality_class', i.quality_class,
                     'deduction_percent', i.deduction_percent, 'suggestion', i.suggestion, 'missing', i.missing, 'inspector_name', i.inspector_name,
                     'inspector_org_id', i.inspector_org_id, 'lab_name', i.lab_name, 'sampled_at', i.sampled_at, 'tested_at', i.tested_at, 'note', i.note,
                     'files', (SELECT COALESCE(json_agg(json_build_object('file_id', x.file_id, 'kind', ra.kind)), '[]'::json)
                                 FROM procurement.delivery_inspection_file x JOIN procurement.rice_attachment ra ON ra.file_id = x.file_id
                                WHERE x.inspection_id = i.inspection_id)) ORDER BY i.created_at), '[]'::json)
               FROM procurement.delivery_inspection i WHERE i.delivery_id = d.delivery_id) AS inspections,
            (SELECT COALESCE(json_agg(json_build_object('side', t.side, 'ticket_no', t.ticket_no, 'weighbridge', t.weighbridge,
                     'gross_kg', t.gross_kg, 'tare_kg', t.tare_kg, 'net_kg', t.net_kg, 'weighed_at', t.weighed_at, 'data_source', t.data_source)
                     ORDER BY t.side DESC), '[]'::json) FROM procurement.rice_weigh_ticket t WHERE t.delivery_id = d.delivery_id) AS tickets,
            (SELECT COALESCE(json_agg(json_build_object('file_id', a.file_id, 'kind', a.kind)), '[]'::json)
               FROM procurement.rice_delivery_file f JOIN procurement.rice_attachment a ON a.file_id = f.file_id
              WHERE f.delivery_id = d.delivery_id) AS files,
            (SELECT COALESCE(json_agg(json_build_object('test_id', q.test_id, 'level', q.level, 'result', q.result, 'parameters', q.parameters,
                     'inspector_role', q.inspector_role, 'inspector_name', q.inspector_name, 'tested_at', q.tested_at)), '[]'::json)
               FROM procurement.rice_quality_test q WHERE q.delivery_id = d.delivery_id) AS tests
       FROM procurement.sourcing_delivery d
       JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
       JOIN identity.organization m ON m.org_id = a.mill_org_id
      WHERE d.round_id = $1 AND ($2::uuid IS NULL OR a.mill_org_id = $2)
      ORDER BY d.delivered_on, d.recorded_at`, [roundId, millOrgId],
  )).rows;
}
async function scheduleRows(client, roundId) {
  return (await client.query(
    `SELECT line_id, to_char(due_date, 'YYYY-MM-DD') AS due_date, quantity, note FROM procurement.sourcing_schedule
      WHERE round_id = $1 ORDER BY due_date`, [roundId],
  )).rows;
}

/** ปริมาณที่โรงสียืนยันแล้ว + รอบเพิ่มที่ยังไม่ยกเลิก (ใช้กับรายการรอบของหยง/ผู้ส่งออก) */
const FOLLOW_UP_COLS = `(SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a
                         WHERE a.round_id = r.round_id AND a.state = 'accepted') AS accepted_qty,
              (SELECT c.round_no FROM procurement.sourcing_round c
                WHERE c.parent_round_id = r.round_id AND c.status <> 'cancelled' LIMIT 1) AS follow_up_round_no`;
/** รอบที่เปิดรอบเพิ่มได้: ออกเอกสารแล้วแต่ไม่ครบ หรือยกเลิกเพราะไม่มีโรงสียืนยันเลย (ผู้ส่งออกยืนยันผลจัดสรรไปแล้ว) */
const followUpEligible = (r) => r.status === 'completed' || (r.status === 'cancelled' && !!r.exporter_confirmed_at);
function withShortfall(r) {
  if (r.accepted_qty === undefined) return r;
  const shortfall = followUpEligible(r) ? Math.max(0, RS.r2(Number(r.quantity) - Number(r.accepted_qty))) : 0;
  return { ...r, shortfall, can_follow_up: r.my_role === 'exporter' && shortfall > 0 && !r.follow_up_round_no };
}

/** ประมูลลดราคา: ราคาต่ำสุดปัจจุบัน (ไม่ระบุชื่อ) · อันดับของผู้เรียก · จำนวนผู้เสนอ */
async function auctionView(client, roundId, me) {
  const x = (await client.query(
    `SELECT min(unit_price) AS best, count(*)::int AS bidders,
            (SELECT count(*)::int + 1 FROM procurement.sourcing_offer y WHERE y.round_id = $1 AND y.status = 'active'
                AND y.unit_price < (SELECT z.unit_price FROM procurement.sourcing_offer z WHERE z.round_id = $1 AND z.mill_org_id = $2 AND z.status = 'active')) AS my_rank,
            EXISTS (SELECT 1 FROM procurement.sourcing_offer z WHERE z.round_id = $1 AND z.mill_org_id = $2 AND z.status = 'active') AS has_bid
       FROM procurement.sourcing_offer WHERE round_id = $1 AND status = 'active'`, [roundId, me],
  )).rows[0];
  return { auction_best: x.best == null ? null : Number(x.best), auction_bidders: x.bidders, auction_my_rank: x.has_bid ? x.my_rank : null };
}

// ---------------------------------------------------------------- ทั่วไป

router.get('/me', wrap(async (req, res) => {
  const out = await db(req, (client) => loadMe(client, req.subject.subjectId));
  // SDS R4: พนักงาน (ผู้ดูแลคลัง/ดูอย่างเดียว) ทำงานในนามองค์กร — หน้าเว็บซ่อนเมนูที่บทบาทใช้ไม่ได้
  out.staff = req.actingStaff ? { member_id: req.actingStaff.memberId, name: req.actingStaff.name || null, role_code: req.actingStaff.roleCode } : null;
  res.json(out);
}));

// Monthly commercial totals for verified mill owners. Never accept an org id from the client.
/** ยอดซื้อ ขาย และสต็อกรายเดือนของผู้ขาย — โรงสี (ricetrade/mill.html) และลานรับซื้อ (buyer/js/sell.js) */
router.get('/mill-summary', wrap(async (req, res) => {
  if (req.actingStaff) fail(403, 'organization_subject_required');
  const id = req.subject.subjectId;
  const month = req.query.month || todayBkk().slice(0, 7);
  if (typeof month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) fail(400, 'invalid_month');
  const out = await db(req, async (client) => {
    const me = await loadMe(client, id);
    need(me, 'supplier');
    const period = [id, month + '-01'];
    const stock = (await client.query(
      `SELECT product_form, SUM(on_hand) AS tons FROM procurement.rice_lot
        WHERE supplier_org_id = $1 AND status = 'active' GROUP BY product_form`, [id],
    )).rows;
    const totals = (await client.query(
      `SELECT COALESCE(SUM(i.net_amount) FILTER (WHERE i.issuer_org_id = $1), 0) AS sales,
              COALESCE(SUM(i.net_amount) FILTER (WHERE i.payer_org_id = $1), 0) AS purchases
         FROM procurement.rice_invoice i
        WHERE (i.issuer_org_id = $1 OR i.payer_org_id = $1)
          AND i.kind = 'rice' AND i.status <> 'cancelled'
          AND i.issued_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok')
          AND i.issued_at < (($2::date + interval '1 month') AT TIME ZONE 'Asia/Bangkok')`, period,
    )).rows[0];
    let settled = null;
    if (me.roles.exporter) {
      settled = (await client.query(
        `SELECT COALESCE(SUM(total_amount), 0) AS amount FROM produce.delivery
          WHERE buyer_org_id = $1 AND status = 'settled'
            AND settled_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok')
            AND settled_at < (($2::date + interval '1 month') AT TIME ZONE 'Asia/Bangkok')`, period,
      )).rows[0].amount;
    }
    const listed = (await client.query(`SELECT count(*)::int AS items, COALESCE(SUM(available_tons), 0) AS tons FROM procurement.supply_listing WHERE org_id = $1 AND status = 'active'`, [id])).rows[0];
    return { month, stock, listed, sales: totals.sales, purchases: me.roles.exporter ? totals.purchases : null, settled };
  });
  res.json(out);
}));

router.get('/exporters', wrap(async (req, res) => {
  const q = str(req.query.q);
  const out = await db(req, async (client) => {
    need(await loadMe(client, req.subject.subjectId), 'broker');
    return (await client.query(
      `SELECT o.org_id, o.org_name FROM identity.organization o
         JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'Buyer' AND r.status = 'Verified'
        WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND ($2 = '' OR o.org_name ILIKE '%' || $2 || '%')
        ORDER BY o.org_name LIMIT 30`, [req.subject.subjectId, q],
    )).rows;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- หยง: เปิดรอบ

function readRound(b) {
  const v = {
    exporterOrgId: str(b.exporter_org_id), specId: str(b.spec_id) || null, product: str(b.product_description),
    quantity: Number(b.quantity), from: str(b.delivery_from), to: str(b.delivery_to),
    vessel: str(b.vessel_note) || null, packaging: str(b.packaging) || null, payment: str(b.payment_terms) || null,
    deduction: str(b.deduction_terms) || null, commissionType: str(b.commission_type) || 'per_ton',
    commissionValue: Number(b.commission_value || 0), minLot: Number(b.min_lot || 0), maxMills: optNum(b.max_mills),
    maxShare: optNum(b.max_share_percent), duration: Number(b.duration_minutes), confirmHours: Number(b.mill_confirm_hours || 24),
    startsAt: b.starts_at ? new Date(b.starts_at) : null,
  };
  if (!UUID_RE.test(v.exporterOrgId)) fail(400, 'exporter_required');
  if (v.specId && !UUID_RE.test(v.specId)) fail(400, 'spec_not_found');
  if (v.product.length < 2 || v.product.length > 300) fail(400, 'invalid_product_description');
  if (!(v.quantity > 0) || v.quantity > 1e7) fail(400, 'invalid_quantity');
  if (!DATE_RE.test(v.from) || !DATE_RE.test(v.to) || v.from > v.to || v.from < todayBkk()) fail(400, 'invalid_delivery_window');
  if (!['per_ton', 'percent'].includes(v.commissionType) || !(v.commissionValue >= 0)
    || (v.commissionType === 'percent' && v.commissionValue > 20)) fail(400, 'invalid_commission');
  if (!(v.minLot >= 0) || v.minLot > v.quantity) fail(400, 'invalid_min_lot');
  if (v.maxMills !== null && (!Number.isInteger(v.maxMills) || v.maxMills < 1 || v.maxMills > 100)) fail(400, 'invalid_max_mills');
  if (v.maxShare !== null && (!(v.maxShare > 0) || v.maxShare > 100)) fail(400, 'invalid_max_share_percent');
  if (!Number.isInteger(v.duration) || v.duration < 5 || v.duration > 43200) fail(400, 'invalid_duration_minutes', { min: 5, max: 43200 });
  if (!Number.isInteger(v.confirmHours) || v.confirmHours < 1 || v.confirmHours > 336) fail(400, 'invalid_mill_confirm_hours');
  if (v.startsAt && (Number.isNaN(v.startsAt.getTime()) || v.startsAt.getTime() > Date.now() + 90 * 864e5)) fail(400, 'invalid_starts_at');
  [['vessel', 500], ['packaging', 300], ['payment', 500], ['deduction', 1000]].forEach(([k, n]) => {
    if (v[k] && v[k].length > n) fail(400, `invalid_${k}`);
  });
  return v;
}

/** ข้อมูลผู้ซื้อของระบบรวบรวมข้าว (ใช้ทั้งหยงเปิดรอบและผู้ซื้อเปิดเอง) */
/** ประเภทผู้ขายเริ่มต้นตามกลุ่มสินค้า (ผู้ซื้อเลือกเองได้) — ปุ๋ย: ผู้จำหน่ายปัจจัยการผลิต + สหกรณ์ · อื่น ๆ: ผู้ขายสินค้าเกษตรทุกประเภท */
const defaultSupplierTypes = (domain) => (domain === 'fertilizer' ? ['InputSupplier', 'Cooperative'] : SUPPLIER_TYPES.filter((t) => t !== 'InputSupplier'));
function readBuyerExtras(b, { defaultMethod, isRice = true, domain = null }) {
  if (!isRice) {
    // สินค้าอื่นที่ไม่ใช่ข้าว: ไม่มีรูปแบบ/ชนิด/พันธุ์ข้าว · ประเภทผู้ขายเริ่มต้นตามกลุ่มสินค้า
    const x = readBuyerExtras({
      ...b, product_form: 'milled', rice_type: null, variety: null,
      supplier_types: Array.isArray(b.supplier_types) && b.supplier_types.length ? b.supplier_types : defaultSupplierTypes(domain),
    }, { defaultMethod });
    return { ...x, form: null, riceType: null, variety: null };
  }
  const x = {
    buyerType: str(b.buyer_type) || 'export', form: str(b.product_form) || 'milled', riceType: str(b.rice_type) || null,
    variety: str(b.variety) || null, target: optNum(b.target_price), basisPref: str(b.price_basis_pref) || null,
    supplierTypes: Array.isArray(b.supplier_types) && b.supplier_types.length ? [...new Set(b.supplier_types.map(String))] : ['Mill'],
    method: str(b.allocation_method) || defaultMethod, contractKind: str(b.contract_kind) || 'spot',
    finance: b.finance_required === true, notes: str(b.notes) || null,
    tolerance: b.weight_tolerance_percent === undefined || b.weight_tolerance_percent === null || b.weight_tolerance_percent === ''
      ? null : Number(b.weight_tolerance_percent),
    schedule: Array.isArray(b.schedule) ? b.schedule : [],
  };
  if (!['export', 'domestic'].includes(x.buyerType)) fail(400, 'invalid_buyer_type');
  if (!RL.FORMS.includes(x.form)) fail(400, 'invalid_product_form');
  if (x.riceType && !RL.RICE_TYPES.includes(x.riceType)) fail(400, 'invalid_rice_type');
  if (x.variety && x.variety.length > 120) fail(400, 'invalid_variety');
  if (x.target !== null && !(x.target > 0 && x.target <= 1e7)) fail(400, 'invalid_target_price');
  if (x.basisPref && !['ex_mill', 'delivered'].includes(x.basisPref)) fail(400, 'invalid_price_basis_pref');
  if (!x.supplierTypes.every((t) => SUPPLIER_TYPES.includes(t))) fail(400, 'invalid_supplier_types', { allowed: SUPPLIER_TYPES });
  if (!['landed_cost', 'score'].includes(x.method)) fail(400, 'invalid_allocation_method');
  if (!['spot', 'standing'].includes(x.contractKind)) fail(400, 'invalid_contract_kind');
  if (x.notes && x.notes.length > 1000) fail(400, 'invalid_notes');
  if (x.tolerance !== null && !(x.tolerance >= 0 && x.tolerance <= 10)) fail(400, 'invalid_weight_tolerance');
  if (x.schedule.length > 60) fail(400, 'invalid_schedule');
  return x;
}
/** งวดส่งมอบ: วันที่อยู่ในช่วงส่งมอบ ไม่ซ้ำวัน รวมไม่เกินปริมาณ · สัญญาต่อเนื่องต้องมีอย่างน้อย 2 งวด */
function checkSchedule(x, v) {
  const seen = new Set();
  let total = 0;
  const lines = x.schedule.map((l) => {
    const d = str(l && l.due_date);
    const q = Number(l && l.quantity);
    const note = str(l && l.note) || null;
    if (!DATE_RE.test(d) || d < v.from || d > v.to) fail(400, 'invalid_schedule_date', { due_date: d });
    if (seen.has(d)) fail(400, 'duplicate_schedule_date', { due_date: d });
    seen.add(d);
    if (!(q > 0)) fail(400, 'invalid_schedule_quantity', { due_date: d });
    if (note && note.length > 300) fail(400, 'invalid_schedule_note');
    total = RS.r2(total + q);
    return { d, q, note };
  });
  if (total > v.quantity + 1e-9) fail(400, 'schedule_exceeds_quantity', { total, quantity: v.quantity });
  if (x.contractKind === 'standing' && lines.length < 2) fail(400, 'standing_order_needs_schedule');
  return lines;
}
async function setTolerance(client, roundId, x) {
  if (x.tolerance !== null) {
    await client.query('UPDATE procurement.sourcing_round SET weight_tolerance_percent = $2 WHERE round_id = $1', [roundId, x.tolerance]);
  }
}
async function insertSchedule(client, roundId, lines) {
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    await client.query('INSERT INTO procurement.sourcing_schedule (round_id, due_date, quantity, note) VALUES ($1, $2, $3, $4)',
      [roundId, l.d, l.q, l.note]);
  }
}

router.post('/rounds', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = readRound(req.body || {});
  const x = readBuyerExtras(req.body || {}, { defaultMethod: 'landed_cost' });
  const sched = checkSchedule(x, v);
  const out = await db(req, async (client) => txn(client, async () => {
    const who = await loadMe(client, me);
    need(who, 'broker');
    if (!who.membership || !who.membership.active) fail(403, 'broker_membership_inactive', { membership: who.membership });
    if (v.exporterOrgId === me) fail(400, 'exporter_must_be_another_org');
    const ex = (await client.query(
      `SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id
        WHERE o.org_id = $1 AND o.kyb_status = 'Verified' AND r.role_type = 'Buyer' AND r.status = 'Verified'`, [v.exporterOrgId],
    )).rows[0];
    if (!ex) fail(400, 'exporter_not_verified');
    if (v.specId) {
      const sp = (await client.query(`SELECT 1 FROM procurement.product_spec WHERE spec_id = $1 AND status = 'active'`, [v.specId])).rows[0];
      if (!sp) fail(400, 'spec_not_active');
    }
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_round
         (round_no, broker_org_id, exporter_org_id, spec_id, product_description, quantity, delivery_from, delivery_to,
          vessel_note, packaging, payment_terms, deduction_terms, commission_type, commission_value, min_lot, max_mills,
          max_share_percent, duration_minutes, mill_confirm_hours, starts_at, buyer_type, product_form, rice_type, variety,
          target_price, price_basis_pref, supplier_types, allocation_method, contract_kind, finance_required, notes)
       VALUES ('RS-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
               $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)
       RETURNING round_id, round_no, status, starts_at, duration_minutes`,
      [me, v.exporterOrgId, v.specId, v.product, v.quantity, v.from, v.to, v.vessel, v.packaging, v.payment, v.deduction,
        v.commissionType, v.commissionValue, v.minLot, v.maxMills, v.maxShare, v.duration, v.confirmHours,
        v.startsAt ? v.startsAt.toISOString() : null, x.buyerType, x.form, x.riceType, x.variety, x.target, x.basisPref,
        x.supplierTypes, x.method, x.contractKind, x.finance, x.notes],
    )).rows[0];
    await insertSchedule(client, row.round_id, sched);
    await setTolerance(client, row.round_id, x);
    // หยงเปิดรอบ: ต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql) — เวลาเปิดจริงปรับตอนผู้ส่งออกตอบรับ
    const b = req.body || {};
    const std = await MT.checkRequestStandards(client, { kind: 'sourcing_round', round_id: row.round_id }, { standardIds: b.market_standard_ids, standardFiles: b.market_standard_files });
    const st = row.starts_at ? new Date(row.starts_at) : new Date();
    const q = await MA.recordDirectOpen(client, {
      kind: 'sourcing_round', orgId: me, roundId: row.round_id, startsAt: st, closesAt: new Date(st.getTime() + Number(row.duration_minutes) * 60e3),
      conditions: Array.isArray(b.market_conditions) ? b.market_conditions : undefined, standards: std,
    });
    row.market_request_id = q.request_id;
    await logAccess(client, 'write', 'procurement.sourcing_round', row.round_id);
    return row;
  }));
  res.status(201).json(out);
}));

router.get('/rounds/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const ids = (await client.query(
      'SELECT round_id FROM procurement.sourcing_round WHERE broker_org_id = $1 OR exporter_org_id = $1', [me],
    )).rows.map((x) => x.round_id);
    if (ids.length) await RS.sweep(client, { roundIds: ids });
    const rows = (await client.query(
      `SELECT ${ROUND_COLS},
              (SELECT count(*)::int FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active') AS offer_count,
              ${FOLLOW_UP_COLS}
         FROM ${ROUND_FROM} WHERE r.broker_org_id = $1 OR r.exporter_org_id = $1 ORDER BY r.created_at DESC LIMIT 200`, [me],
    )).rows;
    return rows.map((r) => withShortfall({ ...shape(r, r.broker_org_id === me ? 'broker' : 'exporter'), my_role: r.broker_org_id === me ? 'broker' : 'exporter' }));
  });
  res.json(out);
}));

router.get('/rounds/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    needUuid(req.params.id, 'round_not_found');
    await RS.sweep(client, { roundIds: [req.params.id] });
    const r = await loadRound(client, req.params.id);
    const who = await loadMe(client, me);
    const myOffer = (await client.query(
      'SELECT * FROM procurement.sourcing_offer WHERE round_id = $1 AND mill_org_id = $2', [r.round_id, me],
    )).rows[0] || null;
    let view;
    if (r.broker_org_id === me) view = 'broker';
    else if (r.exporter_org_id === me) view = 'exporter';
    else if (myOffer || (who.roles.supplier && r.status === 'open' && await offerAs(client, who, r))) view = 'mill';
    else if (who.roles.carrier && ['open', 'allocating'].includes(r.status)) view = 'carrier';
    else fail(404, 'round_not_found');
    const out2 = { ...shape(r, view), my_role: view };
    if (view === 'broker' || view === 'exporter') {
      const offers = await offerRows(client, r.round_id);
      out2.offer_count = offers.filter((o) => o.status === 'active').length;
      // ราคาโรงสีปิดจนปิดรับข้อเสนอ (ประมูลลดราคาเห็นราคาสด) · ข้อมูลคุณภาพเห็นได้ตลอดเพื่อประเมินเทคนิคก่อนดูราคา
      const withSpec = (o) => ({ ...o, quality_check: RS.declaredCheck(r.quality_requirements, o.quality_declared) });
      out2.offers = sealed(r) && r.procurement_method !== 'reverse_auction'
        ? offers.map((o) => withSpec({
          offer_id: o.offer_id, mill_name: o.mill_name, origin_province: o.origin_province, status: o.status, supplier_type: o.supplier_type,
          quality_declared: o.quality_declared, technical_status: o.technical_status, technical_note: o.technical_note, listing_id: o.listing_id,
          registration: o.registration, license: o.license,
        }))
        : offers.map(withSpec);
      if (['invited', 'direct', 'framework'].includes(r.procurement_method)) {
        out2.invited = (await client.query(
          `SELECT i.supplier_org_id, o.org_name FROM procurement.sourcing_round_invite i JOIN identity.organization o ON o.org_id = i.supplier_org_id
            WHERE i.round_id = $1 ORDER BY o.org_name`, [r.round_id],
        )).rows;
      }
      Object.assign(out2, (await client.query(`SELECT ${FOLLOW_UP_COLS} FROM procurement.sourcing_round r WHERE r.round_id = $1`, [r.round_id])).rows[0]);
      Object.assign(out2, withShortfall(out2));
      const allocs = await allocationRows(client, r.round_id);
      out2.allocations = allocs.map((a) => (view === 'broker' ? { ...a, commission_amount: commissionOf(r, a.quantity, a.unit_price) } : a));
      out2.deliveries = await deliveryRows(client, r.round_id);
    }
    out2.schedule = await scheduleRows(client, r.round_id);
    if (view === 'mill') {
      out2.my_offer = myOffer;
      out2.my_allocations = (await allocationRows(client, r.round_id, me))
        .map((a) => ({ ...a, commission_amount: commissionOf(r, a.quantity, a.unit_price) }));
      out2.my_deliveries = await deliveryRows(client, r.round_id, me);
      out2.offer_as = await offerAs(client, who, r);
      if (r.procurement_method === 'reverse_auction') Object.assign(out2, await auctionView(client, r.round_id, me));
    }
    await logAccess(client, 'read', 'procurement.sourcing_round', r.round_id);
    return out2;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ส่งออก: ตอบรับ / ปฏิเสธ / ผลจัดสรร

async function lockRound(client, id) {
  needUuid(id, 'round_not_found');
  const r = (await client.query('SELECT * FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [id])).rows[0];
  if (!r) fail(404, 'round_not_found');
  return r;
}

router.post('/rounds/:id/accept', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const pointId = str(req.body && req.body.receiving_point_id);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'pending_exporter') fail(409, 'round_not_pending_exporter', { current_status: r.status });
    if (!UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
    const pt = (await client.query(
      'SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me],
    )).rows[0];
    if (!pt) fail(400, 'receiving_point_not_found');
    const startsAt = r.starts_at && new Date(r.starts_at).getTime() > Date.now() ? new Date(r.starts_at) : new Date();
    const closesAt = new Date(startsAt.getTime() + Number(r.duration_minutes) * 60e3);
    await client.query(
      `UPDATE procurement.sourcing_round
          SET status = 'open', receiving_point_id = $2, receiving_snapshot = procurement.receiving_point_snapshot($2),
              delivery_address = $3, delivery_province = $4, starts_at = $5, closes_at = $6, exporter_accepted_at = now(),
              updated_at = now()
        WHERE round_id = $1`, [r.round_id, pt.point_id, pt.address, pt.province, startsAt.toISOString(), closesAt.toISOString()],
    );
    // เอกสารประกอบตลาด (หยงเปิด): เวลาเปิด/ปิดจริงตอนผู้ส่งออกตอบรับ
    await client.query(
      'UPDATE procurement.market_open_request SET opened_starts_at = $2, opened_closes_at = $3 WHERE round_id = $1 AND auto_opened',
      [r.round_id, startsAt.toISOString(), closesAt.toISOString()],
    );
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
    return { status: 'open', starts_at: startsAt, closes_at: closesAt };
  });
  res.json(out);
}));

router.post('/rounds/:id/decline', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const note = str(req.body && req.body.note).slice(0, 500) || 'ผู้ส่งออกปฏิเสธรอบนี้';
  await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'pending_exporter') fail(409, 'round_not_pending_exporter', { current_status: r.status });
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now()
        WHERE round_id = $1`, [r.round_id, note],
    );
  });
  res.json({ status: 'cancelled' });
}));

router.post('/rounds/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const note = str(req.body && req.body.note).slice(0, 500) || 'หยงยกเลิกรอบ';
  await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.broker_org_id !== me) fail(404, 'round_not_found');
    if (!['pending_exporter', 'open', 'allocating'].includes(r.status)) fail(409, 'round_not_cancellable', { current_status: r.status });
    await client.query(`DELETE FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id]);
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now()
        WHERE round_id = $1`, [r.round_id, note],
    );
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
  });
  res.json({ status: 'cancelled' });
}));

router.put('/rounds/:id/allocation', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const lines = Array.isArray(req.body && req.body.lines) ? req.body.lines : null;
  if (!lines || !lines.length || lines.length > 100) fail(400, 'lines_required');
  const out = await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const offers = await RS.loadOffers(client, r.round_id);
    const chk = RS.checkManual({
      ...RS.roundParams(r), offers, lines: lines.map((l) => ({ offerId: String(l && l.offer_id), quantity: Number(l && l.quantity) })),
    });
    if (chk.errors.length) fail(400, 'allocation_invalid', { errors: chk.errors });
    await client.query(`DELETE FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id]);
    await RS.insertLines(client, r.round_id, chk.lines, { source: 'manual', state: 'proposed' });
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
    return { total: chk.total, shortfall: chk.shortfall, no_transport_quote: chk.lines.filter((l) => l.noTransportQuote).map((l) => l.offerId) };
  });
  res.json(out);
}));

router.post('/rounds/:id/allocation/auto', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me && r.broker_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const x = await RS.proposeAllocation(client, r);
    return { lines: x.lines.length, shortfall: x.shortfall, skipped: x.skipped };
  });
  res.json(out);
}));

router.post('/rounds/:id/allocation/confirm', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (r.status !== 'allocating') fail(409, 'round_not_allocating', { current_status: r.status });
    const n = (await client.query(
      `SELECT count(*)::int AS n FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'proposed'`, [r.round_id],
    )).rows[0].n;
    if (!n) fail(409, 'allocation_empty');
    const deadline = new Date(Date.now() + Number(r.mill_confirm_hours) * 3600e3).toISOString();
    await client.query(
      `UPDATE procurement.sourcing_allocation SET state = 'pending_mill', mill_deadline = $2 WHERE round_id = $1 AND state = 'proposed'`,
      [r.round_id, deadline],
    );
    await client.query(
      `UPDATE procurement.sourcing_round SET status = 'awaiting_mills', exporter_confirmed_at = now(), updated_at = now() WHERE round_id = $1`,
      [r.round_id],
    );
    await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
    return { status: 'awaiting_mills', mills: n, mill_deadline: deadline };
  });
  res.json(out);
}));

/**
 * POST /ricetrade/rounds/:id/follow-up — ผู้ส่งออกเปิดรอบเพิ่มสำหรับส่วนที่ขาด
 * หยงเดิม ค่านายหน้า/บรรจุ/การชำระ/เกณฑ์หักราคาเดิม · เปิดรับข้อเสนอทันที (ผู้ส่งออกเป็นผู้เปิดจึงไม่ต้องตอบรับอีก)
 * body: { quantity? (ไม่เกินส่วนที่ขาด, ค่าเริ่มต้น = ส่วนที่ขาด), delivery_from?, delivery_to?, duration_minutes,
 *         mill_confirm_hours?, receiving_point_id? (ค่าเริ่มต้น = จุดเดิม), vessel_note? }
 */
router.post('/rounds/:id/follow-up', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const out = await db(req, async (client) => {
    const who = await loadMe(client, me);
    need(who, 'exporter');
    const p = await lockRound(client, req.params.id);
    if (p.exporter_org_id !== me) fail(404, 'round_not_found');
    if (!followUpEligible(p)) fail(409, 'round_not_follow_up_eligible', { current_status: p.status });
    const dup = (await client.query(
      `SELECT round_no FROM procurement.sourcing_round WHERE parent_round_id = $1 AND status <> 'cancelled' LIMIT 1`, [p.round_id],
    )).rows[0];
    if (dup) fail(409, 'follow_up_exists', { round_no: dup.round_no });
    const accepted = Number((await client.query(
      `SELECT COALESCE(SUM(quantity), 0) AS q FROM procurement.sourcing_allocation WHERE round_id = $1 AND state = 'accepted'`, [p.round_id],
    )).rows[0].q);
    const shortfall = RS.r2(Number(p.quantity) - accepted);
    if (!(shortfall > 0)) fail(409, 'no_shortfall');
    const qty = b.quantity === undefined || b.quantity === null || b.quantity === '' ? shortfall : Number(b.quantity);
    if (!(qty > 0) || qty > shortfall + 1e-9) fail(400, 'invalid_follow_up_quantity', { max: shortfall });

    const ymd = (d) => (d instanceof Date ? new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10) : String(d).slice(0, 10));
    const today = todayBkk();
    let from = str(b.delivery_from) || ymd(p.delivery_from);
    const to = str(b.delivery_to) || ymd(p.delivery_to);
    if (!b.delivery_from && from < today) from = today;
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to || from < today) fail(400, 'invalid_delivery_window');
    const duration = Number(b.duration_minutes);
    if (!Number.isInteger(duration) || duration < 5 || duration > 43200) fail(400, 'invalid_duration_minutes', { min: 5, max: 43200 });
    const confirmHours = b.mill_confirm_hours === undefined ? Number(p.mill_confirm_hours) : Number(b.mill_confirm_hours);
    if (!Number.isInteger(confirmHours) || confirmHours < 1 || confirmHours > 336) fail(400, 'invalid_mill_confirm_hours');
    const vessel = b.vessel_note === undefined ? p.vessel_note : (str(b.vessel_note) || null);
    if (vessel && vessel.length > 500) fail(400, 'invalid_vessel');

    const pointId = str(b.receiving_point_id) || p.receiving_point_id;
    if (!pointId || !UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
    const pt = (await client.query(
      'SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me],
    )).rows[0];
    if (!pt) fail(400, 'receiving_point_not_found');

    // หยงต้องยังเป็นสมาชิกที่ใช้งานได้ (รายได้ของแพลตฟอร์มมาจากค่าสมาชิกหยง) — ความต้องการที่ผู้ซื้อเปิดเองไม่มีหยง
    if (p.broker_org_id) {
      const broker = await loadMe(client, p.broker_org_id);
      if (!broker.roles.broker) fail(409, 'broker_not_available');
      if (!broker.membership || !broker.membership.active) fail(409, 'broker_membership_inactive_for_exporter');
    }

    const startsAt = new Date();
    const closesAt = new Date(startsAt.getTime() + duration * 60e3);
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_round
         (round_no, broker_org_id, exporter_org_id, spec_id, product_description, quantity, quantity_unit, delivery_from, delivery_to,
          vessel_note, packaging, payment_terms, deduction_terms, commission_type, commission_value, min_lot, max_mills,
          max_share_percent, duration_minutes, mill_confirm_hours, receiving_point_id, receiving_snapshot, delivery_address,
          delivery_province, status, starts_at, closes_at, exporter_accepted_at, parent_round_id, opened_by,
          buyer_type, product_form, rice_type, variety, target_price, price_basis_pref, supplier_types, allocation_method,
          contract_kind, finance_required)
       VALUES ('RS-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, LEAST($15::numeric, $5::numeric), $16, $17, $18, $19,
               $20, procurement.receiving_point_snapshot($20), $21, $22, 'open', $23, $24, now(), $25, 'exporter',
               $26, $27, $28, $29, $30, $31, $32, $33, $34, $35)
       RETURNING round_id, round_no, status, starts_at, closes_at, quantity`,
      [p.broker_org_id, me, p.spec_id, p.product_description, qty, p.quantity_unit, from, to, vessel, p.packaging,
        p.payment_terms, p.deduction_terms, p.commission_type, p.commission_value, p.min_lot, p.max_mills, p.max_share_percent,
        duration, confirmHours, pt.point_id, pt.address, pt.province, startsAt.toISOString(), closesAt.toISOString(), p.round_id,
        p.buyer_type, p.product_form, p.rice_type, p.variety, p.target_price, p.price_basis_pref, p.supplier_types,
        p.allocation_method, p.contract_kind, p.finance_required],
    )).rows[0];
    // รอบเพิ่มใช้สเปค มาตรฐาน เงื่อนไขเดิมของรอบหลัก (grant_market_standard_all_buyers.sql)
    row.market_request_id = await MA.copyTermsToRound(client, p.round_id, row);
    await logAccess(client, 'write', 'procurement.sourcing_round', row.round_id);
    return { ...row, parent_round_no: p.round_no, shortfall };
  });
  res.status(201).json(out);
}));

// ---------------------------------------------------------------- ผู้ส่งออก: จุดรับข้าว (procurement.receiving_point เดียวกับสหกรณ์)

const pointParams = (v) => [v.name, v.address, v.province, v.lat, v.lng, v.days, v.openTime, v.closeTime, v.maxVehicle,
  v.maxGross, v.hasWeighbridge, v.hasForklift, v.unload, v.contactName, v.phone, v.notes, v.isDefault];

router.get('/receiving-points', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    return (await client.query(
      `SELECT ${POINT_COLUMNS} FROM procurement.receiving_point WHERE org_id = $1 AND active ORDER BY is_default DESC, name`, [me],
    )).rows;
  });
  res.json(out);
}));

router.post('/receiving-points', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const p = readReceivingPoint(req.body);
  if (p.error) fail(400, p.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const count = (await client.query('SELECT count(*)::int AS n FROM procurement.receiving_point WHERE org_id = $1 AND active', [me])).rows[0].n;
    const v = { ...p.value, isDefault: p.value.isDefault || count === 0 };
    if (v.isDefault) await client.query('UPDATE procurement.receiving_point SET is_default = false WHERE org_id = $1 AND is_default', [me]);
    const row = (await client.query(
      `INSERT INTO procurement.receiving_point
         (org_id, name, address, province, lat, lng, receiving_days, open_time, close_time, max_vehicle,
          max_gross_tons, has_weighbridge, has_forklift, unload_tons_per_day, contact_name, contact_phone, notes, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING ${POINT_COLUMNS}`,
      [me, ...pointParams(v)],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.receiving_point', row.point_id);
    return row;
  });
  res.status(201).json(out);
}));

router.put('/receiving-points/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'receiving_point_not_found');
  const p = readReceivingPoint(req.body);
  if (p.error) fail(400, p.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    const cur = (await client.query(
      'SELECT is_default FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [req.params.id, me],
    )).rows[0];
    if (!cur) fail(404, 'receiving_point_not_found');
    const v = { ...p.value, isDefault: p.value.isDefault || cur.is_default };
    if (v.isDefault && !cur.is_default) await client.query('UPDATE procurement.receiving_point SET is_default = false WHERE org_id = $1 AND is_default', [me]);
    return (await client.query(
      `UPDATE procurement.receiving_point SET
         name = $3, address = $4, province = $5, lat = $6, lng = $7, receiving_days = $8, open_time = $9, close_time = $10,
         max_vehicle = $11, max_gross_tons = $12, has_weighbridge = $13, has_forklift = $14, unload_tons_per_day = $15,
         contact_name = $16, contact_phone = $17, notes = $18, is_default = $19, updated_at = now()
       WHERE point_id = $1 AND org_id = $2 RETURNING ${POINT_COLUMNS}`, [req.params.id, me, ...pointParams(v)],
    )).rows[0];
  });
  res.json(out);
}));

router.post('/receiving-points/:id/deactivate', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'receiving_point_not_found');
  await db(req, async (client) => {
    const r = await client.query(
      `UPDATE procurement.receiving_point SET active = false, is_default = false, updated_at = now()
        WHERE point_id = $1 AND org_id = $2 AND active`, [req.params.id, me],
    );
    if (!r.rowCount) fail(404, 'receiving_point_not_found');
  });
  res.json({ active: false });
}));

// ---------------------------------------------------------------- โรงสี

router.get('/market', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    const who = await loadMe(client, me);
    need(who, 'supplier');
    await RS.sweep(client);
    const rows = (await client.query(
      `SELECT ${ROUND_COLS}, o.offer_id AS my_offer_id, o.price_basis AS my_price_basis, o.unit_price AS my_unit_price,
              o.max_qty AS my_max_qty, o.min_qty AS my_min_qty, o.origin_address AS my_origin_address,
              o.origin_province AS my_origin_province, o.note AS my_note, o.status AS my_offer_status, o.lot_id AS my_lot_id,
              o.listing_id AS my_listing_id, o.registration_doc_id AS my_registration_doc_id, o.quality_declared AS my_quality_declared, o.technical_status AS my_technical_status
         FROM ${ROUND_FROM}
         LEFT JOIN procurement.sourcing_offer o ON o.round_id = r.round_id AND o.mill_org_id = $1
        WHERE r.status = 'open' AND r.exporter_org_id <> $1
          AND ((r.procurement_method IN ('open', 'reverse_auction') AND NOT r.invite_only AND r.supplier_types && $2::text[])
            OR ((r.procurement_method = 'invited' OR r.invite_only) AND EXISTS (SELECT 1 FROM procurement.sourcing_round_invite i WHERE i.round_id = r.round_id AND i.supplier_org_id = $1)))
        ORDER BY r.closes_at`, [me, who.supplier_types],
    )).rows;
    const out = [];
    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      out.push({ ...shape(r, 'mill'), ...(r.procurement_method === 'reverse_auction' ? await auctionView(client, r.round_id, me) : {}) });
    }
    return out;
  });
  res.json(out);
}));

function readOffer(b) {
  const v = {
    basis: str(b.price_basis) || 'ex_mill', price: Number(b.unit_price), maxQty: Number(b.max_qty), minQty: Number(b.min_qty || 0),
    origin: str(b.origin_address), province: str(b.origin_province), note: str(b.note) || null, lotId: str(b.lot_id) || null,
    listingId: str(b.listing_id) || null, regDocId: str(b.registration_doc_id) || null, quality: b.quality_declared && typeof b.quality_declared === 'object' && !Array.isArray(b.quality_declared) ? b.quality_declared : {},
  };
  if (v.lotId && !UUID_RE.test(v.lotId)) fail(400, 'lot_not_found');
  if (v.listingId && !UUID_RE.test(v.listingId)) fail(400, 'listing_not_found');
  if (Object.keys(v.quality).length > 30) fail(400, 'invalid_quality_declared');
  for (const [k, raw] of Object.entries(v.quality)) {
    if (!/^[A-Za-z0-9_]{1,20}$/.test(k)) fail(400, 'invalid_quality_declared', { key: k });
    if (raw === null || raw === '') { delete v.quality[k]; continue; } // eslint-disable-line no-continue
    if (!Number.isFinite(Number(raw))) fail(400, 'invalid_quality_declared', { key: k });
    v.quality[k] = Number(raw);
  }
  if (!['ex_mill', 'delivered'].includes(v.basis)) fail(400, 'invalid_price_basis');
  if (!(v.price > 0) || v.price > 1e7) fail(400, 'invalid_unit_price');
  if (!(v.maxQty > 0)) fail(400, 'invalid_max_qty');
  if (!(v.minQty >= 0) || v.minQty > v.maxQty) fail(400, 'invalid_min_qty');
  if (v.origin.length < 5 || v.origin.length > 500) fail(400, 'invalid_origin_address');
  if (v.province.length < 2 || v.province.length > 100) fail(400, 'invalid_origin_province');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  return v;
}

router.put('/rounds/:id/offer', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = readOffer(req.body || {});
  // ธุรกรรมเดียว: ล็อกรอบ → ตรวจ → (ขยายเวลาประมูล) → บันทึกข้อเสนอ + ประวัติราคา
  const out = await db(req, async (client) => txn(client, async () => {
    const who = await loadMe(client, me);
    need(who, 'supplier');
    const r = await lockRound(client, req.params.id);
    if (['direct', 'framework'].includes(r.procurement_method)) fail(409, 'direct_purchase_no_offers');
    if (r.status !== 'open') fail(409, 'round_not_open', { current_status: r.status });
    if (new Date(r.starts_at).getTime() > Date.now()) fail(409, 'round_not_started', { starts_at: r.starts_at });
    if (new Date(r.closes_at).getTime() <= Date.now()) fail(409, 'round_closed');
    if (r.broker_org_id === me || r.exporter_org_id === me) fail(409, 'cannot_offer_own_round');
    const as = await offerAs(client, who, r);
    if (!as) fail(403, (r.invite_only || ['invited', 'direct', 'framework'].includes(r.procurement_method)) ? 'not_invited' : 'supplier_type_not_invited', { supplier_types: r.supplier_types });
    const isRice = r.commodity_domain === 'rice' || !r.commodity_id
      || (await client.query(`SELECT domain FROM procurement.commodity WHERE commodity_id = $1`, [r.commodity_id])).rows[0].domain === 'rice';
    if (v.lotId && !isRice) fail(400, 'lot_not_for_commodity');
    if (v.listingId) {
      const l = (await client.query('SELECT * FROM procurement.supply_listing WHERE listing_id = $1 AND org_id = $2', [v.listingId, me])).rows[0];
      if (!l || l.status === 'closed') fail(400, 'listing_not_found');
      if (l.commodity_id !== r.commodity_id) fail(409, 'listing_commodity_mismatch');
      // F3: ไม่ให้เสนอเกินปริมาณที่ประกาศไว้ (พร้อมขาย + กำลังผลิต)
      const cap = Number(l.available_tons) + Number(l.expected_tons || 0);
      if (v.maxQty > cap + 1e-9) fail(409, 'exceeds_listing', { available_tons: Number(l.available_tons), expected_tons: Number(l.expected_tons || 0) });
    }
    // ปุ๋ย P2: สินค้าที่ต้องมีเอกสารกำกับ — ใบอนุญาตที่ใช้ได้ + อ้างทะเบียนผลิตภัณฑ์ของสินค้านี้ที่ใช้ได้
    const compReq = !!r.commodity_id && (await client.query('SELECT compliance_required FROM procurement.commodity WHERE commodity_id = $1', [r.commodity_id])).rows[0].compliance_required;
    const regDocId = compReq ? (await SC.checkSupplier(client, me, r.commodity_id, v.regDocId)).registration.doc_id : null;
    const reqKeys = new Set((r.quality_requirements || []).map((q) => q.key));
    const badKey = Object.keys(v.quality).find((k) => !reqKeys.has(k));
    if (badKey) fail(400, 'invalid_quality_declared', { key: badKey });
    // ประมูลลดราคา: เทียบกันด้วยราคาส่งถึงจุดรับ · ราคาใหม่ต้องต่ำกว่าราคาเดิมของตนอย่างน้อยขั้นต่ำที่ประกาศ
    let extendTo = null;
    if (r.procurement_method === 'reverse_auction') {
      if (v.basis !== 'delivered') fail(400, 'auction_requires_delivered_price');
      const prev = (await client.query(
        `SELECT unit_price FROM procurement.sourcing_offer WHERE round_id = $1 AND mill_org_id = $2 AND status = 'active'`, [r.round_id, me],
      )).rows[0];
      if (prev && v.price > RS.r2(Number(prev.unit_price) - Number(r.auction_min_decrement)) + 1e-9) {
        fail(409, 'bid_not_lower', { max_allowed: RS.r2(Number(prev.unit_price) - Number(r.auction_min_decrement)), current: Number(prev.unit_price) });
      }
      const ext = Number(r.auction_extend_minutes) * 60e3;
      if (new Date(r.closes_at).getTime() - Date.now() < ext) {
        extendTo = new Date(Date.now() + ext).toISOString();
        await client.query('UPDATE procurement.sourcing_round SET closes_at = $2, updated_at = now() WHERE round_id = $1', [r.round_id, extendTo]);
      }
    }
    if (v.lotId) {
      // ห้ามเสนอขายเกิน Free Stock · ชนิด/รูปแบบข้าวต้องตรงกับความต้องการ · ล็อตไม่ผ่านคุณภาพเสนอไม่ได้
      const lot = (await client.query(
        'SELECT * FROM procurement.rice_lot WHERE lot_id = $1 AND supplier_org_id = $2', [v.lotId, me],
      )).rows[0];
      if (!lot) fail(400, 'lot_not_found');
      if (lot.status !== 'active') fail(409, 'lot_closed');
      if (lot.quality_status === 'failed') fail(409, 'lot_quality_failed');
      if (lot.product_form !== r.product_form) fail(409, 'lot_form_mismatch', { required: r.product_form, lot: lot.product_form });
      if (r.rice_type && lot.rice_type !== r.rice_type) fail(409, 'lot_rice_type_mismatch', { required: r.rice_type, lot: lot.rice_type });
      if (v.maxQty > RL.freeOf(lot) + 1e-9) fail(409, 'offer_exceeds_free_stock', { free_stock: RL.freeOf(lot) });
    }
    // แก้ข้อเสนอ = ผู้ซื้อต้องประเมินเทคนิคใหม่
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_offer
         (round_id, mill_org_id, price_basis, unit_price, max_qty, min_qty, origin_address, origin_province, note, lot_id, supplier_type,
          listing_id, quality_declared, registration_doc_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (round_id, mill_org_id) DO UPDATE SET
         price_basis = EXCLUDED.price_basis, unit_price = EXCLUDED.unit_price, max_qty = EXCLUDED.max_qty, min_qty = EXCLUDED.min_qty,
         origin_address = EXCLUDED.origin_address, origin_province = EXCLUDED.origin_province, note = EXCLUDED.note,
         lot_id = EXCLUDED.lot_id, supplier_type = EXCLUDED.supplier_type, listing_id = EXCLUDED.listing_id,
         quality_declared = EXCLUDED.quality_declared, registration_doc_id = EXCLUDED.registration_doc_id, status = 'active', technical_status = 'pending', technical_note = NULL,
         technical_at = NULL, updated_at = now()
       RETURNING offer_id, status`,
      [r.round_id, me, v.basis, v.price, v.maxQty, v.minQty, v.origin, v.province, v.note, v.lotId, as, v.listingId, JSON.stringify(v.quality), regDocId],
    )).rows[0];
    await client.query(
      'INSERT INTO procurement.sourcing_offer_bid (offer_id, round_id, unit_price, max_qty, price_basis, extended_to) VALUES ($1, $2, $3, $4, $5, $6)',
      [row.offer_id, r.round_id, v.price, v.maxQty, v.basis, extendTo],
    );
    await logAccess(client, 'write', 'procurement.sourcing_offer', row.offer_id);
    return { ...row, closes_at: extendTo || r.closes_at, extended: !!extendTo };
  }));
  res.json(out);
}));

router.post('/rounds/:id/offer/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  await db(req, async (client) => {
    const r = await lockRound(client, req.params.id);
    if (r.status !== 'open' || new Date(r.closes_at).getTime() <= Date.now()) fail(409, 'round_closed');
    const x = await client.query(
      `UPDATE procurement.sourcing_offer SET status = 'withdrawn', updated_at = now() WHERE round_id = $1 AND mill_org_id = $2 AND status = 'active'`,
      [r.round_id, me],
    );
    if (!x.rowCount) fail(404, 'offer_not_found');
  });
  res.json({ status: 'withdrawn' });
}));

router.get('/allocations/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const ids = (await client.query('SELECT DISTINCT round_id FROM procurement.sourcing_allocation WHERE mill_org_id = $1', [me]))
      .rows.map((x) => x.round_id);
    if (ids.length) await RS.sweep(client, { roundIds: ids });
    const rows = (await client.query(
      `SELECT a.allocation_id, a.round_id, a.quantity, a.price_basis, a.unit_price, a.state, a.mill_deadline, a.mill_decided_at,
              a.decision_note, po.po_number, r.round_no, r.product_description, r.quantity_unit, r.status AS round_status,
              to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
              r.delivery_address, r.delivery_province, r.receiving_snapshot, r.packaging, r.payment_terms, r.deduction_terms,
              r.commission_type, r.commission_value, e.org_name AS exporter_name, b.org_name AS broker_name,
              r.buyer_type, r.product_form, r.rice_type, a.lot_id, a.lot_reserved, ${DELIVERY_SUMS},
              r.grade, r.procurement_method, r.original_unit, r.original_quantity, r.quality_requirements,
              (SELECT c.compliance_required FROM procurement.commodity c WHERE c.commodity_id = r.commodity_id) AS compliance_required,
              -- L1: คำสั่งขนส่งของใบสั่งซื้อนี้ + เที่ยวรถที่ใช้อ้างตอนบันทึกการส่งมอบได้
              (SELECT json_build_object('order_id', t.order_id, 'order_no', t.order_no, 'status', t.status, 'carrier_name', co.org_name, 'shipper_role', t.shipper_role,
                      'trips', (SELECT COALESCE(json_agg(json_build_object('trip_id', x.trip_id, 'trip_seq', x.trip_seq, 'status', x.status,
                                  'planned_date', to_char(x.planned_date, 'YYYY-MM-DD'), 'planned_tons', x.planned_tons, 'vehicle', x.vehicle_snapshot,
                                  'driver', x.driver_snapshot, 'delivery_id', x.delivery_id) ORDER BY x.trip_seq), '[]'::json)
                                  FROM procurement.transport_trip x WHERE x.order_id = t.order_id AND x.status <> 'cancelled'))
                 FROM procurement.transport_order t LEFT JOIN identity.organization co ON co.org_id = t.carrier_org_id
                WHERE t.allocation_id = a.allocation_id AND t.status <> 'cancelled') AS transport,
              (SELECT c.name_th FROM procurement.commodity c WHERE c.commodity_id = r.commodity_id) AS commodity_name,
              (SELECT c.domain FROM procurement.commodity c WHERE c.commodity_id = r.commodity_id) AS commodity_domain
         FROM procurement.sourcing_allocation a
         JOIN procurement.sourcing_round r ON r.round_id = a.round_id
         JOIN identity.organization e ON e.org_id = r.exporter_org_id
         LEFT JOIN identity.organization b ON b.org_id = r.broker_org_id
         LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
        WHERE a.mill_org_id = $1 AND a.state <> 'proposed'
        ORDER BY a.created_at DESC LIMIT 200`, [me],
    )).rows;
    // เที่ยวส่งมอบของผู้ขายรายนี้ (ใบชั่ง · ภาพ · ผลตรวจ) — ใช้บันทึกใบชั่งต้นทางและดูผลรับของผู้ซื้อ
    const byAlloc = new Map();
    for (const rid of [...new Set(rows.filter((a) => a.po_number).map((a) => a.round_id))]) {
      // eslint-disable-next-line no-await-in-loop
      for (const d of await deliveryRows(client, rid, me)) {
        if (!byAlloc.has(d.allocation_id)) byAlloc.set(d.allocation_id, []);
        byAlloc.get(d.allocation_id).push(d);
      }
    }
    return rows.map((a) => ({ ...a, commission_amount: commissionOf(a, a.quantity, a.unit_price), deliveries: byAlloc.get(a.allocation_id) || [] }));
  });
  res.json(out);
}));

router.post('/allocations/:id/decision', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'allocation_not_found');
  const accept = req.body && req.body.accept === true;
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  if (!accept && !note) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const a = (await client.query(
      'SELECT allocation_id, round_id, lot_id, quantity FROM procurement.sourcing_allocation WHERE allocation_id = $1 AND mill_org_id = $2', [req.params.id, me],
    )).rows[0];
    if (!a) fail(404, 'allocation_not_found');
    await client.query('BEGIN');
    try {
      await client.query('SELECT 1 FROM procurement.sourcing_round WHERE round_id = $1 FOR UPDATE', [a.round_id]);
      const cur = (await client.query(
        'SELECT state, mill_deadline FROM procurement.sourcing_allocation WHERE allocation_id = $1 FOR UPDATE', [a.allocation_id],
      )).rows[0];
      if (cur.state !== 'pending_mill') fail(409, 'allocation_not_pending', { state: cur.state });
      if (new Date(cur.mill_deadline).getTime() <= Date.now()) fail(409, 'decision_deadline_passed');
      if (accept) {
        // ปุ๋ย P2: ตรวจเอกสารกำกับซ้ำก่อนออกใบสั่งซื้อ (อาจหมดอายุ/ถูกเพิกถอนหลังเสนอราคา)
        const cx = (await client.query(
          `SELECT r.commodity_id, o.registration_doc_id, COALESCE(cm.compliance_required, false) AS req
             FROM procurement.sourcing_allocation x JOIN procurement.sourcing_round r ON r.round_id = x.round_id
             JOIN procurement.sourcing_offer o ON o.offer_id = x.offer_id LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
            WHERE x.allocation_id = $1`, [a.allocation_id],
        )).rows[0];
        if (cx.req) await SC.checkSupplier(client, me, cx.commodity_id, cx.registration_doc_id);
      }
      if (accept && a.lot_id) {
        // จองสต็อกจากล็อตแบบ atomic — Free Stock ไม่พอ (ขายให้ที่อื่นไปแล้ว) = ยืนยันไม่ได้ ต้องปรับสต็อกหรือปฏิเสธ
        await RL.move(client, a.lot_id, 'reserve', {
          qty: Number(a.quantity), refType: 'sourcing_allocation', refId: a.allocation_id, actorId: me, reason: 'ยืนยันปริมาณที่ได้รับจัดสรร',
        });
        await client.query('UPDATE procurement.sourcing_allocation SET lot_reserved = quantity WHERE allocation_id = $1', [a.allocation_id]);
      }
      if (accept) {
        // เสนอจากสินค้าที่ประกาศไว้ (F2): หักปริมาณพร้อมขายของประกาศ (ไม่ต่ำกว่า 0) — ผู้ขายปรับประกาศเองได้ภายหลัง
        const ol = (await client.query(
          `SELECT o.listing_id FROM procurement.sourcing_allocation x JOIN procurement.sourcing_offer o ON o.offer_id = x.offer_id WHERE x.allocation_id = $1`,
          [a.allocation_id],
        )).rows[0];
        if (ol && ol.listing_id) {
          // F3: ห้ามขายเกินที่ประกาศ — ตัดจากพร้อมขายก่อน ส่วนที่เกินตัดจากกำลังผลิต (หน่วยเดิมปรับตามสัดส่วน)
          const l = (await client.query('SELECT * FROM procurement.supply_listing WHERE listing_id = $1 FOR UPDATE', [ol.listing_id])).rows[0];
          const q = Number(a.quantity);
          const av = Number(l.available_tons);
          const ex = Number(l.expected_tons || 0);
          if (q > av + ex + 1e-9) fail(409, 'exceeds_listing', { available_tons: av, expected_tons: ex });
          const fromAv = Math.min(q, av);
          const fromEx = RS.r2(q - fromAv);
          const scale = (qty, tons, take) => (Number(tons) > 0 && qty !== null ? Math.max(0, Number(qty) - (take * Number(qty)) / Number(tons)) : qty);
          await client.query(
            `UPDATE procurement.supply_listing SET available_qty = $2, available_tons = $3, expected_qty = $4, expected_tons = $5, updated_at = now()
              WHERE listing_id = $1`,
            [l.listing_id, scale(l.available_qty, av, fromAv), Math.max(0, av - fromAv),
              l.expected_tons === null ? null : scale(l.expected_qty, ex, fromEx), l.expected_tons === null ? null : Math.max(0, ex - fromEx)],
          );
        }
      }
      await client.query(
        `UPDATE procurement.sourcing_allocation SET state = $2, mill_decided_at = now(), decision_note = $3 WHERE allocation_id = $1`,
        [a.allocation_id, accept ? 'accepted' : 'declined', note],
      );
      const result = accept ? await RS.finalizeIfDone(client, a.round_id) : await RS.afterMillDecline(client, a.round_id);
      await logAccess(client, 'write', 'procurement.sourcing_allocation', a.allocation_id);
      await client.query('COMMIT');
      return { state: accept ? 'accepted' : 'declined', round: result };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    }
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ซื้อ: เปิดความต้องการซื้อเอง (ไม่ผ่านหยง)

/**
 * POST /ricetrade/requirements — ผู้ซื้อ (บทบาท Buyer: ผู้ส่งออกหรือผู้ซื้อในประเทศ) เปิดความต้องการซื้อ → เปิดรับข้อเสนอทันที
 * (หรือตาม starts_at) · ไม่มีค่านายหน้า · ค่าเริ่มต้นจัดสรรด้วยคะแนนจับคู่ · ต้องเลือกจุดรับข้าวของตน
 * body: เหมือน POST /rounds (ยกเว้น exporter_org_id/ค่านายหน้า) + receiving_point_id + buyer_type, product_form, rice_type,
 *       variety, target_price, price_basis_pref, supplier_types[], allocation_method, contract_kind, schedule[], finance_required, notes
 */
/**
 * ระบบจัดซื้อสินค้าเกษตร F2 (grant_feed_procurement_f2.sql): สินค้า · เกรด · หน่วย · วิธีจัดซื้อ · ข้อกำหนดคุณภาพ · ผู้ขายที่เชิญ
 * คืน { com, isRice, tons, ... } — ปริมาณเก็บเป็นตันเสมอ (เก็บหน่วย/ปริมาณต้นฉบับไว้ด้วย)
 */
const PROCUREMENT_METHODS = ['open', 'invited', 'reverse_auction'];
/** ข้อกำหนดคุณภาพเฉพาะผู้ซื้อ: อ้างค่าตรวจในแม่แบบของสินค้า (ชื่อ/หน่วยมาจากแม่แบบ) · ไม่ส่งมา = ใช้ทุกค่าของแม่แบบ (ข้าว = ไม่มี)
 *  ใช้กับความต้องการซื้อ (F2) และสัญญาระยะยาว (routes/ricefa.js) */
function readQualityRequirements(com, input, isRice = com.domain === 'rice') {
  const out = [];
  const params = (com.spec && com.spec.parameters) || [];
  const byKey = new Map(params.map((x) => [x.key, x]));
  const list = Array.isArray(input) ? input : (isRice ? [] : params);
  if (list.length > 30) fail(400, 'invalid_quality_requirements');
  for (const q of list) {
    const base = byKey.get(str(q && q.key));
    if (!base) fail(400, 'invalid_quality_requirements', { key: q && q.key });
    const min = optNum(q.min);
    const max = optNum(q.max);
    const target = optNum(q.target);
    if ((min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max)) || (min !== null && max !== null && min > max)) {
      fail(400, 'invalid_quality_range', { key: base.key });
    }
    if (target !== null && (!Number.isFinite(target) || (min !== null && target < min) || (max !== null && target > max))) fail(400, 'invalid_quality_target', { key: base.key });
    // F3: สูตรหักราคา/เกณฑ์ปฏิเสธต่อค่าตรวจ (ประกาศให้ผู้ขายเห็นก่อนเสนอราคา) — ใช้ตอนตรวจรับรายเที่ยว
    const rule = DQ.readDeductionRule(q, base.key, min, max);
    out.push({ key: base.key, name: base.name, unit: base.unit, min, max, target, method: base.method || null, required: q.required !== false, ...rule });
  }
  return out;
}

async function readProcurement(client, me, b) {
  const cid = str(b.commodity_id);
  const com = cid ? await CM.loadCommodity(client, cid)
    : await CM.loadCommodity(client, (await client.query(`SELECT commodity_id FROM procurement.commodity WHERE code = 'RICE'`)).rows[0].commodity_id);
  const isRice = com.domain === 'rice';
  const p = {
    com, isRice, grade: str(b.grade) || null, unit: str(b.unit_code) || 'ton', method: str(b.procurement_method) || 'open',
    technical: b.technical_eval === true, decrement: optNum(b.auction_min_decrement), extend: optNum(b.auction_extend_minutes),
    invited: Array.isArray(b.invited_org_ids) ? [...new Set(b.invited_org_ids.map(String))] : [], quality: [],
  };
  if (p.grade && p.grade.length > 80) fail(400, 'invalid_grade');
  if (!PROCUREMENT_METHODS.includes(p.method)) fail(400, 'invalid_procurement_method', { allowed: PROCUREMENT_METHODS });
  const qty = Number(b.quantity);
  if (!(qty > 0)) fail(400, 'invalid_quantity');
  p.originalQty = qty;
  p.tons = CM.toTons(com, p.unit, qty);
  if (p.method === 'reverse_auction') {
    if (!(p.decrement > 0 && p.decrement < 1e6)) fail(400, 'invalid_auction_decrement');
    if (p.extend === null) p.extend = 5;
    if (!Number.isInteger(p.extend) || p.extend < 1 || p.extend > 60) fail(400, 'invalid_auction_extend_minutes');
  } else { p.decrement = null; p.extend = null; }
  if (p.method === 'invited') {
    if (!p.invited.length || p.invited.length > 50 || !p.invited.every((x) => UUID_RE.test(x))) fail(400, 'invited_suppliers_required');
    if (p.invited.includes(me)) fail(400, 'invalid_invited_supplier');
    const ok = (await client.query(
      `SELECT count(DISTINCT o.org_id)::int AS n FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id
        WHERE o.org_id = ANY($1::uuid[]) AND o.kyb_status = 'Verified' AND r.status = 'Verified' AND r.role_type = ANY($2::text[])`,
      [p.invited, SUPPLIER_TYPES],
    )).rows[0].n;
    if (ok !== p.invited.length) fail(400, 'invalid_invited_supplier');
  } else p.invited = [];
  p.quality = readQualityRequirements(com, b.quality_requirements, isRice);
  return p;
}

/** สร้างความต้องการซื้อ (ใช้กับ POST /requirements และการเผยแพร่พยากรณ์ใน routes/ricecommodity.js) — ผู้เรียกตรวจบทบาทผู้ซื้อแล้ว */
async function createRequirement(client, me, b, { forecastId = null } = {}) {
  const p = await readProcurement(client, me, b);
  const product = str(b.product_description) || `${p.com.name_th}${p.grade ? ` ${p.grade}` : ''}`;
  const v = readRound({ ...b, quantity: p.tons, product_description: product, exporter_org_id: me, commission_type: 'per_ton', commission_value: 0 });
  const x = readBuyerExtras(b, { defaultMethod: 'score', isRice: p.isRice, domain: p.com.domain });
  const sched = checkSchedule(x, v);
  const pointId = str(b.receiving_point_id);
  if (!UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
  const specId = v.specId || (p.isRice ? null : p.com.spec_id || null);
  if (v.specId) {
    const sp = (await client.query(`SELECT 1 FROM procurement.product_spec WHERE spec_id = $1 AND status = 'active'`, [v.specId])).rows[0];
    if (!sp) fail(400, 'spec_not_active');
  }
  const pt = (await client.query(
    'SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me],
  )).rows[0];
  if (!pt) fail(400, 'receiving_point_not_found');
  const startsAt = v.startsAt && v.startsAt.getTime() > Date.now() ? v.startsAt : new Date();
  const closesAt = new Date(startsAt.getTime() + v.duration * 60e3);
  // สหกรณ์รายเดียว: ทีมงานต้องอนุมัติการเปิดตลาดทุกครั้ง (grant_market_open_approval.sql) — รอบรอที่ pending_approval
  //   ผู้ขายยังไม่เห็น · อนุมัติแล้วเริ่มตอนอนุมัติ (หรือเวลาเริ่มที่ขอถ้ายังไม่ถึง) และเปิดนาน duration_minutes ตามที่ขอ
  const needApproval = await MA.needsApproval(client, me);
  const row = (await client.query(
    `INSERT INTO procurement.sourcing_round
       (round_no, broker_org_id, exporter_org_id, spec_id, product_description, quantity, delivery_from, delivery_to,
        vessel_note, packaging, payment_terms, deduction_terms, commission_type, commission_value, min_lot, max_mills,
        max_share_percent, duration_minutes, mill_confirm_hours, receiving_point_id, receiving_snapshot, delivery_address,
        delivery_province, status, starts_at, closes_at, exporter_accepted_at, opened_by, buyer_type, product_form, rice_type,
        variety, target_price, price_basis_pref, supplier_types, allocation_method, contract_kind, finance_required, notes,
        commodity_id, grade, original_unit, original_quantity, procurement_method, quality_requirements, technical_eval,
        auction_min_decrement, auction_extend_minutes, forecast_id)
     VALUES ('RQ-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
             NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'per_ton', 0, $11, $12, $13, $14, $15,
             $16, procurement.receiving_point_snapshot($16), $17, $18, CASE WHEN $42 THEN 'pending_approval' ELSE 'open' END,
             CASE WHEN $42 THEN NULL ELSE $19::timestamptz END, CASE WHEN $42 THEN NULL ELSE $20::timestamptz END,
             CASE WHEN $42 THEN NULL ELSE now() END, 'buyer',
             $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31,
             $32, $33, $34, $35, $36, $37, $38, $39, $40, $41)
     RETURNING round_id, round_no, status, starts_at, closes_at, quantity`,
    [me, specId, v.product, v.quantity, v.from, v.to, v.vessel, v.packaging, v.payment, v.deduction, v.minLot, v.maxMills,
      v.maxShare, v.duration, v.confirmHours, pt.point_id, pt.address, pt.province, startsAt.toISOString(), closesAt.toISOString(),
      x.buyerType, x.form, x.riceType, x.variety, x.target, x.basisPref, x.supplierTypes, x.method, x.contractKind, x.finance, x.notes,
      p.com.commodity_id, p.grade, p.unit, p.originalQty, p.method, JSON.stringify(p.quality), p.technical, p.decrement, p.extend, forecastId,
      needApproval],
  )).rows[0];
  if (!needApproval) {
    // ผู้ซื้อที่เปิดเองได้ก็ต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql) — ธุรกรรมเดียวกัน ไม่มีมาตรฐาน = ยกเลิกทั้งหมด
    const std = await MT.checkRequestStandards(client, { kind: 'sourcing_round', round_id: row.round_id }, { standardIds: b.market_standard_ids, standardFiles: b.market_standard_files });
    const q = await MA.recordDirectOpen(client, {
      kind: 'sourcing_round', orgId: me, roundId: row.round_id, startsAt: row.starts_at, closesAt: row.closes_at,
      conditions: Array.isArray(b.market_conditions) ? b.market_conditions : undefined, standards: std,
    });
    row.market_request_id = q.request_id;
  }
  if (needApproval) {
    row.approval_request = await MA.requestRound(client, {
      orgId: me, roundId: row.round_id, durationMinutes: v.duration, requestedStartsAt: v.startsAt && v.startsAt.getTime() > Date.now() ? v.startsAt.toISOString() : null,
      conditions: Array.isArray(b.market_conditions) ? b.market_conditions : undefined,
      standardIds: b.market_standard_ids, standardFiles: b.market_standard_files,
    });
  }
  for (const org of p.invited) {
    // eslint-disable-next-line no-await-in-loop
    await client.query('INSERT INTO procurement.sourcing_round_invite (round_id, supplier_org_id) VALUES ($1, $2)', [row.round_id, org]);
  }
  await insertSchedule(client, row.round_id, sched);
  await setTolerance(client, row.round_id, x);
  await logAccess(client, 'write', 'procurement.sourcing_round', row.round_id);
  return row;
}

/** POST /ricetrade/rounds/:id/withdraw — สหกรณ์ถอนความต้องการซื้อที่ยังรอทีมงานอนุมัติเปิดตลาด */
router.post('/rounds/:id/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'round_not_found');
  const out = await db(req, async (client) => txn(client, async () => {
    const q = (await client.query(
      `SELECT request_id FROM procurement.market_open_request WHERE round_id = $1 AND org_id = $2 AND status = 'pending'`, [req.params.id, me],
    )).rows[0];
    if (!q) fail(409, 'round_not_pending_approval');
    await MA.withdraw(client, q.request_id, me);
    await logAccess(client, 'write', 'procurement.sourcing_round', req.params.id);
    return { status: 'cancelled' };
  }));
  res.json(out);
}));

router.post('/requirements', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    return txn(client, () => createRequirement(client, me, req.body || {}));
  });
  res.status(201).json(out);
}));

/** GET /ricetrade/suppliers?commodity_id= — ผู้ซื้อ: ผู้ขายที่ผ่านการยืนยัน (สำหรับเชิญเฉพาะราย) · ผู้ที่ประกาศสินค้านั้นอยู่แสดงก่อน */
router.get('/suppliers', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const cid = str(req.query.commodity_id);
  if (cid && !UUID_RE.test(cid)) fail(400, 'commodity_not_found');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    return (await client.query(
      `SELECT o.org_id, o.org_name, array_agg(DISTINCT r.role_type) AS roles,
              COALESCE((SELECT SUM(l.available_tons) FROM procurement.supply_listing l WHERE l.org_id = o.org_id AND l.status = 'active'
                         AND ($2 = '' OR l.commodity_id::text = $2)), 0) AS listed_tons,
              (SELECT string_agg(DISTINCT l.province, ', ') FROM procurement.supply_listing l WHERE l.org_id = o.org_id AND l.status = 'active'
                         AND ($2 = '' OR l.commodity_id::text = $2)) AS provinces
         FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id
        WHERE o.kyb_status = 'Verified' AND r.status = 'Verified' AND r.role_type = ANY($3::text[]) AND o.org_id <> $1
          AND procurement.is_demo_org(o.org_id) = procurement.is_demo_org($1) -- องค์กรตัวอย่าง (DEMO) เห็นกันเองเท่านั้น
        GROUP BY o.org_id, o.org_name ORDER BY listed_tons DESC, o.org_name LIMIT 300`, [me, cid, SUPPLIER_TYPES],
    )).rows;
  });
  res.json(out);
}));

/**
 * POST /ricetrade/rounds/:id/offers/:offerId/technical — ผู้ซื้อประเมินเทคนิค { result: pass|fail, note }
 * ทำได้ระหว่างเปิดรับ (ยังไม่เห็นราคา) และขั้นจัดสรร · ขั้นจัดสรร: คำนวณผลจัดสรรใหม่ทันที (ไม่ผ่าน = ไม่จัดสรร)
 */
router.post('/rounds/:id/offers/:offerId/technical', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.offerId, 'offer_not_found');
  const result = str(req.body && req.body.result);
  const note = str(req.body && req.body.note) || null;
  if (!['pass', 'fail'].includes(result)) fail(400, 'invalid_technical_result');
  if (result === 'fail' && (!note || note.length < 2)) fail(400, 'reason_required');
  if (note && note.length > 500) fail(400, 'invalid_note');
  const out = await db(req, async (client) => txn(client, async () => {
    need(await loadMe(client, me), 'exporter');
    const r = await lockRound(client, req.params.id);
    if (r.exporter_org_id !== me) fail(404, 'round_not_found');
    if (!['open', 'allocating'].includes(r.status)) fail(409, 'round_not_evaluable', { current_status: r.status });
    const x = await client.query(
      `UPDATE procurement.sourcing_offer SET technical_status = $3, technical_note = $4, technical_at = now()
        WHERE offer_id = $2 AND round_id = $1 AND status = 'active'`, [r.round_id, req.params.offerId, result, note],
    );
    if (!x.rowCount) fail(404, 'offer_not_found');
    let realloc = null;
    if (r.status === 'allocating') {
      const a = await RS.proposeAllocation(client, r);
      realloc = { lines: a.lines.length, shortfall: a.shortfall };
    }
    await logAccess(client, 'write', 'procurement.sourcing_offer', req.params.offerId);
    return { technical_status: result, reallocated: realloc };
  }));
  res.json(out);
}));

/**
 * POST /ricetrade/direct-purchases — ผู้ซื้อซื้อตรงจากสินค้าที่ผู้ขายประกาศ
 * { listing_id, quantity, unit_code?, unit_price, price_basis: delivered|ex_mill, receiving_point_id, delivery_from, delivery_to,
 *   payment_terms?, packaging?, notes?, mill_confirm_hours? } → ผู้ขายยืนยัน/ปฏิเสธภายในเวลาที่กำหนด → ใบสั่งซื้อ (เหมือนรอบจัดหาปกติ)
 */
router.post('/direct-purchases', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const lid = str(b.listing_id);
  if (!UUID_RE.test(lid)) fail(400, 'listing_not_found');
  const price = Number(b.unit_price);
  const basis = str(b.price_basis) || 'delivered';
  if (!(price > 0 && price < 1e7)) fail(400, 'invalid_unit_price');
  if (!['delivered', 'ex_mill'].includes(basis)) fail(400, 'invalid_price_basis');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    return txn(client, async () => {
      const l = (await client.query(
        `SELECT l.*, o.kyb_status FROM procurement.supply_listing l JOIN identity.organization o ON o.org_id = l.org_id
          WHERE l.listing_id = $1 AND l.status = 'active' FOR UPDATE OF l`, [lid],
      )).rows[0];
      if (!l || l.kyb_status !== 'Verified') fail(404, 'listing_not_found');
      if (l.org_id === me) fail(409, 'cannot_buy_own_listing');
      const sup = await loadMe(client, l.org_id);
      if (!sup.supplier_types.length) fail(409, 'supplier_not_verified');
      const com = await CM.loadCommodity(client, l.commodity_id);
      const tons = CM.toTons(com, str(b.unit_code) || 'ton', Number(b.quantity));
      if (!(tons > 0)) fail(400, 'invalid_quantity');
      const cap = RS.r2(Number(l.available_tons) + Number(l.expected_tons || 0));
      if (tons > cap + 1e-9) fail(409, 'exceeds_listing', { available_tons: Number(l.available_tons), expected_tons: Number(l.expected_tons || 0) });
      if (l.moq_tons && tons + 1e-9 < Number(l.moq_tons)) fail(409, 'below_listing_moq', { moq_tons: Number(l.moq_tons) });
      const pointId = str(b.receiving_point_id);
      if (!UUID_RE.test(pointId)) fail(400, 'receiving_point_required');
      const pt = (await client.query('SELECT point_id, address, province FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [pointId, me])).rows[0];
      if (!pt) fail(400, 'receiving_point_not_found');
      const v = readRound({
        ...b, exporter_org_id: me, product_description: `${com.name_th}${l.grade ? ` ${l.grade}` : ''} (ซื้อตรง)`, quantity: tons,
        duration_minutes: 5, commission_type: 'per_ton', commission_value: 0, mill_confirm_hours: b.mill_confirm_hours || 24,
      });
      const supType = sup.supplier_types[0];
      // ปุ๋ย P2: ผู้ขายต้องมีใบอนุญาต + ทะเบียนผลิตภัณฑ์ที่ใช้ได้ (ระบบเลือกทะเบียนที่หมดอายุช้าที่สุดให้)
      const comp = com.compliance_required ? await SC.checkSupplier(client, l.org_id, l.commodity_id, null, { pickAny: true }) : null;
      const r = (await client.query(
        `INSERT INTO procurement.sourcing_round
           (round_no, exporter_org_id, product_description, quantity, delivery_from, delivery_to, packaging, payment_terms, notes,
            commission_type, commission_value, min_lot, duration_minutes, mill_confirm_hours, receiving_point_id, receiving_snapshot,
            delivery_address, delivery_province, status, starts_at, closes_at, exporter_accepted_at, allocation_proposed_at,
            exporter_confirmed_at, opened_by, buyer_type, product_form, target_price, supplier_types, allocation_method,
            commodity_id, grade, original_unit, original_quantity, procurement_method, technical_eval, spec_id)
         VALUES ('RQ-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5)),
                 $1, $2, $3, $4, $5, $6, $7, $8, 'per_ton', 0, 0, 5, $9, $10, procurement.receiving_point_snapshot($10), $11, $12,
                 'awaiting_mills', now(), now() + interval '5 minutes', now(), now(), now(), 'buyer', 'domestic', $13, $14, $15, 'landed_cost',
                 $16, $17, $18, $19, 'direct', false, $20)
         RETURNING round_id, round_no, status, quantity`,
        [me, v.product, v.quantity, v.from, v.to, v.packaging, v.payment, str(b.notes) || null, v.confirmHours, pt.point_id, pt.address, pt.province,
          com.domain === 'rice' ? 'milled' : null, price, [supType], l.commodity_id, l.grade, str(b.unit_code) || 'ton', Number(b.quantity), com.spec_id || null],
      )).rows[0];
      await client.query('INSERT INTO procurement.sourcing_round_invite (round_id, supplier_org_id) VALUES ($1, $2)', [r.round_id, l.org_id]);
      const o = (await client.query(
        `INSERT INTO procurement.sourcing_offer (round_id, mill_org_id, price_basis, unit_price, max_qty, min_qty, origin_address, origin_province,
           note, supplier_type, listing_id, technical_status, technical_note, technical_at, registration_doc_id)
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7, 'ผู้ซื้อเลือกซื้อตรงจากสินค้าที่ประกาศ', $8, $9, 'pass', 'ซื้อตรง: ผู้ซื้อเลือกเอง', now(), $10) RETURNING offer_id`,
        [r.round_id, l.org_id, basis, price, v.quantity, l.warehouse_location.length >= 5 ? l.warehouse_location : `${l.warehouse_location} จ.${l.province}`,
          l.province, supType, l.listing_id, comp ? comp.registration.doc_id : null],
      )).rows[0];
      await client.query(
        'INSERT INTO procurement.sourcing_offer_bid (offer_id, round_id, unit_price, max_qty, price_basis) VALUES ($1, $2, $3, $4, $5)',
        [o.offer_id, r.round_id, price, v.quantity, basis],
      );
      const deadline = new Date(Date.now() + Number(v.confirmHours) * 3600e3).toISOString();
      await RS.insertLines(client, r.round_id, [{
        offerId: o.offer_id, millOrgId: l.org_id, quantity: v.quantity, priceBasis: basis, unitPrice: price, transportPerUnit: null,
        transportQuoteId: null, landed: price, score: null, scoreDetail: null, lotId: null,
      }], { source: 'manual', state: 'pending_mill', deadline });
      await logAccess(client, 'write', 'procurement.sourcing_round', r.round_id);
      return { ...r, mill_deadline: deadline };
    });
  });
  res.status(201).json(out);
}));

// ---------------------------------------------------------------- ผู้ขาย: สต็อกข้าวรายล็อต

async function myLot(client, me, id) {
  needUuid(id, 'lot_not_found');
  const lot = (await client.query('SELECT * FROM procurement.rice_lot WHERE lot_id = $1 AND supplier_org_id = $2', [id, me])).rows[0];
  if (!lot) fail(404, 'lot_not_found');
  return lot;
}
const lotOut = async (client, id) => (await client.query(`SELECT ${RL.LOT_COLS} FROM procurement.rice_lot l WHERE l.lot_id = $1`, [id])).rows[0];

router.get('/lots', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    return (await client.query(
      `SELECT ${RL.LOT_COLS} FROM procurement.rice_lot l WHERE l.supplier_org_id = $1 ORDER BY l.status, l.created_at DESC LIMIT 300`, [me],
    )).rows;
  });
  res.json(out);
}));

router.post('/lots', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const p = RL.readLot(req.body || {});
  if (p.error) fail(400, p.error);
  const centerId = str(req.body && req.body.center_id) || null;
  if (centerId && !UUID_RE.test(centerId)) fail(400, 'center_not_found');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    await client.query('BEGIN');
    try {
      if (centerId) await RO.checkCenter(client, me, centerId, p.value.onHand);
      const lot = await RL.createLot(client, me, p.value);
      if (centerId) await client.query('UPDATE procurement.rice_lot SET center_id = $2 WHERE lot_id = $1', [lot.lot_id, centerId]);
      await logAccess(client, 'write', 'procurement.rice_lot', lot.lot_id);
      await client.query('COMMIT');
      return lotOut(client, lot.lot_id);
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.status(201).json(out);
}));

/** แก้ข้อมูลประกอบ (ราคาเสนอขาย วันพร้อมขาย คลัง คุณภาพที่แจ้ง) — ปริมาณเปลี่ยนผ่าน /adjust เท่านั้น
 *  ล็อตที่ทีมงานตรวจแล้ว แก้คุณภาพ/ชนิดข้าวเองไม่ได้ (ต้องให้ทีมงานตรวจใหม่) */
router.put('/lots/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const lot = await myLot(client, me, req.params.id);
    if (lot.status !== 'active') fail(409, 'lot_closed');
    const p = RL.readLot({
      product_form: lot.product_form, rice_type: lot.rice_type, variety: b.variety === undefined ? lot.variety : b.variety,
      harvest_season: b.harvest_season === undefined ? lot.harvest_season : b.harvest_season,
      warehouse_name: b.warehouse_name === undefined ? lot.warehouse_name : b.warehouse_name,
      warehouse_address: b.warehouse_address === undefined ? lot.warehouse_address : b.warehouse_address,
      province: b.province === undefined ? lot.province : b.province, on_hand: Math.max(Number(lot.on_hand), 1),
      moisture_percent: b.moisture_percent === undefined ? lot.moisture_percent : b.moisture_percent,
      quality: b.quality === undefined ? lot.quality : b.quality,
      asking_price: b.asking_price === undefined ? lot.asking_price : b.asking_price,
      available_from: b.available_from === undefined ? (lot.available_from ? new Date(lot.available_from.getTime() + 7 * 3600e3).toISOString().slice(0, 10) : null) : b.available_from,
      note: b.note === undefined ? lot.note : b.note,
    });
    if (p.error) fail(400, p.error);
    const v = p.value;
    if (lot.verification === 'verified' && (b.quality !== undefined || b.moisture_percent !== undefined || b.variety !== undefined)) {
      fail(409, 'lot_verified_quality_locked');
    }
    await client.query(
      `UPDATE procurement.rice_lot SET variety = $2, harvest_season = $3, warehouse_name = $4, warehouse_address = $5, province = $6,
              moisture_percent = $7, quality = $8, asking_price = $9, available_from = $10, note = $11, updated_at = now()
        WHERE lot_id = $1`,
      [lot.lot_id, v.variety, v.season, v.warehouse, v.address, v.province, v.moisture, JSON.stringify(v.quality), v.asking,
        v.availableFrom, v.note],
    );
    await logAccess(client, 'write', 'procurement.rice_lot', lot.lot_id);
    return lotOut(client, lot.lot_id);
  });
  res.json(out);
}));

const lotAction = (kind) => wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const qty = Number(b.qty);
  const reason = str(b.reason).slice(0, 500);
  if (kind !== 'close' && (!Number.isFinite(qty) || qty === 0 || Math.abs(qty) > 1e6 || (kind !== 'adjust' && qty < 0))) fail(400, 'invalid_qty');
  if (['adjust', 'block'].includes(kind) && !reason) fail(400, 'reason_required');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    await client.query('BEGIN');
    try {
      const lot = (await client.query(
        'SELECT lot_id FROM procurement.rice_lot WHERE lot_id = $1 AND supplier_org_id = $2 FOR UPDATE', [UUID_RE.test(req.params.id) ? req.params.id : null, me],
      )).rows[0];
      if (!lot) fail(404, 'lot_not_found');
      await RL.move(client, lot.lot_id, kind, { qty, reason: reason || null, actorId: me });
      await logAccess(client, 'write', 'procurement.rice_lot', lot.lot_id);
      await client.query('COMMIT');
      return lotOut(client, lot.lot_id);
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.json(out);
});
['adjust', 'block', 'unblock', 'close'].forEach((k) => router.post(`/lots/:id/${k}`, lotAction(k)));

router.get('/lots/:id/movements', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const lot = await myLot(client, me, req.params.id);
    return (await client.query(
      `SELECT movement_id, kind, qty_delta, on_hand_after, reserved_after, blocked_after, ref_type, ref_id, reason, actor_type, at
         FROM procurement.rice_lot_movement WHERE lot_id = $1 ORDER BY movement_id DESC LIMIT 500`, [lot.lot_id],
    )).rows;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- การส่งมอบรายเที่ยว

/**
 * POST /ricetrade/allocations/:id/deliveries — ผู้ขายบันทึกการส่งมอบ (ผลจัดสรรที่ยืนยันแล้ว + ออกใบสั่งซื้อแล้ว)
 * body: { delivered_on (YYYY-MM-DD ไม่ใช่อนาคต), quantity, ticket_ref?, vehicle_plate?, note? }
 * ยอดที่บันทึก (ยกเว้นที่ถูกโต้แย้ง) รวมไม่เกินปริมาณในใบสั่งซื้อ · มีล็อต = ตัดสต็อกจากล็อต (ใช้ยอดที่จองไว้ก่อน)
 */
router.post('/allocations/:id/deliveries', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'allocation_not_found');
  const b = req.body || {};
  const d = {
    on: str(b.delivered_on), qty: Number(b.quantity), ticket: str(b.ticket_ref) || null, plate: str(b.vehicle_plate) || null,
    note: str(b.note) || null, files: Array.isArray(b.photo_file_ids) ? [...new Set(b.photo_file_ids.map(String))] : [],
    lotNo: str(b.lot_no) || null, mfg: str(b.manufactured_on) || null, tripId: str(b.trip_id) || null,
  };
  if (d.tripId && !UUID_RE.test(d.tripId)) fail(400, 'trip_not_available');
  // ปุ๋ย P2: เลขล็อต/แบตช์ + วันผลิต (บังคับสำหรับสินค้าที่ต้องมีเอกสารกำกับ — ตรวจด้านล่าง)
  if (d.lotNo && d.lotNo.length > 80) fail(400, 'invalid_lot_no');
  if (d.mfg && (!DATE_RE.test(d.mfg) || d.mfg > d.on)) fail(400, 'invalid_manufactured_on');
  if (d.files.length > 8 || !d.files.every((f) => UUID_RE.test(f))) fail(400, 'invalid_files');
  if (!DATE_RE.test(d.on) || d.on > todayBkk()) fail(400, 'invalid_delivered_on');
  if (!(d.qty > 0) || d.qty > 1e6) fail(400, 'invalid_quantity');
  if (d.ticket && d.ticket.length > 100) fail(400, 'invalid_ticket_ref');
  if (d.plate && d.plate.length > 40) fail(400, 'invalid_vehicle_plate');
  if (d.note && d.note.length > 500) fail(400, 'invalid_note');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    await client.query('BEGIN');
    try {
      const a = (await client.query(
        `SELECT * FROM procurement.sourcing_allocation WHERE allocation_id = $1 AND mill_org_id = $2 FOR UPDATE`, [req.params.id, me],
      )).rows[0];
      if (!a) fail(404, 'allocation_not_found');
      if (a.state !== 'accepted' || !a.po_id) fail(409, 'allocation_not_ordered', { state: a.state });
      // SDS R2: รายการที่ยกเลิกผ่านการแก้ไขใบสั่งซื้อแล้ว ส่งมอบไม่ได้
      if ((await client.query('SELECT status FROM procurement.purchase_order WHERE po_id = $1', [a.po_id])).rows[0].status === 'cancelled') fail(409, 'po_cancelled');
      const reqLot = (await client.query(
        `SELECT COALESCE(cm.compliance_required, false) AS req FROM procurement.sourcing_round r
           LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id WHERE r.round_id = $1`, [a.round_id],
      )).rows[0].req;
      if (reqLot && !d.lotNo) fail(400, 'lot_no_required');
      // L1: อ้างเที่ยวรถของคำสั่งขนส่งที่มอบงานแล้ว (กำหนดรถ/คนขับแล้ว · ยังไม่ผูกการส่งมอบ) — ทะเบียนรถใช้ของเที่ยวนั้น
      let trip = null;
      if (d.tripId) {
        trip = (await client.query(
          `SELECT x.trip_id, x.vehicle_snapshot FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
            WHERE x.trip_id = $1 AND t.allocation_id = $2 AND t.status = 'awarded' AND x.status IN ('assigned', 'in_transit', 'arrived')
              AND x.delivery_id IS NULL FOR UPDATE OF x`, [d.tripId, a.allocation_id],
        )).rows[0];
        if (!trip) fail(409, 'trip_not_available');
        if (!d.plate && trip.vehicle_snapshot && trip.vehicle_snapshot.plate) d.plate = String(trip.vehicle_snapshot.plate).slice(0, 40);
      }
      if (reqLot && !d.mfg) fail(400, 'manufactured_on_required');
      const used = Number((await client.query(
        `SELECT COALESCE(SUM(quantity), 0) AS q FROM procurement.sourcing_delivery WHERE allocation_id = $1 AND status NOT IN ('disputed', 'rejected')`,
        [a.allocation_id],
      )).rows[0].q);
      const remaining = RS.r2(Number(a.quantity) - used);
      if (d.qty > remaining + 1e-9) fail(409, 'delivery_exceeds_order', { remaining });
      if (a.lot_id) {
        const fromReserved = Math.min(d.qty, Number(a.lot_reserved));
        await RL.move(client, a.lot_id, 'ship', {
          qty: d.qty, fromReserved, refType: 'sourcing_allocation', refId: a.allocation_id, actorId: me, reason: 'ส่งมอบตามใบสั่งซื้อ',
        });
        await client.query('UPDATE procurement.sourcing_allocation SET lot_reserved = lot_reserved - $2 WHERE allocation_id = $1',
          [a.allocation_id, RS.r2(fromReserved)]);
      }
      const row = (await client.query(
        `INSERT INTO procurement.sourcing_delivery (allocation_id, round_id, delivered_on, quantity, ticket_ref, vehicle_plate, note, lot_no, manufactured_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING delivery_id, status`,
        [a.allocation_id, a.round_id, d.on, d.qty, d.ticket, d.plate, d.note, d.lotNo, d.mfg],
      )).rows[0];
      await linkDeliveryFiles(client, me, row.delivery_id, a.round_id, d.files, 'loading_photo');
      if (trip) await client.query('UPDATE procurement.transport_trip SET delivery_id = $2, updated_at = now() WHERE trip_id = $1', [trip.trip_id, row.delivery_id]);
      await logAccess(client, 'write', 'procurement.sourcing_delivery', row.delivery_id);
      await client.query('COMMIT');
      return { ...row, remaining: RS.r2(remaining - d.qty) };
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.status(201).json(out);
}));

/**
 * POST /ricetrade/deliveries/:id/decision — ผู้ซื้อตัดสินการรับสินค้ารายเที่ยว (F3)
 *   { decision: 'accept', received_by, photo_file_ids? }                         รับเต็ม (e-POD)
 *   { decision: 'conditional', received_by, deduction_percent, note, photo_file_ids? }  รับแบบมีเงื่อนไข: หักราคา % — ผู้ขายต้องยอมรับก่อน
 *   { decision: 'reject', note, photo_file_ids? }                                ปฏิเสธคุณภาพ: ยอดนี้ไม่นับ · ผู้ขายต้องรับคืน
 *   { decision: 'dispute', note }                                                โต้แย้ง (ยอดนี้ไม่นับ)
 *   รูปแบบเดิม { confirm: true | false, note } ยังใช้ได้ · ระหว่างรอผู้ขายตอบข้อเสนอหักราคา ผู้ซื้อเปลี่ยนการตัดสินได้
 */
const DECISIONS = ['accept', 'conditional', 'reject', 'dispute'];
router.post('/deliveries/:id/decision', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'delivery_not_found');
  const b = req.body || {};
  const decision = str(b.decision) || (b.confirm === true ? 'accept' : 'dispute');
  if (!DECISIONS.includes(decision)) fail(400, 'invalid_decision', { valid: DECISIONS });
  const note = str(b.note).slice(0, 500) || null;
  const receivedBy = str(b.received_by).slice(0, 200) || null;
  const podFiles = Array.isArray(b.photo_file_ids) ? [...new Set(b.photo_file_ids.map(String))] : [];
  if (decision !== 'accept' && !note) fail(400, 'reason_required');
  if (podFiles.length > 8 || !podFiles.every((f) => UUID_RE.test(f))) fail(400, 'invalid_files');
  const receives = decision === 'accept' || decision === 'conditional';
  const pct = decision === 'conditional' ? Number(b.deduction_percent) : 0;
  if (decision === 'conditional' && !(pct > 0 && pct < 100)) fail(400, 'invalid_deduction_percent');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'exporter');
    return txn(client, async () => {
      const d = (await client.query(
        `SELECT d.delivery_id, d.status, d.round_id, d.weight_flag, d.weight_reviewed_at, d.conditional_percent FROM procurement.sourcing_delivery d
           JOIN procurement.sourcing_round r ON r.round_id = d.round_id
          WHERE d.delivery_id = $1 AND r.exporter_org_id = $2 FOR UPDATE OF d`, [req.params.id, me],
      )).rows[0];
      if (!d) fail(404, 'delivery_not_found');
      if (d.status !== 'recorded') fail(409, 'delivery_already_decided', { status: d.status });
      // SDS R4: ผู้ตรวจภายนอกให้ผล FAIL / RETEST_REQUIRED (ผลล่าสุดของเที่ยว) = รับเต็มไม่ได้ (รับแบบหักราคา/ปฏิเสธ/โต้แย้งได้)
      if (decision === 'accept' && (await client.query(`SELECT to_regclass('procurement.inspection_request') IS NOT NULL AS ok`)).rows[0].ok) {
        const tp = (await client.query(
          `SELECT request_no, result FROM procurement.inspection_request WHERE delivery_id = $1 AND status = 'completed' ORDER BY completed_at DESC LIMIT 1`, [d.delivery_id],
        )).rows[0];
        if (tp && ['FAIL', 'RETEST_REQUIRED'].includes(tp.result)) fail(409, 'third_party_inspection_failed', { request_no: tp.request_no, result: tp.result });
      }
      // e-POD: รับสินค้า (เต็มหรือมีเงื่อนไข) ต้องระบุชื่อผู้รับสินค้าปลายทาง
      if (receives && (!receivedBy || receivedBy.length < 2)) fail(400, 'received_by_required');
      // น้ำหนักต้นทาง-ปลายทางต่างกันเกินเกณฑ์: ทีมงานต้องตรวจก่อนจึงรับได้ (ปฏิเสธ/โต้แย้งได้ทันที) — ระบบไม่ปรับยอดเอง
      if (receives && d.weight_flag && !d.weight_reviewed_at) fail(409, 'weight_review_pending');
      let status = 'recorded';
      if (decision === 'accept') {
        status = 'confirmed';
        await client.query(
          `UPDATE procurement.sourcing_delivery SET status = 'confirmed', acceptance = 'full', quality_deduction_percent = 0,
                  conditional_percent = NULL, conditional_note = NULL, conditional_at = NULL, buyer_decided_at = now(), buyer_note = $2,
                  received_by = $3, received_at = now() WHERE delivery_id = $1`, [d.delivery_id, note, receivedBy],
        );
        await DQ.addEvent(client, d.delivery_id, 'accepted', { orgId: me, name: receivedBy, detail: { withdrew_percent: d.conditional_percent } });
      } else if (decision === 'conditional') {
        await client.query(
          `UPDATE procurement.sourcing_delivery SET conditional_percent = $2, conditional_note = $3, conditional_at = now(),
                  received_by = $4, received_at = now() WHERE delivery_id = $1`, [d.delivery_id, pct, note, receivedBy],
        );
        await DQ.addEvent(client, d.delivery_id, 'conditional_proposed', { orgId: me, name: receivedBy, detail: { percent: pct, note } });
      } else {
        status = decision === 'reject' ? 'rejected' : 'disputed';
        await client.query(
          `UPDATE procurement.sourcing_delivery SET status = $2, buyer_decided_at = now(), buyer_note = $3, received_by = NULL,
                  conditional_percent = NULL, conditional_note = NULL, conditional_at = NULL,
                  reject_reason = CASE WHEN $2 = 'rejected' THEN $3 END, rejected_at = CASE WHEN $2 = 'rejected' THEN now() END
            WHERE delivery_id = $1`, [d.delivery_id, status, note],
        );
        await DQ.addEvent(client, d.delivery_id, status, { orgId: me, detail: { note } });
      }
      await linkDeliveryFiles(client, me, d.delivery_id, d.round_id, podFiles, 'pod_photo');
      await logAccess(client, 'write', 'procurement.sourcing_delivery', d.delivery_id);
      return { status, decision, conditional_percent: decision === 'conditional' ? pct : null };
    });
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ระยะ 2: ไฟล์หลักฐาน · ใบชั่ง · ผลตรวจ · จุดรวบรวม · รวม/ผสมล็อต

async function linkDeliveryFiles(client, me, deliveryId, roundId, files, kind) {
  if (!files.length) return;
  await RO.attachFiles(client, me, files, { roundId, kind });
  for (const f of files) {
    // eslint-disable-next-line no-await-in-loop
    await client.query('INSERT INTO procurement.rice_delivery_file (delivery_id, file_id) VALUES ($1, $2)', [deliveryId, f]);
  }
}
/** เที่ยวส่งมอบ + บทบาทของผู้เรียก (supplier = ผู้ขายของเที่ยวนี้ · buyer = ผู้ซื้อของรอบ) */
async function loadDeliveryFor(client, me, id) {
  needUuid(id, 'delivery_not_found');
  const d = (await client.query(
    `SELECT d.*, a.mill_org_id, a.lot_id, r.exporter_org_id, r.weight_tolerance_percent, r.product_form
       FROM procurement.sourcing_delivery d
       JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
       JOIN procurement.sourcing_round r ON r.round_id = d.round_id
      WHERE d.delivery_id = $1 FOR UPDATE OF d`, [id],
  )).rows[0];
  if (!d) fail(404, 'delivery_not_found');
  const role = d.mill_org_id === me ? 'supplier' : (d.exporter_org_id === me ? 'buyer' : null);
  if (!role) fail(404, 'delivery_not_found');
  return { d, role };
}

/** POST /ricetrade/deliveries/:id/tickets — ใบชั่ง { side, ticket_no, weighbridge?, gross_kg, tare_kg, weighed_at?, data_source?, photo_file_ids? }
 *  ต้นทาง = ผู้ขาย · ปลายทาง = ผู้ซื้อ · เที่ยวละ 1 ใบต่อฝั่ง (แก้ไม่ได้) · ครบสองฝั่งแล้วเทียบน้ำหนักสุทธิ */
router.post('/deliveries/:id/tickets', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const p = RO.readTicket(req.body || {});
  if (p.error) fail(400, p.error);
  const v = p.value;
  const out = await db(req, async (client) => {
    await client.query('BEGIN');
    try {
      const { d, role } = await loadDeliveryFor(client, me, req.params.id);
      if ((v.side === 'origin' && role !== 'supplier') || (v.side === 'destination' && role !== 'buyer')) fail(403, 'wrong_side_for_role', { role });
      if (d.status !== 'recorded') fail(409, 'delivery_already_decided', { status: d.status });
      const dup = (await client.query('SELECT 1 FROM procurement.rice_weigh_ticket WHERE delivery_id = $1 AND side = $2', [d.delivery_id, v.side])).rows[0];
      if (dup) fail(409, 'ticket_already_recorded');
      const t = (await client.query(
        `INSERT INTO procurement.rice_weigh_ticket (delivery_id, side, ticket_no, weighbridge, gross_kg, tare_kg, weighed_at, data_source, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ticket_id, net_kg`,
        [d.delivery_id, v.side, v.no, v.bridge, v.gross, v.tare, v.at.toISOString(), v.source, me],
      )).rows[0];
      await linkDeliveryFiles(client, me, d.delivery_id, d.round_id, v.files, 'weigh_photo');
      const both = (await client.query(
        `SELECT max(net_kg) FILTER (WHERE side = 'origin') AS o, max(net_kg) FILTER (WHERE side = 'destination') AS d
           FROM procurement.rice_weigh_ticket WHERE delivery_id = $1`, [d.delivery_id],
      )).rows[0];
      let check = null;
      if (both.o && both.d) {
        check = RO.weightCheck(both.o, both.d, d.weight_tolerance_percent);
        await client.query('UPDATE procurement.sourcing_delivery SET weight_diff_percent = $2, weight_flag = $3 WHERE delivery_id = $1',
          [d.delivery_id, check.diffPercent, check.flag]);
      }
      await logAccess(client, 'write', 'procurement.rice_weigh_ticket', t.ticket_id);
      await client.query('COMMIT');
      return { ticket_id: t.ticket_id, net_kg: Number(t.net_kg), weight_check: check && { ...check, tolerance_percent: Number(d.weight_tolerance_percent) } };
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.status(201).json(out);
}));

async function insertTest(client, target, v, who) {
  const t = (await client.query(
    `INSERT INTO procurement.rice_quality_test
       (lot_id, delivery_id, level, parameters, result, inspector_role, inspector_org_id, inspector_name, instrument, lab_name, tested_at, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING test_id`,
    [target.lotId || null, target.deliveryId || null, v.level, JSON.stringify(v.params), v.result, who.role, who.orgId || null,
      v.name, v.instrument, v.lab, v.at.toISOString(), v.note],
  )).rows[0];
  const files = [...v.files.map((f) => [f, 'quality_photo']), ...v.labFiles.map((f) => [f, 'lab_report'])];
  for (const [f, kind] of files) {
    // eslint-disable-next-line no-await-in-loop
    await RO.attachFiles(client, who.orgId || null, [f], { roundId: target.roundId || null, lotId: target.lotId || null, kind });
    // eslint-disable-next-line no-await-in-loop
    await client.query('INSERT INTO procurement.rice_quality_file (test_id, file_id) VALUES ($1, $2)', [t.test_id, f]);
  }
  return t;
}

/** POST /ricetrade/lots/:id/quality-tests — ผู้ขายบันทึกผลตรวจของล็อตตน (ไม่เปลี่ยนสถานะ "ตรวจแล้ว" — ต้องเป็นทีมงาน) */
router.post('/lots/:id/quality-tests', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const lot = await myLot(client, me, req.params.id);
    const p = RO.readQualityTest(req.body || {}, { levelDefault: lot.product_form });
    if (p.error) fail(400, p.error, p.parameter ? { parameter: p.parameter, allowed: p.allowed } : {});
    if (p.value.level !== lot.product_form) fail(409, 'level_mismatch_lot', { lot_form: lot.product_form });
    await client.query('BEGIN');
    try {
      const t = await insertTest(client, { lotId: lot.lot_id }, p.value, { role: 'supplier', orgId: me });
      await RL.record(client, lot, 'quality', 0, { actorId: me, refType: 'rice_quality_test', refId: t.test_id,
        reason: `ผู้ขายตรวจเอง ${p.value.result === 'pass' ? 'ผ่าน' : 'ไม่ผ่าน'} · ${p.value.name}` });
      await client.query('COMMIT');
      return t;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.status(201).json(out);
}));

/** POST /ricetrade/deliveries/:id/quality-tests — ผู้ซื้อตรวจรับปลายทาง (ระดับตามรูปแบบข้าวของความต้องการ) */
router.post('/deliveries/:id/quality-tests', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    await client.query('BEGIN');
    try {
      const { d, role } = await loadDeliveryFor(client, me, req.params.id);
      if (role !== 'buyer') fail(403, 'buyer_only');
      // แบบฟอร์มนี้เป็นค่าตรวจของข้าว — สินค้าอื่นใช้ POST /deliveries/:id/inspections (ข้อกำหนดของผู้ซื้อ · F3)
      if (!d.product_form) fail(409, 'use_commodity_inspection');
      const p = RO.readQualityTest(req.body || {}, { levelDefault: d.product_form });
      if (p.error) fail(400, p.error, p.parameter ? { parameter: p.parameter, allowed: p.allowed } : {});
      const t = await insertTest(client, { deliveryId: d.delivery_id, roundId: d.round_id }, p.value, { role: 'buyer', orgId: me });
      await logAccess(client, 'write', 'procurement.rice_quality_test', t.test_id);
      await client.query('COMMIT');
      return t;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.status(201).json(out);
}));

/** GET /ricetrade/files/:id — ไฟล์หลักฐาน: เจ้าของล็อต · ผู้ซื้อ/หยงของรอบ · ผู้ขายที่ได้รับจัดสรรในรอบ · ผู้ซื้อของรอบที่จัดสรรจากล็อตนั้น */
router.get('/files/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'file_not_found');
  const f = await db(req, async (client) => (await client.query(
    `SELECT fo.storage_path, fo.content_type, fo.original_filename FROM procurement.rice_attachment a
       JOIN storage.file_object fo ON fo.file_id = a.file_id
       LEFT JOIN procurement.sourcing_round r ON r.round_id = a.round_id
       LEFT JOIN procurement.rice_lot l ON l.lot_id = a.lot_id
      WHERE a.file_id = $1 AND (
            l.supplier_org_id = $2 OR r.exporter_org_id = $2 OR r.broker_org_id = $2
         OR EXISTS (SELECT 1 FROM procurement.sourcing_allocation x WHERE x.round_id = a.round_id AND x.mill_org_id = $2 AND x.state = 'accepted')
         OR EXISTS (SELECT 1 FROM procurement.sourcing_allocation x JOIN procurement.sourcing_round rr ON rr.round_id = x.round_id
                     WHERE x.lot_id = a.lot_id AND x.state = 'accepted' AND rr.exporter_org_id = $2)
         -- ระยะ 3: ผู้ให้กู้เห็นหลักฐานของใบสั่งซื้อที่ยื่นขอสินเชื่อกับตน · ผู้รับเงินเห็นสลิปของใบแจ้งหนี้ที่จ่ายให้ตน
         OR EXISTS (SELECT 1 FROM procurement.rice_finance_application f JOIN procurement.sourcing_allocation x ON x.allocation_id = f.allocation_id
                     WHERE f.lender_org_id = $2 AND (x.round_id = a.round_id OR EXISTS (
                       SELECT 1 FROM procurement.rice_finance_disbursement d WHERE d.app_id = f.app_id AND a.lot_id = ANY(d.lot_ids))))
         OR EXISTS (SELECT 1 FROM procurement.rice_payment_file pf JOIN procurement.rice_payment p ON p.payment_id = pf.payment_id
                     JOIN procurement.rice_invoice i ON i.invoice_id = p.invoice_id
                     WHERE pf.file_id = a.file_id AND (p.payee_org_id = $2 OR i.issuer_org_id = $2 OR i.payer_org_id = $2))
         -- R1 ศูนย์ต่อรอง: ผู้ขายเห็นไฟล์ในห้องต่อรองของข้อเสนอตน (ฝั่งผู้ซื้อ/หยงเห็นผ่านรอบอยู่แล้ว)
         OR EXISTS (SELECT 1 FROM procurement.offer_negotiation n JOIN procurement.sourcing_offer so ON so.offer_id = n.offer_id
                     WHERE a.file_id = ANY(n.file_ids) AND so.mill_org_id = $2))`, [req.params.id, me],
  )).rows[0]);
  if (!f) fail(404, 'file_not_found');
  const buf = await objectStorage.readFile(f.storage_path);
  res.setHeader('Content-Type', f.content_type);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.original_filename)}"`);
  res.send(buf);
}));

// จุดรวบรวมข้าว
const CENTER_COLS = `cc.center_id, cc.name, cc.kind, cc.address, cc.province, cc.capacity_tons, cc.unload_tons_per_day, cc.receiving_days,
  to_char(cc.open_time, 'HH24:MI') AS open_time, to_char(cc.close_time, 'HH24:MI') AS close_time, cc.has_weighbridge, cc.has_dryer,
  cc.has_cleaner, cc.cross_docking, cc.active, cc.note,
  COALESCE((SELECT SUM(l.on_hand) FROM procurement.rice_lot l WHERE l.center_id = cc.center_id AND l.status = 'active'), 0) AS stock_tons,
  (SELECT count(*)::int FROM procurement.rice_lot l WHERE l.center_id = cc.center_id AND l.status = 'active') AS lot_count`;
const centerParams = (v) => [v.name, v.kind, v.address, v.province, v.capacity, v.unload, v.days, v.open, v.close, v.weighbridge, v.dryer,
  v.cleaner, v.crossDock, v.note];
const centerOut = (c) => ({ ...c, free_tons: RS.r2(Number(c.capacity_tons) - Number(c.stock_tons)) });

router.get('/centers', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    return (await client.query(`SELECT ${CENTER_COLS} FROM procurement.rice_collection_center cc WHERE cc.org_id = $1 ORDER BY cc.active DESC, cc.name`, [me]))
      .rows.map(centerOut);
  });
  res.json(out);
}));
router.post('/centers', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const p = RO.readCenter(req.body || {});
  if (p.error) fail(400, p.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const row = (await client.query(
      `INSERT INTO procurement.rice_collection_center (org_id, name, kind, address, province, capacity_tons, unload_tons_per_day, receiving_days,
         open_time, close_time, has_weighbridge, has_dryer, has_cleaner, cross_docking, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING center_id`, [me, ...centerParams(p.value)],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.rice_collection_center', row.center_id);
    return centerOut((await client.query(`SELECT ${CENTER_COLS} FROM procurement.rice_collection_center cc WHERE cc.center_id = $1`, [row.center_id])).rows[0]);
  });
  res.status(201).json(out);
}));
router.put('/centers/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'center_not_found');
  const p = RO.readCenter(req.body || {});
  if (p.error) fail(400, p.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const s = await RO.centerStock(client, req.params.id);
    if (s && p.value.capacity + 1e-9 < s.stock) fail(409, 'capacity_below_stock', { stock: s.stock });
    const x = await client.query(
      `UPDATE procurement.rice_collection_center SET name = $3, kind = $4, address = $5, province = $6, capacity_tons = $7, unload_tons_per_day = $8,
              receiving_days = $9, open_time = $10, close_time = $11, has_weighbridge = $12, has_dryer = $13, has_cleaner = $14,
              cross_docking = $15, note = $16, updated_at = now()
        WHERE center_id = $1 AND org_id = $2 AND active`, [req.params.id, me, ...centerParams(p.value)],
    );
    if (!x.rowCount) fail(404, 'center_not_found');
    return centerOut((await client.query(`SELECT ${CENTER_COLS} FROM procurement.rice_collection_center cc WHERE cc.center_id = $1`, [req.params.id])).rows[0]);
  });
  res.json(out);
}));
router.post('/centers/:id/deactivate', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'center_not_found');
  await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    const s = await RO.centerStock(client, req.params.id);
    if (s && s.stock > 0) fail(409, 'center_has_stock', { stock: s.stock });
    const x = await client.query('UPDATE procurement.rice_collection_center SET active = false, updated_at = now() WHERE center_id = $1 AND org_id = $2 AND active', [req.params.id, me]);
    if (!x.rowCount) fail(404, 'center_not_found');
  });
  res.json({ active: false });
}));

/**
 * POST /ricetrade/lots/process — { process: merge|blend|mill|clean, sources: [{ lot_id, qty }], output_qty, processed_at?, place,
 *   responsible, note?, center_id?, + ข้อมูลล็อตใหม่: rice_type (blend/mill), variety, harvest_season, warehouse_name,
 *   warehouse_address, province, moisture_percent, quality, asking_price, available_from }
 */
router.post('/lots/process', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const p = RO.readProcess(b);
  if (p.error) fail(400, p.error, p.input ? { input: p.input } : {});
  const meta = RL.readLot({ ...b, product_form: 'milled', rice_type: RL.RICE_TYPES.includes(str(b.rice_type)) ? str(b.rice_type) : 'other', on_hand: p.value.output });
  if (meta.error) fail(400, meta.error);
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'supplier');
    await client.query('BEGIN');
    try {
      const r = await RO.processLots(client, me, p.value, { ...meta.value, riceType: str(b.rice_type) || null, variety: str(b.variety) || null });
      await logAccess(client, 'write', 'procurement.rice_lot', r.child.lot_id);
      await client.query('COMMIT');
      return { ...(await lotOut(client, r.child.lot_id)), loss_percent: r.loss_percent };
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  });
  res.status(201).json(out);
}));

/** GET /ricetrade/lots/:id/trace — เจ้าของล็อต หรือผู้ซื้อที่ได้รับข้าวจากล็อตนี้ */
router.get('/lots/:id/trace', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'lot_not_found');
  const out = await db(req, async (client) => {
    const lot = (await client.query(
      `SELECT l.lot_id, l.lot_no, l.supplier_org_id, l.product_form, l.rice_type, l.variety, l.origin_kind, l.quality_status, l.verification
         FROM procurement.rice_lot l WHERE l.lot_id = $1 AND (l.supplier_org_id = $2 OR EXISTS (
           SELECT 1 FROM procurement.sourcing_allocation x JOIN procurement.sourcing_round r ON r.round_id = x.round_id
            WHERE x.lot_id = l.lot_id AND x.state = 'accepted' AND r.exporter_org_id = $2))`, [req.params.id, me],
    )).rows[0];
    if (!lot) fail(404, 'lot_not_found');
    const t = await RO.trace(client, lot.lot_id);
    const tests = (await client.query(
      `SELECT q.test_id, q.lot_id, q.level, q.parameters, q.result, q.inspector_role, q.inspector_name, q.instrument, q.lab_name, q.tested_at,
              (SELECT COALESCE(json_agg(json_build_object('file_id', f.file_id, 'kind', a.kind)), '[]'::json)
                 FROM procurement.rice_quality_file f JOIN procurement.rice_attachment a ON a.file_id = f.file_id WHERE f.test_id = q.test_id) AS files
         FROM procurement.rice_quality_test q WHERE q.lot_id = ANY($1::uuid[]) ORDER BY q.tested_at DESC`,
      [[lot.lot_id, ...t.sources.map((x) => x.lot_id)]],
    )).rows;
    return { lot, ...t, tests };
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ขนส่ง: ค่าขนส่งต่อต้นทาง (บาท/ตัน)

router.get('/transport/rounds', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'carrier');
    await RS.sweep(client);
    const rounds = (await client.query(
      `SELECT ${ROUND_COLS} FROM ${ROUND_FROM} WHERE r.status IN ('open', 'allocating') ORDER BY r.closes_at`,
    )).rows;
    const list = [];
    for (const r of rounds) {
      // eslint-disable-next-line no-await-in-loop
      const origins = (await client.query(
        `SELECT o.offer_id, m.org_name AS mill_name, o.origin_address, o.origin_province, o.max_qty,
                q.price_per_unit AS my_price, q.note AS my_note, q.status AS my_status
           FROM procurement.sourcing_offer o JOIN identity.organization m ON m.org_id = o.mill_org_id
           LEFT JOIN procurement.sourcing_transport_quote q ON q.offer_id = o.offer_id AND q.carrier_org_id = $2
          WHERE o.round_id = $1 AND o.status = 'active' AND o.price_basis = 'ex_mill' AND o.mill_org_id <> $2
          ORDER BY o.origin_province`, [r.round_id, me],
      )).rows;
      list.push({ ...shape(r, 'carrier'), origins });
    }
    return list;
  });
  res.json(out);
}));

router.put('/offers/:id/transport-quote', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'offer_not_found');
  const price = Number(req.body && req.body.price_per_unit);
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  if (!(price > 0) || price > 1e6) fail(400, 'invalid_price_per_unit');
  const out = await db(req, async (client) => {
    need(await loadMe(client, me), 'carrier');
    const o = (await client.query(
      `SELECT o.offer_id, o.mill_org_id, o.price_basis, r.status FROM procurement.sourcing_offer o
         JOIN procurement.sourcing_round r ON r.round_id = o.round_id WHERE o.offer_id = $1 AND o.status = 'active'`, [req.params.id],
    )).rows[0];
    if (!o) fail(404, 'offer_not_found');
    if (!['open', 'allocating'].includes(o.status)) fail(409, 'round_closed');
    if (o.price_basis !== 'ex_mill') fail(409, 'offer_is_delivered_price');
    if (o.mill_org_id === me) fail(409, 'cannot_quote_own_offer');
    const row = (await client.query(
      `INSERT INTO procurement.sourcing_transport_quote (offer_id, carrier_org_id, price_per_unit, note)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (offer_id, carrier_org_id) DO UPDATE SET price_per_unit = EXCLUDED.price_per_unit, note = EXCLUDED.note,
         status = 'active', updated_at = now()
       RETURNING quote_id, price_per_unit, status`, [o.offer_id, me, price, note],
    )).rows[0];
    await logAccess(client, 'write', 'procurement.sourcing_transport_quote', row.quote_id);
    return row;
  });
  res.json(out);
}));

router.post('/offers/:id/transport-quote/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'offer_not_found');
  await db(req, async (client) => {
    const x = await client.query(
      `UPDATE procurement.sourcing_transport_quote SET status = 'withdrawn', updated_at = now()
        WHERE offer_id = $1 AND carrier_org_id = $2 AND status = 'active'`, [req.params.id, me],
    );
    if (!x.rowCount) fail(404, 'quote_not_found');
  });
  res.json({ status: 'withdrawn' });
}));

module.exports = router;
// ระยะ 3 (routes/ricefinance.js) ใช้ตัวตรวจบทบาทเดียวกัน
module.exports.loadMe = loadMe;
module.exports.need = need;
module.exports.createRequirement = createRequirement;
module.exports.txn = txn;
module.exports.readQualityRequirements = readQualityRequirements;
module.exports.SUPPLIER_TYPES = SUPPLIER_TYPES;
