/**
 * AgroLink WorkOS Phase 3 (Intelligence) — grant_workos_phase3.sql
 *
 *   /workos/metrics/catalog                    ตัวชี้วัดที่ระบบคำนวณได้ + นิยามปัจจุบัน
 *   /workos/admin/metric-settings (GET/PUT)    นิยาม GMV / Active · องค์กรทดสอบที่ตัดออก · CEO Weekly Brief ทางอีเมล
 *   /workos/admin/metrics/refresh              คำนวณผล KPI อัตโนมัติทันที
 *   /workos/dashboard/brief                    Management Brief (กฎตายตัว ไม่ใช้ AI)
 *   /workos/dashboard/analytics                Business & Revenue Analytics 12 เดือน
 *   /workos/reports/options · /workos/reports/:type/:fmt (pdf | xlsx)
 *   /workos/dashboard/provinces?period=        ผลรายจังหวัด (ตัวแทน KPI เป้า · lib/provincialKpi.js) — เฉพาะผู้เห็นทั้งบริษัท
 */
const W = require('../lib/workos');
const M = require('../lib/workosMetrics');
const I = require('../lib/workosInsights');
const R = require('../lib/workosReports');
const N = require('../lib/workosNotify');
const jobs = require('../lib/jobs');
const { withServiceRole } = require('../db/pool');
const { fail } = require('../lib/authn');

const prevMonths = (end, n) => {
  const out = [];
  const [y, m] = end.split('-').map(Number);
  for (let i = n - 1; i >= 0; i -= 1) out.push(new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
  return out;
};
const cache = new Map(); // analytics: คำนวณหนัก เก็บไว้ 10 นาที
const mondayOf = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };

function install(router, h) {
  const { db, tx, audit, isUuid, wrap, needAdmin } = h;

  // =========================================================================
  // ตัวชี้วัดอัตโนมัติ
  // =========================================================================
  router.get('/metrics/catalog', wrap(async (_req, res) => {
    res.json(await db(async (c) => ({ metrics: M.catalog(), config: await M.metricConfig(c), flows: M.FLOWS })));
  }));
  router.get('/admin/metric-settings', needAdmin, wrap(async (_req, res) => {
    res.json(await db(async (c) => {
      const cfg = await M.metricConfig(c);
      const orgs = cfg.metric_exclude_orgs.length ? (await c.query('SELECT org_id, org_name, org_type FROM identity.organization WHERE org_id = ANY($1::uuid[])', [cfg.metric_exclude_orgs])).rows : [];
      const wb = (await c.query(`SELECT value FROM workos.setting WHERE key = 'weekly_brief_enabled'`)).rows[0];
      const last = (await c.query(`SELECT value, updated_at FROM workos.setting WHERE key = 'weekly_brief_last'`)).rows[0];
      return { config: cfg, flows: M.FLOWS, excluded: orgs, weekly_brief_enabled: wb ? wb.value !== false : true, weekly_brief_last: last ? last.value : null, email_configured: N.mailConfigured() };
    }));
  }));
  router.put('/admin/metric-settings', needAdmin, wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const flows = (v, k) => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || v.some((x) => !M.FLOWS[x])) fail(400, 'invalid_field', { field: k });
      return [...new Set(v)];
    };
    const gmv = flows(b.metric_gmv_flows, 'metric_gmv_flows');
    const act = flows(b.metric_active_flows, 'metric_active_flows');
    let ex;
    if (b.metric_exclude_orgs !== undefined) {
      const list = Array.isArray(b.metric_exclude_orgs) ? b.metric_exclude_orgs : String(b.metric_exclude_orgs).split(/[\s,]+/);
      ex = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
      if (ex.length > 500 || ex.some((x) => !isUuid(x))) fail(400, 'invalid_field', { field: 'metric_exclude_orgs' });
    }
    const out = await tx(async (c) => {
      const before = await M.metricConfig(c);
      if (ex && ex.length) {
        const found = (await c.query('SELECT org_id FROM identity.organization WHERE org_id = ANY($1::uuid[])', [ex])).rows.map((r) => r.org_id);
        const missing = ex.filter((x) => !found.includes(x));
        if (missing.length) fail(400, 'unknown_organization', { org_ids: missing.slice(0, 10) });
      }
      const put = (k, v) => c.query(
        `INSERT INTO workos.setting (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [k, JSON.stringify(v), u.user_id],
      );
      if (gmv) await put('metric_gmv_flows', gmv);
      if (act) await put('metric_active_flows', act);
      if (ex) await put('metric_exclude_orgs', ex);
      if (typeof b.weekly_brief_enabled === 'boolean') await put('weekly_brief_enabled', b.weekly_brief_enabled);
      const after = await M.metricConfig(c);
      await audit(c, u.user_id, 'metric_settings.update', 'setting', 'metrics', before, { ...after, weekly_brief_enabled: b.weekly_brief_enabled });
      return after;
    });
    cache.clear();
    const refreshed = await db((c) => M.refreshAutoKpis(c));
    res.json({ config: out, refreshed });
  }));
  router.post('/admin/metrics/refresh', needAdmin, wrap(async (_req, res) => {
    let n = 0;
    const status = await jobs.runOnce('workos-kpi-auto', async () => { n = await db((c) => M.refreshAutoKpis(c)); });
    cache.clear();
    res.json({ status, refreshed: n });
  }));

  // =========================================================================
  // Management Brief + Analytics
  // =========================================================================
  // =========================================================================
  // ผลรายจังหวัด (Provincial Portal ระยะ 3) — อ่านอย่างเดียว ตัวเลขรวมเท่านั้น
  // =========================================================================
  router.get('/dashboard/provinces', wrap(async (req, res) => {
    if (!W.seesAll(req.wu)) fail(403, 'forbidden');
    const period = String(req.query.period || W.bangkokToday().slice(0, 7));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || period > W.bangkokToday().slice(0, 7)) fail(400, 'invalid_period');
    res.json(await db(async (c) => {
      if (!(await c.query(`SELECT to_regclass('provincial.territory') IS NOT NULL AS ok`)).rows[0].ok) return { period, status: 'not_connected', rows: [] };
      // eslint-disable-next-line global-require
      const PK = require('../lib/provincialKpi');
      return { status: 'live', ...(await PK.comparison(c, period)) };
    }));
  }));

  router.get('/dashboard/brief', wrap(async (req, res) => {
    const u = req.wu;
    const period = req.query.period || W.currentPeriod();
    if (!W.periodRange(period) || !/^\d{4}-\d{2}$/.test(period)) fail(400, 'invalid_period');
    const dep = isUuid(req.query.department_id) ? req.query.department_id : null;
    if (dep ? !W.canViewDepartment(u, dep) : !W.seesAll(u)) fail(403, 'forbidden');
    const items = await db(async (c) => I.build(await I.gather(c, { period, departmentId: dep })));
    res.json({ period, department_id: dep, headline: I.headline(items), items, method: 'rules', generated_at: new Date().toISOString() });
  }));

  router.get('/dashboard/analytics', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.seesAll(u)) fail(403, 'forbidden');
    const end = /^\d{4}-\d{2}$/.test(req.query.period || '') ? req.query.period : W.currentPeriod();
    const key = `a:${end}`;
    const hit = cache.get(key);
    if (hit && hit.at > Date.now() - 10 * 60e3) { res.json(hit.data); return; }
    const data = await db(async (c) => {
      const cfg = await M.metricConfig(c);
      const months = prevMonths(end, 12);
      const keys = ['platform.gmv', 'platform.coops_active', 'platform.farmers_active', 'platform.milk_kg', 'platform.coops_new'];
      const series = {};
      for (const k of keys) {
        series[k] = [];
        for (const p of months) {
          const m = await M.computeMetric(c, k, p, null, cfg);
          series[k].push({ period: p, value: m.status === 'ok' ? m.value : null, detail: k === 'platform.gmv' ? m.detail : undefined });
        }
      }
      let revenue = []; let forecast = []; let won = [];
      try {
        revenue = (await c.query(
          `SELECT period, source, sum(amount) AS amount FROM workos.revenue_entry WHERE status = 'certified' AND period = ANY($1::text[]) GROUP BY 1, 2 ORDER BY 1`, [months],
        )).rows.map((r) => ({ ...r, amount: Number(r.amount) }));
        const deals = (await c.query(`SELECT stage, expected_value, probability, expected_close, revenue_source, agreement_signed_on FROM workos.deal WHERE stage NOT IN ('lost')`)).rows;
        const nxt = prevMonths(new Date(Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5, 7)) + 5, 1)).toISOString().slice(0, 7), 6);
        forecast = nxt.map((p) => ({
          period: p,
          weighted: Math.round(deals.filter((d) => !['revenue', 'activation'].includes(d.stage) && d.expected_close && String(d.expected_close instanceof Date ? d.expected_close.toISOString() : d.expected_close).slice(0, 7) === p)
            .reduce((a, d) => a + W.dealWeightedValue(d), 0)),
        }));
        won = months.map((p) => ({ period: p, agreements: deals.filter((d) => d.agreement_signed_on && (d.agreement_signed_on instanceof Date ? `${d.agreement_signed_on.getFullYear()}-${String(d.agreement_signed_on.getMonth() + 1).padStart(2, '0')}` : String(d.agreement_signed_on).slice(0, 7)) === p).length }));
      } catch (e) { if (e.code !== '42P01') throw e; }
      const revByMonth = months.map((p) => ({ period: p, amount: revenue.filter((r) => r.period === p).reduce((a, r) => a + r.amount, 0) }));
      const coops = series['platform.coops_active'];
      const unit = months.map((p, i) => ({ period: p, revenue_per_active_coop: coops[i].value ? Math.round(revByMonth[i].amount / coops[i].value) : null }));
      return {
        period: end, months, series, revenue, revenue_by_month: revByMonth, unit_economics: unit, pipeline_forecast: forecast, agreements: won,
        definitions: M.catalog().filter((m) => m.group === 'platform'), config: cfg, flows: M.FLOWS,
        // เดือนปัจจุบันยังไม่จบ → เทียบเดือนที่จบแล้วล่าสุดกับเดือนก่อนหน้า (ไม่เทียบเดือนครึ่ง ๆ กับเดือนเต็ม)
        growth: (() => {
          const partial = end === W.currentPeriod();
          const i = partial ? 10 : 11;
          return {
            partial, as_of: W.bangkokToday(), basis: months[i], against: months[i - 1],
            revenue_mom: I.pctChange(revByMonth[i].amount, revByMonth[i - 1].amount),
            gmv_mom: I.pctChange(series['platform.gmv'][i].value, series['platform.gmv'][i - 1].value),
            coops_mom: I.pctChange(coops[i].value, coops[i - 1].value),
          };
        })(),
        generated_at: new Date().toISOString(),
      };
    });
    cache.set(key, { at: Date.now(), data });
    res.json(data);
  }));

  // =========================================================================
  // รายงานมาตรฐาน PDF / Excel
  // =========================================================================
  async function reportParams(c, u, type, qy) {
    const period = (p, re) => { if (!p || !re.test(p) || !W.periodRange(p)) fail(400, 'invalid_period'); return p; };
    if (type === 'ceo-weekly') {
      if (!W.seesAll(u)) fail(403, 'forbidden');
      const date = qy.date && /^\d{4}-\d{2}-\d{2}$/.test(qy.date) ? qy.date : W.bangkokToday();
      return { date };
    }
    if (type === 'department-monthly') {
      if (!isUuid(qy.department_id)) fail(400, 'missing_field', { field: 'department_id' });
      if (!W.canViewDepartment(u, qy.department_id)) fail(403, 'forbidden');
      return { department_id: qy.department_id, period: period(qy.period || W.currentPeriod(), /^\d{4}-\d{2}$/) };
    }
    if (type === 'project-status') {
      if (!isUuid(qy.project_id)) fail(400, 'missing_field', { field: 'project_id' });
      const p = (await c.query('SELECT * FROM workos.project WHERE project_id = $1', [qy.project_id])).rows[0];
      if (!p) fail(404, 'not_found');
      if (!(W.seesAll(u) || W.isDirectorOf(u, p.department_id) || [p.manager_id, p.sponsor_id].includes(u.user_id))) fail(403, 'forbidden');
      return { project_id: p.project_id };
    }
    if (type === 'employee-performance') {
      const uid = isUuid(qy.user_id) ? qy.user_id : u.user_id;
      const t = (await c.query('SELECT user_id, department_id FROM workos.app_user WHERE user_id = $1', [uid])).rows[0];
      if (!t) fail(404, 'not_found');
      // ข้อมูลผลงานรายบุคคล: เจ้าตัว · ผอ.ฝ่ายของเขา · กรรมการผู้จัดการ เท่านั้น
      if (!(uid === u.user_id || W.isDirectorOf(u, t.department_id) || u.role === 'ceo')) fail(403, 'forbidden');
      return { user_id: uid, period: period(qy.period || W.currentPeriod(), /^\d{4}-(\d{2}|Q[1-4])$/) };
    }
    if (type === 'finance-monthly') {
      if (!W.financeSeesAll(u)) fail(403, 'forbidden');
      return { period: period(qy.period || W.currentPeriod(), /^\d{4}-\d{2}$/) };
    }
    fail(404, 'not_found');
    return null;
  }

  router.get('/reports/options', wrap(async (req, res) => {
    const u = req.wu;
    res.json(await db(async (c) => {
      const depts = (await c.query('SELECT department_id, code, name FROM workos.department WHERE active ORDER BY sort_order')).rows.filter((d) => W.canViewDepartment(u, d.department_id));
      const projects = (await c.query(`SELECT project_id, code, name, department_id, manager_id, sponsor_id FROM workos.project WHERE status <> 'cancelled' ORDER BY code`)).rows
        .filter((p) => W.seesAll(u) || W.isDirectorOf(u, p.department_id) || [p.manager_id, p.sponsor_id].includes(u.user_id));
      const people = (await c.query('SELECT user_id, display_name, department_id FROM workos.app_user WHERE active ORDER BY display_name')).rows
        .filter((p) => p.user_id === u.user_id || W.isDirectorOf(u, p.department_id) || u.role === 'ceo');
      const types = R.TYPES.filter((t) => ({
        'ceo-weekly': W.seesAll(u), 'department-monthly': depts.length > 0, 'project-status': projects.length > 0,
        'employee-performance': true, 'finance-monthly': W.financeSeesAll(u),
      })[t]);
      const recent = (await c.query(
        `SELECT l.report_type, l.format, l.params, l.generated_at, a.display_name AS generated_by FROM workos.report_log l LEFT JOIN workos.app_user a ON a.user_id = l.generated_by
          WHERE l.generated_by = $1 OR $2::boolean ORDER BY l.report_log_id DESC LIMIT 20`, [u.user_id, u.is_admin || u.role === 'ceo'],
      )).rows;
      return { types: types.map((t) => ({ type: t, title: R.TITLE[t] })), departments: depts, projects, people, recent };
    }));
  }));

  router.get('/reports/:type/:fmt', wrap(async (req, res) => {
    const u = req.wu;
    const { type, fmt } = req.params;
    if (!R.TYPES.includes(type) || !['pdf', 'xlsx'].includes(fmt)) fail(404, 'not_found');
    const rep = await db(async (c) => {
      const params = await reportParams(c, u, type, req.query);
      const r = await R.build(c, type, params, u.display_name);
      await c.query('INSERT INTO workos.report_log (report_type, format, params, generated_by) VALUES ($1, $2, $3, $4)', [type, fmt, JSON.stringify(params), u.user_id]);
      await c.query(
        'INSERT INTO workos.audit_log (actor_id, action, entity_type, entity_id, after_value) VALUES ($1, $2, $3, $4, $5)',
        [u.user_id, 'report.export', 'report', type, JSON.stringify({ format: fmt, params })],
      );
      return r;
    });
    const buf = fmt === 'pdf' ? await R.renderPdf(rep) : R.renderXlsx(rep);
    const name = `agrolink-${type}-${W.bangkokToday()}.${fmt}`;
    res.set({
      'Content-Type': fmt === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store',
    });
    res.send(buf);
  }));

  return {};
}

// ===========================================================================
// งานตั้งเวลา: เติมผล KPI อัตโนมัติ (ทุก 6 ชม.) · ส่ง CEO Weekly Brief เช้าวันจันทร์ (ถ้าตั้ง SMTP)
// ===========================================================================
async function sendWeeklyBrief(c, { now = new Date(), force = false } = {}) {
  const today = W.bangkokToday(now);
  const hour = new Date(now.getTime() + 7 * 3600e3).getUTCHours();
  const monday = mondayOf(today);
  if (!force) {
    if (!N.mailConfigured() || today !== monday || hour < 8) return 'not_due';
    const en = (await c.query(`SELECT value FROM workos.setting WHERE key = 'weekly_brief_enabled'`)).rows[0];
    if (en && en.value === false) return 'disabled';
    const last = (await c.query(`SELECT value FROM workos.setting WHERE key = 'weekly_brief_last'`)).rows[0];
    if (last && last.value === monday) return 'already_sent';
  }
  const to = (await c.query(`SELECT email, display_name FROM workos.app_user WHERE active AND role IN ('ceo', 'ceo_assistant') AND email_notifications`)).rows;
  if (!to.length) return 'no_recipient';
  const yesterday = new Date(`${today}T00:00:00Z`); yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const rep = await R.build(c, 'ceo-weekly', { date: yesterday.toISOString().slice(0, 10) }, null);
  const pdf = await R.renderPdf(rep);
  const base = String(process.env.WORKOS_APP_URL || 'https://www.agrolinkthai.com/workos/app.html').replace(/#.*$/, '');
  const items = rep.brief.slice(0, 10).map((b) => `• ${b.text}`).join('\n');
  await N.sendMail({
    to: to.map((x) => x.email).join(', '), subject: `[AgroLink WorkOS] CEO Weekly Brief ${rep.subtitle}`,
    text: `${rep.summary[0][1]}\n\n${items}\n\nรายละเอียดในไฟล์แนบ · เปิดระบบ: ${base}#overview`,
    attachments: [{ filename: `ceo-weekly-brief-${monday}.pdf`, content: pdf, contentType: 'application/pdf' }],
  });
  await c.query(
    `INSERT INTO workos.setting (key, value, updated_at) VALUES ('weekly_brief_last', $1::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(monday)],
  );
  await c.query(`INSERT INTO workos.report_log (report_type, format, params) VALUES ('ceo-weekly', 'email', $1)`, [JSON.stringify({ date: monday, to: to.length })]);
  return 'sent';
}

let started = false;
function start() {
  if (started) return;
  started = true;
  jobs.schedule('workos-kpi-auto', 6 * 3600e3, () => withServiceRole((c) => M.refreshAutoKpis(c)), { firstDelayMs: 4 * 60e3 });
  jobs.schedule('workos-weekly-brief', 3600e3, () => withServiceRole((c) => sendWeeklyBrief(c)), { firstDelayMs: 6 * 60e3 });
}

module.exports = { install, start, sendWeeklyBrief, prevMonths, mondayOf };
