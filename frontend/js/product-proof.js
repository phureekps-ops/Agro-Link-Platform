// ตรารับรอง ที่มา และคำเตือนของสินค้า (backend lib/productProof.js · grant_market_healthy_hp1.sql) ใช้ร่วมกันใน market.html และ district-market.html
// แสดงเฉพาะหลักฐานที่ส่วนกลางตรวจแล้วและยังไม่หมดอายุ · ข้อมูลที่มาเป็นสิ่งที่ร้านแจ้งเอง
(function productProof() {
  const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const day = (v) => new Date(`${v}T12:00:00+07:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" }); const TICK = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style="vertical-align:-2px;margin-right:4px;"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const S = { chip: "display:inline-block;padding:2px 10px;border-radius:20px;background:#dff3e2;color:#0d5a35;font-size:13px;font-weight:600;line-height:1.6;margin:0 6px 4px 0;", local: "background:#fff0cf;color:#6f4700;", warn: "margin-top:8px;padding:8px 12px;border-radius:9px;background:#fff4e0;color:#6b3f00;font-size:14px;" };
  const chips = (labels, local) => [...new Set(labels)].map((t) => `<span style="${S.chip}">${TICK}${esc(t)}</span>`).join("") + (local ? `<span style="${S.chip}${S.local}">สินค้าพื้นเมือง</span>` : "");
  const line = (z) => `<div style="padding:8px 0;border-top:1px solid #dfe7df;"><b>${esc(z.label)}</b><div>${esc(z.issuer)}${z.doc_no ? ` เลขที่ ${esc(z.doc_no)}` : ""}</div><div>${esc(z.scope)}</div><div style="font-size:14px;color:#4a5a50;">${[z.lot_no && `รุ่น ${esc(z.lot_no)}`, z.tested_on && `ตรวจเมื่อ ${day(z.tested_on)}`, z.valid_until && `ใช้ได้ถึง ${day(z.valid_until)}`, esc(z.note)].filter(Boolean).join(" · ")}</div></div>`;
  const warn = (p) => (p && p.warn ? p.warn.map((w) => `<div style="${S.warn}">${esc(w)}</div>`).join("") : "");
  const from = (o) => (o ? `<div><b>${esc(o.maker)}</b> ${esc(o.place)}${o.story ? `<br>${esc(o.story)}` : ""}</div>` : "");
  /** กล่องในหน้าสินค้า */
  const block = (p) => (!p || !(p.proofs.length || p.origin || p.warn.length) ? "" : `<div style="margin-top:12px;padding:12px 14px;border:1px solid #cfe5d6;border-radius:12px;background:#f5fbf6;">${chips(p.proofs.map((z) => z.label), p.origin && p.origin.local)}${p.origin ? `<div style="margin:4px 0 8px;">${from(p.origin)}<span style="font-size:14px;color:#4a5a50;">ร้านเป็นผู้แจ้งที่มา</span></div>` : ""}${p.proofs.map(line).join("")}${p.proofs.length ? '<div style="font-size:14px;color:#4a5a50;padding-top:6px;">AgroLink ตรวจเอกสารแล้ว ขอดูต้นฉบับได้ที่ร้าน</div>' : ""}${warn(p)}</div>`);
  window.AgroLinkProof = { chips, block, line, warn, from, day };
}());
