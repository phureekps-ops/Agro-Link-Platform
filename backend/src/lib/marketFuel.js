/**
 * เชื้อเพลิง ช่วง 10 (grant_market_fuel_mk10.sql) — กติกาที่เพิ่มจากสินค้าทั่วไปของ lib/marketSale.js
 *   สิทธิ์   ชนิดที่ทีมงานเปิด + เอกสารรายสาขาที่อนุมัติและยังไม่หมดอายุ · ตรวจตอนเสนอราคา ตอนสั่ง และตอนจ่ายจริง
 *   ราคา    ทุกชุดมีเวลาสิ้นสุด ไม่เกิน price_hours ของชนิด · คำสั่งซื้อรับของได้ถึง fuel_until เลยแล้วใช้ reprice() → answerPrice()
 *   จ่ายจริง  checkSend(): ชนิดและหน่วยต้องตรงใบสั่ง มีเลขหลักฐาน และหลักฐานใช้ได้ครั้งเดียวต่อสาขา
 *   รับที่จุดบริการเท่านั้น · ถังก๊าซใช้บัญชีถังของ lib/marketTank.js (tank_type.use = 'gas')
 */
const M = require('./marketCore');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M;
const sale = () => require('./marketSale'); // eslint-disable-line global-require
const DOC_TH = { license: 'ใบอนุญาต', notice: 'ใบรับแจ้ง', dealer: 'หนังสือแต่งตั้งหรือสัญญาผู้ค้า', other: 'เอกสารอื่น' };
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const TYPE = 'type_code, category_code, name_th, unit, cylinder, active, price_hours, max_qty::float8 AS max_qty, sort_order';
const types = async (c, category = null) => (await c.query(`SELECT ${TYPE} FROM market.fuel_type WHERE $1::text IS NULL OR category_code = $1 ORDER BY sort_order, type_code`, [category])).rows;
const deny = (r) => fail(403, 'fuel_not_permitted', { name: r.name, branch_name: r.branch_name });

// ------------------------------------------------------------------ สินค้าและราคา
/** ช่องเฉพาะเชื้อเพลิงของสินค้า · s = แบบฟอร์มที่มี fuel_types (หมวดกลุ่ม fuel เท่านั้น) */
function readProduct(b, s, unit) {
  if (!s.fuel_types) return { fuel_type: null, net_kg: null };
  const t = s.fuel_types.find((x) => x.type_code === str(b.fuel_type)); if (!t) bad('fuel_type'); if (unit !== t.unit) bad('unit', { valid: [t.unit] });
  return { fuel_type: t.type_code, net_kg: t.cylinder ? num(b.net_kg, 'net_kg', { above: true, dp: 2, max: 1000 }) : null };
}
/** ราคาเชื้อเพลิงต้องมีเวลาสิ้นสุดและไม่ยาวเกินที่กำหนดของชนิด */
async function checkPrice(c, fuelType, from, until) {
  if (!fuelType) return; const h = (await c.query('SELECT price_hours FROM market.fuel_type WHERE type_code = $1', [fuelType])).rows[0].price_hours; if (!until || until - from > h * 3600e3 + 6e4) fail(400, 'fuel_price_until', { field: 'ends_at', hours: h });
}

// ------------------------------------------------------------------ ใบเสนอราคาและคำสั่งซื้อ
/** l = บรรทัดที่ผู้ซื้อขอ (อาจส่ง fuel_type / unit มายืนยัน) · r = สินค้าที่สาขา · คืนเหตุผลเพิ่มเติม */
function checkQuote(l, r) {
  if (!r.fuel_type) return []; if ((l.fuel_type && l.fuel_type !== r.fuel_type) || (l.unit && l.unit !== r.unit)) fail(409, 'fuel_mismatch', { name: r.name, unit: r.unit, fuel_type: r.fuel_type });
  return r.fuel_max !== null && l.qty > r.fuel_max ? ['above_max'] : [];
}
const expired = (s) => Boolean(s.fuel && s.fuel_until <= new Date());
/** ก่อนจ่ายเชื้อเพลิง: สิทธิ์ อายุราคา ชนิด หน่วย และเลขหลักฐาน */
async function checkSend(c, s, b, want) {
  const lines = (await c.query('SELECT line_id, name, unit, fuel_type, market.fuel_permitted(fuel_type, $2) AS ok FROM market.sale_line WHERE sale_id = $1 AND fuel_type IS NOT NULL', [s.sale_id, s.branch_id])).rows; const asked = Array.isArray(b.lines) ? b.lines : [];
  for (const w of want) { const l = lines.find((x) => x.line_id === w.line.line_id); if (!l) continue; if (!l.ok) deny(l); const x = asked.find((z) => str(z && z.line_id) === l.line_id) || {}; if (str(x.unit) !== l.unit || str(x.fuel_type) !== l.fuel_type) fail(409, 'fuel_mismatch', { name: l.name, unit: l.unit, fuel_type: l.fuel_type }); } // eslint-disable-line no-continue
  if (expired(s)) fail(409, 'fuel_price_expired', { until: s.fuel_until });
}
/** หลักฐานเดิมของคำสั่งซื้อเดิม = คำขอซ้ำ คืนเที่ยวเดิม · ใช้กับคำสั่งซื้ออื่นแล้ว = ใช้ไม่ได้ */
async function proofOf(c, s, b) {
  const ref = text(b.proof_ref, 'proof_ref', 3, 80); await c.query(`SELECT pg_advisory_xact_lock(hashtext('fuel_proof:' || $1::text || lower($2)))`, [s.branch_id, ref]);
  const d = (await c.query('SELECT delivery_id, sale_id FROM market.delivery WHERE proof_branch = $1 AND lower(proof_ref) = lower($2)', [s.branch_id, ref])).rows[0]; if (d && d.sale_id !== s.sale_id) fail(409, 'proof_used'); return { ref, done: d ? d.delivery_id : null };
}
const keepProof = (c, s, id, ref) => c.query('UPDATE market.delivery SET proof_ref = $2, proof_branch = $3 WHERE delivery_id = $1', [id, ref, s.branch_id]);
/** ผู้ซื้อปิดส่วนที่ไม่ได้รับ: คิดเงินเฉพาะที่จ่ายจริง */
async function closeRest(c, s0, actor) {
  const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [s0.sale_id])).rows[0]; if (!s.fuel || s.status !== 'confirmed') return;
  const left = (await sale().linesOf(c, s)).filter((l) => l.left > 0); if (left.length) await sale().change(c, s, 'buyer', { kind: 'drop', reason: 'รับจริงน้อยกว่าที่สั่ง', lines: left.map((l) => ({ line_id: l.line_id, qty: l.left })) }, actor);
}

// ------------------------------------------------------------------ ราคาหมดอายุก่อนรับของ
async function reprice(c, s, actor) {
  const S = sale(); if (!s.fuel) fail(409, 'wrong_status', { status: s.status }); S.needConfirmed(s); if (!expired(s)) fail(409, 'fuel_price_ok', { until: s.fuel_until }); const lines = (await c.query('SELECT line_id, product_id, name, fuel_type, qty::float8 AS qty, dropped_qty::float8 AS dropped, unit_price::float8 AS price, (moving_qty + accepted_qty)::float8 AS gone FROM market.sale_line WHERE sale_id = $1 FOR UPDATE', [s.sale_id])).rows;
  if (lines.some((l) => l.gone > 0)) fail(409, 'already_sent'); const next = {}; let until = null; let total = 0; let more = false;
  for (const l of lines.filter((x) => x.qty > x.dropped)) {
    const q = l.qty - l.dropped; const p = await M.priceFor(c, { productId: l.product_id, branchId: s.branch_id, qty: q, buyer: { type: s.buyer_type, id: s.buyer_id } }); if (!p || (l.fuel_type && !p.until)) fail(409, 'no_price', { name: l.name }); next[l.line_id] = p.unit_price; if (p.until && (!until || p.until < until)) until = p.until; total = cents(total + cents(p.unit_price * q)); if (p.unit_price > l.price) more = true; // eslint-disable-line no-await-in-loop
  }
  if (!until) fail(409, 'no_price'); const ask = { until, lines: next, total };
  if (!more) { await useAsk(c, s, ask, actor); await S.notify(c, s, 'buyer', 'ร้านต่ออายุราคาแล้ว', `${s.sale_no} ราคาไม่เกินเดิม รับของได้ถึงเวลาใหม่`); return; }
  await S.bump(c, s, 'fuel_ask = $2', [JSON.stringify(ask)]); await S.say(c, s, 'fuel_priced', actor, { amount: total }); await S.notify(c, s, 'buyer', 'ราคาเชื้อเพลิงเปลี่ยน รอคุณยืนยัน', `${s.sale_no} ยอดใหม่ ${total.toLocaleString('th-TH')} บาท`);
}
async function useAsk(c, s, ask, actor) {
  for (const [id, p] of Object.entries(ask.lines)) await c.query('UPDATE market.sale_line SET unit_price = $3 WHERE sale_id = $1 AND line_id = $2', [s.sale_id, id, p]); // eslint-disable-line no-await-in-loop
  await sale().bump(c, s, 'fuel_until = $2, fuel_ask = NULL', [ask.until]); await sale().say(c, s, 'fuel_price_ok', actor, { amount: ask.total });
}
/** ผู้ซื้อรับราคาใหม่ หรือไม่รับ = ยกเลิกคำสั่งซื้อ (เงินที่จ่ายแล้วร้านต้องคืน) */
async function answerPrice(c, s, b, actor) {
  const S = sale(); S.needConfirmed(s); const ask = s.fuel_ask; if (!ask) fail(409, 'change_closed'); if (typeof b.ok !== 'boolean') bad('ok');
  if (b.ok) { if (new Date(ask.until) <= new Date()) fail(409, 'fuel_price_expired', { until: ask.until }); await useAsk(c, s, ask, actor); await S.notify(c, s, 'seller', 'ผู้ซื้อยืนยันราคาใหม่แล้ว', s.sale_no); return; }
  await S.change(c, s, 'buyer', { kind: 'cancel', reason: 'ไม่รับราคาใหม่หลังราคาเดิมหมดอายุ' }, actor);
}
/** ส่วนเชื้อเพลิงในหน้าคำสั่งซื้อ */
async function ofSale(c, s, lines) {
  if (!s.fuel) return null; const t = (await types(c)).filter((x) => lines.some((l) => l.fuel_type === x.type_code)); const ok = (await c.query('SELECT bool_and(market.fuel_permitted(fuel_type, $2)) AS ok FROM market.sale_line WHERE sale_id = $1 AND fuel_type IS NOT NULL', [s.sale_id, s.branch_id])).rows[0].ok;
  return { until: s.fuel_until, expired: expired(s), permitted: ok, types: Object.fromEntries(t.map((x) => [x.type_code, x.name_th])), ask: s.fuel_ask && { ...s.fuel_ask, passed: new Date(s.fuel_ask.until) <= new Date() } };
}

// ------------------------------------------------------------------ เอกสารสิทธิ์ขาย
const PERMIT = `f.permit_id, f.org_id, f.branch_id, b.name AS branch_name, b.address, b.province_code, f.type_codes, f.doc_kind, f.doc_no, f.issuer, f.scope, to_char(f.valid_until, 'YYYY-MM-DD') AS valid_until, f.file_id, f.status, f.created_at, f.decided_at, f.decided_note, (f.valid_until < (now() AT TIME ZONE 'Asia/Bangkok')::date) IS TRUE AS over, (f.valid_until < (now() AT TIME ZONE 'Asia/Bangkok')::date + 30) IS TRUE AS soon`;
const permits = async (c, me, x) => (await c.query(`SELECT ${PERMIT} FROM market.fuel_permit f JOIN market.branch b USING (branch_id) WHERE f.org_id = $1 AND ($2::uuid[] IS NULL OR f.branch_id = ANY($2::uuid[])) AND f.status <> 'withdrawn' ORDER BY (f.status = 'asked') DESC, b.branch_code, f.created_at DESC LIMIT 200`, [me, x.branches])).rows;
async function readCodes(c, v) { const l = Array.isArray(v) ? [...new Set(v.map(str))] : []; const all = (await types(c)).map((t) => t.type_code); if (!l.length || l.some((k) => !all.includes(k))) bad('type_codes'); return l; }
async function askPermit(c, me, branch, b, actor) {
  const codes = await readCodes(c, b.type_codes); const kind = str(b.doc_kind); if (!DOC_TH[kind]) bad('doc_kind'); const until = str(b.valid_until) || null; if (until && (!M.isDate(until) || until < sale().today())) bad('valid_until');
  const file = str(b.file_id); if (!isUuid(file) || !(await c.query(`SELECT 1 FROM storage.file_object WHERE file_id = $1 AND owner_subject_type = 'organization' AND owner_subject_id = $2`, [file, me])).rowCount) bad('file_id'); if ((await c.query(`SELECT count(*)::int AS n FROM market.fuel_permit WHERE org_id = $1 AND status = 'asked'`, [me])).rows[0].n >= 50) fail(409, 'permit_limit', { max: 50 });
  const id = (await c.query('INSERT INTO market.fuel_permit (org_id, branch_id, type_codes, doc_kind, doc_no, issuer, scope, valid_until, file_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING permit_id', [me, branch.branch_id, codes, kind, text(b.doc_no, 'doc_no', 2, 80), text(b.issuer, 'issuer', 2, 150), text(b.scope, 'scope', 0, 500), until, file, actor])).rows[0].permit_id;
  await M.log(c, { org: me, branch: branch.branch_id, subject: 'fuel_permit', id, action: 'submitted', detail: { name: branch.name }, actor });
}
async function withdrawPermit(c, me, id, actor) { const r = isUuid(id) ? (await c.query(`UPDATE market.fuel_permit SET status = 'withdrawn' WHERE permit_id = $1 AND org_id = $2 AND status IN ('asked', 'rejected') RETURNING branch_id`, [id, me])).rows[0] : null; if (!r) fail(404, 'permit_not_found'); await M.log(c, { org: me, branch: r.branch_id, subject: 'fuel_permit', id, action: 'withdrawn', actor }); }
/** ย้ายที่ตั้งสาขา: เอกสารเดิมต้องให้ทีมงานตรวจใหม่ก่อนขายต่อ */
const branchMoved = (c, branch) => c.query(`UPDATE market.fuel_permit SET status = 'asked', decided_note = 'สาขาย้ายที่ตั้ง ตรวจเอกสารอีกครั้ง' WHERE branch_id = $1 AND status = 'approved'`, [branch]);

const TABS = { asked: `f.status = 'asked'`, approved: `f.status = 'approved'`, expiring: `f.status = 'approved' AND f.valid_until < (now() AT TIME ZONE 'Asia/Bangkok')::date + 30`, other: `f.status IN ('rejected', 'suspended')` };
async function teamList(c, tab, q, page) {
  const rows = (await c.query(`SELECT ${PERMIT}, f.decided_by, o.org_name, count(*) OVER ()::int AS n FROM market.fuel_permit f JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = f.org_id WHERE ${TABS[tab] || TABS.asked} AND ($1 = '' OR b.name ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%' OR f.doc_no ILIKE '%' || $1 || '%') ORDER BY ${tab === 'expiring' ? 'f.valid_until' : 'f.created_at'}, f.permit_id LIMIT 30 OFFSET $2`, [q, (page - 1) * 30])).rows;
  const n = (await c.query(`SELECT count(*) FILTER (WHERE ${TABS.asked})::int AS asked, count(*) FILTER (WHERE ${TABS.expiring})::int AS expiring FROM market.fuel_permit f`)).rows[0]; return { permits: rows.map(({ n: _n, ...r }) => r), total: rows.length ? rows[0].n : 0, page, size: 30, counts: n, types: await types(c), docs: DOC_TH };
}
const MOVE = { approve: [['asked'], 'approved', 0], reject: [['asked'], 'rejected', 5], suspend: [['approved'], 'suspended', 5], resume: [['suspended'], 'approved', 0] };
async function decidePermit(c, id, act, b, by) {
  const f = isUuid(id) ? (await c.query(`SELECT f.*, to_char(f.valid_until, 'YYYY-MM-DD') AS until, b.name AS branch_name FROM market.fuel_permit f JOIN market.branch b USING (branch_id) WHERE f.permit_id = $1 FOR UPDATE OF f`, [id])).rows[0] : null; if (!f) fail(404, 'permit_not_found'); const [from, to, min] = MOVE[act]; if (!from.includes(f.status)) fail(409, 'wrong_status', { status: f.status });
  if (to === 'approved' && f.until && f.until < sale().today()) fail(409, 'permit_expired'); const note = text(b.note, 'note', min, 500); let codes = f.type_codes; if (act === 'approve' && b.type_codes !== undefined) { codes = await readCodes(c, b.type_codes); if (codes.some((k) => !f.type_codes.includes(k))) bad('type_codes'); } // อนุมัติได้เฉพาะชนิดที่ขอมา
  await c.query('UPDATE market.fuel_permit SET status = $2, type_codes = $3, decided_by = $4, decided_at = now(), decided_note = $5, warned = NULL WHERE permit_id = $1', [id, to, codes, by, note]);
  await M.log(c, { org: f.org_id, branch: f.branch_id, subject: 'fuel_permit', id, action: `team_${act}`, detail: { name: f.branch_name, reason: note, types: codes }, actor: `team:${by}` });
  await WN.add(c, { org: f.org_id }, { kind: 'market_fuel', id }, { approve: 'เอกสารเชื้อเพลิงผ่านแล้ว', reject: 'เอกสารเชื้อเพลิงยังไม่ผ่าน', suspend: 'ระงับสิทธิ์ขายเชื้อเพลิง', resume: 'กลับมาขายเชื้อเพลิงได้แล้ว' }[act], `${f.branch_name} ${f.doc_no}${note ? ` — ${note}` : ''}`, '/inputsupplier/market.html#fuel');
}
async function saveType(c, code, b, by) {
  const t = (await c.query('SELECT * FROM market.fuel_type WHERE type_code = $1 FOR UPDATE', [str(code)])).rows[0]; if (!t) fail(404, 'fuel_type_not_found'); if (typeof b.active !== 'boolean') bad('active'); const v = [b.active, num(b.price_hours, 'price_hours', { min: 1, max: 2160, dp: 0 }), num(b.max_qty, 'max_qty', { above: true, required: false })];
  await c.query('UPDATE market.fuel_type SET active = $2, price_hours = $3, max_qty = $4, updated_by = $5, updated_at = now() WHERE type_code = $1', [t.type_code, ...v, by]); await M.log(c, { subject: 'fuel_type', id: t.type_code, action: b.active === t.active ? 'updated' : b.active ? 'opened' : 'closed', detail: { name: t.name_th, price_hours: v[1], max_qty: v[2] }, actor: by });
}

// ------------------------------------------------------------------ ป้ายราคาของร้าน
async function board(c, me, x) {
  const rows = (await c.query(`SELECT p.product_id, p.name, p.unit, p.fuel_type, p.net_kg::float8 AS net_kg, p.status, b.branch_id, b.name AS branch_name, market.available(p.product_id, b.branch_id)::float8 AS available, ${M.BLOCK_SQL} AS why,
      (SELECT json_build_object('price', (SELECT t.unit_price FROM market.price_tier t WHERE t.price_set_id = s.price_set_id ORDER BY t.min_qty LIMIT 1), 'until', upper(s.valid)) FROM market.price_set s WHERE s.product_id = p.product_id AND (s.branch_id IS NULL OR s.branch_id = b.branch_id) AND s.audience = 'general' AND s.status = 'active' AND s.valid @> now() ORDER BY (s.branch_id IS NULL) LIMIT 1) AS now,
      (SELECT count(*)::int FROM market.price_set s WHERE s.product_id = p.product_id AND s.branch_id = b.branch_id AND s.status = 'proposed') AS waiting
     FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN market.fuel_type f ON f.type_code = p.fuel_type WHERE p.org_id = $1 AND p.status <> 'archived' AND b.status <> 'closed' AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY b.branch_code, f.sort_order, p.name`, [me, x.branches])).rows;
  return { types: await types(c), docs: DOC_TH, permits: await permits(c, me, x), board: rows };
}
/** ตั้งราคาหลายสินค้าของสาขาเดียวพร้อมกัน · เจ้าของ = ใช้ทันที · ผู้จัดการ = รออนุมัติ */
async function setPrices(c, me, branch, b, x, staff) {
  const list = Array.isArray(b.prices) ? b.prices : []; if (!list.length || list.length > 50) bad('prices'); const until = new Date(str(b.ends_at)); const from = (await c.query('SELECT now() AS t')).rows[0].t; /* เวลาเดียวกับ transaction ป้ายราคาที่ตอบกลับจึงเห็นราคาใหม่ทันที */ if (Number.isNaN(+until) || until <= from) bad('ends_at');
  for (const v of list) {
    /* eslint-disable no-await-in-loop */
    const p = isUuid(v && v.product_id) ? (await c.query(`SELECT p.product_id, p.name, p.fuel_type FROM market.product p JOIN market.product_branch pb USING (product_id) WHERE p.product_id = $1 AND p.org_id = $2 AND pb.branch_id = $3 AND p.fuel_type IS NOT NULL AND p.status <> 'archived' FOR UPDATE OF p`, [str(v.product_id), me, branch.branch_id])).rows[0] : null; if (!p) fail(404, 'product_not_found'); await checkPrice(c, p.fuel_type, from, until);
    const id = await M.insertPrice(c, { product_id: p.product_id, branch_id: branch.branch_id, audience: 'general', group_code: null, buyer_org_id: null, contract_ref: null, from, until, status: 'proposed', note: 'ป้ายราคาเชื้อเพลิง', created_by: x.actor }, [{ min_qty: 0.001, unit_price: num(v.unit_price, 'unit_price', { above: true, dp: 2, max: 1e6 }) }]); if (!staff) await M.activatePrice(c, id, x.actor);
    await M.log(c, { org: me, branch: branch.branch_id, subject: 'price', id: p.product_id, action: staff ? 'proposed' : 'set', detail: { name: p.name, audience: 'general' }, actor: x.actor });
    /* eslint-enable no-await-in-loop */
  }
}

// ------------------------------------------------------------------ เตือนเอกสารใกล้หมดอายุ
async function warn(c) {
  let n = 0; for (const d of [0, 7, 30]) {
    const rows = (await c.query(`UPDATE market.fuel_permit f SET warned = $1 FROM market.branch b WHERE b.branch_id = f.branch_id AND f.status = 'approved' AND f.valid_until < (now() AT TIME ZONE 'Asia/Bangkok')::date + $1::int AND (f.warned IS NULL OR f.warned > $1) RETURNING f.permit_id, f.org_id, f.doc_no, b.name, to_char(f.valid_until, 'DD/MM/YYYY') AS until`, [d])).rows; n += rows.length; // eslint-disable-line no-await-in-loop
    for (const r of rows) await WN.add(c, { org: r.org_id }, { kind: 'market_fuel', id: r.permit_id }, d ? `เอกสารเชื้อเพลิงจะหมดอายุภายใน ${d} วัน` : 'เอกสารเชื้อเพลิงหมดอายุแล้ว หยุดขายอัตโนมัติ', `${r.name} ${r.doc_no} หมดอายุ ${r.until} — ส่งเอกสารใหม่ให้ทีมงานตรวจ`, '/inputsupplier/market.html#fuel'); // eslint-disable-line no-await-in-loop
  } return n;
}
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-fuel-permits', 6 * 3600e3, () => withSessionContext('platform', null, async (c) => { if ((await c.query(`SELECT to_regclass('market.fuel_permit') IS NOT NULL AS ok`)).rows[0].ok) await warn(c); }), { firstDelayMs: 95e3 }); // eslint-disable-line global-require
}
module.exports = { DOC_TH, types, deny, readProduct, checkPrice, checkQuote, expired, checkSend, proofOf, keepProof, closeRest, reprice, answerPrice, ofSale, permits, askPermit, withdrawPermit, branchMoved, teamList, decidePermit, MOVE, saveType, board, setPrices, warn, start };
