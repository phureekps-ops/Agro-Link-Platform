/**
 * PDF "ข้อกำหนดสินค้า มาตรฐาน และเงื่อนไขตลาดประมูล" (A4 ภาษาไทย ฟอนต์ Sarabun) — แนบอีเมลแจ้งเปิดตลาด + ดาวน์โหลดในพอร์ทัล
 * v = marketTerms.view(...)
 */
const UNIT = { bag50: 'กระสอบ 50 กก.', bag25: 'กระสอบ 25 กก.', bigbag: 'ถุงจัมโบ้ 1 ตัน', ton: 'ตัน', kg: 'กก.' };
const fmt = (n, d = 2) => Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: d });
const thDT = (d) => (d ? new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');

function range(p) {
  const u = p.unit ? ` ${p.unit}` : '';
  if (p.min !== null && p.max !== null) return `${fmt(p.min, 4)} – ${fmt(p.max, 4)}${u}`;
  if (p.min !== null) return `ไม่ต่ำกว่า ${fmt(p.min, 4)}${u}`;
  if (p.max !== null) return `ไม่เกิน ${fmt(p.max, 4)}${u}`;
  if (p.target !== null && p.target !== undefined) return `ประมาณ ${fmt(p.target, 4)}${u}`;
  return 'ระบุผลตรวจตามจริง';
}

function renderDoc(v, images) {
  // eslint-disable-next-line global-require
  const PDFDocument = require('pdfkit');
  const font = (n) => require.resolve(`@fontsource/sarabun/files/sarabun-${n}-normal.woff`);
  const m = v.market;
  const product = m.kind === 'rfq_auction' ? m.title : `${m.product_description} (${m.round_no})`;
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `ข้อกำหนดสินค้าและเงื่อนไขตลาด — ${product}`, Author: 'AgroLink' } });
  doc.registerFont('th', font('thai-400')); doc.registerFont('la', font('latin-400'));
  doc.registerFont('thb', font('thai-700')); doc.registerFont('lab', font('latin-700'));
  const chunks = [];
  doc.on('data', (b) => chunks.push(b));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const W = doc.page.width - 96;
  const text = (s, { bold = false, size = 10.5, color = '#1d2a20', ...o } = {}) => {
    const parts = String(s === null || s === undefined ? '' : s).match(/[฀-๿]+|[^฀-๿]+/g) || [''];
    doc.fontSize(size).fillColor(color);
    parts.forEach((p, i) => {
      doc.font(/[฀-๿]/.test(p) ? (bold ? 'thb' : 'th') : (bold ? 'lab' : 'la'));
      doc.text(p, { width: W, ...o, continued: i < parts.length - 1 });
    });
  };
  const section = (title) => {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.moveDown(0.6); text(title, { bold: true, size: 13, color: '#1b3a1f' });
    doc.moveTo(48, doc.y + 1).lineTo(48 + W, doc.y + 1).lineWidth(0.5).strokeColor('#cfe0d1').stroke(); doc.moveDown(0.3);
  };
  const row = (k, val) => {
    if (doc.y > doc.page.height - 80) doc.addPage();
    const y = doc.y; text(k, { size: 10, color: '#55605a', width: 140 }); const y2 = doc.y;
    doc.x = 190; doc.y = y; text(val, { size: 10.5, width: W - 142 }); doc.x = 48; doc.y = Math.max(y2, doc.y) + 2;
  };

  doc.rect(48, 40, W, 6).fill('#2e7d32');
  doc.moveDown(0.6);
  text('ข้อกำหนดสินค้า มาตรฐาน และเงื่อนไขตลาดประมูล', { bold: true, size: 18, color: '#1b3a1f' });
  text('AgroLink · เอกสารประกอบการเสนอราคา', { size: 10, color: '#55605a' });

  section('ตลาด');
  row('สินค้า/บริการ', product);
  if (m.kind === 'rfq_auction') {
    if (m.rfq_quantity) row('ปริมาณ', `${fmt(m.rfq_quantity)} ${m.quantity_unit || ''}`);
  } else {
    const q = m.original_quantity && m.original_unit && m.original_unit !== 'ton' ? `${fmt(m.original_quantity)} ${UNIT[m.original_unit] || m.original_unit} (${fmt(m.round_tons)} ตัน)` : `${fmt(m.round_tons)} ตัน`;
    row('ปริมาณ', q);
  }
  if (m.buyer_name) row('ผู้ซื้อ', m.buyer_name);
  if (m.opened_starts_at) row('เปิดรับราคา', `${thDT(m.opened_starts_at)} — ปิด ${thDT(m.opened_closes_at)}`);
  else row('สถานะ', 'รอทีมงาน AgroLink ตั้งตลาด (ร่างเอกสาร)');
  if (m.opened_starts_at) row('ผู้เข้าร่วม', m.invite_only || m.invited_count > 0 ? 'เฉพาะผู้ขายที่ทีมงานเชิญ' : 'ผู้ขายที่มีคุณสมบัติทุกราย');

  const s = v.spec || {};
  section('สเปคสินค้า');
  row('ชื่อสินค้า', s.name || '-');
  if (s.spec_code) row('รหัสสเปค', `${s.spec_code}${s.version ? ` ฉบับที่ ${s.version}` : ''}`);
  if (s.grade) row('ชั้นคุณภาพ/เกรด', s.grade);
  if (s.packaging) row('บรรจุภัณฑ์', s.packaging);
  if (s.standard_reference) row('อ้างอิงมาตรฐาน', s.standard_reference);
  if (s.description) row('รายละเอียด', s.description);
  if ((s.parameters || []).length) {
    doc.moveDown(0.2);
    text('ค่าคุณภาพที่กำหนด', { bold: true, size: 10.5 });
    s.parameters.forEach((p, i) => {
      if (doc.y > doc.page.height - 70) doc.addPage();
      text(`${i + 1}. ${p.name}: ${range(p)}${p.method ? ` · วิธีทดสอบ ${p.method}` : ''}${p.required === false ? ' (ข้อมูลประกอบ)' : ''}`, { size: 10.5, indent: 10 });
    });
  }

  section('มาตรฐานสินค้าที่ใช้');
  const stdDocs = (v.attachments || []).filter((x) => x.is_standard);
  if (!v.standards.length && !stdDocs.length) text('ไม่มีมาตรฐานจากหน่วยงานกำหนดเพิ่มเติม — ใช้สเปคและเงื่อนไขในเอกสารนี้', { size: 10.5, color: '#55605a' });
  v.standards.forEach((st, i) => {
    if (doc.y > doc.page.height - 90) doc.addPage();
    text(`${i + 1}. ${st.code} — ${st.title}`, { bold: true, size: 10.5 });
    text(`${st.kind_th}${st.issuer ? ` · ${st.issuer}` : ''}`, { size: 9.5, color: '#55605a', indent: 12 });
    if (st.summary) text(st.summary, { size: 10, indent: 12 });
    if (st.url) text(`ข้อมูลเพิ่มเติม: ${st.url}`, { size: 9.5, color: '#1f5fa8', indent: 12 });
    if (st.file_id) text(`เอกสารมาตรฐานแนบ: ${st.file_name || 'ไฟล์ PDF'}`, { size: 9.5, color: '#55605a', indent: 12 });
  });

  stdDocs.forEach((d, i) => text(`${v.standards.length + i + 1}. ${d.label || d.name} (เอกสารมาตรฐานที่ผู้ซื้อแนบ: ${d.name})`, { bold: true, size: 10.5 }));

  section('เงื่อนไขเพิ่มเติมของผู้ซื้อ');
  if (!v.conditions.length) text('ไม่มี', { size: 10.5, color: '#55605a' });
  v.conditions.forEach((c, i) => {
    if (doc.y > doc.page.height - 70) doc.addPage();
    text(`${i + 1}. ${c.topic_th}`, { bold: true, size: 10.5 });
    text(c.text, { size: 10.5, indent: 12 });
  });

  if (images.length) {
    section('ภาพสินค้า');
    let x = 48; let y = doc.y; const bw = 160; const bh = 120;
    images.forEach((im) => {
      if (x + bw > 48 + W) { x = 48; y += bh + 26; }
      if (y + bh + 26 > doc.page.height - 60) { doc.addPage(); x = 48; y = doc.y; }
      try { doc.image(im.buf, x, y, { fit: [bw, bh], align: 'center', valign: 'center' }); } catch (e) { /* รูปแบบที่ PDF ไม่รองรับ (เช่น webp) — แสดงชื่อแทน */ }
      doc.rect(x, y, bw, bh).lineWidth(0.4).strokeColor('#cfe0d1').stroke();
      doc.x = x; doc.y = y + bh + 3; text(im.label, { size: 8.5, color: '#55605a', width: bw });
      x += bw + 12;
    });
    doc.x = 48; doc.y = y + bh + 26;
  }
  if (v.attachments.length) {
    section('เอกสารแนบจากผู้ซื้อ/ทีมงาน');
    v.attachments.forEach((a, i) => text(`${i + 1}. ${a.is_image ? 'ภาพ: ' : ''}${a.label || a.name}${a.label && a.label !== a.name ? ` (${a.name})` : ''}`, { size: 10.5 }));
  }

  doc.moveDown(0.8);
  text('ผู้ขายที่เสนอราคาถือว่ารับทราบและยอมรับสเปค มาตรฐาน และเงื่อนไขในเอกสารนี้ · สินค้าที่ส่งมอบไม่ตรงตามที่กำหนดผู้ซื้อมีสิทธิ์ปฏิเสธหรือหักเงินตามเงื่อนไข · '
    + 'กรณีมาตรฐานจากหน่วยงานมีการแก้ไข ให้ใช้ฉบับที่มีผลบังคับ ณ วันส่งมอบ เว้นแต่ผู้ซื้อกำหนดไว้เป็นอย่างอื่น',
  { size: 8.5, color: '#55605a' });
  text(`${v.finalized_at ? `ประกาศเมื่อ ${thDT(v.finalized_at)}` : `ร่าง ณ ${thDT(new Date())}`}${v.content_sha256 ? ` · ลายนิ้วมือเอกสาร ${v.content_sha256.slice(0, 16)}` : ''}`, { size: 8.5, color: '#8a958d' });
  doc.end();
  return done;
}

/** โหลดภาพสินค้า (PNG/JPEG ≤ 6 ภาพ) แล้วสร้าง PDF */
async function render(v) {
  const images = [];
  // eslint-disable-next-line global-require
  const storage = require('./storage');
  // eslint-disable-next-line global-require
  const { withServiceRole } = require('../db/pool');
  const imgs = (v.attachments || []).filter((x) => /^image\/(png|jpeg)$/.test(x.content_type)).slice(0, 6);
  const paths = imgs.length ? await withServiceRole(async (c) => (await c.query(
    'SELECT file_id, storage_path FROM storage.file_object WHERE file_id = ANY ($1::uuid[])', [imgs.map((x) => x.file_id)],
  )).rows) : [];
  for (const a of imgs) {
    const f = paths.find((x) => x.file_id === a.file_id);
    // eslint-disable-next-line no-await-in-loop
    const buf = f ? await storage.readFile(f.storage_path).catch(() => null) : null;
    if (buf) images.push({ buf, label: a.label || a.name });
  }
  return renderDoc(v, images);
}

module.exports = { render };
