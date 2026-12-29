/**
 * AgroLink WorkOS Phase 2 — แจ้งเตือน · OKR · Finance basic · Business Pipeline (grant_workos_phase2.sql)
 * ต่อเข้ากับ router ของ /workos (routes/workos.js เรียก install(router, helpers))
 *
 *   /workos/notifications (+read) · /workos/me/preferences · /workos/admin/settings · /workos/admin/notifications/run
 *   /workos/objectives (+key-results)
 *   /workos/finance/summary · budgets (+submit/review/revise) · expenses (+submit/review/pay/cancel/evidence, expenses.csv)
 *     imports (CSV จากระบบบัญชี + รับรอง) · cash (+review) · revenue (+review) · approval-limits
 *   /workos/deals (+stage/activities/evidence) · /workos/dashboard/pipeline
 */
const W = require('../lib/workos');
const N = require('../lib/workosNotify');
const jobs = require('../lib/jobs');
const { fail } = require('../lib/authn');

const COST_TH = {
  personnel: 'บุคลากร', operations: 'ดำเนินงาน', technology: 'เทคโนโลยี/ระบบ', marketing: 'การตลาด', travel: 'เดินทาง',
  training: 'ฝึกอบรม', equipment: 'อุปกรณ์', professional_fees: 'ค่าบริการวิชาชีพ', field_operations: 'งานภาคสนาม', other: 'อื่น ๆ',
};
const REVENUE_TH = {
  transaction_fee: 'Transaction Fee', membership: 'Membership', saas: 'SaaS', advertising: 'Advertising', data_ai: 'Data & AI Analytics',
  carbon_credit: 'Carbon Credit', value_added: 'Value-Added Services', international: 'International Services',
};
const money = (n) => Math.round(Number(n || 0) * 100) / 100;
const bkkYear = () => Number(W.bangkokToday().slice(0, 4));

/** แยก CSV (รองรับ "..." และ "" ภายใน) */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

function install(router, h) {
  const { db, tx, audit, str, uuidOrNull, dateOrNull, oneOf, num, isUuid, ds, addEvidence, wrap, needAdmin, assertActiveUser } = h;
  const evidenceOf = async (c, type, id) => (await c.query(
    `SELECT e.evidence_id, e.kind, e.url, e.file_name, e.content_type, e.byte_size, e.description, e.created_at, u.display_name AS uploaded_by_name
       FROM workos.evidence e JOIN workos.app_user u ON u.user_id = e.uploaded_by WHERE e.entity_type = $1 AND e.entity_id = $2 ORDER BY e.created_at`,
    [type, id],
  )).rows;
  const historyOf = async (c, type, id) => (await c.query(
    `SELECT l.action, l.after_value, l.at, a.display_name AS actor_name FROM workos.audit_log l LEFT JOIN workos.app_user a ON a.user_id = l.actor_id
      WHERE l.entity_type = $1 AND l.entity_id = $2 ORDER BY l.audit_id`, [type, String(id)],
  )).rows;
  const yearOf = (req) => {
    const y = req.query.year ? Number(req.query.year) : bkkYear();
    if (!Number.isInteger(y) || y < 2020 || y > 2100) fail(400, 'invalid_field', { field: 'year' });
    return y;
  };

  // =========================================================================
  // แจ้งเตือน
  // =========================================================================
  router.get('/notifications', wrap(async (req, res) => {
    const u = req.wu;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    res.json(await db(async (c) => ({
      unread: (await c.query('SELECT count(*)::int AS n FROM workos.notification WHERE user_id = $1 AND read_at IS NULL', [u.user_id])).rows[0].n,
      items: (await c.query(
        `SELECT notification_id, kind, severity, title, body, link, read_at, created_at FROM workos.notification
          WHERE user_id = $1 ORDER BY notification_id DESC LIMIT ${limit}`, [u.user_id],
      )).rows,
      email: { configured: N.mailConfigured(), enabled: u.email_notifications !== false },
    })));
  }));
  router.post('/notifications/read', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const list = Array.isArray(b.ids) ? b.ids.map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 500) : null;
    if (!b.all && !(list && list.length)) fail(400, 'missing_field', { field: 'ids' });
    const r = await db((c) => c.query(
      `UPDATE workos.notification SET read_at = now() WHERE user_id = $1 AND read_at IS NULL ${b.all ? '' : 'AND notification_id = ANY($2::bigint[])'}`,
      b.all ? [u.user_id] : [u.user_id, list],
    ));
    res.json({ updated: r.rowCount });
  }));
  router.patch('/me/preferences', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    if (typeof b.email_notifications !== 'boolean') fail(400, 'invalid_field', { field: 'email_notifications' });
    await tx(async (c) => {
      await c.query('UPDATE workos.app_user SET email_notifications = $2 WHERE user_id = $1', [u.user_id, b.email_notifications]);
      await audit(c, u.user_id, 'user.preferences', 'app_user', u.user_id, { email_notifications: u.email_notifications }, { email_notifications: b.email_notifications });
    });
    res.json({ email_notifications: b.email_notifications });
  }));

  const SETTING_KEYS = { due_soon_days: [0, 30], review_reminder_days: [1, 30], decision_sla_days: [1, 90], deal_stale_days: [3, 180] };
  router.get('/admin/settings', needAdmin, wrap(async (_req, res) => {
    res.json(await db(async (c) => ({ settings: await N.settings(c), email_configured: N.mailConfigured(), jobs: jobs.status().filter((j) => j.name.startsWith('workos')) })));
  }));
  router.put('/admin/settings', needAdmin, wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const out = await tx(async (c) => {
      const before = await N.settings(c);
      for (const [k, [lo, hi]] of Object.entries(SETTING_KEYS)) {
        if (b[k] == null || b[k] === '') continue;
        const v = Number(b[k]);
        if (!Number.isInteger(v) || v < lo || v > hi) fail(400, 'invalid_field', { field: k });
        await c.query(
          `INSERT INTO workos.setting (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [k, JSON.stringify(v), u.user_id],
        );
      }
      const after = await N.settings(c);
      await audit(c, u.user_id, 'settings.update', 'setting', 'notifications', before, after);
      return after;
    });
    res.json({ settings: out });
  }));
  // ผู้ดูแลสั่งตรวจแจ้งเตือนทันที (ปกติรันเองทุกชั่วโมง) — ใช้ lock เดียวกับงานตั้งเวลา
  router.post('/admin/notifications/run', needAdmin, wrap(async (_req, res) => {
    let result = null; let sent = 0;
    const status = await jobs.runOnce('workos-notify-sweep', async () => {
      result = await db((c) => N.sweep(c));
      sent = await db((c) => N.flushEmail(c));
    });
    res.json({ status, created: result, emails_sent: sent });
  }));

  // =========================================================================
  // OKR
  // =========================================================================
  function objectiveScope(u) {
    if (W.seesAll(u)) return { sql: 'true', params: [] };
    return { sql: `(o.level = 'company' OR o.owner_id = $1 OR o.department_id = $2)`, params: [u.user_id, u.department_id] };
  }
  async function keyResults(c, u, objectives) {
    if (!objectives.length) return objectives;
    const krs = (await c.query(
      `SELECT k.kpi_id, k.code, k.name, k.unit, k.direction, k.weight, k.objective_id, k.level, k.department_id, k.owner_id, o.display_name AS owner_name
         FROM workos.kpi k LEFT JOIN workos.app_user o ON o.user_id = k.owner_id WHERE k.active AND k.objective_id = ANY($1::uuid[]) ORDER BY k.code`,
      [objectives.map((o) => o.objective_id)],
    )).rows;
    const results = krs.length ? (await c.query(
      `SELECT kpi_id, period, target, actual, achievement FROM workos.kpi_result WHERE status = 'approved' AND kpi_id = ANY($1::uuid[])`,
      [krs.map((k) => k.kpi_id)],
    )).rows : [];
    return objectives.map((o) => {
      const range = W.objectiveRange(o.period);
      const mine = krs.filter((k) => k.objective_id === o.objective_id).map((k) => {
        const inRange = results.filter((r) => r.kpi_id === k.kpi_id).map((r) => ({ ...r, range: W.periodRange(r.period) }))
          .filter((r) => r.range && r.range.start >= range.start && r.range.end <= range.end)
          .sort((a, b) => (a.range.end < b.range.end ? 1 : -1));
        const last = inRange[0] || null;
        return { ...k, latest_period: last ? last.period : null, target: last ? last.target : null, actual: last ? last.actual : null, achievement: last ? last.achievement : null };
      });
      return { ...o, key_results: mine, progress: W.weightedAchievement(mine), can: { edit: !W.objectiveDefineDenied(u, o) } };
    });
  }
  const OBJ_SELECT = `SELECT o.*, d.name AS department_name, ow.display_name AS owner_name FROM workos.objective o
    LEFT JOIN workos.department d ON d.department_id = o.department_id LEFT JOIN workos.app_user ow ON ow.user_id = o.owner_id`;
  router.get('/objectives', wrap(async (req, res) => {
    const u = req.wu;
    const scope = objectiveScope(u);
    const params = [...scope.params];
    let where = scope.sql;
    if (req.query.period) {
      const p = String(req.query.period);
      if (!W.objectiveRange(p)) fail(400, 'invalid_period');
      params.push(p.slice(0, 4), p); where += ` AND (o.period = $${params.length} OR o.period = $${params.length - 1})`;
    }
    res.json(await db(async (c) => keyResults(c, u, (await c.query(`${OBJ_SELECT} WHERE ${where} ORDER BY o.period DESC, o.level, o.title`, params)).rows)));
  }));
  function objectiveFields(b, partial) {
    const f = {};
    const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
    set('title', str(b.title, 'title', { min: 2, max: 300, required: !partial }));
    set('description', str(b.description, 'description', { max: 2000 }));
    set('level', oneOf(b.level, ['company', 'department', 'individual'], 'level', 'department'));
    set('department_id', uuidOrNull(b.department_id, 'department_id'));
    set('owner_id', uuidOrNull(b.owner_id, 'owner_id'));
    if (!partial || b.period !== undefined) {
      if (!W.objectiveRange(b.period)) fail(400, 'invalid_field', { field: 'period' });
      f.period = b.period;
    }
    set('status', oneOf(b.status, ['active', 'achieved', 'missed', 'dropped'], 'status', 'active'));
    if (partial) Object.keys(f).forEach((k) => { if (f[k] === undefined) delete f[k]; });
    return f;
  }
  async function loadObjective(c, u, id) {
    if (!isUuid(id)) fail(404, 'not_found');
    const scope = objectiveScope(u);
    const o = (await c.query(`${OBJ_SELECT} WHERE o.objective_id = $${scope.params.length + 1} AND ${scope.sql}`, [...scope.params, id])).rows[0];
    if (!o) fail(404, 'not_found');
    return o;
  }
  router.post('/objectives', wrap(async (req, res) => {
    const u = req.wu;
    const f = objectiveFields(req.body || {}, false);
    if (f.level === 'company') f.department_id = null;
    else f.department_id = f.department_id || u.department_id;
    const denied = W.objectiveDefineDenied(u, f);
    if (denied) fail(403, denied);
    const out = await tx(async (c) => {
      await assertActiveUser(c, f.owner_id, 'owner_id');
      const cols = Object.keys(f);
      const row = (await c.query(
        `INSERT INTO workos.objective (${cols.join(', ')}, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING objective_id`,
        [...cols.map((k) => f[k]), u.user_id],
      )).rows[0];
      await audit(c, u.user_id, 'objective.create', 'objective', row.objective_id, null, f);
      return (await keyResults(c, u, [await loadObjective(c, u, row.objective_id)]))[0];
    });
    res.status(201).json(out);
  }));
  router.patch('/objectives/:id', wrap(async (req, res) => {
    const u = req.wu;
    const f = objectiveFields(req.body || {}, true);
    const out = await tx(async (c) => {
      const o = await loadObjective(c, u, req.params.id);
      if (W.objectiveDefineDenied(u, o) || W.objectiveDefineDenied(u, { ...o, ...f })) fail(403, 'forbidden');
      await assertActiveUser(c, f.owner_id, 'owner_id');
      const cols = Object.keys(f);
      if (cols.length) {
        await c.query(`UPDATE workos.objective SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE objective_id = $1`,
          [o.objective_id, ...cols.map((k) => f[k])]);
        const before = {}; cols.forEach((k) => { before[k] = o[k]; });
        await audit(c, u.user_id, 'objective.update', 'objective', o.objective_id, before, f);
      }
      return (await keyResults(c, u, [await loadObjective(c, u, o.objective_id)]))[0];
    });
    res.json(out);
  }));
  router.post('/objectives/:id/key-results', wrap(async (req, res) => {
    const u = req.wu;
    const kpiId = uuidOrNull((req.body || {}).kpi_id, 'kpi_id');
    if (!kpiId) fail(400, 'missing_field', { field: 'kpi_id' });
    const out = await tx(async (c) => {
      const o = await loadObjective(c, u, req.params.id);
      const k = (await c.query('SELECT * FROM workos.kpi WHERE kpi_id = $1 FOR UPDATE', [kpiId])).rows[0];
      if (!k) fail(404, 'not_found');
      if (W.objectiveDefineDenied(u, o) || W.kpiDefineDenied(u, k)) fail(403, 'forbidden');
      await c.query('UPDATE workos.kpi SET objective_id = $2, updated_at = now() WHERE kpi_id = $1', [k.kpi_id, o.objective_id]);
      await audit(c, u.user_id, 'objective.kr.add', 'objective', o.objective_id, { kpi_objective: k.objective_id }, { kpi_id: k.kpi_id });
      return (await keyResults(c, u, [o]))[0];
    });
    res.status(201).json(out);
  }));
  router.delete('/objectives/:id/key-results/:kpiId', wrap(async (req, res) => {
    const u = req.wu;
    const out = await tx(async (c) => {
      const o = await loadObjective(c, u, req.params.id);
      if (W.objectiveDefineDenied(u, o)) fail(403, 'forbidden');
      if (!isUuid(req.params.kpiId)) fail(404, 'not_found');
      await c.query('UPDATE workos.kpi SET objective_id = NULL, updated_at = now() WHERE kpi_id = $1 AND objective_id = $2', [req.params.kpiId, o.objective_id]);
      await audit(c, u.user_id, 'objective.kr.remove', 'objective', o.objective_id, { kpi_id: req.params.kpiId }, null);
      return (await keyResults(c, u, [o]))[0];
    });
    res.json(out);
  }));

  // =========================================================================
  // Finance basic
  // =========================================================================
  /** ผู้รับรองคนที่สอง: การเงินคนอื่น · ถ้าไม่มี → CEO (ไม่ส่งให้ CEO ทุกรายการ) */
  async function certifiersFor(c, recorderId) {
    const others = (await N.financeUsers(c)).filter((id) => id !== recorderId);
    return others.length ? others : N.usersByRole(c, ['ceo']);
  }
  async function limitsOf(c) {
    const out = {};
    (await c.query('SELECT role, max_amount FROM workos.approval_limit')).rows.forEach((r) => { out[r.role] = Number(r.max_amount); });
    return out;
  }
  /** ยอดใช้ไปแล้วของบรรทัดงบ (อนุมัติแล้วรอจ่าย + จ่ายแล้ว + นำเข้าที่รับรองแล้ว) */
  async function budgetUsed(c, budgetId, excludeExpenseId = null) {
    return money((await c.query(
      `SELECT coalesce(sum(amount), 0) AS used FROM workos.expense WHERE budget_id = $1 AND status IN ('approved', 'paid') AND expense_id IS DISTINCT FROM $2`,
      [budgetId, excludeExpenseId],
    )).rows[0].used);
  }
  async function matchBudget(c, { year, department_id: dept, project_id: project, cost_category: cat }) {
    const r = (await c.query(
      `SELECT budget_id FROM workos.budget WHERE status = 'approved' AND fiscal_year = $1 AND department_id = $2 AND cost_category = $4
          AND (project_id = $3 OR (project_id IS NULL AND $3::uuid IS NULL))`, [year, dept, project || null, cat],
    )).rows[0];
    if (r) return r.budget_id;
    if (!project) return null;
    // ค่าใช้จ่ายโครงการที่ไม่มีงบโครงการ → ใช้งบของฝ่ายในหมวดเดียวกัน
    const d = (await c.query(
      `SELECT budget_id FROM workos.budget WHERE status = 'approved' AND fiscal_year = $1 AND department_id = $2 AND cost_category = $3 AND project_id IS NULL`,
      [year, dept, cat],
    )).rows[0];
    return d ? d.budget_id : null;
  }

  const BUDGET_SELECT = `SELECT b.*, d.name AS department_name, d.code AS department_code, p.code AS project_code, p.name AS project_name,
      cb.display_name AS created_by_name, ab.display_name AS approved_by_name,
      coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status = 'paid'), 0) AS actual,
      coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status = 'approved'), 0) AS committed
    FROM workos.budget b JOIN workos.department d ON d.department_id = b.department_id LEFT JOIN workos.project p ON p.project_id = b.project_id
    LEFT JOIN workos.app_user cb ON cb.user_id = b.created_by LEFT JOIN workos.app_user ab ON ab.user_id = b.approved_by`;
  const budgetOut = (u, b) => ({
    ...b, approved_amount: money(b.approved_amount), actual: money(b.actual), committed: money(b.committed),
    remaining: b.status === 'approved' ? money(b.approved_amount - b.actual - b.committed) : null,
    variance_pct: b.status === 'approved' ? W.budgetVariance(b.actual, b.approved_amount) : null,
    category_th: COST_TH[b.cost_category],
    can: { edit: !W.budgetEditDenied(u, b), approve: !W.budgetApproveDenied(u, b), revise: W.isFinance(u) && b.status === 'approved' },
  });
  function financeScope(u, alias, deptCol = 'department_id') {
    if (W.financeSeesAll(u)) return { sql: 'true', params: [] };
    if (u.role === 'director' && u.department_id) return { sql: `${alias}.${deptCol} = $1`, params: [u.department_id] };
    return null;
  }

  router.get('/finance/budgets', wrap(async (req, res) => {
    const u = req.wu;
    const scope = financeScope(u, 'b');
    if (!scope) fail(403, 'forbidden');
    const year = yearOf(req);
    res.json(await db(async (c) => (await c.query(
      `${BUDGET_SELECT} WHERE b.fiscal_year = $${scope.params.length + 1} AND ${scope.sql} ORDER BY d.sort_order, p.code NULLS FIRST, b.cost_category`,
      [...scope.params, year],
    )).rows.map((b) => budgetOut(u, b))));
  }));
  async function loadBudget(c, u, id, { lock = false } = {}) {
    if (!isUuid(id)) fail(404, 'not_found');
    const b = (await c.query(`${BUDGET_SELECT} WHERE b.budget_id = $1`, [id])).rows[0];
    if (!b || !W.canViewBudget(u, b)) fail(404, 'not_found');
    if (lock) await c.query('SELECT 1 FROM workos.budget WHERE budget_id = $1 FOR UPDATE', [id]);
    return b;
  }
  function budgetFields(b, partial) {
    const f = {};
    const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
    if (!partial || b.fiscal_year !== undefined) {
      const y = Number(b.fiscal_year);
      if (!Number.isInteger(y) || y < 2020 || y > 2100) fail(400, 'invalid_field', { field: 'fiscal_year' });
      f.fiscal_year = y;
    }
    set('department_id', uuidOrNull(b.department_id, 'department_id'));
    set('project_id', uuidOrNull(b.project_id, 'project_id'));
    set('cost_category', oneOf(b.cost_category, W.COST_CATEGORIES, 'cost_category', undefined));
    if (!partial || b.approved_amount !== undefined) {
      const a = num(b.approved_amount, 'approved_amount');
      if (a == null || a < 0) fail(400, 'invalid_field', { field: 'approved_amount' });
      f.approved_amount = a;
    }
    set('note', str(b.note, 'note', { max: 2000 }));
    if (!partial && (!f.department_id || !f.cost_category)) fail(400, 'missing_field', { field: !f.department_id ? 'department_id' : 'cost_category' });
    if (partial) Object.keys(f).forEach((k) => { if (f[k] === undefined) delete f[k]; });
    return f;
  }
  router.post('/finance/budgets', wrap(async (req, res) => {
    const u = req.wu;
    if (W.budgetEditDenied(u, null)) fail(403, 'finance_only');
    const f = budgetFields(req.body || {}, false);
    const submit = Boolean((req.body || {}).submit);
    const out = await tx(async (c) => {
      const dup = (await c.query(
        `SELECT 1 FROM workos.budget WHERE fiscal_year = $1 AND department_id = $2 AND cost_category = $4 AND status <> 'rejected'
            AND coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
        [f.fiscal_year, f.department_id, f.project_id, f.cost_category],
      )).rows[0];
      if (dup) fail(409, 'budget_line_exists');
      const cols = Object.keys(f);
      const row = (await c.query(
        `INSERT INTO workos.budget (${cols.join(', ')}, created_by, status, submitted_by)
         VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}, CASE WHEN $${cols.length + 2} = 'submitted' THEN $${cols.length + 1}::uuid END)
         RETURNING budget_id`,
        [...cols.map((k) => f[k]), u.user_id, submit ? 'submitted' : 'draft'],
      )).rows[0];
      await audit(c, u.user_id, submit ? 'budget.submit' : 'budget.create', 'budget', row.budget_id, null, f);
      if (submit) {
        await N.notify(c, await N.usersByRole(c, ['ceo']), {
          kind: 'budget.submitted', title: `งบประมาณรออนุมัติ ${f.fiscal_year} · ${COST_TH[f.cost_category]}`,
          body: `${money(f.approved_amount).toLocaleString('en-US')} บาท`, link: '#finance/budgets', entity_type: 'budget', entity_id: row.budget_id, exclude: u.user_id,
        });
      }
      return budgetOut(u, await loadBudget(c, u, row.budget_id));
    });
    res.status(201).json(out);
  }));
  router.patch('/finance/budgets/:id', wrap(async (req, res) => {
    const u = req.wu;
    const f = budgetFields(req.body || {}, true);
    const out = await tx(async (c) => {
      const b = await loadBudget(c, u, req.params.id, { lock: true });
      const denied = W.budgetEditDenied(u, b);
      if (denied) fail(denied === 'finance_only' ? 403 : 409, denied);
      const cols = Object.keys(f);
      if (cols.length) {
        await c.query(`UPDATE workos.budget SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE budget_id = $1`,
          [b.budget_id, ...cols.map((k) => f[k])]);
        const before = {}; cols.forEach((k) => { before[k] = b[k]; });
        await audit(c, u.user_id, 'budget.update', 'budget', b.budget_id, before, f);
      }
      return budgetOut(u, await loadBudget(c, u, b.budget_id));
    });
    res.json(out);
  }));
  router.post('/finance/budgets/:id/submit', wrap(async (req, res) => {
    const u = req.wu;
    const out = await tx(async (c) => {
      const b = await loadBudget(c, u, req.params.id, { lock: true });
      const denied = W.budgetEditDenied(u, b);
      if (denied) fail(denied === 'finance_only' ? 403 : 409, denied);
      await c.query(`UPDATE workos.budget SET status = 'submitted', submitted_by = $2, review_note = NULL, updated_at = now() WHERE budget_id = $1`, [b.budget_id, u.user_id]);
      await audit(c, u.user_id, 'budget.submit', 'budget', b.budget_id, { status: b.status }, { status: 'submitted' });
      await N.notify(c, await N.usersByRole(c, ['ceo']), {
        kind: 'budget.submitted', title: `งบประมาณรออนุมัติ ${b.fiscal_year} · ${b.department_code} · ${COST_TH[b.cost_category]}`,
        body: `${money(b.approved_amount).toLocaleString('en-US')} บาท`, link: '#finance/budgets', entity_type: 'budget', entity_id: b.budget_id, exclude: u.user_id,
      });
      return budgetOut(u, await loadBudget(c, u, b.budget_id));
    });
    res.json(out);
  }));
  // ปรับงบที่อนุมัติแล้ว: ส่งกลับให้ CEO อนุมัติใหม่ (ระหว่างรอ ค่าใช้จ่ายของบรรทัดนี้ถือว่าไม่มีงบ → CEO อนุมัติเท่านั้น)
  router.post('/finance/budgets/:id/revise', wrap(async (req, res) => {
    const u = req.wu;
    const b0 = req.body || {};
    const amount = num(b0.approved_amount, 'approved_amount');
    const note = str(b0.note, 'note', { min: 3, max: 2000, required: true });
    if (amount == null || amount < 0) fail(400, 'invalid_field', { field: 'approved_amount' });
    const out = await tx(async (c) => {
      const b = await loadBudget(c, u, req.params.id, { lock: true });
      if (!W.isFinance(u)) fail(403, 'finance_only');
      if (b.status !== 'approved') fail(409, 'not_approved');
      await c.query(
        `UPDATE workos.budget SET status = 'submitted', approved_amount = $2, note = $3, submitted_by = $4, approved_by = NULL, approved_at = NULL,
                review_note = NULL, updated_at = now() WHERE budget_id = $1`, [b.budget_id, amount, note, u.user_id],
      );
      await audit(c, u.user_id, 'budget.revise', 'budget', b.budget_id, { approved_amount: b.approved_amount, status: b.status }, { approved_amount: amount, note });
      await N.notify(c, await N.usersByRole(c, ['ceo']), {
        kind: 'budget.submitted', title: `ขอปรับงบประมาณ ${b.department_code} · ${COST_TH[b.cost_category]}`,
        body: `${money(b.approved_amount).toLocaleString('en-US')} → ${money(amount).toLocaleString('en-US')} บาท · ${note}`,
        link: '#finance/budgets', entity_type: 'budget', entity_id: b.budget_id, exclude: u.user_id,
      });
      return budgetOut(u, await loadBudget(c, u, b.budget_id));
    });
    res.json(out);
  }));
  router.post('/finance/budgets/:id/review', wrap(async (req, res) => {
    const u = req.wu;
    const b0 = req.body || {};
    const note = str(b0.note, 'note', { max: 2000 });
    if (!['approve', 'reject'].includes(b0.decision)) fail(400, 'invalid_decision');
    if (b0.decision === 'reject' && (!note || note.length < 3)) fail(400, 'reason_required');
    const out = await tx(async (c) => {
      const b = await loadBudget(c, u, req.params.id, { lock: true });
      const denied = W.budgetApproveDenied(u, b);
      if (denied) fail(denied === 'not_submitted' ? 409 : 403, denied);
      const status = b0.decision === 'approve' ? 'approved' : 'rejected';
      await c.query(
        `UPDATE workos.budget SET status = $2, review_note = $3, approved_by = CASE WHEN $2 = 'approved' THEN $4::uuid END,
                approved_at = CASE WHEN $2 = 'approved' THEN now() END, updated_at = now() WHERE budget_id = $1`, [b.budget_id, status, note, u.user_id],
      );
      await audit(c, u.user_id, `budget.${status}`, 'budget', b.budget_id, { status: b.status }, { status, note, approved_amount: b.approved_amount });
      await N.notify(c, [b.submitted_by, b.created_by], {
        kind: `budget.${status}`, severity: status === 'approved' ? 'info' : 'warning',
        title: `${status === 'approved' ? 'อนุมัติ' : 'ไม่อนุมัติ'}งบประมาณ ${b.department_code} · ${COST_TH[b.cost_category]}`, body: note,
        link: '#finance/budgets', entity_type: 'budget', entity_id: b.budget_id, exclude: u.user_id,
      });
      return budgetOut(u, await loadBudget(c, u, b.budget_id));
    });
    res.json(out);
  }));

  // ---- คำขอเบิกจ่าย ----
  const EXPENSE_SELECT = `SELECT e.*, d.name AS department_name, d.code AS department_code, p.code AS project_code, p.name AS project_name,
      rq.display_name AS requested_by_name, ap.display_name AS approved_by_name, pb.display_name AS paid_by_name,
      (SELECT count(*)::int FROM workos.evidence x WHERE x.entity_type = 'expense' AND x.entity_id = e.expense_id) AS evidence_count
    FROM workos.expense e JOIN workos.department d ON d.department_id = e.department_id LEFT JOIN workos.project p ON p.project_id = e.project_id
    LEFT JOIN workos.app_user rq ON rq.user_id = e.requested_by LEFT JOIN workos.app_user ap ON ap.user_id = e.approved_by
    LEFT JOIN workos.app_user pb ON pb.user_id = e.paid_by`;
  async function expenseOut(c, u, e, limits) {
    const lim = limits || await limitsOf(c);
    let remaining = null;
    if (e.budget_id) {
      const b = (await c.query(`SELECT approved_amount, status FROM workos.budget WHERE budget_id = $1`, [e.budget_id])).rows[0];
      if (b && b.status === 'approved') remaining = money(Number(b.approved_amount) - await budgetUsed(c, e.budget_id, e.expense_id));
    }
    return {
      ...e, amount: money(e.amount), category_th: COST_TH[e.cost_category], budget_remaining: remaining,
      would_exceed_budget: remaining == null || Number(e.amount) > remaining,
      can: {
        edit: e.requested_by === u.user_id && ['draft', 'rejected'].includes(e.status),
        submit: e.requested_by === u.user_id && ['draft', 'rejected'].includes(e.status),
        approve: !W.expenseApproveDenied(u, e, lim, { remaining }),
        pay: !W.expensePayDenied(u, e),
        cancel: (e.requested_by === u.user_id && ['draft', 'submitted', 'rejected'].includes(e.status)) || (W.isFinance(u) && ['approved', 'submitted'].includes(e.status)),
        evidence: e.status !== 'cancelled' && (e.requested_by === u.user_id || W.isFinance(u)),
      },
    };
  }
  async function loadExpense(c, u, id, { lock = false } = {}) {
    if (!isUuid(id)) fail(404, 'not_found');
    if (lock) await c.query('SELECT 1 FROM workos.expense WHERE expense_id = $1 FOR UPDATE', [id]);
    const e = (await c.query(`${EXPENSE_SELECT} WHERE e.expense_id = $1`, [id])).rows[0];
    if (!e || !W.canViewExpense(u, e)) fail(404, 'not_found');
    return e;
  }
  function expenseScope(u) {
    if (W.financeSeesAll(u)) return { sql: 'true', params: [] };
    if (u.role === 'director') return { sql: '(e.requested_by = $1 OR e.department_id = $2)', params: [u.user_id, u.department_id] };
    return { sql: 'e.requested_by = $1', params: [u.user_id] };
  }
  async function expenseList(c, u, q) {
    const scope = expenseScope(u);
    const params = [...scope.params];
    const where = [scope.sql];
    const p = (v) => { params.push(v); return `$${params.length}`; };
    if (q.status) where.push(`e.status = ${p(String(q.status))}`);
    if (q.department_id && isUuid(q.department_id)) where.push(`e.department_id = ${p(q.department_id)}`);
    if (q.mine === '1') where.push(`e.requested_by = ${p(u.user_id)}`);
    if (q.year) where.push(`extract(year FROM coalesce(e.paid_on, e.needed_by, (e.created_at AT TIME ZONE 'Asia/Bangkok')::date)) = ${p(Number(q.year))}`);
    if (q.todo === 'approve') where.push(`e.status = 'submitted' AND e.requested_by <> ${p(u.user_id)}`);
    if (q.todo === 'pay') where.push(`e.status = 'approved'`);
    return (await c.query(`${EXPENSE_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC LIMIT 500`, params)).rows;
  }
  router.get('/finance/expenses', wrap(async (req, res) => {
    const u = req.wu;
    res.json(await db(async (c) => {
      const lim = await limitsOf(c);
      let rows = await Promise.all((await expenseList(c, u, req.query)).map((e) => expenseOut(c, u, e, lim)));
      if (req.query.todo === 'approve') rows = rows.filter((e) => e.can.approve);
      if (req.query.todo === 'pay') rows = rows.filter((e) => e.can.pay);
      return rows;
    }));
  }));
  router.get('/finance/expenses.csv', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.financeSeesAll(u) && u.role !== 'director') fail(403, 'forbidden');
    const rows = await db(async (c) => {
      const list = await expenseList(c, u, req.query);
      await audit(c, u.user_id, 'expense.export', 'expense', null, null, { count: list.length, query: req.query });
      return list;
    });
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['รหัส', 'รายการ', 'ฝ่าย', 'โครงการ', 'หมวด', 'จำนวนเงิน', 'สถานะ', 'ผู้ขอ', 'ผู้อนุมัติ', 'วันที่จ่าย', 'เลขอ้างอิง', 'หลักฐาน', 'แหล่ง'];
    const lines = rows.map((e) => [e.code, e.title, e.department_code, e.project_code, COST_TH[e.cost_category], money(e.amount).toFixed(2), e.status,
      e.requested_by_name, e.approved_by_name, ds(e.paid_on), e.transaction_ref, e.evidence_count, e.source === 'import' ? 'นำเข้าจากระบบบัญชี' : 'คำขอเบิก'].map(esc).join(','));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="workos-expenses-${W.bangkokToday()}.csv"`, 'Cache-Control': 'no-store' });
    res.send(`﻿${[`# สร้างเมื่อ ${new Date().toISOString()} · ตัวกรอง ${JSON.stringify(req.query)}`, head.join(','), ...lines].join('\r\n')}\r\n`);
  }));
  router.get('/finance/expenses/:id', wrap(async (req, res) => {
    const u = req.wu;
    res.json(await db(async (c) => {
      const e = await loadExpense(c, u, req.params.id);
      return { ...(await expenseOut(c, u, e)), evidence: await evidenceOf(c, 'expense', e.expense_id), history: await historyOf(c, 'expense', e.expense_id) };
    }));
  }));
  function expenseFields(b, partial) {
    const f = {};
    const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
    set('title', str(b.title, 'title', { min: 2, max: 300, required: !partial }));
    set('description', str(b.description, 'description', { max: 4000 }));
    set('department_id', uuidOrNull(b.department_id, 'department_id'));
    set('project_id', uuidOrNull(b.project_id, 'project_id'));
    set('cost_category', oneOf(b.cost_category, W.COST_CATEGORIES, 'cost_category', partial ? undefined : 'other'));
    if (!partial || b.amount !== undefined) {
      const a = num(b.amount, 'amount');
      if (a == null || a <= 0) fail(400, 'invalid_field', { field: 'amount' });
      f.amount = Math.round(a * 100) / 100;
    }
    set('vendor', str(b.vendor, 'vendor', { max: 200 }));
    set('needed_by', dateOrNull(b.needed_by, 'needed_by'));
    if (partial) Object.keys(f).forEach((k) => { if (f[k] === undefined) delete f[k]; });
    return f;
  }
  async function notifyExpenseApprovers(c, u, e) {
    const lim = await limitsOf(c);
    let remaining = null;
    if (e.budget_id) {
      const b = (await c.query(`SELECT approved_amount FROM workos.budget WHERE budget_id = $1 AND status = 'approved'`, [e.budget_id])).rows[0];
      if (b) remaining = money(Number(b.approved_amount) - await budgetUsed(c, e.budget_id, e.expense_id));
    }
    const cands = (await c.query(
      `SELECT u.*, d.code AS department_code FROM workos.app_user u LEFT JOIN workos.department d ON d.department_id = u.department_id
        WHERE u.active AND u.role IN ('ceo', 'director', 'finance') OR (u.active AND d.code = 'FIN')`,
    )).rows;
    const ok = cands.filter((x) => !W.expenseApproveDenied(x, { ...e, status: 'submitted' }, lim, { remaining }));
    // แจ้งผู้อนุมัติระดับต้นก่อน (ผอ.ฝ่าย → การเงิน → CEO)
    const tier = ok.filter((x) => x.role === 'director' && x.department_id === e.department_id);
    const fin = ok.filter((x) => x.role !== 'ceo' && W.isFinance(x));
    const to = tier.length ? tier : (fin.length ? fin : ok);
    await N.notify(c, to.map((x) => x.user_id), {
      kind: 'expense.submitted', title: `คำขอเบิกรออนุมัติ ${e.code} · ${money(e.amount).toLocaleString('en-US')} บาท`, body: e.title,
      link: `#expense/${e.expense_id}`, entity_type: 'expense', entity_id: e.expense_id, exclude: u.user_id,
    });
  }
  router.post('/finance/expenses', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const f = expenseFields(b, false);
    f.department_id = f.department_id || u.department_id;
    if (!f.department_id) fail(400, 'missing_field', { field: 'department_id' });
    const denied = W.expenseCreateDenied(u, f.department_id);
    if (denied) fail(403, denied);
    const submit = Boolean(b.submit);
    const out = await tx(async (c) => {
      f.budget_id = await matchBudget(c, { year: Number((f.needed_by || W.bangkokToday()).slice(0, 4)), ...f });
      const cols = Object.keys(f);
      const row = (await c.query(
        `INSERT INTO workos.expense (${cols.join(', ')}, requested_by, status, submitted_at)
         VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}, CASE WHEN $${cols.length + 2} = 'submitted' THEN now() END)
         RETURNING expense_id`,
        [...cols.map((k) => f[k]), u.user_id, submit ? 'submitted' : 'draft'],
      )).rows[0];
      if (b.url) await addEvidence(c, u, 'expense', row.expense_id, { url: b.url, description: b.evidence_description });
      await audit(c, u.user_id, submit ? 'expense.submit' : 'expense.create', 'expense', row.expense_id, null, f);
      const e = await loadExpense(c, u, row.expense_id);
      if (submit) await notifyExpenseApprovers(c, u, e);
      return expenseOut(c, u, e);
    });
    res.status(201).json(out);
  }));
  router.patch('/finance/expenses/:id', wrap(async (req, res) => {
    const u = req.wu;
    const f = expenseFields(req.body || {}, true);
    const out = await tx(async (c) => {
      const e = await loadExpense(c, u, req.params.id, { lock: true });
      if (e.requested_by !== u.user_id) fail(403, 'forbidden');
      if (!['draft', 'rejected'].includes(e.status)) fail(409, 'expense_locked');
      if (f.department_id && f.department_id !== e.department_id && W.expenseCreateDenied(u, f.department_id)) fail(403, 'other_department');
      const merged = { ...e, ...f };
      f.budget_id = await matchBudget(c, { year: Number((ds(merged.needed_by) || W.bangkokToday()).slice(0, 4)), ...merged });
      const cols = Object.keys(f);
      await c.query(`UPDATE workos.expense SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE expense_id = $1`,
        [e.expense_id, ...cols.map((k) => f[k])]);
      const before = {}; cols.forEach((k) => { before[k] = e[k]; });
      await audit(c, u.user_id, 'expense.update', 'expense', e.expense_id, before, f);
      return expenseOut(c, u, await loadExpense(c, u, e.expense_id));
    });
    res.json(out);
  }));
  router.post('/finance/expenses/:id/submit', wrap(async (req, res) => {
    const u = req.wu;
    const out = await tx(async (c) => {
      const e = await loadExpense(c, u, req.params.id, { lock: true });
      if (e.requested_by !== u.user_id) fail(403, 'forbidden');
      if (!['draft', 'rejected'].includes(e.status)) fail(409, 'expense_locked');
      await c.query(`UPDATE workos.expense SET status = 'submitted', submitted_at = now(), review_note = NULL, updated_at = now() WHERE expense_id = $1`, [e.expense_id]);
      await audit(c, u.user_id, 'expense.submit', 'expense', e.expense_id, { status: e.status }, { status: 'submitted' });
      const e2 = await loadExpense(c, u, e.expense_id);
      await notifyExpenseApprovers(c, u, e2);
      return expenseOut(c, u, e2);
    });
    res.json(out);
  }));
  router.post('/finance/expenses/:id/review', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const note = str(b.note, 'note', { max: 2000 });
    if (!['approve', 'reject'].includes(b.decision)) fail(400, 'invalid_decision');
    if (b.decision === 'reject' && (!note || note.length < 3)) fail(400, 'reason_required');
    const out = await tx(async (c) => {
      const e = await loadExpense(c, u, req.params.id, { lock: true });
      let remaining = null;
      if (e.budget_id) {
        await c.query('SELECT 1 FROM workos.budget WHERE budget_id = $1 FOR UPDATE', [e.budget_id]); // กันอนุมัติพร้อมกันจนเกินงบ
        const bud = (await c.query(`SELECT approved_amount FROM workos.budget WHERE budget_id = $1 AND status = 'approved'`, [e.budget_id])).rows[0];
        if (bud) remaining = money(Number(bud.approved_amount) - await budgetUsed(c, e.budget_id, e.expense_id));
      }
      const overBudget = remaining == null || Number(e.amount) > remaining;
      if (b.decision === 'approve') {
        const denied = W.expenseApproveDenied(u, e, await limitsOf(c), { remaining });
        if (denied) fail(denied === 'not_submitted' ? 409 : 403, denied);
      } else {
        const denied = W.expenseApproveDenied(u, e, { ceo: Infinity, director: Infinity, finance: Infinity }, { remaining: Infinity });
        if (denied) fail(denied === 'not_submitted' ? 409 : 403, denied);
      }
      const status = b.decision === 'approve' ? 'approved' : 'rejected';
      await c.query(
        `UPDATE workos.expense SET status = $2, review_note = $3, approved_by = CASE WHEN $2 = 'approved' THEN $4::uuid END,
                approved_at = CASE WHEN $2 = 'approved' THEN now() END, over_budget = $5, updated_at = now() WHERE expense_id = $1`,
        [e.expense_id, status, note, u.user_id, status === 'approved' && overBudget],
      );
      await audit(c, u.user_id, `expense.${status}`, 'expense', e.expense_id, { status: e.status }, { status, note, amount: e.amount, over_budget: overBudget, budget_remaining: remaining });
      await N.notify(c, e.requested_by, {
        kind: `expense.${status}`, severity: status === 'approved' ? 'info' : 'warning',
        title: `${status === 'approved' ? 'อนุมัติ' : 'ไม่อนุมัติ'}คำขอเบิก ${e.code}`, body: note || e.title,
        link: `#expense/${e.expense_id}`, entity_type: 'expense', entity_id: e.expense_id, exclude: u.user_id,
      });
      if (status === 'approved') {
        await N.notify(c, await N.financeUsers(c), {
          kind: 'expense.to_pay', title: `รอจ่าย ${e.code} · ${money(e.amount).toLocaleString('en-US')} บาท`, body: e.title,
          link: `#expense/${e.expense_id}`, entity_type: 'expense', entity_id: e.expense_id, exclude: e.requested_by,
        });
      }
      return expenseOut(c, u, await loadExpense(c, u, e.expense_id));
    });
    res.json(out);
  }));
  router.post('/finance/expenses/:id/pay', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const paidOn = dateOrNull(b.paid_on, 'paid_on') || W.bangkokToday();
    const ref = str(b.transaction_ref, 'transaction_ref', { min: 2, max: 120, required: true });
    const out = await tx(async (c) => {
      const e = await loadExpense(c, u, req.params.id, { lock: true });
      const denied = W.expensePayDenied(u, e);
      if (denied) fail(denied === 'not_approved' ? 409 : 403, denied);
      try {
        await c.query(`UPDATE workos.expense SET status = 'paid', paid_by = $2, paid_on = $3, transaction_ref = $4, updated_at = now() WHERE expense_id = $1`,
          [e.expense_id, u.user_id, paidOn, ref]);
      } catch (x) { if (x.code === '23505') fail(409, 'duplicate_transaction_ref'); throw x; }
      if (b.url) await addEvidence(c, u, 'expense', e.expense_id, { url: b.url, description: b.evidence_description || 'หลักฐานการจ่าย' });
      await audit(c, u.user_id, 'expense.paid', 'expense', e.expense_id, { status: e.status }, { status: 'paid', paid_on: paidOn, transaction_ref: ref });
      await N.notify(c, e.requested_by, {
        kind: 'expense.paid', title: `จ่ายแล้ว ${e.code} · ${money(e.amount).toLocaleString('en-US')} บาท`, body: `อ้างอิง ${ref}`,
        link: `#expense/${e.expense_id}`, entity_type: 'expense', entity_id: e.expense_id, exclude: u.user_id,
      });
      return expenseOut(c, u, await loadExpense(c, u, e.expense_id));
    });
    res.json(out);
  }));
  router.post('/finance/expenses/:id/cancel', wrap(async (req, res) => {
    const u = req.wu;
    const note = str((req.body || {}).note, 'note', { min: 3, max: 2000, required: true });
    const out = await tx(async (c) => {
      const e = await loadExpense(c, u, req.params.id, { lock: true });
      const own = e.requested_by === u.user_id && ['draft', 'submitted', 'rejected'].includes(e.status);
      const fin = W.isFinance(u) && ['approved', 'submitted'].includes(e.status);
      if (!own && !fin) fail(e.status === 'paid' ? 409 : 403, e.status === 'paid' ? 'already_paid' : 'forbidden');
      await c.query(`UPDATE workos.expense SET status = 'cancelled', review_note = $2, updated_at = now() WHERE expense_id = $1`, [e.expense_id, note]);
      await audit(c, u.user_id, 'expense.cancel', 'expense', e.expense_id, { status: e.status }, { status: 'cancelled', note });
      if (!own) await N.notify(c, e.requested_by, { kind: 'expense.cancelled', severity: 'warning', title: `ยกเลิกคำขอเบิก ${e.code}`, body: note, link: `#expense/${e.expense_id}`, exclude: u.user_id });
      return expenseOut(c, u, await loadExpense(c, u, e.expense_id));
    });
    res.json(out);
  }));
  router.post('/finance/expenses/:id/evidence', wrap(async (req, res) => {
    const u = req.wu;
    const out = await tx(async (c) => {
      const e = await loadExpense(c, u, req.params.id, { lock: true });
      if (e.status === 'cancelled' || !(e.requested_by === u.user_id || W.isFinance(u))) fail(403, 'forbidden');
      await addEvidence(c, u, 'expense', e.expense_id, req.body || {});
      return { ...(await expenseOut(c, u, await loadExpense(c, u, e.expense_id))), evidence: await evidenceOf(c, 'expense', e.expense_id) };
    });
    res.status(201).json(out);
  }));

  // ---- นำเข้ารายการจ่ายจริงจากระบบบัญชี (controlled import template · Spec §13) ----
  const IMPORT_HEAD = ['date', 'department_code', 'category', 'amount', 'transaction_ref', 'description', 'project_code', 'vendor'];
  router.get('/finance/imports', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.financeSeesAll(u)) fail(403, 'forbidden');
    res.json(await db(async (c) => (await c.query(
      `SELECT b.*, up.display_name AS uploaded_by_name, ce.display_name AS certified_by_name FROM workos.import_batch b
         JOIN workos.app_user up ON up.user_id = b.uploaded_by LEFT JOIN workos.app_user ce ON ce.user_id = b.certified_by
        ORDER BY b.created_at DESC LIMIT 100`,
    )).rows.map((b) => ({ ...b, total_amount: money(b.total_amount), can: { review: b.status === 'pending' && !W.certifyDenied(u, b.uploaded_by) } }))));
  }));
  router.post('/finance/imports', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.isFinance(u)) fail(403, 'finance_only');
    const b = req.body || {};
    const text = String(b.csv_text || '');
    if (!text.trim() || text.length > 2e6) fail(400, 'invalid_field', { field: 'csv_text' });
    const rows = parseCsv(text);
    const head = (rows.shift() || []).map((x) => x.trim().toLowerCase());
    const missingCols = IMPORT_HEAD.slice(0, 5).filter((k) => !head.includes(k));
    if (missingCols.length) fail(400, 'csv_missing_columns', { columns: missingCols, expected: IMPORT_HEAD });
    if (!rows.length || rows.length > 2000) fail(400, 'csv_row_count', { max: 2000 });
    const out = await tx(async (c) => {
      const depts = new Map((await c.query('SELECT code, department_id FROM workos.department')).rows.map((r) => [r.code, r.department_id]));
      const projects = new Map((await c.query('SELECT code, project_id FROM workos.project')).rows.map((r) => [r.code, r.project_id]));
      const seen = new Set();
      const errors = []; const items = [];
      rows.forEach((r, i) => {
        const v = Object.fromEntries(head.map((k, j) => [k, String(r[j] == null ? '' : r[j]).trim()]));
        const line = i + 2; const bad = (field) => errors.push({ line, field });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || Number.isNaN(Date.parse(v.date))) bad('date');
        const dept = depts.get(v.department_code.toUpperCase()); if (!dept) bad('department_code');
        if (!W.COST_CATEGORIES.includes(v.category)) bad('category');
        const amount = Number(String(v.amount).replace(/,/g, '')); if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) bad('amount');
        if (!v.transaction_ref || v.transaction_ref.length < 2 || v.transaction_ref.length > 120 || seen.has(v.transaction_ref)) bad('transaction_ref');
        seen.add(v.transaction_ref);
        let project = null;
        if (v.project_code) { project = projects.get(v.project_code.toUpperCase()); if (!project) bad('project_code'); }
        items.push({ date: v.date, dept, cat: v.category, amount: Math.round(amount * 100) / 100, ref: v.transaction_ref,
          title: (v.description || `รายการจ่ายจากระบบบัญชี ${v.transaction_ref}`).slice(0, 300).padEnd(2, '.'), project, vendor: (v.vendor || '').slice(0, 200) || null });
      });
      if (!errors.length) {
        const dup = (await c.query(
          `SELECT transaction_ref FROM workos.expense WHERE transaction_ref = ANY($1::text[]) AND status NOT IN ('cancelled', 'rejected')`, [items.map((x) => x.ref)],
        )).rows;
        dup.forEach((d) => errors.push({ line: items.findIndex((x) => x.ref === d.transaction_ref) + 2, field: 'transaction_ref', error: 'already_recorded' }));
      }
      if (errors.length) fail(400, 'csv_invalid', { errors: errors.slice(0, 100), error_count: errors.length });
      const total = money(items.reduce((a, x) => a + x.amount, 0));
      const batch = (await c.query(
        `INSERT INTO workos.import_batch (file_name, row_count, total_amount, note, uploaded_by) VALUES ($1, $2, $3, $4, $5) RETURNING batch_id`,
        [str(b.file_name, 'file_name', { max: 200 }), items.length, total, str(b.note, 'note', { max: 2000 }), u.user_id],
      )).rows[0];
      for (const x of items) {
        const budgetId = await matchBudget(c, { year: Number(x.date.slice(0, 4)), department_id: x.dept, project_id: x.project, cost_category: x.cat });
        await c.query(
          `INSERT INTO workos.expense (title, department_id, project_id, budget_id, cost_category, amount, vendor, source, status, requested_by, paid_on, transaction_ref, import_batch_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'import', 'pending_import', $8, $9, $10, $11)`,
          [x.title, x.dept, x.project, budgetId, x.cat, x.amount, x.vendor, u.user_id, x.date, x.ref, batch.batch_id],
        );
      }
      await audit(c, u.user_id, 'import.upload', 'import_batch', batch.batch_id, null, { rows: items.length, total, file_name: b.file_name || null });
      await N.notify(c, await certifiersFor(c, u.user_id), {
        kind: 'import.pending', title: `ไฟล์รายการจ่ายรอรับรอง ${items.length} รายการ · ${total.toLocaleString('en-US')} บาท`,
        link: '#finance/imports', entity_type: 'import_batch', entity_id: batch.batch_id, exclude: u.user_id,
      });
      return { batch_id: batch.batch_id, row_count: items.length, total_amount: total, status: 'pending' };
    });
    res.status(201).json(out);
  }));
  router.post('/finance/imports/:id/review', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const note = str(b.note, 'note', { max: 2000 });
    if (!['certify', 'reject'].includes(b.decision)) fail(400, 'invalid_decision');
    if (b.decision === 'reject' && (!note || note.length < 3)) fail(400, 'reason_required');
    if (!isUuid(req.params.id)) fail(404, 'not_found');
    const out = await tx(async (c) => {
      const x = (await c.query('SELECT * FROM workos.import_batch WHERE batch_id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!x) fail(404, 'not_found');
      if (x.status !== 'pending') fail(409, 'already_reviewed');
      const denied = W.certifyDenied(u, x.uploaded_by);
      if (denied) fail(403, denied);
      const status = b.decision === 'certify' ? 'certified' : 'rejected';
      await c.query(`UPDATE workos.import_batch SET status = $2, certified_by = CASE WHEN $2 = 'certified' THEN $3::uuid END,
                     certified_at = CASE WHEN $2 = 'certified' THEN now() END, review_note = $4 WHERE batch_id = $1`, [x.batch_id, status, u.user_id, note]);
      await c.query(`UPDATE workos.expense SET status = $2, approved_by = CASE WHEN $2 = 'paid' THEN $3::uuid END, approved_at = CASE WHEN $2 = 'paid' THEN now() END,
                     updated_at = now() WHERE import_batch_id = $1 AND status = 'pending_import'`, [x.batch_id, status === 'certified' ? 'paid' : 'cancelled', u.user_id]);
      await audit(c, u.user_id, `import.${status}`, 'import_batch', x.batch_id, { status: x.status }, { status, note, rows: x.row_count, total: x.total_amount });
      await N.notify(c, x.uploaded_by, {
        kind: `import.${status}`, severity: status === 'certified' ? 'info' : 'warning',
        title: `${status === 'certified' ? 'รับรอง' : 'ไม่รับรอง'}ไฟล์รายการจ่าย ${x.row_count} รายการ`, body: note, link: '#finance/imports', exclude: u.user_id,
      });
      return { batch_id: x.batch_id, status };
    });
    res.json(out);
  }));

  // ---- เงินสด และ รายได้ (ผู้บันทึก ≠ ผู้รับรอง) ----
  router.get('/finance/cash', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.financeSeesAll(u)) fail(403, 'forbidden');
    res.json(await db(async (c) => (await c.query(
      `SELECT x.*, r.display_name AS recorded_by_name, v.display_name AS verified_by_name,
              (SELECT count(*)::int FROM workos.evidence e WHERE e.entity_type = 'cash_position' AND e.entity_id = x.cash_id) AS evidence_count
         FROM workos.cash_position x JOIN workos.app_user r ON r.user_id = x.recorded_by LEFT JOIN workos.app_user v ON v.user_id = x.verified_by
        ORDER BY x.as_of DESC, x.account LIMIT 200`,
    )).rows.map((x) => ({ ...x, amount: money(x.amount), can: { review: x.status === 'recorded' && !W.certifyDenied(u, x.recorded_by) } }))));
  }));
  router.post('/finance/cash', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.isFinance(u)) fail(403, 'finance_only');
    const b = req.body || {};
    const f = {
      as_of: dateOrNull(b.as_of, 'as_of'), account: str(b.account, 'account', { min: 2, max: 120, required: true }),
      amount: num(b.amount, 'amount'), note: str(b.note, 'note', { max: 2000 }),
    };
    if (!f.as_of) fail(400, 'missing_field', { field: 'as_of' });
    if (f.amount == null) fail(400, 'missing_field', { field: 'amount' });
    if (/\d{6,}/.test(f.account)) fail(400, 'account_number_not_allowed'); // เก็บชื่อบัญชี ไม่เก็บเลขบัญชีเต็ม
    const out = await tx(async (c) => {
      let row;
      try {
        row = (await c.query(`INSERT INTO workos.cash_position (as_of, account, amount, note, recorded_by) VALUES ($1, $2, $3, $4, $5) RETURNING cash_id`,
          [f.as_of, f.account, f.amount, f.note, u.user_id])).rows[0];
      } catch (x) { if (x.code === '23505') fail(409, 'already_recorded'); throw x; }
      if (b.url) await addEvidence(c, u, 'cash_position', row.cash_id, { url: b.url, description: 'statement / bank reconciliation' });
      await audit(c, u.user_id, 'cash.record', 'cash_position', row.cash_id, null, f);
      await N.notify(c, await certifiersFor(c, u.user_id), {
        kind: 'cash.recorded', title: `ยอดเงินสด ${f.as_of} รอตรวจ`, body: f.account, link: '#finance/cash', entity_type: 'cash_position', entity_id: row.cash_id, exclude: u.user_id,
      });
      return row;
    });
    res.status(201).json(out);
  }));
  router.get('/finance/revenue', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.financeSeesAll(u)) fail(403, 'forbidden');
    const year = yearOf(req);
    res.json(await db(async (c) => (await c.query(
      `SELECT x.*, r.display_name AS recorded_by_name, v.display_name AS certified_by_name,
              (SELECT count(*)::int FROM workos.evidence e WHERE e.entity_type = 'revenue_entry' AND e.entity_id = x.revenue_id) AS evidence_count
         FROM workos.revenue_entry x JOIN workos.app_user r ON r.user_id = x.recorded_by LEFT JOIN workos.app_user v ON v.user_id = x.certified_by
        WHERE x.period LIKE $1 ORDER BY x.period DESC, x.source, x.created_at`, [`${year}-%`],
    )).rows.map((x) => ({ ...x, amount: money(x.amount), source_th: REVENUE_TH[x.source], can: { review: x.status === 'recorded' && !W.certifyDenied(u, x.recorded_by) } }))));
  }));
  router.post('/finance/revenue', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.isFinance(u)) fail(403, 'finance_only');
    const b = req.body || {};
    const period = String(b.period || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) fail(400, 'invalid_field', { field: 'period' });
    const f = {
      period, source: oneOf(b.source, W.REVENUE_SOURCES, 'source', undefined), kind: oneOf(b.kind, ['entry', 'adjustment'], 'kind', 'entry'),
      amount: num(b.amount, 'amount'), note: str(b.note, 'note', { max: 2000 }),
    };
    if (!f.source) fail(400, 'missing_field', { field: 'source' });
    if (f.amount == null || (f.kind === 'entry' && f.amount < 0)) fail(400, 'invalid_field', { field: 'amount' });
    if (f.kind === 'adjustment' && (!f.note || f.note.length < 3)) fail(400, 'reason_required');
    const out = await tx(async (c) => {
      let row;
      try {
        row = (await c.query(
          `INSERT INTO workos.revenue_entry (period, source, kind, amount, note, recorded_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING revenue_id`,
          [f.period, f.source, f.kind, f.amount, f.note, u.user_id],
        )).rows[0];
      } catch (x) { if (x.code === '23505') fail(409, 'already_recorded_use_adjustment'); throw x; }
      if (b.url) await addEvidence(c, u, 'revenue_entry', row.revenue_id, { url: b.url, description: 'เอกสารประกอบรายได้' });
      await audit(c, u.user_id, `revenue.${f.kind}`, 'revenue_entry', row.revenue_id, null, f);
      await N.notify(c, await certifiersFor(c, u.user_id), {
        kind: 'revenue.recorded', title: `รายได้ ${f.period} · ${REVENUE_TH[f.source]} รอรับรอง`, body: `${money(f.amount).toLocaleString('en-US')} บาท`,
        link: '#finance/revenue', entity_type: 'revenue_entry', entity_id: row.revenue_id, exclude: u.user_id,
      });
      return row;
    });
    res.status(201).json(out);
  }));
  // รับรอง/ปฏิเสธ เงินสดและรายได้ (โครงเดียวกัน)
  const CERT = {
    cash: { table: 'cash_position', key: 'cash_id', by: 'recorded_by', ok: 'verified', okBy: 'verified_by', okAt: 'verified_at', entity: 'cash_position', link: '#finance/cash' },
    revenue: { table: 'revenue_entry', key: 'revenue_id', by: 'recorded_by', ok: 'certified', okBy: 'certified_by', okAt: 'certified_at', entity: 'revenue_entry', link: '#finance/revenue' },
  };
  Object.entries(CERT).forEach(([path, m]) => {
    router.post(`/finance/${path}/:id/review`, wrap(async (req, res) => {
      const u = req.wu;
      const b = req.body || {};
      const note = str(b.note, 'note', { max: 2000 });
      if (!['certify', 'reject'].includes(b.decision)) fail(400, 'invalid_decision');
      if (b.decision === 'reject' && (!note || note.length < 3)) fail(400, 'reason_required');
      if (!isUuid(req.params.id)) fail(404, 'not_found');
      const out = await tx(async (c) => {
        const x = (await c.query(`SELECT * FROM workos.${m.table} WHERE ${m.key} = $1 FOR UPDATE`, [req.params.id])).rows[0];
        if (!x) fail(404, 'not_found');
        if (x.status !== 'recorded') fail(409, 'already_reviewed');
        const denied = W.certifyDenied(u, x[m.by]);
        if (denied) fail(403, denied);
        const status = b.decision === 'certify' ? m.ok : 'rejected';
        await c.query(
          `UPDATE workos.${m.table} SET status = $2, ${m.okBy} = CASE WHEN $2 = '${m.ok}' THEN $3::uuid END, ${m.okAt} = CASE WHEN $2 = '${m.ok}' THEN now() END,
                  review_note = $4 WHERE ${m.key} = $1`, [x[m.key], status, u.user_id, note],
        );
        await audit(c, u.user_id, `${path}.${status}`, m.entity, x[m.key], { status: x.status }, { status, note, amount: x.amount });
        await N.notify(c, x[m.by], {
          kind: `${path}.${status}`, severity: status === 'rejected' ? 'warning' : 'info',
          title: `${status === 'rejected' ? 'ไม่รับรอง' : 'รับรองแล้ว'}: ${path === 'cash' ? `ยอดเงินสด ${ds(x.as_of)} ${x.account}` : `รายได้ ${x.period} ${REVENUE_TH[x.source]}`}`,
          body: note, link: m.link, exclude: u.user_id,
        });
        return { id: x[m.key], status };
      });
      res.json(out);
    }));
  });

  router.get('/finance/approval-limits', wrap(async (req, res) => {
    const u = req.wu;
    if (!W.financeSeesAll(u) && !u.is_admin && u.role !== 'director') fail(403, 'forbidden');
    res.json(await db(async (c) => {
      const lim = await limitsOf(c);
      const mine = W.approvalLimit(u, lim);
      return {
        limits: (await c.query(`SELECT l.*, x.display_name AS updated_by_name FROM workos.approval_limit l LEFT JOIN workos.app_user x ON x.user_id = l.updated_by`)).rows
          .map((l) => ({ ...l, max_amount: money(l.max_amount) })),
        my_limit: mine === Infinity ? null : mine, my_unlimited: mine === Infinity,
        can_edit: u.role === 'ceo' || u.is_admin,
      };
    }));
  }));
  router.put('/finance/approval-limits', wrap(async (req, res) => {
    const u = req.wu;
    if (!(u.role === 'ceo' || u.is_admin)) fail(403, 'ceo_or_admin_only');
    const b = req.body || {};
    const out = await tx(async (c) => {
      const before = await limitsOf(c);
      for (const role of ['ceo', 'director', 'finance']) {
        if (b[role] === undefined) continue;
        if (b[role] === null || b[role] === '') { continue; }
        const v = num(b[role], role);
        if (v == null || v < 0) fail(400, 'invalid_field', { field: role });
        await c.query(
          `INSERT INTO workos.approval_limit (role, max_amount, updated_by, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (role) DO UPDATE SET max_amount = EXCLUDED.max_amount, updated_by = EXCLUDED.updated_by, updated_at = now()`, [role, v, u.user_id],
        );
      }
      const after = await limitsOf(c);
      await audit(c, u.user_id, 'approval_limit.update', 'approval_limit', 'doa', before, after);
      return after;
    });
    res.json({ limits: out });
  }));

  /** สรุปการเงิน: Budget vs Actual · KPI ฝ่าย 4 · เงินสด · รายได้ · สิ่งที่รอดำเนินการ */
  router.get('/finance/summary', wrap(async (req, res) => {
    const u = req.wu;
    const scope = financeScope(u, 'b');
    if (!scope) fail(403, 'forbidden');
    const year = yearOf(req);
    const full = W.financeSeesAll(u);
    res.json(await db(async (c) => {
      const lines = (await c.query(
        `${BUDGET_SELECT} WHERE b.fiscal_year = $${scope.params.length + 1} AND b.status = 'approved' AND ${scope.sql} ORDER BY d.sort_order, b.cost_category`,
        [...scope.params, year],
      )).rows.map((b) => budgetOut(u, b));
      const deptFilter = full ? '' : 'AND e.department_id = $2';
      const params = full ? [year] : [year, u.department_id];
      // จ่ายจริงทั้งหมดของปี (รวมที่ไม่มีงบ) ตามฝ่าย/หมวด
      const actual = (await c.query(
        `SELECT d.code, d.name, e.cost_category, sum(e.amount) AS amount, count(*)::int AS n,
                count(*) FILTER (WHERE e.budget_id IS NULL)::int AS unbudgeted
           FROM workos.expense e JOIN workos.department d ON d.department_id = e.department_id
          WHERE e.status = 'paid' AND extract(year FROM e.paid_on) = $1 ${deptFilter} GROUP BY d.code, d.name, d.sort_order, e.cost_category ORDER BY d.sort_order`,
        params,
      )).rows.map((r) => ({ ...r, amount: money(r.amount) }));
      const monthly = (await c.query(
        `SELECT to_char(e.paid_on, 'YYYY-MM') AS period, sum(e.amount) AS amount FROM workos.expense e
          WHERE e.status = 'paid' AND extract(year FROM e.paid_on) = $1 ${deptFilter} GROUP BY 1 ORDER BY 1`, params,
      )).rows.map((r) => ({ period: r.period, amount: money(r.amount) }));
      const docs = (await c.query(
        `SELECT count(*)::int AS paid, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM workos.evidence x WHERE x.entity_type = 'expense' AND x.entity_id = e.expense_id))::int AS with_docs
           FROM workos.expense e WHERE e.status = 'paid' AND e.source = 'request' AND extract(year FROM e.paid_on) = $1 ${deptFilter}`, params,
      )).rows[0];
      const budgetTotal = money(lines.reduce((a, b) => a + b.approved_amount, 0));
      const actualTotal = money(actual.reduce((a, r) => a + r.amount, 0));
      const committed = money(lines.reduce((a, b) => a + b.committed, 0));
      let cash = null; let revenue = null;
      if (full) {
        const cashRows = (await c.query(
          `SELECT DISTINCT ON (account) account, as_of, amount FROM workos.cash_position WHERE status = 'verified' ORDER BY account, as_of DESC`,
        )).rows;
        cash = {
          total: cashRows.length ? money(cashRows.reduce((a, r) => a + Number(r.amount), 0)) : null,
          as_of: cashRows.length ? cashRows.map((r) => ds(r.as_of)).sort()[0] : null, accounts: cashRows.map((r) => ({ ...r, as_of: ds(r.as_of), amount: money(r.amount) })),
          pending: (await c.query(`SELECT count(*)::int AS n FROM workos.cash_position WHERE status = 'recorded'`)).rows[0].n,
        };
        const rev = (await c.query(
          `SELECT period, source, sum(amount) AS amount FROM workos.revenue_entry WHERE status = 'certified' AND period LIKE $1 GROUP BY 1, 2 ORDER BY 1`, [`${year}-%`],
        )).rows;
        revenue = {
          total: money(rev.reduce((a, r) => a + Number(r.amount), 0)), by_month: rev.map((r) => ({ ...r, amount: money(r.amount) })),
          pending: (await c.query(`SELECT count(*)::int AS n FROM workos.revenue_entry WHERE status = 'recorded'`)).rows[0].n,
        };
      }
      const lim = await limitsOf(c);
      const toApprove = (await Promise.all((await expenseList(c, u, { todo: 'approve' })).map((e) => expenseOut(c, u, e, lim)))).filter((e) => e.can.approve).length;
      return {
        year, scope: full ? 'all' : 'department',
        totals: { budget: budgetTotal, actual: actualTotal, committed, remaining: money(budgetTotal - actualTotal - committed) },
        kpis: {
          budget_variance: W.budgetVariance(lines.reduce((a, b) => a + b.actual, 0), budgetTotal),
          budget_used_pct: budgetTotal > 0 ? Math.round(((actualTotal) / budgetTotal) * 1000) / 10 : null,
          doc_completeness: docs.paid ? Math.round((docs.with_docs / docs.paid) * 1000) / 10 : null, doc_paid: docs.paid, doc_with: docs.with_docs,
        },
        lines, actual_by_category: actual, monthly, cash, revenue,
        todo: {
          approve: toApprove,
          pay: W.isFinance(u) ? (await c.query(`SELECT count(*)::int AS n FROM workos.expense WHERE status = 'approved' AND requested_by <> $1`, [u.user_id])).rows[0].n : 0,
          budgets: u.role === 'ceo' ? (await c.query(`SELECT count(*)::int AS n FROM workos.budget WHERE status = 'submitted' AND submitted_by <> $1`, [u.user_id])).rows[0].n : 0,
          imports: full ? (await c.query(`SELECT count(*)::int AS n FROM workos.import_batch WHERE status = 'pending' AND uploaded_by <> $1`, [u.user_id])).rows[0].n : 0,
        },
        limits: lim, my_limit: W.approvalLimit(u, lim) === Infinity ? null : W.approvalLimit(u, lim), my_unlimited: W.approvalLimit(u, lim) === Infinity,
        is_finance: W.isFinance(u), updated_at: new Date().toISOString(),
      };
    }));
  }));

  // =========================================================================
  // Business Pipeline
  // =========================================================================
  const DEAL_SELECT = `SELECT x.*, o.display_name AS owner_name, d.name AS department_name, p.code AS project_code
    FROM workos.deal x LEFT JOIN workos.app_user o ON o.user_id = x.owner_id LEFT JOIN workos.department d ON d.department_id = x.department_id
    LEFT JOIN workos.project p ON p.project_id = x.project_id`;
  const dealOut = (u, d, stale) => ({
    ...d, expected_value: d.expected_value == null ? null : money(d.expected_value),
    probability_effective: d.probability == null ? W.STAGE_PROBABILITY[d.stage] : d.probability,
    weighted_value: W.dealWeightedValue(d), revenue_source_th: d.revenue_source ? REVENUE_TH[d.revenue_source] : null,
    stale: !['revenue', 'lost'].includes(d.stage) && (Date.now() - new Date(d.last_activity_at).getTime()) / 86400e3 > stale,
    can: { edit: W.canEditDeal(u, d) },
  });
  function dealScope(u) {
    if (W.dealSeesAll(u)) return { sql: 'true', params: [] };
    return { sql: '(x.owner_id = $1 OR x.created_by = $1 OR x.department_id = $2)', params: [u.user_id, u.role === 'director' ? u.department_id : null] };
  }
  async function loadDeal(c, u, id, { lock = false } = {}) {
    if (!isUuid(id)) fail(404, 'not_found');
    if (lock) await c.query('SELECT 1 FROM workos.deal WHERE deal_id = $1 FOR UPDATE', [id]);
    const scope = dealScope(u);
    const d = (await c.query(`${DEAL_SELECT} WHERE x.deal_id = $${scope.params.length + 1} AND ${scope.sql}`, [...scope.params, id])).rows[0];
    if (!d) fail(404, 'not_found');
    return d;
  }
  router.get('/deals', wrap(async (req, res) => {
    const u = req.wu;
    const scope = dealScope(u);
    const params = [...scope.params];
    const where = [scope.sql];
    if(req.query.partner_type){params.push(String(req.query.partner_type));where.push(`x.partner_type=$${params.length}`);}
    if (req.query.stage) { params.push(String(req.query.stage)); where.push(`x.stage = $${params.length}`); }
    if (req.query.mine === '1') { params.push(u.user_id); where.push(`x.owner_id = $${params.length}`); }
    if (req.query.open === '1') where.push(`x.stage NOT IN ('revenue', 'lost')`);
    if (req.query.q) { params.push(`%${String(req.query.q).slice(0, 80)}%`); where.push(`(x.name ILIKE $${params.length} OR x.partner_name ILIKE $${params.length} OR x.code ILIKE $${params.length})`); }
    res.json(await db(async (c) => {
      const cfg = await N.settings(c);
      return (await c.query(`${DEAL_SELECT} WHERE ${where.join(' AND ')} ORDER BY x.updated_at DESC LIMIT 500`, params)).rows.map((d) => dealOut(u, d, cfg.deal_stale_days));
    }));
  }));
  router.get('/deals/:id', wrap(async (req, res) => {
    const u = req.wu;
    res.json(await db(async (c) => {
      const d = await loadDeal(c, u, req.params.id);
      const cfg = await N.settings(c);
      return {
        ...dealOut(u, d, cfg.deal_stale_days),
        activities: (await c.query(
          `SELECT a.*, x.display_name AS author_name FROM workos.deal_activity a JOIN workos.app_user x ON x.user_id = a.author_id WHERE a.deal_id = $1 ORDER BY a.activity_id DESC`,
          [d.deal_id],
        )).rows,
        evidence: await evidenceOf(c, 'deal', d.deal_id),
      };
    }));
  }));
  function dealFields(b, partial) {
    const f = {};
    const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
    set('name', str(b.name, 'name', { min: 2, max: 300, required: !partial }));
    set('partner_name', str(b.partner_name, 'partner_name', { min: 2, max: 200, required: !partial }));
    set('partner_type', oneOf(b.partner_type, Object.keys(require('../lib/workosGroups').labels), 'partner_type', 'other'));
    set('contact_name', str(b.contact_name, 'contact_name', { max: 200 }));
    set('owner_id', uuidOrNull(b.owner_id, 'owner_id'));
    set('department_id', uuidOrNull(b.department_id, 'department_id'));
    set('project_id', uuidOrNull(b.project_id, 'project_id'));
    set('revenue_source', oneOf(b.revenue_source, W.REVENUE_SOURCES, 'revenue_source', null));
    if (!partial || b.expected_value !== undefined) {
      const v = num(b.expected_value, 'expected_value');
      if (v != null && v < 0) fail(400, 'invalid_field', { field: 'expected_value' });
      f.expected_value = v;
    }
    if (!partial || b.probability !== undefined) {
      const p = num(b.probability, 'probability');
      if (p != null && (p < 0 || p > 100)) fail(400, 'invalid_field', { field: 'probability' });
      f.probability = p == null ? null : Math.round(p);
    }
    set('expected_close', dateOrNull(b.expected_close, 'expected_close'));
    set('next_step', str(b.next_step, 'next_step', { max: 500 }));
    set('next_step_date', dateOrNull(b.next_step_date, 'next_step_date'));
    if (partial) Object.keys(f).forEach((k) => { if (f[k] === undefined) delete f[k]; });
    return f;
  }
  router.post('/deals', wrap(async (req, res) => {
    const u = req.wu;
    const denied = W.dealCreateDenied(u);
    if (denied) fail(403, denied);
    const f = dealFields(req.body || {}, false);
    f.owner_id = f.owner_id || u.user_id;
    f.department_id = f.department_id || u.department_id;
    const out = await tx(async (c) => {
      await assertActiveUser(c, f.owner_id, 'owner_id');
      const cols = Object.keys(f);
      const row = (await c.query(
        `INSERT INTO workos.deal (${cols.join(', ')}, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING deal_id`,
        [...cols.map((k) => f[k]), u.user_id],
      )).rows[0];
      await c.query(`INSERT INTO workos.deal_activity (deal_id, author_id, kind, stage_to, note) VALUES ($1, $2, 'stage', 'lead', 'สร้างดีล')`, [row.deal_id, u.user_id]);
      await audit(c, u.user_id, 'deal.create', 'deal', row.deal_id, null, f);
      await N.notify(c, f.owner_id, { kind: 'deal.assigned', title: `ท่านได้รับมอบหมายดีล: ${f.name}`, body: f.partner_name, link: `#deal/${row.deal_id}`, entity_type: 'deal', entity_id: row.deal_id, exclude: u.user_id });
      return dealOut(u, await loadDeal(c, u, row.deal_id), 14);
    });
    res.status(201).json(out);
  }));
  router.patch('/deals/:id', wrap(async (req, res) => {
    const u = req.wu;
    const f = dealFields(req.body || {}, true);
    const out = await tx(async (c) => {
      const d = await loadDeal(c, u, req.params.id, { lock: true });
      if (!W.canEditDeal(u, d)) fail(403, 'forbidden');
      await assertActiveUser(c, f.owner_id, 'owner_id');
      const cols = Object.keys(f);
      if (cols.length) {
        await c.query(`UPDATE workos.deal SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE deal_id = $1`, [d.deal_id, ...cols.map((k) => f[k])]);
        const before = {}; cols.forEach((k) => { before[k] = d[k]; });
        await audit(c, u.user_id, 'deal.update', 'deal', d.deal_id, before, f);
        if (f.owner_id && f.owner_id !== d.owner_id) {
          await N.notify(c, f.owner_id, { kind: 'deal.assigned', title: `ท่านได้รับมอบหมายดีล: ${d.name}`, body: d.partner_name, link: `#deal/${d.deal_id}`, entity_type: 'deal', entity_id: d.deal_id, exclude: u.user_id });
        }
      }
      return dealOut(u, await loadDeal(c, u, d.deal_id), 14);
    });
    res.json(out);
  }));
  router.post('/deals/:id/stage', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const extra = {
      agreement_signed_on: dateOrNull(b.agreement_signed_on, 'agreement_signed_on'), activated_on: dateOrNull(b.activated_on, 'activated_on'),
      lost_reason: str(b.lost_reason, 'lost_reason', { min: 3, max: 1000 }),
    };
    const note = str(b.note, 'note', { max: 4000 });
    const out = await tx(async (c) => {
      const d = await loadDeal(c, u, req.params.id, { lock: true });
      if (!W.canEditDeal(u, d)) fail(403, 'forbidden');
      const denied = W.dealStageDenied(d, b.to, extra);
      if (denied) fail(denied === 'invalid_stage' ? 400 : 409, denied);
      await c.query(
        `UPDATE workos.deal SET stage = $2, stage_changed_at = now(), last_activity_at = now(), updated_at = now(), probability = NULL,
                agreement_signed_on = coalesce($3, agreement_signed_on), activated_on = coalesce($4, activated_on),
                lost_reason = CASE WHEN $2 = 'lost' THEN coalesce($5, lost_reason) ELSE lost_reason END WHERE deal_id = $1`,
        [d.deal_id, b.to, extra.agreement_signed_on, extra.activated_on, extra.lost_reason],
      );
      await c.query(`INSERT INTO workos.deal_activity (deal_id, author_id, kind, stage_from, stage_to, note) VALUES ($1, $2, 'stage', $3, $4, $5)`,
        [d.deal_id, u.user_id, d.stage, b.to, note || extra.lost_reason]);
      await audit(c, u.user_id, 'deal.stage', 'deal', d.deal_id, { stage: d.stage }, { stage: b.to, ...extra, note });
      if (['agreement', 'activation', 'revenue'].includes(b.to)) {
        const bdDir = (await c.query(`SELECT director_user_id FROM workos.department WHERE code = 'BD'`)).rows[0];
        await N.notify(c, [...(await N.usersByRole(c, ['ceo'])), bdDir && bdDir.director_user_id], {
          kind: `deal.${b.to}`, title: `${{ agreement: 'ลงนามข้อตกลง', activation: 'เริ่มใช้งานจริง', revenue: 'เริ่มสร้างรายได้' }[b.to]}: ${d.partner_name}`,
          body: `${d.code} ${d.name}`, link: `#deal/${d.deal_id}`, entity_type: 'deal', entity_id: d.deal_id, exclude: u.user_id,
        });
      }
      return dealOut(u, await loadDeal(c, u, d.deal_id), 14);
    });
    res.json(out);
  }));
  router.post('/deals/:id/activities', wrap(async (req, res) => {
    const u = req.wu;
    const b = req.body || {};
    const kind = oneOf(b.kind, ['note', 'meeting', 'call', 'email', 'visit'], 'kind', 'note');
    const note = str(b.note, 'note', { min: 2, max: 4000, required: true });
    const occurred = dateOrNull(b.occurred_on, 'occurred_on') || W.bangkokToday();
    const next = b.next_step !== undefined ? str(b.next_step, 'next_step', { max: 500 }) : undefined;
    const nextDate = b.next_step_date !== undefined ? dateOrNull(b.next_step_date, 'next_step_date') : undefined;
    const out = await tx(async (c) => {
      const d = await loadDeal(c, u, req.params.id, { lock: true });
      if (!W.canEditDeal(u, d)) fail(403, 'forbidden');
      await c.query(`INSERT INTO workos.deal_activity (deal_id, author_id, kind, occurred_on, note) VALUES ($1, $2, $3, $4, $5)`, [d.deal_id, u.user_id, kind, occurred, note]);
      await c.query(
        `UPDATE workos.deal SET last_activity_at = now(), updated_at = now(),
                next_step = CASE WHEN $2::boolean THEN $3 ELSE next_step END, next_step_date = CASE WHEN $4::boolean THEN $5::date ELSE next_step_date END
          WHERE deal_id = $1`, [d.deal_id, next !== undefined, next || null, nextDate !== undefined, nextDate || null],
      );
      await audit(c, u.user_id, `deal.activity.${kind}`, 'deal', d.deal_id, null, { note, occurred_on: occurred, next_step: next, next_step_date: nextDate });
      return dealOut(u, await loadDeal(c, u, d.deal_id), 14);
    });
    res.status(201).json(out);
  }));
  router.post('/deals/:id/evidence', wrap(async (req, res) => {
    const u = req.wu;
    const out = await tx(async (c) => {
      const d = await loadDeal(c, u, req.params.id, { lock: true });
      if (!W.canEditDeal(u, d)) fail(403, 'forbidden');
      await addEvidence(c, u, 'deal', d.deal_id, req.body || {});
      return { evidence: await evidenceOf(c, 'deal', d.deal_id) };
    });
    res.status(201).json(out);
  }));
  router.get('/dashboard/pipeline', wrap(async (req, res) => {
    const u = req.wu;
    const scope = dealScope(u);
    res.json(await db(async (c) => {
      const cfg = await N.settings(c);
      const deals = (await c.query(`${DEAL_SELECT} WHERE ${scope.sql} ORDER BY x.updated_at DESC`, scope.params)).rows.map((d) => dealOut(u, d, cfg.deal_stale_days));
      const year = String(bkkYear());
      const funnel = W.DEAL_STAGES.map((s) => {
        const list = deals.filter((d) => d.stage === s);
        return { stage: s, count: list.length, value: money(list.reduce((a, d) => a + (d.expected_value || 0), 0)), weighted: money(list.reduce((a, d) => a + d.weighted_value, 0)) };
      });
      const open = deals.filter((d) => !['revenue', 'lost'].includes(d.stage));
      const created = deals.filter((d) => String(d.created_at.toISOString ? d.created_at.toISOString() : d.created_at).slice(0, 4) === year);
      const signedThisYear = deals.filter((d) => d.agreement_signed_on && ds(d.agreement_signed_on).slice(0, 4) === year);
      const byType = {};
      open.forEach((d) => { byType[d.partner_type] = byType[d.partner_type] || { count: 0, weighted: 0 }; byType[d.partner_type].count += 1; byType[d.partner_type].weighted = money(byType[d.partner_type].weighted + d.weighted_value); });
      const today = W.bangkokToday();
      return {
        cards: {
          open: open.length, weighted_value: money(open.reduce((a, d) => a + d.weighted_value, 0)), pipeline_value: money(open.reduce((a, d) => a + (d.expected_value || 0), 0)),
          agreements_this_year: signedThisYear.length, activated: deals.filter((d) => ['activation', 'revenue'].includes(d.stage)).length,
          stale: open.filter((d) => d.stale).length,
          win_rate: (() => { const closed = deals.filter((d) => ['agreement', 'activation', 'revenue', 'lost'].includes(d.stage)); return closed.length ? Math.round((closed.filter((d) => d.stage !== 'lost').length / closed.length) * 1000) / 10 : null; })(),
          created_this_year: created.length,
        },
        funnel, by_partner_type: byType,
        stale: open.filter((d) => d.stale).slice(0, 15),
        upcoming: open.filter((d) => d.next_step_date).sort((a, b) => (ds(a.next_step_date) < ds(b.next_step_date) ? -1 : 1)).slice(0, 15)
          .map((d) => ({ ...d, next_overdue: ds(d.next_step_date) < today })),
        stale_days: cfg.deal_stale_days, can_create: !W.dealCreateDenied(u), updated_at: new Date().toISOString(),
      };
    }));
  }));

  // =========================================================================
  // ให้ routes/workos.js ใช้
  // =========================================================================
  return {
    /** สิทธิ์ดูไฟล์หลักฐานของรายการ Phase 2 · คืน true / false (ไม่ใช่ประเภทของ Phase 2 → null) */
    async evidenceAccess(c, u, e) {
      if (e.entity_type === 'expense') { await loadExpense(c, u, e.entity_id); return true; }
      if (e.entity_type === 'deal') { await loadDeal(c, u, e.entity_id); return true; }
      if (e.entity_type === 'budget') { await loadBudget(c, u, e.entity_id); return true; }
      if (['cash_position', 'revenue_entry', 'import_batch'].includes(e.entity_type)) return W.financeSeesAll(u);
      return null;
    },
    /** การ์ดรายได้/ค่าใช้จ่ายในภาพรวมผู้บริหาร — ใช้เฉพาะตัวเลขที่รับรองแล้ว */
    async executiveFinance(c, period) {
      try {
        const year = Number(period.slice(0, 4));
        const rev = (await c.query(
          `SELECT period, source, sum(amount) AS amount FROM workos.revenue_entry WHERE status = 'certified' AND period > to_char(($1 || '-01')::date - interval '12 months', 'YYYY-MM') AND period <= $1
           GROUP BY 1, 2 ORDER BY 1`, [period],
        )).rows.map((r) => ({ ...r, amount: money(r.amount) }));
        const mtd = rev.filter((r) => r.period === period);
        const budget = money((await c.query(`SELECT coalesce(sum(approved_amount), 0) AS v FROM workos.budget WHERE status = 'approved' AND fiscal_year = $1`, [year])).rows[0].v);
        const spent = money((await c.query(`SELECT coalesce(sum(amount), 0) AS v FROM workos.expense WHERE status = 'paid' AND extract(year FROM paid_on) = $1 AND paid_on <= (($2 || '-01')::date + interval '1 month' - interval '1 day')`, [year, period])).rows[0].v);
        const pendingRev = (await c.query(`SELECT count(*)::int AS n FROM workos.revenue_entry WHERE status = 'recorded' AND period = $1`, [period])).rows[0].n;
        return {
          revenue: mtd.length
            ? { value: money(mtd.reduce((a, r) => a + r.amount, 0)), status: 'certified', note: `รายได้ที่ฝ่ายการเงินรับรองแล้ว${pendingRev ? ` · รอรับรอง ${pendingRev} รายการ` : ''}` }
            : { value: null, status: 'no_data', note: pendingRev ? `รอรับรอง ${pendingRev} รายการ` : 'ยังไม่มีรายได้ที่รับรองของเดือนนี้' },
          expense: budget > 0
            ? { value: spent, budget, used_pct: Math.round((spent / budget) * 1000) / 10, status: 'certified', note: `จ่ายจริงสะสม ${year} เทียบงบที่อนุมัติ` }
            : { value: spent || null, status: 'no_data', note: 'ยังไม่มีงบประมาณที่อนุมัติ' },
          revenue_trend: rev, revenue_sources: REVENUE_TH,
        };
      } catch (e) {
        if (['42P01', '42703'].includes(e.code)) return null;
        throw e;
      }
    },
  };
}

module.exports = { install, parseCsv, COST_TH, REVENUE_TH };
