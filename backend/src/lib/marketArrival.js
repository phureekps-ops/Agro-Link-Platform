/**
 * ประกาศของเข้าวันนี้: รับของเข้าหลายชนิดและปรับราคาในครั้งเดียว — ต่อยอดล็อต สต๊อก และราคาเดิม ไม่มีตารางใหม่
 *   sheet()  สินค้าทั้งหมดของสาขา ของที่มี ราคาปัจจุบัน อายุล็อตก่อน และข้อมูลตู้ครั้งก่อนไว้เติมให้
 *   post()   บันทึกทั้งชุดในธุรกรรมเดียว ผิดรายการเดียว = ไม่บันทึกเลย · กดซ้ำด้วย request_id เดิม = ไม่เพิ่มยอดซ้ำ
 *            ไม่กรอกเลขล็อต = ระบบออกให้ (R + วันที่ + ลำดับของวัน) · เปลี่ยนราคาแล้วขั้นราคาอื่นขยับตามด้วยส่วนต่างเดียวกัน
 *            ผู้จัดการสาขาเสนอราคาได้ เจ้าของร้านอนุมัติเหมือนเดิม · พนักงานสต๊อกประกาศจำนวนได้ เปลี่ยนราคาไม่ได้
 * ของที่ยังอยู่ในตู้ใช้ POST /tails { publish: true } (lib/marketTail.js) · เชื้อเพลิงใช้เมนูเชื้อเพลิง
 */
const M = require('./marketCore');
const MP = require('./marketPrice');
const SH = require('./marketShow');
const SS = require('./smartStall');

const { fail, bad, str, num, text } = M;
const MAX = 100; const r2 = (n) => Math.round(n * 100) / 100;
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

/** ราคาทั่วไปที่ใช้อยู่ของสาขา: ชุดเฉพาะสาขามาก่อนชุดรวมทุกสาขา */
const PRICE_SQL = `(SELECT json_build_object('branch_id', s.branch_id, 'tiers', (SELECT json_agg(json_build_object('min_qty', t.min_qty, 'unit_price', t.unit_price) ORDER BY t.min_qty) FROM market.price_tier t WHERE t.price_set_id = s.price_set_id))
   FROM market.price_set s WHERE s.product_id = p.product_id AND s.audience = 'general' AND s.status = 'active' AND s.valid @> now() AND (s.branch_id IS NULL OR s.branch_id = pb.branch_id) ORDER BY (s.branch_id IS NULL), lower(s.valid) DESC LIMIT 1)`;

async function sheet(c, me, x, branch) {
  const id = branch.branch_id;
  const products = (await c.query(
    `SELECT p.product_id, p.name, p.sku, p.unit, p.photo_url, p.status, k.name_th AS category_name, k.group_code, z.track_lots, z.track_expiry, pb.min_qty::float8 AS min_qty, market.available(p.product_id, pb.branch_id)::float8 AS available, ${PRICE_SQL} AS price,
            (SELECT l.expires_on - (l.created_at AT TIME ZONE 'Asia/Bangkok')::date FROM market.lot l WHERE l.product_id = p.product_id AND l.branch_id = pb.branch_id AND l.tail_id IS NULL AND l.expires_on IS NOT NULL ORDER BY l.created_at DESC LIMIT 1) AS shelf_days,
            CASE WHEN p.spec->>'net_kg' ~ '^[0-9.]+$' THEN (p.spec->>'net_kg')::float8 END AS spec_net, p.weight_kg::float8 AS spec_gross, p.category_code, p.spec->>'country' AS spec_country, p.spec->>'size' AS spec_size, (SELECT to_jsonb(l) FROM market.lot l WHERE l.product_id = p.product_id AND l.branch_id = pb.branch_id AND (jsonb_typeof(to_jsonb(l)->'gross_kg') = 'number' OR jsonb_typeof(to_jsonb(l)->'net_kg') = 'number' OR to_jsonb(l)->>'grown_country' IS NOT NULL OR to_jsonb(l)->>'made_at' IS NOT NULL) ORDER BY l.created_at DESC LIMIT 1) AS last_w,
            (SELECT max(m.created_at) FROM market.stock_move m JOIN market.lot l USING (lot_id) WHERE l.product_id = p.product_id AND l.branch_id = pb.branch_id AND m.kind IN ('receive', 'tail_in')) AS last_in
       FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) JOIN LATERAL (SELECT s.track_lots, s.track_expiry FROM market.category_schema s WHERE s.category_code = p.category_code AND s.status = 'published' LIMIT 1) z ON true
      WHERE pb.branch_id = $1 AND p.org_id = $2 AND p.status <> 'archived' AND p.fuel_type IS NULL ORDER BY last_in DESC NULLS LAST, p.name LIMIT 300`, [id, me])).rows;
  const day = (await c.query(
    `SELECT m.move_id, l.product_id, p.name, p.unit, m.qty::float8 AS qty, l.lot_no, l.origin, m.created_at FROM market.stock_move m JOIN market.lot l USING (lot_id) JOIN market.product p USING (product_id)
      WHERE l.branch_id = $1 AND p.org_id = $2 AND m.kind = 'receive' AND (m.created_at AT TIME ZONE 'Asia/Bangkok')::date = $3 ORDER BY m.move_id DESC LIMIT 100`, [id, me, today()])).rows;
  const origins = (await c.query(
    `SELECT o FROM (SELECT l.origin AS o, max(l.created_at) AS t FROM market.lot l JOIN market.product p USING (product_id) WHERE l.branch_id = $1 AND p.org_id = $2 AND l.tail_id IS NULL AND l.origin IS NOT NULL GROUP BY 1) z ORDER BY t DESC LIMIT 4`, [id, me])).rows.map((r) => r.o);
  // โรงเชือดที่ใช้ล่าสุดของสาขา: เลือกซ้ำได้โดยไม่ต้องพิมพ์
  const houses = await SH.meatReady(c) ? (await c.query(`SELECT h FROM (SELECT l.made_at AS h, max(l.created_at) AS t FROM market.lot l JOIN market.product p USING (product_id) WHERE l.branch_id = $1 AND p.org_id = $2 AND l.made_at IS NOT NULL GROUP BY 1) z ORDER BY t DESC LIMIT 4`, [id, me])).rows.map((r) => r.h) : [];
  const kind = await require('./stallToday').kindSet(c, me); const plant = kind === 'plant'; if (plant && await SH.meatReady(c)) { const own = x.orgName.slice(0, 120); houses.splice(0, houses.length, own, ...houses.filter((h) => h !== own).slice(0, 3)); } // eslint-disable-line global-require
  const last = (await c.query(`SELECT origin, place, temp_min_c::float8 AS temp_min_c, temp_max_c::float8 AS temp_max_c, sell_hours, return_needed, return_place, to_jsonb(tail)->'nego' AS nego FROM market.tail WHERE org_id = $1 AND branch_id = $2 AND status <> 'draft' AND job_id IS NULL ORDER BY created_at DESC LIMIT 1`, [me, id])).rows[0] || null;
  const shots = await SH.list(c, products.map((p) => p.product_id)); const n = (p, k) => shots.get(p.product_id).filter((m) => m.kind === k).length;
  return { stop_open: await require('./stallOrder').isOn(c), branch_id: id, plant, importer: kind === 'importer', media_open: await SH.ready(c), meat_open: await SH.meatReady(c), meat_codes: SH.MEAT, houses, clips_ok: SH.clipsOk(), products: products.map(({ spec_net: sn, spec_gross: sg, spec_country: sc, spec_size: ss, last_w: w, ...p }) => ({ ...p, ...(SH.pick(w) || { gross_kg: sg, net_kg: sn !== null && (sg === null || sn <= sg) ? sn : null, grown_country: sc || null, grown_city: null, size_no: ss ? String(ss).slice(0, 60) : null }), grade: null, cond_note: null, made_at: null, photos: n(p, 'photo'), clips: n(p, 'clip'), price: p.price ? { ...p.price, tiers: p.price.tiers.map((t) => ({ min_qty: Number(t.min_qty), unit_price: Number(t.unit_price) })) } : null })), today: day, origins, last_tail: last };
}

/** ราคาใหม่ของขั้นแรก → ทุกขั้นขยับด้วยส่วนต่างเดียวกัน */
function shift(tiers, price, min) {
  if (!tiers || !tiers.length) return [{ min_qty: min || 1, unit_price: price }];
  const diff = price - Number(tiers[0].unit_price); return tiers.map((t) => ({ min_qty: Number(t.min_qty), unit_price: r2(Number(t.unit_price) + diff) }));
}

/** ราคาซื้อเยอะหนึ่งขั้นที่ร้านแจ้งพร้อมของเข้า: แทนขั้นเดิมที่จำนวนเท่ากัน ขั้นที่สูงกว่าอยู่ต่อเมื่อยังถูกกว่า */
function withBulk(tiers, bulk, wrong) {
  if (!bulk) return tiers; if (bulk.min_qty <= tiers[0].min_qty || bulk.unit_price >= tiers[0].unit_price) wrong();
  return [...tiers.filter((t) => t.min_qty < bulk.min_qty && t.unit_price > bulk.unit_price), bulk, ...tiers.filter((t) => t.min_qty > bulk.min_qty && t.unit_price < bulk.unit_price)];
}

async function post(c, me, x, b, { branch, staff, role, requestId, branchOf }) {
  if (!requestId) bad('request_id'); const list = Array.isArray(b.lines) ? b.lines : []; if (!list.length || list.length > MAX) bad('lines');
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_arrival:' || $1::text))`, [me]);
  const origin = text(b.origin, 'origin', 0, 200); const day = today(); const seen = new Set(); const rows = []; const at = (i, k) => `lines.${i + 1}.${k}`;
  for (const [i, l] of list.entries()) {
    const id = str(l && l.product_id); if (!M.isUuid(id) || seen.has(id)) bad(at(i, 'product_id')); seen.add(id);
    const exp = str(l.expires_on) || null; if (exp && (!M.isDate(exp) || exp < day)) bad(at(i, 'expires_on')); const lot = text(l.lot_no, at(i, 'lot_no'), 0, 60); const made = str(l.made_on) || null; if (made && (!M.isDate(made) || made > day || (exp && exp < made))) bad(at(i, 'made_on'));
    const bulk = l.bulk ? { min_qty: num(l.bulk.min_qty, at(i, 'bulk'), { above: true }), unit_price: num(l.bulk.unit_price, at(i, 'bulk'), { above: true, dp: 2, max: 1e9 }) } : null;
    const stop = await require('./stallOrder').readStop(c, l.sell_until ?? b.sell_until, exp, at(i, 'sell_until')); // eslint-disable-line global-require, no-await-in-loop
    rows.push({ i, id, bulk, stop, qty: num(l.qty, at(i, 'qty'), { above: true }), price: num(l.unit_price, at(i, 'unit_price'), { above: true, dp: 2, max: 1e9, required: false }), facts: SH.facts(l, (k) => at(i, k)), exp, made, lot: lot === '-' ? null : lot || null });
  }
  if (rows.some((r) => r.price !== null || r.bulk) && staff && role !== 'market.manager') fail(403, 'staff_permission_denied');
  const products = new Map((await c.query(
    `SELECT p.*, k.required_docs, pb.min_qty::float8 AS branch_min, z.track_lots, z.track_expiry FROM market.product p JOIN market.category k USING (category_code) JOIN market.product_branch pb ON pb.product_id = p.product_id AND pb.branch_id = $3 JOIN LATERAL (SELECT s.track_lots, s.track_expiry FROM market.category_schema s WHERE s.category_code = p.category_code AND s.status = 'published' LIMIT 1) z ON true
      WHERE p.product_id = ANY($1::uuid[]) AND p.org_id = $2 AND p.status <> 'archived' AND p.fuel_type IS NULL ORDER BY p.product_id FOR UPDATE OF p`, [[...seen], me, branch.branch_id])).rows.map((p) => [p.product_id, p]));
  const miss = rows.find((r) => !products.has(r.id)); if (miss) bad(at(miss.i, 'product_id'));
  const repeat = (await c.query(`SELECT 1 FROM market.stock_move m JOIN market.lot l USING (lot_id) JOIN market.product p USING (product_id) WHERE p.org_id = $1 AND l.product_id = ANY($2::uuid[]) AND m.kind = 'receive' AND m.request_id = $3 LIMIT 1`, [me, [...seen], requestId])).rowCount > 0;
  const tells = await SH.ready(c); const items = []; const lots = []; const branches = (await c.query(`SELECT count(*)::int AS n FROM market.branch WHERE org_id = $1 AND kind = 'shop' AND status <> 'closed'`, [me])).rows[0].n;
  for (const r of rows) {
    /* eslint-disable no-await-in-loop */
    const p = products.get(r.id); if (p.track_expiry && !r.exp) bad(at(r.i, 'expires_on'), { name: p.name }); if (r.made && !SH.MEAT.includes(p.category_code)) bad(at(r.i, 'made_on')); let price = null; let lotNo = r.lot;
    if (!repeat) {
      if (!lotNo && (p.track_lots || r.exp || r.made || r.stop || origin)) {
        const head = `R${day.slice(2).replace(/-/g, '')}-`; const n = (await c.query('SELECT count(*)::int AS n FROM market.lot WHERE product_id = $1 AND branch_id = $2 AND lot_no LIKE $3', [p.product_id, branch.branch_id, `${head}%`])).rows[0].n; lotNo = `${head}${n + 1}`;
        while ((await c.query('SELECT 1 FROM market.lot WHERE product_id = $1 AND branch_id = $2 AND lot_no = $3', [p.product_id, branch.branch_id, lotNo])).rowCount) lotNo = `${head}${Number(lotNo.slice(head.length)) + 1}`;
      }
      const got = await M.receive(c, { productId: p.product_id, branchId: branch.branch_id, lotNo: lotNo || '-', origin, producedOn: r.made, expiresOn: r.exp, qty: r.qty, reason: 'ประกาศของเข้าวันนี้', requestId, actor: x.actor }).catch((e) => { if (e.body && e.body.error === 'lot_dates_differ') bad(at(r.i, 'lot_no'), { name: p.name, reason: 'lot_dates_differ' }); if (e.body && e.body.error === 'tail_lot') bad(at(r.i, 'lot_no'), { name: p.name, reason: 'tail_lot' }); throw e; });
      if (r.stop) await c.query('UPDATE market.lot SET sell_until = $2 WHERE lot_id = $1', [got.lot_id, r.stop]);
      if (tells && SH.pick(r.facts)) await SH.setLot(c, got.lot_id, r.facts);
      lots.push({ lot_id: got.lot_id, product_id: p.product_id, name: p.name, unit: p.unit, qty: r.qty, min_qty: p.branch_min });
      if (r.price !== null || r.bulk) {
        const now = (await c.query(`SELECT ${PRICE_SQL} AS price FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE pb.product_id = $1 AND pb.branch_id = $2`, [p.product_id, branch.branch_id])).rows[0].price;
        if (r.price === null) { if (!now) bad(at(r.i, 'unit_price'), { name: p.name }); r.price = Number(now.tiers[0].unit_price); }
        if (!now || Number(now.tiers[0].unit_price) !== r.price || r.bulk) {
          const tiers = withBulk(shift(now && now.tiers, r.price, p.branch_min), r.bulk, () => bad(at(r.i, 'bulk'), { name: p.name })); if (tiers.some((t) => !(t.unit_price > 0))) bad(at(r.i, 'unit_price'), { name: p.name, reason: 'tiers' });
          // ร้านสาขาเดียวใช้ราคาชุดเดิมของร้าน · หลายสาขาเปลี่ยนเฉพาะสาขาที่ประกาศ สาขาอื่นไม่กระทบ
          const scope = staff || branches > 1 || (now && now.branch_id) ? branch.branch_id : undefined; price = (await MP.save(c, me, x, p, { branch_id: scope, tiers, note: 'ประกาศของเข้าวันนี้' }, staff, { branchOf })).status;
        }
      }
    }
    items.push({ product_id: p.product_id, name: p.name, unit: p.unit, qty: r.qty, lot_no: lotNo, price });
    /* eslint-enable no-await-in-loop */
  }
  for (const i of items) { // eslint-disable-line no-restricted-syntax
    const s = (await c.query('SELECT market.available($1, $2)::float8 AS n, EXISTS (SELECT 1 FROM market.lot l JOIN market.stock_move m USING (lot_id) WHERE l.product_id = $1 AND l.branch_id = $2 AND m.request_id = $3 AND l.status = $4) AS held', [i.product_id, branch.branch_id, requestId, 'hold'])).rows[0]; i.available = s.n; i.held = s.held; i.blockers = await M.blockers(c, i.product_id, branch.branch_id); // eslint-disable-line no-await-in-loop
  }
  // ผู้ติดตามแผงได้รับแจ้งเฉพาะของที่สั่งได้แล้ว (lib/smartStall.js)
  const told = repeat ? 0 : await SS.tellNew(c, branch, lots.filter((l) => { const i = items.find((z) => z.product_id === l.product_id); return i && !i.held && !i.blockers.length; }));
  if (!repeat) await M.log(c, { org: me, branch: branch.branch_id, subject: 'arrival', id: requestId, action: 'announced', detail: { name: '', count: items.length }, actor: x.actor });
  return { items, repeat, told };
}
module.exports = { sheet, post, shift };
