/**
 * ศูนย์รับส่งสินค้า (ระบบขนส่งรวม ช่วง 6 — db/grant_logistics_hub_lg6.sql)
 *   receive()   รับเข้าที่หน้าเคาน์เตอร์ (หลายล็อตต่อใบรับ) → ล็อตพร้อมป้าย QR
 *   arrive()    รถส่งของลงที่ศูนย์ (lib/multiStop.js เรียก) → ล็อตสถานะ "รอตรวจรับ" ผูกกับล็อตเดิมของรถ · เรียกซ้ำไม่เกิดล็อตซ้ำ
 *   check()     ตรวจนับและจัดเก็บ · adjust / collect / update   ปรับยอด · ผู้รับมารับเอง · โซน/ปลายทาง
 *   outPlan()   เลือกล็อตออกจากศูนย์ → แผนหลายจุดส่ง (รวมล็อตปลายทางเดียวกัน) · allocate() กันยอดให้งานนั้น
 *   trace()     เส้นทางของล็อตข้ามหลายรถหลายศูนย์
 * ยอด: on_hand = อยู่ในศูนย์ · allocated = จัดขึ้นรถแล้วรอรถมารับ · พร้อมใช้ = on_hand − allocated (ฐานข้อมูลไม่ยอมให้ติดลบ)
 */
const crypto = require('crypto');
const FB = require('./fleetBooking');
const WP = require('./workProof');
const NT = require('./workNotify');
const MS = require('./multiStop');

const { httpErr } = FB;
const str = (v) => String(v ?? '').trim();
const n = (v) => (v === null || v === undefined ? null : Number(v));
const r3 = (x) => Math.round(Number(x) * 1000) / 1000;
const bad = (field) => { throw httpErr(400, 'invalid_input', { field }); };
const qr = () => crypto.randomBytes(18).toString('base64url');
const text = (v, field, min, max) => { const t = str(v); if (t.length < min || t.length > max) bad(field); return t || null; };
const qty = (v, field, min = 0) => { const x = Number(v === '' || v === null || v === undefined ? 0 : v); if (!(x >= min && x < 1e8)) bad(field); return r3(x); };
const move = (c, id, kind, quantity, { jobId = null, person = null, detail = null, actor }) => c.query('INSERT INTO logistics.hub_movement (hub_lot_id, kind, quantity, job_id, person_name, detail, actor) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, kind, quantity, jobId, person, detail, actor]);
const log = (c, hubId, action, detail, actor) => c.query('INSERT INTO logistics.hub_log (hub_id, action, detail, actor) VALUES ($1, $2, $3, $4)', [hubId, action, JSON.stringify(detail || {}), actor]);
const receiptNo = async (c) => (await c.query(`SELECT 'HR-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('logistics.hub_receipt_seq')::text, 5, '0') AS no`)).rows[0].no;

const out = (l) => ({ hub_lot_id: l.hub_lot_id, hub_id: l.hub_id, lot_no: l.lot_no, qr_token: l.qr_token, receipt_no: l.receipt_no, source: l.source, origin_lot_no: l.origin_lot_no, sender_name: l.sender_name, sender_phone: l.sender_phone, product: l.product, cargo_type: l.cargo_type, cargo_th: MS.CARGO_TH[l.cargo_type], grade: l.grade, package: l.package, unit: l.unit,
  qty_expected: n(l.qty_expected), qty_received: n(l.qty_received), qty_damaged: n(l.qty_damaged), qty_missing: n(l.qty_missing), on_hand: n(l.on_hand), allocated: n(l.allocated), available: r3(Number(l.on_hand) - Number(l.allocated)), tons: r3(Number(l.status === 'expected' ? l.qty_expected : l.on_hand) * Number(l.unit_tons)), unit_tons: Number(l.unit_tons),
  temp_min_c: n(l.temp_min_c), temp_max_c: n(l.temp_max_c), zone: l.zone, dest: l.dest, order_ref: l.order_ref, note: l.note, status: l.status, received_at: l.received_at, created_at: l.created_at, job_no: l.job_no || null });
async function lockLot(c, id, org) {
  const l = /^[0-9a-f-]{36}$/i.test(str(id)) ? (await c.query('SELECT l.*, h.owner_org_id, h.name AS hub_name FROM logistics.hub_lot l JOIN logistics.hub h ON h.hub_id = l.hub_id WHERE l.hub_lot_id = $1 FOR UPDATE OF l', [id])).rows[0] : null;
  if (!l || (org && l.owner_org_id !== org)) throw httpErr(404, 'lot_not_found');
  return l;
}

// ---------------------------------------------------------------- รับเข้า
async function receive(c, hub, body, { actor, org }) {
  if (hub.status !== 'active') throw httpErr(409, 'hub_not_active', { hub: hub.name });
  const b = body || {}; const name = text(b.sender_name, 'sender_name', 2, 150); const phone = str(b.sender_phone).replace(/[\s-]/g, '') || null; if (phone && !/^\+?[0-9]{9,12}$/.test(phone)) bad('sender_phone');
  if (!Array.isArray(b.lots) || !b.lots.length || b.lots.length > 50) bad('lots');
  const files = WP.readFiles(b.files); const no = await receiptNo(c); const lots = [];
  for (const [i, x] of b.lots.entries()) {
    const f = `lots[${i}]`; const s = x || {}; const cargo = str(s.cargo_type); if (!Object.hasOwn(MS.CARGO_TH, cargo)) bad(`${f}.cargo_type`);
    if (hub.cargo_types.length && !hub.cargo_types.includes(cargo)) throw httpErr(409, 'cargo_not_accepted', { cargo_th: MS.CARGO_TH[cargo] });
    const good = qty(s.quantity, `${f}.quantity`); const dmg = qty(s.qty_damaged, `${f}.qty_damaged`); if (!(good + dmg > 0)) bad(`${f}.quantity`); const w = Number(s.weight_tons); if (!(w > 0 && w <= 200)) bad(`${f}.weight_tons`);
    const t = (v) => (v === undefined || v === null || v === '' ? null : Number(v)); const lo = t(s.temp_min_c); const hi = t(s.temp_max_c); if ((lo === null) !== (hi === null) || (lo !== null && !(lo <= hi && lo >= -40 && hi <= 40))) bad(`${f}.temp_min_c`);
    const dest = s.dest ? await MS.readPlace(c, s.dest, `${f}.dest`, org) : null; // eslint-disable-line no-await-in-loop
    // eslint-disable-next-line no-await-in-loop
    const l = (await c.query(
      `INSERT INTO logistics.hub_lot (hub_id, qr_token, receipt_no, source, sender_name, sender_phone, product, cargo_type, grade, package, unit, qty_expected, qty_received, qty_damaged, on_hand, unit_tons, temp_min_c, temp_max_c, zone, dest, order_ref, note, status, received_at, received_by)
       VALUES ($1, $2, $3, 'counter', $4, $5, $6, $7, $8, $9, $10, $11::numeric + $12::numeric, $11, $12, $11, $13::numeric / ($11::numeric + $12::numeric), $14, $15, $16, $17, $18, $19, CASE WHEN $11::numeric > 0 THEN 'stored' ELSE 'closed' END, now(), $20) RETURNING *`,
      [hub.hub_id, qr(), no, name, phone, text(s.product, `${f}.product`, 1, 200), cargo, text(s.grade, `${f}.grade`, 0, 60), text(s.package, `${f}.package`, 0, 60), text(s.unit, `${f}.unit`, 1, 30), good, dmg, w, lo, hi, text(s.zone, `${f}.zone`, 0, 60), dest ? JSON.stringify(dest) : null, text(s.order_ref, `${f}.order_ref`, 0, 100), text(s.note, `${f}.note`, 0, 500), actor],
    )).rows[0];
    await move(c, l.hub_lot_id, 'receive', good, { person: name, detail: dmg ? `เสียหาย ${dmg} ${l.unit}` : null, actor }); // eslint-disable-line no-await-in-loop
    if (files.length && i === 0) await WP.saveFiles(c, 'hub_lot', l.hub_lot_id, files, actor); // eslint-disable-line no-await-in-loop
    lots.push(l);
  }
  await log(c, hub.hub_id, 'received', { receipt_no: no, lots: lots.length, sender: name }, actor);
  return { receipt_no: no, lots: lots.map(out) };
}
/** รถลงของที่ศูนย์: ยอดดี+เสียหายที่คนขับ/ศูนย์บันทึก = ยอดที่ศูนย์ต้องตรวจนับ */
async function arrive(c, j, stop, rows, v) {
  const got = rows.filter((x) => x.good + x.damaged > 0); if (!got.length) return;
  const who = (await c.query('SELECT o.org_name, f.full_name FROM procurement.transport_job t LEFT JOIN identity.organization o ON o.org_id = t.requester_org_id LEFT JOIN identity.farmer f ON f.farmer_id = t.requester_farmer_id WHERE t.job_id = $1', [j.job_id])).rows[0]; let no = null; let made = 0;
  for (const x of got) {
    if ((await c.query('SELECT 1 FROM logistics.hub_lot WHERE source_stop_id = $1 AND source_lot_id = $2', [stop.stop_id, x.lot_id])).rowCount) continue; // eslint-disable-line no-continue, no-await-in-loop
    no = no || await receiptNo(c); const l = v.lots.find((y) => y.lot_id === x.lot_id); made += 1; // eslint-disable-line no-await-in-loop
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      `INSERT INTO logistics.hub_lot (hub_id, qr_token, receipt_no, source, source_stop_id, source_lot_id, origin_lot_no, sender_name, sender_org_id, sender_farmer_id, product, cargo_type, grade, package, unit, qty_expected, qty_damaged, unit_tons, temp_min_c, temp_max_c, dest, order_ref)
       VALUES ($1, $2, $3, 'truck', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) ON CONFLICT DO NOTHING`,
      [stop.hub_id, qr(), no, stop.stop_id, x.lot_id, l.lot_no, (who.org_name || who.full_name || 'ผู้เรียกรถ').slice(0, 150), j.requester_org_id, j.requester_farmer_id, l.product, l.cargo_type, l.grade, l.package, l.unit, r3(x.good + x.damaged), x.damaged, l.weight_tons / l.quantity, l.temp_min_c, l.temp_max_c, l.onward ? JSON.stringify(l.onward) : null, l.owner_name ? l.owner_name.slice(0, 100) : null],
    );
  }
  if (!made) return;
  const h = (await c.query('SELECT owner_org_id, name FROM logistics.hub WHERE hub_id = $1', [stop.hub_id])).rows[0];
  await log(c, stop.hub_id, 'truck_arrived', { job_no: j.job_no, lots: made }, 'system');
  await NT.add(c, { org: h.owner_org_id }, { kind: 'transport_job', id: j.job_id }, `📦 ${h.name}: มีสินค้าถึงศูนย์ รอตรวจรับ`, `${j.job_no} · ${made} ล็อต`, null);
}
async function check(c, l, b, { actor }) {
  if (l.status !== 'expected') throw httpErr(409, 'lot_already_received');
  const exp = Number(l.qty_expected); const good = b.good === undefined ? r3(exp - Number(l.qty_damaged)) : qty(b.good, 'good'); const dmg = b.damaged === undefined ? (b.good === undefined ? Number(l.qty_damaged) : 0) : qty(b.damaged, 'damaged'); const miss = b.missing === undefined ? r3(exp - good - dmg) : qty(b.missing, 'missing'); const at = { lot_no: l.lot_no, planned: exp, unit: l.unit, got: r3(good + dmg + miss) };
  if (at.got > exp || miss < 0) throw httpErr(409, 'over_lot_quantity', at); if (at.got < exp) throw httpErr(400, 'lot_quantity_mismatch', at);
  const r = (await c.query(`UPDATE logistics.hub_lot SET qty_received = $2, qty_damaged = $3, qty_missing = $4, on_hand = $2, zone = COALESCE($5, zone), note = COALESCE($6, note), status = CASE WHEN $2::numeric > 0 THEN 'stored' ELSE 'closed' END, received_at = GREATEST(clock_timestamp(), (SELECT done_at FROM logistics.work_stop WHERE stop_id = source_stop_id)), received_by = $7, updated_at = now() WHERE hub_lot_id = $1 RETURNING *`,
    [l.hub_lot_id, good, dmg, miss, text(b.zone, 'zone', 0, 60), text(b.note, 'note', 0, 500), actor])).rows[0];
  await move(c, l.hub_lot_id, 'receive', good, { detail: [dmg ? `เสียหาย ${dmg}` : '', miss ? `ขาด ${miss}` : ''].filter(Boolean).join(' · ') || null, actor });
  const w = (await c.query('SELECT s.job_id FROM logistics.work_stop s WHERE s.stop_id = $1', [l.source_stop_id])).rows[0];
  if (w) await NT.add(c, { org: l.sender_org_id, farmer: l.sender_farmer_id }, { kind: 'transport_job', id: w.job_id }, `📦 ${l.hub_name} ตรวจรับแล้ว: ${l.product}`, `${l.lot_no} · ดี ${good} ${l.unit}${dmg ? ` · เสียหาย ${dmg}` : ''}${miss ? ` · ขาด ${miss}` : ''}`, '/transport-request.html');
  return out(r);
}

// ---------------------------------------------------------------- ในศูนย์
async function update(c, l, b, { actor, org }) {
  if (l.status === 'closed') throw httpErr(409, 'lot_closed');
  const zone = b.zone === undefined ? l.zone : text(b.zone, 'zone', 0, 60); const note = b.note === undefined ? l.note : text(b.note, 'note', 0, 500); const dest = b.dest === undefined ? l.dest : b.dest === null ? null : await MS.readPlace(c, b.dest, 'dest', org);
  const r = (await c.query('UPDATE logistics.hub_lot SET zone = $2, note = $3, dest = $4, updated_at = now() WHERE hub_lot_id = $1 RETURNING *', [l.hub_lot_id, zone, note, dest ? JSON.stringify(dest) : null])).rows[0];
  if (zone !== l.zone) await move(c, l.hub_lot_id, 'move', 0, { detail: `${l.zone || '–'} → ${zone || '–'}`, actor });
  return out(r);
}
async function take(c, l, amount, kind, o) {
  if (l.status !== 'stored') throw httpErr(409, l.status === 'expected' ? 'lot_not_checked' : 'lot_closed'); const free = r3(Number(l.on_hand) - Number(l.allocated));
  if (amount > free) throw httpErr(409, 'over_available', { lot_no: l.lot_no, available: free, unit: l.unit });
  const r = (await c.query(`UPDATE logistics.hub_lot SET on_hand = on_hand - $2::numeric, status = CASE WHEN on_hand - $2::numeric = 0 THEN 'closed' ELSE status END, updated_at = now() WHERE hub_lot_id = $1 RETURNING *`, [l.hub_lot_id, amount])).rows[0];
  await move(c, l.hub_lot_id, kind, -amount, o); return out(r);
}
/** นับใหม่แล้วได้ยอดจริง quantity (ต้องไม่ต่ำกว่ายอดที่จัดขึ้นรถไว้) */
async function adjust(c, l, b, { actor }) {
  const to = qty(b.quantity, 'quantity'); const why = text(b.reason, 'reason', 3, 300); if (l.status !== 'stored') throw httpErr(409, l.status === 'expected' ? 'lot_not_checked' : 'lot_closed');
  if (to < Number(l.allocated)) throw httpErr(409, 'below_allocated', { allocated: Number(l.allocated), unit: l.unit }); if (to > Number(l.qty_expected)) throw httpErr(409, 'over_lot_quantity', { lot_no: l.lot_no, planned: Number(l.qty_expected), unit: l.unit, got: to });
  const r = (await c.query(`UPDATE logistics.hub_lot SET on_hand = $2, status = CASE WHEN $2::numeric = 0 THEN 'closed' ELSE status END, updated_at = now() WHERE hub_lot_id = $1 RETURNING *`, [l.hub_lot_id, to])).rows[0];
  await move(c, l.hub_lot_id, 'adjust', r3(to - Number(l.on_hand)), { detail: why, actor }); return out(r);
}
async function collect(c, l, b, { actor }) {
  const who = text(b.person_name, 'person_name', 2, 120); const files = WP.readFiles(b.files); if (!files.length) throw httpErr(400, 'photo_or_signature_required');
  const r = await take(c, l, qty(b.quantity, 'quantity', 0.001), 'collect', { person: who, detail: text(b.note, 'note', 0, 300), actor }); await WP.saveFiles(c, 'hub_lot', l.hub_lot_id, files, actor); return r;
}

// ---------------------------------------------------------------- ออกจากศูนย์
const placeKey = (p) => (p.hub_id ? `hub:${p.hub_id}` : `${Number(p.lat).toFixed(4)},${Number(p.lng).toFixed(4)},${p.contact_phone}`);
/** lines: [{ hub_lot_id, quantity?, dest? }] → แผน { stops, lots } + รายการที่ต้องกันยอด */
async function outPlan(c, hub, lines, { org }) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 100) bad('lines');
  const rows = new Map(); for (const id of [...new Set(lines.map((x) => str(x && x.hub_lot_id)))].sort()) { const l = await lockLot(c, id, org); if (l.hub_id !== hub.hub_id) throw httpErr(404, 'lot_not_found'); rows.set(id, l); } // eslint-disable-line no-await-in-loop
  const sum = new Map(); const drops = new Map();
  for (const [i, x] of lines.entries()) {
    const l = rows.get(str(x.hub_lot_id)); if (l.status !== 'stored') throw httpErr(409, l.status === 'expected' ? 'lot_not_checked' : 'lot_closed', { lot_no: l.lot_no });
    const free = r3(Number(l.on_hand) - Number(l.allocated)); const q = x.quantity === undefined || x.quantity === null || x.quantity === '' ? r3(free - (sum.get(l.hub_lot_id) || 0)) : qty(x.quantity, `lines[${i}].quantity`, 0.001); const total = r3((sum.get(l.hub_lot_id) || 0) + q);
    if (total > free || !(q > 0)) throw httpErr(409, 'over_available', { lot_no: l.lot_no, available: free, unit: l.unit }); sum.set(l.hub_lot_id, total);
    const d = x.dest ? await MS.readPlace(c, x.dest, `lines[${i}].dest`, org) : l.dest && l.dest.hub_id ? MS.hubPlace(await MS.hubFor(c, l.dest.hub_id, org)) : l.dest; if (!d) throw httpErr(400, 'dest_required', { lot_no: l.lot_no }); // eslint-disable-line no-await-in-loop
    if (d.hub_id === hub.hub_id) throw httpErr(400, 'dest_same_hub', { lot_no: l.lot_no });
    const k = placeKey(d); if (!drops.has(k)) drops.set(k, { kind: 'delivery', hub_id: null, ...d, due_from: null, due_to: null, lots: {} }); const s = drops.get(k); s.lots[l.lot_no] = r3((s.lots[l.lot_no] || 0) + q);
  }
  const lots = [...rows.values()].map((l) => ({ lot_no: l.lot_no, product: l.product, cargo_type: l.cargo_type, grade: l.grade, package: l.package, quantity: sum.get(l.hub_lot_id), unit: l.unit, weight_tons: Math.max(0.001, r3(sum.get(l.hub_lot_id) * Number(l.unit_tons))), temp_min_c: n(l.temp_min_c), temp_max_c: n(l.temp_max_c), owner_name: l.order_ref || l.sender_name, onward: null, source_job_id: null, hub_lot_id: l.hub_lot_id }));
  const cfg = await MS.settings(c); if (drops.size + 1 > cfg.max_stops) throw httpErr(400, 'too_many_stops', { max: cfg.max_stops });
  return { stops: [{ kind: 'pickup', ...MS.hubPlace(hub), due_from: null, due_to: null, lots: Object.fromEntries(lots.map((l) => [l.lot_no, l.quantity])) }, ...drops.values()], lots };
}
async function allocate(c, plan, jobId, actor) {
  for (const l of plan.lots) { await c.query('UPDATE logistics.hub_lot SET allocated = allocated + $2, updated_at = now() WHERE hub_lot_id = $1', [l.hub_lot_id, l.quantity]); await move(c, l.hub_lot_id, 'allocate', l.quantity, { jobId, actor }); } // eslint-disable-line no-await-in-loop
}

// ---------------------------------------------------------------- เส้นทางของล็อต
const LOT = `SELECT l.*, h.name AS hub_name, h.province AS hub_province, h.owner_org_id FROM logistics.hub_lot l JOIN logistics.hub h ON h.hub_id = l.hub_id`;
/** ลำดับเหตุการณ์ข้ามรถและศูนย์ — ไม่มีชื่อบุคคล ที่อยู่ หรือเบอร์ (ใช้ในหน้าสาธารณะจาก QR ได้) */
async function trace(c, lot) {
  const steps = []; const put = (at, kind, t, place, extra = {}) => { if (at) steps.push({ at, kind, text: t, place, ...extra }); };
  const inbound = async (l) => {
    if (!l.source_stop_id) return;
    const s = (await c.query(`SELECT j.job_no, j.departed_at, s.done_at, w.hub_lot_id, w.lot_id, (SELECT p.province FROM logistics.work_stop p JOIN logistics.work_stop_lot x ON x.stop_id = p.stop_id WHERE p.job_id = j.job_id AND p.kind = 'pickup' AND x.lot_id = w.lot_id ORDER BY p.seq LIMIT 1) AS from_province FROM logistics.work_stop s JOIN procurement.transport_job j ON j.job_id = s.job_id JOIN logistics.work_lot w ON w.lot_id = $2 WHERE s.stop_id = $1`, [l.source_stop_id, l.source_lot_id])).rows[0];
    if (s.hub_lot_id && steps.length < 40) { const up = (await c.query(`${LOT} WHERE l.hub_lot_id = $1`, [s.hub_lot_id])).rows[0]; await inbound(up); put(up.received_at, 'hub', 'รับเข้าศูนย์', `${up.hub_name} (${up.hub_province})`); }
    put(s.departed_at, 'truck', `ออกจากต้นทาง ${s.job_no}`, s.from_province); put(s.done_at, 'arrive', 'รถส่งถึงศูนย์', `${l.hub_name} (${l.hub_province})`);
  };
  await inbound(lot); put(lot.received_at, 'hub', `ศูนย์ตรวจรับ ${Number(lot.qty_received).toLocaleString('th-TH')} ${lot.unit}`, `${lot.hub_name} (${lot.hub_province})`);
  const onward = async (l, depth) => {
    for (const x of (await c.query(`SELECT j.job_no, j.departed_at, s.stop_id, s.status, s.done_at, s.province, s.hub_id, w.lot_id, x.qty_planned, x.qty_good FROM logistics.work_lot w JOIN procurement.transport_job j ON j.job_id = w.job_id AND j.status <> 'cancelled' JOIN logistics.work_stop_lot x ON x.lot_id = w.lot_id JOIN logistics.work_stop s ON s.stop_id = x.stop_id AND s.kind = 'delivery' WHERE w.hub_lot_id = $1 ORDER BY j.created_at, s.seq`, [l.hub_lot_id])).rows) {
      put(x.departed_at, 'truck', `ออกจากศูนย์ ${x.job_no} · ${Number(x.qty_planned).toLocaleString('th-TH')} ${l.unit}`, `ไป${x.province}`);
      if (x.status === 'delivered') put(x.done_at, x.hub_id ? 'arrive' : 'delivered', `ส่งถึง${x.hub_id ? 'ศูนย์' : 'ผู้รับ'} ${Number(x.qty_good).toLocaleString('th-TH')} ${l.unit}`, x.province);
      if (x.hub_id && depth < 5) for (const d of (await c.query(`${LOT} WHERE l.source_stop_id = $1 AND l.source_lot_id = $2`, [x.stop_id, x.lot_id])).rows) { put(d.received_at, 'hub', 'ศูนย์ตรวจรับ', `${d.hub_name} (${d.hub_province})`); await onward(d, depth + 1); } // eslint-disable-line no-await-in-loop
    }
    for (const m of (await c.query(`SELECT quantity, created_at FROM logistics.hub_movement WHERE hub_lot_id = $1 AND kind = 'collect' ORDER BY movement_id`, [l.hub_lot_id])).rows) put(m.created_at, 'delivered', `ผู้รับมารับเอง ${Math.abs(Number(m.quantity)).toLocaleString('th-TH')} ${l.unit}`, l.hub_name);
  };
  await onward(lot, 0);
  const uniq = new Set(); return steps.filter((s) => { const k = `${s.kind}|${s.text}|${new Date(s.at).getTime()}`; if (uniq.has(k)) return false; uniq.add(k); return true; }).sort((a, b) => new Date(a.at) - new Date(b.at));
}
async function byToken(c, t) { return /^[A-Za-z0-9_-]{20,64}$/.test(str(t)) ? (await c.query(`${LOT} WHERE l.qr_token = $1`, [str(t)])).rows[0] || null : null; }

module.exports = { out, lockLot, receive, arrive, check, update, take, adjust, collect, outPlan, allocate, trace, byToken, LOT, log, receiptNo };
