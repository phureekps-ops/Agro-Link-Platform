const express = require('express');
const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { loadMe } = require('./ricetrade');
const RP = require('../lib/riceReports');

/**
 * รายงานระบบจัดซื้อ (Rice Procurement SDS R5 — lib/riceReports.js) — ไม่มีตารางใหม่ (อ่านข้อมูลจริงอย่างเดียว)
 *
 * สมาชิก (mount /ricetrade):
 *   GET /reports/options                         ตัวเลือกตัวกรอง (ชนิดข้าว · จังหวัด · คู่ค้า) + มุมมองที่ใช้ได้
 *   GET /reports/kpi?side=&from=&to=&rice_type=&province=&buyer_id=&supplier_id=
 *   GET /reports/:key?…&format=json|csv|xlsx     key: procurement · suppliers · inventory · quality · logistics ·
 *                                                purchase_orders · settlement · revenue · transactions · regional
 *   side = buyer (ผู้ซื้อ/หยง) | supplier (ผู้ขาย) — ไม่ระบุ = ตามบทบาท (ผู้ซื้อก่อน)
 *
 * ทีมงาน (mount /admin): GET /admin/procurement-reports/options · /kpi · /:key — ทุกองค์กร
 */
const router = express.Router();
router.use('/reports', requireAuth, requireOrganization);
const admin = express.Router();
admin.use('/procurement-reports', requireAuth, requirePlatform);

const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};

/** มุมมองที่องค์กรใช้ได้ตามบทบาท */
function sidesOf(me) {
  const s = [];
  if (me.roles.exporter || me.roles.broker) s.push('buyer');
  if (me.roles.supplier) s.push('supplier');
  return s;
}

async function partyNames(c, f) {
  const ids = [f.buyerId, f.supplierId].filter(Boolean);
  if (!ids.length) return {};
  const rows = (await c.query('SELECT org_id, org_name FROM identity.organization WHERE org_id = ANY($1::uuid[])', [ids])).rows;
  const by = Object.fromEntries(rows.map((r) => [r.org_id, r.org_name]));
  return { buyer: by[f.buyerId], supplier: by[f.supplierId] };
}

async function options(c, f) {
  const provinces = (await c.query('SELECT province_name_th AS name, region_th AS region FROM registry.province ORDER BY region_th, province_name_th')).rows;
  // คู่ค้าที่เคยมีในขอบเขตของผู้ดู (ใช้เป็นตัวกรอง) — เรียงตามที่มีรายการล่าสุด 300 ราย
  const scope = f.side === 'admin' ? 'TRUE' : f.side === 'buyer' ? '(r.exporter_org_id = $1 OR r.broker_org_id = $1)' : 'o.mill_org_id = $1';
  const params = f.side === 'admin' ? [] : [f.me];
  const buyers = (await c.query(
    `SELECT b.org_id, b.org_name FROM procurement.sourcing_round r JOIN identity.organization b ON b.org_id = r.exporter_org_id
       ${f.side === 'supplier' ? 'JOIN procurement.sourcing_offer o ON o.round_id = r.round_id' : ''} WHERE ${scope}
      GROUP BY 1, 2 ORDER BY max(r.created_at) DESC LIMIT 300`, params,
  )).rows;
  const suppliers = (await c.query(
    `SELECT m.org_id, m.org_name FROM procurement.sourcing_offer o JOIN procurement.sourcing_round r ON r.round_id = o.round_id
       JOIN identity.organization m ON m.org_id = o.mill_org_id WHERE ${scope} GROUP BY 1, 2 ORDER BY max(o.submitted_at) DESC LIMIT 300`, params,
  )).rows;
  return {
    reports: RP.REPORT_KEYS.map((k) => ({ key: k, title: RP.REPORTS[k].title, date_basis: RP.REPORTS[k].dateBasis })),
    rice_types: Object.entries(RP.RICE_TYPE_TH).map(([key, label]) => ({ key, label })), provinces,
    buyers: f.side === 'buyer' ? [] : buyers, suppliers: f.side === 'supplier' ? [] : suppliers,
  };
}

async function send(res, c, key, f, format, viewer) {
  const rep = await RP.runReport(c, key, f);
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  if (format === 'csv') {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="agrolink-${key}-${today}.csv"`, 'Cache-Control': 'no-store' });
    return res.send(RP.toCsv(rep));
  }
  if (format === 'xlsx') {
    const names = await partyNames(c, f);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="agrolink-${key}-${today}.xlsx"`, 'Cache-Control': 'no-store',
    });
    return res.send(RP.toXlsx(rep, f, { viewer, names }));
  }
  return res.json({ ...rep, filters: RP.filterText(f, await partyNames(c, f)) });
}
const readFormat = (q) => {
  const v = String(q.format || 'json');
  if (!['json', 'csv', 'xlsx'].includes(v)) throw new RP.ReportError(400, 'invalid_format');
  return v;
};

// ---------------------------------------------------------------- สมาชิก
async function orgCtx(req, c) {
  const me = await loadMe(c, req.subject.subjectId);
  const sides = sidesOf(me);
  const want = String(req.query.side || '');
  if (!sides.length) throw new RP.ReportError(403, 'no_report_role');
  if (want && !sides.includes(want)) throw new RP.ReportError(403, 'side_not_allowed', { sides });
  const f = RP.readFilters(req.query);
  f.side = want || sides[0];
  f.me = req.subject.subjectId;
  // ผู้ดูเป็นผู้ซื้อ: ตัวกรองผู้ซื้อไม่มีความหมาย · ผู้ขาย: ตัวกรองผู้ขายไม่มีความหมาย
  if (f.side === 'buyer') f.buyerId = null;
  if (f.side === 'supplier') f.supplierId = null;
  return { me, f, sides };
}
const orgDb = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);

router.get('/reports/options', wrap(async (req, res) => {
  res.json(await orgDb(req, async (c) => {
    const { f, sides } = await orgCtx(req, c);
    return { sides, side: f.side, ...(await options(c, f)) };
  }));
}));
router.get('/reports/kpi', wrap(async (req, res) => {
  res.json(await orgDb(req, async (c) => {
    const { f } = await orgCtx(req, c);
    const out = await RP.kpi(c, f);
    await logAccess(c, 'read', 'procurement.report', null);
    return { ...out, filters: RP.filterText(f, await partyNames(c, f)) };
  }));
}));
router.get('/reports/:key', wrap(async (req, res) => {
  const format = readFormat(req.query);
  await orgDb(req, async (c) => {
    const { me, f } = await orgCtx(req, c);
    if (!RP.REPORTS[req.params.key]) throw new RP.ReportError(404, 'report_not_found', { allowed: RP.REPORT_KEYS });
    await logAccess(c, 'read', 'procurement.report', null);
    return send(res, c, req.params.key, f, format, `${me.org.org_name} (${f.side === 'buyer' ? 'มุมมองผู้ซื้อ' : 'มุมมองผู้ขาย'})`);
  });
}));

// ---------------------------------------------------------------- ทีมงาน
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const adminF = (req) => { const f = RP.readFilters(req.query); f.side = 'admin'; f.me = null; return f; };
/** ทีมงาน: ไม่นับธุรกรรมตัวอย่าง (DEMO) เว้นแต่ขอ include_demo=1 หรือกรองผู้ซื้อ/ผู้ขายที่เป็นองค์กรตัวอย่าง */
async function demoScope(c, req, f) {
  const party = (await c.query('SELECT procurement.is_demo_org($1::uuid) OR procurement.is_demo_org($2::uuid) AS d', [f.buyerId, f.supplierId])).rows[0].d;
  f.excludeDemo = !party && String(req.query.include_demo || '') !== '1';
  return f;
}
admin.get('/procurement-reports/options', wrap(async (req, res) => {
  res.json(await adb(req, (c) => options(c, adminF(req))));
}));
admin.get('/procurement-reports/kpi', wrap(async (req, res) => {
  const f = adminF(req);
  res.json(await adb(req, async (c) => {
    await demoScope(c, req, f);
    return { ...(await RP.kpi(c, f)), filters: `${RP.filterText(f, await partyNames(c, f))}${f.excludeDemo ? '' : ' · รวมข้อมูลตัวอย่าง (DEMO)'}`, include_demo: !f.excludeDemo };
  }));
}));
admin.get('/procurement-reports/:key', wrap(async (req, res) => {
  const format = readFormat(req.query);
  const f = adminF(req);
  await adb(req, async (c) => {
    if (!RP.REPORTS[req.params.key]) throw new RP.ReportError(404, 'report_not_found', { allowed: RP.REPORT_KEYS });
    await demoScope(c, req, f);
    await logAccess(c, 'read', 'procurement.report', null);
    return send(res, c, req.params.key, f, format, `ทีมงาน AgroLink (ทุกองค์กร${f.excludeDemo ? ' · ไม่รวมข้อมูลตัวอย่าง' : ' · รวมข้อมูลตัวอย่าง DEMO'})`);
  });
}));

module.exports = router;
module.exports.admin = admin;
