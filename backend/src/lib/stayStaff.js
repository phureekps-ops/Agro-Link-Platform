/**
 * สิทธิ์พนักงานในพอร์ทัลที่พักและรถเช่า (ช่วง 8–9) · ใช้กับ lib/marketStaff.js gate('/stay-host', allowed)
 *   market.manager  ห้อง ราคา ปฏิทิน การจอง การเงิน และเรื่องร้องเรียนของที่พักที่ดูแล
 *   market.desk     พนักงานต้อนรับ: ดูการจอง เช็กอิน เช็กเอาต์ รับเงินสด ปิดห้อง และเสนอหักเงินประกัน · รถเช่า: ส่งมอบ รับคืน เปลี่ยนคัน และตรวจรถหลังคืน
 *   market.viewer   ดูอย่างเดียว
 * เฉพาะเจ้าของ: ข้อมูลที่พักและจุดรับรถ รุ่นรถและราคาเช่า เอกสาร ทีม บัญชีรับเงิน และค่าธรรมเนียม · ไม่มีบทบาทใดอนุมัติหักเงินประกันได้ (ผู้จองหรือทีมงานเท่านั้น)
 */
const ROLES = ['market.manager', 'market.desk', 'market.viewer'];
const DESK = [['POST', /^\/bookings\/[^/]+\/(begin|finish|finish\/plan|no-show|payments|cases|cars)$/], ['PUT', /^\/calendar$/], ['POST', /^\/cars\/[^/]+\/ready$/]];
const RULES = {
  'market.viewer': [],
  'market.desk': DESK,
  'market.manager': [...DESK, ['POST', /^\/rooms$/], ['PUT', /^\/rooms\/[^/]+$/], ['POST', /^\/rooms\/[^/]+\/photo$/], ['POST', /^\/cars$/], ['PUT', /^\/cars\/[^/]+$/], ['POST', /^\/cars\/[^/]+\/repairs(\/[^/]+\/cancel)?$/], ['POST', /^\/bookings\/[^/]+\/(approve|cancel|changes|changes\/plan)$/],
    ['POST', /^\/bookings\/[^/]+\/changes\/[^/]+\/(accept|decline|withdraw)$/], ['POST', /^\/bookings\/[^/]+\/payments\/[^/]+\/(confirm|reject)$/], ['POST', /^\/bookings\/[^/]+\/cases\/[^/]+\/(accept|decline|withdraw|escalate)$/]],
};
const OWNER_ONLY = [/^\/team(\/|$)/, /^\/account$/, /^\/fees(\/|$)/, /^\/log$/];
function allowed(role, method, path) {
  const p = path.replace(/\/+$/, '') || '/'; if (!RULES[role] || OWNER_ONLY.some((re) => re.test(p))) return false;
  return method === 'GET' || RULES[role].some(([m, re]) => m === method && re.test(p));
}
module.exports = { ROLES, allowed };
