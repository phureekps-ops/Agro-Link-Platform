/**
 * พนักงานประจำสาขาของร้านค้า (ตลาดหลายหมวด ช่วง 1 · grant_market_core_mk1.sql)
 *   market.manager  สินค้า ล็อต สต๊อก เสนอราคา และรับ/ตอบคำสั่งซื้อของสาขาที่ดูแล (เจ้าของร้านเป็นผู้อนุมัติราคา)
 *   market.stock    รับของเข้า ปรับยอด กักและปล่อยล็อต ส่งของและรับของกลับ
 *   market.qc       บันทึกผลตรวจคุณภาพและกักล็อต
 *   market.viewer   ดูอย่างเดียว
 *   gate()  ต่อหน้า /market-seller — แปลง token พนักงานเป็นองค์กรต้นสังกัด (requireAuth) และวาง req.marketBranches = สาขาที่เห็นได้
 *           บัญชีเจ้าของร้าน (token องค์กร) ผ่านไปตามเดิม = เห็นทุกสาขา
 * เปิดท้ายตู้: สต๊อกและ QC เช็กอิน เปิดตู้ นับ และหยุดขาย · ผู้จัดการประกาศ เลื่อนเวลา เปิดขายต่อ และปิดรอบ · เจ้าของร้านขยายเวลาและยกเลิกตู้
 * ส่งประจำและถัง: สต๊อกส่งของและนับถังคืน · ผู้จัดการรับแผน ตั้งช่วงเวลา วันหยุด และตอบเรื่องถัง · เจ้าของร้านตั้งชนิดถัง ยอดยกมา และเงินมัดจำ
 * ของหนักและขอราคา: สต๊อกส่งตามแผนเที่ยวและบันทึกใบชั่ง · ผู้จัดการแบ่งเที่ยว เรียกรถ เสนอราคา และขอค่าใช้จ่ายเพิ่ม · เจ้าของร้านตั้งค่าส่งเหมาเที่ยว
 * เครื่องใช้ไฟฟ้า: สต๊อกบันทึกเลขเครื่องและรับเครื่องคืน · สต๊อกและ QC ตรวจสภาพ · ผู้จัดการดูแลทีมช่าง งานช่าง และเคลม
 * เชื้อเพลิง: สต๊อกบันทึกการจ่าย · ผู้จัดการเสนอป้ายราคาและขอราคาใหม่ · เจ้าของร้านส่งเอกสารสิทธิ์ขาย
 * ผู้ช่วย AI: ทุกหน้าที่ถามได้ (เห็นข้อมูลเท่าสิทธิ์และสาขาของตน) · ผู้จัดการอนุมัติร่างได้ · เจ้าของร้านเป็นผู้ยินยอมให้ใช้
 * ขายหน้าโรงงานหรือหน้าแผง: สต๊อกขายตามราคาระบบ · ผู้จัดการแก้ราคา ยกเลิกรายการ และรับเงินที่ค้างได้ · ขายด่วนเปิดได้เฉพาะเจ้าของ
 * เฉพาะเจ้าของร้าน: สาขา ทีม อนุมัติราคา เปิดขายสินค้า นำเข้าไฟล์ ยืนยันเงิน บัญชีรับเงิน และค่าธรรมเนียม
 */
const jwt = require('jsonwebtoken');

const ROLES = ['market.manager', 'market.stock', 'market.qc', 'market.viewer'];
const ROLE_TH = { 'market.desk': 'พนักงานต้อนรับ', 'market.manager': 'ผู้จัดการสาขา', 'market.stock': 'พนักงานสต๊อก', 'market.qc': 'ผู้ตรวจคุณภาพ', 'market.viewer': 'ดูอย่างเดียว' };
const ASK = [['POST', /^\/ai\/ask$/], ['POST', /^\/ai\/threads\/[^/]+\/delete$/]];
const STOCK = [...ASK, ['POST', /^\/gate$/], ['POST', /^\/pick\/(back|orders\/[^/]+\/(scan|undo|short|refill))$/], ['POST', /^\/bins\/move$/], ['POST', /^\/lots\/receive$/], ['POST', /^\/arrivals(\/(draft|listen))?$/], ['POST', /^\/products\/[^/]+\/(media|clip)$/], ['POST', /^\/products\/[^/]+\/media\/[^/]+\/remove$/], ['POST', /^\/lots\/[^/]+\/(adjust|damage|hold|release|sell-until)$/], ['POST', /^\/orders\/[^/]+\/weigh$/], ['POST', /^\/price-check$/],
  ['POST', /^\/orders\/[^/]+\/(send|restock|self-drop)$/], ['POST', /^\/orders\/[^/]+\/deliveries\/[^/]+\/(arrive|close|takeback)$/],
  ['POST', /^\/rounds\/[^/]+\/sales\/[^/]+\/ready$/], ['POST', /^\/rounds\/[^/]+\/loads\/[^/]+\/depart$/],
  ['POST', /^\/tails\/[^/]+\/(arrive|open|temp|pause|returned)$/], ['POST', /^\/tails\/[^/]+\/lines\/[^/]+\/recount$/],
  ['POST', /^\/runs\/send$/], ['POST', /^\/orders\/[^/]+\/trips\/[^/]+\/send$/], ['POST', /^\/orders\/[^/]+\/deliveries\/[^/]+\/weigh$/], ['POST', /^\/tanks\/[^/]+\/back$/], ['POST', /^\/orders\/[^/]+\/units$/], ['POST', /^\/units\/[^/]+\/(got-back|inspect)$/]];
const QC = [...ASK, ['POST', /^\/units\/[^/]+\/inspect$/], ['POST', /^\/lots\/[^/]+\/qc$/], ['POST', /^\/tails\/[^/]+\/(arrive|open|temp|pause)$/], ['POST', /^\/tails\/[^/]+\/lines\/[^/]+\/recount$/]];
const RULES = {
  'market.viewer': [...ASK, ['POST', /^\/price-check$/]],
  'market.stock': STOCK,
  'market.qc': [...QC, ['POST', /^\/lots\/[^/]+\/hold$/], ['POST', /^\/price-check$/]],
  'market.manager': [...STOCK, ...QC, ['POST', /^\/ai\/actions\/[^/]+\/(approve|reject)$/], ['POST', /^\/lots\/[^/]+\/process$/], ['POST', /^\/techs(\/[^/]+\/link)?$/], ['PUT', /^\/techs\/[^/]+$/], ['POST', /^\/units\/[^/]+\/fix$/], ['POST', /^\/orders\/[^/]+\/jobs\/[^/]+\/(book|start|ask|photos|submit|stop|resume|close|cancel)$/], ['POST', /^\/orders\/[^/]+\/claims\/[^/]+\/(take|decide|swap|fixed|close)$/], ['POST', /^\/fuel\/prices$/], ['POST', /^\/orders\/[^/]+\/fuel-price$/], ['POST', /^\/tails$/], ['POST', /^\/plans\/[^/]+\/(accept|pause|resume|end)$/], ['POST', /^\/slots$/], ['PUT', /^\/slots\/[^/]+$/], ['POST', /^\/days-off$/], ['POST', /^\/orders\/[^/]+\/reslot$/], ['POST', /^\/orders\/[^/]+\/trips(\/suggest|\/[^/]+\/truck)?$/], ['POST', /^\/orders\/[^/]+\/extras(\/[^/]+\/withdraw)?$/], ['POST', /^\/rfqs\/[^/]+\/(bid|withdraw)$/], ['POST', /^\/tanks\/[^/]+\/claims$/], ['POST', /^\/tanks\/claims\/[^/]+\/answer$/], ['PUT', /^\/tails\/[^/]+$/], ['POST', /^\/tails\/[^/]+\/(publish|remove|eta|resume|close|offers|flash|groups|groups\/[^/]+\/close|sites|site)$/], ['POST', /^\/rounds$/], ['PUT', /^\/rounds\/[^/]+(\/loads\/[^/]+)?$/], ['POST', /^\/rounds\/[^/]+\/(close|reopen|cancel|sales|assign|suggest|loads)$/], ['POST', /^\/rounds\/[^/]+\/sales\/[^/]+\/remove$/], ['POST', /^\/rounds\/[^/]+\/loads\/[^/]+\/(remove|preview|call)$/], ['POST', /^\/products$/], ['PUT', /^\/products\/[^/]+$/], ['PUT', /^\/products\/[^/]+\/branches$/], ['POST', /^\/products\/[^/]+\/(photo|prices)$/], ['POST', /^\/prices\/[^/]+\/cancel$/],
    ['PUT', /^\/products\/[^/]+\/(food|pack)$/], ['POST', /^\/drafts(\/[^/]+\/cancel)?$/], ['POST', /^\/cash\/outs(\/[^/]+\/(decide|paid))?$/], ['POST', /^\/bins$/], ['PUT', /^\/bins\/[0-9a-f-]{36}$/], ['POST', /^\/runs\/truck\/(quote|book)$/], ['POST', /^\/gate\/[^/]+\/(void|paid)$/], ['POST', /^\/orders\/[^/]+\/(confirm|reject|changes|transport-job|queue)$/], ['POST', /^\/orders\/[^/]+\/truck-offer\/[^/]+\/(accept|decline|open)$/], ['POST', /^\/orders\/[^/]+\/changes\/[^/]+\/(accept|decline|withdraw|escalate)$/], ['POST', /^\/deals\/[^/]+$/]],
};
const OWNER_ONLY = [/^\/ai\/agree$/, /^\/fuel\/permits(\/|$)/, /^\/team(\/|$)/, /^\/import(\/|$)/, /^\/log$/, /^\/buyers$/, /^\/account$/, /^\/cash(\/(?!outs(\/|$)).*)?$/, /^\/fees(\/|$)/, /^\/ship-groups(\/|$)/, /^\/tails\/[^/]+\/(extend|cancel)$/, /^\/tank-types(\/|$)/, /^\/tanks\/(open|pays)(\/|$)/, /^\/tanks\/[^/]+\/(refund|got)$/, /^\/orders\/[^/]+\/tank-got$/, /^\/orders\/[^/]+\/payments(\/|$)/];

function allowed(role, method, path) {
  const p = path.replace(/\/+$/, '') || '/';
  if (!RULES[role] || OWNER_ONLY.some((re) => re.test(p))) return false;
  return method === 'GET' || RULES[role].some(([m, re]) => m === method && re.test(p));
}

/** allow = ตารางสิทธิ์ของพอร์ทัลนั้น (พอร์ทัลที่พักส่ง lib/stayStaff.js มาแทน) */
function gate(prefix = '/market-seller', allow = allowed) {
  return async (req, res, next) => {
    const [scheme, token] = (req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token) return next();
    let t; try { t = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
    if (!t || t.subjectType !== 'organization_member' || !t.subjectId || (t.typ && t.typ !== 'access')) return next();
    try {
      const { withSessionContext, logAccess } = require('../db/pool'); // eslint-disable-line global-require
      const m = await withSessionContext('organization_member', t.subjectId, async (c) => {
        const r = (await c.query(
          `SELECT m.member_id, m.org_id, m.full_name, m.status, sr.role_code, ARRAY(SELECT s.branch_id::text FROM market.branch_staff s WHERE s.member_id = m.member_id) AS branches
             FROM identity.organization_member m JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'market.%'
            WHERE m.member_id = $1`, [t.subjectId])).rows[0];
        if (r) await logAccess(c, 'read', 'identity.organization_member', r.member_id);
        return r;
      });
      if (!m) return res.status(403).json({ error: 'staff_role_not_allowed' });
      if (m.status !== 'Active') return res.status(403).json({ error: 'staff_member_inactive' });
      if (!allow(m.role_code, req.method, req.originalUrl.split('?')[0].slice(prefix.length))) return res.status(403).json({ error: 'staff_permission_denied', role_code: m.role_code });
      req.resolvedStaff = { memberId: m.member_id, orgId: m.org_id, roleCode: m.role_code, name: m.full_name };
      req.marketBranches = m.branches;
      return next();
    } catch (err) { return next(err); }
  };
}
module.exports = { ROLES, ROLE_TH, allowed, gate };
