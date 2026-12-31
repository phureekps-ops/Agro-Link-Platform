/**
 * พูดหรือพิมพ์ลงขาย (Smart Stall SDS v1.0 · F05): ข้อความหนึ่งก้อน → ร่างของฟอร์ม "ประกาศของเข้า"
 *   read(text, products) → { lines, unknown }  ไม่ใช้ AI ไม่แตะฐานข้อมูล ไม่โพสต์ · ร้านตรวจในฟอร์มแล้วกดประกาศเอง
 *     line = { product_id, name, unit, qty, price, bulk: { min_qty, unit_price }, size_no, grade, ask: [ช่องที่ยังขาด], check: [ตัวเลขที่ฟังได้สองแบบ] }
 *     จับคู่กับสินค้าของร้านเท่านั้น · ชื่อที่ตรงหลายชนิดคืน choices ให้ร้านเลือก · หน่วยไม่ตรงกับสินค้า = ไม่ใส่จำนวนให้
 *   ห้ามเดา: ไม่ได้พูดน้ำหนัก ขนาด เกรด หรือราคา = เว้นว่างและถาม
 */
const D = { ศูนย์: 0, หนึ่ง: 1, เอ็ด: 1, สอง: 2, ยี่: 2, สาม: 3, สี่: 4, ห้า: 5, หก: 6, เจ็ด: 7, แปด: 8, เก้า: 9 }; const P = { สิบ: 10, ร้อย: 100, พัน: 1000, หมื่น: 1e4, แสน: 1e5 };
const WORD = 'ศูนย์|หนึ่ง|เอ็ด|สอง|ยี่|สาม|สี่|ห้า|หก|เจ็ด|แปด|เก้า|สิบ|ร้อย|พัน|หมื่น|แสน|ล้าน'; const RUN = new RegExp(`(?:${WORD})+`, 'g');
const UNIT = [['กก.', 'กิโลกรัม|กิโล|กก\\.?|โล|kg'], ['ขีด', 'ขีด'], ['ตัน', 'ตัน'], ['ลัง', 'ลัง'], ['กล่อง', 'กล่อง'], ['ตัว', 'ตัว'], ['แพ็ก', 'แพ็ก|แพ็ค|แพค|แพ๊ค'], ['ถุง', 'ถุง'], ['ถาด', 'ถาด'], ['ลูก', 'ลูก'], ['หวี', 'หวี'], ['กำ', 'กำ'], ['มัด', 'มัด'], ['เข่ง', 'เข่ง'], ['ตะกร้า', 'ตะกร้า'], ['กระสอบ', 'กระสอบ'], ['หัว', 'หัว'], ['ชิ้น', 'ชิ้น'], ['โหล', 'โหล']];
const U = UNIT.map(([, r]) => r).join('|'); const N = '(\\d+(?:\\.\\d+)?)(\\?[\\d.]+)?'; const S = '\\s*';
const unitOf = (w) => (UNIT.find(([, r]) => new RegExp(`^(?:${r})$`, 'i').test(w || '')) || [null])[0];
/** คำอ่านจำนวน → ตัวเลข · พูดห้วน เช่น พันสอง = 1,200 (หรือ 1,002) คืน alt ให้ร้านยืนยัน */
function thai(w) {
  const t = w.match(new RegExp(WORD, 'g')); let total = 0; let cur = 0; let digit = null; let last = 0;
  for (const k of t) { if (k === 'ล้าน') { total = (total + cur + (digit || 0) || 1) * 1e6; cur = 0; digit = null; last = 1e6; } else if (P[k]) { if (last && last <= P[k] && last !== 1e6) return null; cur += (digit === null ? 1 : digit) * P[k]; digit = null; last = P[k]; } else { if (digit !== null) return null; digit = D[k]; } }
  const n = total + cur + (digit || 0); const short = digit > 0 && last >= 100 && last < 1e6 && t[t.length - 1] !== 'เอ็ด'; return { n: short ? total + cur + digit * (last / 10) : n, alt: short ? n : null };
}
const digits = (s) => s.replace(/[๐-๙]/g, (d) => String(d.charCodeAt(0) - 0x0e50)).replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
/** จำนวนที่พูดกำกวมเขียนเป็น 1200?1002 เพื่อส่งต่อถึงผลลัพธ์ */
const spell = (s) => s.replace(RUN, (w) => { const v = thai(w); return v ? ` ${v.n}${v.alt === null ? '' : `?${v.alt}`} ` : w; }).replace(new RegExp(`${N}${S}(${U})${S}ครึ่ง`, 'gi'), (m, a, _b, u) => ` ${Number(a) + 0.5} ${u} `).replace(new RegExp(`ครึ่ง${S}(?=${U})`, 'g'), ' 0.5 ');
const flat = (s) => digits(String(s || '')).toLowerCase().replace(/\s+/g, '');
/** ชื่อที่ใช้หา: ชื่อเต็มก่อน แล้วคำแรกของชื่อ (กุ้งขาว 40 ตัว/กก. → กุ้งขาว) */
const keys = (name) => { const full = flat(name); const head = flat(digits(String(name || '')).trim().split(/[\s(（/·,]+/)[0]); return [...new Set([full, head])].filter((k) => k.length >= 3); };

/** หาชื่อสินค้าของร้านในข้อความที่ตัดช่องว่างแล้ว · คืนตำแหน่งในข้อความเดิม */
function mentions(raw, products) {
  const pos = []; let tight = ''; for (let i = 0; i < raw.length; i += 1) if (!/\s/.test(raw[i])) { pos.push(i); tight += raw[i].toLowerCase(); }
  const all = []; for (const p of products) for (const k of keys(p.name)) for (let i = tight.indexOf(k); i >= 0; i = tight.indexOf(k, i + k.length)) all.push({ from: i, to: i + k.length, p });
  all.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from); const got = []; for (const m of all) { const same = got.find((g) => g.from === m.from && g.to === m.to); if (same) { if (!same.ps.includes(m.p)) same.ps.push(m.p); } else if (!got.some((g) => m.from < g.to && g.from < m.to)) got.push({ from: m.from, to: m.to, ps: [m.p] }); }
  return got.sort((a, b) => a.from - b.from).map((g) => ({ from: pos[g.from], to: pos[g.to - 1] + 1, ps: g.ps }));
}

/** ตัวเลขของสินค้าหนึ่งชนิด */
function figures(part) {
  let t = spell(` ${part} `).replace(/บาท|บ\.(?=\s|$)/g, ' บาท '); const o = { qty: null, unit: null, price: null, price_unit: null, bulk: null, size_no: null, grade: null, check: [] }; const v = (k, a, alt) => { if (alt) o.check.push({ field: k, value: Number(a), other: Number(alt.slice(1)) }); return Number(a); }; const cut = (re, fn) => { const m = re.exec(t); if (m) { fn(m); t = `${t.slice(0, m.index)} ${t.slice(m.index + m[0].length)}`; } return Boolean(m); };
  cut(/เกรด\s*(เอ|บี|ซี|a|b|c)(?![ก-๙a-z])/i, (m) => { o.grade = { เอ: 'A', บี: 'B', ซี: 'C' }[m[1]] || m[1].toUpperCase(); });
  cut(new RegExp(`(?:ขนาด|ไซ[ซส]์?|เบอร์)?${S}${N}(?:${S}(?:-|–|ถึง)${S}${N})?${S}ตัว${S}(?:/|ต่อ)?${S}(?:กิโลกรัม|กิโล|โล|กก\\.?)(?!${S}ละ)`, 'i'), (m) => { o.size_no = `${m[1]}${m[3] ? `–${m[3]}` : ''} ตัว/กก.`; });
  cut(new RegExp(`(ขนาด|ไซ[ซส]์?|เบอร์)${S}(${N}(?:${S}(?:-|–|ถึง)${S}\\d+)?|[a-z]{1,3}|ใหญ่|กลาง|เล็ก|จัมโบ้)`, 'i'), (m) => { if (!o.size_no) o.size_no = `${m[1] === 'เบอร์' ? 'เบอร์ ' : ''}${m[2].replace(/\?[\d.]+/, '').replace(/\s*(-|ถึง)\s*/, '–')}`; });
  cut(new RegExp(`(?:ซื้อ|เอา)?${S}(?:ตั้งแต่)?${S}${N}${S}(${U})?${S}ขึ้นไป${S}(?:คิด|ขาย|เหลือ|ราคา|ให้|ลด|ส่ง|เป็น)*${S}(?:(?:${U})ละ)?${S}${N}`, 'i'), (m) => { o.bulk = { min_qty: v('bulk_qty', m[1], m[2]), unit_price: v('bulk_price', m[4], m[5]) }; });
  cut(new RegExp(`(${U})${S}ละ${S}(?:เพียง|แค่)?${S}${N}`, 'i'), (m) => { o.price_unit = unitOf(m[1]); o.price = v('price', m[2], m[3]); }) || cut(new RegExp(`(?:ราคา|ขายที่|ขาย)${S}(?:เพียง|แค่)?${S}${N}(?!${S}(?:${U}))`, 'i'), (m) => { o.price = v('price', m[1], m[2]); }) || cut(new RegExp(`${N}${S}บาท`), (m) => { o.price = v('price', m[1], m[2]); });
  cut(new RegExp(`${N}${S}(${U})(?!${S}ละ)`, 'i'), (m) => { o.unit = unitOf(m[3]); o.qty = v('qty', m[1], m[2]); }); if (o.unit === 'ขีด') { o.unit = 'กก.'; o.qty = Math.round(o.qty * 100) / 1000; } return o;
}
const same = (a, b) => { const k = (u) => unitOf(String(u || '').trim()) || String(u || '').trim(); return k(a) === k(b); };

function read(input, products) {
  const raw = digits(String(input || '').slice(0, 2000)).replace(/[\r\n]+/g, ' ').trim(); const got = mentions(raw, products); if (!got.length) return { lines: [], unknown: Boolean(raw) }; const lines = []; const used = new Set();
  got.forEach((g, i) => {
    const o = figures(raw.slice(g.to, i + 1 < got.length ? got[i + 1].from : raw.length)); if (i === 0 && o.qty === null) { const before = figures(raw.slice(0, g.from)); if (before.qty !== null) { o.qty = before.qty; o.unit = before.unit; o.check.push(...before.check.filter((k) => k.field === 'qty')); } }
    const p = g.ps[0]; const many = g.ps.length > 1; if (!many && used.has(p.product_id)) return; const ask = []; const wrong = o.qty !== null && !same(o.unit, p.unit); const price = o.price !== null && o.price_unit && !same(o.price_unit, p.unit) ? null : o.price;
    if (many) ask.push('product'); else used.add(p.product_id); if (o.qty === null || wrong) ask.push('qty'); if (price === null && !p.has_price) ask.push('price'); if (o.price !== null && price === null) ask.push('price_unit'); if (p.fresh && p.sized && !o.size_no && !p.size_no) ask.push('size_no'); if (p.track_expiry && !p.shelf_days) ask.push('expires_on');
    const bulk = o.bulk && !(price !== null && o.bulk.unit_price >= price) ? o.bulk : null; if (o.bulk && !bulk) ask.push('bulk');
    lines.push({ product_id: many ? null : p.product_id, name: many ? raw.slice(g.from, g.to) : p.name, unit: p.unit, ...(many ? { choices: g.ps.map((z) => ({ product_id: z.product_id, name: z.name, unit: z.unit })) } : {}), qty: wrong ? null : o.qty, heard: wrong ? { qty: o.qty, unit: o.unit } : null, price, bulk, size_no: o.size_no, grade: o.grade, ask, check: o.check });
  });
  return { lines, unknown: false };
}
module.exports = { read, thai, figures };
