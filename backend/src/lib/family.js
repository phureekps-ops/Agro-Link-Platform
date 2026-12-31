/**
 * ครัวเรือนซื้ออาหารด้วยเบอร์โทร และสั่งให้คนในครอบครัว (AgroLink Longevity ช่วง 1 · db/grant_longevity_family_lv1.sql)
 *   สมาชิกที่ยืนยันแค่เบอร์ (buyer.type = 'member')  ซื้อได้เฉพาะกลุ่มหมวดและวงเงินที่ส่วนกลางตั้ง และเฉพาะร้านในตลาดประจำอำเภอที่ CEO เปิดขาย (provincial.district_market)
 *   ผู้รับ (family.recipient)  เจ้าของ = บัญชีผู้ซื้อ · สั่งได้เมื่อผู้รับยินยอมเอง: บอกรหัสจาก SMS กับผู้สั่ง หรือกดในลิงก์ · ผู้รับหยุดเองได้ทุกเมื่อจากลิงก์เดิม
 *   งบต่อเดือน  นับคำสั่งซื้อของเดือนนี้ที่ไม่ถูกยกเลิก รวมค่าส่ง · เกินงบ = ผู้ซื้อต้องยืนยันเอง (budget_ok) รอบประจำรอเหมือนราคาเกินเพดาน
 *   ส่วนแบ่งฝั่งผู้ซื้อ = จังหวัดของผู้รับ (market.sale.buyer_region · buyer_territory_id อ่านโดย lib/provincialShare.js)
 * อาหารที่แพ้หรือไม่กิน (family.diet · db/grant_longevity_food_lv2.sql)  เก็บเมื่อผู้รับยินยอมด้วยรหัสอีกชุดหรือกดเองในลิงก์ · ใช้เตือนผู้สั่งเท่านั้น ร้านและ CEO ไม่เห็น · ไม่เก็บชื่อโรค
 * AgroLink ไม่ถือเงิน ผู้ซื้อจ่ายตรงให้ร้านทีละคำสั่งซื้อ
 */
const crypto = require('crypto');
const A = require('./authn');
const Areas = require('./pickupAreas');
const M = require('./marketCore');
const FI = require('./foodInfo');
const RD = require('./roadDistance');
const WN = require('./workNotify');
const sms = require('./sms');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M;
const CODE_MIN = 30; const TRIES = 5; const DAY_MAX = 3; const MAX = 20;
const LIVE = `status NOT IN ('rejected', 'cancelled', 'expired')`;
const MONTH = `date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok'`;
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const keyOf = (phone) => A.hmacHex('family-phone', phone);
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

let there = false; let net = false; let dietThere = false;
async function ready(c) { if (!there) there = (await c.query(`SELECT to_regclass('family.recipient') IS NOT NULL AS ok`)).rows[0].ok; return there; }
async function dietReady(c) { if (!dietThere) dietThere = (await c.query(`SELECT to_regclass('family.diet') IS NOT NULL AS ok`)).rows[0].ok; return dietThere; }
async function setting(c) { return (await ready(c)) ? (await c.query('SELECT open, order_max::float8 AS order_max, month_max::float8 AS month_max, groups, sms_recipient FROM family.setting WHERE id = 1')).rows[0] : null; }
/** ใช้หน้าดูแลคนที่บ้านได้ไหม */
async function need(c) { const s = await setting(c); if (!s) fail(503, 'not_ready'); if (!s.open) fail(403, 'family_closed'); return s; }

// ---------------------------------------------------------------- ผู้ซื้อที่ยืนยันแค่เบอร์
/** any = ใช้ได้แม้ยังไม่เปิดซื้อของเข้าบ้าน (ร้านประจำ lib/myShop.js ไม่มีคำสั่งซื้อ) */
async function memberBuyer(c, id, any = false) {
  const s = any ? await setting(c) : await need(c); const m = (await c.query(`SELECT m.display_name AS name FROM membership.member m WHERE m.member_id = $1 AND m.status = 'active' AND m.member_type = 'individual' AND EXISTS (SELECT 1 FROM authn.login_identity i WHERE i.subject_type = 'member' AND i.subject_id = m.member_id AND i.kind = 'phone' AND i.revoked_at IS NULL)`, [id])).rows[0];
  if (!m) fail(403, 'phone_required'); return { type: 'member', id, name: m.name, home: s };
}
/** ร้านของสาขา b อยู่ในตลาดประจำอำเภอที่เปิดขาย และ CEO อนุมัติแล้ว */
const NET = `EXISTS (SELECT 1 FROM provincial.district_participant x JOIN provincial.district_market n ON n.id = x.market_id JOIN provincial.territory t ON t.territory_id = n.territory_id AND t.agent_org_id = n.owner_id AND t.status IN ('pilot', 'active') WHERE x.kind = 'shop' AND x.state = 'approved' AND n.state = 'live' AND x.resource = b.branch_id AND x.org_id = b.org_id)`;
async function netReady(c) { if (!net) net = (await c.query(`SELECT to_regclass('provincial.district_participant') IS NOT NULL AS ok`)).rows[0].ok; return net; }
/** เงื่อนไข SQL ของสินค้าที่ผู้ซื้อเห็น (p b k) · องค์กรและเกษตรกรเห็นเหมือนเดิม */
async function shown(c, buyer) {
  if (buyer.type !== 'member') return 'true'; if (!(await netReady(c))) return 'false';
  return `k.group_code IN (${buyer.home.groups.map((g) => `'${g.replace(/[^a-z_]/g, '')}'`).join(', ')}) AND p.tank_type_id IS NULL AND p.fuel_type IS NULL AND ${NET}`;
}
async function mayBuy(c, buyer, product, branch) {
  return buyer.type !== 'member' || (await c.query(`SELECT 1 FROM market.product p JOIN market.category k ON k.category_code = p.category_code JOIN market.branch b ON b.branch_id = $2 WHERE p.product_id = $1 AND ${await shown(c, buyer)}`, [product, branch])).rowCount > 0;
}

// ---------------------------------------------------------------- ผู้รับ
const COLS = `recipient_id, name, relation, phone, address, province_code, district_code, lat, lng, note, leave_ok, month_budget::float8 AS month_budget, status, token, code_until, answered_at, answered_how, created_at`;
const own = async (c, buyer, id, lock = '') => (isUuid(id) ? (await c.query(`SELECT * FROM family.recipient WHERE recipient_id = $1 AND owner_type = $2 AND owner_id = $3 AND status <> 'removed' ${lock}`, [str(id), buyer.type, buyer.id])).rows[0] : null) || fail(404, 'recipient_not_found');
const log = (c, id, kind, actor, detail = {}) => c.query('INSERT INTO family.event (recipient_id, kind, detail, actor) VALUES ($1, $2, $3, $4)', [id, kind, detail, actor]);
const actorOf = (b) => `buyer:${b.type}:${b.id}`;
/** ยอดเดือนนี้: คำสั่งซื้อที่ยังไม่ถูกยกเลิก หลังหักของที่คืนหรือไม่ส่ง รวมค่าส่ง */
const spentOf = async (c, where, args) => (await c.query(`SELECT COALESCE(sum(m.total), 0)::float8 AS n FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE ${where} AND s.${LIVE} AND s.created_at >= ${MONTH}`, args)).rows[0].n;
const spent = (c, id) => spentOf(c, 's.recipient_id = $1', [id]);
const districtName = (r) => { const n = (Areas.districts[r.province_code] || {})[r.district_code] || ''; return n && r.province_code !== 'TH-10' && !/^(อ\.|อำเภอ)/.test(n) ? `อ.${n}` : n; };
const placeName = (r) => `${districtName(r)} ${TH_PROVINCE_NAME[r.province_code] || ''}`.trim();
async function card(c, r) {
  const used = await spent(c, r.recipient_id); const food = await dietRow(c, r.recipient_id);
  return { recipient_id: r.recipient_id, name: r.name, relation: r.relation, phone: r.phone.replace(/^\+66/, '0'), address: r.address, province_code: r.province_code, district_code: r.district_code, area: placeName(r), lat: r.lat, lng: r.lng, note: r.note, leave_ok: r.leave_ok, status: r.status, answered_at: r.answered_at,
    month_budget: r.month_budget === null ? null : Number(r.month_budget), used, left: r.month_budget === null ? null : r2(Number(r.month_budget) - used), code_sent: r.status === 'waiting' && Boolean(r.code_until && r.code_until > new Date()), diet: food && { tags: food.tags, names: FI.names(food.tags), agreed_at: food.agreed_at }, self: r.answered_how === 'self' };
}
function readRecipient(b) {
  const phone = A.normalizePhone(b.phone); if (!phone || !/^\+66[2-9]\d{7,8}$/.test(phone)) bad('phone'); const pv = str(b.province_code); const d = str(b.district_code); if (!TH_PROVINCE_NAME[pv]) bad('province_code'); if (!Areas.valid(pv, d)) bad('district_code'); const pt = RD.cleanPoint(b); if (!pt) bad('lat');
  return { name: text(b.name, 'name', 2, 120), relation: text(b.relation, 'relation', 1, 40), phone, address: text(b.address, 'address', 2, 400), province_code: pv, district_code: d, lat: pt.lat, lng: pt.lng, note: text(b.note, 'note', 0, 200), leave_ok: b.leave_ok === true, month_budget: num(b.month_budget, 'month_budget', { above: true, dp: 2, max: 1e6, required: false }) };
}
async function list(c, buyer) {
  const s = await need(c); const rows = (await c.query(`SELECT ${COLS} FROM family.recipient WHERE owner_type = $1 AND owner_id = $2 AND status <> 'removed' ORDER BY created_at`, [buyer.type, buyer.id])).rows; const out = []; for (const r of rows) out.push(await card(c, r)); // eslint-disable-line no-await-in-loop
  return { buyer: { type: buyer.type, name: buyer.name }, sms_ready: sms.configured(), limits: buyer.type === 'member' ? { order_max: s.order_max, month_max: s.month_max, used: await memberSpent(c, buyer) } : null, recipients: out, max: MAX, diet_tags: (await dietReady(c)) ? FI.TAGS : null };
}
async function add(c, buyer, b) {
  await need(c); const v = readRecipient(b); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`family:${buyer.id}`]);
  if ((await c.query(`SELECT count(*)::int AS n FROM family.recipient WHERE owner_type = $1 AND owner_id = $2 AND status <> 'removed'`, [buyer.type, buyer.id])).rows[0].n >= MAX) fail(409, 'recipient_limit', { max: MAX });
  // ส่งให้ตัวเอง (เบอร์เดียวกับที่ยืนยันไว้) ไม่ต้องขอความยินยอมจากใคร
  const self = (await c.query(`SELECT 1 FROM authn.login_identity WHERE subject_type = $1 AND subject_id = $2 AND kind = 'phone' AND value = $3 AND revoked_at IS NULL`, [buyer.type, buyer.id, v.phone])).rowCount > 0; const k = Object.keys(v);
  const r = (await c.query(`INSERT INTO family.recipient (owner_type, owner_id, owner_name, token, status, answered_at, answered_how, ${k.join(', ')}) VALUES ($1, $2, $3, $4, $5, $6, $7, ${k.map((_, i) => `$${i + 8}`).join(', ')}) RETURNING *`, [buyer.type, buyer.id, buyer.name, crypto.randomBytes(12).toString('hex'), self ? 'accepted' : 'waiting', self ? new Date() : null, self ? 'self' : null, ...k.map((x) => v[x])])).rows[0];
  await log(c, r.recipient_id, 'added', actorOf(buyer), { self }); return card(c, r);
}
/** แก้ข้อมูล · เปลี่ยนเบอร์ = คนรับอาจเป็นคนละคน ต้องขอความยินยอมใหม่ · รอบส่งประจำของผู้รับนี้ใช้ที่อยู่ใหม่ถ้าจังหวัดเดิม */
async function edit(c, buyer, id, b) {
  const r = await own(c, buyer, id, 'FOR UPDATE'); const v = readRecipient(b); const again = v.phone !== r.phone; const plans = (await c.query(`SELECT 1 FROM market.plan WHERE recipient_id = $1 AND status IN ('asked', 'priced', 'active') LIMIT 1`, [r.recipient_id])).rowCount;
  if (plans && v.province_code !== r.province_code) fail(409, 'recipient_has_plan'); const k = Object.keys(v);
  const n = (await c.query(`UPDATE family.recipient SET ${k.map((x, i) => `${x} = $${i + 2}`).join(', ')}, updated_at = now() ${again ? `, status = 'waiting', code_hash = NULL, code_until = NULL, answered_at = NULL, answered_how = NULL, token = '${crypto.randomBytes(12).toString('hex')}'` : ''} WHERE recipient_id = $1 RETURNING *`, [r.recipient_id, ...k.map((x) => v[x])])).rows[0];
  if (again) await dropDiet(c, r.recipient_id);
  if (plans) await c.query(`UPDATE market.plan SET deliver_to = $2, updated_at = now() WHERE recipient_id = $1 AND status IN ('asked', 'priced', 'active')`, [r.recipient_id, JSON.stringify(place(n))]);
  await log(c, r.recipient_id, 'edited', actorOf(buyer), { phone_changed: again }); return card(c, n);
}
async function remove(c, buyer, id) {
  const r = await own(c, buyer, id, 'FOR UPDATE'); if ((await c.query(`SELECT 1 FROM market.plan WHERE recipient_id = $1 AND status IN ('asked', 'priced', 'active') UNION ALL SELECT 1 FROM market.sale WHERE recipient_id = $1 AND status IN ('placed', 'priced', 'confirmed') LIMIT 1`, [r.recipient_id])).rowCount) fail(409, 'recipient_in_use');
  // ลบข้อมูลส่วนตัว เหลือเพียงเลขอ้างอิงของคำสั่งซื้อเก่า
  await c.query(`UPDATE family.recipient SET status = 'removed', name = 'ลบแล้ว', relation = '-', phone = '+66200000000', address = 'ลบแล้ว', note = NULL, lat = 0, lng = 0, code_hash = NULL, code_until = NULL, updated_at = now() WHERE recipient_id = $1`, [r.recipient_id]);
  await dropDiet(c, r.recipient_id); await c.query('UPDATE family.sms SET body = NULL, phone = NULL WHERE recipient_id = $1', [r.recipient_id]); await log(c, r.recipient_id, 'removed', actorOf(buyer)); return { ok: true };
}
/** SMS ขอความยินยอมทุกชนิดนับรวมกัน: ต่อเบอร์และต่อผู้สั่งในหนึ่งวัน */
async function smsQuota(c, buyer, phone) {
  const n = (await c.query(`SELECT count(*) FILTER (WHERE phone_key = $1)::int AS phone, count(*) FILTER (WHERE recipient_id IN (SELECT recipient_id FROM family.recipient WHERE owner_type = $2 AND owner_id = $3))::int AS mine FROM family.sms WHERE kind = 'consent' AND created_at > now() - interval '1 day'`, [keyOf(phone), buyer.type, buyer.id])).rows[0]; if (n.phone >= DAY_MAX || n.mine >= DAY_MAX * 3) fail(429, 'too_many_sms');
}
/** ส่งรหัสให้ผู้รับ · ข้อความมีลิงก์สำหรับอ่านรายละเอียด ไม่ยินยอม หรือหยุดรับ */
async function askConsent(c, buyer, id) {
  await need(c); if (!sms.configured()) fail(503, 'sms_off'); const r = await own(c, buyer, id, 'FOR UPDATE'); if (r.status === 'accepted') fail(409, 'already_accepted'); if (['declined', 'stopped'].includes(r.status)) fail(409, 'recipient_said_no');
  await smsQuota(c, buyer, r.phone);
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); await c.query(`UPDATE family.recipient SET code_hash = $2, code_until = now() + make_interval(mins => ${CODE_MIN}), code_tries = 0, updated_at = now() WHERE recipient_id = $1`, [r.recipient_id, A.hmacHex('family', `${r.recipient_id}:${code}`)]);
  const row = (await c.query(`INSERT INTO family.sms (recipient_id, kind, phone, phone_key, sent_at) VALUES ($1, 'consent', $2, $3, now()) RETURNING sms_id`, [r.recipient_id, r.phone, keyOf(r.phone)])).rows[0]; await log(c, r.recipient_id, 'code_sent', actorOf(buyer));
  return { after: { phone: r.phone, sms_id: row.sms_id, body: `คุณ${buyer.name} จะสั่งอาหารส่งถึงบ้านคุณผ่าน AgroLink ไม่เก็บเงินจากคุณ ถ้ายินดีรับ บอกรหัส ${code} กับคุณ${buyer.name} รายละเอียดหรือไม่รับ ${site()}/f.html?t=${r.token}` }, recipient: { ...(await card(c, r)), code_sent: true }, minutes: CODE_MIN };
}
/** ผลตอบ: รหัสผิดต้องบันทึกจำนวนครั้ง จึงคืนค่าแทนการโยน error ในธุรกรรม */
async function useCode(c, buyer, id, code) {
  const r = await own(c, buyer, id, 'FOR UPDATE'); if (r.status === 'accepted') return card(c, r); if (r.status !== 'waiting' || !r.code_hash || r.code_until <= new Date()) fail(409, 'code_expired'); if (r.code_tries >= TRIES) fail(409, 'code_locked');
  if (!A.safeEqualHex(r.code_hash, A.hmacHex('family', `${r.recipient_id}:${str(code)}`))) { await c.query('UPDATE family.recipient SET code_tries = code_tries + 1 WHERE recipient_id = $1', [r.recipient_id]); return { wrong: true, left: TRIES - r.code_tries - 1 }; }
  return card(c, await answered(c, r, 'accepted', 'code', actorOf(buyer)));
}
async function answered(c, r, status, how, actor) {
  const n = (await c.query(`UPDATE family.recipient SET status = $2, answered_at = now(), answered_how = $3, code_hash = NULL, code_until = NULL, updated_at = now() WHERE recipient_id = $1 RETURNING *`, [r.recipient_id, status, how])).rows[0]; await log(c, r.recipient_id, status, actor, { how }); if (status !== 'accepted') await dropDiet(c, r.recipient_id); return n;
}

// ---------------------------------------------------------------- อาหารที่ผู้รับแพ้หรือไม่กิน
const dietRow = async (c, id) => ((await dietReady(c)) ? (await c.query('SELECT tags, agreed_at FROM family.diet WHERE recipient_id = $1', [id])).rows[0] || null : null);
async function dropDiet(c, id) { if (!(await dietReady(c))) return; await c.query('DELETE FROM family.diet WHERE recipient_id = $1', [id]); await c.query('UPDATE family.recipient SET diet_hash = NULL, diet_until = NULL WHERE recipient_id = $1', [id]); }
/** บันทึกรายการที่ผู้รับยินยอมแล้ว · ประวัติเก็บแค่ว่ามีการเปลี่ยน ไม่เก็บว่าแพ้อะไร */
async function keepDiet(c, id, tags, how, actor) {
  if (!tags.length) await dropDiet(c, id); else { await c.query('INSERT INTO family.diet (recipient_id, tags, agreed_how) VALUES ($1, $2, $3) ON CONFLICT (recipient_id) DO UPDATE SET tags = EXCLUDED.tags, agreed_how = EXCLUDED.agreed_how, agreed_at = now()', [id, tags, how]); await c.query('UPDATE family.recipient SET diet_hash = NULL, diet_until = NULL, diet_tries = 0 WHERE recipient_id = $1', [id]); }
  await log(c, id, tags.length ? 'diet_set' : 'diet_cleared', actor, { how });
}
const dietKey = (id, tags, code) => A.hmacHex('family-diet', `${id}:${tags.join(',')}:${code}`);
const dietOwn = async (c, buyer, id) => { await need(c); if (!(await dietReady(c))) fail(503, 'not_ready'); const r = await own(c, buyer, id, 'FOR UPDATE'); if (r.status !== 'accepted') fail(409, 'recipient_not_ready', { status: r.status, name: r.name }); return r; };
/** ผู้สั่งขอบันทึก: เอาออกได้ทันที · เพิ่มต้องให้ผู้รับบอกรหัส (รายการยังไม่ถูกเก็บจนกว่ารหัสถูก) · ผู้รับคือตัวเอง = ติ๊กยินยอมเอง */
async function setDiet(c, buyer, id, b) {
  const r = await dietOwn(c, buyer, id); const tags = FI.readTags(b.tags, 'tags'); const old = await dietRow(c, r.recipient_id);
  if (tags.every((k) => old && old.tags.includes(k))) { await keepDiet(c, r.recipient_id, tags, r.answered_how === 'self' ? 'self' : 'code', actorOf(buyer)); return { recipient: await card(c, r) }; }
  if (r.answered_how === 'self') { if (b.agree !== true) fail(400, 'consent_required'); await keepDiet(c, r.recipient_id, tags, 'self', actorOf(buyer)); return { recipient: await card(c, r) }; }
  if (!sms.configured()) fail(503, 'sms_off'); await smsQuota(c, buyer, r.phone); const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  await c.query(`UPDATE family.recipient SET diet_hash = $2, diet_until = now() + make_interval(mins => ${CODE_MIN}), diet_tries = 0, updated_at = now() WHERE recipient_id = $1`, [r.recipient_id, dietKey(r.recipient_id, tags, code)]);
  const row = (await c.query(`INSERT INTO family.sms (recipient_id, kind, phone, phone_key, sent_at) VALUES ($1, 'consent', $2, $3, now()) RETURNING sms_id`, [r.recipient_id, r.phone, keyOf(r.phone)])).rows[0]; await log(c, r.recipient_id, 'diet_code_sent', actorOf(buyer));
  return { after: { phone: r.phone, sms_id: row.sms_id, body: `คุณ${buyer.name} ขอบันทึกว่าคุณแพ้หรือไม่กิน: ${FI.names(tags).join(', ')} เพื่อเตือนตอนสั่งอาหารให้คุณ ถ้ายินยอม บอกรหัส ${code} กับคุณ${buyer.name} ดูหรือลบได้ที่ ${site()}/f.html?t=${r.token}` }, waiting: true, minutes: CODE_MIN };
}
async function useDietCode(c, buyer, id, b) {
  const r = await dietOwn(c, buyer, id); const tags = FI.readTags(b.tags, 'tags'); if (!r.diet_hash || r.diet_until <= new Date()) fail(409, 'code_expired'); if (r.diet_tries >= TRIES) fail(409, 'code_locked');
  if (!A.safeEqualHex(r.diet_hash, dietKey(r.recipient_id, tags, str(b.code)))) { await c.query('UPDATE family.recipient SET diet_tries = diet_tries + 1 WHERE recipient_id = $1', [r.recipient_id]); return { wrong: true, left: TRIES - r.diet_tries - 1 }; }
  await keepDiet(c, r.recipient_id, tags, 'code', actorOf(buyer)); return card(c, r);
}
/** ผู้รับเลือกเองในลิงก์ */
async function publicDiet(c, t, b) { if (!(await dietReady(c))) fail(503, 'not_ready'); const r = await byToken(c, t, 'FOR UPDATE'); if (r.status !== 'accepted') fail(409, 'wrong_status', { status: r.status }); const tags = FI.readTags(b.tags, 'tags'); if (tags.length && b.agree !== true) fail(400, 'consent_required'); await keepDiet(c, r.recipient_id, tags, 'link', 'recipient'); return publicView(c, t); }
/** สินค้าที่ไม่เหมาะกับผู้รับ · no = มีของที่แพ้หรือไม่กิน · ask = ผู้ซื้อต้องยืนยัน */
const tagsOf = async (c, id) => { const d = id ? await dietRow(c, id) : null; return d ? d.tags : []; };
const dietOf = async (c, buyer, id) => (isUuid(id) ? tagsOf(c, (await own(c, buyer, id)).recipient_id) : []);
const dietCheck = async (c, id, products) => FI.check(c, products, await tagsOf(c, id));
/** ก่อนสั่งจริงและก่อนตั้งรอบประจำ · okd = รหัสคำเตือนที่ผู้ซื้อยืนยันแล้ว */
async function dietGate(c, id, products, okd = []) {
  const w = await dietCheck(c, id, products); const no = w.filter((x) => x.state === 'no'); if (no.length) fail(409, 'diet_blocked', { items: no }); const seen = Array.isArray(okd) ? okd.map(str) : []; const ask = w.filter((x) => !seen.includes(x.key)); if (ask.length) fail(409, 'diet_confirm', { items: ask }); return w.map((x) => x.key);
}
/** ประวัติของผู้รับหนึ่งคน: ยอดรายเดือนย้อนหลังหกเดือน และคำสั่งซื้อล่าสุด */
async function history(c, buyer, id) {
  const r = await own(c, buyer, id); const months = (await c.query(`SELECT to_char(date_trunc('month', s.created_at AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM') AS month, count(*)::int AS orders, sum(m.total)::float8 AS total FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE s.recipient_id = $1 AND s.${LIVE} AND s.created_at >= ${MONTH} - interval '5 months' GROUP BY 1 ORDER BY 1 DESC`, [r.recipient_id])).rows;
  const orders = (await c.query(`SELECT s.sale_id, s.sale_no, s.status, o.org_name AS seller, s.created_at, to_char(s.deliver_date, 'YYYY-MM-DD') AS deliver_date, m.total::float8 AS total, GREATEST(m.balance, 0)::float8 AS balance, (SELECT string_agg(l.name, ', ' ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS items, (SELECT json_build_object('sent_at', d.sent_at, 'arrived_at', d.arrived_at, 'receiver', d.receiver_name) FROM market.delivery d WHERE d.sale_id = s.sale_id ORDER BY d.trip_no DESC LIMIT 1) AS trip FROM market.sale s JOIN identity.organization o ON o.org_id = s.seller_org_id JOIN market.v_sale_money m USING (sale_id) WHERE s.recipient_id = $1 ORDER BY s.created_at DESC LIMIT 30`, [r.recipient_id])).rows;
  return { recipient: await card(c, r), months, orders };
}
// ---------------------------------------------------------------- หน้าของผู้รับ (ลิงก์ใน SMS ไม่ต้องเข้าสู่ระบบ)
const byToken = async (c, t, lock = '') => (/^[0-9a-f]{24}$/.test(str(t)) && await ready(c) ? (await c.query(`SELECT * FROM family.recipient WHERE token = $1 AND status <> 'removed' ${lock}`, [str(t)])).rows[0] : null) || fail(404, 'link_not_found');
async function publicView(c, t) {
  const r = await byToken(c, t); const next = (await c.query(`SELECT s.sale_no, o.org_name AS shop, to_char(s.deliver_date, 'YYYY-MM-DD') AS date, s.slot_from, s.slot_to, (SELECT string_agg(l.name, ', ' ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS items FROM market.sale s JOIN identity.organization o ON o.org_id = s.seller_org_id WHERE s.recipient_id = $1 AND s.status = 'confirmed' ORDER BY s.deliver_date NULLS LAST, s.created_at LIMIT 5`, [r.recipient_id])).rows;
  return { status: r.status, from: r.owner_name, name: r.name, address: r.address, area: placeName(r), phone: A.maskPhone(r.phone), leave_ok: r.leave_ok, next: r.status === 'accepted' ? next : [], diet_tags: r.status === 'accepted' && (await dietReady(c)) ? FI.TAGS : null, diet: r.status === 'accepted' ? await tagsOf(c, r.recipient_id) : [] };
}
async function publicAnswer(c, t, act) {
  const r = await byToken(c, t, 'FOR UPDATE'); const to = { accept: 'accepted', decline: 'declined', stop: 'stopped' }[act]; if (!to) bad('answer');
  if (r.status !== to) {
    if (act === 'stop' && r.status !== 'accepted') fail(409, 'wrong_status', { status: r.status }); if (act === 'decline' && r.status !== 'waiting') fail(409, 'wrong_status', { status: r.status });
    await answered(c, r, to, 'link', 'recipient'); const plans = to === 'stopped' ? (await c.query(`SELECT count(*)::int AS n FROM market.plan WHERE recipient_id = $1 AND status = 'active'`, [r.recipient_id])).rows[0].n : 0;
    await WN.add(c, WN.who(r.owner_type, r.owner_id), { kind: 'family', id: r.recipient_id }, { accepted: `${r.name} ยินดีรับอาหารแล้ว`, declined: `${r.name} ไม่ขอรับอาหาร`, stopped: `${r.name} ขอหยุดรับอาหาร` }[to], to === 'accepted' ? 'เริ่มสั่งได้เลย' : `${plans ? `รอบส่งประจำ ${plans} รายการจะไม่สร้างคำสั่งซื้อใหม่ ` : ''}โทรคุยกันก่อน ถ้าจะเริ่มใหม่ให้ผู้รับกดยินดีรับในลิงก์เดิม`, '/family.html');
  }
  return publicView(c, t);
}

// ---------------------------------------------------------------- ผูกกับคำสั่งซื้อ (lib/marketSale.js · lib/marketPlan.js)
/** ที่อยู่จัดส่งของคำสั่งซื้อมาจากข้อมูลผู้รับเสมอ */
const place = (r) => ({ name: null, address: `${r.address} ${districtName(r)}`.trim(), province: TH_PROVINCE_NAME[r.province_code], province_code: r.province_code, lat: Number(r.lat), lng: Number(r.lng), contact_name: r.name, contact_phone: r.phone.replace(/^\+66/, '0'), note: [r.leave_ok ? 'ไม่มีคนรับ วางไว้ได้' : 'ต้องมีคนรับ ถ้าไม่พบให้โทรหาผู้รับก่อน แล้วโทรหาผู้สั่ง', r.note].filter(Boolean).join(' · ').slice(0, 300) });
async function recipientFor(c, buyer, id) { await need(c); const r = await own(c, buyer, id); if (r.status !== 'accepted') fail(409, 'recipient_not_ready', { status: r.status, name: r.name }); return r; }
const memberSpent = (c, buyer) => spentOf(c, `s.buyer_type = 'member' AND s.buyer_id = $1`, [buyer.id]);
const recipientName = async (c, id) => (await c.query('SELECT name FROM family.recipient WHERE recipient_id = $1', [id])).rows[0];
/** งบและวงเงินของใบเสนอราคา · amount = ค่าสินค้าและค่าส่งที่รู้แล้ว */
async function check(c, buyer, recipientId, amount) {
  const out = {}; if (recipientId) { const r = await own(c, buyer, recipientId); const used = await spent(c, r.recipient_id); out.recipient = { recipient_id: r.recipient_id, name: r.name, relation: r.relation, status: r.status, budget: r.month_budget === null ? null : Number(r.month_budget), used, over: r.month_budget !== null && r2(used + amount) > Number(r.month_budget) }; }
  if (buyer.type === 'member') { const s = buyer.home || await need(c); const used = await memberSpent(c, buyer); out.limit = { order_max: s.order_max, month_max: s.month_max, used, over: amount > s.order_max ? 'order' : r2(used + amount) > s.month_max ? 'month' : null }; }
  return out;
}
/** ตรวจครั้งสุดท้ายตอนสั่งจริง (ล็อกผู้ซื้อก่อน สองใบพร้อมกันจึงเกินงบไม่ได้) */
async function gate(c, buyer, recipientId, amount, { budgetOk = false } = {}) {
  if (!recipientId && buyer.type !== 'member') return null; await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`family:${buyer.id}`]);
  const r = recipientId ? await recipientFor(c, buyer, recipientId) : null; const k = await check(c, buyer, recipientId, amount);
  if (k.limit && k.limit.over) fail(409, 'over_limit', { which: k.limit.over, max: k.limit.over === 'order' ? k.limit.order_max : k.limit.month_max, used: k.limit.used }); if (k.recipient && k.recipient.over && !budgetOk) fail(409, 'over_budget', { name: r.name, budget: k.recipient.budget, used: k.recipient.used, amount });
  return r;
}
/** บันทึกผู้รับและเขต CEO ของจังหวัดผู้รับลงในคำสั่งซื้อ: เขตที่ดูแลร้านนี้ก่อน แล้วจึงตลาดประจำอำเภอของผู้รับที่มีรายเดียว */
async function mark(c, sale, r) {
  if (!r) return; const T = (await netReady(c)) ? (await c.query(`SELECT n.territory_id, EXISTS (SELECT 1 FROM provincial.district_participant x WHERE x.market_id = n.id AND x.kind = 'shop' AND x.state = 'approved' AND x.resource = $3) AS shop FROM provincial.district_market n JOIN provincial.territory t ON t.territory_id = n.territory_id AND t.agent_org_id = n.owner_id AND t.status IN ('pilot', 'active') WHERE n.state = 'live' AND left(n.district, 5) = $1 AND (n.district = $2 OR EXISTS (SELECT 1 FROM provincial.district_participant x WHERE x.market_id = n.id AND x.kind = 'shop' AND x.state = 'approved' AND x.resource = $3))`, [r.province_code, r.district_code, sale.branch_id])).rows : [];
  const one = (l) => { const u = [...new Set(l.map((x) => x.territory_id))]; return u.length === 1 ? u[0] : null; };
  await c.query('UPDATE market.sale SET recipient_id = $2, buyer_region = $3, buyer_territory_id = $4 WHERE sale_id = $1', [sale.sale_id, r.recipient_id, r.province_code, one(T.filter((x) => x.shop)) || one(T)]);
}
/** ร้านส่งของออกแล้ว: บอกผู้รับทาง SMS หนึ่งครั้งต่อเที่ยว */
async function onSent(c, s, deliveryId, t) {
  if (!s.recipient_id) return; const st = await setting(c); if (!st || !st.sms_recipient || !sms.configured()) return; const r = (await c.query(`SELECT * FROM family.recipient WHERE recipient_id = $1 AND status = 'accepted'`, [s.recipient_id])).rows[0]; if (!r || r.answered_how === 'self') return;
  const shop = (await c.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [s.seller_org_id])).rows[0].org_name;
  await c.query(`INSERT INTO family.sms (recipient_id, kind, ref_id, phone, body, phone_key) VALUES ($1, 'sent', $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [r.recipient_id, deliveryId, r.phone, `อาหารจาก${shop}ที่คุณ${s.buyer_name}สั่ง กำลังไปส่งที่บ้าน${t && t.phone ? ` คนส่ง ${t.phone}` : ''}`, keyOf(r.phone)]);
}
/** ส่ง SMS ที่ค้าง · เก่ากว่า 2 ชั่วโมงไม่ส่งย้อนหลัง · พลาดแล้วไม่ส่งซ้ำเอง */
async function flush(c) {
  if (!(await ready(c)) || !sms.configured()) return 0;
  const rows = (await c.query(`UPDATE family.sms SET sent_at = now() WHERE sms_id IN (SELECT sms_id FROM family.sms WHERE sent_at IS NULL AND failed IS NULL ORDER BY sms_id LIMIT 30 FOR UPDATE SKIP LOCKED) RETURNING sms_id, phone, body, created_at < now() - interval '2 hours' AS stale`)).rows; let n = 0;
  for (const x of rows) { let why = x.stale ? 'stale' : !x.phone || !x.body ? 'removed' : null; if (!why) { try { await sms.send(x.phone, x.body); n += 1; } catch (e) { why = String(e.message).slice(0, 200); } } if (why) await c.query('UPDATE family.sms SET failed = $2, sent_at = NULL WHERE sms_id = $1', [x.sms_id, why]); } // eslint-disable-line no-await-in-loop
  return n;
}
function start() { const { withServiceRole } = require('../db/pool'); require('./jobs').schedule('family-sms', 15e3, () => withServiceRole(flush), { firstDelayMs: 40e3 }); } // eslint-disable-line global-require

// ---------------------------------------------------------------- ส่วนกลาง
async function overview(c) {
  const s = await setting(c); if (!s) fail(503, 'not_ready'); const meta = (await c.query('SELECT updated_by, updated_at FROM family.setting WHERE id = 1')).rows[0];
  const n = (await c.query(`SELECT (SELECT count(*)::int FROM family.recipient WHERE status <> 'removed') AS recipients, (SELECT count(*)::int FROM family.recipient WHERE status = 'accepted') AS accepted, (SELECT count(*)::int FROM family.recipient WHERE status = 'waiting') AS waiting, (SELECT count(*)::int FROM family.recipient WHERE status IN ('declined', 'stopped')) AS stopped, (SELECT count(*)::int FROM family.sms WHERE sent_at > now() - interval '30 days') AS sms, (SELECT count(*)::int FROM family.sms WHERE failed IS NOT NULL AND created_at > now() - interval '30 days') AS sms_failed`)).rows[0];
  // ผู้ซื้อหนึ่งรายนับหนึ่งครัวเรือน · ซื้อซ้ำ = ซื้อเดือนก่อนและเดือนนี้
  const rows = (await c.query(`WITH s AS (SELECT s.buyer_type, s.buyer_id, COALESCE(s.buyer_region, b.province_code) AS pv, date_trunc('month', s.created_at AT TIME ZONE 'Asia/Bangkok') AS mo, m.total, COALESCE((SELECT sum(x.amount) FROM market.sale_charge x WHERE x.sale_id = s.sale_id AND x.kind = 'shipping' AND NOT x.waived), 0) AS ship, m.paid FROM market.sale s JOIN market.branch b USING (branch_id) JOIN market.v_sale_money m USING (sale_id) WHERE (s.recipient_id IS NOT NULL OR s.buyer_type = 'member') AND s.${LIVE} AND s.created_at >= ${MONTH} - interval '1 month'), k AS (SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok')) AS mo)
     SELECT s.pv, count(*) FILTER (WHERE s.mo = k.mo)::int AS orders, count(DISTINCT s.buyer_id) FILTER (WHERE s.mo = k.mo)::int AS homes, count(DISTINCT s.buyer_id) FILTER (WHERE s.mo = k.mo AND s.paid > 0)::int AS paid_homes, count(DISTINCT s.buyer_id) FILTER (WHERE s.mo < k.mo)::int AS last_homes, count(DISTINCT s.buyer_id) FILTER (WHERE s.mo = k.mo AND EXISTS (SELECT 1 FROM s z WHERE z.buyer_id = s.buyer_id AND z.mo < k.mo))::int AS again, COALESCE(sum(s.total) FILTER (WHERE s.mo = k.mo), 0)::float8 AS total, COALESCE(sum(s.ship) FILTER (WHERE s.mo = k.mo), 0)::float8 AS ship FROM s CROSS JOIN k GROUP BY 1 ORDER BY 7 DESC`)).rows;
  const markets = (await netReady(c)) ? (await c.query(`SELECT n.district, n.state, o.org_name AS ceo, (SELECT count(*)::int FROM provincial.district_participant x WHERE x.market_id = n.id AND x.kind = 'shop' AND x.state = 'approved') AS shops FROM provincial.district_market n JOIN identity.organization o ON o.org_id = n.owner_id ORDER BY n.state, n.district`)).rows.map((m) => ({ ...m, area: placeName({ province_code: m.district.slice(0, 5), district_code: m.district }) })) : [];
  return { ...s, ...meta, sms_ready: sms.configured(), all_groups: M.GROUPS.filter(([g]) => !['stay', 'rental', 'fuel'].includes(g)), counts: n, provinces: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.pv] || r.pv })), markets };
}
async function save(c, b, by) {
  if (!(await ready(c))) fail(503, 'not_ready'); const money = (k) => num(b[k], k, { above: true, dp: 2, max: 1e7, required: false }); const v = { open: b.open === true, order_max: money('order_max'), month_max: money('month_max'), sms_recipient: b.sms_recipient !== false }; const known = M.GROUPS.map(([g]) => g).filter((g) => !['stay', 'rental', 'fuel'].includes(g)); const groups = Array.isArray(b.groups) ? [...new Set(b.groups.map(str))] : []; if (groups.some((g) => !known.includes(g))) bad('groups');
  if (v.open) { if (v.order_max === null) bad('order_max'); if (v.month_max === null || v.month_max < v.order_max) bad('month_max'); if (!groups.length) bad('groups'); if (!sms.configured()) fail(409, 'sms_off'); }
  await c.query('UPDATE family.setting SET open = $1, order_max = $2, month_max = $3, sms_recipient = $4, groups = $5, updated_by = $6, updated_at = now() WHERE id = 1', [v.open, v.order_max, v.month_max, v.sms_recipient, groups, by]); await log(c, null, 'setting', `team:${by}`, { ...v, groups }); return overview(c);
}
/**
 * หน้าสรุปของ CEO จังหวัด: ยอดรวมของคำสั่งซื้อครัวเรือนในเขต เดือนนี้เทียบเดือนก่อน
 * ไม่มีชื่อ ที่อยู่ เบอร์ หรืออาหารที่แพ้ของใคร · จังหวัดที่มีหลาย CEO นับเฉพาะคำสั่งซื้อที่บันทึกเขตของ CEO นี้ไว้
 */
async function ceo(c, t) {
  if (!(await ready(c))) return { ready: false }; const s = await setting(c); const pv = t.iso_code;
  const alone = (await c.query(`SELECT count(*)::int AS n FROM provincial.territory x JOIN registry.province z USING (province_code) WHERE z.iso_code = $1 AND x.status IN ('pilot', 'active')`, [pv])).rows[0].n <= 1;
  const HOME = `SELECT s.sale_id, s.buyer_id, s.seller_org_id, s.status, s.slot_to, s.created_at, date_trunc('month', s.created_at AT TIME ZONE 'Asia/Bangkok') = date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AS now_on FROM market.sale s JOIN market.branch b USING (branch_id) WHERE (s.recipient_id IS NOT NULL OR s.buyer_type = 'member') AND s.created_at >= ${MONTH} - interval '1 month' AND COALESCE(s.buyer_region, provincial.region_at('member', s.buyer_id, s.created_at)) = $1 AND CASE WHEN COALESCE(s.buyer_territory_id, CASE WHEN s.recipient_id IS NULL THEN provincial.assigned_at('member', s.buyer_id, $4, s.created_at) END) IS NULL THEN ($3 OR s.created_at < (SELECT z9.shared_from FROM provincial.territory z9 WHERE z9.territory_id = $2)) ELSE COALESCE(s.buyer_territory_id, CASE WHEN s.recipient_id IS NULL THEN provincial.assigned_at('member', s.buyer_id, $4, s.created_at) END) = $2 END`; const args = [pv, t.territory_id, alone, t.province_code];
  const M2 = `SELECT h.*, m.total, m.paid, COALESCE((SELECT sum(x.amount) FROM market.sale_charge x WHERE x.sale_id = h.sale_id AND x.kind = 'shipping' AND NOT x.waived), 0) AS ship, h.status NOT IN ('rejected', 'cancelled', 'expired') AS live, (SELECT min(d.arrived_at) FROM market.delivery d WHERE d.sale_id = h.sale_id AND d.arrived_at IS NOT NULL) AS came FROM h JOIN market.v_sale_money m USING (sale_id)`;
  const row = (await c.query(`WITH h AS (${HOME}), x AS (${M2}) SELECT now_on, count(*) FILTER (WHERE live)::int AS orders, count(DISTINCT buyer_id) FILTER (WHERE live)::int AS homes, count(DISTINCT buyer_id) FILTER (WHERE live AND paid > 0)::int AS paid_homes, COALESCE(sum(total) FILTER (WHERE live), 0)::float8 AS total, COALESCE(sum(ship) FILTER (WHERE live), 0)::float8 AS ship, count(*) FILTER (WHERE NOT live)::int AS dropped, count(*) FILTER (WHERE live AND came IS NOT NULL)::int AS arrived, count(*) FILTER (WHERE live AND slot_to IS NOT NULL AND (came > slot_to OR (came IS NULL AND slot_to < now() AND status = 'confirmed')))::int AS late,
      count(DISTINCT buyer_id) FILTER (WHERE live AND now_on AND EXISTS (SELECT 1 FROM x z WHERE z.buyer_id = x.buyer_id AND NOT z.now_on AND z.live))::int AS again FROM x GROUP BY 1`, args)).rows; const zero = { orders: 0, homes: 0, paid_homes: 0, total: 0, ship: 0, dropped: 0, arrived: 0, late: 0, again: 0 }; const of = (k) => { const { now_on: _n, ...r } = row.find((z) => z.now_on === k) || {}; return { ...zero, ...r }; };
  const shops = (await c.query(`WITH h AS (${HOME}), x AS (${M2}) SELECT o.org_name AS name, count(*)::int AS orders, count(DISTINCT x.buyer_id)::int AS homes, sum(x.total)::float8 AS total, count(*) FILTER (WHERE x.slot_to IS NOT NULL AND (x.came > x.slot_to OR (x.came IS NULL AND x.slot_to < now() AND x.status = 'confirmed')))::int AS late FROM x JOIN identity.organization o ON o.org_id = x.seller_org_id WHERE x.live AND x.now_on GROUP BY o.org_id, o.org_name ORDER BY 4 DESC LIMIT 50`, args)).rows;
  const plans = (await c.query(`SELECT count(*)::int AS live, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM market.plan_round r WHERE r.plan_id = p.plan_id AND r.status = 'waiting'))::int AS stuck FROM market.plan p JOIN family.recipient f USING (recipient_id) WHERE p.status = 'active' AND f.province_code = $1 AND ($2 OR EXISTS (SELECT 1 FROM market.sale s WHERE s.plan_id = p.plan_id AND s.buyer_territory_id = $3))`, [pv, alone, t.territory_id])).rows[0];
  const net2 = (await netReady(c)) ? (await c.query(`SELECT n.district, n.state, count(x.id) FILTER (WHERE x.kind = 'shop' AND x.state = 'approved')::int AS shops, count(x.id) FILTER (WHERE x.kind = 'driver' AND x.state = 'approved')::int AS drivers FROM provincial.district_market n LEFT JOIN provincial.district_participant x ON x.market_id = n.id WHERE n.territory_id = $1 GROUP BY 1, 2 ORDER BY 1`, [t.territory_id])).rows.map((n) => ({ ...n, area: placeName({ province_code: pv, district_code: n.district }) })) : [];
  return { ready: true, open: Boolean(s && s.open), alone, now: of(true), before: of(false), shops, plans, markets: net2 };
}
/** สมาชิกเปิดบริการอื่นแล้ว ยังต้องเข้ามาดูคำสั่งซื้อของครัวเรือนได้ */
const used = async (c, memberId) => (await ready(c)) && (await c.query(`SELECT 1 FROM market.sale WHERE buyer_type = 'member' AND buyer_id = $1 UNION ALL SELECT 1 FROM family.recipient WHERE owner_type = 'member' AND owner_id = $1 AND status <> 'removed' LIMIT 1`, [memberId])).rowCount > 0;

module.exports = { ceo, setDiet, useDietCode, publicDiet, dietOf, dietCheck, dietGate, NET, netReady, history, ready, setting, need, memberBuyer, shown, mayBuy, list, add, edit, remove, askConsent, useCode, publicView, publicAnswer, place, recipientFor, recipientName, check, gate, mark, onSent, flush, start, overview, save, used, baht };
