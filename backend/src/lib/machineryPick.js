/**
 * AI คัดรถมาให้เกษตรกรพิจารณา ไม่เกิน 3 ราย (db/grant_machinery_call_mb2.sql)
 *   ระบบคำนวณข้อเท็จจริงและเหตุผลของแต่ละรายจากข้อมูลจริงก่อน → AI เลือกและเรียงลำดับ โดยอ้างได้เฉพาะเหตุผลที่ระบบยืนยันแล้ว
 *   ข้อควรรู้ (เช่น แพงกว่า วันนั้นมีงานแล้ว) ระบบแสดงเองเสมอ AI ซ่อนไม่ได้ · เกษตรกรเป็นผู้เลือกและส่งคำขอเอง
 *   ส่งให้ค่าย AI เฉพาะตัวเลข แทนชื่อรายด้วย A B C ไม่ส่งชื่อ เบอร์โทร ตำแหน่งแปลง หรือข้อความที่คนพิมพ์
 *   ไม่ใช้การจ่ายเงินให้ขึ้นป้ายแนะนำในการคัด · ยังไม่เปิด AI / เกินโควตา / AI ช้า = ระบบคัดตามเกณฑ์เดียวกันแทน และไม่อ้างว่าเป็น AI
 */
const A = require('./aiProvider');
const MC = require('./machineryCall');

const MAX = 3; const POOL = 12; const WAIT_MS = 9e3;
const MONTH = `(date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')`; const TODAY = `(date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')`;
const num = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });

const setting = async (c) => (await c.query(
  `SELECT s.ai_open AS open, s.ai_daily AS daily, s.ai_budget_usd::float8 AS budget, a.price_in::float8 AS price_in, a.price_out::float8 AS price_out,
          (SELECT COALESCE(sum(cost_usd), 0)::float8 FROM marketplace.machinery_pick WHERE created_at >= ${MONTH}) AS spent
     FROM procurement.machinery_fee_setting s, market.ai_setting a WHERE s.id = 1 AND a.id = 1`,
)).rows[0];

/** ข้อเท็จจริงของแต่ละราย: ประวัติ 1 ปี และงานที่รับไว้แล้วในวันเดียวกัน */
async function facts(c, rows, q) {
  const h = new Map((await c.query(
    `SELECT org_id, count(*) FILTER (WHERE status = 'Completed')::int AS done, count(*) FILTER (WHERE status IN ('Accepted', 'Completed'))::int AS yes, count(*) FILTER (WHERE status = 'Declined')::int AS no,
            (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM decided_at - requested_at) / 60) FILTER (WHERE decided_at IS NOT NULL))::float8 AS reply_min,
            count(*) FILTER (WHERE status = 'Accepted' AND preferred_date = $2)::int AS same_day
       FROM marketplace.machinery_booking WHERE org_id = ANY($1::uuid[]) AND (requested_at > now() - interval '1 year' OR preferred_date = $2) GROUP BY org_id`, [rows.map((r) => r.org_id), q.date],
  )).rows.map((r) => [r.org_id, r]));
  const prices = rows.map((r) => Number(r.unit_price)).sort((a, b) => a - b); const low = prices[0]; const mid = prices[Math.floor((prices.length - 1) / 2)];
  return rows.map((r) => {
    const x = h.get(r.org_id) || { done: 0, yes: 0, no: 0, reply_min: null, same_day: 0 }; const price = Number(r.unit_price); const asked = x.yes + x.no; const rate = asked >= 3 ? x.yes / asked : null; const reg = r.service_regions || [];
    const area = !q.province ? null : q.district && reg.includes(q.district) ? 'district' : reg.includes(q.province) ? 'province' : reg.length ? 'district' : 'anywhere';
    const good = {}; const watch = [];
    if (rows.length > 1 && price === low && price < prices.at(-1)) good.cheapest = 'ราคาต่ำสุดในพื้นที่นี้'; else if (price < mid) good.below_mid = 'ราคาต่ำกว่าค่ากลางของพื้นที่';
    if (area === 'district' && q.district) good.same_district = 'รับงานในอำเภอนี้โดยตรง'; else if (area === 'province' || area === 'district') good.same_province = 'รับงานในจังหวัดนี้';
    if (x.done >= 1) good.experienced = `ทำงานผ่านระบบเสร็จแล้ว ${num(x.done)} งาน`;
    if (rate !== null && rate >= 0.8) good.accepts = `รับงาน ${Math.round(rate * 100)}% ของที่มีคนเรียก`;
    if (asked >= 3 && x.reply_min !== null && x.reply_min <= 120) good.replies_fast = 'มักตอบภายใน 2 ชั่วโมง';
    if (x.same_day) watch.push(`วันนั้นรับงานไว้แล้ว ${x.same_day} งาน`);
    if (mid && price >= mid * 1.15) watch.push(`ราคาสูงกว่าค่ากลาง ${Math.round((price / mid - 1) * 100)}%`);
    if (rate !== null && rate < 0.5) watch.push(`รับงานเพียง ${Math.round(rate * 100)}% ของที่มีคนเรียก`);
    if (!x.done) watch.push('ยังไม่มีงานที่ทำเสร็จผ่านระบบ');
    const score = (low / price) * 40 + (Math.min(x.done, 10) / 10) * 20 + (rate === null ? 0.6 : rate) * 15 + (x.reply_min === null ? 5 : x.reply_min <= 120 ? 10 : x.reply_min <= 1440 ? 6 : 1) + ({ district: 10, province: 8 }[area] || 4) - Math.min(x.same_day, 3) * 4;
    return { listing_id: r.listing_id, price, good, watch, score, same_day: x.same_day, done: x.done, rate, reply_min: x.reply_min === null ? null : Math.round(x.reply_min), area };
  }).sort((a, b) => b.score - a.score || a.price - b.price || (a.listing_id < b.listing_id ? -1 : 1));
}

const SYSTEM = `คุณช่วยเกษตรกรไทยคัดเจ้าของรถไถหรือเครื่องจักรจากข้อมูลที่ให้มา แล้วเรียก choose หนึ่งครั้ง
เลือก 1 ถึง ${MAX} ราย เรียงจากเหมาะที่สุด ชั่งน้ำหนักราคา พื้นที่ ประสบการณ์ อัตรารับงาน ความเร็วในการตอบ และคิวงานวันเดียวกันร่วมกัน ไม่ใช่ดูราคาอย่างเดียว
ถ้ารายแรกถูกแต่ไม่มีประวัติ ให้มีรายที่มีประวัติดีเป็นตัวเลือกด้วยเมื่อมี
reasons ใช้ได้เฉพาะรหัสที่อยู่ใน good ของรายนั้น ไม่เกิน 3 รหัส ห้ามแต่งเหตุผลหรือตัวเลข`;
const TOOL = { name: 'choose', description: 'ส่งรายที่คัดแล้วตามลำดับ', parameters: { type: 'object', properties: { picks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, reasons: { type: 'array', items: { type: 'string' } } }, required: ['id', 'reasons'] } } }, required: ['picks'] } };
const LETTER = (i) => String.fromCharCode(65 + i);

async function askAI(pool, q) {
  const data = { job: q.service_key, quantity: q.quantity || null, unit: q.unit, days_ahead: q.days_ahead, candidates: pool.map((x, i) => ({ id: LETTER(i), price_per_unit: x.price, area: x.area, jobs_done: x.done, accept_rate: x.rate === null ? null : Math.round(x.rate * 100) / 100, reply_minutes: x.reply_min, jobs_same_day: x.same_day, good: Object.keys(x.good) })) };
  const r = await A.generate({ system: SYSTEM, contents: [A.say('user', JSON.stringify(data))], tools: [TOOL], maxTokens: 1024, until: Date.now() + WAIT_MS });
  const call = r.calls.find((x) => x.name === 'choose'); const seen = new Set(); const out = [];
  for (const p of (call && Array.isArray(call.args.picks) ? call.args.picks : [])) {
    const x = pool[p && typeof p.id === 'string' && p.id.length === 1 ? p.id.charCodeAt(0) - 65 : -1]; if (!x || seen.has(x)) continue; seen.add(x);
    const codes = (Array.isArray(p.reasons) ? p.reasons : []).filter((k, i, a) => Object.prototype.hasOwnProperty.call(x.good, k) && a.indexOf(k) === i).slice(0, 3); out.push({ x, codes: codes.length ? codes : Object.keys(x.good).slice(0, 3) }); if (out.length === MAX) break;
  }
  if (!out.length) throw new A.AiError('ai_bad_reply', r.usage);
  return { out, usage: r.usage };
}

/** tx(fn) = ธุรกรรมสั้นในสิทธิ์ของเกษตรกร · เรียกค่าย AI นอกธุรกรรมเสมอ · q.rows = รายการราคาที่ผ่านการกรองพื้นที่แล้ว */
async function pick(tx, farmerId, q) {
  const o = await tx(async (c) => {
    const pool = (await facts(c, q.rows, q)).slice(0, POOL); if (!pool.length || !await MC.ready(c)) return { pool, id: null, s: null };
    let s = null;
    if (pool.length > 1 && A.configured()) {
      const g = await setting(c);
      if (g.open && g.spent < g.budget) { await c.query(`SELECT pg_advisory_xact_lock(hashtext('machinery_ai:' || $1::text))`, [farmerId]); if ((await c.query(`SELECT count(*)::int AS n FROM marketplace.machinery_pick WHERE farmer_id = $1 AND asked_ai AND created_at >= ${TODAY}`, [farmerId])).rows[0].n < g.daily) s = g; }
    }
    return { pool, s, id: (await c.query('INSERT INTO marketplace.machinery_pick (farmer_id, service_key, asked_ai) VALUES ($1, $2, $3) RETURNING pick_id', [farmerId, q.service_key, Boolean(s)])).rows[0].pick_id };
  });
  let list = o.pool.slice(0, MAX).map((x) => ({ x, codes: Object.keys(x.good).slice(0, 3) })); let ai = false; let usage = { in: 0, out: 0 }; let error = null;
  if (o.s) { try { const r = await askAI(o.pool, q); list = r.out; usage = r.usage; ai = true; } catch (e) { error = e instanceof A.AiError ? e.code : 'ai_failed'; usage = e.usage || usage; if (!(e instanceof A.AiError)) console.error('[machinery-ai] failed', e.message); } }
  if (o.id) await tx((c) => c.query('UPDATE marketplace.machinery_pick SET by_ai = $2, listing_ids = $3, tokens_in = $4, tokens_out = $5, cost_usd = $6, error = $7 WHERE pick_id = $1', [o.id, ai, list.map((p) => p.x.listing_id), usage.in, usage.out, o.s ? ((usage.in * o.s.price_in + usage.out * o.s.price_out) / 1e6).toFixed(6) : 0, error]));
  return { pick_id: o.id, by_ai: ai, picks: list.map(({ x, codes }) => ({ listing_id: x.listing_id, reasons: codes.map((k) => x.good[k]), watch: x.watch })) };
}
/** ผูกคำขอกับชุดที่คัดให้ เพื่อดูว่าการคัดช่วยได้จริงหรือไม่ */
const used = (c, farmerId, pickId, bookingId) => c.query('UPDATE marketplace.machinery_pick SET booking_id = $3 WHERE pick_id = $2 AND farmer_id = $1 AND booking_id IS NULL', [farmerId, pickId, bookingId]);

// ---------------------------------------------------------------- ฝ่ายส่วนกลาง
async function report(c) {
  if (!await MC.ready(c)) return null; const s = await setting(c);
  const n = (await c.query(
    `SELECT count(*) FILTER (WHERE p.by_ai)::int AS shown, count(*) FILTER (WHERE p.asked_ai AND NOT p.by_ai)::int AS fell_back, count(p.booking_id) FILTER (WHERE p.by_ai)::int AS booked, count(*) FILTER (WHERE p.by_ai AND b.listing_id = p.listing_ids[1])::int AS took_first
       FROM marketplace.machinery_pick p LEFT JOIN marketplace.machinery_booking b ON b.booking_id = p.booking_id WHERE p.created_at >= ${MONTH}`,
  )).rows[0];
  return { ai_open: s.open, ai_daily: s.daily, ai_budget_usd: s.budget, ai_spent_usd: s.spent, ai_ready: A.configured(), ...n };
}
async function saveSetting(c, b, by) {
  const { httpErr } = require('./machineryFee'); if (!await MC.ready(c)) throw httpErr(409, 'machinery_ai_not_ready'); // eslint-disable-line global-require
  if (typeof b.ai_open !== 'boolean') throw httpErr(400, 'invalid_ai_open'); const daily = Number(b.ai_daily); const budget = Number(b.ai_budget_usd);
  if (!(Number.isInteger(daily) && daily >= 1 && daily <= 100)) throw httpErr(400, 'invalid_ai_daily'); if (!(budget >= 0 && budget <= 1000)) throw httpErr(400, 'invalid_ai_budget');
  await c.query('UPDATE procurement.machinery_fee_setting SET ai_open = $1, ai_daily = $2, ai_budget_usd = $3, updated_by = $4, updated_at = now() WHERE id = 1', [b.ai_open, daily, budget, by]); return report(c);
}
module.exports = { pick, used, report, saveSetting };
