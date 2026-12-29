// ลานรับซื้อพืชผล — ฝั่งขาย: ขอเปิดสิทธิ์ขาย ดูยอดซื้อ/ขายรายเดือน และไปยังหน้าขายเดิมในระบบจัดซื้อ (ricetrade)
// ใช้บทบาทผู้ขายที่มีอยู่แล้ว (RiceCollector หรือบทบาทผู้ขายอื่น) — ไม่มีตารางหรือสิทธิ์ใหม่
// เรียก API ด้วย fetch เอง เพราะตัวกลางของพอร์ทัลนี้ออกจากระบบเมื่อได้ 403 (พนักงาน หรือยังไม่มีสิทธิ์ขาย)
(() => {
  "use strict";
  const box = document.getElementById("yardSell");
  if (!box) return;
  const BUY = "agrolink_buyer_session"; const TRADE = "agrolink_ricetrade_session";
  const SELLER = ["RiceCollector", "Mill", "Cooperative", "FeedSupplier", "InputSupplier"];
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } };
  const mine = (read(BUY) || {}).access_token;
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (v, d) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: d, maximumFractionDigits: d });
  const api = async (method, path, body) => {
    const r = await fetch(`${API_BASE}${path}`, { method, cache: "no-store", headers: { Authorization: `Bearer ${mine}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const b = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error((b && b.error) || "failed"), { status: r.status });
    return b;
  };

  // [ชื่อเมนู, หน้า] — หน้าในระบบจัดซื้อ ยกเว้น here = หน้าในพอร์ทัลนี้
  const STEPS = [
    ["1. ลงสินค้าพร้อมขาย", "บันทึกของที่รับซื้อมาแล้วก่อนเสนอขาย", [["สต็อกข้าวรายล็อต", "lots"], ["ข้าวโพด มัน และพืชผลอื่น", "supply"], ["จุดรวบรวมและคลัง", "centers"]]],
    ["2. เสนอขาย", "เลือกประกาศของโรงงาน โรงสี หรือผู้ส่งออก แล้วเสนอราคา", [["ประกาศที่เปิดรับข้อเสนอ", "market"], ["ต่อรองราคา", "negotiation"], ["ตลาดขอใบเสนอราคา (RFQ)", "rfq", "here"]]],
    ["3. ส่งมอบ", "ยืนยันปริมาณที่ได้รับจัดสรร และจัดรถ", [["งานที่ได้รับจัดสรร", "allocations"], ["คำสั่งขนส่ง", "shipping"]]],
    ["4. เก็บเงิน", "ผู้ซื้อจ่ายตรงให้ท่าน", [["ใบแจ้งหนี้และการรับเงิน", "billing"], ["สรุปยอดชำระ", "settlement"]]],
  ];
  const card = (title, sub, inner) => `<div class="item-card"><div class="row"><span class="title">${title}</span></div><div class="detail-line muted">${sub}</div>${inner}</div>`;
  const steps = () => `<div class="yard-steps">${STEPS.map(([t, s, links]) => card(t, s, `<div class="yard-links">${links.map(([l, p, here]) => `<button type="button" class="btn btn-ghost btn-sm" data-yard="${here ? "here" : "go"}" data-key="${p}">${l} →</button>`).join("")}</div>`)).join("")}</div>`;

  const month = () => new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 7);
  let picked = month(); let seq = 0;
  async function summary() {
    const el = document.getElementById("yardFigures"); if (!el) return; const my = ++seq;
    el.innerHTML = '<div class="loading-line">กำลังโหลดยอด…</div>';
    try {
      const d = await api("GET", `/ricetrade/mill-summary?month=${encodeURIComponent(picked)}`); if (my !== seq) return;
      const tons = (f) => ((d.stock || []).find((x) => x.product_form === f) || {}).tons;
      const tile = (l, v) => `<div class="stat-card"><div class="label">${l}</div><div class="value" style="font-size:18px;">${v}</div></div>`;
      el.innerHTML = tile("ขายแล้ว (ใบแจ้งหนี้) บาท", fmt(d.sales, 2)) + (d.settled === null ? "" : tile("รับซื้อและจ่ายแล้ว บาท", fmt(d.settled, 2)))
        + tile("ข้าวเปลือกในสต็อก ตัน", fmt(tons("paddy"), 2)) + tile("ข้าวสารในสต็อก ตัน", fmt(tons("milled"), 2))
        + tile("พืชผลอื่นที่ลงขาย ตัน", fmt(d.listed && d.listed.tons, 2));
    } catch (e) { if (my === seq) el.innerHTML = '<div class="empty-state">โหลดยอดไม่สำเร็จ ลองเปิดหน้านี้ใหม่</div>'; }
  }

  const NOTE = { Pending: ["รอส่วนกลางอนุมัติสิทธิ์ขาย", "ส่งคำขอแล้ว เมื่ออนุมัติแล้วปุ่มขายทั้งหมดจะเปิดให้ใช้ ระหว่างนี้รับซื้อได้ตามปกติ"], Rejected: ["คำขอสิทธิ์ขายไม่ได้รับอนุมัติ", "ติดต่อส่วนกลาง AgroLink เพื่อสอบถามเหตุผล ฝั่งรับซื้อยังใช้ได้ตามปกติ"] };
  async function load() {
    if (!mine) return;
    box.innerHTML = '<div class="loading-line">กำลังตรวจสิทธิ์ขาย…</div>';
    let d;
    try { d = await api("GET", "/organization/roles"); } catch (e) {
      box.innerHTML = `<div class="empty-state">${e.status === 403 ? "ใช้บัญชีหลักขององค์กรเพื่อเปิดหน้าขาย" : "ตรวจสิทธิ์ไม่สำเร็จ ลองเปิดหน้านี้ใหม่"}</div>`; return;
    }
    const roles = d.roles.filter((r) => SELLER.includes(r.role_type));
    if (roles.some((r) => r.status === "Verified")) {
      box.innerHTML = `<div class="yard-month"><label for="yardMonth">ยอดของเดือน</label><input type="month" id="yardMonth" value="${esc(picked)}" min="2024-01" max="${month()}" /></div><div id="yardFigures" class="summary-grid"></div>${steps()}`;
      summary(); return;
    }
    const st = (roles.find((r) => r.role_type === "RiceCollector") || {}).status;
    const [t, s] = NOTE[st] || ["เปิดฝั่งขายให้ลานของท่าน", "ใช้บัญชีเดิม ไม่ต้องสมัครใหม่ ส่วนกลางตรวจและอนุมัติก่อนเริ่มขาย เมื่อเปิดแล้วจะขายต่อให้โรงงาน โรงสี และผู้ส่งออกได้"];
    const ask = !st && d.requestable_roles.some((r) => r.role_type === "RiceCollector") && d.entity_kyb_status === "Verified";
    box.innerHTML = `<div class="panel"><h3 class="yard-h">${t}</h3><p class="yard-p">${s}</p>${ask ? '<button type="button" class="btn btn-primary yard-ask" data-yard="ask">ขอเปิดสิทธิ์ขาย</button>' : ""}</div>
      <div class="section-title" style="font-size:16px; margin-top:18px;">เมื่อเปิดแล้วทำอะไรได้บ้าง</div><div class="yard-steps">${STEPS.map(([a, b, links]) => card(a, b, `<div class="detail-line">${links.map((l) => l[0]).join(" · ")}</div>`)).join("")}</div>`;
  }

  box.addEventListener("change", (e) => { if (e.target.id === "yardMonth" && /^20\d\d-(0[1-9]|1[0-2])$/.test(e.target.value)) { picked = e.target.value; summary(); } });
  box.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-yard]"); if (!b) return;
    if ((read(BUY) || {}).access_token !== mine) { location.reload(); return; }
    if (b.dataset.yard === "here") { showBuyerPage(b.dataset.key); return; }
    if (b.dataset.yard === "go") {
      const other = (read(TRADE) || {}).access_token;
      if (other && other !== mine && !window.confirm("เปลี่ยนบัญชีในหน้าขายเป็นบัญชีลานรับซื้อนี้หรือไม่")) return;
      localStorage.setItem(TRADE, localStorage.getItem(BUY)); location.assign(`../ricetrade/dashboard.html?yardPage=${encodeURIComponent(b.dataset.key)}`); return;
    }
    b.disabled = true;
    try { await api("POST", "/organization/roles", { role_type: "RiceCollector" }); toast("ส่งคำขอแล้ว รอส่วนกลางอนุมัติ"); await load(); } catch (err) { b.disabled = false; toast("ส่งคำขอไม่สำเร็จ ลองใหม่อีกครั้ง", true); }
  });
  document.querySelectorAll('[data-page="sell"]').forEach((b) => b.addEventListener("click", load));
  if (new URLSearchParams(location.search).get("page") === "sell") { showBuyerPage("sell"); load(); }
})();
