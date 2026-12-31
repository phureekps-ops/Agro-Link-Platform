/**
 * บริหารธุรกิจจังหวัดในพอร์ทัล CEO ช่วง 3: รายได้แยกตามตลาด คิว และประเภท (CEO Business Portal SDS v1.0 · T11 T12) — อ่านอย่างเดียว ไม่มีตารางใหม่
 *   ยอดทุกบาทมาจากระบบแบ่งรายได้เดิม: ใบแจ้งยอด (provincial.statement_line) และรายการที่ยังไม่เข้าใบ (provincialShare.compute) ไม่คำนวณส่วนแบ่งซ้ำที่นี่
 *   รอบ = เดือนของใบแจ้งยอด · รายการที่ยังไม่เข้าใบอยู่ในรอบเดือนปัจจุบัน จึงรวมแล้วเท่ากับหน้าส่วนแบ่งรายได้
 *   ผูกตลาด: ค่าธรรมเนียม → คำสั่งซื้อ → จุดลงสินค้าที่ทีมรับงานแล้ว · ค่ารถที่รวมหลายจุด = "หลายจุดในเที่ยวเดียว" ไม่นับซ้ำตามจำนวนออเดอร์
 *   ผูกคิว: เฉพาะค่าธรรมเนียมขนส่ง ใช้หลักฐานเดียวกับ logistics.accrue_share (ข้อเสนอที่รถรับ หรือคิวในราคาที่ชนะ)
 *   จุดและคิวที่ไม่ได้ดูแลไม่บอกชื่อ · ไม่ส่งชื่อผู้จ่าย ผู้ซื้อ ผู้ขาย หรือผู้ขนส่ง
 */
const M = require('./marketCore');
const L = require('./marketLanding');
const PS = require('./provincialShare');
const D = require('./ceoDispatch');
const CR = require('./ceoRight');

const { fail, bad, str, isUuid } = M; const cents = (n) => Math.round((Number(n) + (Number(n) < 0 ? -1e-9 : 1e-9)) * 100) / 100;
const STATUS_TH = { pending: 'รอส่วนกลางตรวจ', approved: 'อนุมัติแล้ว รอโอน', paid: 'โอนแล้ว' }; const KIND_TH = { share: 'ส่วนแบ่ง', reversal: 'หักคืน', manual: 'ปรับยอดโดยส่วนกลาง' }; const SIDE_TH = { buyer: 'ดูแลผู้ซื้อหรือผู้เรียกรถ', seller: 'ดูแลผู้ขายหรือผู้ขนส่ง', payer: 'ดูแลผู้จ่ายค่าธรรมเนียม' };
const SITE_TH = { none: 'ไม่ได้ผ่านจุดลงสินค้า', other: 'จุดของทีมอื่น', many: 'หลายจุดในเที่ยวเดียว' }; const QUEUE_TH = { none: 'ยังไม่ระบุคิว', other: 'คิวที่ไม่ได้ผูกกับท่าน' };
const addMonth = (p, n) => { const d = new Date(`${p}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

/** จุดและคิวที่กรองได้: จุดของ CEO รายนี้ · คิวของตน และคิวที่เคยผูกกับจุดของตน */
async function scopeOf(c, org) {
  const sites = (await L.sites(c, org)).map((s) => ({ site_id: s.site_id, name: s.name, status: s.status })); const linked = await D.ready(c);
  const queues = (await c.query(`SELECT q.queue_id, q.name, q.queue_no FROM logistics.truck_queue q WHERE q.owner_org_id = $1 ${linked ? `OR EXISTS (SELECT 1 FROM provincial.biz_queue_link k WHERE k.queue_id = q.queue_id AND k.agent_org_id = $1 AND k.status IN ('active', 'ended'))` : ''} ORDER BY q.name LIMIT 300`, [org.org_id])).rows; return { sites, queues };
}
function filters(q, scope) {
  const now = PS.bkkMonth(); const to = str(q.to) || now; const from = str(q.from) || addMonth(to, -2); if (!PS.PERIOD_RE.test(to) || to > now) bad('to'); if (!PS.PERIOD_RE.test(from) || from > to || from < addMonth(to, -23)) bad('from');
  const site = str(q.site_id) || null; if (site && !SITE_TH[site] && !scope.sites.some((s) => s.site_id === site)) fail(404, 'site_not_found'); const queue = str(q.queue_id) || null; if (queue && !QUEUE_TH[queue] && !scope.queues.some((x) => x.queue_id === queue)) fail(404, 'queue_not_found');
  const type = str(q.type) || null; if (type && type !== 'manual' && !PS.TYPES[type]) bad('type'); const status = str(q.status) || null; if (status && !STATUS_TH[status] && status !== 'reversal') bad('status');
  const province = str(q.province) || null; const category = str(q.category) || null; const side = str(q.side) || null; if (side && !CR.SIDE_TH[side]) bad('side'); return { now, from, to, site, queue, type, status, province, category, side };
}
/** บรรทัดส่วนแบ่งในช่วงรอบที่เลือก: ใบแจ้งยอด + รายการที่ยังไม่เข้าใบ */
async function linesOf(c, orgId, f) {
  const sts = (await c.query(`SELECT statement_id, statement_no, period, status, share_total::float8 AS share_total, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, bank_ref FROM provincial.statement WHERE agent_org_id = $1 AND status <> 'void' AND period BETWEEN $2 AND $3`, [orgId, f.from, f.to])).rows; const by = new Map(sts.map((s) => [s.statement_id, s]));
  const saved = sts.length ? (await c.query(`SELECT to_jsonb(l) AS l FROM provincial.statement_line l WHERE l.statement_id = ANY($1::uuid[]) AND NOT l.voided`, [sts.map((s) => s.statement_id)])).rows.map(({ l }) => l) : []; const live = f.to === f.now ? await PS.compute(c, orgId, f.now) : [];
  const out = (l, s) => ({ kind: l.kind, type: l.kind === 'manual' ? 'manual' : l.revenue_type, side: l.side || 'payer', one: l.side === 'seller' && !l.rule_id, id: l.source_id || null, no: l.source_no || null, at: l.recognized_at || l.created_at || null, fee: l.fee_amount === null || l.fee_amount === undefined ? Math.abs(Number(l.base_amount)) : Number(l.fee_amount), base: Number(l.base_amount || 0), percent: l.share_percent === null || l.share_percent === undefined ? null : Number(l.share_percent), share: Number(l.share_amount), province: l.province_code || null, note: l.kind === 'manual' ? l.note : null,
    period: s ? s.period : f.now, status: !s || s.status === 'draft' ? 'pending' : s.status, statement_id: s ? s.statement_id : null, statement_no: s && s.status !== 'draft' ? s.statement_no : null, paid_on: s ? s.paid_on : null });
  return { statements: sts, lines: [...saved.map((l) => out(l, by.get(l.statement_id))), ...live.map((l) => out(l, null))] };
}
/** คำสั่งซื้อ เที่ยวรถ จุด และคิวของค่าธรรมเนียมแต่ละรายการ */
async function sources(c, lines) {
  const ids = (t) => [...new Set(lines.filter((l) => l.type === t && l.id).map((l) => l.id))]; const out = new Map(); const market = ids('market_fee'); const freight = ids('transport_fee');
  if (market.length) for (const r of (await c.query(`SELECT f.charge_id AS id, f.base_amount::float8 AS value, s.sale_no AS doc, d.site_id FROM market.fee_charge f JOIN market.sale s USING (sale_id) LEFT JOIN market.landing d ON d.tail_id = s.tail_id AND d.status = 'accepted' WHERE f.charge_id = ANY($1::uuid[])`, [market])).rows) out.set(r.id, { doc: r.doc, trade: r.value, sites: r.site_id ? [r.site_id] : [] });
  const sea = ids('multimodal_fee'); if (sea.length) for (const r of (await c.query('SELECT f.charge_id AS id, f.base_amount::float8 AS value, s.shipment_no AS doc FROM multimodal.fee_charge f JOIN multimodal.shipment s USING (shipment_id) WHERE f.charge_id = ANY($1::uuid[])', [sea])).rows) out.set(r.id, { doc: r.doc, freight: r.value, sites: [] });
  if (freight.length) {
    const rows = (await c.query(`SELECT f.charge_id AS id, COALESCE(j.agreed_price, f.base_amount)::float8 AS value, COALESCE(j.job_no, to_jsonb(f)->>'source_text') AS doc,
        COALESCE((SELECT m.queue_id FROM logistics.dispatch_offer o JOIN logistics.truck_queue_member m ON m.member_id = o.queue_member_id WHERE o.job_id = j.job_id AND o.status = 'accepted' AND o.org_id = f.carrier_org_id ORDER BY o.responded_at DESC LIMIT 1),
          (SELECT (to_jsonb(b)->>'queue_id')::uuid FROM procurement.transport_job_bid b WHERE b.bid_id = j.awarded_bid_id AND b.carrier_org_id = f.carrier_org_id AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_offer o WHERE o.job_id = j.job_id AND o.status = 'accepted' AND o.org_id = f.carrier_org_id))) AS queue_id,
        ARRAY(SELECT DISTINCT COALESCE(d.site_id::text, 'none') FROM (SELECT split_part(k.source_ref, ':', 1) AS sale FROM procurement.transport_job k WHERE (k.job_id = j.job_id OR k.merged_into = j.job_id) AND k.source_type = 'market' AND k.source_ref NOT LIKE 'load:%'
            UNION SELECT g.sale_id::text FROM market.ship_load h JOIN market.ship_sale g USING (load_id) JOIN procurement.transport_job k ON k.job_id = h.job_id WHERE k.job_id = j.job_id OR k.merged_into = j.job_id) z JOIN market.sale s ON s.sale_id::text = z.sale LEFT JOIN market.landing d ON d.tail_id = s.tail_id AND d.status = 'accepted') AS sites
       FROM procurement.transport_fee_charge f LEFT JOIN procurement.transport_job j USING (job_id) WHERE f.charge_id = ANY($1::uuid[])`, [freight])).rows; for (const r of rows) out.set(r.id, { doc: r.doc, freight: r.value, queue: r.queue_id, sites: r.sites.length > 1 ? r.sites : r.sites.filter((x) => x !== 'none') });
  }
  return out;
}
async function load(c, org, q) {
  const scope = await scopeOf(c, org); const f = filters(q, scope); const { statements, lines } = await linesOf(c, org.org_id, f); const src = await sources(c, lines); const mineS = new Map(scope.sites.map((s) => [s.site_id, s.name])); const mineQ = new Map(scope.queues.map((x) => [x.queue_id, x.name]));
  const cr = await CR.ready(c); const cat = new Map(); const names = new Map(cr ? (await CR.cats(c)).map((x) => [x.code, x.name_th]) : []); const pn = new Map((await c.query('SELECT province_code, province_name_th FROM registry.province WHERE province_code = ANY($1::text[])', [[...new Set(lines.map((l) => l.province).filter(Boolean))]])).rows.map((p) => [p.province_code, p.province_name_th]));
  if (cr) for (const t of [...new Set(lines.filter((l) => l.id && l.type !== 'manual').map((l) => l.type))]) for (const r of (await c.query('SELECT i AS id, provincial.fee_category($1, i) AS code FROM unnest($2::uuid[]) i', [t, [...new Set(lines.filter((l) => l.type === t && l.id).map((l) => l.id))]])).rows) cat.set(t + r.id, r.code); // eslint-disable-line no-await-in-loop
  const all = lines.map((l) => { const x = src.get(l.id) || { sites: [] }; const site = !x.sites.length ? 'none' : x.sites.length > 1 ? 'many' : mineS.has(x.sites[0]) ? x.sites[0] : 'other'; const queue = l.type !== 'transport_fee' ? null : !x.queue ? 'none' : mineQ.has(x.queue) ? x.queue : 'other';
    const category = l.kind === 'manual' ? null : cat.get(l.type + l.id) || null; const leg = l.kind === 'manual' ? null : l.side === 'payer' ? (l.type === 'insurance_fee' ? 'buyer' : 'seller') : l.side; return { ...l, category, category_name: names.get(category) || null, province_name: pn.get(l.province) || null, leg, doc: x.doc || null, trade: x.trade || 0, freight: x.freight || 0, site, site_name: l.kind === 'manual' ? null : mineS.get(site) || SITE_TH[site], queue, queue_name: queue && (mineQ.get(queue) || QUEUE_TH[queue]) }; });
  // ใบที่อนุมัติแล้ว: ผลรวมบรรทัดต้องเท่ากับยอดในใบ
  const sum = new Map(); for (const l of lines) if (l.statement_id) sum.set(l.statement_id, (sum.get(l.statement_id) || 0) + l.share); const wrong = statements.filter((s) => s.status !== 'draft' && Math.abs(cents(sum.get(s.statement_id) || 0) - s.share_total) > 0.004).map((s) => s.statement_no);
  const rows = all.filter((l) => (!f.site || (l.kind !== 'manual' && l.site === f.site)) && (!f.queue || l.queue === f.queue) && (!f.type || l.type === f.type) && (!f.province || l.province === f.province) && (!f.category || l.category === f.category) && (!f.side || l.leg === f.side) && (!f.status || (f.status === 'reversal' ? l.kind === 'reversal' : l.status === f.status)))
    .sort((x, y) => (x.period < y.period ? 1 : x.period > y.period ? -1 : new Date(y.at || 0) - new Date(x.at || 0) || String(x.no).localeCompare(String(y.no)) || x.side.localeCompare(y.side)));
  return { scope, f, rows, all, wrong, statements };
}
/** รวมยอด: ค่าธรรมเนียม ยอดซื้อขาย และค่าขนส่งของรายการเดียวกันนับครั้งเดียว แม้ CEO ดูแลทั้งสองฝั่ง */
function total(rows) {
  const t = { count: 0, trade: 0, freight: 0, fee_base: 0, share: 0, pending: 0, approved: 0, paid: 0, reversed: 0 }; const seen = new Set();
  for (const l of rows) { t.share += l.share; t[l.status] += l.share; if (l.kind === 'reversal') t.reversed += l.share; if (l.kind === 'manual') continue; const k = `${l.kind}|${l.type}|${l.id}`; const twin = `${k}|${l.one || l.side === 'buyer' ? 'legs' : l.side}`; if (!seen.has(twin)) { seen.add(twin); t.fee_base += l.base; } if (!seen.has(k)) { seen.add(k); const s = l.kind === 'reversal' ? -1 : 1; t.count += s > 0 ? 1 : 0; t.trade += s * l.trade; t.freight += s * l.freight; } } // eslint-disable-line no-continue
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, k === 'count' ? v : cents(v)]));
}
const group = (rows, key, name) => { const m = new Map(); for (const l of rows) { const k = l[key]; if (k === null || k === undefined) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(l); } return [...m].map(([k, v]) => ({ key: k, name: name(k, v[0]), ...total(v) })).sort((x, y) => y.share - x.share); }; // eslint-disable-line no-continue
const typeTh = (k) => (k === 'manual' ? KIND_TH.manual : PS.TYPES[k].th);
const rowOut = (l) => ({ no: l.no, doc: l.doc, kind: l.kind, type: l.type, type_th: typeTh(l.type), side_th: l.kind === 'manual' ? null : SIDE_TH[l.side], at: l.at, period: l.period, site: l.kind === 'manual' ? null : l.site, site_name: l.site_name, queue: l.queue, queue_name: l.queue_name, province: l.kind === 'manual' ? null : l.province_name, category: l.category_name, base: cents(l.base), percent: l.percent, share: cents(l.share), status: l.status, status_th: STATUS_TH[l.status], statement_no: l.statement_no, paid_on: l.paid_on, note: l.note });
async function report(c, org, q) {
  const from = Number(str(q.cursor) || 0); if (!Number.isInteger(from) || from < 0) bad('cursor'); const { scope, f, rows, all, wrong } = await load(c, org, q); const ref = rows.filter((l) => l.kind !== 'manual');
  return { now: new Date(), currency: 'THB', filter: { from: f.from, to: f.to }, sites: scope.sites, queues: scope.queues, types: [...new Set(all.map((l) => l.type))].map((k) => ({ type: k, name: typeTh(k) })), total: total(rows), reconciled: !wrong.length, mismatch: wrong,
    by_site: group(ref, 'site', (k, l) => l.site_name), by_queue: group(ref, 'queue', (k, l) => l.queue_name), by_type: group(rows, 'type', typeTh), by_province: group(ref, 'province', (k, l) => l.province_name || k), by_category: group(ref, 'category', (k, l) => l.category_name), by_side: group(ref, 'leg', (k) => `ดูแลฝั่ง${CR.SIDE_TH[k]}`), provinces: [...new Map(all.filter((l) => l.province).map((l) => [l.province, l.province_name])).entries()].map(([code, name]) => ({ code, name })), categories: [...new Map(all.filter((l) => l.category).map((l) => [l.category, l.category_name])).entries()].map(([code, name]) => ({ code, name })), rows: rows.slice(from, from + 50).map(rowOut), count: rows.length, next_cursor: rows.length > from + 50 ? String(from + 50) : null };
}
const COLS = [['period', 'รอบ'], ['at', 'วันที่ AgroLink ได้รับ'], ['type_th', 'ประเภทรายได้'], ['kind_th', 'รายการ'], ['no', 'เลขที่ค่าธรรมเนียม'], ['doc', 'เลขออเดอร์หรืองานรถ'], ['side_th', 'ฝั่งที่ดูแล'], ['site_name', 'จุดลงสินค้า'], ['queue_name', 'คิวรถ'], ['base', 'ค่าธรรมเนียมที่ใช้คิด (บาท)'], ['percent', 'อัตรา (%)'], ['share', 'ส่วนแบ่ง (บาท)'], ['status_th', 'สถานะ'], ['statement_no', 'เลขที่ใบแจ้งยอด'], ['paid_on', 'วันที่โอน'], ['note', 'หมายเหตุ'], ['province', 'จังหวัด'], ['category', 'หมวด']];
/** กันสูตรใน Excel: ข้อความที่ขึ้นต้นด้วย = + - @ (ตัวเลขติดลบเป็นตัวเลขจริง ไม่ต้องกัน) */
const cell = (v) => { if (v === null || v === undefined) return ''; if (typeof v === 'number') return String(v); let t = v instanceof Date ? v.toISOString() : String(v); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
async function csv(c, org, q) {
  const { f, rows } = await load(c, org, q); const day = (v) => (v ? new Date(+new Date(v) + 7 * 3600e3).toISOString().slice(0, 10) : null); const body = rows.map((l) => { const r = { ...rowOut(l), at: day(l.at), kind_th: KIND_TH[l.kind] }; return COLS.map(([k]) => cell(r[k])).join(','); });
  return { name: `earnings-${f.from}-${f.to}.csv`, text: `\uFEFF${[COLS.map(([, t]) => cell(t)).join(','), ...body].join('\r\n')}\r\n`, count: rows.length };
}
module.exports = { report, csv, total, cell };
