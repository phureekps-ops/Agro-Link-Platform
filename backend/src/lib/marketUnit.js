/**
 * เลขเครื่อง ประกัน และเคลม ช่วง 7 (grant_market_appliance_mk7.sql) — ใช้กับหมวดที่ category.serials = true
 *   prep()        เลขเครื่องที่เตรียมส่งของบรรทัดนี้ (แทนชุดเดิมทั้งชุด) · เลขซ้ำตามผู้ผลิต + รุ่น + เลข ถูกปฏิเสธ แม้เป็นคนละร้าน
 *   load()        ของออกจากร้าน: ต้องมีเลขครบตามจำนวน · tally()/landed() ผู้ซื้อตรวจเลขทีละเครื่องตอนรับ
 *   เครื่องที่กลับมา (ไม่รับ · คืน · เคลม) ขายต่อไม่ได้จนกว่า inspect() ผ่าน จึงคืนยอดเข้าล็อต
 *   ประกัน       ตัวเครื่องกับงานติดตั้งแยกกัน เงื่อนไขมาจากสำเนาตอนสั่งซื้อ · starts() เริ่มนับ
 *   claim()       แจ้งเคลม → take() → decide() ซ่อม (ช่างไป/ที่ร้าน) เปลี่ยน คืนเงิน หรือไม่รับ → fixed() → confirm() · escalate() ให้ทีมงานตัดสิน
 * ลำดับการล็อก: คำสั่งซื้อ → เครื่อง → ล็อต
 */
const M = require('./marketCore');

const { fail, bad, str, text, isUuid } = M;
const sale = () => require('./marketSale'); // eslint-disable-line global-require
const work = () => require('./marketJob'); // eslint-disable-line global-require
const REMEDY = { visit: 'ส่งช่างไปซ่อม', shop: 'ซ่อมที่ร้าน', replace: 'เปลี่ยนเครื่อง', refund: 'รับคืนและคืนเงิน' };
const LIVE_CLAIM = ['open', 'review', 'approved', 'fixed', 'escalated'];
const key = (v) => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-_/.]/g, '');
const serialLines = async (c, s) => new Map((await c.query('SELECT line_id, product_id, name, unit, brand, model, warranty, service, (qty - moving_qty - accepted_qty - dropped_qty)::float8 AS "left" FROM market.sale_line WHERE sale_id = $1 AND serials', [s.sale_id])).rows.map((l) => [l.line_id, l]));
const unitOf = async (c, id, where = 'true', args = []) => (isUuid(id) ? (await c.query(`SELECT * FROM market.unit WHERE unit_id = $1 AND ${where} FOR UPDATE`, [id, ...args])).rows[0] : null) || fail(404, 'unit_not_found');

// ------------------------------------------------------------------ เงื่อนไขของสินค้า
/** อ่านฟอร์มสินค้า: รุ่น บริการติดตั้ง ประกัน · หมวดที่ไม่บันทึกเลขเครื่องไม่มีส่วนนี้ */
function readTerms(b, on) {
  if (!on) return { model: null, service: null, warranty: null };
  const { num } = M; const model = text(b.model, 'model', 1, 80); const v = b.service && typeof b.service === 'object' ? b.service : null; const w = b.warranty && typeof b.warranty === 'object' ? b.warranty : null; let service = null; let warranty = null;
  if (v) { const skill = str(v.skill); if (!work().SKILLS[skill]) bad('skill'); service = { fee: num(v.fee, 'install_fee', { dp: 2, max: 1e6 }), minutes: num(v.minutes, 'install_minutes', { dp: 0, min: 15, max: 720 }), skill, incl: text(v.incl, 'install_incl', 3, 500), months: num(v.months, 'install_months', { dp: 0, max: 120, required: false }) || 0 }; }
  if (w) { const by = str(w.by); const start = str(w.start) || 'received'; const swap = str(w.swap) || 'keep'; if (!['maker', 'seller'].includes(by)) bad('warranty_by'); if (!['received', 'installed'].includes(start)) bad('warranty_start'); if (!['keep', 'new'].includes(swap)) bad('warranty_swap'); warranty = { by, name: text(w.name, 'warranty_name', 2, 120), months: num(w.months, 'warranty_months', { dp: 0, min: 1, max: 240 }), start, swap, terms: text(w.terms, 'warranty_terms', 0, 1000) }; }
  return { model, service, warranty };
}

// ------------------------------------------------------------------ เลขเครื่อง
function readSerials(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/)).map((x) => str(x)).filter(Boolean); if (list.length > 500) bad('serials'); const seen = new Set();
  return list.map((serial) => { const k = key(serial); if (k.length < 4 || serial.length > 60 || !/^[\p{L}\p{N}]+$/u.test(k)) bad('serials', { serial }); if (seen.has(k)) fail(409, 'serial_repeated', { serial }); seen.add(k); return { serial, k }; });
}
/** จองเลขให้บรรทัดนี้ · เลขที่เคยตรวจสภาพผ่านของร้านเดียวกันใช้ซ้ำได้ */
async function claimSerial(c, s, line, { serial, k }, set = {}) {
  const status = set.status || 'ready'; const old = (await c.query('SELECT * FROM market.unit WHERE maker_key = $1 AND model_key = $2 AND serial_key = $3 FOR UPDATE', [key(line.brand), key(line.model), k])).rows[0];
  if (old) {
    if (old.org_id !== s.seller_org_id || old.product_id !== line.product_id || old.status !== 'stock') { if (old.org_id === s.seller_org_id && ['back', 'checking'].includes(old.status)) fail(409, 'serial_not_checked', { serial }); fail(409, 'serial_used', { serial }); }
    return (await c.query(`UPDATE market.unit SET status = $2, sale_id = $3, line_id = $4, delivery_id = NULL, owned_on = NULL, back_from = NULL, replaces = $5, updated_at = now() WHERE unit_id = $1 RETURNING *`, [old.unit_id, status, s.sale_id, line.line_id, set.replaces || null])).rows[0];
  }
  const u = (await c.query(`INSERT INTO market.unit (org_id, product_id, brand, model, serial_no, maker_key, model_key, serial_key, status, sale_id, line_id, replaces) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT ON CONSTRAINT unit_serial_once DO NOTHING RETURNING *`, [s.seller_org_id, line.product_id, line.brand, line.model, serial, key(line.brand), key(line.model), k, status, s.sale_id, line.line_id, set.replaces || null])).rows[0];
  if (!u) fail(409, 'serial_used', { serial }); await M.log(c, { org: s.seller_org_id, branch: s.branch_id, subject: 'unit', id: u.unit_id, action: 'added', detail: { name: serial, ref: s.sale_no }, actor: set.actor || 'system' }); return u;
}
const freeReady = async (c, u) => { const used = (await c.query('SELECT 1 FROM market.delivery_unit WHERE unit_id = $1 UNION ALL SELECT 1 FROM market.warranty WHERE unit_id = $1 LIMIT 1', [u.unit_id])).rowCount; if (used) await c.query(`UPDATE market.unit SET status = 'stock', sale_id = NULL, line_id = NULL, updated_at = now() WHERE unit_id = $1`, [u.unit_id]); else await c.query('DELETE FROM market.unit WHERE unit_id = $1', [u.unit_id]); };
/** ชุดเลขที่เตรียมส่งของบรรทัด = รายการที่ส่งมา ไม่มากกว่าของที่รอส่ง */
async function prep(c, s, lineId, serials, actor) {
  const S = sale(); S.needConfirmed(s); const line = (await serialLines(c, s)).get(str(lineId)) || fail(409, 'no_serials', {}); const want = readSerials(serials); if (want.length > line.left) fail(409, 'more_than_left', { name: line.name, left: line.left });
  const rd = await S.roundOf(c, s); if (rd && rd.ready_at) fail(409, 'in_round', { round_no: rd.round_no });
  const now = (await c.query(`SELECT * FROM market.unit WHERE line_id = $1 AND status = 'ready' FOR UPDATE`, [line.line_id])).rows; const keep = new Set(want.map((w) => w.k)); for (const u of now) if (!keep.has(u.serial_key)) await freeReady(c, u); // eslint-disable-line no-await-in-loop
  for (const w of want.slice().sort((a, b) => (a.k < b.k ? -1 : 1))) if (!now.some((u) => u.serial_key === w.k)) await claimSerial(c, s, line, w, { actor }); // eslint-disable-line no-await-in-loop
}
/** เลขที่กรอกพร้อมบันทึกส่ง: b.serials = [{ line_id, serials }] */
async function prepSend(c, s, b, want, actor) {
  const lines = await serialLines(c, s); for (const w of want) { if (!lines.has(w.line.line_id)) continue; if (!Number.isInteger(w.qty)) bad('qty'); const x = (Array.isArray(b.serials) ? b.serials : []).find((y) => y && str(y.line_id) === w.line.line_id); if (x) { await prep(c, s, w.line.line_id, x.serials, actor); } } // eslint-disable-line no-await-in-loop, no-continue
}
/** ก่อนส่งหรือแพ็กเข้ารอบ: เลขครบตามจำนวนหรือไม่ · want = [{ line_id, qty }] */
async function enough(c, s, want) {
  const lines = await serialLines(c, s); for (const w of want) { const l = lines.get(w.line_id); if (!l || !w.qty) continue; const have = (await c.query(`SELECT count(*)::int AS n FROM market.unit WHERE line_id = $1 AND status = 'ready'`, [l.line_id])).rows[0].n; if (have < w.qty) fail(409, 'serial_required', { name: l.name, line_id: l.line_id, need: w.qty, have }); if (!Number.isInteger(w.qty)) bad('qty'); } // eslint-disable-line no-await-in-loop, no-continue
}
/** ของออกจากร้าน: ผูกเลขกับเที่ยวและล็อต · out = [{ line_id, lot_id, qty }] */
async function load(c, s, deliveryId, out) {
  const lines = await serialLines(c, s); const mine = out.filter((o) => lines.has(o.line_id)); if (!mine.length) return; const sum = new Map(); for (const o of mine) sum.set(o.line_id, (sum.get(o.line_id) || 0) + o.qty); await enough(c, s, [...sum].map(([line_id, qty]) => ({ line_id, qty })));
  /* eslint-disable no-await-in-loop */
  for (const o of mine) {
    for (const u of (await c.query(`SELECT unit_id, serial_no FROM market.unit WHERE line_id = $1 AND status = 'ready' ORDER BY created_at, serial_key LIMIT $2 FOR UPDATE`, [o.line_id, o.qty])).rows) {
      await c.query(`UPDATE market.unit SET status = 'sent', delivery_id = $2, lot_id = $3, updated_at = now() WHERE unit_id = $1`, [u.unit_id, deliveryId, o.lot_id]); await c.query('INSERT INTO market.delivery_unit (delivery_id, unit_id, line_id, serial_no) VALUES ($1, $2, $3, $4)', [deliveryId, u.unit_id, o.line_id, u.serial_no]);
    }
  }
  /* eslint-enable no-await-in-loop */
}
/** ตอนรับของ: ผลรายเครื่อง → จำนวนรายบรรทัด · b.units = [{ unit_id, result }] ไม่ส่งมา = รับครบทุกเครื่องเมื่อจำนวนตรงกัน */
async function tally(c, d, side, b, back) {
  const rows = (await c.query('SELECT x.unit_id, x.line_id, x.serial_no FROM market.delivery_unit x WHERE x.delivery_id = $1 ORDER BY x.unit_id', [d.delivery_id])).rows; if (!rows.length) return null; const told = new Map((Array.isArray(b.units) ? b.units : []).map((u) => [str(u && u.unit_id), str(u && u.result)])); const by = new Map(); const results = new Map();
  for (const r of rows) {
    let v = back ? 'rejected' : side === 'seller' ? 'accepted' : told.get(r.unit_id); if (!v) { const l = (Array.isArray(b.lines) ? b.lines : []).find((x) => x && str(x.line_id) === r.line_id); if (l && Number(l.accepted) === rows.filter((x) => x.line_id === r.line_id).length) v = 'accepted'; else fail(400, 'unit_result_required', { serial: r.serial_no }); }
    if (!['accepted', 'rejected', 'missing'].includes(v)) bad('units'); results.set(r.unit_id, v); const t = by.get(r.line_id) || { accepted: 0, rejected: 0, missing: 0 }; t[v] += 1; by.set(r.line_id, t);
  }
  return { by, results };
}
async function landed(c, s, d, t) {
  if (!t) return; const today = sale().today(); const lines = await serialLines(c, s);
  /* eslint-disable no-await-in-loop */
  for (const [id, v] of t.results) {
    await c.query('UPDATE market.delivery_unit SET result = $3 WHERE delivery_id = $1 AND unit_id = $2', [d.delivery_id, id, v]); const u = (await c.query(`UPDATE market.unit SET status = $2, owned_on = $3, back_from = $4, updated_at = now() WHERE unit_id = $1 RETURNING *`, [id, { accepted: 'owned', rejected: 'checking', missing: 'lost' }[v], v === 'accepted' ? today : null, v === 'rejected' ? 'reject' : null])).rows[0];
    if (v === 'accepted') await cover(c, s, u, lines.get(u.line_id), today);
  }
  /* eslint-enable no-await-in-loop */
}

// ------------------------------------------------------------------ ประกัน
const addWarranty = (c, u, s, coverage, provider, months, terms, on) => c.query(`INSERT INTO market.warranty (unit_id, sale_id, coverage, provider, months, terms, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5::int, $6, $7::date, ($7::date + make_interval(months => $5::int))::date - 1)`, [u.unit_id, s.sale_id, coverage, provider, months, terms, on]);
async function cover(c, s, u, line, today) {
  const w = line.warranty; if (!w) return; const wait = w.start === 'installed' && Boolean(line.service); await addWarranty(c, u, s, 'unit', w.name, w.months, w.terms, wait ? null : today);
}
const startOn = (c, where, args) => c.query(`UPDATE market.warranty w SET starts_on = x.d, ends_on = (x.d + make_interval(months => w.months))::date - 1 FROM (${where}) x WHERE w.warranty_id = x.warranty_id`, args);
/** ติดตั้งเสร็จ: เริ่มนับประกันตัวเครื่องที่รอติดตั้ง และเพิ่มประกันงานติดตั้ง */
async function installed(c, s, unitIds, line, seller) {
  const today = sale().today(); await startOn(c, `SELECT warranty_id, $2::date AS d FROM market.warranty WHERE unit_id = ANY($1::uuid[]) AND starts_on IS NULL AND void_at IS NULL`, [unitIds, today]);
  if (line.service && line.service.months) for (const id of unitIds) { await c.query(`UPDATE market.warranty SET void_at = now() WHERE unit_id = $1 AND coverage = 'install' AND void_at IS NULL`, [id]); await addWarranty(c, { unit_id: id }, s, 'install', seller, line.service.months, line.service.incl, today); } // eslint-disable-line no-await-in-loop
}
/** ไม่มีงานติดตั้งค้างแล้ว: เครื่องที่ยังไม่เริ่มนับประกัน นับจากวันที่รับ */
const startLeft = (c, s) => startOn(c, `SELECT w.warranty_id, u.owned_on AS d FROM market.warranty w JOIN market.unit u USING (unit_id) WHERE w.sale_id = $1 AND w.starts_on IS NULL AND w.void_at IS NULL AND u.status = 'owned' AND NOT EXISTS (SELECT 1 FROM market.job j WHERE j.line_id = u.line_id AND j.kind = 'install' AND j.status NOT IN ('accepted', 'cancelled')) AND NOT EXISTS (SELECT 1 FROM market.sale_line l WHERE l.line_id = u.line_id AND l.service IS NOT NULL AND l.moving_qty + l.accepted_qty + l.dropped_qty < l.qty)`, [s.sale_id]);
const voidOf = (c, id) => c.query('UPDATE market.warranty SET void_at = now() WHERE unit_id = $1 AND void_at IS NULL', [id]);

// ------------------------------------------------------------------ คืนและตรวจสภาพ
/** บรรทัดที่มีเลขเครื่องในคำขอคืน: ต้องระบุเครื่อง */
async function forReturn(c, s, lines, given, { claimId = null } = {}) {
  const has = await serialLines(c, s); for (const l of lines) { if (!has.has(l.line_id)) continue; const g = (Array.isArray(given) ? given : []).find((x) => x && str(x.line_id) === l.line_id); const ids = [...new Set((Array.isArray(g && g.units) ? g.units : []).map(str))]; if (ids.length !== l.qty || ids.some((i) => !isUuid(i))) fail(400, 'units_required', { name: has.get(l.line_id).name, need: l.qty }); // eslint-disable-line no-continue
    const ok = (await c.query(`SELECT u.unit_id, u.serial_no, (SELECT k.claim_no FROM market.claim k WHERE k.unit_id = u.unit_id AND k.status = ANY($3) AND k.claim_id IS DISTINCT FROM $4::uuid) AS claim FROM market.unit u WHERE u.unit_id = ANY($1::uuid[]) AND u.line_id = $2 AND u.status = 'owned' ORDER BY u.unit_id FOR UPDATE`, [ids, l.line_id, LIVE_CLAIM, claimId])).rows; if (ok.length !== ids.length) fail(409, 'unit_not_yours'); const k = ok.find((x) => x.claim); if (k) fail(409, 'claim_open', { claim_no: k.claim, serial: k.serial_no }); l.units = ids; } // eslint-disable-line no-await-in-loop
  return lines;
}
/** ตกลงคืนแล้ว · here = ของถึงมือร้านแล้ว → รอตรวจสภาพ ยังไม่เข้าสต๊อก */
async function returned(c, s, l, here) { for (const id of l.units || []) { await c.query(`UPDATE market.unit SET status = $2, back_from = 'return', updated_at = now() WHERE unit_id = $1`, [id, here ? 'checking' : 'back']); await voidOf(c, id); } } // eslint-disable-line no-await-in-loop
async function gotBack(c, u, actor) { if (u.status !== 'back') fail(409, 'wrong_status', { status: u.status }); await c.query(`UPDATE market.unit SET status = 'checking', updated_at = now() WHERE unit_id = $1`, [u.unit_id]); await M.log(c, { org: u.org_id, subject: 'unit', id: u.unit_id, action: 'got_back', detail: { name: u.serial_no }, actor }); }
/** ผลตรวจสภาพ: ผ่าน = คืนยอดเข้าล็อตเดิมหนึ่งเครื่อง เลขนี้ส่งใหม่ได้ · ไม่ผ่าน = ขายต่อไม่ได้ */
async function inspect(c, u, b, actor) {
  if (u.status !== 'checking') fail(409, 'wrong_status', { status: u.status }); const ok = b.ok === true; if (!ok && b.ok !== false) bad('ok'); const note = text(b.note, 'note', 3, 300); const ref = (await c.query('SELECT sale_no FROM market.sale WHERE sale_id = $1', [u.sale_id])).rows[0];
  if (ok) {
    let lot = u.lot_id; if (['reject', 'return'].includes(u.back_from)) { const f = u.back_from === 'reject' ? ['qty_restocked', 'qty_rejected'] : ['qty_back', 'qty_accepted']; const r = (await c.query(`SELECT delivery_id, line_id, lot_id FROM market.delivery_line x WHERE x.line_id = $1 AND x.${f[1]} > x.${f[0]} ORDER BY (x.delivery_id = $2) DESC, (x.lot_id = $3) DESC, x.lot_id LIMIT 1 FOR UPDATE`, [u.line_id, u.delivery_id, u.lot_id])).rows[0]; if (r) { await c.query(`UPDATE market.delivery_line SET ${f[0]} = ${f[0]} + 1 WHERE delivery_id = $1 AND line_id = $2 AND lot_id = $3`, [r.delivery_id, r.line_id, r.lot_id]); lot = r.lot_id; } }
    if (!lot) fail(409, 'lot_not_found'); await M.move(c, lot, { kind: 'return', hand: 1, reason: `ตรวจสภาพผ่าน ${u.serial_no}`, ref: ref && ref.sale_no, actor });
  }
  await c.query(`UPDATE market.unit SET status = $2, check_note = $3, sale_id = CASE WHEN $2 = 'stock' THEN NULL ELSE sale_id END, line_id = CASE WHEN $2 = 'stock' THEN NULL ELSE line_id END, updated_at = now() WHERE unit_id = $1`, [u.unit_id, ok ? 'stock' : 'scrap', note]); await M.log(c, { org: u.org_id, subject: 'unit', id: u.unit_id, action: ok ? 'check_ok' : 'check_bad', detail: { name: u.serial_no, reason: note }, actor });
}
/** พิมพ์เลขผิด: แก้ได้พร้อมเหตุผล ผู้ซื้อได้รับแจ้ง */
async function fix(c, u, b, actor) {
  if (!['ready', 'sent', 'owned'].includes(u.status)) fail(409, 'wrong_status', { status: u.status }); const [n] = readSerials([b.serial]); if (!n) bad('serials'); const reason = text(b.reason, 'reason', 3, 300); if (n.k === u.serial_key && n.serial === u.serial_no) return;
  if ((await c.query('SELECT 1 FROM market.unit WHERE maker_key = $1 AND model_key = $2 AND serial_key = $3 AND unit_id <> $4', [u.maker_key, u.model_key, n.k, u.unit_id])).rowCount) fail(409, 'serial_used', { serial: n.serial });
  await c.query('SAVEPOINT fix'); try { await c.query('UPDATE market.unit SET serial_no = $2, serial_key = $3, updated_at = now() WHERE unit_id = $1', [u.unit_id, n.serial, n.k]); } catch (e) { if (e.code === '23505') { await c.query('ROLLBACK TO SAVEPOINT fix'); fail(409, 'serial_used', { serial: n.serial }); } throw e; }
  await M.log(c, { org: u.org_id, subject: 'unit', id: u.unit_id, action: 'fixed', detail: { name: n.serial, from: u.serial_no, reason }, actor }); const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [u.sale_id])).rows[0]; if (s && u.status !== 'ready') await sale().notify(c, s, 'buyer', 'ร้านแก้เลขเครื่องที่บันทึกผิด', `${s.sale_no} จาก ${u.serial_no} เป็น ${n.serial} — ${reason}`);
}

// ------------------------------------------------------------------ เคลม
const WTY = `SELECT w.*, to_char(w.starts_on, 'YYYY-MM-DD') AS starts, to_char(w.ends_on, 'YYYY-MM-DD') AS ends, (w.ends_on IS NOT NULL AND w.ends_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS over FROM market.warranty w WHERE w.void_at IS NULL`;
const claimOf = async (c, s, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.claim WHERE claim_id = $1 AND sale_id = $2 FOR UPDATE', [id, s.sale_id])).rows[0] : null) || fail(404, 'claim_not_found');
const saySale = async (c, s, action, actor, k, reason) => { await sale().bump(c, s); await sale().say(c, s, action, actor, { reason: `${k.claim_no}${reason ? ` ${reason}` : ''}`.slice(0, 300) }); };
const setClaim = (c, k, set, args = []) => c.query(`UPDATE market.claim SET updated_at = now(), ${set} WHERE claim_id = $1`, [k.claim_id, ...args]);
async function claim(c, s, b, actor) {
  if (!['confirmed', 'completed'].includes(s.status)) fail(409, 'wrong_status', { status: s.status }); const u = await unitOf(c, b.unit_id, `sale_id = $2 AND status = 'owned'`, [s.sale_id]); const cov = str(b.coverage) || 'unit'; if (!['unit', 'install'].includes(cov)) bad('coverage'); const want = str(b.want) || null; if (want && !['repair', 'replace', 'refund'].includes(want)) bad('want'); const problem = text(b.problem, 'problem', 5, 1000);
  const w = (await c.query(`${WTY} AND w.unit_id = $1 AND w.coverage = $2`, [u.unit_id, cov])).rows[0]; if (!w) fail(409, 'no_warranty'); if (w.over) fail(409, 'warranty_over', { ends_on: w.ends });
  const k = (await c.query('INSERT INTO market.claim (sale_id, unit_id, coverage, problem, want) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING *', [s.sale_id, u.unit_id, cov, problem, want])).rows[0]; if (!k) fail(409, 'claim_open');
  await saySale(c, s, 'claim_open', actor, k, u.serial_no); await sale().notify(c, s, 'seller', 'ผู้ซื้อแจ้งเคลม', `${k.claim_no} ${u.brand} ${u.model} ${u.serial_no} — ${problem.slice(0, 200)}`); return k.claim_id;
}
async function take(c, s, k, actor) { if (k.status !== 'open') fail(409, 'claim_status', { status: k.status }); await setClaim(c, k, `status = 'review'`); await saySale(c, s, 'claim_review', actor, k); await sale().notify(c, s, 'buyer', 'ร้านรับเรื่องเคลมแล้ว', k.claim_no); }
/** ร้านหรือทีมงานตอบเคลม · คืนเงินทำทันทีผ่านทางคืนสินค้าเดิม · ช่างไปซ่อมสร้างงานช่างให้ผู้ซื้อเลือกเวลา */
async function decide(c, s, k, who, b, actor) {
  const team = who === 'team'; if (team ? k.status !== 'escalated' : !['open', 'review'].includes(k.status)) fail(409, 'claim_status', { status: k.status }); const by = team ? actor : 'seller'; const S = sale();
  if (b.approve !== true) { const why = text(b.answer, 'answer', 3, 500); await setClaim(c, k, `status = 'rejected', answer = $2, decided_by = $3, decided_at = now()`, [why, by]); await saySale(c, s, 'claim_rejected', actor, k, why); await S.notify(c, s, 'buyer', team ? 'ทีมงานตัดสินเรื่องเคลมแล้ว' : 'ร้านไม่รับเคลม', `${k.claim_no} — ${why}`); if (team) await S.notify(c, s, 'seller', 'ทีมงานตัดสินเรื่องเคลมแล้ว', `${k.claim_no} ไม่รับเคลม — ${why}`); return; }
  const remedy = str(b.remedy); if (!REMEDY[remedy]) bad('remedy'); if (k.coverage === 'install' && !['visit', 'shop'].includes(remedy)) fail(409, 'install_repair_only'); const note = text(b.answer, 'answer', team ? 3 : 0, 500); const u = await unitOf(c, k.unit_id); if (u.status !== 'owned') fail(409, 'wrong_status', { status: u.status });
  await setClaim(c, k, `status = 'approved', remedy = $2, answer = $3, decided_by = $4, decided_at = now()`, [remedy, note, by]); await saySale(c, s, 'claim_approved', actor, k, REMEDY[remedy]);
  if (remedy === 'visit') await work().repair(c, s, k, u, b);
  if (remedy === 'refund') {
    if ((await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) fail(409, 'change_open'); const lines = [{ line_id: u.line_id, qty: 1, units: [u.unit_id] }];
    const id = (await c.query(`INSERT INTO market.sale_change (sale_id, kind, side, lines, reason, created_by) VALUES ($1, 'return', 'buyer', $2, $3, $4) RETURNING change_id`, [s.sale_id, JSON.stringify(lines), `เคลม ${k.claim_no}: ${k.problem}`.slice(0, 500), actor])).rows[0].change_id; await setClaim(c, k, 'change_id = $2', [id]); await S.apply(c, s, id, { decidedBy: by, answer: note, waive: false, back: false, actor });
  }
  const say = `${k.claim_no} ${REMEDY[remedy]}${note ? ` — ${note}` : ''}`; await S.notify(c, s, 'buyer', remedy === 'visit' ? 'ร้านรับเคลมแล้ว เลือกเวลาให้ช่างเข้า' : 'รับเคลมแล้ว', say); if (team) await S.notify(c, s, 'seller', 'ทีมงานตัดสินให้รับเคลม', say);
}
/** เปลี่ยนเครื่อง: หยิบเครื่องใหม่จากสต๊อกของสาขา ผูกเลขใหม่กับเครื่องเดิม · ผู้ซื้อยืนยันรับแล้วจึงย้ายประกัน */
async function swap(c, s, k, b, actor) {
  if (k.status !== 'approved' || k.remedy !== 'replace' || k.new_unit_id) fail(409, 'claim_status', { status: k.status }); const old = await unitOf(c, k.unit_id); const line = (await serialLines(c, s)).get(old.line_id); const how = str(b.swap) || (line.warranty || {}).swap || 'keep'; if (!['keep', 'new'].includes(how)) bad('swap'); const [n] = readSerials([b.serial]); if (!n) bad('serials');
  const lot = (await c.query(`SELECT lot_id FROM market.lot WHERE product_id = $1 AND branch_id = $2 AND status = 'ok' AND tail_id IS NULL AND on_hand - reserved >= 1 ORDER BY created_at, lot_id LIMIT 1 FOR UPDATE`, [old.product_id, s.branch_id])).rows[0]; if (!lot) fail(409, 'stock_changed', { short: [{ name: line.name, wanted: 1, available: 0 }] });
  const u = await claimSerial(c, s, line, n, { status: 'sent', replaces: old.unit_id, actor }); await c.query('UPDATE market.unit SET lot_id = $2 WHERE unit_id = $1', [u.unit_id, lot.lot_id]); await M.move(c, lot.lot_id, { kind: 'sale', hand: -1, reason: `เปลี่ยนเครื่อง ${k.claim_no}`, ref: s.sale_no, actor });
  await setClaim(c, k, `status = 'fixed', new_unit_id = $2, swap = $3, result = $4`, [u.unit_id, how, text(b.result, 'result', 0, 500)]); await saySale(c, s, 'claim_swapped', actor, k, `${old.serial_no} → ${n.serial}`); await sale().notify(c, s, 'buyer', 'ร้านส่งเครื่องใหม่แล้ว', `${k.claim_no} เลขเครื่อง ${n.serial} — ตรวจแล้วยืนยันรับ`);
}
/** ซ่อมที่ร้านเสร็จ รอผู้ซื้อยืนยัน */
async function fixed(c, s, k, b, actor) { if (k.status !== 'approved' || k.remedy !== 'shop') fail(409, 'claim_status', { status: k.status }); const r = text(b.result, 'result', 3, 500); await setClaim(c, k, `status = 'fixed', result = $2`, [r]); await saySale(c, s, 'claim_fixed', actor, k, r); await sale().notify(c, s, 'buyer', 'ร้านแจ้งว่าซ่อมเสร็จแล้ว', `${k.claim_no} — ${r}`); }
async function confirm(c, s, k, side, b, actor) {
  if (k.status !== 'fixed') { if (k.status === 'closed') return; fail(409, 'claim_status', { status: k.status }); } const st = await sale().setting(c); if (side === 'seller' && Date.now() - k.updated_at < st.accept_days * 864e5) fail(409, 'too_early', { days: st.accept_days });
  if (side === 'buyer' && b.ok === false) {
    const why = text(b.reason, 'reason', 3, 500); if (k.new_unit_id) { const u = await unitOf(c, k.new_unit_id); await c.query(`UPDATE market.unit SET status = 'back', back_from = 'claim', replaces = NULL, updated_at = now() WHERE unit_id = $1`, [u.unit_id]); }
    await setClaim(c, k, `status = 'approved', new_unit_id = NULL, result = $2`, [`ผู้ซื้อแจ้งว่ายังไม่เรียบร้อย: ${why}`.slice(0, 500)]); await saySale(c, s, 'claim_not_ok', actor, k, why); await sale().notify(c, s, 'seller', 'ผู้ซื้อแจ้งว่ายังไม่เรียบร้อย', `${k.claim_no} — ${why}`); return;
  }
  if (k.new_unit_id) {
    const old = await unitOf(c, k.unit_id); const u = await unitOf(c, k.new_unit_id); const today = sale().today(); await c.query(`UPDATE market.unit SET status = 'owned', owned_on = $2::date, updated_at = now() WHERE unit_id = $1`, [u.unit_id, today]); const ws = (await c.query('SELECT * FROM market.warranty WHERE unit_id = $1 AND void_at IS NULL', [old.unit_id])).rows;
    await voidOf(c, old.unit_id); for (const w of ws) { if (k.swap === 'new' && w.coverage === 'unit') await addWarranty(c, u, s, 'unit', w.provider, w.months, w.terms, today); else await c.query('INSERT INTO market.warranty (unit_id, sale_id, coverage, provider, months, terms, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [u.unit_id, s.sale_id, w.coverage, w.provider, w.months, w.terms, w.starts_on, w.ends_on]); } // eslint-disable-line no-await-in-loop
    await c.query(`UPDATE market.unit SET status = 'back', back_from = 'claim', updated_at = now() WHERE unit_id = $1`, [old.unit_id]);
  }
  await close(c, s, k, actor);
}
async function close(c, s, k, actor) { await setClaim(c, k, `status = 'closed', closed_at = now()`); await saySale(c, s, 'claim_closed', actor, k); await sale().notify(c, s, 'seller', 'ปิดเรื่องเคลมแล้ว', k.claim_no); }
async function withdraw(c, s, k, actor) { if (!['open', 'review', 'escalated'].includes(k.status)) fail(409, 'claim_status', { status: k.status }); await setClaim(c, k, `status = 'withdrawn', closed_at = now()`); await saySale(c, s, 'claim_withdrawn', actor, k); await sale().notify(c, s, 'seller', 'ผู้ซื้อถอนเรื่องเคลม', k.claim_no); }
const canEscalate = (k, st) => (k.status === 'rejected' && k.decided_by === 'seller') || (['open', 'review', 'approved'].includes(k.status) && k.remedy !== 'refund' && Date.now() - k.updated_at >= st.answer_days * 864e5);
async function escalate(c, s, k, actor) {
  const st = await sale().setting(c); if (!canEscalate(k, st)) fail(409, k.status === 'rejected' ? 'claim_status' : 'too_early', { status: k.status, days: st.answer_days }); if (k.status === 'approved') await work().dropRepair(c, s, k, actor); const n = await c.query(`UPDATE market.claim SET status = 'escalated', remedy = NULL, updated_at = now() WHERE claim_id = $1 AND NOT EXISTS (SELECT 1 FROM market.claim z WHERE z.unit_id = $2 AND z.claim_id <> $1 AND z.status = ANY($3))`, [k.claim_id, k.unit_id, LIVE_CLAIM]); if (!n.rowCount) fail(409, 'claim_open');
  await saySale(c, s, 'claim_escalated', actor, k); await sale().notify(c, s, 'seller', 'ผู้ซื้อส่งเรื่องเคลมให้ทีมงานพิจารณา', k.claim_no);
}
/** คืนเงินครบแล้ว ปิดเคลมเอง */
async function onSettle(c, s, m) { if (m.balance < -0.005 || m.pending) return; for (const k of (await c.query(`SELECT * FROM market.claim WHERE sale_id = $1 AND status = 'approved' AND remedy = 'refund' FOR UPDATE`, [s.sale_id])).rows) await close(c, s, k, 'system'); } // eslint-disable-line no-await-in-loop

// ------------------------------------------------------------------ มุมมอง
const CLAIM = `SELECT k.claim_id, k.claim_no, k.sale_id, k.unit_id, k.coverage, k.problem, k.want, k.status, k.remedy, k.answer, k.result, k.swap, k.created_at, k.decided_at, k.closed_at, k.updated_at, CASE WHEN k.decided_by LIKE 'team:%' THEN 'team' ELSE k.decided_by END AS decided_by, u.serial_no, u.brand, u.model, n.serial_no AS new_serial, s.sale_no, s.buyer_name, o.org_name AS seller_name, s.branch_id,
    (SELECT json_agg(json_build_object('file_id', x.file_id)) FROM market.sale_file x WHERE x.sale_id = k.sale_id AND x.ref_id = k.claim_id) AS files, (SELECT json_build_object('job_id', j.job_id, 'job_no', j.job_no, 'status', j.status, 'starts_at', j.starts_at) FROM market.job j WHERE j.claim_id = k.claim_id AND j.status <> 'cancelled') AS job
  FROM market.claim k JOIN market.unit u ON u.unit_id = k.unit_id JOIN market.sale s ON s.sale_id = k.sale_id JOIN identity.organization o ON o.org_id = s.seller_org_id LEFT JOIN market.unit n ON n.unit_id = k.new_unit_id`;
const UNIT = `SELECT u.unit_id, u.brand, u.model, u.serial_no, u.status, u.sale_id, u.line_id, u.delivery_id, to_char(u.owned_on, 'YYYY-MM-DD') AS owned_on, u.back_from, u.check_note, u.updated_at, p.name, p.photo_url, r.serial_no AS replaces_serial, n.serial_no AS replaced_by,
    (SELECT json_agg(json_build_object('coverage', w.coverage, 'provider', w.provider, 'months', w.months, 'terms', w.terms, 'starts_on', w.starts_on, 'ends_on', w.ends_on, 'over', w.ends_on IS NOT NULL AND w.ends_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) ORDER BY w.coverage DESC) FROM market.warranty w WHERE w.unit_id = u.unit_id AND w.void_at IS NULL) AS warranties,
    (SELECT k.claim_no FROM market.claim k WHERE k.unit_id = u.unit_id AND k.status IN ('open', 'review', 'approved', 'fixed', 'escalated')) AS claim_no
  FROM market.unit u JOIN market.product p USING (product_id) LEFT JOIN market.unit r ON r.unit_id = u.replaces LEFT JOIN market.unit n ON n.replaces = u.unit_id`;
const canClaim = (u) => u.status === 'owned' && !u.claim_no && (u.warranties || []).some((w) => !w.over);
/** ส่วนในหน้าคำสั่งซื้อ */
async function ofSale(c, s, side, st) {
  const units = (await c.query(`${UNIT} WHERE u.sale_id = $1 ORDER BY p.name, u.serial_no`, [s.sale_id])).rows; if (!units.length && !(await c.query('SELECT 1 FROM market.sale_line WHERE sale_id = $1 AND serials LIMIT 1', [s.sale_id])).rowCount) return null;
  const sent = (await c.query('SELECT x.delivery_id, x.unit_id, x.line_id, x.serial_no, x.result FROM market.delivery_unit x JOIN market.delivery d USING (delivery_id) WHERE d.sale_id = $1 ORDER BY x.serial_no', [s.sale_id])).rows; const live = ['confirmed', 'completed'].includes(s.status);
  const claims = (await c.query(`${CLAIM} WHERE k.sale_id = $1 ORDER BY k.created_at DESC`, [s.sale_id])).rows.map((k) => ({ ...k, can: claimCan(k, side, st) }));
  return { units: units.map((u) => ({ ...u, warranties: u.warranties || [], can_claim: side === 'buyer' && live && canClaim(u) })), sent, claims };
}
const claimCan = (k, side, st) => (side === 'buyer' ? { confirm: k.status === 'fixed', withdraw: ['open', 'review', 'escalated'].includes(k.status), escalate: canEscalate(k, st) } : side === 'seller' ? { take: k.status === 'open', decide: ['open', 'review'].includes(k.status), swap: k.status === 'approved' && k.remedy === 'replace', fixed: k.status === 'approved' && k.remedy === 'shop', close: k.status === 'fixed' && Date.now() - k.updated_at >= st.accept_days * 864e5 } : { decide: k.status === 'escalated' });
module.exports = { key, REMEDY, LIVE_CLAIM, readTerms, readSerials, serialLines, unitOf, prep, prepSend, enough, load, tally, landed, installed, startLeft, forReturn, returned, gotBack, inspect, fix, claimOf, claim, take, decide, swap, fixed, confirm, close, withdraw, escalate, onSettle, claimCan, canClaim, ofSale, CLAIM, UNIT };
