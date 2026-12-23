/**
 * บัญชีถังหมุนเวียนและเงินมัดจำ ช่วง 5 (grant_market_water_mk5.sql)
 *   หนึ่งบัญชี = ร้านเจ้าของถัง × ผู้ซื้อ × จุดรับของ × ชนิดถัง · ไม่หักข้ามร้านหรือข้ามจุดรับ
 *   onReceive()  ผู้ซื้อรับของ: ถังเพิ่มตามจำนวนที่รับจริง หักถังเปล่าที่ร้านนับได้ในเที่ยวเดียวกัน · เกิดครั้งเดียวต่อเที่ยว
 *   takeBack()   คืนหักชุดเก่าสุดก่อน ด้วยอัตรามัดจำเดิมของชุดนั้น · คืนเกินยอดค้างแยกไว้รอตรวจ
 *   claim() / answer() / decide()   เรื่องที่สองฝ่ายนับไม่ตรงกัน ยอดยกมา และถังหาย — ไม่เปลี่ยนยอดจนอีกฝ่ายตกลงหรือทีมงานตัดสิน
 *   pay() / decidePay()   เงินมัดจำโอนตรง ร้านเป็นผู้ถือ · คืนได้ไม่เกินที่รับไว้จริง
 * ยอดที่ต้องจ่ายหรือคืนคำนวณจากรายการเสมอ (v_tank_money) ไม่มีการเรียกเก็บซ้ำ · ไม่อยู่ในยอดขาย ค่าธรรมเนียม หรือส่วนแบ่ง
 * ลำดับการล็อก: คำสั่งซื้อ → บัญชีถัง (เรียงตาม account_id)
 */
const M = require('./marketCore');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M;
const sale = () => require('./marketSale'); // eslint-disable-line global-require
const whole = (v, f, o = {}) => num(v, f, { dp: 0, max: 100000, ...o });
const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const TH = { return: 'แจ้งว่าคืนถังแล้ว', over: 'คืนถังเกินยอดค้าง', opening: 'ยอดถังยกมา', lost: 'ถังหาย' };

const siteOf = (s) => (s.mode === 'pickup' ? { key: `branch:${s.branch_id}`, name: 'รับเองที่ร้าน' } : { key: `${Number(s.deliver_to.lat).toFixed(4)},${Number(s.deliver_to.lng).toFixed(4)}`, name: str(s.deliver_to.name || s.deliver_to.address).slice(0, 150) });
const tell = (c, a, to, title, body) => WN.add(c, to === 'seller' ? { org: a.org_id } : { [a.buyer_type === 'farmer' ? 'farmer' : 'org']: a.buyer_id }, { kind: 'market_tank', id: a.account_id }, title, body, to === 'seller' ? `/inputsupplier/market.html#tank=${a.account_id}` : '/market.html#tanks');
const note = (c, a, action, actor, detail = {}) => M.log(c, { org: a.org_id, subject: 'tank', id: a.account_id, action, detail: { name: a.buyer_name, ...detail }, actor });
const lockAcc = async (c, id) => (await c.query('SELECT * FROM market.tank_account WHERE account_id = $1 FOR UPDATE', [id])).rows[0];
async function account(c, { org, buyer, site, type }) {
  await c.query('INSERT INTO market.tank_account (org_id, buyer_type, buyer_id, buyer_name, site_key, site_name, type_id) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (org_id, buyer_type, buyer_id, site_key, type_id) DO NOTHING', [org, buyer.type, buyer.id, buyer.name, site.key, site.name, type]);
  return (await c.query('SELECT * FROM market.tank_account WHERE org_id = $1 AND buyer_type = $2 AND buyer_id = $3 AND site_key = $4 AND type_id = $5 FOR UPDATE', [org, buyer.type, buyer.id, site.key, type])).rows[0];
}
/** เปลี่ยนยอดถังหนึ่งรายการ · source ซ้ำ = ไม่ทำอีก (คืน null) */
async function event(c, a, { kind, qty, rate = null, source, sale_id = null, delivery_id = null, note: why = null, actor }) {
  if ((await c.query('SELECT 1 FROM market.tank_event WHERE account_id = $1 AND kind = $2 AND source_id = $3', [a.account_id, kind, source])).rowCount) return null;
  const add = kind === 'issue' || kind === 'opening'; const detail = []; let amount = 0;
  if (!add) {
    let left = qty; const layers = (await c.query('SELECT layer_id, rate::float8 AS rate, left_qty FROM market.tank_layer WHERE account_id = $1 AND left_qty > 0 ORDER BY layer_id FOR UPDATE', [a.account_id])).rows;
    for (const l of layers) { if (left <= 0) break; const k = Math.min(left, l.left_qty); left -= k; amount += k * l.rate; detail.push({ layer_id: Number(l.layer_id), rate: l.rate, qty: k }); await c.query('UPDATE market.tank_layer SET left_qty = left_qty - $2 WHERE layer_id = $1', [l.layer_id, k]); } // eslint-disable-line no-await-in-loop
    if (left > 0) fail(409, 'more_than_held', { held: a.qty });
  } else amount = qty * rate;
  const e = (await c.query('INSERT INTO market.tank_event (account_id, kind, qty, amount, sale_id, delivery_id, source_id, detail, note, actor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING event_id', [a.account_id, kind, add ? qty : -qty, Math.round((add ? amount : -amount) * 100) / 100, sale_id, delivery_id, source, JSON.stringify(detail), why, actor])).rows[0];
  if (add) await c.query('INSERT INTO market.tank_layer (account_id, event_id, rate, qty, left_qty) VALUES ($1, $2, $3, $4, $4)', [a.account_id, e.event_id, rate, qty]);
  await c.query('UPDATE market.tank_account SET qty = qty + $2, updated_at = now() WHERE account_id = $1', [a.account_id, add ? qty : -qty]); a.qty += add ? qty : -qty; return e.event_id;
}
const newClaim = async (c, a, x) => (await c.query('INSERT INTO market.tank_claim (account_id, kind, side, qty, rate, held, delivery_id, note, file_ids, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING claim_id', [a.account_id, x.kind, x.side, x.qty, x.rate ?? null, x.held ?? null, x.delivery_id || null, x.note || null, x.file_ids || [], x.actor])).rows[0].claim_id;
/** รับถังคืน: ไม่เกินยอดค้าง ส่วนเกินแยกไว้รอตรวจ */
async function takeBack(c, a, qty, x) {
  const ok = Math.min(qty, a.qty); if (ok > 0 && !await event(c, a, { kind: 'return', qty: ok, ...x })) return; if (qty > ok) await newClaim(c, a, { kind: 'over', side: 'buyer', qty: qty - ok, delivery_id: x.delivery_id, note: 'คืนเกินยอดค้างในบัญชี', actor: x.actor });
}

// ------------------------------------------------------------------ เที่ยวส่ง
/** จำนวนถังเปล่าที่ร้านนับได้ในเที่ยวนี้ · v = [{ type_id, qty, bad, note }] */
async function readBack(c, s, v) {
  const list = Array.isArray(v) ? v : []; if (!list.length) return null; if (list.length > 20) bad('tanks'); const ok = new Set((await typesOf(c, s)).map((t) => t.type_id)); const out = {};
  for (const x of list) { const id = str(x && x.type_id); if (!ok.has(id) || out[id]) bad('tanks'); out[id] = { qty: whole(x.qty ?? 0, 'tank_qty'), bad: whole(x.bad ?? 0, 'tank_bad'), note: text(x.note, 'tank_note', Number(x.bad) > 0 ? 3 : 0, 300) }; }
  return out;
}
/** ชนิดถังที่เกี่ยวกับคำสั่งซื้อนี้: ในรายการสินค้า และที่ค้างอยู่ ณ จุดรับเดียวกัน */
const typesOf = async (c, s) => (await c.query(`SELECT t.type_id, t.name, t.rate::float8 AS rate, COALESCE(a.qty, 0) AS held, a.account_id, (SELECT COALESCE(sum((l.qty - l.dropped_qty) * l.tank_per_unit), 0)::int FROM market.sale_line l WHERE l.sale_id = $1 AND l.tank_type_id = t.type_id) AS in_order
   FROM market.tank_type t LEFT JOIN market.tank_account a ON a.type_id = t.type_id AND a.buyer_type = $3 AND a.buyer_id = $4 AND a.site_key = $5 WHERE t.org_id = $2 AND (a.qty > 0 OR EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = $1 AND l.tank_type_id = t.type_id)) ORDER BY t.name`, [s.sale_id, s.seller_org_id, s.buyer_type, s.buyer_id, siteOf(s).key])).rows;
/** got = Map(line_id → { ok }) · said = จำนวนที่ผู้ซื้อบอกว่าคืน [{ type_id, qty }] (ไม่ส่ง = ใช้ตามร้าน) */
async function onReceive(c, s, d, got, said, actor) {
  const types = await typesOf(c, s); if (!types.length) return; const lines = (await c.query('SELECT line_id, tank_type_id, tank_per_unit, tank_rate::float8 AS rate FROM market.sale_line WHERE sale_id = $1 AND tank_type_id IS NOT NULL', [s.sale_id])).rows;
  const site = siteOf(s); const buyer = { type: s.buyer_type, id: s.buyer_id, name: s.buyer_name }; const claims = new Map(); for (const x of Array.isArray(said) ? said : []) { const id = str(x && x.type_id); if (!types.some((t) => t.type_id === id)) bad('tanks'); claims.set(id, whole(x.qty ?? 0, 'tank_qty')); }
  const accs = []; for (const t of types) accs.push([t, await account(c, { org: s.seller_org_id, buyer, site, type: t.type_id })]); // eslint-disable-line no-await-in-loop
  for (const [t, a] of accs) {
    /* eslint-disable no-await-in-loop */
    const x = { sale_id: s.sale_id, delivery_id: d.delivery_id, actor }; let issued = 0;
    for (const l of lines.filter((z) => z.tank_type_id === t.type_id && got.has(z.line_id))) { const n = Math.round(got.get(l.line_id).ok * l.tank_per_unit); if (n > 0) { issued += n; await event(c, a, { kind: 'issue', qty: n, rate: l.rate, source: `dl:${d.delivery_id}:${l.line_id}`, ...x }); } }
    const seller = (d.tank_back || {})[t.type_id]; const mine = claims.get(t.type_id); const counted = seller ? seller.qty : 0;
    if (counted > 0) await takeBack(c, a, counted, { source: `dl:${d.delivery_id}`, ...x }); if (seller && seller.bad > 0) await newClaim(c, a, { kind: 'return', side: 'buyer', qty: seller.bad, delivery_id: d.delivery_id, note: `ร้านแจ้งว่าถังมีปัญหา: ${seller.note}`.slice(0, 500), actor });
    const more = (mine || 0) - counted - (seller ? seller.bad : 0); if (more > 0) { await newClaim(c, a, { kind: 'return', side: 'buyer', qty: more, delivery_id: d.delivery_id, note: seller ? `ผู้ซื้อแจ้งคืน ${mine} ร้านนับได้ ${counted + seller.bad}` : 'ผู้ซื้อแจ้งคืน ร้านยังไม่ได้นับ', actor }); await tell(c, a, 'seller', 'ตรวจจำนวนถังคืน', `${s.sale_no} ${s.buyer_name} แจ้งคืน${t.name} ${mine} ใบ`); }
    if (issued || counted) await note(c, a, 'delivery', actor, { sale: s.sale_no, out: issued, back: counted, left: a.qty });
    /* eslint-enable no-await-in-loop */
  }
}
/** ผู้ซื้อคืนสินค้าทั้งถัง และร้านรับของกลับแล้ว */
async function onGoodsBack(c, s, id, agreed, actor) {
  const lines = (await c.query('SELECT line_id, tank_type_id, tank_per_unit FROM market.sale_line WHERE sale_id = $1 AND tank_type_id IS NOT NULL ORDER BY tank_type_id', [s.sale_id])).rows;
  for (const l of lines) { const g = agreed.find((z) => z.line_id === l.line_id); const n = g ? Math.round(g.qty * l.tank_per_unit) : 0; if (!n) continue; const a = await account(c, { org: s.seller_org_id, buyer: { type: s.buyer_type, id: s.buyer_id, name: s.buyer_name }, site: siteOf(s), type: l.tank_type_id }); await takeBack(c, a, n, { source: `ch:${id}:${l.line_id}`, sale_id: s.sale_id, note: 'คืนสินค้าทั้งถัง', actor }); } // eslint-disable-line no-await-in-loop, no-continue
}

// ------------------------------------------------------------------ เรื่องที่รอตรวจ
const claimOf = async (c, id) => { const k = isUuid(id) ? (await c.query('SELECT * FROM market.tank_claim WHERE claim_id = $1', [id])).rows[0] : null; if (!k) fail(404, 'claim_not_found'); const a = await lockAcc(c, k.account_id); return { a, k: (await c.query('SELECT * FROM market.tank_claim WHERE claim_id = $1 FOR UPDATE', [id])).rows[0] }; };
async function settleClaim(c, a, k, ok, answer, by, actor) {
  await c.query(`UPDATE market.tank_claim SET status = $2, ok_qty = $3, answer = $4, decided_by = $5, decided_at = now() WHERE claim_id = $1`, [k.claim_id, ok > 0 ? 'accepted' : 'declined', ok, answer, by]); const x = { source: `cl:${k.claim_id}`, delivery_id: k.delivery_id, actor, note: answer ? answer.slice(0, 300) : null };
  if (ok > 0) {
    if (k.kind === 'opening') { await event(c, a, { kind: 'opening', qty: ok, rate: Number(k.rate), ...x }); if (Number(k.held) > 0) await c.query(`INSERT INTO market.tank_pay (account_id, kind, amount, method, paid_on, status, created_by, decided_by, decided_at) VALUES ($1, 'opening', $2, 'opening', (now() AT TIME ZONE 'Asia/Bangkok')::date, 'confirmed', $3, $3, now())`, [a.account_id, k.held, actor]); } else if (ok > a.qty) fail(409, 'more_than_held', { held: a.qty }); else await event(c, a, { kind: k.kind === 'lost' ? 'lost' : 'return', qty: ok, ...x });
  }
  await note(c, a, `claim_${ok > 0 ? 'ok' : 'no'}`, actor, { kind: k.kind, qty: ok, reason: answer });
}
/** ผู้แจ้ง: ผู้ซื้อ return | lost · ร้าน opening | lost */
async function claim(c, a, side, b, actor, files = []) {
  const kind = str(b.kind); if (!(side === 'buyer' ? ['return', 'lost'] : ['opening', 'lost']).includes(kind)) bad('kind'); const qty = whole(b.qty, 'qty', { min: 1 }); const why = text(b.note, 'note', kind === 'opening' ? 0 : 3, 500);
  if (kind === 'opening') { if ((await c.query('SELECT 1 FROM market.tank_event WHERE account_id = $1', [a.account_id])).rowCount) fail(409, 'account_used'); } else if (qty > a.qty) fail(409, 'more_than_held', { held: a.qty });
  const rate = kind === 'opening' ? num(b.rate, 'rate', { dp: 2, max: 1e6 }) : null; const held = kind === 'opening' ? num(b.held ?? 0, 'held', { dp: 2, max: 1e9 }) : null; if (held !== null && held > qty * rate) bad('held');
  const id = await newClaim(c, a, { kind, side, qty, rate, held, note: why, file_ids: files, actor }).catch((e) => { if (e.code === '23505') fail(409, 'opening_exists'); throw e; });
  await tell(c, a, side === 'buyer' ? 'seller' : 'buyer', TH[kind], `${a.site_name} ${qty} ใบ${kind === 'opening' ? ` มัดจำที่รับไว้ ${baht(held)} บาท` : ''} — ตรวจแล้วตอบ`); return id;
}
async function answer(c, id, side, b, actor, own) {
  const { a, k } = await claimOf(c, id); if (!own(a)) fail(404, 'claim_not_found'); const act = str(b.action);
  if (act === 'withdraw') { if (k.side !== side || k.delivery_id) fail(403, 'not_your_request'); if (k.status !== 'open') fail(409, 'claim_closed'); await c.query(`UPDATE market.tank_claim SET status = 'withdrawn', decided_by = $2, decided_at = now() WHERE claim_id = $1`, [id, side]); return a; }
  if (act === 'escalate') {
    if (k.side !== side || !['open', 'declined', 'accepted'].includes(k.status) || String(k.decided_by).startsWith('team:') || (k.status === 'accepted' && k.ok_qty >= k.qty)) fail(409, 'claim_closed'); const st = await sale().setting(c); if (k.status === 'open' && Date.now() - k.created_at < st.answer_days * 864e5) fail(409, 'too_early', { days: st.answer_days });
    // ตกลงบางส่วนแล้ว: ส่งเฉพาะส่วนที่ยังไม่ตรงกันเป็นเรื่องใหม่
    if (k.status === 'accepted') { const rest = k.qty - k.ok_qty; if ((await c.query(`SELECT 1 FROM market.tank_claim WHERE account_id = $1 AND note LIKE $2`, [a.account_id, `ส่วนที่เหลือของ ${k.claim_id}%`])).rowCount) fail(409, 'claim_closed'); const n = await newClaim(c, a, { kind: k.kind, side: k.side, qty: rest, rate: k.rate, delivery_id: k.delivery_id, note: `ส่วนที่เหลือของ ${k.claim_id} — ${k.note || ''}`.slice(0, 500), file_ids: k.file_ids, actor }); await c.query(`UPDATE market.tank_claim SET status = 'escalated' WHERE claim_id = $1`, [n]); } else await c.query(`UPDATE market.tank_claim SET status = 'escalated', decided_at = NULL, decided_by = NULL, ok_qty = NULL WHERE claim_id = $1`, [id]);
    await note(c, a, 'escalated', actor, { kind: k.kind }); return a;
  }
  if (k.status !== 'open') fail(409, 'claim_closed'); if (k.side === side) fail(403, 'not_your_request'); const ok = k.kind === 'opening' ? (b.ok === true ? k.qty : 0) : whole(b.ok_qty, 'ok_qty', { max: k.qty }); const why = text(b.answer, 'answer', ok < k.qty ? 3 : 0, 500);
  await settleClaim(c, a, k, ok, why, side, actor); await tell(c, a, k.side, ok >= k.qty ? 'ตกลงเรื่องถังแล้ว' : ok ? 'ตกลงเรื่องถังบางส่วน' : 'ไม่ตกลงเรื่องถัง', `${TH[k.kind]} ${k.qty} ใบ ตกลง ${ok} ใบ${why ? ` — ${why}` : ''}`); return a;
}
async function decide(c, id, b, by) {
  const { a, k } = await claimOf(c, id); if (k.status !== 'escalated') fail(409, 'claim_closed'); const ok = whole(b.ok_qty, 'ok_qty', { max: k.qty }); const why = text(b.answer, 'answer', 3, 500); await settleClaim(c, a, k, ok, why, `team:${by}`, `team:${by}`); for (const to of ['buyer', 'seller']) await tell(c, a, to, 'ทีมงาน AgroLink ตัดสินเรื่องถังแล้ว', `${TH[k.kind]} ${k.qty} ใบ ให้ ${ok} ใบ — ${why}`); // eslint-disable-line no-await-in-loop
}
/** ทีมงานกลับรายการที่บันทึกผิด: สร้างรายการตรงข้าม ไม่ลบของเดิม */
async function reverse(c, eventId, b, by) {
  const e = isUuid(eventId) ? (await c.query('SELECT * FROM market.tank_event WHERE event_id = $1', [eventId])).rows[0] : null; if (!e || e.kind === 'reversal') fail(404, 'event_not_found'); const a = await lockAcc(c, e.account_id); const why = text(b.reason, 'reason', 5, 300); if ((await c.query('SELECT 1 FROM market.tank_event WHERE reversal_of = $1', [e.event_id])).rowCount) fail(409, 'already_reversed');
  if (e.qty > 0) { const l = (await c.query('UPDATE market.tank_layer SET left_qty = 0 WHERE event_id = $1 AND left_qty = qty RETURNING layer_id', [e.event_id])).rowCount; if (!l) fail(409, 'layer_used'); } else for (const d of e.detail) await c.query('UPDATE market.tank_layer SET left_qty = left_qty + $2 WHERE layer_id = $1', [d.layer_id, d.qty]); // eslint-disable-line no-await-in-loop
  if (e.kind === 'lost') fail(409, 'lost_final'); if (e.kind === 'opening') await c.query(`UPDATE market.tank_pay SET status = 'rejected', reason = $2, decided_by = $3, decided_at = now() WHERE account_id = $1 AND kind = 'opening' AND status = 'confirmed'`, [a.account_id, why, `team:${by}`]); await c.query(`INSERT INTO market.tank_event (account_id, kind, qty, amount, sale_id, delivery_id, source_id, reversal_of, note, actor) VALUES ($1, 'reversal', $2, $3, $4, $5, $6, $7, $8, $9)`, [a.account_id, -e.qty, -Number(e.amount), e.sale_id, e.delivery_id, `rv:${e.event_id}`, e.event_id, why, `team:${by}`]);
  await c.query('UPDATE market.tank_account SET qty = qty - $2, updated_at = now() WHERE account_id = $1', [a.account_id, e.qty]); await note(c, a, 'reversed', `team:${by}`, { qty: -e.qty, reason: why }); for (const to of ['buyer', 'seller']) await tell(c, a, to, 'ทีมงานแก้ยอดถัง', `${a.site_name} ${-e.qty > 0 ? '+' : ''}${-e.qty} ใบ — ${why}`); return a.account_id; // eslint-disable-line no-await-in-loop
}
/** ร้านรับถังคืนโดยไม่มีของไปส่ง */
async function back(c, a, b, actor) {
  const qty = whole(b.qty ?? 0, 'tank_qty'); const broken = whole(b.bad ?? 0, 'tank_bad'); const why = text(b.note, 'tank_note', broken ? 3 : 0, 300); if (!qty && !broken) bad('tank_qty'); const rid = str(b.request_id); if (!/^[\w.-]{8,80}$/.test(rid)) bad('request_id');
  if ((await c.query('SELECT 1 FROM market.tank_event WHERE account_id = $1 AND source_id = $2', [a.account_id, `rq:${rid}`])).rowCount) return; if (qty) await takeBack(c, a, qty, { source: `rq:${rid}`, note: why, actor }); if (broken) await newClaim(c, a, { kind: 'return', side: 'buyer', qty: broken, note: `ร้านแจ้งว่าถังมีปัญหา: ${why}`, actor });
  await note(c, a, 'back', actor, { qty, bad: broken, left: a.qty }); await tell(c, a, 'buyer', 'ร้านรับถังคืนแล้ว', `${a.site_name} ${qty} ใบ เหลือค้าง ${a.qty} ใบ${broken ? ` · รอตรวจ ${broken} ใบ` : ''}`);
}

// ------------------------------------------------------------------ เงินมัดจำ
const moneyOf = async (c, id) => (await c.query('SELECT qty, required::float8 AS required, held::float8 AS held, due::float8 AS due, wait_pay::float8 AS wait_pay, wait_refund::float8 AS wait_refund FROM market.v_tank_money WHERE account_id = $1', [id])).rows[0];
const cents = (n) => Math.round(n * 100) / 100;
function readPay(b) {
  const method = str(b.method) || 'transfer'; if (!['transfer', 'cash'].includes(method)) bad('method'); const ref = text(b.bank_ref, 'bank_ref', method === 'cash' ? 0 : 3, 80); const on = str(b.paid_on) || sale().today(); if (!M.isDate(on) || on > sale().today()) bad('paid_on'); return { method, ref, on };
}
async function addPay(c, a, kind, amount, p, { side, saleId = null, paymentId = null, actor, sure = null }) {
  const got = sure === null ? (kind === 'pay') === (side === 'seller') : sure;
  return (await c.query(`INSERT INTO market.tank_pay (account_id, kind, amount, method, paid_on, bank_ref, status, sale_id, payment_id, created_by, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $7 = 'confirmed' THEN now() END) RETURNING pay_id`, [a.account_id, kind, amount, p.method, p.on, p.ref, got ? 'confirmed' : 'reported', saleId, paymentId, actor, got ? actor : null]).catch((e) => { if (e.code === '23505') fail(409, 'payment_repeated'); throw e; })).rows[0].pay_id;
}
/** ผู้ซื้อจ่ายมัดจำเพิ่ม (กระจายตามบัญชีที่ค้าง) หรือร้านคืนมัดจำ · accounts ล็อกแล้ว */
async function pay(c, accounts, side, b, actor, { saleId = null, paymentId = null, sure = null } = {}) {
  const kind = str(b.kind) || 'pay'; if (!['pay', 'refund'].includes(kind)) bad('kind'); const p = readPay(b); let left = num(b.amount, 'amount', { dp: 2, above: true }); const rooms = [];
  for (const a of accounts) { const m = await moneyOf(c, a.account_id); const room = cents(kind === 'pay' ? m.due - m.wait_pay : -m.due - m.wait_refund); if (room > 0) rooms.push([a, room]); } // eslint-disable-line no-await-in-loop
  const max = cents(rooms.reduce((n, [, r]) => n + r, 0)); if (left > max) fail(409, 'more_than_due', { due: Math.max(max, 0) }); const out = [];
  for (const [a, r] of rooms) { if (left <= 0) break; const k = cents(Math.min(left, r)); left = cents(left - k); out.push(await addPay(c, a, kind, k, p, { side, saleId, paymentId, actor, sure })); await note(c, a, kind === 'pay' ? 'deposit_paid' : 'deposit_refund', actor, { amount: k }); } // eslint-disable-line no-await-in-loop
  const by = sure === null ? (kind === 'pay') === (side === 'seller') : sure; if (!by && !paymentId) await tell(c, accounts[0], side === 'buyer' ? 'seller' : 'buyer', kind === 'pay' ? 'ผู้ซื้อแจ้งโอนมัดจำถัง' : 'ร้านแจ้งคืนมัดจำถัง', `${baht(b.amount)} บาท — ตรวจบัญชีแล้วยืนยัน`); return out;
}
async function decidePay(c, id, side, ok, b, actor, own) {
  const p = isUuid(id) ? (await c.query('SELECT * FROM market.tank_pay WHERE pay_id = $1', [id])).rows[0] : null; const a = p && await lockAcc(c, p.account_id); if (!p || !own(a)) fail(404, 'payment_not_found'); if (p.kind === 'opening' || (p.kind === 'pay') !== (side === 'seller')) fail(403, 'receiver_only'); if (p.payment_id) fail(409, 'paid_with_order'); const now = (await c.query('SELECT status FROM market.tank_pay WHERE pay_id = $1 FOR UPDATE', [id])).rows[0].status; if (now !== 'reported') { if (ok && now === 'confirmed') return a; fail(409, 'payment_decided', { status: now }); }
  const why = ok ? null : text(b.reason, 'reason', 3, 300); await c.query('UPDATE market.tank_pay SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE pay_id = $1', [id, ok ? 'confirmed' : 'rejected', why, actor]);
  await tell(c, a, side === 'seller' ? 'buyer' : 'seller', ok ? 'ผู้รับยืนยันเงินมัดจำแล้ว' : 'ผู้รับไม่พบยอดมัดจำ', `${baht(p.amount)} บาท${why ? ` — ${why}` : ''}`); return a;
}
/** สลิปเดียวจ่ายทั้งค่าสินค้าและมัดจำ: ตัดสินพร้อมกัน */
const follow = (c, paymentId, ok, reason, actor) => c.query(`UPDATE market.tank_pay SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE payment_id = $1 AND status = 'reported'`, [paymentId, ok ? 'confirmed' : 'rejected', reason, actor]);
const accountsOf = async (c, s) => (await c.query('SELECT * FROM market.tank_account WHERE org_id = $1 AND buyer_type = $2 AND buyer_id = $3 AND site_key = $4 ORDER BY account_id FOR UPDATE', [s.seller_org_id, s.buyer_type, s.buyer_id, siteOf(s).key])).rows;

// ------------------------------------------------------------------ มุมมอง
const ACC = `SELECT a.account_id, a.org_id, o.org_name AS seller, a.buyer_type, a.buyer_id, a.buyer_name, a.site_name, a.type_id, t.name AS type_name, t.use, t.rate::float8 AS rate, m.qty, m.required::float8 AS required, m.held::float8 AS held, m.due::float8 AS due, m.wait_pay::float8 AS wait_pay, m.wait_refund::float8 AS wait_refund, a.updated_at,
    (SELECT count(*)::int FROM market.tank_claim k WHERE k.account_id = a.account_id AND k.status IN ('open', 'escalated')) AS claims FROM market.tank_account a JOIN market.tank_type t USING (type_id) JOIN market.v_tank_money m USING (account_id) JOIN identity.organization o ON o.org_id = a.org_id`;
async function detail(c, id) {
  const a = (await c.query(`${ACC} WHERE a.account_id = $1`, [id])).rows[0]; const q = async (s) => (await c.query(s, [id])).rows;
  return { ...a, layers: await q('SELECT rate::float8 AS rate, sum(left_qty)::int AS qty FROM market.tank_layer WHERE account_id = $1 AND left_qty > 0 GROUP BY rate ORDER BY rate'), events: (await q(`SELECT e.event_id, e.kind, e.qty, e.amount::float8 AS amount, e.note, e.created_at, s.sale_no, e.sale_id, EXISTS (SELECT 1 FROM market.tank_event r WHERE r.reversal_of = e.event_id) AS reversed FROM market.tank_event e LEFT JOIN market.sale s USING (sale_id) WHERE e.account_id = $1 ORDER BY e.created_at DESC, e.kind LIMIT 200`)),
    pays: await q(`SELECT pay_id, kind, amount::float8 AS amount, method, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, bank_ref, status, reason, payment_id IS NOT NULL AS with_order, sale_id, created_at FROM market.tank_pay WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100`), claims_list: await q('SELECT claim_id, kind, side, qty, rate::float8 AS rate, held::float8 AS held, note, file_ids, status, ok_qty, answer, decided_by, delivery_id IS NULL AS can_withdraw, created_at, decided_at FROM market.tank_claim WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100') };
}
/** ส่วนถังในหน้าคำสั่งซื้อ */
async function ofSale(c, s) {
  const types = await typesOf(c, s); if (!types.length) return null; const acc = types.map((t) => t.account_id).filter(Boolean); const m = acc.length ? (await c.query('SELECT account_id, due::float8 AS due, wait_pay::float8 AS wait_pay FROM market.v_tank_money WHERE account_id = ANY($1::uuid[])', [acc])).rows : [];
  const ev = (await c.query('SELECT a.type_id, e.delivery_id, e.kind, sum(e.qty)::int AS qty FROM market.tank_event e JOIN market.tank_account a USING (account_id) WHERE e.sale_id = $1 GROUP BY 1, 2, 3', [s.sale_id])).rows; const due = cents(m.reduce((n, x) => n + Math.max(x.due - x.wait_pay, 0), 0));
  return { types: types.map((t) => ({ ...t, due: (m.find((x) => x.account_id === t.account_id) || {}).due || 0 })), due, waiting: cents(m.reduce((n, x) => n + x.wait_pay, 0)), events: ev };
}
module.exports = { TH, siteOf, account, lockAcc, event, takeBack, readBack, typesOf, onReceive, onGoodsBack, claim, claimOf, answer, decide, reverse, back, pay, decidePay, follow, accountsOf, moneyOf, ACC, detail, ofSale };
