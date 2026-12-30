/**
 * โรงงานวันนี้ (feed-mill.html) — GET /ricetrade/factory-today · ใช้หน้าตา css/stall-today.css เดียวกับแผงวันนี้
 * backend รุ่นเก่ายังไม่มีหน้านี้ = load() คืน false แล้วหน้าเดิมแสดงตามปกติ
 */
window.FactoryToday = (() => {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => Number(v || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
  const baht = (v) => `${Number(v || 0).toLocaleString('th-TH', { maximumFractionDigits: 0 })} บาท`;
  const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
  const time = (d) => new Date(d).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
  const when = (d) => new Date(d).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
  const to = (page, more) => `dashboard.html?${new URLSearchParams({ feedPage: page, ...(more || {}) })}`;
  const chip = (t, k) => `<em class="st-chip ${k || ''}">${esc(t)}</em>`;
  const row = (href, title, small, chips) => `<a class="st-order" href="${esc(href)}"><span><b>${esc(title)}</b>${small ? `<small>${small}</small>` : ''}${chips || ''}</span><i aria-hidden="true">›</i></a>`;
  const SUG = { accept: ['แนะนำ: รับ', ''], conditional: ['แนะนำ: รับแบบหักราคา', 'warn'], reject: ['แนะนำ: ไม่รับ', 'bad'], incomplete: ['ผลตรวจยังไม่ครบ', 'warn'] };
  const TRUCK = { booked: ['ยังไม่เข้า', ''], checked_in: ['กำลังลงของ', 'warn'], completed: ['ลงเสร็จ', ''] };

  function todo(d) {
    const out = [];
    for (const r of d.rounds.filter((x) => x.status === 'allocating')) {
      out.push(row(to('exporter', { round: r.round_id }), `เลือกผู้ขาย ${r.name} ${num(r.quantity)} ตัน`, `${esc(r.round_no)} · ${r.offers} ข้อเสนอ · ปิดรับแล้ว`));
    }
    for (const r of d.rounds.filter((x) => x.status === 'pending_exporter')) out.push(row(to('exporter', { round: r.round_id }), `ตอบรับรอบจัดหา ${r.name} ${num(r.quantity)} ตัน`, `${esc(r.round_no)} · นายหน้าเปิดให้`));
    const by = new Map();
    for (const x of d.receive.filter((y) => !y.waiting_seller)) { if (!by.has(x.round_id)) by.set(x.round_id, []); by.get(x.round_id).push(x); }
    for (const [id, list] of by) {
      const s = [...new Set(list.map((x) => x.suggestion).filter(Boolean))].map((k) => (SUG[k] ? chip(SUG[k][0], SUG[k][1]) : '')).join('');
      const plates = list.map((x) => x.plate).filter(Boolean);
      out.push(row(to('exporter', { round: id }), `ตรวจรับ ${list[0].name} ${list.length} เที่ยว ${num(list.reduce((a, x) => a + x.quantity, 0))} ตัน`,
        `${esc([...new Set(list.map((x) => x.supplier))].join(', '))}${plates.length ? ` · ทะเบียน ${esc(plates.slice(0, 3).join(', '))}${plates.length > 3 ? ` และอีก ${plates.length - 3} คัน` : ''}` : ''}`, s));
    }
    for (const r of d.rounds.filter((x) => x.status === 'open' && x.technical_eval && x.untested)) out.push(row(to('exporter', { round: r.round_id }), `ประเมินคุณภาพข้อเสนอ ${r.name}`, `${esc(r.round_no)} · รอประเมิน ${r.untested} ราย`));
    if (d.nego) out.push(row(to('negotiation'), `ตอบข้อต่อรอง ${d.nego} รายการ`, 'ผู้ขายเสนอเงื่อนไขใหม่'));
    if (d.amend) out.push(row(to('masterpo'), `ตอบคำขอแก้ใบสั่งซื้อ ${d.amend} รายการ`, 'ผู้ขายขอเปลี่ยนรายละเอียด'));
    for (const b of d.bills.due.slice(0, 5)) out.push(row(to('billing'), `จ่ายบิล ${baht(b.remaining)}`, `${esc(b.payee)} · ${esc(b.invoice_no)} · ครบกำหนด ${day(b.due_date)}`, b.overdue ? chip('เกินกำหนด', 'bad') : ''));
    if (d.bills.due.length > 5) out.push(row(to('billing'), `บิลอื่นที่ใกล้ครบกำหนดอีก ${d.bills.due.length - 5} ใบ`, ''));
    if (d.settle) out.push(row(to('settlement'), `สรุปยอดชำระรอคุณ ${d.settle} รายการ`, 'ตรวจสอบหรือบันทึกการโอน'));
    if (d.plan_drafts) out.push(row(to('forecast'), `อนุมัติแผนซื้อ ${d.plan_drafts} รายการ`, 'แผนเดือนนี้และเดือนหน้าที่ยังเป็นร่าง'));
    if (!d.factories) out.unshift(row(to('points'), 'เพิ่มโรงงานของคุณ', 'ใส่ที่อยู่รับของและเลือกประเภท "โรงงานอาหารสัตว์" ก่อนเปิดรับซื้อ'));
    return out;
  }
  function material(m) {
    const all = Math.max(m.plan, m.received + m.coming, 1); const w = (v) => `${Math.min(100, (v / all) * 100).toFixed(1)}%`;
    const short = m.plan ? m.plan - m.received - m.coming : 0;
    return `<div class="ft-mat"><div class="ft-mat-h"><b>${esc(m.name)}</b><a href="${esc(to('exporter', { material: m.commodity_id }))}">เปิดรับซื้อ</a></div>
      <div class="ft-bar" role="img" aria-label="${esc(`รับแล้ว ${num(m.received)} ตัน สั่งแล้วรอส่ง ${num(m.coming)} ตัน${m.plan ? ` จากแผน ${num(m.plan)} ตัน` : ''}`)}"><i class="got" style="width:${w(m.received)}"></i><i class="way" style="width:${w(m.coming)}"></i></div>
      <small>รับแล้ว ${num(m.received)} · รอส่ง ${num(m.coming)}${m.plan ? ` · แผน ${num(m.plan)} ตัน` : ' ตัน · ยังไม่มีแผนเดือนนี้'}</small>${short > 0.004 ? chip(`ยังไม่ได้สั่ง ${num(short)} ตัน`, 'warn') : ''}</div>`;
  }
  function buying(r) {
    const s = r.status === 'pending_approval' ? 'รอทีมงานอนุมัติ' : r.status === 'awaiting_mills' ? 'รอผู้ขายยืนยัน' : r.scheduled ? `เริ่มรับราคา ${when(r.starts_at)}` : `ปิดรับ ${when(r.closes_at)}`;
    return row(to('exporter', { round: r.round_id }), `${r.name} ${num(r.quantity)} ตัน`, `${r.offers} ข้อเสนอ · ${esc(s)}`, r.best != null ? chip(`ต่ำสุดตอนนี้ ${num(r.best)} บาท/ตัน`) : '');
  }
  function html(d, org) {
    const waitMe = d.receive.filter((x) => !x.waiting_seller); const waitSeller = d.receive.length - waitMe.length; const list = todo(d);
    const live = d.rounds.filter((x) => ['open', 'awaiting_mills', 'pending_approval'].includes(x.status)); const inside = d.trucks.filter((x) => x.status !== 'completed');
    const n = (v, label, more, hot) => `<div class="${hot ? 'hot' : ''}"><b>${v}</b><span>${label}</span>${more ? `<span class="st-line">${more}</span>` : ''}</div>`;
    const decide = d.rounds.filter((x) => x.status === 'allocating').length;
    return `<div class="st-head"><div><h1 class="ft-h">โรงงานวันนี้</h1><p>${esc(org)} · ${new Date(`${d.date}T00:00:00`).toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' })}</p></div><a class="st-btn main" href="${to('exporter')}">เปิดรับซื้อวัตถุดิบ</a></div>
      <div class="st-tools"><a class="st-btn" href="${to('sources')}">ค้นหาผู้ขาย</a><a class="st-btn" href="${to('forecast')}">วางแผนรายเดือน</a><a class="st-btn" href="${to('prices')}">ดูราคาตลาด</a><a class="st-btn" href="${to('dock')}">คิวรถเข้าโรงงาน</a></div>
      <div class="st-nums">${n(decide, 'รอบที่รอเลือกผู้ขาย', '', decide)}${n(waitMe.length, 'เที่ยวรอตรวจรับ', waitMe.length ? `${num(waitMe.reduce((a, x) => a + x.quantity, 0))} ตัน` : '', waitMe.length)}${n(d.trucks.length, 'คิวรถวันนี้', d.trucks.length ? `ยังไม่เสร็จ ${inside.length}` : '')}${n(d.bills.due.length, `บิลครบกำหนดใน ${d.bills.days} วัน`, d.bills.open ? `ค้างจ่ายทั้งหมด ${baht(d.bills.amount)}` : '', d.bills.due.some((x) => x.overdue))}</div>
      <div class="st-cols"><div>
        <div class="st-box${list.length ? ' todo' : ''}"><h3>ต้องทำวันนี้</h3>${list.length ? list.join('') : '<p class="st-none">ไม่มีงานค้าง</p>'}${waitSeller ? `<p class="st-none">รอผู้ขายตอบเรื่องหักราคา ${waitSeller} เที่ยว</p>` : ''}</div>
        <div class="st-box"><h3>รถเข้าวันนี้</h3>${d.trucks.length ? `${d.trucks.slice(0, 6).map((x) => `<div class="st-item"><span>${time(x.slot_start)} น. ${esc(x.plate || 'ยังไม่ระบุทะเบียน')}<small>${esc(x.name || '')} ${num(x.tons)} ตัน · ${esc(x.supplier || '')}</small></span>${chip(TRUCK[x.status][0], TRUCK[x.status][1])}</div>`).join('')}<div class="st-acts"><a class="st-btn" href="${to('dock')}">ดูคิวทั้งหมด</a></div>` : '<p class="st-none">ยังไม่มีรถจองคิว</p>'}</div>
      </div><div>
        <div class="st-box"><h3>วัตถุดิบเดือนนี้</h3>${d.materials.length ? d.materials.map(material).join('') : `<p class="st-none">ยังไม่มีแผนหรือของเข้าเดือนนี้</p><div class="st-acts"><a class="st-btn" href="${to('forecast')}">วางแผนรายเดือน</a></div>`}</div>
        <div class="st-box"><h3>กำลังเปิดรับซื้อ</h3>${live.length ? live.slice(0, 6).map(buying).join('') : '<p class="st-none">ยังไม่มีรอบที่เปิดอยู่</p>'}<div class="st-acts"><a class="st-btn" href="${to('exporter', { view: 'rounds' })}">รอบจัดซื้อทั้งหมด</a></div></div>
      </div></div>`;
  }
  async function load(org) {
    const box = document.getElementById('today'); if (!box) return false;
    try { box.innerHTML = html(await AgroLinkRiceAPI.get('/ricetrade/factory-today'), org); box.hidden = false; return true; } catch (e) { box.hidden = true; return false; }
  }
  return { load };
})();
