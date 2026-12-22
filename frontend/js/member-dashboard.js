/**
 * หน้ารวมสมาชิก: กรวย 6 ขั้น การเติบโต ประเภท แหล่งที่มา และธุรกรรม — ใช้ร่วมกันในพอร์ทัลพันธมิตรจังหวัด (backend /agent/member-dashboard) และผู้ดูแลระบบ (/admin/member-dashboard)
 *   AgroLinkMemberDashboard.mount(el, load, { national })   load() → ข้อมูลจาก backend (lib/memberDashboard.js)
 * กราฟแท่งสีเดียว มีตัวเลขกำกับทุกแท่ง (อ่านได้โดยไม่ต้องใช้สี) และแสดงรายละเอียดเมื่อชี้
 */
window.AgroLinkMemberDashboard = (function () {
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 });
  const short = (v) => (v >= 1e6 ? `${(v / 1e6).toLocaleString("th-TH", { maximumFractionDigits: 2 })} ล้าน` : num(v));
  const TH_M = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."]; const mon = (p) => TH_M[Number(p.slice(5, 7)) - 1]; const monY = (p) => `${mon(p)} ${Number(p.slice(0, 4)) + 543}`;
  const CSS = `.md-cards{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}.md-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:12px 0}.md-grid .panel{margin:0;min-width:0}.md-grid h3{margin:0 0 4px;font-size:15.5px;color:var(--green-900,#14532d)}.md-note{font-size:12.5px;color:#5b6b63;margin:0 0 10px}
.md-row{display:grid;grid-template-columns:minmax(110px,38%) minmax(0,1fr) auto;gap:10px;align-items:center;font-size:13.5px;padding:5px 0}.md-row small{display:block;color:#5b6b63;font-size:12px;line-height:1.35}.md-track{height:16px}.md-fill{height:16px;background:#1f7a4d;border-radius:0 4px 4px 0;min-width:2px}.md-row:hover .md-fill,.md-col:hover i,.md-col:focus-visible i{background:#14532d}.md-val{text-align:right;white-space:nowrap;font-weight:600}.md-val small{font-weight:400}
.md-cols{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;align-items:end;border-bottom:1px solid #cfd8d3}.md-col{display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:150px;position:relative;font-size:12.5px}.md-col i{display:block;width:min(34px,70%);background:#1f7a4d;border-radius:4px 4px 0 0;min-height:2px}.md-col b{font-weight:600;margin-bottom:3px;white-space:nowrap}
.md-col span{display:none;position:absolute;bottom:100%;left:50%;transform:translateX(-50%);background:#1f2937;color:#fff;border-radius:8px;padding:6px 9px;white-space:nowrap;z-index:5;font-size:12.5px;line-height:1.5}.md-col:first-child span{left:0;transform:none}.md-col:last-child span{left:auto;right:0;transform:none}.md-col:hover span,.md-col:focus-visible span{display:block}.md-x{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;text-align:center;font-size:12.5px;color:#5b6b63;padding-top:5px}
@media(max-width:820px){.md-grid{grid-template-columns:minmax(0,1fr)}}`;
  const bars = (rows, total) => { const max = Math.max(1, ...rows.map((r) => r.n)); return rows.map((r) => `<div class="md-row"><div>${esc(r.th)}${r.sub ? `<small>${esc(r.sub)}</small>` : ""}</div><div class="md-track"><div class="md-fill" style="width:${(r.n / (total || max)) * 100}%;${r.n ? "" : "visibility:hidden;"}"></div></div><div class="md-val">${r.text || num(r.n)}${total ? `<small>${Math.round((r.n / total) * 1000) / 10}%</small>` : r.note ? `<small>${esc(r.note)}</small>` : ""}</div></div>`).join(""); };
  const cols = (rows, value, tip) => { const max = Math.max(1, ...rows.map(value)); return `<div class="md-cols">${rows.map((m) => `<div class="md-col" tabindex="0" aria-label="${esc(tip(m).join(" "))}"><b>${short(value(m))}</b><i style="height:${(value(m) / max) * 112}px"></i><span>${tip(m).map(esc).join("<br>")}</span></div>`).join("")}</div><div class="md-x">${rows.map((m) => `<div>${mon(m.month)}</div>`).join("")}</div>`; };
  const ERR = { membership_not_ready: "หน้ารวมสมาชิกจะแสดงหลังรัน grant_national_member_m5.sql" };

  function html(d, cohort, national) {
    const t = d.totals; const card = (l, v, s) => `<div class="stat-card"><div class="label">${l}</div><div class="value">${v}</div>${s ? `<div class="sub">${s}</div>` : ""}</div>`; const f = d.funnel[cohort]; const last = d.months[d.months.length - 1]; const w = d.ways; const vol = Object.values(w).reduce((a, x) => a + x.value, 0);
    const btn = (k, th) => `<button type="button" class="btn btn-sm ${cohort === k ? "btn-primary" : "btn-ghost"}" data-md="${k}" aria-pressed="${cohort === k}">${th}</button>`;
    const way = national ? [["within", "ในจังหวัดเดียวกัน"], ["cross", "ข้ามจังหวัด"], ["unknown", "ไม่ทราบจังหวัดคู่ค้า"]] : [["within", "ผู้ซื้อและผู้ขายอยู่ในจังหวัด"], ["sell_out", "ขายไปจังหวัดอื่น"], ["buy_out", "ซื้อจากจังหวัดอื่น"], ["unknown", "ไม่ทราบจังหวัดคู่ค้า"]];
    return `<style>${CSS}</style><div class="summary-grid md-cards">${card("สมาชิกทั้งหมด", num(t.members))}${card("สมาชิกใหม่เดือนนี้", num(t.new_month))}${card("สมาชิกที่ทำธุรกรรม", num(t.transacted), `${t.rate}% ของสมาชิก`)}${card("ทำธุรกรรมครั้งแรกเดือนนี้", num(t.first_month))}${card("รออบรม", num(t.waiting_training))}${card("มูลค่าธุรกรรมเดือนนี้", `${short(last.value)} <small style="font-size:13px; font-weight:400;">บาท</small>`, `${num(last.txns)} รายการ`)}</div>
      <div class="md-grid"><div class="panel" style="grid-column:1/-1;"><h3>จากสมัครถึงทำธุรกรรมซ้ำ</h3><p class="md-note">แต่ละขั้นนับผู้ที่ถึงขั้นนั้นหรือเลยไปแล้ว</p><div class="action-row" style="margin-bottom:8px;">${btn("all", "สมาชิกทั้งหมด")}${btn("new", "เฉพาะผู้สมัครหลังเปิดระบบสมาชิก")}</div>${f[0].n ? bars(f.map((x) => ({ th: x.th, sub: x.def, n: x.n })), f[0].n) : '<div class="empty-state">ยังไม่มีสมาชิกในกลุ่มนี้</div>'}</div>
        <div class="panel"><h3>จำนวนสมาชิกสะสม</h3><p class="md-note">ณ สิ้นเดือน 6 เดือนล่าสุด</p>${cols(d.months, (m) => m.members, (m) => [monY(m.month), `สมาชิกสะสม ${num(m.members)}`, `ใหม่ ${num(m.new_members)}`])}</div>
        <div class="panel"><h3>มูลค่าธุรกรรม (บาท)</h3><p class="md-note">รายการที่จบแล้ว ${national ? "นับครั้งเดียวทั้งประเทศ" : "ที่ผู้ซื้อหรือผู้ขายอยู่ในจังหวัดตอนทำรายการ"}</p>${cols(d.months, (m) => m.value, (m) => [monY(m.month), `${num(m.value)} บาท`, `${num(m.txns)} รายการ`, `ทำครั้งแรก ${num(m.first_txn)} ราย`])}</div>
        <div class="panel"><h3>สมาชิกตามประเภท</h3><p class="md-note">สมาชิกที่ทำหลายอาชีพนับในทุกประเภท</p>${bars(d.types)}</div>
        <div class="panel"><h3>แหล่งที่มา</h3><p class="md-note">สมาชิกหนึ่งรายนับแหล่งเดียว</p>${bars(d.sources, t.members || 1)}</div>
        <div class="panel"><h3>ธุรกรรมตามบริการ</h3><p class="md-note">มูลค่ารวม 6 เดือนล่าสุด (บาท)</p>${d.flows.length ? bars(d.flows.map((x) => ({ th: x.th, n: x.value, text: short(x.value), note: `${num(x.n)} รายการ` }))) : '<div class="empty-state">ยังไม่มีธุรกรรมที่จบแล้ว</div>'}</div>
        <div class="panel"><h3>ในจังหวัดและข้ามจังหวัด</h3><p class="md-note">มูลค่ารวม 6 เดือนล่าสุด (บาท)</p>${vol ? bars(way.filter(([k]) => k !== "unknown" || w.unknown.n).map(([k, th]) => ({ th, n: w[k].value, text: short(w[k].value), note: `${num(w[k].n)} รายการ` }))) : '<div class="empty-state">ยังไม่มีธุรกรรมที่จบแล้ว</div>'}</div></div>`;
  }
  /** วาดลงใน el · คืนข้อมูลที่ได้ (null = ยังไม่พร้อม) */
  async function mount(el, load, { national = false } = {}) {
    let cohort = "all"; el.innerHTML = '<div class="loading-line">กำลังรวมข้อมูลสมาชิก…</div>'; let d;
    try { d = await load(); } catch (e) { if (el.isConnected) el.innerHTML = `<div class="muted" style="font-size:13px; margin:8px 0;">${esc(ERR[((e && e.body) || {}).error || e.message] || `โหลดหน้ารวมสมาชิกไม่สำเร็จ: ${e.message}`)}</div>`; return null; }
    el.innerHTML = html(d, cohort, national);
    el.onclick = (e) => { const b = e.target.closest("[data-md]"); if (b) { cohort = b.dataset.md; el.innerHTML = html(d, cohort, national); el.querySelector(`[data-md="${cohort}"]`).focus(); } };
    return d;
  }
  return { mount };
}());
