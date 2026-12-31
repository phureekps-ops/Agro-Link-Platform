/**
 * ไฟล์ราคาและไฟล์รับของเข้า (Smart Cold Storage SDS v1.0 · CS03 · db/grant_market_store_cs2.sql)
 *   คีย์ = รหัสสินค้าในร้าน + หน่วยขาย · สองไฟล์แยกกัน ไฟล์ราคาไม่แตะสต๊อก ไฟล์รับของไม่แตะราคา
 *   check() อ่านและบอกผลรายแถว (ใหม่ เปลี่ยน ไม่เปลี่ยน ผิด) เก็บเป็นชุด ยังไม่บันทึกอะไร → apply() บันทึกเฉพาะแถวที่ผ่าน
 *     ยืนยันชุดเดิมซ้ำ = คืนผลเดิม · ราคาที่ถูกแก้หลังตรวจ = ข้ามแถวนั้น ไม่ทับของใหม่ · ไฟล์รับของเดิมเข้าสาขาเดิมซ้ำไม่ได้
 *   ช่องราคาที่เว้นว่าง = ไม่เปลี่ยน · ราคาที่ต่างจากเดิมเกิน 30% ขึ้นเตือนก่อนยืนยัน
 */
const crypto = require('crypto');
const M = require('./marketCore');
const { readTable } = require('./xlsxRead');
const { buildXlsx } = require('./xlsx');

const { fail, bad, str, num, isUuid } = M;
const MAX = 1000; const BIG = 30;
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.store_draft') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const need = async (c) => { if (!(await ready(c))) fail(503, 'import_not_ready'); };
const norm = (h) => str(h).replace(/\*\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase(); const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const SKU = ['sku', 'รหัสสินค้า', true]; const NAME = ['name', 'ชื่อสินค้า']; const UNIT = ['unit', 'หน่วยขาย', true]; const MIN2 = ['min2', 'ขั้นที่ 2 เริ่มที่จำนวน'];
const STOCK = [SKU, NAME, UNIT, ['qty', 'จำนวนรับเข้า', true], ['lot_no', 'เลขล็อต'], ['produced_on', 'วันผลิต (ปปปป-ดด-วว)'], ['expires_on', 'วันหมดอายุ (ปปปป-ดด-วว)'], ['origin', 'แหล่งที่มา']];
/** กลุ่มที่มีช่องราคาในไฟล์: ราคาทั่วไป + กลุ่มสมาชิกของร้าน */
const audiences = async (c, me) => [['general', 'ทั่วไป'], ...(await M.groupList(c, me)).filter(([k]) => k.startsWith('m:'))];
const priceCols = (aud) => [SKU, NAME, UNIT, ...aud.map(([k, t]) => [`p1|${k}`, `ราคา ${t}`]), MIN2, ...aud.map(([k, t]) => [`p2|${k}`, `ราคา ${t} ขั้นที่ 2`])];

/** ราคาที่ใช้ทุกสาขา ณ เวลา at (ว่าง = ตอนนี้) → Map(product_id → { กลุ่ม: [{ min_qty, unit_price }] }) */
async function pricesOf(c, ids, at = null) {
  const out = new Map(ids.map((i) => [i, {}]));
  for (const r of (await c.query(`SELECT s.product_id, COALESCE(s.group_code, 'general') AS k, (SELECT json_agg(json_build_object('min_qty', t.min_qty::float8, 'unit_price', t.unit_price::float8) ORDER BY t.min_qty) FROM market.price_tier t WHERE t.price_set_id = s.price_set_id) AS tiers FROM market.price_set s WHERE s.product_id = ANY($1::uuid[]) AND s.branch_id IS NULL AND s.audience IN ('general', 'group') AND s.status = 'active' AND s.valid @> GREATEST(COALESCE($2::timestamptz, now()), now())`, [ids, at])).rows) out.get(r.product_id)[r.k] = r.tiers;
  return out;
}
const goods = async (c, me, branch) => (await c.query(`SELECT p.product_id, p.sku, p.name, p.unit, p.fuel_type, z.track_lots, z.track_expiry, k.serials, EXISTS (SELECT 1 FROM market.price_set s WHERE s.product_id = p.product_id AND s.branch_id IS NOT NULL AND s.status = 'active' AND s.valid @> now()) AS by_branch, ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM market.product_branch b WHERE b.product_id = p.product_id AND b.branch_id = $2)) AS here
   FROM market.product p JOIN market.category k USING (category_code) LEFT JOIN LATERAL (SELECT s.track_lots, s.track_expiry FROM market.category_schema s WHERE s.category_code = p.category_code AND s.status = 'published' LIMIT 1) z ON true WHERE p.org_id = $1 AND p.status <> 'archived' ORDER BY p.name LIMIT 5000`, [me, branch])).rows;

/** แบบฟอร์มที่เติมสินค้าและราคาปัจจุบันไว้แล้ว */
async function template(c, me, kind) {
  await need(c); const all = (await goods(c, me, null)).filter((p) => !p.fuel_type && !p.serials).slice(0, MAX); const N = (v) => (v === undefined || v === null ? '' : v);
  if (kind === 'stock') return buildXlsx([{ name: 'รับของเข้า', columns: STOCK.map((k) => ({ header: k[2] ? `${k[1]} *` : k[1], width: 22 })), rows: all.map((p) => [p.sku, p.name, p.unit, '', '', '', '', '']) }]);
  const aud = await audiences(c, me); const now = await pricesOf(c, all.map((p) => p.product_id)); const rows = all.map((p) => { const t = now.get(p.product_id); const two = aud.map(([k]) => t[k]).find((x) => x && x.length === 2); return [p.sku, p.name, p.unit, ...aud.map(([k]) => N(t[k] && t[k][0].unit_price)), N(two && two[1].min_qty), ...aud.map(([k]) => N(t[k] && t[k].length === 2 && two && t[k][1].min_qty === two[1].min_qty ? t[k][1].unit_price : null))]; });
  return buildXlsx([{ name: 'ราคา', columns: priceCols(aud).map((k) => ({ header: k[2] ? `${k[1]} *` : k[1], width: 20 })), rows }]);
}
function table(b, cols) {
  const raw = str(b.file_base64).replace(/^data:[^,]*,/, ''); if (!raw || raw.length > 4.5e6) bad('file'); let t; try { t = readTable(Buffer.from(raw, 'base64'), { maxRows: MAX + 1 }); } catch (e) { fail(400, ['file_too_large', 'old_excel_file'].includes(e.message) ? e.message : 'invalid_file', { max: MAX }); }
  const by = new Map(cols.map((k) => [norm(k[1]), k[0]])); const heads = (t.shift() || []).map((h) => by.get(norm(h)) || null); const lost = cols.filter((k) => k[2] && !heads.includes(k[0])).map((k) => k[1]); if (lost.length) fail(400, 'columns_missing', { columns: lost }); if (!t.length) fail(400, 'file_empty');
  return { heads, rows: t.map((line, i) => { const v = { row: i + 2 }; heads.forEach((h, j) => { if (h) v[h] = str(line[j]); }); return v; }) };
}
const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
/** ราคาใหม่ของกลุ่มหนึ่งจากหนึ่งแถว · คืน undefined = ไม่เปลี่ยน */
function nextTiers(old, p1, p2, min2, wrong, label) {
  if (p1 === null && p2 === null) return undefined; if (old && old.length > 2) { const keep = (p1 === null || p1 === old[0].unit_price) && p2 === null; if (!keep) wrong(`${label} มีมากกว่า 2 ขั้น แก้ที่หน้าสินค้า`); return undefined; }
  if (!old && p1 === null) { wrong(`${label} ใส่ราคาขั้นแรกก่อน`); return undefined; } const first = { min_qty: old ? old[0].min_qty : 1, unit_price: p1 === null ? old[0].unit_price : p1 }; const had = old && old[1];
  if (p2 !== null && min2 === null) { wrong(`ใส่ช่อง ${MIN2[1]}`); return undefined; } const second = p2 !== null ? { min_qty: min2, unit_price: p2 } : had || null; if (second && !(second.min_qty > first.min_qty)) { wrong(`${MIN2[1]} ต้องมากกว่า ${first.min_qty}`); return undefined; } if (second && second.unit_price >= first.unit_price) { wrong(`${label} ขั้นที่ 2 ต้องถูกกว่าขั้นแรก`); return undefined; }
  const next = second ? [first, second] : [first]; return same(next, old) ? undefined : next;
}
/** ช่วงที่ราคาในไฟล์มีผล · ว่าง = ใช้ทันที ไม่มีวันจบ · วันจบนับรวมวันนั้น */
function span(b) {
  const day = (k) => { const v = str(b[k]); if (!v) return null; if (!M.isDate(v)) bad(k); return new Date(`${v}T00:00:00+07:00`); }; let from = day('starts_on'); const end = day('ends_on'); const until = end && new Date(end.getTime() + 864e5); if (from && from <= new Date()) from = null;
  if (until && until <= (from || new Date())) bad('ends_on'); if (from && from - Date.now() > 366 * 864e5) bad('starts_on'); return { from, until };
}
async function check(c, me, x, b, kind, branch) {
  await need(c); const { from, until } = kind === 'price' ? span(b) : {}; const aud = kind === 'price' ? await audiences(c, me) : []; const { rows, heads } = table(b, kind === 'price' ? priceCols(aud) : STOCK); if (kind === 'price' && !heads.some((h) => h && h.startsWith('p1|'))) fail(400, 'columns_missing', { columns: aud.map(([, t]) => `ราคา ${t}`) });
  const all = await goods(c, me, branch); const by = new Map([...all.map((p) => [p.sku.toLowerCase(), p]), ...all.map((p) => [p.sku, p])]); const now = kind === 'price' ? await pricesOf(c, all.map((p) => p.product_id), from) : null; const seen = new Set(); const out = [];
  const was = new Set(kind === 'stock' ? (await c.query(`SELECT r->>'product_id' AS p, r->>'lot_no' AS l, r->>'qty' AS q FROM market.import_batch i, jsonb_array_elements(i.rows) r WHERE i.org_id = $1 AND i.kind = 'stock' AND i.branch_id = $2 AND i.applied_at > now() - interval '30 days' AND r->>'act' = 'new'`, [me, branch])).rows.map((r) => `${r.p}|${r.l}|${Number(r.q)}`) : []);
  for (const v of rows) {
    const errors = []; const wrong = (t) => errors.push(t); const n = (k, label, o) => { if (!str(v[k])) return null; try { return num(v[k], k, { above: true, dp: 2, max: 1e9, ...o }); } catch (e) { wrong(`${label} ต้องเป็นตัวเลขมากกว่า 0`); return null; } }; const p = by.get(str(v.sku)) || by.get(str(v.sku).toLowerCase()); const r = { row: v.row, sku: str(v.sku).slice(0, 60), name: p ? p.name : str(v.name).slice(0, 120), errors };
    if (!str(v.sku)) wrong('ไม่มีรหัสสินค้า'); else if (!p) wrong('ไม่พบรหัสสินค้านี้ในร้าน'); else if (p.fuel_type || p.serials) wrong('สินค้านี้แก้ที่หน้าสินค้า'); else if (str(v.unit) !== p.unit) wrong(`หน่วยขายต้องเป็น ${p.unit}`);
    const key = kind === 'price' ? str(v.sku).toLowerCase() : `${str(v.sku).toLowerCase()}|${str(v.lot_no).toLowerCase()}`; if (str(v.sku) && seen.has(key)) wrong(kind === 'price' ? 'รหัสสินค้าซ้ำในไฟล์' : 'รหัสสินค้าและล็อตซ้ำในไฟล์'); seen.add(key);
    if (p) r.product_id = p.product_id;
    if (kind === 'price') {
      const min2 = n('min2', MIN2[1], { dp: 3 }); r.changes = []; let isNew = false;
      for (const [k, t] of aud) { const old = (p && now.get(p.product_id)[k]) || null; const label = `ราคา ${t}`; const next = nextTiers(old, n(`p1|${k}`, label), n(`p2|${k}`, `${label} ขั้นที่ 2`), min2, wrong, label); if (next && p) { if (!old) isNew = true; r.changes.push({ k, label: t, old, next, big: Boolean(old) && Math.abs(next[0].unit_price / old[0].unit_price - 1) * 100 > BIG }); } }
      if (p && p.by_branch && r.changes.length) r.note = 'มีราคาเฉพาะสาขาอยู่ สาขานั้นยังใช้ราคาเดิม'; r.act = errors.length ? 'error' : !r.changes.length ? 'same' : isNew ? 'new' : 'change'; if (errors.length) r.changes = [];
    } else {
      if (p && !p.here) wrong('สาขานี้ไม่ได้ขายสินค้านี้'); const date = (k, label) => { const s = str(v[k]); if (s && !M.isDate(s)) { wrong(`${label} ต้องเขียนแบบ 2027-06-30`); return null; } return s || null; }; const made = date('produced_on', 'วันผลิต'); const exp = date('expires_on', 'วันหมดอายุ'); const lot = str(v.lot_no); const qty = n('qty', 'จำนวนรับเข้า', { dp: 3, max: 1e7 }); if (!str(v.qty)) { r.act = 'same'; r.errors = p ? [] : errors; if (!r.errors.length) { out.push(r); continue; } } // eslint-disable-line no-continue
      if (exp && exp < today()) wrong('หมดอายุแล้ว'); if (made && (made > today() || (exp && exp < made))) wrong('ตรวจวันผลิต'); if (p && p.track_expiry && !exp && !str(v.expires_on)) wrong('ใส่วันหมดอายุ'); if ((((p && p.track_lots) || exp || made) && !lot) || lot.length > 60) wrong('ใส่เลขล็อต'); if (str(v.origin).length > 200) wrong('แหล่งที่มายาวเกินไป');
      Object.assign(r, { qty, lot_no: lot || '-', produced_on: made, expires_on: exp, origin: str(v.origin) || null, unit: p && p.unit, act: errors.length ? 'error' : 'new' }); if (r.act === 'new' && was.has(`${r.product_id}|${r.lot_no}|${qty}`)) { r.again = true; r.note = 'เคยรับล็อตนี้จำนวนเท่านี้จากไฟล์ก่อนหน้าแล้ว'; }
    }
    r.errors = [...new Set(errors)]; out.push(r);
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify([kind, rows])).digest('hex'); const old = kind === 'stock' ? (await c.query(`SELECT applied_at FROM market.import_batch WHERE org_id = $1 AND kind = 'stock' AND branch_id = $2 AND file_hash = $3 AND applied_at IS NOT NULL`, [me, branch, hash])).rows[0] : null; if (old) fail(409, 'file_applied', { at: old.applied_at });
  await c.query(`DELETE FROM market.import_batch WHERE org_id = $1 AND applied_at IS NULL AND created_at < now() - interval '2 days'`, [me]);
  const id = (await c.query('INSERT INTO market.import_batch (org_id, kind, branch_id, file_hash, rows, created_by, valid_from, valid_until) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING batch_id', [me, kind, branch, hash, JSON.stringify(out), x.actor, from, until])).rows[0].batch_id; return view({ batch_id: id, kind, rows: out, branch_id: branch, valid_from: from, valid_until: until });
}
const count = (rows, a) => rows.filter((r) => r.act === a).length;
const view = (b) => ({ batch_id: b.batch_id, kind: b.kind, branch_id: b.branch_id, starts_at: b.valid_from || null, ends_at: b.valid_until || null, counts: { rows: b.rows.length, new: count(b.rows, 'new'), change: count(b.rows, 'change'), same: count(b.rows, 'same'), error: count(b.rows, 'error'), big: b.rows.filter((r) => (r.changes || []).some((z) => z.big)).length, again: b.rows.filter((r) => r.again).length }, rows: b.rows.map(({ product_id: _p, ...r }) => r).sort((a, z) => ['error', 'change', 'new', 'same'].indexOf(a.act) - ['error', 'change', 'new', 'same'].indexOf(z.act) || a.row - z.row).slice(0, 300), result: b.result || null });
/** บันทึกเฉพาะแถวที่ผ่าน · เรียกซ้ำได้ผลเดิม */
async function apply(c, me, x, id, b) {
  await need(c); const t = isUuid(id) ? (await c.query('SELECT * FROM market.import_batch WHERE batch_id = $1 AND org_id = $2 FOR UPDATE', [id, me])).rows[0] : null; if (!t) fail(404, 'batch_not_found'); if (t.applied_at) return { ...view(t), repeat: true };
  if (Date.now() - new Date(t.created_at) > 24 * 3600e3) fail(409, 'batch_old'); const list = t.rows.filter((r) => ['new', 'change'].includes(r.act)); if (!list.length) fail(409, 'nothing_to_apply'); if (list.some((r) => (r.changes || []).some((z) => z.big)) && b.sure !== true) fail(409, 'big_change'); if (list.some((r) => r.again) && b.sure !== true) fail(409, 'lot_again'); let done = 0; const skipped = [];
  if (t.kind === 'price') {
    const at = new Date(); const from = t.valid_from && t.valid_from > at ? t.valid_from : at; const until = t.valid_until; if (until && until <= from) fail(409, 'batch_old');
    const ids = list.map((r) => r.product_id); const live = new Set((await c.query(`SELECT product_id FROM market.product WHERE product_id = ANY($1::uuid[]) AND org_id = $2 AND status <> 'archived' ORDER BY product_id FOR UPDATE`, [ids, me])).rows.map((r) => r.product_id)); const now = await pricesOf(c, ids, from);
    for (const r of list) {
      if (!live.has(r.product_id) || r.changes.some((z) => !same(now.get(r.product_id)[z.k], z.old))) { skipped.push({ row: r.row, sku: r.sku, why: 'ราคาถูกแก้หลังตรวจไฟล์' }); continue; } // eslint-disable-line no-continue
      for (const z of r.changes) { const pid = await M.insertPrice(c, { product_id: r.product_id, branch_id: null, audience: z.k === 'general' ? 'general' : 'group', group_code: z.k === 'general' ? null : z.k, buyer_org_id: null, contract_ref: null, from, until, status: 'proposed', note: 'นำเข้าจากไฟล์ราคา', created_by: x.actor }, z.next); await M.activatePrice(c, pid, x.actor); } done += 1; // eslint-disable-line no-await-in-loop
    }
  } else {
    const mine = new Set((await c.query('SELECT p.product_id FROM market.product p JOIN market.product_branch b USING (product_id) WHERE p.org_id = $1 AND b.branch_id = $2 AND p.status <> $3', [me, t.branch_id, 'archived'])).rows.map((r) => r.product_id));
    for (const r of [...list].sort((a, z) => (a.product_id < z.product_id ? -1 : 1))) {
      if (!mine.has(r.product_id)) { skipped.push({ row: r.row, sku: r.sku, why: 'สาขานี้ไม่ได้ขายสินค้านี้แล้ว' }); continue; } // eslint-disable-line no-continue
      const old = (await c.query(`SELECT to_char(produced_on, 'YYYY-MM-DD') AS made, to_char(expires_on, 'YYYY-MM-DD') AS exp, tail_id FROM market.lot WHERE product_id = $1 AND branch_id = $2 AND lot_no = $3`, [r.product_id, t.branch_id, r.lot_no])).rows[0]; if (old && (old.tail_id || (r.produced_on && old.made !== r.produced_on) || (r.expires_on && old.exp !== r.expires_on))) { skipped.push({ row: r.row, sku: r.sku, why: old.tail_id ? 'ล็อตนี้อยู่ในตู้' : 'วันผลิตหรือวันหมดอายุไม่ตรงกับล็อตเดิม' }); continue; } // eslint-disable-line no-await-in-loop, no-continue
      await M.receive(c, { productId: r.product_id, branchId: t.branch_id, lotNo: r.lot_no, origin: r.origin, producedOn: r.produced_on, expiresOn: r.expires_on, qty: r.qty, reason: 'รับเข้าจากไฟล์', requestId: `imp-${t.batch_id}-${r.row}`, actor: x.actor }); done += 1; // eslint-disable-line no-await-in-loop
    }
  }
  const result = { applied: done, skipped, failed: count(t.rows, 'error') }; await c.query('UPDATE market.import_batch SET result = $2, applied_by = $3, applied_at = now() WHERE batch_id = $1', [id, JSON.stringify(result), x.actor]).catch((e) => { if (e.code === '23505') fail(409, 'file_applied'); throw e; });
  await M.log(c, { org: me, branch: t.branch_id, subject: t.kind === 'price' ? 'price' : 'product', id: 'import', action: t.kind === 'price' ? 'price_file' : 'stock_file', detail: { count: done }, actor: x.actor }); return { ...view({ ...t, result }), repeat: false };
}
module.exports = { ready, template, check, apply, MAX };
