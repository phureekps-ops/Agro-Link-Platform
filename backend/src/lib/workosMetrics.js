/**
 * AgroLink WorkOS Phase 3 — ตัวชี้วัดที่ระบบคำนวณเอง (Spec §13 Integration: AgroLink Platform → KPI)
 *
 *   ดึงจากฐานข้อมูลแพลตฟอร์มเดียวกัน (อ่านอย่างเดียว · นับรวมเท่านั้น ไม่ดึงข้อมูลรายบุคคลมาเก็บ)
 *   และจากข้อมูล WorkOS เอง (งานตรงเวลา, งบประมาณ, เอกสารเบิกจ่าย, เงินสด)
 *
 *   นิยามเป็น "ค่าตั้งต้น" ที่ต้องให้ผู้บริหารยืนยัน (Spec §7: Active ต้องมี qualifying event, GMV เฉพาะธุรกรรมสำเร็จ)
 *   ปรับได้ที่ Administration → นิยามตัวชี้วัด: เลือกธุรกรรมที่นับเป็น GMV / Active และองค์กรทดสอบที่ต้องตัดออก
 *
 *   KPI ที่ผูก auto_metric: ระบบเติม "ผลจริง" ให้ (ผู้ใช้แก้เองไม่ได้) · เจ้าของ KPI ใส่เป้าและส่ง · ผู้อนุมัติอนุมัติตามเดิม
 *   ผลที่ส่ง/อนุมัติแล้วไม่ถูกเขียนทับ (ตัวเลขที่อนุมัติคงที่ ตรวจย้อนหลังได้)
 */
const W = require('./workos');

const FLOWS = {
  dairy_milk: 'รับซื้อน้ำนมดิบ (ผ่านเกณฑ์)',
  marketplace: 'คำสั่งซื้อในตลาดกลางที่ส่งมอบแล้ว',
  produce: 'ส่งมอบผลผลิตตามสัญญาที่ผู้ซื้อรับแล้ว',
  mushroom: 'ขายเห็ดที่ส่งมอบ/ชำระแล้ว',
};
const DEFAULTS = { metric_gmv_flows: Object.keys(FLOWS), metric_active_flows: ['dairy_milk', 'marketplace', 'mushroom'], metric_exclude_orgs: [] };

/** วันในเวลาไทยของ timestamp column */
const bkk = (col) => `(${col} AT TIME ZONE 'Asia/Bangkok')::date`;

const METRICS = {
  'platform.gmv': {
    label: 'GMV (มูลค่าธุรกรรมสำเร็จ)', unit: 'บาท', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'ผลรวมมูลค่าธุรกรรมที่สำเร็จในรอบ ตามประเภทธุรกรรมที่เลือก · ไม่รวมที่ถูกปฏิเสธ/ยกเลิก และองค์กรทดสอบที่ตัดออก',
    async compute(c, r, cfg) {
      const parts = [];
      const ex = cfg.metric_exclude_orgs;
      const f = cfg.metric_gmv_flows;
      if (f.includes('dairy_milk')) parts.push(['dairy_milk', `SELECT coalesce(sum(amount), 0) AS v FROM dairy.milk_intake WHERE status = 'Accepted' AND ${bkk('recorded_at')} BETWEEN $1 AND $2 AND coop_org_id <> ALL($3::uuid[])`]);
      if (f.includes('marketplace')) parts.push(['marketplace', `SELECT coalesce(sum(total_price), 0) AS v FROM marketplace.product_order WHERE status = 'fulfilled' AND ${bkk('fulfilled_at')} BETWEEN $1 AND $2 AND org_id <> ALL($3::uuid[]) AND (buyer_org_id IS NULL OR buyer_org_id <> ALL($3::uuid[]))`]);
      if (f.includes('produce')) parts.push(['produce', `SELECT coalesce(sum(total_amount), 0) AS v FROM produce.delivery WHERE status IN ('accepted', 'settled') AND ${bkk('delivered_at')} BETWEEN $1 AND $2 AND (buyer_org_id IS NULL OR buyer_org_id <> ALL($3::uuid[]))`]);
      if (f.includes('mushroom')) parts.push(['mushroom', `SELECT coalesce(sum(amount), 0) AS v FROM mushroom.sales_order WHERE status IN ('Delivered', 'Paid') AND ${bkk('delivered_at')} BETWEEN $1 AND $2 AND coop_org_id <> ALL($3::uuid[])`]);
      const detail = {};
      for (const [k, sql] of parts) detail[k] = Math.round(Number((await c.query(sql, [r.start, r.end, ex])).rows[0].v) * 100) / 100;
      return { value: Math.round(Object.values(detail).reduce((a, v) => a + v, 0) * 100) / 100, detail };
    },
  },
  'platform.coops_active': {
    label: 'สหกรณ์ที่ใช้งานจริง (Active)', unit: 'แห่ง', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'สหกรณ์ที่มีธุรกรรมสำเร็จอย่างน้อย 1 รายการในรอบ ตามประเภทที่เลือก (การ login อย่างเดียวไม่นับ)',
    async compute(c, r, cfg) {
      const f = cfg.metric_active_flows;
      const q = [];
      if (f.includes('dairy_milk')) q.push(`SELECT coop_org_id AS id FROM dairy.milk_intake WHERE status = 'Accepted' AND ${bkk('recorded_at')} BETWEEN $1 AND $2`);
      if (f.includes('marketplace')) q.push(`SELECT org_id FROM marketplace.product_order WHERE status = 'fulfilled' AND ${bkk('fulfilled_at')} BETWEEN $1 AND $2`);
      if (f.includes('mushroom')) q.push(`SELECT coop_org_id FROM mushroom.sales_order WHERE status IN ('Delivered', 'Paid') AND ${bkk('delivered_at')} BETWEEN $1 AND $2`);
      if (!q.length) return { value: 0, detail: {} };
      const v = (await c.query(
        `SELECT count(DISTINCT o.org_id)::int AS v FROM (${q.join(' UNION ')}) x JOIN identity.organization o ON o.org_id = x.id
          WHERE o.org_type = 'Cooperative' AND o.org_id <> ALL($3::uuid[])`, [r.start, r.end, cfg.metric_exclude_orgs],
      )).rows[0].v;
      return { value: v, detail: { flows: f } };
    },
  },
  'platform.farmers_active': {
    label: 'เกษตรกรที่ใช้งานจริง (Active)', unit: 'คน', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'เกษตรกรที่มีธุรกรรมสำเร็จในรอบ: ส่งน้ำนมผ่านเกณฑ์ (สมาชิกที่ผูกบัญชีเกษตรกร) หรือได้รับสินค้าที่สั่งในตลาดกลาง',
    async compute(c, r, cfg) {
      const f = cfg.metric_active_flows;
      const q = [];
      if (f.includes('dairy_milk')) q.push(`SELECT m.farmer_id AS id FROM dairy.milk_intake i JOIN dairy.member m ON m.member_id = i.member_id WHERE i.status = 'Accepted' AND m.farmer_id IS NOT NULL AND ${bkk('i.recorded_at')} BETWEEN $1 AND $2 AND i.coop_org_id <> ALL($3::uuid[])`);
      if (f.includes('marketplace')) q.push(`SELECT farmer_id FROM marketplace.product_order WHERE status = 'fulfilled' AND farmer_id IS NOT NULL AND ${bkk('fulfilled_at')} BETWEEN $1 AND $2 AND org_id <> ALL($3::uuid[])`);
      if (!q.length) return { value: 0, detail: {} };
      return { value: (await c.query(`SELECT count(DISTINCT id)::int AS v FROM (${q.join(' UNION ')}) x`, [r.start, r.end, cfg.metric_exclude_orgs])).rows[0].v, detail: { flows: f } };
    },
  },
  'platform.coops_verified': {
    label: 'สหกรณ์ที่ผ่าน KYB (สะสม)', unit: 'แห่ง', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'สหกรณ์ที่ยืนยันตัวตนองค์กร (KYB Verified) สะสม ณ สิ้นรอบ',
    async compute(c, r, cfg) {
      return { value: (await c.query(
        `SELECT count(*)::int AS v FROM identity.organization WHERE org_type = 'Cooperative' AND kyb_status = 'Verified' AND ${bkk('created_at')} <= $1 AND org_id <> ALL($2::uuid[])`,
        [r.end, cfg.metric_exclude_orgs],
      )).rows[0].v };
    },
  },
  'platform.coops_new': {
    label: 'สหกรณ์ใหม่ในรอบ', unit: 'แห่ง', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'สหกรณ์ที่ลงทะเบียนในแพลตฟอร์มภายในรอบ',
    async compute(c, r, cfg) {
      return { value: (await c.query(
        `SELECT count(*)::int AS v FROM identity.organization WHERE org_type = 'Cooperative' AND ${bkk('created_at')} BETWEEN $1 AND $2 AND org_id <> ALL($3::uuid[])`,
        [r.start, r.end, cfg.metric_exclude_orgs],
      )).rows[0].v };
    },
  },
  'platform.farmers_registered': {
    label: 'เกษตรกรที่ลงทะเบียน (สะสม)', unit: 'คน', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'เกษตรกรที่ลงทะเบียนและยังไม่ปิดบัญชี สะสม ณ สิ้นรอบ',
    async compute(c, r) {
      return { value: (await c.query(`SELECT count(*)::int AS v FROM identity.farmer WHERE status <> 'closed' AND ${bkk('created_at')} <= $1`, [r.end])).rows[0].v };
    },
  },
  'platform.milk_kg': {
    label: 'ปริมาณน้ำนมดิบที่รับซื้อ', unit: 'กก.', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'น้ำหนักน้ำนมดิบที่ผ่านเกณฑ์ในรอบ (ทุกศูนย์รับน้ำนมในแพลตฟอร์ม)',
    async compute(c, r, cfg) {
      return { value: Math.round(Number((await c.query(
        `SELECT coalesce(sum(weight_kg), 0) AS v FROM dairy.milk_intake WHERE status = 'Accepted' AND ${bkk('recorded_at')} BETWEEN $1 AND $2 AND coop_org_id <> ALL($3::uuid[])`,
        [r.start, r.end, cfg.metric_exclude_orgs],
      )).rows[0].v) * 100) / 100 };
    },
  },
  // ตัวแทนจังหวัด (Provincial Portal · grant_provincial_agent_p1–p4.sql) — ผลรายจังหวัดดูที่ WorkOS → Provinces
  'provincial.provinces_live': {
    label: 'จังหวัดที่มีตัวแทน (นำร่อง/ใช้งาน)', unit: 'จังหวัด', direction: 'higher', scope: 'company', group: 'platform',
    definition: 'จังหวัดที่มีตัวแทนถือเขตอยู่ ณ สิ้นรอบ (เริ่มเขตแล้ว และยังไม่สิ้นสุด)',
    async compute(c, r) {
      return { value: (await c.query(
        `SELECT count(DISTINCT province_code)::int AS v FROM provincial.territory
          WHERE starts_on <= $1 AND (ended_at IS NULL OR ${bkk('ended_at')} > $1)`, [r.end],
      )).rows[0].v };
    },
  },
  'provincial.agent_share': {
    label: 'ส่วนแบ่งรายได้ตัวแทนจังหวัด', unit: 'บาท', direction: 'lower', scope: 'company', group: 'platform',
    definition: 'ส่วนแบ่งในใบแจ้งยอดตัวแทนที่ไม่ถูกยกเลิก ตามเดือนที่ AgroLink ได้รับค่าธรรมเนียม (หักคืนแล้ว · ไม่รวมรายการปรับยอดเอง)',
    async compute(c, r) {
      return { value: Math.round(Number((await c.query(
        `SELECT coalesce(sum(l.share_amount), 0) AS v FROM provincial.statement_line l JOIN provincial.statement s ON s.statement_id = l.statement_id
          WHERE s.status <> 'void' AND NOT l.voided AND l.kind <> 'manual' AND ${bkk('l.recognized_at')} BETWEEN $1 AND $2`, [r.start, r.end],
      )).rows[0].v) * 100) / 100 };
    },
  },
  'workos.on_time_completion': {
    label: 'งานเสร็จตรงเวลา (On-time completion)', unit: '%', direction: 'higher', scope: 'department', group: 'workos',
    definition: 'งานที่ส่งมอบไม่เกินกำหนดและผ่านการตรวจรับ ÷ งานที่ครบกำหนดในรอบ × 100 (Spec §7) · ไม่นับงานที่ยกเลิก · ของฝ่ายเจ้าของ KPI (KPI องค์กร = ทุกฝ่าย)',
    async compute(c, r, cfg, kpi) {
      const row = (await c.query(
        `SELECT count(*)::int AS due, count(*) FILTER (WHERE status = 'completed' AND ${bkk('completed_at')} <= due_date)::int AS on_time
           FROM workos.task WHERE status <> 'cancelled' AND due_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR department_id = $3)`,
        [r.start, r.end, kpi && kpi.level !== 'company' ? kpi.department_id : null],
      )).rows[0];
      return { value: row.due ? Math.round((row.on_time / row.due) * 1000) / 10 : null, detail: row };
    },
  },
  'workos.overdue_tasks': {
    label: 'งานค้างเกินกำหนด', unit: 'งาน', direction: 'lower', scope: 'department', group: 'workos',
    definition: 'งานที่ยังไม่ปิดและเลยกำหนดส่ง ณ สิ้นรอบ (หรือวันนี้ถ้ายังไม่สิ้นรอบ) · ของฝ่ายเจ้าของ KPI',
    async compute(c, r, cfg, kpi) {
      const asOf = r.end < W.bangkokToday() ? r.end : W.bangkokToday();
      return { value: (await c.query(
        `SELECT count(*)::int AS v FROM workos.task WHERE due_date < $1 AND (status NOT IN ('completed', 'cancelled') OR (status = 'completed' AND ${bkk('completed_at')} > $1))
            AND ($2::uuid IS NULL OR department_id = $2)`, [asOf, kpi && kpi.level !== 'company' ? kpi.department_id : null],
      )).rows[0].v };
    },
  },
  'finance.budget_variance': {
    label: 'Budget variance (สะสมทั้งปี)', unit: '%', direction: 'lower', scope: 'company', group: 'finance',
    definition: '(จ่ายจริงสะสมถึงสิ้นรอบในบรรทัดงบ − งบที่อนุมัติทั้งปี) ÷ งบที่อนุมัติ × 100 (Spec §7) · ใช้คู่กับเป้าตามสัดส่วนเวลา',
    async compute(c, r) {
      const y = Number(r.end.slice(0, 4));
      const row = (await c.query(
        `SELECT (SELECT coalesce(sum(approved_amount), 0) FROM workos.budget WHERE status = 'approved' AND fiscal_year = $1) AS budget,
                (SELECT coalesce(sum(e.amount), 0) FROM workos.expense e JOIN workos.budget b ON b.budget_id = e.budget_id AND b.status = 'approved' AND b.fiscal_year = $1
                  WHERE e.status = 'paid' AND e.paid_on <= $2) AS actual`, [y, r.end],
      )).rows[0];
      return { value: W.budgetVariance(row.actual, row.budget), detail: { budget: Number(row.budget), actual: Number(row.actual) } };
    },
  },
  'finance.doc_completeness': {
    label: 'เอกสารเบิกจ่ายครบ', unit: '%', direction: 'higher', scope: 'company', group: 'finance',
    definition: 'คำขอเบิกที่จ่ายในรอบและมีหลักฐานแนบ ÷ คำขอเบิกที่จ่ายทั้งหมดในรอบ × 100',
    async compute(c, r) {
      const row = (await c.query(
        `SELECT count(*)::int AS paid, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM workos.evidence x WHERE x.entity_type = 'expense' AND x.entity_id = e.expense_id))::int AS docs
           FROM workos.expense e WHERE e.status = 'paid' AND e.source = 'request' AND e.paid_on BETWEEN $1 AND $2`, [r.start, r.end],
      )).rows[0];
      return { value: row.paid ? Math.round((row.docs / row.paid) * 1000) / 10 : null, detail: row };
    },
  },
  'finance.cash_position': {
    label: 'Cash position', unit: 'บาท', direction: 'higher', scope: 'company', group: 'finance',
    definition: 'ยอดเงินสดที่ตรวจแล้วล่าสุดของแต่ละบัญชี ณ สิ้นรอบ รวมกัน',
    async compute(c, r) {
      const rows = (await c.query(
        `SELECT DISTINCT ON (account) account, as_of, amount FROM workos.cash_position WHERE status = 'verified' AND as_of <= $1 ORDER BY account, as_of DESC`, [r.end],
      )).rows;
      return { value: rows.length ? Math.round(rows.reduce((a, x) => a + Number(x.amount), 0) * 100) / 100 : null, detail: { accounts: rows.length } };
    },
  },
};

async function metricConfig(c) {
  const cfg = { ...DEFAULTS };
  try {
    (await c.query(`SELECT key, value FROM workos.setting WHERE key LIKE 'metric\\_%'`)).rows.forEach((r) => { if (Array.isArray(r.value)) cfg[r.key] = r.value; });
  } catch (e) { /* ยังไม่รัน migration */ }
  cfg.metric_exclude_orgs = cfg.metric_exclude_orgs.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  return cfg;
}

/** คำนวณตัวชี้วัด 1 ตัวของรอบ · คืน { value, detail, status: 'ok' | 'error', error? } */
async function computeMetric(c, key, period, kpi = null, cfg = null) {
  const m = METRICS[key];
  const r = W.periodRange(period);
  if (!m || !r) return { value: null, status: 'error', error: 'unknown_metric_or_period' };
  // เรียกนอกธุรกรรม (autocommit) — ตารางของแพลตฟอร์มที่ยังไม่มีในฐานข้อมูลจะได้ status 'error' โดยไม่กระทบส่วนอื่น
  try {
    const out = await m.compute(c, r, cfg || await metricConfig(c), kpi);
    return { value: out.value, detail: out.detail || null, status: 'ok', computed_at: new Date().toISOString() };
  } catch (e) {
    return { value: null, status: 'error', error: String(e.message || e).slice(0, 200) };
  }
}

/** รอบที่ต้องคำนวณของ KPI (รอบปัจจุบัน + รอบก่อนหน้า เพื่อให้ส่งผลต้นเดือนได้) */
function periodsFor(kpi, today = W.bangkokToday()) {
  const ym = today.slice(0, 7);
  const prev = new Date(`${ym}-01T00:00:00Z`); prev.setUTCMonth(prev.getUTCMonth() - 1);
  if (kpi.frequency === 'quarterly') {
    const q = (s) => `${s.slice(0, 4)}-Q${Math.floor((Number(s.slice(5, 7)) - 1) / 3) + 1}`;
    const pq = new Date(`${ym}-01T00:00:00Z`); pq.setUTCMonth(pq.getUTCMonth() - 3);
    return [...new Set([q(ym), q(pq.toISOString().slice(0, 7))])];
  }
  return [ym, prev.toISOString().slice(0, 7)];
}

/**
 * เติมผลจริงของ KPI อัตโนมัติ: ร่าง/ตีกลับ → อัปเดตผลจริง · ส่งแล้ว/อนุมัติแล้ว → ไม่แตะ
 * คืนจำนวนแถวที่สร้าง/อัปเดต
 */
async function refreshAutoKpis(c, { kpiId = null } = {}) {
  const cfg = await metricConfig(c);
  const kpis = (await c.query(`SELECT * FROM workos.kpi WHERE active AND auto_metric IS NOT NULL AND ($1::uuid IS NULL OR kpi_id = $1)`, [kpiId])).rows;
  let n = 0;
  for (const k of kpis) {
    for (const p of periodsFor(k)) {
      const m = await computeMetric(c, k.auto_metric, p, k, cfg);
      if (m.status !== 'ok') continue;
      const prev = (await c.query('SELECT * FROM workos.kpi_result WHERE kpi_id = $1 AND period = $2', [k.kpi_id, p])).rows[0];
      if (prev && ['submitted', 'approved'].includes(prev.status)) continue;
      const ach = W.achievement(k.direction, prev ? prev.target : null, m.value);
      await c.query(
        `INSERT INTO workos.kpi_result (kpi_id, period, actual, achievement, kpi_version, status, actual_source, computed_at, compute_detail)
         VALUES ($1, $2, $3, $4, $5, 'draft', 'auto', now(), $6)
         ON CONFLICT (kpi_id, period) DO UPDATE SET actual = EXCLUDED.actual, achievement = EXCLUDED.achievement, actual_source = 'auto',
           computed_at = now(), compute_detail = EXCLUDED.compute_detail, updated_at = now()`,
        [k.kpi_id, p, m.value, ach ? ach.raw : null, k.version, JSON.stringify({ metric: k.auto_metric, ...(m.detail || {}) })],
      );
      n += 1;
    }
  }
  return n;
}

function catalog() {
  return Object.entries(METRICS).map(([key, m]) => ({ key, label: m.label, unit: m.unit, direction: m.direction, scope: m.scope, group: m.group, definition: m.definition }));
}

module.exports = { METRICS, FLOWS, DEFAULTS, catalog, metricConfig, computeMetric, refreshAutoKpis, periodsFor };
