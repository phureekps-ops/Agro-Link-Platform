/**
 * อ่านตารางจากไฟล์ที่ผู้ใช้อัปโหลด (.xlsx หรือ .csv) → แถวของข้อความ — ไม่พึ่งไลบรารีภายนอก คู่กับ lib/xlsx.js
 *   readTable(buffer, { maxRows, maxCols }) → [[...ข้อความ]] เฉพาะแผ่นงานแรก · ไฟล์เสีย/ใหญ่เกิน = โยน Error('invalid_file' | 'file_too_large')
 *   CSV: UTF-8 หรือ windows-874 (Excel ภาษาไทยรุ่นเก่า) · คั่นด้วย , ; หรือแท็บ
 * สูตรในไฟล์ไม่ถูกคำนวณ ใช้เฉพาะค่าที่ Excel บันทึกไว้ · จำกัดขนาดหลังคลายไฟล์กันไฟล์บีบอัดผิดปกติ
 */
const zlib = require('zlib');

const MAX_PART = 12 * 1024 * 1024;
const bad = (m = 'invalid_file') => { throw new Error(m); };

function unzip(buf, want) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) bad();
  const count = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = {};
  if (count > 500) bad('file_too_large');
  for (let k = 0; k < count; k += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) bad();
    const method = buf.readUInt16LE(p + 10); const size = buf.readUInt32LE(p + 20); const nl = buf.readUInt16LE(p + 28); const at = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl).replace(/^\/+/, '');
    if (want(name)) {
      if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) bad();
      const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28); const raw = buf.subarray(from, from + size);
      if (method === 0) out[name] = raw;
      else if (method === 8) { try { out[name] = zlib.inflateRawSync(raw, { maxOutputLength: MAX_PART }); } catch (err) { bad(err.code === 'ERR_BUFFER_TOO_LARGE' ? 'file_too_large' : 'invalid_file'); } } else bad();
      if (out[name].length > MAX_PART) bad('file_too_large');
    }
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, x) => {
  if (x[0] !== '#') return ENT[x.toLowerCase()];
  const n = /^#x/i.test(x) ? parseInt(x.slice(2), 16) : Number(x.slice(1)); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
/** ข้อความใน <t> ทุกตัว (ข้ามคำอ่าน rPh) */
const texts = (xml) => { let s = ''; for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) s += plain(m[1]); return s; };
const colNo = (ref) => { let n = 0; for (const ch of ref.replace(/[^A-Z]/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n; };
/** เลขวันที่ของ Excel → YYYY-MM-DD */
const serialDate = (v) => new Date(Date.UTC(1899, 11, 30) + Math.round(v * 864e5)).toISOString().slice(0, 10);

function readXlsx(buf, { maxRows, maxCols }) {
  const f = unzip(buf, (n) => /^xl\/(workbook\.xml|styles\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(n));
  const wb = f['xl/workbook.xml']; if (!wb) bad();
  const rid = (/<(?:\w+:)?sheet\b[^>]*?\br:id="([^"]+)"/.exec(wb.toString('utf8')) || [])[1];
  const rels = (f['xl/_rels/workbook.xml.rels'] || Buffer.alloc(0)).toString('utf8'); let target = 'worksheets/sheet1.xml';
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) if ((/\bId="([^"]+)"/.exec(m[0]) || [])[1] === rid) target = (/\bTarget="([^"]+)"/.exec(m[0]) || [])[1] || target;
  const sheet = f[target.startsWith('/') ? target.slice(1) : `xl/${target}`]; if (!sheet) bad();
  const shared = f['xl/sharedStrings.xml'] ? [...f['xl/sharedStrings.xml'].toString('utf8').matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1])) : [];
  const st = f['xl/styles.xml'] ? f['xl/styles.xml'].toString('utf8') : ''; const own = new Map([...st.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]));
  const xfs = (/<cellXfs[\s\S]*?<\/cellXfs>/.exec(st) || [''])[0]; // รูปแบบวันที่: เลข 14–17, 22 หรือรูปแบบที่มี y/d
  const isDate = [...xfs.matchAll(/<xf\b[^>]*numFmtId="(\d+)"/g)].map((m) => { const n = Number(m[1]); return (n >= 14 && n <= 17) || n === 22 || /[yd]/i.test((own.get(n) || '').replace(/\[[^\]]*\]|"[^"]*"/g, '')); });
  const rows = [];
  for (const r of sheet.toString('utf8').matchAll(/<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const no = Number((/\br="(\d+)"/.exec(r[1]) || [])[1]) || rows.length + 1; if (no > maxRows + 50000) bad('file_too_large');
    const line = [];
    for (const c of r[2].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const at = colNo((/\br="([A-Z]+)\d+"/.exec(c[1]) || [])[1] || '') || line.length + 1; if (at > maxCols) continue; // eslint-disable-line no-continue
      const type = (/\bt="(\w+)"/.exec(c[1]) || [])[1]; const v = (/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(c[2] || '') || [])[1]; let x = '';
      if (type === 's') x = shared[Number(v)] || ''; else if (type === 'inlineStr') x = texts(c[2] || ''); else if (v !== undefined && type !== 'e') {
        x = plain(v); const s = Number((/\bs="(\d+)"/.exec(c[1]) || [])[1]);
        if (!type || type === 'n') { const n = Number(x); if (Number.isFinite(n)) x = isDate[s] && n > 0 && n < 2958466 ? serialDate(n) : String(Number(n.toPrecision(15))); }
      }
      line[at - 1] = String(x).trim();
    }
    const filled = Array.from(line, (x) => x || ''); if (!filled.some(Boolean)) continue; // eslint-disable-line no-continue
    rows.push(filled); if (rows.length > maxRows) bad('file_too_large');
  }
  return rows;
}
function readCsv(buf, { maxRows, maxCols }) {
  if (buf.includes(0)) bad();
  let s; try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { s = new TextDecoder('windows-874').decode(buf); }
  s = s.replace(/^\ufeff/, ''); const first = s.split(/\r?\n/, 1)[0]; const sep = [',', ';', '\t'].map((d) => [first.split(d).length, d]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = []; let row = []; let cell = ''; let q = false;
  const end = () => { row.push(cell.trim()); cell = ''; };
  const line = () => { end(); if (row.some(Boolean)) { rows.push(row.slice(0, maxCols)); if (rows.length > maxRows) bad('file_too_large'); } row = []; };
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i += 1; } else q = false; } else cell += ch; } else if (ch === '"' && !cell.trim()) { q = true; cell = ''; } else if (ch === sep) end(); else if (ch === '\n') line(); else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) line();
  return rows;
}
function readTable(buf, { maxRows = 500, maxCols = 80 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) bad();
  const o = { maxRows, maxCols };
  if (buf.readUInt32LE(0) === 0x04034b50) { try { return readXlsx(buf, o); } catch (e) { if (/^(invalid_file|file_too_large)$/.test(e.message)) throw e; return bad(); } }
  if (buf.readUInt32BE(0) === 0xd0cf11e0) bad('old_excel_file'); // .xls รุ่นเก่า
  return readCsv(buf, o);
}
module.exports = { readTable };
