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
 */
const PV = require('./provincial');
const RG = require('./provincialRegion');

const TYPES = {
  seller_fee: { th: 'ค่าธรรมเนียมการขาย (ประมูลรวมออเดอร์)', table: 'procurement.seller_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, seller_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok
            FROM procurement.seller_fee_charge` },
  transport_fee: { th: 'ค่าธรรมเนียมขนส่ง', table: 'procurement.transport_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, carrier_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok
            FROM procurement.transport_fee_charge` },
  coop_sale_fee: { th: 'ค่าธรรมเนียมการขายข้าวของสหกรณ์', table: 'procurement.coop_sale_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, coop_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok
            FROM procurement.coop_sale_fee_charge` },
  machinery_fee: { th: 'ค่าธรรมเนียมเครื่องจักรกล (สุทธิหลังส่วนแบ่งสหกรณ์)', table: 'procurement.machinery_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, provider_org_id AS payer, fee_amount - COALESCE(coop_share_amount, 0) AS amount,
                 COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok
            FROM procurement.machinery_fee_charge` },
  carrier_membership: { th: 'ค่าสมาชิกผู้ขนส่ง', table: 'procurement.carrier_membership_payment',
    sql: `SELECT payment_id AS source_id, payment_no AS source_no, org_id AS payer, amount, COALESCE(decided_at, created_at) AS at, status = 'confirmed' AS ok
            FROM procurement.carrier_membership_payment` },
  // พอร์ทัลบริษัทประกันภัย (grant_insurance_i1.sql) — ผู้จ่าย = บริษัทประกัน แต่นับจังหวัดของผู้เอาประกัน ณ วันออกกรมธรรม์ (region)
  insurance_fee: { th: 'ค่าธรรมเนียมประกันภัย (% ของเบี้ย)', table: 'insurance.fee_charge', region: 'src.region_iso',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, insurer_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok,
                 region_code AS region_iso
            FROM insurance.fee_charge` },
  // ระบบจัดซื้อ SDS R3 (grant_rice_settlement_r3.sql) — ค่าธรรมเนียมตามข้อตกลง ผู้จ่าย = ผู้ซื้อหรือผู้ขายตามข้อตกลง
  procurement_fee: { th: 'ค่าธรรมเนียมระบบจัดซื้อ (ตามข้อตกลง)', table: 'procurement.procurement_fee_charge',
    sql: `SELECT charge_id AS source_id, charge_no AS source_no, payer_org_id AS payer, fee_amount AS amount, COALESCE(decided_at, created_at) AS at, status = 'paid' AS ok
            FROM procurement.procurement_fee_charge` },
};
/** จังหวัด (ISO) ของรายการ: ประเภทที่ระบุ region ใช้ค่านั้น · อื่น ๆ = จังหวัดของผู้จ่าย ณ เวลาที่ได้รับเงิน */
const regionOf = (k, hasRA) => TYPES[k].region || RG.regionSql(hasRA, 'organization', 'src.payer', 'src.at', 'o.region_code');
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
  if (!PERIOD_RE.test(period)) throw PV.httpErr(400, 'invalid_input', { field: 'period' });
  const types = await available(c);
  const hasRA = await RG.hasRegionAt(c); // ระยะ 4: จังหวัดของผู้จ่าย ณ เวลาที่ AgroLink ได้รับเงิน
  const lines = [];
  for (const k of types) {
    // eslint-disable-next-line no-await-in-loop
    const rows = (await c.query(
      `WITH src AS (${TYPES[k].sql}),
            hit AS (
              SELECT DISTINCT ON (src.source_id) src.source_id, src.source_no, src.payer, src.amount, src.at, o.org_name, p.province_code
                FROM src
                JOIN identity.organization o ON o.org_id = src.payer
                JOIN registry.province p ON p.iso_code = ${regionOf(k, hasRA)}
                JOIN provincial.territory t ON t.province_code = p.province_code AND t.agent_org_id = $1
                 AND src.at >= ${WINDOW_START} AND src.at < ${WINDOW_END}
                 AND ${STATUS_AT('src.at')} <> 'suspended'
               WHERE src.ok AND src.amount > 0
                 AND src.at < ((($2 || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'Asia/Bangkok')
                 AND NOT EXISTS (SELECT 1 FROM provincial.statement_line l
                                  WHERE l.revenue_type = $3 AND l.source_id = src.source_id AND l.kind = 'share' AND NOT l.voided
                                    AND l.statement_id IS DISTINCT FROM $4::uuid)
               ORDER BY src.source_id)
       SELECT hit.*, rule.rule_id, COALESCE(rule.share_percent, 0) AS share_percent
         FROM hit ${RULE_LATERAL('$3', '$1', "date_trunc('month', hit.at AT TIME ZONE 'Asia/Bangkok')::date")}
        ORDER BY hit.at`,
      [agentOrgId, period, k, excludeStatement],
    )).rows;
    for (const r of rows) {
      lines.push({ kind: 'share', revenue_type: k, source_id: r.source_id, source_no: r.source_no, payer_org_id: r.payer, payer_name: r.org_name,
        province_code: r.province_code, recognized_at: r.at, base_amount: r2(r.amount), share_percent: Number(r.share_percent), rule_id: r.rule_id,
        share_amount: r2((Number(r.amount) * Number(r.share_percent)) / 100) });
    }
    // หักคืน: เคยเข้าใบ (ไม่ใช่ใบที่กำลังคำนวณ) แต่ตอนนี้ไม่อยู่ในสถานะชำระแล้ว
    // eslint-disable-next-line no-await-in-loop
    const rev = (await c.query(
      `WITH src AS (${TYPES[k].sql})
       SELECT l.* FROM provincial.statement_line l JOIN provincial.statement s ON s.statement_id = l.statement_id
         JOIN src ON src.source_id = l.source_id
        WHERE s.agent_org_id = $1 AND l.revenue_type = $2 AND l.kind = 'share' AND NOT l.voided AND NOT src.ok
          AND l.statement_id IS DISTINCT FROM $3::uuid
          AND NOT EXISTS (SELECT 1 FROM provincial.statement_line x WHERE x.revenue_type = $2 AND x.source_id = l.source_id AND x.kind = 'reversal'
                            AND NOT x.voided AND x.statement_id IS DISTINCT FROM $3::uuid)`,
      [agentOrgId, k, excludeStatement],
    )).rows;
    for (const l of rev) {
      lines.push({ kind: 'reversal', revenue_type: k, source_id: l.source_id, source_no: l.source_no, payer_org_id: l.payer_org_id, payer_name: l.payer_name,
        province_code: l.province_code, recognized_at: l.recognized_at, base_amount: -Number(l.base_amount), share_percent: Number(l.share_percent),
        rule_id: l.rule_id, share_amount: -Number(l.share_amount), note: 'ค่าธรรมเนียมถูกยกเลิกหลังจ่ายส่วนแบ่ง — หักคืน' });
    }
  }
  return lines;
}

/** สรุปตามประเภทรายได้ (ไม่มีชื่อผู้จ่าย — สำหรับตัวแทน) */
function summarize(lines) {
  const by = {};
  for (const l of lines) {
    const k = l.kind === 'manual' ? 'manual' : l.revenue_type;
    by[k] = by[k] || { revenue_type: k, label: k === 'manual' ? 'ปรับยอดโดยส่วนกลาง' : TYPES[k].th, count: 0, base_amount: 0, share_amount: 0, reversals: 0 };
    by[k].count += l.kind === 'reversal' ? 0 : 1;
    by[k].reversals += l.kind === 'reversal' ? 1 : 0;
    by[k].base_amount = r2(by[k].base_amount + Number(l.base_amount || 0));
    by[k].share_amount = r2(by[k].share_amount + Number(l.share_amount));
  }
  const groups = Object.values(by);
  return { groups, base_total: r2(groups.reduce((t, g) => t + g.base_amount, 0)), share_total: r2(groups.reduce((t, g) => t + g.share_amount, 0)) };
}

/** อัตราที่มีผลตอนนี้ของตัวแทน (ต่อประเภท) */
async function currentRates(c, agentOrgId) {
  const month = `${bkkMonth()}-01`;
  const out = [];
  for (const k of await available(c)) {
    // eslint-disable-next-line no-await-in-loop
    const r = (await c.query(
      `SELECT rule.rule_id, rule.share_percent FROM (SELECT 1) x ${RULE_LATERAL('$1', '$2', '$3::date')}`, [k, agentOrgId, month],
    )).rows[0];
    out.push({ revenue_type: k, label: TYPES[k].th, share_percent: r && r.rule_id ? Number(r.share_percent) : 0 });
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
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      `INSERT INTO provincial.statement_line (statement_id, kind, revenue_type, source_id, source_no, payer_org_id, payer_name, province_code, recognized_at,
         base_amount, share_percent, rule_id, share_amount, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [st.statement_id, l.kind, l.revenue_type, l.source_id, l.source_no, l.payer_org_id, l.payer_name, l.province_code, l.recognized_at,
        l.base_amount, l.share_percent, l.rule_id, l.share_amount, l.note || null, by],
    );
  }
  st = await retotal(c, st.statement_id);
  return { statement: st, lines: lines.length, manual };
}

async function retotal(c, statementId) {
  return (await c.query(
    `UPDATE provincial.statement s SET base_total = x.b, share_total = x.s, computed_at = now()
       FROM (SELECT COALESCE(sum(base_amount), 0) AS b, COALESCE(sum(share_amount), 0) AS s FROM provincial.statement_line WHERE statement_id = $1) x
      WHERE s.statement_id = $1 RETURNING s.*`, [statementId],
  )).rows[0];
}

module.exports = {
  regionOf, TYPES, TYPE_KEYS, PERIOD_RE, bkkMonth, available, compute, summarize, currentRates, generate, retotal };
