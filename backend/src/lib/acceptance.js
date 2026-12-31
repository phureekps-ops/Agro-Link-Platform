/**
 * รายการตรวจรับ 15 ข้อตามเอกสาร National Membership (ช่วง 8 · security.acceptance)
 *   แต่ละข้อมีตัวเลขจากระบบจริงประกอบ (evidence) · ผ่านหรือไม่ผ่านต้องให้คนตรวจและลงชื่อ ระบบไม่ตัดสินแทน
 */
const M = require('./nationalMember');
const PV = require('./provincial');

const n = (sql) => `(${sql})::int`;
/** [ข้อความ, วิธีตรวจ, หน่วยของหลักฐาน, SQL ที่คืนจำนวน] */
const ITEMS = [
  ['สมัครจากเว็บไซต์หลักและเว็บไซต์จังหวัดได้สำเร็จ', 'สมัครจริงด้วยเบอร์ทดสอบจากหน้าแรก 1 ครั้ง และจากหน้าทำเนียบจังหวัด 1 ครั้ง', (r) => `เว็บไซต์หลัก ${r.a} ราย · เว็บไซต์จังหวัด ${r.b} ราย`, `SELECT ${n(`SELECT count(*) FROM membership.registration WHERE channel = 'main_web'`)} AS a, ${n(`SELECT count(*) FROM membership.registration WHERE channel = 'provincial_web'`)} AS b`],
  ['ทั้งสองช่องทางใช้ฐานข้อมูลสมาชิกเดียวกัน', 'เปิดเมนูสมาชิกทั้งประเทศ แล้วค้นหาทั้งสองรายจากข้อ 1', (r) => `สมาชิกที่ใช้งาน ${r.a} ราย · เลขซ้ำ ${r.b}`, `SELECT ${n(`SELECT count(*) FROM membership.member WHERE status = 'active'`)} AS a, ${n(`SELECT count(*) - count(DISTINCT member_code) FROM membership.member`)} AS b`],
  ['ระบบตรวจสอบบัญชีซ้ำได้', 'สมัครซ้ำด้วยเบอร์เดิม ต้องถูกพาไปเข้าสู่ระบบบัญชีเดิม', (r) => `บัญชีที่มีเลขสมาชิกมากกว่าหนึ่งเลข ${r.a} บัญชี (ต้องเป็น 0)`, `SELECT ${n(`SELECT count(*) FROM (SELECT 1 FROM membership.member_account WHERE relation = 'self' AND ended_at IS NULL GROUP BY subject_type, subject_id HAVING count(*) > 1) x`)} AS a`],
  ['สมาชิกเพิ่มบทบาทได้โดยไม่สร้างบัญชีใหม่', 'เข้าหน้าสมาชิกของเกษตรกรทดสอบ เปิดบริการเพิ่ม แล้วดูว่าเลขสมาชิกเดิม', (r) => `สมาชิกที่มีมากกว่าหนึ่งบัญชีใต้เลขเดียว ${r.a} ราย · เลือกหลายธุรกิจ ${r.b} ราย`, `SELECT ${n(`SELECT count(*) FROM (SELECT member_id FROM membership.member_account WHERE ended_at IS NULL GROUP BY 1 HAVING count(*) > 1) x`)} AS a, ${n(`SELECT count(*) FROM (SELECT member_id FROM membership.member_business WHERE removed_at IS NULL GROUP BY 1 HAVING count(*) > 1) x`)} AS b`],
  ['จังหวัดได้รับการกำหนดอย่างถูกต้อง', 'สมัครจากหน้าของจังหวัดหนึ่ง แล้วดูจังหวัดในข้อมูลสมาชิก', (r) => `สมาชิกที่ยังไม่มีจังหวัด ${r.a} ราย`, `SELECT ${n(`SELECT count(*) FROM membership.member WHERE status = 'active' AND region_code IS NULL`)} AS a`],
  ['CEO จังหวัดได้รับแจ้งเตือนเมื่อมีสมาชิกใหม่', 'สมัครสมาชิกทดสอบในจังหวัดที่มี CEO แล้วดูตัวเลขที่แท็บสมาชิกใหม่และอีเมลของ CEO จังหวัด', (r) => `อีเมลแจ้ง CEO จังหวัดที่ส่งแล้ว ${r.a} หน่วยงาน`, `SELECT ${n(`SELECT count(*) FROM membership.office_notice WHERE office <> 'hq' AND last_sent_at IS NOT NULL`)} AS a`],
  ['จังหวัดที่ไม่มี CEO ส่งสมาชิกให้สำนักงานใหญ่ดูแล', 'สมัครสมาชิกทดสอบในจังหวัดที่ไม่มี CEO แล้วเปิดเมนูติดตามสมาชิกใหม่', (r) => `สมาชิกใหม่ในจังหวัดที่ไม่มี CEO ${r.a} ราย`, `SELECT ${n(`SELECT count(*) FROM membership.member m WHERE m.status = 'active' AND m.source <> 'legacy' AND NOT EXISTS (SELECT 1 FROM provincial.territory t JOIN registry.province p ON p.province_code = t.province_code WHERE p.iso_code = m.region_code AND t.status IN ('pilot', 'active'))`)} AS a`],
  ['หน้าสาธารณะไม่เปิดเผยข้อมูลส่วนบุคคล', 'เปิดหน้าทำเนียบจังหวัดโดยไม่เข้าสู่ระบบ ต้องไม่เห็นชื่อหรือเบอร์ของบุคคล', (r) => `องค์กรที่ยินยอมแสดงชื่อ ${r.a} ราย (นอกนั้นไม่แสดง)`, `SELECT ${n(`SELECT count(*) FROM provincial.listing_consent WHERE consented`)} AS a`],
  ['CEO จังหวัดไม่สามารถเข้าถึงข้อมูลจังหวัดอื่นโดยไม่ได้รับอนุญาต', 'เข้าพอร์ทัล CEO จังหวัด แล้วเปลี่ยนชื่อจังหวัดในที่อยู่เว็บเป็นจังหวัดอื่น ต้องขึ้นว่าไม่พบ', (r) => `CEO จังหวัดที่มีเขตใช้งาน ${r.a} ราย`, `SELECT ${n(`SELECT count(DISTINCT agent_org_id) FROM provincial.territory WHERE status IN ('pilot', 'active')`)} AS a`],
  ['สมาชิกทำธุรกรรมข้ามจังหวัดได้', 'ดูกราฟ "ในจังหวัดและข้ามจังหวัด" ในเมนูสมาชิกและธุรกรรม', (r) => `คำสั่งซื้อในตลาดที่ผู้ซื้อและผู้ขายอยู่คนละจังหวัด ${r.a} รายการ`, `SELECT ${n(`SELECT count(*) FROM marketplace.product_order x JOIN identity.organization s ON s.org_id = x.org_id LEFT JOIN identity.farmer f ON f.farmer_id = x.farmer_id LEFT JOIN identity.organization b ON b.org_id = x.buyer_org_id WHERE x.status = 'fulfilled' AND s.region_code <> COALESCE(f.region_code, b.region_code)`)} AS a`],
  ['ระบบติดตามการอบรมและธุรกรรมครั้งแรกได้', 'จัดรอบอบรมทดสอบ เช็กชื่อด้วย QR แล้วดูสถานะของผู้เข้าอบรม', (r) => `รอบอบรม ${r.a} รอบ · เข้าอบรมแล้ว ${r.b} คน`, `SELECT ${n(`SELECT count(*) FROM membership.training WHERE cancelled_at IS NULL`)} AS a, ${n(`SELECT count(*) FROM membership.training_entry WHERE attended_at IS NOT NULL`)} AS b`],
  ['Referral Link และ QR Code ทำงานได้', 'สร้างลิงก์ สแกน QR ด้วยโทรศัพท์ แล้วสมัคร ดูว่านับให้ลิงก์นั้น', (r) => `ลิงก์ที่เปิดใช้ ${r.a} ลิงก์ · สมาชิกจากลิงก์ ${r.b} ราย`, `SELECT ${n('SELECT count(*) FROM provincial.invite WHERE active')} AS a, ${n('SELECT count(*) FROM membership.v_invitee')} AS b`],
  ['ระบบส่วนแบ่งรายได้ไม่บันทึกซ้ำ', 'กดออกใบแจ้งยอดเดือนเดิมสองครั้ง ยอดต้องเท่าเดิม', (r) => `ค่าธรรมเนียมที่เข้าใบซ้ำฝั่งเดิม ${r.a} รายการ (ต้องเป็น 0)`, `SELECT ${n(`SELECT count(*) FROM (SELECT 1 FROM provincial.statement_line WHERE kind = 'share' AND NOT voided GROUP BY revenue_type, source_id, side HAVING count(*) > 1) x`)} AS a`],
  ['สมาชิกเดิมยังเข้าสู่ระบบได้ตามปกติ', 'เข้าระบบด้วยบัญชีเดิมอย่างละ 1 บัญชี: เกษตรกร สหกรณ์ และผู้ซื้อ', (r) => `บัญชีเดิมที่ยังไม่มีเลขสมาชิก ${r.a} บัญชี (ต้องเป็น 0)`, `SELECT ${n(`SELECT count(*) FROM (SELECT 'farmer' AS t, farmer_id AS i FROM identity.farmer UNION ALL SELECT 'organization', org_id FROM identity.organization) x WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = x.t AND a.subject_id = x.i AND a.relation = 'self' AND (a.ended_at IS NULL OR a.ended_by = 'account_delete'))`)} AS a`],
  ['ทดสอบการสำรองและกู้คืนฐานข้อมูลสำเร็จ', 'ทำตามขั้นตอนในหัวข้อซ้อมกู้คืน แล้วบันทึกผล', (r) => (r.a ? `ซ้อมผ่านแล้ว ${r.a} ครั้ง` : 'ยังไม่มีบันทึกการซ้อมที่ผ่าน'), `SELECT ${n('SELECT count(*) FROM security.restore_drill WHERE passed')} AS a`],
];

async function list(c) {
  const last = new Map((await c.query('SELECT DISTINCT ON (item_no) item_no, passed, note, actor_name, created_at FROM security.acceptance ORDER BY item_no, entry_id DESC')).rows.map((r) => [r.item_no, r]));
  const items = [];
  for (let i = 0; i < ITEMS.length; i += 1) {
    const [title, how, say, sql] = ITEMS[i];
    items.push({ no: i + 1, title, how, evidence: say((await c.query(sql)).rows[0]), result: last.get(i + 1) || null }); // eslint-disable-line no-await-in-loop
  }
  return { items, passed: items.filter((x) => x.result && x.result.passed).length, total: ITEMS.length };
}
async function sign(c, me, no, b) {
  const k = Number(no); if (!Number.isInteger(k) || k < 1 || k > ITEMS.length) M.fail(404, 'item_not_found');
  if (typeof b.passed !== 'boolean') M.fail(400, 'invalid_input', { field: 'passed' });
  const note = PV.str(b.note); if (note.length < 3 || note.length > 500) M.fail(400, 'invalid_input', { field: 'note' });
  if (k === 15 && b.passed && !(await c.query('SELECT 1 FROM security.restore_drill WHERE passed LIMIT 1')).rowCount) M.fail(409, 'drill_required');
  await c.query('INSERT INTO security.acceptance (item_no, passed, note, actor, actor_name) VALUES ($1, $2, $3, $4, $5)', [k, b.passed, note, me.actor, me.name]);
  return { ok: true };
}
module.exports = { ITEMS, list, sign };
