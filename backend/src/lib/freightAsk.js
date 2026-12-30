/**
 * ขอราคาขนส่งก่อนยืนยันสั่งซื้อ (จัดซื้ออัจฉริยะ ช่วง 2 · grant_market_sourcing_sp2.sql · FR-06 ถึง FR-10)
 *   open()     รถหนึ่งคันในแผน = หนึ่งคำขอ → ส่งให้คิวและรถอิสระที่วิ่งเส้นทางนี้และมีรถผ่านเงื่อนไขจริง (ใช้ตัวกรองของ lib/dispatch.js)
 *   offer()    เสนอราคาแยกรายการ แก้ได้ เก็บทุกครั้ง · คิวที่ตั้งราคาตั้งต้นไว้ ระบบเสนอแทนทันที
 *   counter()  ผู้ซื้อต่อราคา → ผู้เสนอตกลงหรือเสนอใหม่ · choose() เลือกแล้วกันรถจริงในปฏิทินกลาง มีเวลาหมด
 *   settle()   ยืนยันสั่งซื้อ: รถที่กันไว้อยู่ต่อจนถึงวันรับของ · launch() เรียกรถด้วยราคาที่ตกลง
 *     เลือกคิว → เสนอรถที่กันไว้ แล้วรถอื่นในคิวเดียวกันตามลำดับ · เลือกรถอิสระ → รถคันที่เสนอได้งานทันที
 * ผู้เสนอไม่เห็นราคากัน ไม่เห็นราคาสินค้า ชื่อร้าน และเบอร์ติดต่อ · ค่ารถผู้ซื้อจ่ายผู้ขนส่งโดยตรง
 */
const M = require('./marketCore');
const FB = require('./fleetBooking');
const DP = require('./dispatch');
const MS = require('./multiStop');
const FP = require('./freightPricing');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M;
const HOUR = 3600e3; const MIN = 60e3; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100; const r3 = (n) => Math.round(n * 1000) / 1000;
const baht = (n) => Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); const when = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const PARTS = [['base', 'ค่าขนส่ง'], ['stops', 'รับหลายจุด'], ['cold', 'ความเย็น'], ['lift', 'ยกสินค้า'], ['wait', 'ค่ารอ'], ['vat', 'ภาษี'], ['other', 'อื่น ๆ']]; const PART_TH = Object.fromEntries(PARTS);
const LINK = '/logistics/dashboard.html?page=freight-asks';
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.freight_ask') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const buyerTo = (a) => (WN.who(a.buyer_type, a.buyer_id));
const tellBuyer = (c, a, title, body) => WN.add(c, buyerTo(a), { kind: 'freight_ask', id: a.ask_id }, title, body, `/market.html#list=${a.list_id}`);
const linkOf = async (c, org) => ((await c.query(`SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = 'Logistics' AND status = 'Verified'`, [org])).rowCount ? LINK : '/coop/dashboard.html');
const tellOrg = async (c, a, org, title, body) => { if (org) await WN.add(c, { org }, { kind: 'freight_ask', id: a.ask_id }, title, body, await linkOf(c, org)); };
const route = (a) => `${a.load.stops.filter((s) => s.kind === 'pickup').map((s) => s.province).filter((p, i, l) => l.indexOf(p) === i).join(', ')} → ${a.load.stops[a.load.stops.length - 1].province}`;
const ASK = 'SELECT a.*, to_char(a.need_by, \'YYYY-MM-DD\') AS need_by FROM market.freight_ask a';
const OFFER = `SELECT f.*, f.total::float8 AS total, f.rate::float8 AS rate, f.counter_price::float8 AS counter_price, i.queue_id, i.org_id, COALESCE(q.name, o.org_name) AS name, q.queue_no, v.license_plate FROM market.freight_offer f JOIN market.freight_invite i USING (invite_id) LEFT JOIN logistics.truck_queue q ON q.queue_id = i.queue_id LEFT JOIN identity.organization o ON o.org_id = i.org_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = f.carrier_vehicle_id`;
const askOf = async (c, id) => (isUuid(id) && (await ready(c)) ? (await c.query(`${ASK} WHERE a.ask_id = $1 FOR UPDATE`, [id])).rows[0] : null) || fail(404, 'ask_not_found');
const setAsk = (c, id, status, extra = '', args = []) => c.query(`UPDATE market.freight_ask SET status = $2, updated_at = now()${extra ? `, ${extra}` : ''} WHERE ask_id = $1`, [id, status, ...args]);
const release = (c, askId, status = 'released') => c.query(`UPDATE logistics.freight_hold SET status = $2, updated_at = now() WHERE ask_id = $1 AND status = 'active' RETURNING *`, [askId, status]);
const holdOf = async (c, askId) => (await c.query(`SELECT * FROM logistics.freight_hold WHERE ask_id = $1 AND status = 'active' AND expires_at > now()`, [askId])).rows[0] || null;

// ------------------------------------------------------------------ รถที่ผ่านเงื่อนไข
const TIERS = ['queue', 'route_primary', 'route_support', 'regional'];
/** รถที่รับเที่ยวนี้ได้จริง เรียงตามลำดับสิทธิ์ · only = { queue } หรือ { org } */
async function trucks(c, a, only = {}) {
  const L = a.load; const cfg = await FB.settings(c); const plan = { start: new Date(a.pickup_at), end: new Date(+new Date(a.arrive_at) + cfg.unload_minutes * MIN) }; const picks = L.stops.filter((s) => s.kind === 'pickup'); const to = L.stops[L.stops.length - 1]; const hold = await holdOf(c, a.ask_id || null); const out = new Map();
  for (const from of [...new Map(picks.map((s) => [s.province, s])).values()]) {
    const j = { job_id: null, source_type: 'market', vehicle_class: L.vehicle_class, weight_tons: Math.max(L.kg, 1) / 1000, volume_cbm: L.m3, temp_min_c: L.lo, temp_max_c: L.hi, origin_province: from.province, origin_lat: from.lat, origin_lng: from.lng, dest_province: to.province, requester_org_id: a.buyer_type === 'organization' ? a.buyer_id : null, rig_need: null, cross_border_id: null, backup: null, contract_id: null, each_queue: true, only_queue: only.queue || null, hold_id: hold && hold.hold_id };
    for (const tier of only.queue ? ['queue'] : only.org ? TIERS.slice(1) : TIERS) {
      let fit = null; /* eslint-disable no-await-in-loop */
      for (const cargo of L.cargo_types) { const seen = (await DP.evaluate(c, { ...j, cargo_type: cargo }, tier, plan, await DP.profileFor(c, cargo))).filter((x) => !x.block && x.org_id !== j.requester_org_id && (!only.org || x.org_id === only.org)); const k = (x) => `${x.key}|${x.queue_id || ''}`; if (!fit) fit = seen; else { const has = new Set(seen.map(k)); fit = fit.filter((x) => has.has(k(x))); } } /* eslint-enable no-await-in-loop */
      for (const x of fit || []) { const k = tier === 'queue' ? `${x.key}|${x.queue_id}` : x.key; if (!out.has(k)) out.set(k, { ...x, tier }); }
    }
  }
  // รถที่ไม่ได้อยู่ในเส้นทางประจำ: พื้นที่ให้บริการที่ตั้งไว้ต้องครอบคลุมปลายทาง และรถที่ประจำคิวแล้วรับผ่านคิว (คิวที่ไม่วิ่งทางนี้จึงไม่ได้คำขอ)
  const loose = [...out.entries()].filter(([, x]) => x.tier === 'regional'); const tied = new Set(loose.length ? (await c.query(`SELECT m.carrier_vehicle_id AS v FROM logistics.truck_queue_member m JOIN logistics.truck_queue q USING (queue_id) WHERE m.carrier_vehicle_id = ANY($1::uuid[]) AND m.status = 'active' AND q.status = 'active'`, [loose.map(([, x]) => x.vehicle_id)])).rows.map((r) => r.v) : []); for (const [k, x] of loose) if (x.route === 0.7 || tied.has(x.vehicle_id)) out.delete(k);
  return { plan, list: [...out.values()] };
}
/** กันรถคันแรกที่ว่างจริง — ฐานข้อมูลปฏิเสธเวลาทับกันเอง จึงลองคันถัดไปได้ */
async function hold(c, a, offer, until) {
  const end = new Date(Math.max(+new Date(a.arrive_at), +new Date(offer.arrive_at || 0))); await release(c, a.ask_id); const t = await trucks(c, { ...a, arrive_at: end }, offer.queue_id ? { queue: offer.queue_id } : { org: offer.org_id }); const list = offer.queue_id ? t.list : t.list.filter((x) => x.vehicle_id === offer.carrier_vehicle_id);
  for (const x of list) {
    /* eslint-disable no-await-in-loop */
    await c.query('SAVEPOINT hold_truck');
    try { const h = (await c.query('INSERT INTO logistics.freight_hold (ask_id, org_id, carrier_vehicle_id, label, start_at, end_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *', [a.ask_id, x.org_id, x.vehicle_id, `กันรถตามราคาที่เสนอ ${a.ask_no}`, t.plan.start, t.plan.end, until])).rows[0]; await c.query('RELEASE SAVEPOINT hold_truck'); return { ...h, license_plate: x.license_plate }; } catch (e) { await c.query('ROLLBACK TO SAVEPOINT hold_truck'); if (!FB.isConflict(e)) throw e; }
    /* eslint-enable no-await-in-loop */
  }
  return null;
}

// ------------------------------------------------------------------ ผู้ซื้อ
/** l = รายการซื้อที่ล็อกแล้ว · p = แผนที่ยังใช้ได้ { plan_id, data, expires_at } */
async function open(c, me, l, p, b) {
  if (!(await ready(c))) fail(409, 'freight_ask_closed'); const minutes = num(b.minutes ?? 120, 'minutes', { min: 15, max: 4320, dp: 0 }); const note = text(b.note, 'note', 0, 300); const one = str(b.truck) ? num(b.truck, 'truck', { min: 1, max: 99, dp: 0 }) : null;
  const live = new Set((await c.query(`SELECT truck FROM market.freight_ask WHERE plan_id = $1 AND status IN ('open', 'chosen')`, [p.plan_id])).rows.map((r) => r.truck)); const list = p.data.trucks.filter((t) => t.stops && (one === null ? !live.has(t.seq) : t.seq === one)); if (!list.length) fail(409, one !== null || !live.size ? 'freight_unknown' : 'freight_asked'); if (one !== null && live.has(one)) fail(409, 'freight_asked');
  const made = []; let until = new Date(p.expires_at);
  for (const t of list) {
    /* eslint-disable no-await-in-loop */
    const pickup = new Date(t.stops[0].planned_at); const close = new Date(Math.min(Date.now() + minutes * MIN, +pickup - 2 * HOUR)); if (close - Date.now() < 10 * MIN) fail(409, 'too_late_to_ask', { pickup_at: pickup });
    const lines = p.data.lines.filter((x) => x.truck === t.seq); const at = new Map(lines.map((x) => [x.site_name.slice(0, 150), x])); const cold = lines.filter((x) => x.lo !== null && x.lo !== undefined); const units = [...new Set(lines.map((x) => x.unit))]; let n = 0;
    const load = { vehicle_class: t.vehicle_class, vehicle: FP.VEHICLE_TH[t.vehicle_class], kg: t.kg, m3: lines.every((x) => x.m3) ? r3(lines.reduce((s, x) => s + x.m3, 0)) : null, lo: cold.length ? Math.max(...cold.map((x) => x.lo)) : null, hi: cold.length ? Math.min(...cold.map((x) => x.hi)) : null, cargo_types: [...new Set(lines.map((x) => x.cargo_type))], packs: units.length === 1 ? { qty: r3(lines.reduce((s, x) => s + x.qty, 0)), unit: units[0] } : null, km: t.km, gathered: p.data.gather_percent > 0, estimate: Boolean(t.estimate), ref: t.freight, access: (l.deliver_to.access || {}).max_vehicle || null,
      stops: t.stops.map((s) => { const x = s.kind === 'pickup' ? at.get(s.name) : l.deliver_to; n += s.kind === 'pickup' ? 1 : 0; return { kind: s.kind, name: s.kind === 'pickup' ? `จุดรับที่ ${n}` : 'จุดส่ง', address: s.kind === 'pickup' && x ? x.address : null, province: s.province, planned_at: s.planned_at, lat: x ? x.lat : null, lng: x ? x.lng : null }; }) };
    const a = (await c.query(`INSERT INTO market.freight_ask (list_id, plan_id, truck, buyer_type, buyer_id, buyer_name, close_at, load, pickup_at, arrive_at, need_by, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *, to_char(need_by, 'YYYY-MM-DD') AS need_by`, [l.list_id, p.plan_id, t.seq, me.type, me.id, me.name, close, JSON.stringify(load), pickup, t.arrive_at, l.need_by, note])).rows[0];
    const found = (await trucks(c, a)).list; const qs = new Map(); const orgs = new Map(); for (const x of found) { const m = x.tier === 'queue' ? qs : orgs; const k = x.tier === 'queue' ? x.queue_id : x.org_id; if (!m.has(k)) m.set(k, { x, n: 0, orgs: new Set() }); m.get(k).n += 1; m.get(k).orgs.add(x.org_id); }
    // บริษัทที่มีรถอยู่ในคิวที่ได้รับคำขอแล้ว เสนอผ่านคิวนั้น ไม่แข่งกับคิวตัวเอง
    const inQueue = new Set([...qs.values()].flatMap((v) => [...v.orgs, v.x.owner_org_id])); const sent = [];
    for (const [id, v] of qs) sent.push({ queue: id, org: v.x.owner_org_id, n: v.n, why: v.x.why }); for (const [id, v] of [...orgs].filter(([k]) => !inQueue.has(k)).slice(0, 40)) sent.push({ queue: null, org: id, n: v.n, why: v.x.why });
    if (!sent.length) { await c.query('UPDATE market.freight_ask SET status = \'cancelled\', closed_note = \'no_bidders\' WHERE ask_id = $1', [a.ask_id]); continue; } // eslint-disable-line no-continue
    for (const s of sent) { const iv = (await c.query('INSERT INTO market.freight_invite (ask_id, queue_id, org_id, trucks, why) VALUES ($1, $2, $3, $4, $5) RETURNING *', [a.ask_id, s.queue, s.org, s.n, s.why])).rows[0]; const auto = s.queue ? await tariffOffer(c, a, iv) : false; if (!auto) await tellOrg(c, a, s.org, 'มีผู้ซื้อขอราคาขนส่ง', `${route(a)} ${load.vehicle} ${load.kg.toLocaleString('th-TH')} กก. รับของ ${when(a.pickup_at)} — เสนอราคาได้ถึง ${when(close)}`); }
    made.push(a); until = new Date(Math.max(+until, Math.min(+close + 2 * HOUR, +pickup))); /* eslint-enable no-await-in-loop */
  }
  if (!made.length) fail(409, 'no_bidders'); await c.query('UPDATE market.buy_plan SET expires_at = GREATEST(expires_at, $2) WHERE plan_id = $1', [p.plan_id, until]); return made.length;
}
/** ราคาตั้งต้นของคิว: เสนอแทนเจ้าของคิวเมื่อเปิดใช้ไว้สำหรับรถขนาดนี้ */
async function tariffOffer(c, a, iv) {
  const t = (await c.query('SELECT start_price::float8 AS s, per_km::float8 AS k, per_stop::float8 AS p FROM logistics.queue_tariff WHERE queue_id = $1 AND vehicle_class = $2 AND active', [iv.queue_id, a.load.vehicle_class])).rows[0]; if (!t) return false; const more = a.load.stops.filter((s) => s.kind === 'pickup').length - 1; const parts = [{ key: 'base', amount: cents(t.s + t.k * a.load.km) }]; if (more > 0 && t.p > 0 && !a.load.gathered) parts.push({ key: 'stops', amount: cents(t.p * more) });
  await saveOffer(c, a, iv, { parts, basis: 'trip', rate: null, vehicle: null, arrive: a.arrive_at, valid: new Date(Math.min(+new Date(a.close_at) + 2 * HOUR, +new Date(a.pickup_at))), terms: null, auto: true }, 'system'); return true;
}
async function saveOffer(c, a, iv, v, actor) {
  const total = cents(v.parts.reduce((n, p) => n + p.amount, 0)); if (!(total > 0) || total > 1e7) bad('price'); await c.query(`UPDATE market.freight_offer SET status = 'replaced' WHERE invite_id = $1 AND status IN ('sent', 'countered')`, [iv.invite_id]);
  return (await c.query('INSERT INTO market.freight_offer (ask_id, invite_id, seq, parts, basis, rate, total, carrier_vehicle_id, arrive_at, valid_until, terms, auto, created_by) VALUES ($1, $2, (SELECT COALESCE(max(seq), 0) + 1 FROM market.freight_offer WHERE invite_id = $2), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING offer_id, seq, total::float8 AS total', [a.ask_id, iv.invite_id, JSON.stringify(v.parts), v.basis, v.rate, total, v.vehicle, v.arrive, v.valid, v.terms, v.auto, actor])).rows[0];
}
const offerOf = async (c, a, id) => (isUuid(str(id)) ? (await c.query(`${OFFER} WHERE f.offer_id = $1 AND f.ask_id = $2`, [str(id), a.ask_id])).rows[0] : null) || fail(404, 'offer_not_found');
const planLive = async (c, a) => { const p = (await c.query('SELECT expires_at FROM market.buy_plan WHERE plan_id = $1 AND used_at IS NULL AND expires_at > now()', [a.plan_id])).rows[0]; if (!p) fail(409, 'plan_expired'); };
async function mine(c, me, listId, askId) { const a = await askOf(c, askId); if (a.list_id !== listId || a.buyer_type !== me.type || a.buyer_id !== me.id) fail(404, 'ask_not_found'); return a; }
async function counter(c, a, b) {
  if (a.status !== 'open') fail(409, 'ask_closed'); await planLive(c, a); const f = await offerOf(c, a, b.offer_id); if (f.status !== 'sent') fail(409, f.status === 'countered' ? 'counter_waiting' : 'offer_closed'); if (f.valid_until <= new Date()) fail(409, 'offer_expired'); const price = num(b.price, 'price', { above: true, dp: 2, max: 1e7 }); if (price >= f.total) fail(409, 'not_lower', { price: f.total });
  await c.query(`UPDATE market.freight_offer SET status = 'countered', counter_price = $2, counter_note = $3, counter_at = now() WHERE offer_id = $1`, [f.offer_id, price, text(b.note, 'note', 0, 300)]); await tellOrg(c, a, f.org_id, 'ผู้ซื้อต่อราคาขนส่ง', `${a.ask_no} ${route(a)}: จาก ${baht(f.total)} เป็น ${baht(price)} บาท — ตกลงหรือเสนอราคาใหม่`);
}
async function choose(c, a, b) {
  if (!['open', 'chosen'].includes(a.status)) fail(409, 'ask_closed'); await planLive(c, a); const f = await offerOf(c, a, b.offer_id); if (f.status === 'chosen' && await holdOf(c, a.ask_id)) return; if (!['sent', 'countered', 'chosen'].includes(f.status)) fail(409, 'offer_closed'); if (f.valid_until <= new Date()) fail(409, 'offer_expired');
  const mins = (await c.query('SELECT freight_hold_minutes AS m FROM market.setting WHERE id = 1')).rows[0].m; const h = await hold(c, a, f, new Date(Date.now() + mins * MIN)); if (!h) fail(409, 'no_truck_left', { name: f.name });
  await c.query(`UPDATE market.freight_offer SET status = 'sent' WHERE ask_id = $1 AND status = 'chosen'`, [a.ask_id]); await c.query(`UPDATE market.freight_offer SET status = 'chosen' WHERE offer_id = $1`, [f.offer_id]); await setAsk(c, a.ask_id, 'chosen', 'offer_id = $3', [f.offer_id]); await c.query('UPDATE market.buy_plan SET expires_at = GREATEST(expires_at, $2) WHERE plan_id = $1', [a.plan_id, h.expires_at]);
}
const unchoose = async (c, a) => { if (a.status !== 'chosen') fail(409, 'ask_closed'); await release(c, a.ask_id); await c.query(`UPDATE market.freight_offer SET status = 'sent' WHERE ask_id = $1 AND status = 'chosen'`, [a.ask_id]); await setAsk(c, a.ask_id, 'open', 'offer_id = NULL'); };
/** ปิดคำขอ: คืนรถ แจ้งเฉพาะผู้ที่เสนอราคาไว้ */
async function shut(c, a, note, title = 'ผู้ซื้อปิดคำขอราคาขนส่งแล้ว', status = 'cancelled') {
  const live = (await c.query(`UPDATE market.freight_offer f SET status = 'lost' FROM market.freight_invite i WHERE i.invite_id = f.invite_id AND f.ask_id = $1 AND f.status IN ('sent', 'countered', 'chosen') RETURNING i.org_id, f.auto`, [a.ask_id])).rows; await release(c, a.ask_id); await setAsk(c, a.ask_id, status, 'closed_note = $3, move_at = NULL', [note]);
  for (const f of live) if (!f.auto) await tellOrg(c, a, f.org_id, title, `${a.ask_no} ${route(a)}`); // eslint-disable-line no-await-in-loop
}
/** แก้รายการ จัดแผนใหม่ หรือยกเลิก: ราคาที่เสนอไว้ใช้กับแผนเดิมเท่านั้น */
async function closeFor(c, listId, keepPlan = null) { if (!(await ready(c))) return; for (const a of (await c.query(`${ASK} WHERE a.list_id = $1 AND a.status IN ('open', 'chosen') AND a.plan_id IS DISTINCT FROM $2::uuid FOR UPDATE`, [listId, keepPlan])).rows) await shut(c, a, 'plan_changed', 'ผู้ซื้อเปลี่ยนแผนซื้อ คำขอราคาเดิมปิดแล้ว'); } // eslint-disable-line no-await-in-loop
/** ยืนยันสั่งซื้อแผนนี้ (ธุรกรรมเดียวกับคำสั่งซื้อ) */
async function settle(c, l, planId) {
  if (!(await ready(c))) return; await closeFor(c, l.list_id, planId);
  for (const a of (await c.query(`${ASK} WHERE a.plan_id = $1 AND a.status IN ('open', 'chosen') ORDER BY a.truck FOR UPDATE`, [planId])).rows) {
    /* eslint-disable no-await-in-loop */
    if (a.status === 'open') { await shut(c, a, 'not_chosen', 'ผู้ซื้อสั่งซื้อแล้วโดยไม่ได้ใช้คำขอราคานี้'); continue; } // eslint-disable-line no-continue
    const h = await holdOf(c, a.ask_id); if (!h) fail(409, 'truck_hold_expired', { truck: a.truck }); const f = await offerOf(c, a, a.offer_id);
    await c.query('UPDATE logistics.freight_hold SET expires_at = $2, updated_at = now() WHERE hold_id = $1', [h.hold_id, new Date(+new Date(a.pickup_at) + 6 * HOUR)]); await setAsk(c, a.ask_id, 'used'); const lost = (await c.query(`UPDATE market.freight_offer f SET status = 'lost' FROM market.freight_invite i WHERE i.invite_id = f.invite_id AND f.ask_id = $1 AND f.status IN ('sent', 'countered') RETURNING i.org_id, f.auto`, [a.ask_id])).rows; for (const x of lost) if (!x.auto) await tellOrg(c, a, x.org_id, 'ผู้ซื้อเลือกผู้ขนส่งรายอื่น', `${a.ask_no} ${route(a)}`);
    await tellOrg(c, a, f.org_id, 'ผู้ซื้อเลือกราคาของคุณ', `${a.ask_no} ${route(a)} ${baht(f.total)} บาท รับของ ${when(a.pickup_at)} — กันรถไว้แล้ว รอผู้ซื้อเรียกเมื่อร้านแพ็กของเสร็จ`); if (f.queue_id && h.org_id !== f.org_id) { const v = (await c.query('SELECT license_plate FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [h.carrier_vehicle_id])).rows[0]; await tellOrg(c, a, h.org_id, 'คิวกันรถของคุณไว้ให้งานที่ตกลงราคาแล้ว', `${v.license_plate} ${route(a)} รับของ ${when(a.pickup_at)} — จะเสนองานถึงคุณเมื่อผู้ซื้อเรียกรถ`); }
    /* eslint-enable no-await-in-loop */
  }
}

// ------------------------------------------------------------------ หลังสั่งซื้อ
/** ข้อตกลงของรถคันนี้ในแผน ที่ยังเรียกใช้ได้ (งานเดิมถูกยกเลิกแล้วเรียกใหม่ได้) */
const agreedFor = async (c, listId, truck) => ((await ready(c)) && truck ? (await c.query(`${ASK} WHERE a.list_id = $1 AND a.truck = $2 AND (a.status = 'used' OR (a.status = 'called' AND EXISTS (SELECT 1 FROM procurement.transport_job j WHERE j.job_id = a.job_id AND j.status = 'cancelled'))) ORDER BY a.created_at DESC LIMIT 1 FOR UPDATE OF a`, [listId, truck])).rows[0] : null) || null;
const same = (a, b) => Math.abs(new Date(a) - new Date(b)) < MIN;
/** ผู้ซื้อนัดเวลาใหม่: วันเดิมและขยับไม่เกิน 3 ชม. ย้ายเวลากันรถให้เลย · มากกว่านั้นผู้เสนอต้องตกลงก่อน */
async function atBook(c, l, truck, from) {
  const a = await agreedFor(c, l.list_id, truck); if (!a || same(a.pickup_at, from)) return; const f = await offerOf(c, a, a.offer_id);
  if (FB.ymd(a.pickup_at) === FB.ymd(from) && Math.abs(from - new Date(a.pickup_at)) <= 3 * HOUR && await shift(c, a, f, from)) { await tellOrg(c, a, f.org_id, 'ผู้ซื้อปรับเวลารับของ', `${a.ask_no} ${route(a)} เป็น ${when(from)}`); return; }
  await setAsk(c, a.ask_id, 'used', 'move_at = $3', [from]); await tellOrg(c, a, f.org_id, 'ผู้ซื้อขอเลื่อนเวลารับของ', `${a.ask_no} ${route(a)} จาก ${when(a.pickup_at)} เป็น ${when(from)} — ตอบว่ารับได้หรือไม่`);
}
async function shift(c, a, f, from) {
  const next = { ...a, pickup_at: from, arrive_at: new Date(+from + (new Date(a.arrive_at) - new Date(a.pickup_at))) }; await c.query('SAVEPOINT shift_hold'); const h = await hold(c, next, { ...f, arrive_at: null }, new Date(+from + 6 * HOUR)); if (!h) { await c.query('ROLLBACK TO SAVEPOINT shift_hold'); return null; } await c.query('RELEASE SAVEPOINT shift_hold');
  await c.query('UPDATE market.freight_ask SET pickup_at = $2, arrive_at = $3, move_at = NULL, updated_at = now() WHERE ask_id = $1', [a.ask_id, next.pickup_at, next.arrive_at]); return h;
}
/** ข้อมูลสำหรับปุ่มเรียกรถ · null = ไม่มีข้อตกลงที่ใช้ได้ */
async function deal(c, listId, truck) { const a = await agreedFor(c, listId, truck); if (!a) return null; const f = await offerOf(c, a, a.offer_id); return { price: f.total, name: f.name, queue: Boolean(f.queue_id), pickup_at: a.pickup_at, waiting: Boolean(a.move_at), move_at: a.move_at }; }
/** ใช้ราคาที่ตกลง: คืน { ref, price, start(jobId) } ให้ transportJobs.insertJob */
async function agreed(c, listId, truck, from, actor) {
  const a = await agreedFor(c, listId, truck); if (!a) fail(409, 'no_agreed_truck'); if (a.move_at) fail(409, 'move_waiting'); if (!same(a.pickup_at, from)) fail(409, 'move_waiting'); const f = await offerOf(c, a, a.offer_id); const h = await holdOf(c, a.ask_id) || await hold(c, a, f, new Date(+new Date(a.pickup_at) + 6 * HOUR)); if (!h) fail(409, 'no_truck_left', { name: f.name });
  return { ref: a.ask_no, price: f.total, start: async (jobId) => {
    await setAsk(c, a.ask_id, 'called', 'job_id = $3', [jobId]); if (f.queue_id) { await DP.startQueue(c, jobId, { queueId: f.queue_id, holdId: h.hold_id, actor }); await tellOrg(c, a, f.org_id, 'ผู้ซื้อเรียกรถแล้ว', `${a.ask_no} ${route(a)} — ระบบเสนองานให้รถในคิวตามลำดับ`); return; }
    // รถอิสระเสนอราคาเองและกันรถไว้แล้ว: ได้งานทันที กำหนดคนขับทีหลัง
    const { award, assignVehicle } = require('../routes/transportJobs').carrierApi; // eslint-disable-line global-require
    const job = async () => (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [jobId])).rows[0]; const now = await job(); await award(c, now, f.org_id, Number(now.system_price), null, 'system'); await release(c, a.ask_id, 'used'); const vehicle = (await c.query('SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [h.carrier_vehicle_id])).rows[0];
    await assignVehicle(c, { j: await job(), me: f.org_id, vehicle, driver: null, plan: { start: new Date(h.start_at), end: new Date(h.end_at) }, body: {}, actor: 'system' }); await tellOrg(c, a, f.org_id, 'ได้งานขนส่งตามราคาที่เสนอ', `${a.ask_no} ${route(a)} รับของ ${when(a.pickup_at)} — กำหนดคนขับในหน้างานเรียกรถ`);
  } };
}
/** เรียกรถแบบอื่นแทน: คืนรถที่กันไว้ */
async function drop(c, listId, truck) { const a = await agreedFor(c, listId, truck); if (a) await shut(c, a, 'other_truck', 'ผู้ซื้อเรียกรถทางอื่นแทน'); }
/** dispatch: รถในคิวไม่ว่างหรือไม่รับทั้งหมด */
async function queueEmpty(c, j) { const a = (await c.query(`${ASK} WHERE a.job_id = $1`, [j.job_id])).rows[0]; if (!a) return; const f = await offerOf(c, a, a.offer_id); await tellBuyer(c, a, 'คิวที่เลือกยังหารถไม่ได้', `${j.job_no}: ${f.name} ยังไม่มีรถรับ รอต่อ หรือเปิดให้รถอื่นรับในราคาเดิม`); await tellOrg(c, a, f.org_id, 'งานที่ตกลงราคาไว้ยังไม่มีรถรับ', `${j.job_no} ${route(a)} — หารถในคิวให้ผู้ซื้อ`); }
async function openToAll(c, jobId, actor) { const a = (await c.query(`${ASK} WHERE a.job_id = $1 AND a.status = 'called' FOR UPDATE`, [jobId])).rows[0]; if (!a) fail(409, 'no_agreed_truck'); await DP.leaveQueue(c, jobId, actor); await shut(c, a, 'opened', 'ผู้ซื้อเปิดงานให้รถอื่นรับแล้ว'); }

// ------------------------------------------------------------------ เจ้าของคิวและรถอิสระ
/** me = องค์กร · null = ทีมงาน (คิวที่ AgroLink ดูแลเอง) */
async function inviteOf(c, me, id) {
  const iv = isUuid(id) && (await ready(c)) ? (await c.query('SELECT i.*, q.owner_org_id, q.status AS queue_status FROM market.freight_invite i LEFT JOIN logistics.truck_queue q USING (queue_id) WHERE i.invite_id = $1 AND i.org_id IS NOT DISTINCT FROM $2::uuid', [id, me])).rows[0] : null; if (!iv || (iv.queue_id && (iv.owner_org_id || null) !== me)) fail(404, 'ask_not_found'); return iv;
}
const localAt = (v, field) => { const d = new Date(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(str(v)) ? `${str(v)}:00+07:00` : NaN); if (Number.isNaN(+d)) bad(field); return d; };
async function offer(c, me, id, b, actor) {
  const iv = await inviteOf(c, me, id); const a = await askOf(c, iv.ask_id); const old = (await c.query(`${OFFER} WHERE f.invite_id = $1 AND f.status IN ('sent', 'countered')`, [id])).rows[0]; if (a.status !== 'open' || (a.close_at <= new Date() && !(old && old.status === 'countered'))) fail(409, 'ask_closed'); await planLive(c, a); let v = null;
  if (b.accept === true) { if (!old || old.status !== 'countered') fail(409, 'no_counter'); const rest = old.parts.filter((p) => p.key !== 'base'); const base = cents(old.counter_price - rest.reduce((n, p) => n + p.amount, 0)); v = { parts: base > 0 ? [{ key: 'base', amount: base }, ...rest] : [{ key: 'base', amount: old.counter_price }], basis: 'trip', rate: null, vehicle: old.carrier_vehicle_id, arrive: old.arrive_at, valid: new Date(Math.max(+old.valid_until, Math.min(Date.now() + 2 * HOUR, +new Date(a.pickup_at)))), terms: old.terms, auto: false }; } else {
    const p = b.parts || {}; const basis = str(b.basis) || 'trip'; if (!['trip', 'kg', 'km'].includes(basis)) bad('basis'); const rate = num(p.base, 'base', { above: true, dp: 2, max: 1e7 }); const parts = PARTS.map(([k]) => ({ key: k, amount: k === 'base' ? cents(basis === 'trip' ? rate : rate * a.load[basis]) : num(p[k], k, { required: false, dp: 2, max: 1e6 }) || 0 })).filter((x) => x.amount > 0);
    if (a.load.gathered && parts.some((x) => x.key === 'stops')) fail(400, 'gather_included', { field: 'stops' });   // ผู้ซื้อจ่ายค่ารวบรวมสินค้าแยกแล้ว (lib/marketGather.js)
    const arrive = str(b.arrive_at) ? localAt(b.arrive_at, 'arrive_at') : new Date(a.arrive_at); if (arrive <= new Date(a.pickup_at)) bad('arrive_at'); if (a.need_by && FB.ymd(arrive) > a.need_by) fail(409, 'arrive_late', { need_by: a.need_by }); const hours = num(b.hours ?? 12, 'hours', { min: 1, max: 72, dp: 0 });
    v = { parts, basis, rate: basis === 'trip' ? null : rate, vehicle: str(b.carrier_vehicle_id) || null, arrive, valid: new Date(Math.min(Date.now() + hours * HOUR, +new Date(a.pickup_at))), terms: text(b.terms, 'terms', 0, 300), auto: false };
  }
  const t = (await trucks(c, a, iv.queue_id ? { queue: iv.queue_id } : { org: me })).list; if (iv.queue_id) { v.vehicle = null; if (iv.queue_status !== 'active' || !t.length) fail(409, 'no_truck_ready'); } else if (!v.vehicle) bad('carrier_vehicle_id'); else if (!t.some((x) => x.vehicle_id === v.vehicle)) fail(409, 'truck_not_ready');
  const f = await saveOffer(c, a, iv, v, actor); await tellBuyer(c, a, f.seq === 1 ? 'มีผู้เสนอราคาขนส่ง' : 'ผู้ขนส่งเสนอราคาใหม่', `${a.ask_no} รถคันที่ ${a.truck}: ${baht(f.total)} บาท`);
}
async function withdraw(c, me, id, b) {
  const iv = await inviteOf(c, me, id); const a = await askOf(c, iv.ask_id); const f = (await c.query(`${OFFER} WHERE f.invite_id = $1 AND f.status IN ('sent', 'countered', 'chosen')`, [id])).rows[0]; if (!f) fail(404, 'offer_not_found'); if (a.status === 'called') fail(409, 'job_called'); const why = text(b.reason, 'reason', a.status === 'used' ? 3 : 0, 300);
  await c.query(`UPDATE market.freight_offer SET status = 'withdrawn' WHERE offer_id = $1`, [f.offer_id]); if (f.status !== 'chosen') return; await release(c, a.ask_id); await setAsk(c, a.ask_id, a.status === 'used' ? 'cancelled' : 'open', 'offer_id = NULL, move_at = NULL, closed_note = $3', [a.status === 'used' ? 'bidder_left' : null]); await tellBuyer(c, a, 'ผู้ขนส่งที่เลือกไว้ถอนตัว', `${f.name}${why ? ` — ${why}` : ''} เลือกรายอื่นหรือใช้ราคากลางได้`);
}
async function moveAnswer(c, me, id, b) {
  const iv = await inviteOf(c, me, id); const a = await askOf(c, iv.ask_id); if (!a.move_at || a.status !== 'used') fail(409, 'no_move'); const f = await offerOf(c, a, a.offer_id); if (f.invite_id !== id) fail(404, 'ask_not_found'); if (typeof b.ok !== 'boolean') bad('ok');
  if (b.ok) { if (!(await shift(c, a, f, new Date(a.move_at)))) fail(409, 'no_truck_ready'); await tellBuyer(c, a, 'ผู้ขนส่งรับเวลาใหม่แล้ว', `${f.name} รับของ ${when(a.move_at)} ราคาเดิม`); return; } await shut(c, a, 'move_refused', 'ปิดข้อตกลงนี้แล้ว'); await tellBuyer(c, a, 'ผู้ขนส่งไปตามเวลาใหม่ไม่ได้', `${f.name} — เรียกรถราคากลางหรือให้ผู้ขนส่งแข่งเสนอราคาแทน`);
}
async function inbox(c, me) {
  if (!(await ready(c))) return []; const rows = (await c.query(`SELECT i.invite_id, i.queue_id, i.trucks, i.why, q.name AS queue_name, q.queue_no, a.ask_id, a.ask_no, a.status, a.close_at, a.load, a.pickup_at, a.arrive_at, to_char(a.need_by, 'YYYY-MM-DD') AS need_by, a.note, a.buyer_name, a.buyer_type, a.offer_id AS won_id, a.move_at, a.closed_note, a.created_at, j.job_no, j.status AS job_status
     FROM market.freight_invite i JOIN market.freight_ask a USING (ask_id) LEFT JOIN logistics.truck_queue q ON q.queue_id = i.queue_id LEFT JOIN procurement.transport_job j ON j.job_id = a.job_id WHERE i.org_id IS NOT DISTINCT FROM $1::uuid AND (i.queue_id IS NULL OR q.owner_org_id IS NOT DISTINCT FROM $1::uuid) AND a.created_at > now() - interval '45 days' ORDER BY (a.status = 'open') DESC, a.created_at DESC LIMIT 150`, [me])).rows;
  const offers = rows.length ? (await c.query(`${OFFER} WHERE f.invite_id = ANY($1::uuid[]) ORDER BY f.seq DESC`, [rows.map((r) => r.invite_id)])).rows : [];
  // พนักงานที่เสนอแทนบริษัท — ให้คนในบริษัทเห็นว่าใครเป็นผู้ส่งราคา (ผู้ซื้อไม่เห็น)
  const staff = [...new Set(offers.map((f) => str(f.created_by)).filter((x) => x.startsWith('staff:')).map((x) => x.slice(6)).filter(isUuid))]; const who = new Map(staff.length ? (await c.query('SELECT member_id, full_name FROM identity.organization_member WHERE org_id = $1 AND member_id = ANY($2::uuid[])', [me, staff])).rows.map((m) => [`staff:${m.member_id}`, m.full_name]) : []);
  return rows.map(({ won_id: won, buyer_type: bt, load, ...r }) => { const own = offers.filter((f) => f.invite_id === r.invite_id); const f = own[0] || null; const live = f && ['sent', 'countered', 'chosen'].includes(f.status) ? f : null; const isOpen = r.status === 'open' && (r.close_at > new Date() || (f && f.status === 'countered')); return { ...r, buyer_name: bt === 'farmer' ? r.buyer_name.split(' ')[0] : r.buyer_name, load: { ...load, stops: load.stops.map(({ lat: _a, lng: _b, ...s }) => s) }, open: isOpen, state: won && f && won === f.offer_id ? (r.status === 'chosen' ? 'chosen' : r.status) : isOpen ? (live ? live.status : 'todo') : f ? 'lost' : 'missed', offer: f && { ...outOffer(f), by: who.get(f.created_by) || null }, tries: own.length, move_at: won && f && won === f.offer_id ? r.move_at : null, job_no: won && f && won === f.offer_id ? r.job_no : null, job_status: undefined, closed_note: undefined }; });
}
const outOffer = (f) => ({ offer_id: f.offer_id, seq: f.seq, parts: f.parts.map((p) => ({ ...p, label: PART_TH[p.key] })), basis: f.basis, rate: f.rate, total: f.total, arrive_at: f.arrive_at, valid_until: f.valid_until, expired: ['sent', 'countered'].includes(f.status) && f.valid_until <= new Date(), terms: f.terms, auto: f.auto, status: f.status, counter_price: f.status === 'countered' ? f.counter_price : null, counter_note: f.status === 'countered' ? f.counter_note : null, carrier_vehicle_id: f.carrier_vehicle_id, license_plate: f.license_plate });
/** รถที่เสนอได้ตอนนี้ (รถอิสระเลือกคัน · คิวดูจำนวน) */
async function ready4(c, me, id) { const iv = await inviteOf(c, me, id); const a = (await c.query(`${ASK} WHERE a.ask_id = $1`, [iv.ask_id])).rows[0]; const t = (await trucks(c, a, iv.queue_id ? { queue: iv.queue_id } : { org: me })).list; return { count: t.length, trucks: iv.queue_id ? [] : t.map((x) => ({ carrier_vehicle_id: x.vehicle_id, license_plate: x.license_plate, capacity_ton: x.capacity_ton })) }; }
const todo = async (c, me) => ((await ready(c)) ? (await c.query(`SELECT count(*)::int AS n FROM market.freight_invite i JOIN market.freight_ask a USING (ask_id) LEFT JOIN logistics.truck_queue q ON q.queue_id = i.queue_id WHERE i.org_id IS NOT DISTINCT FROM $1::uuid AND (i.queue_id IS NULL OR q.owner_org_id IS NOT DISTINCT FROM $1::uuid) AND ((a.status = 'open' AND a.close_at > now() AND NOT EXISTS (SELECT 1 FROM market.freight_offer f WHERE f.invite_id = i.invite_id)) OR (a.status = 'open' AND EXISTS (SELECT 1 FROM market.freight_offer f WHERE f.invite_id = i.invite_id AND f.status = 'countered')) OR (a.status = 'used' AND a.move_at IS NOT NULL AND EXISTS (SELECT 1 FROM market.freight_offer f WHERE f.offer_id = a.offer_id AND f.invite_id = i.invite_id)))`, [me])).rows[0].n : 0);

// ------------------------------------------------------------------ ราคาตั้งต้นของคิว
const CLASSES = ['pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer'];
async function tariffs(c, me) {
  if (!(await ready(c))) return []; const qs = (await c.query(`SELECT queue_id, queue_no, name, province FROM logistics.truck_queue WHERE owner_org_id IS NOT DISTINCT FROM $1::uuid AND status IN ('active', 'paused') ORDER BY name`, [me])).rows; const rows = (await c.query('SELECT queue_id, vehicle_class, start_price::float8 AS start_price, per_km::float8 AS per_km, per_stop::float8 AS per_stop, active, updated_at FROM logistics.queue_tariff WHERE queue_id = ANY($1::uuid[])', [qs.map((q) => q.queue_id)])).rows;
  return qs.map((q) => ({ ...q, rows: CLASSES.map((v) => { const { queue_id: _q, ...r } = rows.find((x) => x.queue_id === q.queue_id && x.vehicle_class === v) || {}; return { vehicle_class: v, vehicle: FP.VEHICLE_TH[v], ...r }; }) }));
}
async function saveTariff(c, me, queueId, b, actor) {
  if (!isUuid(queueId) || !(await ready(c)) || !(await c.query('SELECT 1 FROM logistics.truck_queue WHERE queue_id = $1 AND owner_org_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE', [queueId, me])).rowCount) fail(404, 'queue_not_found'); const rows = Array.isArray(b.rows) ? b.rows : bad('rows'); if (rows.some((r) => !r || !CLASSES.includes(r.vehicle_class)) || new Set(rows.map((r) => r.vehicle_class)).size !== rows.length) bad('rows');
  await c.query('DELETE FROM logistics.queue_tariff WHERE queue_id = $1', [queueId]);
  for (const r of rows) { if (!str(r.start_price) && !str(r.per_km)) continue; const s = num(r.start_price, 'start_price', { required: false, dp: 2, max: 1e6 }) || 0; const k = num(r.per_km, 'per_km', { required: false, dp: 2, max: 1e4 }) || 0; if (s + k <= 0) bad('start_price'); await c.query('INSERT INTO logistics.queue_tariff (queue_id, vehicle_class, start_price, per_km, per_stop, active, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [queueId, r.vehicle_class, s, k, num(r.per_stop, 'per_stop', { required: false, dp: 2, max: 1e5 }) || 0, r.active === true, actor]); } // eslint-disable-line no-await-in-loop, no-continue
}

// ------------------------------------------------------------------ มุมมองของผู้ซื้อ
/** Map "plan_id|truck" → คำขอล่าสุดพร้อมข้อเสนอ เรียงราคา */
async function forPlans(c, listId) {
  const m = new Map(); if (!(await ready(c))) return m; const asks = (await c.query(`SELECT a.*, (SELECT count(*)::int FROM market.freight_invite i WHERE i.ask_id = a.ask_id) AS invited, (SELECT h.expires_at FROM logistics.freight_hold h WHERE h.ask_id = a.ask_id AND h.status = 'active' AND h.expires_at > now()) AS hold_until FROM market.freight_ask a WHERE a.list_id = $1 AND a.plan_id IS NOT NULL ORDER BY a.created_at`, [listId])).rows;
  const offers = asks.length ? (await c.query(`${OFFER} WHERE f.ask_id = ANY($1::uuid[]) AND f.status <> 'replaced' ORDER BY f.total, f.created_at`, [asks.map((a) => a.ask_id)])).rows : [];
  for (const a of asks) { const own = offers.filter((f) => f.ask_id === a.ask_id); const pick = own.find((f) => f.offer_id === a.offer_id && f.status === 'chosen'); m.set(`${a.plan_id}|${a.truck}`, { ask_id: a.ask_id, ask_no: a.ask_no, status: a.status, close_at: a.close_at, closed: a.close_at <= new Date(), invited: a.invited, hold_until: a.hold_until, closed_note: a.closed_note, pickup_at: a.pickup_at, move_at: a.move_at, chosen: pick && ['chosen', 'used', 'called'].includes(a.status) && (a.status !== 'chosen' || a.hold_until) ? { offer_id: pick.offer_id, name: pick.name, total: pick.total, queue: Boolean(pick.queue_id) } : null, offers: own.filter((f) => !['withdrawn'].includes(f.status)).map((f) => ({ ...outOffer(f), carrier_vehicle_id: undefined, license_plate: undefined, name: f.name, queue: Boolean(f.queue_id) })) }); }
  return m;
}
async function tick(c) {
  if (!(await ready(c))) return 0; let n = 0;
  for (const h of (await c.query(`UPDATE logistics.freight_hold SET status = 'released', updated_at = now() WHERE status = 'active' AND expires_at <= now() RETURNING ask_id`)).rows) {
    /* eslint-disable no-await-in-loop */
    const a = (await c.query(`${ASK} WHERE a.ask_id = $1 FOR UPDATE`, [h.ask_id])).rows[0]; n += 1; if (a.status === 'chosen') { await c.query(`UPDATE market.freight_offer SET status = 'sent' WHERE ask_id = $1 AND status = 'chosen'`, [a.ask_id]); await setAsk(c, a.ask_id, 'open', 'offer_id = NULL'); await tellBuyer(c, a, 'หมดเวลากันรถแล้ว', `${a.ask_no} — เลือกรถอีกครั้งก่อนยืนยันสั่งซื้อ`); } else if (a.status === 'used') { await shut(c, a, 'not_called', 'เลยเวลารับของแล้ว ผู้ซื้อยังไม่เรียกรถ', 'expired'); await tellBuyer(c, a, 'เลยเวลานัดรถที่ตกลงไว้', `${a.ask_no} — คืนรถแล้ว เรียกรถทางอื่นได้`); }
    /* eslint-enable no-await-in-loop */
  }
  await c.query(`UPDATE market.freight_offer SET status = 'expired' WHERE status IN ('sent', 'countered') AND valid_until <= now()`);
  for (const a of (await c.query(`${ASK} WHERE a.status IN ('open', 'chosen') AND NOT EXISTS (SELECT 1 FROM market.buy_plan p WHERE p.plan_id = a.plan_id AND p.used_at IS NULL AND p.expires_at > now()) LIMIT 200 FOR UPDATE SKIP LOCKED`)).rows) { await shut(c, a, 'too_late', 'หมดเวลา ผู้ซื้อไม่ได้เลือกข้อเสนอ', 'expired'); n += 1; } // eslint-disable-line no-await-in-loop
  return n;
}
module.exports = { ready, trucks, PARTS, open, mine, counter, choose, unchoose, shut, closeFor, settle, atBook, deal, agreed, drop, queueEmpty, openToAll, offer, withdraw, moveAnswer, inbox, ready4, todo, tariffs, saveTariff, forPlans, tick };
