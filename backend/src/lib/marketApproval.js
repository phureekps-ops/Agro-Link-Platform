/**
 * ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (db/grant_market_open_approval.sql)
 *   rfq_auction    — POST /procurement/auctions ของสหกรณ์ = คำขอ · อนุมัติแล้วสร้าง procurement.auction เริ่มตอนอนุมัติ
 *   sourcing_round — POST /ricetrade/requirements ของสหกรณ์ = รอบสถานะ pending_approval · อนุมัติแล้วเปิดรับข้อเสนอ
 */
const CP = require('./coopPlan');
const MT = require('./marketTerms');

const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });

/** สหกรณ์ (บทบาท Cooperative ที่ยืนยันแล้ว) ต้องขออนุมัติทุกครั้ง · องค์กรอื่นเปิดได้ตามเดิม */
const needsApproval = (c, orgId) => CP.isCooperative(c, orgId);

// ทุกคำขอมีเอกสารประกอบตลาด (สเปค มาตรฐาน เงื่อนไขของผู้ซื้อ — lib/marketTerms.js) · conditions = เงื่อนไขเพิ่มเติมที่ผู้ซื้อกรอกมาพร้อมคำขอ
async function requestRfqAuction(c, { orgId, rfqId, durationMinutes, bidVisibility, conditions, standardIds, standardFiles }) {
  if (conditions) MT.cleanConditions(conditions); // ตรวจก่อนบันทึกคำขอ
  const pending = (await c.query(`SELECT request_id FROM procurement.market_open_request WHERE rfq_id = $1 AND status = 'pending'`, [rfqId])).rows[0];
  if (pending) throw httpErr(409, 'auction_request_pending');
  // ผู้ซื้อต้องแนบมาตรฐานสินค้า (เลือกจากคลัง/ที่ระบบแนะนำ หรือแนบไฟล์เอง)
  const standards = await MT.checkRequestStandards(c, { kind: 'rfq_auction', rfq_id: rfqId }, { standardIds, standardFiles });
  const row = (await c.query(
    `INSERT INTO procurement.market_open_request (kind, org_id, rfq_id, duration_minutes, bid_visibility)
     VALUES ('rfq_auction', $1, $2, $3, $4) RETURNING request_id, kind, status, duration_minutes, bid_visibility, created_at, rfq_id, org_id`,
    [orgId, rfqId, durationMinutes, bidVisibility],
  )).rows[0];
  await MT.init(c, row, { conditions, standards });
  return row;
}

async function requestRound(c, { orgId, roundId, durationMinutes, requestedStartsAt, conditions, standardIds, standardFiles }) {
  if (conditions) MT.cleanConditions(conditions);
  const standards = await MT.checkRequestStandards(c, { kind: 'sourcing_round', round_id: roundId }, { standardIds, standardFiles });
  const row = (await c.query(
    `INSERT INTO procurement.market_open_request (kind, org_id, round_id, duration_minutes, requested_starts_at)
     VALUES ('sourcing_round', $1, $2, $3, $4) RETURNING request_id, kind, status, duration_minutes, created_at, round_id, org_id`,
    [orgId, roundId, durationMinutes, requestedStartsAt],
  )).rows[0];
  await MT.init(c, row, { conditions, standards });
  return row;
}

/**
 * ผู้ซื้อที่ไม่ต้องขออนุมัติ (ไม่ใช่สหกรณ์) เปิดตลาดเองทันที — ยังต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql)
 *   บันทึกเป็นคำขอสถานะ approved + auto_opened พร้อมเอกสารประกอบตลาด (สเปค มาตรฐาน เงื่อนไข) ที่ล็อกตอนเปิด
 *   kind = rfq_auction (rfqId, auctionId, bidVisibility) | sourcing_round (roundId) · client อยู่ในธุรกรรมแล้ว
 */
async function recordDirectOpen(c, {
  kind, orgId, rfqId = null, roundId = null, auctionId = null, bidVisibility = null, startsAt, closesAt, conditions, standards,
}) {
  const minutes = Math.max(5, Math.min(43200, Math.round((new Date(closesAt).getTime() - new Date(startsAt).getTime()) / 60e3)));
  const row = (await c.query(
    `INSERT INTO procurement.market_open_request (kind, org_id, rfq_id, round_id, duration_minutes, bid_visibility, status, decided_at, decided_by,
            auction_id, opened_starts_at, opened_closes_at, auto_opened)
     VALUES ($1, $2, $3, $4, $5, $6, 'approved', now(), 'auto:direct', $7, $8, $9, true) RETURNING *`,
    [kind, orgId, rfqId, roundId, minutes, kind === 'rfq_auction' ? bidVisibility || 'live' : null, auctionId,
      new Date(startsAt).toISOString(), new Date(closesAt).toISOString()],
  )).rows[0];
  await MT.init(c, row, { conditions, standards });
  await MT.finalizeDirect(c, row, `org:${orgId}`);
  return row;
}

/** รอบเพิ่ม (follow-up) ของความต้องการซื้อ: คัดลอกเอกสารประกอบตลาดของรอบหลัก · คืน request_id (รอบหลักไม่มีเอกสาร = null) */
async function copyTermsToRound(c, parentRoundId, child) {
  const p = (await c.query(
    `SELECT q.org_id, t.spec, t.conditions, t.standard_ids, t.attachments, t.standards_snapshot, t.content_sha256
       FROM procurement.market_open_request q JOIN procurement.market_terms t ON t.request_id = q.request_id
      WHERE q.round_id = $1 ORDER BY q.created_at DESC LIMIT 1`, [parentRoundId],
  )).rows[0];
  if (!p) return null;
  const minutes = Math.max(5, Math.min(43200, Math.round((new Date(child.closes_at) - new Date(child.starts_at)) / 60e3)));
  const q = (await c.query(
    `INSERT INTO procurement.market_open_request (kind, org_id, round_id, duration_minutes, status, decided_at, decided_by, opened_starts_at, opened_closes_at, auto_opened)
     VALUES ('sourcing_round', $1, $2, $3, 'approved', now(), 'auto:follow_up', $4, $5, true) RETURNING request_id`,
    [p.org_id, child.round_id, minutes, new Date(child.starts_at).toISOString(), new Date(child.closes_at).toISOString()],
  )).rows[0];
  await c.query(
    `INSERT INTO procurement.market_terms (request_id, spec, conditions, standard_ids, attachments, standards_snapshot, content_sha256, updated_by, finalized_at, finalized_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'system', now(), 'auto:follow_up')`,
    [q.request_id, JSON.stringify(p.spec), JSON.stringify(p.conditions), p.standard_ids, JSON.stringify(p.attachments || []),
      p.standards_snapshot ? JSON.stringify(p.standards_snapshot) : null, p.content_sha256],
  );
  return q.request_id;
}

/** ประเภทผู้ขายที่ทีมงานเห็นเป็นตัวเลือกแรกตามหมวดของประกาศ RFQ (other = ทุกองค์กร) */
const RFQ_SELLER_ROLES = {
  input_product: ['InputSupplier', 'FeedSupplier'],
  produce: ['Mill', 'Cooperative', 'RiceCollector', 'SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier'],
  processed_good: ['Mill', 'Cooperative', 'InputSupplier', 'FeedSupplier', 'AgriCommunityEnterprise', 'SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier'],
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

/** คำค้นสินค้า: เกรดปุ๋ย N-P-K (เช่น 46-0-0) หรือคำในชื่อสินค้า (ตัดคำทั่วไป) */
const STOP = new Set(['สำหรับ', 'สมาชิก', 'จำนวน', 'ต้องการ', 'ล็อต', 'ประมูล', 'ซื้อ', 'ด่วน', 'ทดสอบ']);
function productTerms(text) {
  const t = String(text || '');
  const npk = (t.match(/\b\d{1,2}-\d{1,2}-\d{1,2}\b/) || [null])[0];
  const words = t.replace(/\b\d{1,2}-\d{1,2}-\d{1,2}\b/g, ' ').split(/[\s,()/·]+/)
    .map((w) => w.trim()).filter((w) => w.length >= 3 && !/^[\d.]+$/.test(w) && !STOP.has(w)).slice(0, 4);
  return { npk, words };
}

/**
 * ตารางผู้ขายที่ทีมงานเลือกเชิญ (ยืนยันตัวตนแล้ว · ไม่ใช่ผู้ขอ · บทบาทตรงกับตลาด) — เรียงผู้ที่ "มีสินค้าที่จะประมูล" ก่อน:
 *   ประกาศขายสินค้านี้ในตลาดข้าว/วัตถุดิบ/ปุ๋ย (supply_listing) · สินค้าในแค็ตตาล็อก (marketplace.product_listing — เกรดปุ๋ย/ชื่อสินค้า) ·
 *   ทะเบียนสินค้าที่ทีมงานตรวจแล้ว · พร้อมใบอนุญาตขาย จังหวัด และราคาประกาศ
 *   q = ค้นชื่อ · all = ไม่กรองตามบทบาท (เฉพาะ RFQ) · onlyProduct = เฉพาะผู้ที่มีสินค้านี้
 */
async function sellerCandidates(c, requestId, { q = '', all = false, onlyProduct = false } = {}) {
  const r = await loadRequest(c, requestId);
  const roles = all && r.kind === 'rfq_auction' ? null : await sellerRoles(c, r);
  let invited = r.invited_org_ids || [];
  let commodityId = null; let text = ''; let productKeywords = [];
  if (r.kind === 'sourcing_round') {
    const rd = (await c.query(
      `SELECT r.commodity_id, r.product_description, cm.name_th, cm.code FROM procurement.sourcing_round r
         LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id WHERE r.round_id = $1`, [r.round_id],
    )).rows[0];
    commodityId = rd.commodity_id;
    text = `${(rd.code || '').replace(/^FERT-/, '')} ${rd.name_th || rd.product_description || ''}`;
    if (!invited.length) invited = (await c.query('SELECT supplier_org_id FROM procurement.sourcing_round_invite WHERE round_id = $1', [r.round_id])).rows.map((x) => x.supplier_org_id);
  } else {
    const f = (await c.query(
      `SELECT f.title, p.name_th, p.npk_grade, p.keywords, cm.commodity_id FROM procurement.rfq f
         LEFT JOIN procurement.rfq_product p ON p.product_code = f.product_code
         LEFT JOIN procurement.commodity cm ON cm.code = p.commodity_code WHERE f.rfq_id = $1`, [r.rfq_id],
    )).rows[0];
    text = f.npk_grade ? `${f.npk_grade} ${f.name_th}` : f.title;
    commodityId = f.commodity_id || null; // สินค้าในรายการที่ผูกตลาดข้าว/วัตถุดิบ/ปุ๋ย → ผู้ประกาศขายสินค้านั้น
    productKeywords = f.keywords || [];
  }
  const t = productTerms(text);
  const npk = t.npk;
  const words = [...new Set([...productKeywords.filter((k) => k.length >= 3 && k !== 'ปุ๋ย'), ...t.words])].slice(0, 6);
  const has = async (t) => (await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', [t])).rows[0].ok;
  const hasListing = commodityId && await has('procurement.supply_listing');
  const hasDocs = await has('procurement.supplier_compliance_doc');
  const hasCatalog = (npk || words.length) && await has('marketplace.product_listing');
  const rows = (await c.query(
    `WITH base AS (
       SELECT o.org_id, o.org_name, o.region_code, o.notify_email IS NOT NULL AS has_email, array_agg(DISTINCT x.role_type) AS roles
         FROM identity.organization o JOIN identity.organization_role x ON x.org_id = o.org_id AND x.status = 'Verified'
        WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND ($2::text[] IS NULL OR x.role_type = ANY ($2::text[]))
          AND ($3 = '' OR o.org_name ILIKE '%' || $3 || '%')
        GROUP BY o.org_id, o.org_name, o.region_code, o.notify_email)
     SELECT b.*, b.org_id = ANY ($5::uuid[]) AS invited,
            ${hasListing ? `(SELECT json_build_object('tons', COALESCE(SUM(l.available_tons), 0), 'count', count(*), 'min_price', MIN(l.price_indication),
                    'provinces', COALESCE(array_agg(DISTINCT l.province), '{}'), 'grades', COALESCE(array_agg(DISTINCT l.grade) FILTER (WHERE l.grade IS NOT NULL), '{}'))
               FROM procurement.supply_listing l WHERE l.org_id = b.org_id AND l.status = 'active' AND l.commodity_id = $4::uuid)` : `json_build_object('tons', 0, 'count', ($4::uuid IS NULL AND false)::int)`} AS listing,
            ${hasCatalog ? `(SELECT json_build_object('count', count(*), 'min_price', MIN(pl.unit_price), 'price_unit', MIN(pl.price_unit),
                    'names', COALESCE((array_agg(pl.product_name || COALESCE(' · ' || pl.brand, '') ORDER BY pl.unit_price))[1:3], '{}'))
               FROM marketplace.product_listing pl WHERE pl.org_id = b.org_id AND pl.is_active
                AND (($6::text IS NOT NULL AND (pl.fertilizer_npk_grade = $6 OR pl.product_name ILIKE '%' || $6 || '%'))
                  OR ($6::text IS NULL AND EXISTS (SELECT 1 FROM unnest($7::text[]) w WHERE pl.product_name ILIKE '%' || w || '%'))))`
    : `json_build_object('count', ($6::text IS NULL AND $7::text[] IS NULL AND false)::int)`} AS catalog,
            ${hasDocs ? `EXISTS (SELECT 1 FROM procurement.supplier_compliance_doc d WHERE d.org_id = b.org_id AND d.kind = 'sales_license' AND d.status = 'verified')` : 'false'} AS has_license,
            ${hasDocs ? `EXISTS (SELECT 1 FROM procurement.supplier_compliance_doc d WHERE d.org_id = b.org_id AND d.kind = 'product_registration' AND d.status = 'verified' AND d.commodity_id = $4::uuid)` : 'false'} AS has_registration
       FROM base b`,
    [r.org_id, roles, String(q || '').slice(0, 80), commodityId, invited, npk, words],
  )).rows.map((x) => {
    const listing = x.listing || { tons: 0, count: 0 };
    const catalog = x.catalog || { count: 0 };
    const hasProduct = Number(listing.count) > 0 || Number(catalog.count) > 0 || x.has_registration;
    return {
      org_id: x.org_id, org_name: x.org_name, region_code: x.region_code, roles: x.roles, has_email: x.has_email, invited: x.invited,
      has_license: x.has_license, has_registration: x.has_registration, has_product: hasProduct,
      listed_tons: Number(listing.tons || 0), listing_count: Number(listing.count || 0), listing_min_price: listing.min_price === null || listing.min_price === undefined ? null : Number(listing.min_price),
      listing_provinces: listing.provinces || [], listing_grades: listing.grades || [],
      catalog_count: Number(catalog.count || 0), catalog_names: catalog.names || [], catalog_min_price: catalog.min_price === null || catalog.min_price === undefined ? null : Number(catalog.min_price), catalog_price_unit: catalog.price_unit || null,
    };
  }).filter((x) => !onlyProduct || x.has_product || x.invited)
    .sort((a, b) => (b.invited - a.invited) || (b.has_product - a.has_product) || (b.listed_tons - a.listed_tons) || (b.catalog_count - a.catalog_count)
      || (b.has_registration - a.has_registration) || a.org_name.localeCompare(b.org_name, 'th'))
    .slice(0, 300);
  return { kind: r.kind, roles, invited_count: invited.length, product_terms: { npk, words }, with_product: rows.filter((x) => x.has_product).length, sellers: rows };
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
 *   startsAt/closesAt: วัน-เวลาเปิด/ปิดตลาดที่ทีมงานกำหนด (ว่าง = ตามคำขอ) · inviteIds: ผู้ขายที่เข้าร่วม (บังคับ — ยกเว้นรอบที่สหกรณ์เชิญไว้แล้ว)
 *   ประมูล RFQ ที่ทีมงานอนุมัติปิดตามเวลาที่ประกาศเท่านั้น (scheduled_by)
 */
async function approve(c, requestId, { by, note, startsAt: sRaw, closesAt: cRaw, inviteIds }) {
  const q = await loadRequest(c, requestId, true);
  if (q.status !== 'pending') throw httpErr(409, 'request_not_pending', { current_status: q.status });
  const { startsAt, closesAt } = schedule(q, sRaw, cRaw);
  const invites = await checkInvites(c, q, inviteIds && inviteIds.length === 0 ? null : inviteIds);
  // ข้อมูลต้องครบก่อนเปิดตลาด: สเปค · มาตรฐานสินค้า · เงื่อนไขเพิ่มเติมของผู้ซื้อ · ภาพสินค้า · รายชื่อผู้ขายที่เชิญ
  //   (ความต้องการซื้อแบบเชิญเฉพาะรายที่สหกรณ์เชิญไว้แล้ว ใช้รายชื่อเดิมได้) · บันทึกภาพนิ่งที่ประกาศ
  let hasInvites = !!(invites && invites.length);
  if (!hasInvites && q.kind === 'sourcing_round') {
    hasInvites = (await c.query('SELECT count(*)::int AS n FROM procurement.sourcing_round_invite WHERE round_id = $1', [q.round_id])).rows[0].n > 0;
  }
  await MT.finalize(c, q, by, { extraMissing: hasInvites ? [] : ['invited_sellers'] });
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

module.exports = { needsApproval, requestRfqAuction, requestRound, recordDirectOpen, copyTermsToRound, approve, reject, withdraw, sellerCandidates, sellerRolesOf: sellerRoles, httpErr };
