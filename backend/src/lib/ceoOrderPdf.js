/** คำสั่งแต่งตั้ง CEO จังหวัดเป็น PDF (lib/ceoAppointment.js) — ไม่มีเลขบัตรหรือข้อมูลติดต่อ */
const PDFDocument = require('pdfkit');
const font = (n) => require.resolve(`@fontsource/sarabun/files/sarabun-${n}-normal.woff`);
module.exports = function orderPdf(z, thDay) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `CEO Appointment ${z.order_no}`, Author: 'AgroLink' } }); for (const [k, n] of [['th', 'thai-400'], ['la', 'latin-400'], ['thb', 'thai-700'], ['lab', 'latin-700']]) doc.registerFont(k, font(n));
  const chunks = []; doc.on('data', (b) => chunks.push(b)); const done = new Promise((ok) => { doc.on('end', () => ok(Buffer.concat(chunks))); }); const W = doc.page.width; const L = 76; const R = W - 76;
  const parts = (s, bold) => (String(s).match(/[\u0E00-\u0E7F]+|[^\u0E00-\u0E7F]+/g) || []).map((t) => ({ t, f: /[\u0E00-\u0E7F]/.test(t) ? (bold ? 'thb' : 'th') : (bold ? 'lab' : 'la') })); const width = (s, z2, bold) => parts(s, bold).reduce((n, p) => n + doc.font(p.f).fontSize(z2).widthOfString(p.t), 0);
  const put = (s, x, y, size, { bold = false, color = '#1d2a20' } = {}) => { let at = x; doc.fillColor(color); for (const p of parts(s, bold)) { doc.font(p.f).fontSize(size).text(p.t, at, y, { lineBreak: false }); at += doc.widthOfString(p.t); } }; const center = (s, y, size, o = {}) => { let q = size; while (q > 11 && width(s, q, o.bold) > R - L) q -= 1; put(s, (W - width(s, q, o.bold)) / 2, y, q, o); };
  /** ตัดบรรทัดตามคำไทย · คืนตำแหน่งบรรทัดถัดไป */
  const seg = new Intl.Segmenter('th', { granularity: 'word' }); const para = (s, x, y, size, max, o = {}) => { let line = ''; let at = y; for (const { segment } of seg.segment(String(s))) { if (line && width(line + segment, size, o.bold) > max) { put(line, x, at, size, o); at += size * 1.75; line = segment.trimStart(); } else line += segment; } if (line) { put(line, x, at, size, o); at += size * 1.75; } return at; };
  doc.rect(0, 0, W, 10).fill('#14532d'); center('AGROLINK', 60, 14, { bold: true, color: '#14532d' }); center('คำสั่งแต่งตั้ง CEO จังหวัด', 88, 25, { bold: true, color: '#14532d' }); center(`เลขที่ ${z.order_no}`, 130, 14); doc.lineWidth(0.8).strokeColor('#c9a227').moveTo(L, 166).lineTo(R, 166).stroke();
  let y = para(`แต่งตั้ง ${z.agent_name} เป็น CEO จังหวัด${z.province} ตามสัญญาเลขที่ ${z.contract_no} โดยมีรายละเอียดดังนี้`, L, 192, 14.5, R - L) + 10; const s = z.scope || {};
  for (const [k, v] of [['จังหวัด', z.province], ['ขอบเขต', s.whole ? 'ทั้งจังหวัด' : s.label], ['วันมีผล', thDay(z.starts_on)], ['สิ้นสุดตามสัญญา', thDay(z.contract_ends)]]) { put(k, L, y, 14, { color: '#55605a' }); y = Math.max(y + 26, para(v || '–', L + 130, y, 14, R - L - 130, { bold: true }) + 2); }
  y = para('สิทธิ์ในระบบเปิดเมื่อถึงวันมีผลและผ่านการตรวจเงื่อนไขครบ การปฏิบัติงานเป็นไปตามสัญญาและขอบเขตข้างต้น', L, y + 14, 14, R - L) + 60; const mid = W - 200; const at = (t, yy, o) => put(t, mid - width(t, 14, o && o.bold) / 2, yy, 14, o);
  doc.lineWidth(0.8).strokeColor('#55605a').moveTo(mid - 100, y).lineTo(mid + 100, y).stroke(); at(`(${z.signer_name})`, y + 10, { bold: true }); if (z.signer_title) at(z.signer_title, y + 34); at(`ออกคำสั่งวันที่ ${thDay(new Date(new Date(z.issued_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10))}`, y + (z.signer_title ? 58 : 34));
  doc.end(); return done;
};
