/**
 * Provincial Portal ระยะ 3 ส่วนที่ 2 — KPI รายจังหวัดรายเดือน + เป้าหมาย (db/grant_provincial_agent_p4.sql)
 *   นับรวมเท่านั้น (ไม่มีข้อมูลรายบุคคล) · จังหวัดของผู้ทำธุรกรรม = จังหวัดในข้อมูลองค์กร/เกษตรกร (region_code)
 *   GMV / องค์กรที่มีธุรกรรม ใช้นิยามเดียวกับ WorkOS (ประเภทธุรกรรมที่เลือก + องค์กรทดสอบที่ตัดออก · lib/workosMetrics.js)
 *     GMV นับที่จังหวัดของผู้ขาย: ตลาดกลาง = ร้าน/องค์กรผู้ขาย · น้ำนมดิบ/เห็ด = สหกรณ์ · ส่งมอบผลผลิตตามสัญญา = ผู้รับซื้อ
 *   ใช้ร่วมกัน: แอดมิน (เทียบผล/ตั้งเป้า) · พอร์ทัลตัวแทน (เป้าหมายและ KPI) · WorkOS (ผลรายจังหวัด)
 */
const W = require('./workos');
const MET = require('./workosMetrics');
const PS = require('./provincialShare');
const RG = require('./provincialRegion');
const CEO = require('./provincialCeo');

const METRICS = {
  new_orgs: { th: 'องค์กรใหม่', unit: 'แห่ง', target: true, def: 'องค์กรที่สมัครในเดือน (ไม่รวมตัวแทน)' },
  new_farmers: { th: 'เกษตรกรใหม่', unit: 'คน', target: true, def: 'เกษตรกรที่ลงทะเบียนในเดือน' },
  active_orgs: { th: 'องค์กรที่มีธุรกรรม', unit: 'แห่ง', target: true, def: 'องค์กรที่มีธุรกรรมสำเร็จอย่างน้อย 1 รายการในเดือน (ประเภทธุรกรรมตามนิยาม Active ของ WorkOS)' },
  gmv: { th: 'มูลค่าธุรกรรมสำเร็จ (GMV)', unit: 'บาท', target: true, def: 'ผลรวมธุรกรรมสำเร็จในเดือน นับที่จังหวัดของผู้ขาย (ประเภทธุรกรรมตามนิยาม GMV ของ WorkOS)' },
  fee_revenue: { th: 'ค่าธรรมเนียมที่ AgroLink ได้รับ', unit: 'บาท', target: true, revenue: true, def: 'ค่าธรรมเนียมที่ชำระแล้วในเดือน ของผู้จ่ายในจังหวัด (5 ประเภทเดียวกับฐานส่วนแบ่ง)' },
  activations: { th: 'ผู้มุ่งหวังที่เปิดใช้งาน', unit: 'ราย', target: true, def: 'ผู้มุ่งหวังใน Pipeline ที่ย้ายเป็น "เปิดใช้งาน" ในเดือน' },
  agent_share: { th: 'ส่วนแบ่งตัวแทน (ออกใบแล้ว)', unit: 'บาท', revenue: true, def: 'ส่วนแบ่งในใบแจ้งยอดที่ยังไม่ยกเลิก ตามเดือนที่ AgroLink ได้รับเงิน (หักคืนแล้ว)' },
  new_leads: { th: 'ผู้มุ่งหวังใหม่', unit: 'ราย', def: 'ผู้มุ่งหวังที่เพิ่มเข้า Pipeline ในเดือน' },
  referrals: { th: 'สมัครผ่านลิงก์ตัวแทน', unit: 'ราย', def: 'เกษตรกร/องค์กรที่สมัครผ่านลิงก์ชวนของตัวแทนในเดือน' },
};
const KEYS = Object.keys(METRICS);
const TARGET_KEYS = KEYS.filter((k) => METRICS[k].target);
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const bkk = (col) => `(${col} AT TIME ZONE 'Asia/Bangkok')::date`;
const r2 = (n) => Math.round(Number(n) * 100) / 100;

/** จังหวัดขององค์กร ณ เวลาที่เกิดรายการ (ระยะ 4 · provincial.region_at) — ยังไม่รัน p5 = จังหวัดปัจจุบัน */
const orgJoin = (has) => (col, at) => `JOIN identity.organization o ON o.org_id = ${col} JOIN registry.province p ON p.iso_code = ${RG.regionSql(has, 'organization', col, at, 'o.region_code')}`;
const P_FILTER = '($3::text[] IS NULL OR p.province_code = ANY($3::text[]))';

async function exists(c, table) {
  return (await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', [table])).rows[0].ok;
}

/** รอบเดือนย้อนหลัง n เดือน (รวมเดือนที่ระบุ) เรียงเก่า → ใหม่ */
function months(end, n) {
  const [y, m] = end.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)).toISOString().slice(0, 7));
}

/**
 * KPI ของเดือน · codes = รายการ province_code (null = ทุกจังหวัด)
 * own = { territory_id, agent_org_id } นับเฉพาะสมาชิกของ CEO รายนั้น ณ เวลาที่เกิดรายการ (จังหวัดหลาย CEO)
 * คืน { [province_code]: { new_orgs, ..., referrals } }
 */
async function compute(c, period, codes = null, own = null) {
  if (!PERIOD_RE.test(period)) throw new Error('invalid_period');
  const r = W.periodRange(period);
  const cfg = await MET.metricConfig(c);
  const has = await RG.hasRegionAt(c);
  const lit = (v) => { if (!/^[0-9a-f-]{36}$/i.test(String(v))) throw new Error('invalid_territory'); return `'${v}'::uuid`; };
  const mine = (type, id, at) => (own ? ` AND provincial.assigned_at('${type}', ${id}, p.province_code, ${at}) = ${lit(own.territory_id)}` : ''); const agent = (col) => (own ? ` AND ${col} = ${lit(own.agent_org_id)}` : '');
  const join0 = orgJoin(has); const ORG_JOIN = (col, at) => `${join0(col, at)}${mine('organization', col, at)}`;
  const PERIOD_END = "(($2::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')";
  const ex = cfg.metric_exclude_orgs;
  const all = (await c.query(`SELECT province_code FROM registry.province p WHERE ${P_FILTER.replace(/\$3/g, '$1')}`, [codes])).rows.map((x) => x.province_code);
  const out = Object.fromEntries(all.map((k) => [k, Object.fromEntries(KEYS.map((m) => [m, 0]))]));
  const add = (metric, rows) => rows.forEach((x) => { if (out[x.province_code]) out[x.province_code][metric] = r2(out[x.province_code][metric] + Number(x.v || 0)); });
  const q = async (metric, sql, extra = []) => add(metric, (await c.query(sql, [r.start, r.end, codes, ...extra])).rows);

  await q('new_orgs', `SELECT p.province_code, count(*) AS v FROM identity.organization o JOIN registry.province p ON p.iso_code = ${RG.regionSql(has, 'organization', 'o.org_id', 'o.created_at', 'o.region_code')}
     WHERE o.org_type <> 'ProvincialAgent' AND ${bkk('o.created_at')} BETWEEN $1 AND $2 AND ${P_FILTER} AND o.org_id <> ALL($4::uuid[])${mine('organization', 'o.org_id', 'now()')} GROUP BY 1`, [ex]);
  await q('new_farmers', `SELECT p.province_code, count(*) AS v FROM identity.farmer f JOIN registry.province p ON p.iso_code = ${RG.regionSql(has, 'farmer', 'f.farmer_id', 'f.created_at', 'f.region_code')}
     WHERE f.status <> 'closed' AND ${bkk('f.created_at')} BETWEEN $1 AND $2 AND ${P_FILTER}${mine('farmer', 'f.farmer_id', 'now()')} GROUP BY 1`);

  // GMV — นับที่จังหวัดของผู้ขาย
  const gf = cfg.metric_gmv_flows;
  if (gf.includes('marketplace') && await exists(c, 'marketplace.product_order')) {
    await q('gmv', `SELECT p.province_code, sum(x.total_price) AS v FROM marketplace.product_order x ${ORG_JOIN('x.org_id', 'x.fulfilled_at')}
       WHERE x.status = 'fulfilled' AND ${bkk('x.fulfilled_at')} BETWEEN $1 AND $2 AND ${P_FILTER}
         AND x.org_id <> ALL($4::uuid[]) AND (x.buyer_org_id IS NULL OR x.buyer_org_id <> ALL($4::uuid[])) GROUP BY 1`, [ex]);
  }
  if (gf.includes('dairy_milk') && await exists(c, 'dairy.milk_intake')) {
    await q('gmv', `SELECT p.province_code, sum(x.amount) AS v FROM dairy.milk_intake x ${ORG_JOIN('x.coop_org_id', 'x.recorded_at')}
       WHERE x.status = 'Accepted' AND ${bkk('x.recorded_at')} BETWEEN $1 AND $2 AND ${P_FILTER} AND x.coop_org_id <> ALL($4::uuid[]) GROUP BY 1`, [ex]);
  }
  if (gf.includes('produce') && await exists(c, 'produce.delivery')) {
    await q('gmv', `SELECT p.province_code, sum(x.total_amount) AS v FROM produce.delivery x ${ORG_JOIN('x.buyer_org_id', 'x.delivered_at')}
       WHERE x.status IN ('accepted', 'settled') AND ${bkk('x.delivered_at')} BETWEEN $1 AND $2 AND ${P_FILTER} AND x.buyer_org_id <> ALL($4::uuid[]) GROUP BY 1`, [ex]);
  }
  if (gf.includes('mushroom') && await exists(c, 'mushroom.sales_order')) {
    await q('gmv', `SELECT p.province_code, sum(x.amount) AS v FROM mushroom.sales_order x ${ORG_JOIN('x.coop_org_id', 'x.delivered_at')}
       WHERE x.status IN ('Delivered', 'Paid') AND ${bkk('x.delivered_at')} BETWEEN $1 AND $2 AND ${P_FILTER} AND x.coop_org_id <> ALL($4::uuid[]) GROUP BY 1`, [ex]);
  }

  // องค์กรที่มีธุรกรรม — ทุกประเภทองค์กร (ตัวแทนไม่นับ)
  const af = cfg.metric_active_flows;
  const parts = [];
  if (af.includes('marketplace') && await exists(c, 'marketplace.product_order')) {
    parts.push(`SELECT org_id AS id FROM marketplace.product_order WHERE status = 'fulfilled' AND ${bkk('fulfilled_at')} BETWEEN $1 AND $2`);
    parts.push(`SELECT buyer_org_id FROM marketplace.product_order WHERE status = 'fulfilled' AND buyer_org_id IS NOT NULL AND ${bkk('fulfilled_at')} BETWEEN $1 AND $2`);
  }
  if (af.includes('dairy_milk') && await exists(c, 'dairy.milk_intake')) parts.push(`SELECT coop_org_id FROM dairy.milk_intake WHERE status = 'Accepted' AND ${bkk('recorded_at')} BETWEEN $1 AND $2`);
  if (af.includes('produce') && await exists(c, 'produce.delivery')) parts.push(`SELECT buyer_org_id FROM produce.delivery WHERE status IN ('accepted', 'settled') AND ${bkk('delivered_at')} BETWEEN $1 AND $2`);
  if (af.includes('mushroom') && await exists(c, 'mushroom.sales_order')) parts.push(`SELECT coop_org_id FROM mushroom.sales_order WHERE status IN ('Delivered', 'Paid') AND ${bkk('delivered_at')} BETWEEN $1 AND $2`);
  if (parts.length) {
    await q('active_orgs', `SELECT p.province_code, count(DISTINCT o.org_id) AS v FROM (${parts.join(' UNION ')}) x ${ORG_JOIN('x.id', PERIOD_END)}
       WHERE o.org_type <> 'ProvincialAgent' AND o.org_id <> ALL($4::uuid[]) AND ${P_FILTER} GROUP BY 1`, [ex]);
  }

  // ค่าธรรมเนียมที่ได้รับ (ทุกประเภทที่ติดตั้ง · ค่าธรรมเนียมประกันภัยนับตามจังหวัดของผู้เอาประกัน)
  for (const k of await PS.available(c)) {
    // eslint-disable-next-line no-await-in-loop
    const join = PS.TYPES[k].region ? `JOIN registry.province p ON p.iso_code = s.region_iso${own ? ` AND provincial.assigned_at(s.own_type, s.own_id, p.province_code, s.at) = ${lit(own.territory_id)}` : ''}` : ORG_JOIN('s.payer', 's.at');
    await q('fee_revenue', `SELECT p.province_code, sum(s.amount) AS v FROM (${PS.TYPES[k].sql}) s ${join}
       WHERE s.ok AND s.amount > 0 AND ${bkk('s.at')} BETWEEN $1 AND $2 AND ${P_FILTER} GROUP BY 1`);
  }
  if (await exists(c, 'provincial.statement_line')) {
    await q('agent_share', `SELECT l.province_code, sum(l.share_amount) AS v FROM provincial.statement_line l
       JOIN provincial.statement s ON s.statement_id = l.statement_id JOIN registry.province p ON p.province_code = l.province_code
      WHERE s.status <> 'void' AND NOT l.voided AND l.kind <> 'manual' AND ${bkk('l.recognized_at')} BETWEEN $1 AND $2 AND ${P_FILTER}${agent('s.agent_org_id')} GROUP BY 1`);
  }
  if (await exists(c, 'provincial.lead')) {
    await q('activations', `SELECT p.province_code, count(*) AS v FROM provincial.lead l JOIN registry.province p ON p.province_code = l.province_code
      WHERE l.stage = 'activation' AND ${bkk('l.activated_at')} BETWEEN $1 AND $2 AND ${P_FILTER}${agent('l.agent_org_id')} GROUP BY 1`);
    await q('new_leads', `SELECT p.province_code, count(*) AS v FROM provincial.lead l JOIN registry.province p ON p.province_code = l.province_code
      WHERE ${bkk('l.created_at')} BETWEEN $1 AND $2 AND ${P_FILTER}${agent('l.agent_org_id')} GROUP BY 1`);
  }
  await q('referrals', `SELECT p.province_code, count(*) AS v FROM provincial.referral x JOIN registry.province p ON p.province_code = x.province_code
    WHERE ${bkk('x.created_at')} BETWEEN $1 AND $2 AND ${P_FILTER}${agent('x.agent_org_id')} GROUP BY 1`);
  return out;
}

/** เป้าของเดือน { [province_code]: { metric: value } } */
async function targets(c, period, codes = null) {
  if (!(await exists(c, 'provincial.target'))) return {};
  const out = {};
  (await c.query(
    `SELECT province_code, metric, target_value::float AS v FROM provincial.target WHERE period = $1 AND ($2::text[] IS NULL OR province_code = ANY($2::text[]))`,
    [period, codes],
  )).rows.forEach((x) => { (out[x.province_code] = out[x.province_code] || {})[x.metric] = x.v; });
  return out;
}

const achievement = (actual, target) => (target > 0 ? Math.round((Number(actual) / target) * 1000) / 10 : null);

/** เป้าของ CEO รายหนึ่งในจังหวัดหลาย CEO */
const ceoTargets = async (c, period, territoryId) => Object.fromEntries((await c.query('SELECT metric, target_value::float AS v FROM provincial.ceo_target WHERE territory_id = $1 AND period = $2', [territoryId, period])).rows.map((x) => [x.metric, x.v]));

/** KPI + เป้า + % ความสำเร็จ ของจังหวัดเดียว (หรือหลายจังหวัด) · own = ของ CEO รายเดียว */
async function withTargets(c, period, codes, own = null) {
  const kpi = await compute(c, period, codes, own);
  const tg = own ? { [codes[0]]: await ceoTargets(c, period, own.territory_id) } : await targets(c, period, codes);
  return Object.fromEntries(Object.entries(kpi).map(([code, v]) => {
    const t = tg[code] || {};
    return [code, { actual: v, target: t, achievement: Object.fromEntries(TARGET_KEYS.map((m) => [m, t[m] === undefined ? null : achievement(v[m], t[m])])) }];
  }));
}

/** เทียบผล 77 จังหวัด (แอดมิน + WorkOS) */
async function comparison(c, period) {
  const data = await withTargets(c, period, null);
  const prov = (await c.query(
    `SELECT p.province_code, p.province_name_th, p.region_th, p.slug, t.status, t.agent_name
       FROM registry.province p
       LEFT JOIN LATERAL (SELECT string_agg(a.org_name, ', ' ORDER BY x.created_at) AS agent_name, CASE WHEN bool_or(x.status = 'active') THEN 'active' WHEN bool_or(x.status = 'pilot') THEN 'pilot' ELSE min(x.status) END AS status
                            FROM provincial.territory x JOIN identity.organization a ON a.org_id = x.agent_org_id WHERE x.province_code = p.province_code AND x.status <> 'ended') t ON true
      ORDER BY p.region_th, p.province_name_th`,
  )).rows;
  const rows = prov.map((p) => ({ ...p, ...data[p.province_code], ceos: [] })); const by = new Map(rows.map((r) => [r.province_code, r]));
  for (const t of (await CEO.ceos(c)).filter((x) => x.shared)) by.get(t.province_code).ceos.push({ territory_id: t.territory_id, ceo_code: t.ceo_code, agent_name: t.agent_name, scope_label: t.scope_label, status: t.status, members: t.members, ...(await withTargets(c, period, [t.province_code], t))[t.province_code] }); // eslint-disable-line no-await-in-loop
  const totals = Object.fromEntries(KEYS.map((m) => [m, r2(rows.reduce((a, x) => a + Number(x.actual[m] || 0), 0))]));
  const withAgent = rows.filter((x) => x.status && x.status !== 'ended');
  const targeted = rows.filter((x) => Object.keys(x.target).length);
  return {
    period, rows, totals,
    summary: {
      provinces_with_agent: withAgent.length,
      provinces_targeted: targeted.length,
      // จังหวัดที่ถึงเป้าทุกตัวชี้วัดที่ตั้งไว้
      provinces_on_target: targeted.filter((x) => Object.values(x.achievement).every((v) => v === null || v >= 100)).length,
    },
    metrics: KEYS.map((k) => ({ key: k, ...METRICS[k] })),
  };
}

module.exports = { METRICS, KEYS, TARGET_KEYS, PERIOD_RE, months, compute, targets, achievement, withTargets, comparison };
