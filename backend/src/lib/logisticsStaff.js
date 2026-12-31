/**
 * พนักงานของบริษัทขนส่ง/เจ้าของคิว (ระบบขนส่งรวม ช่วง 2 — db/grant_logistics_queue_lg2.sql)
 *   logistics.dispatcher (ผู้รับงานและจัดรถ) · logistics.fleet (ผู้จัดการรถ) · logistics.queue (ผู้ดูแลคิว) · logistics.viewer (ดูอย่างเดียว)
 *
 *   gate(prefix)   ต่อหน้าเส้นทางของระบบขนส่ง — มีผลเฉพาะ token พนักงานที่มีบทบาท logistics.* : ตรวจสถานะ + เส้นทางที่บทบาททำได้
 *                  แล้ววาง req.resolvedStaff ให้ requireAuth แปลงเป็นองค์กรต้นสังกัด · token อื่นผ่านไปตามเดิม
 *   allowed(role, method, path)   ฟังก์ชันล้วน — path เต็ม เช่น /logistics/vehicles · ไม่อยู่ในรายการ = ทำไม่ได้
 * งานที่ทำได้เฉพาะบัญชีองค์กร: เสนอราคาในประกาศงานและงานเปิดเสนอราคา · ราคาตั้งต้นของคิว · การเงินและค่าธรรมเนียม · ค่าสมาชิก · จัดการทีม · เปิด/ปิดถาวรคิวและเส้นทาง
 */
const jwt = require('jsonwebtoken');

const ROLES = ['logistics.dispatcher', 'logistics.fleet', 'logistics.queue', 'logistics.hub', 'logistics.finance', 'logistics.viewer'];
const ROLE_TH = { 'logistics.dispatcher': 'ผู้รับงานและจัดรถ', 'logistics.fleet': 'ผู้จัดการรถ', 'logistics.queue': 'ผู้ดูแลคิว', 'logistics.hub': 'เจ้าหน้าที่ศูนย์รับส่งสินค้า', 'logistics.finance': 'การเงิน', 'logistics.viewer': 'ดูอย่างเดียว' };

const COMMON = [['GET', /^\/logistics\/(whoami|dashboard)$/]];
const FLEET_READ = [
  ['GET', /^\/logistics\/(vehicles|drivers|service-area|shipments|shipments\/[^/]+|empty-legs|empty-legs\/mine)$/],
  ['GET', /^\/logistics\/shipments\/[^/]+\/tracking$/],
  ['GET', /^\/logistics\/fleet\/.+$/], ['GET', /^\/logistics\/(queues|routes)(\/.*)?$/],
  ['GET', /^\/transport-network\/carrier\/(jobs|offers)$/], ['GET', /^\/transport-network\/(work\/[^/]+\/[^/]+|compensation-rules)$/], ['GET', /^\/logistics\/(performance|driver-links)$/], ['GET', /^\/procurement\/transport\/bookings$/],
];
const RIG_READ = [['GET', /^\/transport-network\/(equipment|returns|borders|border-permits|border-jobs)(\/.*)?$/]];   // ช่วง 7–8
const FIN_READ = [['GET', /^\/transport-finance\/(settlements(\/[^/]+)?|jobs\/[^/]+|pending|contracts|shares|reports|reports\.xlsx)$/], ['GET', /^\/transport-network\/carrier\/(jobs|fees)$/]];   // ช่วง 9
const HUB_READ = [['GET', /^\/hub\/.+$/]];
// คำขอราคาจากผู้ซื้อ (FA-): ผู้ดูแลคิวและผู้รับงานและจัดรถ เสนอ ต่อรอง ถอนตัว และตอบเรื่องเลื่อนเวลาแทนบริษัทได้ — PUT tariffs (ราคาตั้งต้น) ไม่อยู่ในนี้
const QUOTE = [['GET', /^\/queue-owner\/freight-asks(\/(todo|tariffs|[^/]+\/trucks))?$/], ['POST', /^\/queue-owner\/freight-asks\/[^/]+\/(offer|withdraw|move)$/]];
const QUEUE_READ = [['GET', /^\/(queue-owner|route-owner)(\/.*)?$/]];
const RULES = {
  'logistics.viewer': [...COMMON, ...FLEET_READ, ...QUEUE_READ, ...HUB_READ, ...RIG_READ],
  // ช่วง 6: รับเข้า ตรวจนับ จัดเก็บ และเรียกรถออก — เปิด/ปิดศูนย์ถาวรทำได้เฉพาะบัญชีองค์กร
  'logistics.hub': [
    ...COMMON, ...HUB_READ, ['GET', /^\/transport-network\/(jobs\/mine|hubs|pricing-options|work\/[^/]+\/[^/]+)$/],
    ['PUT', /^\/hub\/(hubs|lots)\/[^/]+$/], ['POST', /^\/hub\/hubs\/[^/]+\/(pause|resume|receipts|dispatch|dispatch\/preview)$/],
    ['POST', /^\/hub\/lots\/[^/]+\/(check|adjust|collect)$/], ['POST', /^\/hub\/stops\/[^/]+\/receive$/],
    // ช่วง 7: ช่องจอด รับฝาก/ปล่อยหางและตู้
    ['PUT', /^\/hub\/slots\/[^/]+$/], ['POST', /^\/hub\/(hubs\/[^/]+\/(slots|release)|slots\/[^/]+\/reserve|transfers\/[^/]+\/(confirm|refuse)|custody\/[^/]+\/emptied)$/],
  ],
  // ช่วง 9: ดูยอด ยืนยันรับเงิน ขอค่าใช้จ่ายเพิ่ม แจ้งโอนค่าธรรมเนียม — ยอมรับเคลมและสัญญาราคาทำได้เฉพาะบัญชีองค์กร
  'logistics.finance': [
    ...COMMON, ...FIN_READ, ['GET', /^\/transport-network\/work\/[^/]+\/[^/]+$/], ['POST', /^\/transport-finance\/(settlements\/[^/]+\/(payments|received)|payments\/[^/]+\/(confirm|reject)|jobs\/[^/]+\/extras|extras\/[^/]+\/decision)$/],
    ['POST', /^\/transport-network\/(carrier\/fees\/report|carrier\/jobs\/[^/]+\/payment-received)$/], ['POST', /^\/storage\/upload$/],
  ],
  'logistics.fleet': [
    ...COMMON, ...FLEET_READ, ...RIG_READ,
    ['POST', /^\/transport-network\/(equipment(\/[^/]+\/status)?|carrier\/jobs\/[^/]+\/rig|returns\/[^/]+\/(ready|close)|border-permits(\/[^/]+\/withdraw)?)$/], ['GET', /^\/logistics\/backhaul\/options$/], ['POST', /^\/logistics\/backhaul\/search$/], ['PUT', /^\/transport-network\/equipment\/[^/]+$/],
    ['POST', /^\/logistics\/(vehicles|drivers)(\/[^/]+\/status)?$/], ['PUT', /^\/logistics\/(vehicles|drivers)\/[^/]+$/],
    ['POST', /^\/logistics\/fleet\/.+$/], ['POST', /^\/logistics\/(queues|routes)\/.+$/],
    ['POST', /^\/logistics\/shipments\/[^/]+\/(dispatch|pod|exceptions)$/], ['POST', /^\/logistics\/empty-legs(\/[^/]+\/status)?$/],
    ['POST', /^\/transport-network\/carrier\/jobs\/[^/]+\/(assign|status|driver-link|stops\/[^/]+\/status)$/],
    // ช่วง 5: แจ้งเหตุขัดข้อง และออก/ยกเลิกลิงก์คนขับ
    ['POST', /^\/transport-network\/work\/[^/]+\/[^/]+\/incidents$/], ['POST', /^\/logistics\/drivers\/[^/]+\/work-link(\/revoke)?$/],
    ['POST', /^\/procurement\/(transport\/bookings\/[^/]+\/trips|shipment-trips\/[^/]+\/status|shipment-stops\/[^/]+\/status)$/],
    ['POST', /^\/storage\/upload$/],
  ],
  'logistics.queue': [
    ...COMMON, ...QUEUE_READ, ...QUOTE,
    ['POST', /^\/queue-owner\/(bills(\/[^/]+\/(confirm|cancel|money|deliver|fail|resolve|again|back|link|revoke))?|bill-trips(\/[^/]+\/(add|remove|depart|cancel|driver-link))?)$/], ['PUT', /^\/queue-owner\/bills\/[^/]+$/],   // ใบส่งของของคิว · รายงานดูได้เฉพาะบัญชีเจ้าของคิว
    ['POST', /^\/queue-owner\/ships\/[^/]+\/(quote|decline)$/],   // เสนอค่าส่งรวมหลายร้าน
    ['POST', /^\/queue-owner\/slips\/[^/]+\/refuse$/],   // ใบแปะกล่องที่ผู้ขายทำเอง
    ['POST', /^\/queue-owner\/returns(\/(docs|[^/]+\/(take|withdraw|close|clean|clean-ok|clean-again|check)))?$/],   // เที่ยวกลับ · เงื่อนไขกำหนดโดยส่วนกลาง
    ['POST', /^\/queue-owner\/parcels\/(load|[^/]+\/(receive|refuse|arrive|back|money))$/],   // ฝากส่งรายกล่อง · ราคาตั้งได้เฉพาะบัญชีเจ้าของคิว
    ['PUT', /^\/queue-owner\/queues\/[^/]+$/], ['POST', /^\/queue-owner\/queues\/[^/]+\/(pause|resume)$/],
    ['POST', /^\/queue-owner\/members\/[^/]+\/decision$/], ['POST', /^\/queue-owner\/offers\/[^/]+\/accept$/], ['PUT', /^\/queue-owner\/members\/[^/]+$/],
    // เส้นทางประจำ (ช่วง 3): ทุกอย่างยกเว้นเปิดเส้นทางใหม่และปิดถาวร
    ['PUT', /^\/route-owner\/(routes|trucks|rounds)\/[^/]+$/], ['POST', /^\/route-owner\/routes\/[^/]+\/(pause|resume|schedules|rounds|request-upcoming)$/],
    ['POST', /^\/route-owner\/schedules\/[^/]+\/end$/], ['POST', /^\/route-owner\/rounds\/[^/]+\/(cancel|request)$/], ['POST', /^\/route-owner\/trucks\/[^/]+\/decision$/],
    ['POST', /^\/route-owner\/reservations\/[^/]+\/(confirm|cancel)$/],
  ],
};

// ผู้รับงานและจัดรถ (ช่วง 4) = ผู้จัดการรถ + ตอบข้อเสนอ + กดรับงานราคาระบบ + เสนอราคาตามคำขอของผู้ซื้อแทนบริษัท
RULES['logistics.dispatcher'] = [...RULES['logistics.fleet'], ...QUOTE, ['POST', /^\/transport-network\/carrier\/(offers\/[^/]+\/(accept|decline)|jobs\/[^/]+\/(accept|backup))$/],
  ['GET', /^\/logistics\/return-offers$/], ['POST', /^\/logistics\/return-offers\/[^/]+\/(accept|decline)$/],   // คิวเสนองานเที่ยวกลับ
  ['POST', /^\/logistics\/backhaul\/accept$/], ['GET', /^\/transport-finance\/jobs\/[^/]+$/], ['POST', /^\/transport-finance\/jobs\/[^/]+\/extras$/],
  ['POST', /^\/transport-network\/(jobs\/[^/]+\/backup\/quote|backups\/[^/]+\/cancel)$/]];

function allowed(role, method, path) {
  const p = path.replace(/\/+$/, '') || '/';
  return (RULES[role] || []).some(([m, re]) => m === method && re.test(p));
}

function gate() {
  return async (req, res, next) => {
    if (req.resolvedStaff || req.method === 'OPTIONS') return next();
    const [scheme, token] = (req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token) return next();
    let payload;
    try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
    if (!payload || payload.subjectType !== 'organization_member' || !payload.subjectId || (payload.typ && payload.typ !== 'access')) return next();
    try {
      // eslint-disable-next-line global-require
      const { withSessionContext, logAccess } = require('../db/pool');
      const m = await withSessionContext('organization_member', payload.subjectId, async (c) => {
        const row = (await c.query(
          `SELECT m.member_id, m.org_id, m.full_name, m.status, sr.role_code FROM identity.organization_member m
             JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'logistics.%'
            WHERE m.member_id = $1`, [payload.subjectId],
        )).rows[0];
        if (row) await logAccess(c, 'read', 'identity.organization_member', row.member_id);
        return row;
      });
      if (!m) return next(); // พนักงานของโมดูลอื่น — พฤติกรรมเดิม
      if (m.status !== 'Active') return res.status(403).json({ error: 'staff_member_inactive' });
      if (!allowed(m.role_code, req.method, req.originalUrl.split('?')[0])) return res.status(403).json({ error: 'staff_permission_denied', role_code: m.role_code });
      req.resolvedStaff = { memberId: m.member_id, orgId: m.org_id, roleCode: m.role_code, name: m.full_name };
      return next();
    } catch (err) { return next(err); }
  };
}

/** ผู้ทำรายการในประวัติ: กุญแจ API · พนักงานรายคน · หรือบัญชีองค์กร */
const actor = (req) => (req.apiCall && req.apiCall.keyId ? `api:${req.apiCall.keyId}` : req.actingStaff ? `staff:${req.actingStaff.memberId}` : `org:${req.subject.subjectId}`);

module.exports = { ROLES, ROLE_TH, allowed, gate, actor };
