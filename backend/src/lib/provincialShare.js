/**
 * Provincial Portal ระยะ 2 — คำนวณส่วนแบ่งรายได้ตัวแทนจังหวัด (db/grant_provincial_agent_p2.sql)
 *   ฐาน = ค่าธรรมเนียมที่ AgroLink ได้รับแล้ว (ชำระแล้ว/ยืนยันแล้ว) ของผู้จ่ายที่อยู่ในจังหวัด ในช่วงที่ตัวแทนถือเขต
 *   อัตรา = share_rule ที่มีผล ณ ต้นเดือนที่ได้รับเงิน (อัตราเฉพาะตัวแทนก่อน แล้วจึงอัตราทั่วไป)
 *   ใบแจ้งยอดเดือน X = ทุกรายการที่ได้รับเงินก่อนสิ้นเดือน X และยังไม่เคยเข้าใบใด (รวมยอดยืนยันย้อนหลัง)
 *                     + หักคืนรายการที่เคยจ่ายส่วนแบ่งแล้วแต่สถานะเปลี่ยนเป็นไม่ชำระภายหลัง
 *   จังหวัดของผู้จ่าย = จังหวัด ณ เวลาที่ AgroLink ได้รับเงิน (provincial.region_at · grant_provincial_agent_p5.sql) บันทึกไว้ในบรรทัด
 *   ช่วงถือเขตไม่ซ้อนกัน: ตัวแทนรายใหม่เริ่มนับหลังเวลาที่รายเดิมสิ้นสุด (แม้วันเริ่มในสัญญาจะย้อนหลัง)
 *   เขตที่ถูกระงับไม่ได้ส่วนแบ่ง: ค่าธรรมเนียมที่ได้รับเงินระหว่างที่เขตมีสถานะ "ระงับชั่วคราว" ไม่นับ
 *   (สถานะ ณ เวลานั้นอ่านจาก provincial.territory_event · เปิดคืนแล้วนับต่อ แต่ไม่นับย้อนช่วงที่ระงับ)
 *
 * ส่วนแบ่งสองฝั่ง (ระบบสมาชิกระดับประเทศ ช่วง 7 · grant_national_member_m7.sql · lib/sharePolicy.js)
 *   วิธีแบ่งต่อบริการเป็นรุ่น (share_policy) ใช้รุ่นที่มีผล ณ ต้นเดือนที่ได้รับเงิน เหมือนอัตรา
 *   payer = ฝั่งผู้จ่ายฝั่งเดียว (แบบเดิม) · two_sided = แบ่งค่าธรรมเนียมเป็นส่วนผู้ซื้อ/ผู้ขายตามสัดส่วน แล้วคูณอัตราของพันธมิตรที่ดูแลฝั่งนั้น
 *   ฝั่งที่ไม่มีพันธมิตรดูแล หรือไม่รู้จังหวัด = ส่วนนั้นเป็นของ AgroLink (ไม่โอนไปอีกฝั่ง)
 *   เพดานรวมต่อรายการ: ส่วนแบ่งขนส่ง (คิว/เส้นทาง/ศูนย์) จองก่อน ที่เหลือจึงเป็นของพันธมิตรจังหวัด
 *
 * หลาย CEO ต่อจังหวัดและส่วนแบ่งแยกขา (V.8 · grant_provincial_multi_ceo_mc1.sql)
 *   รันไฟล์นี้แล้ว: ผู้มีสิทธิ์ = CEO ของสมาชิกฝั่งนั้น ณ วันที่ยืนยันคำสั่งซื้อ (ord · provincial.ceo_on) แทนวันที่ได้รับเงิน
 *   อัตราและวิธีแบ่งยังเป็นรุ่นของเดือนที่ AgroLink ได้รับค่าธรรมเนียม
 *   legs = ร้อยละต่อฝั่งโดยตรง + Reward + Marketing · บันทึกครบทุกส่วนใน provincial.fee_split (lib/feeSplit.js) ใบแจ้งยอดใช้ยอดเดียวกัน
 */
const PV = require('./provincial');
const RG = require('./provincialRegion');
const SP = require('./sharePolicy');
const CR = require('./ceoRight');

/** วันที่ยืนยันใบสั่งซื้อของใบแจ้งหนี้ (ไม่พบ = วันที่ออกยอดค่าธรรมเนียม) */
const PO_AT = `COALESCE((SELECT COALESCE(po.acknowledged_at, po.issued_at) FROM procurement.invoice i JOIN procurement.purchase_order po ON po.po_id = i.po_id WHERE i.invoice_id = z.invoice_id), z.created_at)`;
const TYPES = {
  seller_fee: { th: 'ค่าธรรมเนียมการขาย (ประมูลรวมออเดอร์)', table: 'procurement.seller_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, seller_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, ${PO_AT} AS ord
            FROM procurement.seller_fee_charge z`,
    parties: `SELECT f.charge_id, COALESCE(po.issued_by_subject_type, 'organization'), COALESCE(po.issued_by_subject_id, g.lead_org_id), 'organization', f.seller_org_id
                FROM procurement.seller_fee_charge f LEFT JOIN procurement.invoice i ON i.invoice_id = f.invoice_id LEFT JOIN procurement.purchase_order po ON po.po_id = i.po_id
                LEFT JOIN procurement.group_buy g ON g.group_buy_id = f.group_buy_id` },
  transport_fee: { th: 'ค่าธรรมเนียมขนส่ง', table: 'procurement.transport_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, carrier_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, COALESCE((SELECT j.assigned_at FROM procurement.transport_job j WHERE j.job_id = z.job_id), created_at) AS ord,
            COALESCE(lj.source_type='local' AND lj.quote->>'local_goods'='true',false) AS local_v7,
            lp.iso_code AS local_iso
            FROM procurement.transport_fee_charge z LEFT JOIN LATERAL
              (SELECT source_type,quote,origin_province FROM procurement.transport_job WHERE job_id=z.job_id) lj ON true
            LEFT JOIN LATERAL (SELECT iso_code FROM registry.province WHERE province_name_th=lj.origin_province LIMIT 1) lp ON true`,
    parties: `SELECT f.charge_id, CASE WHEN j.requester_farmer_id IS NOT NULL THEN 'farmer' ELSE COALESCE(to_jsonb(f)->>'requester_type', 'organization') END, COALESCE(j.requester_farmer_id, j.requester_org_id, g.lead_org_id, (to_jsonb(f)->>'requester_id')::uuid), 'organization', f.carrier_org_id
                FROM procurement.transport_fee_charge f LEFT JOIN procurement.transport_job j ON j.job_id = f.job_id LEFT JOIN procurement.group_buy g ON g.group_buy_id = f.group_buy_id` },
  coop_sale_fee: { th: 'ค่าธรรมเนียมการขายข้าวของสหกรณ์', table: 'procurement.coop_sale_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, coop_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, ${PO_AT} AS ord
            FROM procurement.coop_sale_fee_charge z`,
    parties: `SELECT f.charge_id, po.issued_by_subject_type, po.issued_by_subject_id, 'organization', f.coop_org_id
                FROM procurement.coop_sale_fee_charge f LEFT JOIN procurement.invoice i ON i.invoice_id = f.invoice_id LEFT JOIN procurement.purchase_order po ON po.po_id = i.po_id` },
  machinery_fee: { th: 'ค่าธรรมเนียมเครื่องจักรกล (สุทธิหลังส่วนแบ่งสหกรณ์)', table: 'procurement.machinery_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, provider_org_id AS payer, fee_amount - COALESCE(coop_share_amount, 0) AS amount,
                 COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, COALESCE((SELECT COALESCE(b.decided_at, b.requested_at) FROM marketplace.machinery_booking b WHERE b.booking_id = z.booking_id), created_at) AS ord
            FROM procurement.machinery_fee_charge z`,
    parties: `SELECT f.charge_id, CASE WHEN b.farmer_id IS NOT NULL THEN 'farmer' ELSE 'organization' END, COALESCE(b.farmer_id, b.coop_org_id), 'organization', f.provider_org_id
                FROM procurement.machinery_fee_charge f LEFT JOIN marketplace.machinery_booking b ON b.booking_id = f.booking_id` },
  carrier_membership: { th: 'ค่าสมาชิกผู้ขนส่ง', table: 'procurement.carrier_membership_payment',
    sql: `SELECT payment_id AS source_id, payment_no AS source_no, org_id AS payer, amount, COALESCE(decided_at, created_at) AS at, status = 'confirmed' AS ok, COALESCE(decided_at, created_at) AS ord
            FROM procurement.carrier_membership_payment` },
  // พอร์ทัลบริษัทประกันภัย (grant_insurance_i1.sql) — ผู้จ่าย = บริษัทประกัน แต่นับจังหวัดของผู้เอาประกัน ณ วันออกกรมธรรม์ (region)
  insurance_fee: { th: 'ค่าธรรมเนียมประกันภัย (% ของเบี้ย)', table: 'insurance.fee_charge', region: 'src.region_iso', regionSide: 'buyer',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, insurer_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok,
                 region_code AS region_iso, COALESCE((SELECT p.created_at FROM insurance.policy p WHERE p.policy_id = z.policy_id), created_at) AS ord, (SELECT p.holder_type FROM insurance.policy p WHERE p.policy_id = z.policy_id) AS own_type, (SELECT p.holder_id FROM insurance.policy p WHERE p.policy_id = z.policy_id) AS own_id
            FROM insurance.fee_charge z`,
    parties: `SELECT f.charge_id, p.holder_type, p.holder_id, 'organization', f.insurer_org_id
                FROM insurance.fee_charge f LEFT JOIN insurance.policy p ON p.policy_id = f.policy_id` },
  // ระบบจัดซื้อ SDS R3 (grant_rice_settlement_r3.sql) — ค่าธรรมเนียมตามข้อตกลง ผู้จ่าย = ผู้ซื้อหรือผู้ขายตามข้อตกลง
  procurement_fee: { th: 'ค่าธรรมเนียมระบบจัดซื้อ (ตามข้อตกลง)', table: 'procurement.procurement_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, payer_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, COALESCE((SELECT m.created_at FROM procurement.settlement_statement t JOIN procurement.master_po m ON m.master_id = t.master_id WHERE t.settlement_id = z.settlement_id), created_at) AS ord
            FROM procurement.procurement_fee_charge z`,
    parties: `SELECT f.charge_id, 'organization', t.buyer_org_id, 'organization', t.supplier_org_id
                FROM procurement.procurement_fee_charge f LEFT JOIN procurement.settlement_statement t ON t.settlement_id = f.settlement_id` },
  // ตลาดหลายหมวด (grant_market_order_mk2.sql) — ผู้จ่าย = ร้านค้า · คืนสินค้าแล้วใบเดิมเป็น reversed ส่วนแบ่งกลับรายการเอง
  market_fee: { th: 'ค่าธรรมเนียมตลาดหลายหมวด', table: 'market.fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, seller_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, COALESCE((SELECT COALESCE(s.confirmed_at, s.created_at) FROM market.sale s WHERE s.sale_id = z.sale_id), created_at) AS ord,
            (SELECT to_jsonb(s)->>'buyer_region' FROM market.sale s WHERE s.sale_id = z.sale_id) AS buyer_region, (SELECT (to_jsonb(s)->>'buyer_territory_id')::uuid FROM market.sale s WHERE s.sale_id = z.sale_id) AS buyer_territory
            FROM market.fee_charge z WHERE sale_id IS NOT NULL`, // จังหวัดและเขตของผู้รับ เมื่อสั่งให้คนในครอบครัว (lib/family.js) · อ่านผ่าน jsonb เพราะอาจยังไม่รัน lv1
    parties: `SELECT f.charge_id, s.buyer_type, s.buyer_id, 'organization', f.seller_org_id FROM market.fee_charge f JOIN market.sale s USING (sale_id)` },
  // การจองที่พักและรถเช่า (grant_market_stay_mk8.sql) — นับตามจังหวัดที่ตั้งของที่พักหรือจุดรับรถ ณ วันจอง ไม่ใช่จังหวัดผู้จองหรือที่อยู่บริษัท
  booking_fee: { th: 'ค่าธรรมเนียมการจองที่พักและรถเช่า', table: 'market.booking', region: 'src.region_iso', regionSide: 'seller',
    sql: `SELECT f.charge_id AS source_id, f.charge_no AS source_no, f.seller_org_id AS payer, f.fee_amount AS amount, COALESCE(f.decided_at, f.created_at) AS at, f.status = 'paid' AS ok, k.region_code AS region_iso, k.created_at AS ord, 'organization' AS own_type, f.seller_org_id AS own_id
            FROM market.fee_charge f JOIN market.booking k USING (booking_id)`,
    parties: `SELECT f.charge_id, k.buyer_type, k.buyer_id, 'organization', f.seller_org_id FROM market.fee_charge f JOIN market.booking k USING (booking_id)` },
  // ขนส่งหลายรูปแบบ (grant_multimodal_close_mm3.sql) — ผู้จ่าย = Forwarder · ฝั่งซื้อ = ผู้ว่าจ้าง · ฝั่งขาย = Forwarder · นับ ณ วันที่ยืนยันระวาง
  multimodal_fee: { th: 'ค่าบริการขนส่งหลายรูปแบบ', table: 'multimodal.fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, forwarder_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok, COALESCE((SELECT min(b.created_at) FROM multimodal.booking b WHERE b.shipment_id = z.shipment_id), created_at) AS ord
            FROM multimodal.fee_charge z`,
    parties: `SELECT f.charge_id, s.requester_type, s.requester_id, 'organization', f.forwarder_org_id FROM multimodal.fee_charge f JOIN multimodal.shipment s USING (shipment_id)` },
};
/** จังหวัด (ISO) ของรายการ: ประเภทที่ระบุ region ใช้ค่านั้น · อื่น ๆ = จังหวัดของผู้จ่าย ณ เวลาที่ได้รับเงิน */
const regionOf = (k, hasRA, at = 'src.at') => TYPES[k].region || RG.regionSql(hasRA, 'organization', 'src.payer', at, 'o.region_code');
/** จังหวัด (ISO) ของฝั่ง · ประกันภัยฝั่งผู้ซื้อ = จังหวัดของผู้เอาประกัน ณ วันออกกรมธรรม์ · การจองฝั่งผู้ขาย = จังหวัดที่ตั้งของที่พักหรือจุดรับรถ */
const sideRegion = (k, side, hasRA, at = 'src.at') => {
  if (side === 'payer') return regionOf(k, hasRA, at);
  if(k==='transport_fee') return `CASE WHEN src.local_v7 THEN src.local_iso ELSE provincial.region_at(party.${side}_type,party.${side}_id,${at}) END`;
  if (k === 'market_fee' && side === 'buyer') return `COALESCE(src.buyer_region, provincial.region_at(party.buyer_type, party.buyer_id, ${at}))`;
  return TYPES[k].regionSide === side ? TYPES[k].region : `provincial.region_at(party.${side}_type, party.${side}_id, ${at})`;
};
/** เขตของ CEO ที่มีสิทธิ์ (ชื่อ t) · ready = รัน mc1 แล้ว ใช้วันที่ยืนยันคำสั่งซื้อและรายชื่อสมาชิกที่ยืนยัน · ยังไม่รัน = แบบเดิม */
const who = (k, side) => (k === 'market_fee' && side === 'buyer' ? ["CASE WHEN src.buyer_territory IS NULL THEN party.buyer_type ELSE 'territory' END", 'COALESCE(src.buyer_territory, party.buyer_id)'] : side !== 'payer' ? [`party.${side}_type`, `party.${side}_id`] : TYPES[k].region ? ['src.own_type', 'src.own_id'] : ["'organization'", 'src.payer']);
const ceoJoin = (k, side, hasRA, cr = false) => `CROSS JOIN LATERAL ${CR.lookup(cr, who(k, side), sideRegion(k, side, hasRA, 'src.ord'), 'src.ord', side, k, 'src.source_id')} t JOIN registry.province p ON p.province_code = t.province_code`;
const TYPE_KEYS = Object.keys(TYPES);
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const bkkMonth = (d = new Date()) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 7);

async function available(c) {
  const out = [];
  for (const k of TYPE_KEYS) {
    // eslint-disable-next-line no-await-in-loop
    if ((await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', [TYPES[k].table])).rows[0].ok) out.push(k);
  }
  return out;
}

/**
 * ช่วงที่ตัวแทนถือเขต (เวลาจริง ไม่ซ้อนกับตัวแทนก่อนหน้าในจังหวัดเดียวกัน)
 *   เริ่ม = 00:00 ของวันเริ่ม (เวลาไทย) แต่ไม่ก่อนเวลาที่ตัวแทนรายก่อนสิ้นสุด · จบ = เวลาที่สิ้นสุดเขต หรือสิ้นวันสิ้นสุดสัญญา
 */
const WINDOW_START = `GREATEST(t.starts_on::timestamp AT TIME ZONE 'Asia/Bangkok',
    COALESCE((SELECT max(x.ended_at) FROM provincial.territory x WHERE x.province_code = t.province_code AND x.territory_id <> t.territory_id
               AND x.ended_at IS NOT NULL AND x.created_at < t.created_at), '-infinity'::timestamptz))`;
const WINDOW_END = `LEAST(COALESCE(t.ended_at, 'infinity'::timestamptz),
    COALESCE((t.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Bangkok', 'infinity'::timestamptz))`;

/** สถานะของเขต ณ เวลา at (เหตุการณ์ล่าสุดก่อนหรือ ณ เวลานั้น · ก่อนเหตุการณ์ใด ๆ = สถานะตอนมอบเขต คือเหตุการณ์แรกที่บันทึก) */
const STATUS_AT = (at) => `COALESCE(
    (SELECT e.status FROM provincial.territory_event e WHERE e.territory_id = t.territory_id AND e.created_at <= ${at}
      ORDER BY e.created_at DESC, e.event_id DESC LIMIT 1),
    (SELECT e.status FROM provincial.territory_event e WHERE e.territory_id = t.territory_id ORDER BY e.event_id LIMIT 1),
    t.status)`;

/** อัตราที่มีผล ณ วันที่ (ตัวแทนรายนั้นก่อน แล้วอัตราทั่วไป) */
const RULE_LATERAL = (typeParam, agentParam, dateExpr) => `LEFT JOIN LATERAL (
    SELECT r.rule_id, r.share_percent FROM provincial.share_rule r
     WHERE r.active AND r.revenue_type = ${typeParam} AND (r.agent_org_id = ${agentParam} OR r.agent_org_id IS NULL) AND r.effective_from <= ${dateExpr}
     ORDER BY (r.agent_org_id IS NULL), r.effective_from DESC LIMIT 1) rule ON true`;

/**
 * รายการส่วนแบ่งของตัวแทนสำหรับรอบเดือน (ยังไม่บันทึก)
 * excludeStatement = ใบร่างที่กำลังคำนวณใหม่ (บรรทัดของใบนี้ไม่นับว่า "เข้าใบแล้ว")
 */
async function compute(c, agentOrgId, period, excludeStatement = null) {
  // คำสั่งรวมหลายประเภทรายได้: PostgreSQL ใช้เวลาเตรียม JIT นานกว่าทำงานจริงหลายสิบเท่า จึงปิดเฉพาะช่วงนี้
  await c.query('SET jit = off'); try { return await computeAll(c, agentOrgId, period, excludeStatement); } finally { await c.query('RESET jit').catch(() => {}); }
}
async function computeAll(c, agentOrgId, period, excludeStatement) {
  if (!PERIOD_RE.test(period)) throw PV.httpErr(400, 'invalid_input', { field: 'period' });
  const types = await available(c);
  const hasRA = await RG.hasRegionAt(c); // ระยะ 4: จังหวัดของผู้จ่าย ณ เวลาที่ AgroLink ได้รับเงิน
  const mc = await SP.legsReady(c); const cr = mc && await CR.ready(c); // ขอบเขต CEO ตามหมวดและฝั่ง (lib/ceoRight.js)
  const pol = await SP.ready(c); // ยังไม่รัน grant_national_member_m7.sql = ฝั่งผู้จ่ายฝั่งเดียว ไม่มีเพดาน (แบบเดิม)
  const lines = [];
  for (const k of types) {
    // eslint-disable-next-line no-await-in-loop
    const other = await SP.otherSharesSql(c, k); // eslint-disable-next-line no-await-in-loop
    const modes = pol ? (await c.query('SELECT DISTINCT mode FROM provincial.share_policy WHERE active AND revenue_type = $1', [k])).rows.map((r) => r.mode) : [];
    if(mc && k==='transport_fee' && !modes.includes('legs')) modes.push('legs');
    const sides = ['payer', ...(modes.includes('two_sided') && TYPES[k].parties ? ['buyer', 'seller'] : [])];
    for (const side of sides) {
      const two = side !== 'payer';
      // eslint-disable-next-line no-await-in-loop
      const rows = (await c.query(
        `WITH src AS (${TYPES[k].sql}),
              ${two ? `party(charge_id, buyer_type, buyer_id, seller_type, seller_id) AS (${TYPES[k].parties}),` : ''}
              hit AS (
                SELECT DISTINCT ON (src.source_id) src.source_id, src.source_no, src.payer, src.amount, src.at, o.org_name, p.province_code,
                       ${pol ? 'pol.policy_id, pol.buyer_portion, pol.cap_percent' : 'NULL::uuid AS policy_id, NULL::numeric AS buyer_portion, 100::numeric AS cap_percent'},
                       ${two ? `party.${side}_type AS party_type, party.${side}_id AS party_id` : 'NULL::text AS party_type, NULL::uuid AS party_id'}, ${other} AS other_shares
                  FROM src
                  JOIN identity.organization o ON o.org_id = src.payer
                  ${two ? 'JOIN party ON party.charge_id = src.source_id' : ''}
                  ${pol ? `${SP.policyLateral('$3', "date_trunc('month', src.at AT TIME ZONE 'Asia/Bangkok')::date")}` : ''}
                  ${mc ? ceoJoin(k, side, hasRA, cr) : `JOIN registry.province p ON p.iso_code = ${sideRegion(k, side, hasRA)}
                  JOIN provincial.territory t ON t.province_code = p.province_code
                   AND src.at >= ${WINDOW_START} AND src.at < ${WINDOW_END}
                   AND ${STATUS_AT('src.at')} <> 'suspended'`}
                 WHERE src.ok AND src.amount > 0 ${k==='transport_fee'?'AND NOT src.local_v7':''} AND t.agent_org_id = $1 ${mc ? "AND t.reason = 'ok'" : ''}
                   ${pol ? `AND COALESCE(pol.mode, 'payer') = '${two ? 'two_sided' : 'payer'}'` : ''}
                   AND src.at < ((($2 || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'Asia/Bangkok')
                   AND NOT EXISTS (SELECT 1 FROM provincial.statement_line l
                                    WHERE l.revenue_type = $3 AND l.source_id = src.source_id AND l.kind = 'share' AND NOT l.voided
                                      ${two ? `AND l.side IN ('payer', '${side}')` : ''}
                                      AND l.statement_id IS DISTINCT FROM $4::uuid)
                 ORDER BY src.source_id)
         SELECT hit.*, rule.rule_id, COALESCE(rule.share_percent, 0) AS share_percent
           FROM hit ${RULE_LATERAL('$3', '$1', "date_trunc('month', hit.at AT TIME ZONE 'Asia/Bangkok')::date")}
          ORDER BY hit.at`,
        [agentOrgId, period, k, excludeStatement],
      )).rows;
      for (const r of rows) {
        const a = SP.sideAmount({ fee: r.amount, side, rate: r.share_percent, portion: r.buyer_portion, cap: r.cap_percent, other: r.other_shares });
        lines.push({ kind: 'share', revenue_type: k, side, source_id: r.source_id, source_no: r.source_no, payer_org_id: r.payer, payer_name: r.org_name,
          province_code: r.province_code, recognized_at: r.at, base_amount: a.base, share_percent: Number(r.share_percent), rule_id: r.rule_id,
          share_amount: a.share, capped: a.capped, fee_amount: r2(r.amount), policy_id: r.policy_id, party_type: r.party_type, party_id: r.party_id });
      }
    }
    // แบบแยกขา: ยอดจากบันทึกการแบ่ง (รายการที่ยังไม่บันทึกคำนวณสดด้วยสูตรเดียวกัน)
    if (modes.includes('legs')) lines.push(...await require('./feeSplit').linesFor(c, k, agentOrgId, period, excludeStatement)); // eslint-disable-line no-await-in-loop, global-require
    // หักคืน: เคยเข้าใบ (ไม่ใช่ใบที่กำลังคำนวณ) แต่ตอนนี้ไม่อยู่ในสถานะชำระแล้ว
    // eslint-disable-next-line no-await-in-loop
    const rev = (await c.query(
      `WITH src AS (${TYPES[k].sql})
       SELECT l.* FROM provincial.statement_line l JOIN provincial.statement s ON s.statement_id = l.statement_id
         JOIN src ON src.source_id = l.source_id
        WHERE s.agent_org_id = $1 AND l.revenue_type = $2 AND l.kind = 'share' AND NOT l.voided AND NOT src.ok
          AND l.statement_id IS DISTINCT FROM $3::uuid
          AND NOT EXISTS (SELECT 1 FROM provincial.statement_line x WHERE x.revenue_type = $2 AND x.source_id = l.source_id AND x.kind = 'reversal' ${pol ? 'AND x.side = l.side' : ''}
                            AND NOT x.voided AND x.statement_id IS DISTINCT FROM $3::uuid)`,
      [agentOrgId, k, excludeStatement],
    )).rows;
    for (const l of rev) {
      lines.push({ kind: 'reversal', revenue_type: k, side: l.side || 'payer', source_id: l.source_id, source_no: l.source_no, payer_org_id: l.payer_org_id, payer_name: l.payer_name,
        province_code: l.province_code, recognized_at: l.recognized_at, base_amount: -Number(l.base_amount), share_percent: Number(l.share_percent),
        rule_id: l.rule_id, share_amount: -Number(l.share_amount), capped: Boolean(l.capped), fee_amount: l.fee_amount, policy_id: l.policy_id, party_type: l.party_type, party_id: l.party_id,
        note: 'ค่าธรรมเนียมถูกยกเลิกหลังจ่ายส่วนแบ่ง — หักคืน' });
    }
  }
  return lines;
}

/** แบบแยกขาที่ CEO รายเดียวดูแลทั้งสองฝั่ง: ฐานเดียวกันนับครั้งเดียว (ฝั่งผู้ขายไม่นับซ้ำ) */
const same = (l) => l.side === 'seller' && !l.rule_id && Boolean(l.source_id);
const repeat = (l, lines) => same(l) && lines.some((x) => x.side === 'buyer' && x.kind === l.kind && x.source_id === l.source_id && Number(x.base_amount) === Number(l.base_amount));
/** สรุปตามประเภทรายได้ (ไม่มีชื่อผู้จ่าย — สำหรับตัวแทน) */
function summarize(lines) {
  const by = {};
  for (const l of lines) {
    const k = l.kind === 'manual' ? 'manual' : l.revenue_type;
    by[k] = by[k] || { revenue_type: k, label: k === 'manual' ? 'ปรับยอดโดยส่วนกลาง' : TYPES[k].th, count: 0, base_amount: 0, share_amount: 0, reversals: 0, capped: 0, sides: {} };
    by[k].count += l.kind === 'reversal' ? 0 : 1;
    by[k].reversals += l.kind === 'reversal' ? 1 : 0;
    by[k].base_amount = r2(by[k].base_amount + (repeat(l, lines) ? 0 : Number(l.base_amount || 0)));
    by[k].share_amount = r2(by[k].share_amount + Number(l.share_amount));
    by[k].capped += l.capped && l.kind === 'share' ? 1 : 0;
    if (l.side === 'buyer' || l.side === 'seller') by[k].sides[l.side] = r2((by[k].sides[l.side] || 0) + Number(l.share_amount));
  }
  const groups = Object.values(by);
  return { groups, base_total: r2(groups.reduce((t, g) => t + g.base_amount, 0)), share_total: r2(groups.reduce((t, g) => t + g.share_amount, 0)) };
}

/** อัตราที่มีผลตอนนี้ของตัวแทน (ต่อประเภท) */
async function currentRates(c, agentOrgId) {
  const month = `${bkkMonth()}-01`;
  const out = [];
  const pol = await SP.ready(c);
  for (const k of await available(c)) {
    // eslint-disable-next-line no-await-in-loop
    const r = (await c.query(
      `SELECT rule.rule_id, rule.share_percent FROM (SELECT 1) x ${RULE_LATERAL('$1', '$2', '$3::date')}`, [k, agentOrgId, month],
    )).rows[0];
    const p = pol ? (await c.query(`SELECT pol.* FROM (SELECT 1) x ${SP.policyLateral('$1', '$2::date')}`, [k, month])).rows[0] : null; // eslint-disable-line no-await-in-loop
    const two = Boolean(p && p.mode === 'two_sided');
    if (p && p.mode === 'legs') { out.push({ revenue_type: k, label: TYPES[k].th, mode: 'legs', share_percent: Number(p.buyer_percent) + Number(p.seller_percent), buyer_percent: Number(p.buyer_percent), seller_percent: Number(p.seller_percent), buyer_portion: null }); continue; }
    out.push({ revenue_type: k, label: TYPES[k].th, share_percent: r && r.rule_id ? Number(r.share_percent) : 0, mode: two ? 'two_sided' : 'one_sided', buyer_portion: two ? Number(p.buyer_portion) : null });
  }
  return out;
}

/** สร้าง/คำนวณใบร่างใหม่ของตัวแทนสำหรับรอบเดือน (ใบที่อนุมัติแล้วแก้ไม่ได้) · keepEmpty=false = ไม่สร้างใบเปล่า */
async function generate(c, agentOrgId, period, by, { keepEmpty = false } = {}) {
  const cur = (await c.query(`SELECT * FROM provincial.statement WHERE agent_org_id = $1 AND period = $2 AND status <> 'void' FOR UPDATE`, [agentOrgId, period])).rows[0];
  if (cur && cur.status !== 'draft') return { statement: cur, locked: true };
  const lines = await compute(c, agentOrgId, period, cur ? cur.statement_id : null);
  const manual = cur ? (await c.query(`SELECT count(*)::int AS n FROM provincial.statement_line WHERE statement_id = $1 AND kind = 'manual'`, [cur.statement_id])).rows[0].n : 0;
  if (!cur && !lines.length && !keepEmpty) return { statement: null, empty: true };
  let st = cur;
  if (!st) {
    const no = (await c.query(`SELECT 'PS-' || replace($1, '-', '') || '-' || lpad(nextval('provincial.statement_seq')::text, 5, '0') AS no`, [period])).rows[0].no;
    st = (await c.query(`INSERT INTO provincial.statement (statement_no, agent_org_id, period, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
      [no, agentOrgId, period, by])).rows[0];
  } else {
    await c.query(`DELETE FROM provincial.statement_line WHERE statement_id = $1 AND kind <> 'manual'`, [st.statement_id]);
  }
  const cols = ['kind', 'revenue_type', 'source_id', 'source_no', 'payer_org_id', 'payer_name', 'province_code', 'recognized_at', 'base_amount', 'share_percent', 'rule_id', 'share_amount', 'note',
    ...((await SP.ready(c)) ? ['side', 'policy_id', 'fee_amount', 'capped', 'party_type', 'party_id'] : [])];
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    await c.query(`INSERT INTO provincial.statement_line (statement_id, created_by, ${cols.join(', ')}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')})`,
      [st.statement_id, by, ...cols.map((x) => (l[x] === undefined ? null : l[x]))]);
  }
  st = await retotal(c, st.statement_id);
  return { statement: st, lines: lines.length, manual };
}

/**
 * เปลี่ยนวิธีแบ่ง → ใบร่างที่มีรายการของบริการนี้ตั้งแต่เดือนที่เริ่มใช้ ถูกคำนวณใหม่ทั้งหมด (ใบที่อนุมัติแล้วไม่แตะ)
 * ลบบรรทัดเก่าของทุกใบก่อนแล้วจึงคำนวณ เพื่อไม่ให้บรรทัดแบบเดิมในใบร่างของรายหนึ่งกันสิทธิ์อีกฝั่ง
 */
async function refreshDrafts(c, type, from, by) {
  const drafts = (await c.query(
    `SELECT s.statement_id, s.agent_org_id, s.period FROM provincial.statement s
      WHERE s.status = 'draft' AND EXISTS (SELECT 1 FROM provincial.statement_line l WHERE l.statement_id = s.statement_id AND l.revenue_type = $1 AND l.kind = 'share'
              AND l.recognized_at >= (($2 || '-01')::date)::timestamp AT TIME ZONE 'Asia/Bangkok') ORDER BY s.period, s.statement_no FOR UPDATE`, [type, from],
  )).rows;
  if (!drafts.length) return 0;
  await require('./feeSplit').sync(c); // eslint-disable-line global-require
  await c.query(`DELETE FROM provincial.statement_line WHERE statement_id = ANY($1::uuid[]) AND kind = 'share' AND revenue_type = $2`, [drafts.map((d) => d.statement_id), type]);
  for (const d of drafts) await generate(c, d.agent_org_id, d.period, by, { keepEmpty: true }); // eslint-disable-line no-await-in-loop
  return drafts.length;
}

/** จำลองกับค่าธรรมเนียมจริงย้อนหลัง (อ่านอย่างเดียว ไม่บันทึก) — ใช้อัตราเดียวกับพันธมิตรทุกราย · rows ละหนึ่งค่าธรรมเนียม */
async function simulateReal(c, { type, months, mode, rate, portion, cap, legs = null }) {
  if (!(await available(c)).includes(type)) throw PV.httpErr(400, 'invalid_input', { field: 'revenue_type' });
  const hasRA = await RG.hasRegionAt(c);
  const T = TYPES[type];
  const mc = await SP.legsReady(c); const cr = mc && await CR.ready(c);
  const live = (side) => (mc ? `LEFT JOIN LATERAL (SELECT p.province_name_th AS prov, CASE WHEN t.reason = 'ok' THEN t.agent_org_id END AS agent FROM ${CR.lookup(cr, who(type, side), sideRegion(type, side, hasRA, 'src.ord'), 'src.ord', side, type, 'src.source_id')} t LEFT JOIN registry.province p ON p.province_code = t.province_code) ${side} ON true` : `LEFT JOIN LATERAL (SELECT p.province_name_th AS prov, t.agent_org_id AS agent FROM registry.province p
      LEFT JOIN provincial.territory t ON t.province_code = p.province_code AND src.at >= ${WINDOW_START} AND src.at < ${WINDOW_END} AND ${STATUS_AT('src.at')} <> 'suspended'
     WHERE p.iso_code = ${sideRegion(type, side, hasRA)} ORDER BY t.agent_org_id NULLS LAST LIMIT 1) ${side} ON true`);
  const LIMIT = 20000;
  const rows = (await c.query(
    `WITH src AS (${T.sql})${T.parties ? `, party(charge_id, buyer_type, buyer_id, seller_type, seller_id) AS (${T.parties})` : ''}
     SELECT src.amount, ${await SP.otherSharesSql(c, type)} AS other, payer.agent AS payer_agent, payer.prov AS payer_prov
            ${T.parties ? ', buyer.agent AS buyer_agent, buyer.prov AS buyer_prov, seller.agent AS seller_agent, seller.prov AS seller_prov' : ''}
       FROM src JOIN identity.organization o ON o.org_id = src.payer ${T.parties ? 'LEFT JOIN party ON party.charge_id = src.source_id' : ''}
       ${live('payer')} ${T.parties ? `${live('buyer')} ${live('seller')}` : ''}
      WHERE src.ok AND src.amount > 0 AND src.at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') - make_interval(months => $1)) AT TIME ZONE 'Asia/Bangkok'
      ORDER BY src.at DESC LIMIT ${LIMIT}`, [months - 1],
  )).rows;
  const z = () => ({ buyer: 0, seller: 0, payer: 0, logistics: 0, agrolink: 0, reward: 0, marketing: 0 });
  const now = z(); const old = z(); const prov = {};
  const cover = { buyer: 0, seller: 0, payer: 0, both: 0 };
  let fees = 0; let capped = 0;
  for (const r of rows) {
    const rt = (side) => (r[`${side}_agent`] ? rate : null);
    const L = legs ? SP.splitLegs({ fee: r.amount, other: r.other, pct: legs, buyerOk: Boolean(r.buyer_agent), sellerOk: Boolean(r.seller_agent) }) : null;
    const n = L ? { ...L, payer: 0, agrolink: L.hq } : SP.split({ fee: r.amount, mode, rateBuyer: rt('buyer'), rateSeller: rt('seller'), ratePayer: rt('payer'), portion, cap, other: r.other });
    const p = SP.split({ fee: r.amount, mode: 'payer', ratePayer: rt('payer'), cap, other: r.other });
    for (const k of Object.keys(now)) { now[k] += n[k] || 0; old[k] += p[k] || 0; }
    fees += Number(r.amount); capped += n.capped ? 1 : 0;
    for (const side of ['buyer', 'seller', 'payer']) {
      if (r[`${side}_agent`]) cover[side] += 1;
      if (n[side] > 0) prov[r[`${side}_prov`]] = (prov[r[`${side}_prov`]] || 0) + n[side];
    }
    if (r.buyer_agent && r.seller_agent) cover.both += 1;
  }
  const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v)]));
  return { count: rows.length, truncated: rows.length === LIMIT, fees: r2(fees), result: round(now), one_sided: round(old), capped, covered: cover,
    provinces: Object.entries(prov).map(([province, share]) => ({ province, share: r2(share) })).sort((a, b) => b.share - a.share).slice(0, 10) };
}

async function retotal(c, statementId) {
  const two = await SP.ready(c);
  return (await c.query(
    `UPDATE provincial.statement s SET base_total = x.b, share_total = x.s, computed_at = now()
       FROM (SELECT COALESCE(sum(l.base_amount) ${two ? `FILTER (WHERE NOT (l.side = 'seller' AND EXISTS (SELECT 1 FROM provincial.statement_line z WHERE z.statement_id = l.statement_id AND z.source_id = l.source_id AND z.revenue_type = l.revenue_type AND z.kind = l.kind AND z.side = 'buyer' AND z.base_amount = l.base_amount AND l.rule_id IS NULL)))` : ''}, 0) AS b, COALESCE(sum(l.share_amount), 0) AS s
               FROM provincial.statement_line l WHERE l.statement_id = $1) x
      WHERE s.statement_id = $1 RETURNING s.*`, [statementId],
  )).rows[0];
}

module.exports = {
  ceoJoin, sideRegion, who, regionOf, WINDOW_START, WINDOW_END, STATUS_AT, RULE_LATERAL, TYPES, TYPE_KEYS, PERIOD_RE, bkkMonth, available, compute, summarize, currentRates, generate, retotal, refreshDrafts, simulateReal };
