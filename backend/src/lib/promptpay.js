/**
 * QR พร้อมเพย์ (มาตรฐาน EMVCo / Thai QR Payment) สำหรับใบแจ้งยอดค่าธรรมเนียมที่ผู้ขนส่งชำระให้ AgroLink
 *   payload(id, amount) — id = เบอร์มือถือ 10 หลัก (0xxxxxxxxx) หรือเลขประจำตัวผู้เสียภาษี/บัตรประชาชน 13 หลัก
 *   svg(text)          — รูป QR เป็น SVG (ไลบรารี qrcode-generator ที่มีอยู่แล้ว)
 * ระบบไม่รับเงินเอง: QR พาผู้ขนส่งโอนเข้าพร้อมเพย์ของ AgroLink โดยตรง แล้วผู้ขนส่งแจ้งโอน ทีมงานยืนยัน
 */
const qrcode = require('qrcode-generator');

const tlv = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) — ตรวจ "123456789" = 29B1 */
function crc16(s) {
  let crc = 0xffff;
  for (const ch of Buffer.from(s, 'utf8')) {
    crc ^= ch << 8;
    for (let i = 0; i < 8; i += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function target(id) {
  const digits = String(id || '').replace(/\D/g, '');
  if (/^0\d{9}$/.test(digits)) return tlv('01', `0066${digits.slice(1)}`.padStart(13, '0'));
  if (/^\d{13}$/.test(digits)) return tlv('02', digits);
  return null;
}

function payload(id, amount) {
  const acc = target(id);
  if (!acc) throw new Error('invalid_promptpay_id');
  const amt = amount === undefined || amount === null ? null : Number(amount);
  if (amt !== null && !(amt > 0 && amt < 1e9)) throw new Error('invalid_amount');
  let p = tlv('00', '01') + tlv('01', amt === null ? '11' : '12')
    + tlv('29', tlv('00', 'A000000677010111') + acc)
    + tlv('58', 'TH') + tlv('53', '764');
  if (amt !== null) p += tlv('54', amt.toFixed(2));
  p += '6304';
  return p + crc16(p);
}

function svg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
}

const mask = (id) => {
  const d = String(id || '').replace(/\D/g, '');
  return d.length === 10 ? `${d.slice(0, 3)}-xxx-${d.slice(6)}` : `${d.slice(0, 1)}-xxxx-xxxxx-${d.slice(10, 12)}-${d.slice(12)}`;
};

module.exports = { payload, svg, crc16, mask };
