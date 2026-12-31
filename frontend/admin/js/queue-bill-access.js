// เปิดใบส่งของให้คิวรถทีละคิว (backend /admin/truck-queues/bills) — ส่วนกลางเห็นเฉพาะตัวเลขรวม 30 วัน ไม่เห็นชื่อหรือเบอร์ลูกค้าของคิว
// โหลดหลัง js/dashboard.js (AgroLinkAdminAPI, toast)
(function () {
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "ยังไม่มีข้อมูล");
  let el = null; let d = null;
  function draw() {
    if (!d.ready || !d.queues.length) { el.innerHTML = ""; return; } const on = d.queues.filter((q) => q.open);
    el.innerHTML = `<details class="panel" style="margin-bottom:16px;"${on.length ? " open" : ""}><summary style="cursor:pointer;min-height:32px;"><strong>ใบส่งของของคิว เปิดใช้ ${on.length} จาก ${d.queues.length} คิว · มีงานสม่ำเสมอ ${on.filter((q) => q.active).length} คิว</strong></summary>
      <p class="muted" style="margin:8px 0;">คิวเขียนใบส่งของให้ลูกค้าเดิม รวมขึ้นรถ และส่งลิงก์ติดตามได้ ไม่มีค่าธรรมเนียม ตัวเลขย้อนหลัง 30 วัน งานสม่ำเสมอคือส่งถึงตั้งแต่ 5 ใบ</p>
      ${d.queues.map((q) => `<div style="display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:12px 0;border-top:1px solid var(--gray-300);"><div style="flex:1 1 260px;"><strong>${esc(q.name)}</strong> <span class="muted">${esc(q.queue_no)}</span><div class="detail-line">${esc(q.owner)} · ${esc(q.province)}${q.open ? `<br>ใบส่งของ ${q.bills} · ส่งถึง ${q.delivered} · ตรงเวลา ${pct(q.on_time, q.timed)} · เปิดลิงก์ ${pct(q.opened, q.linked)}` : ""}</div></div><button type="button" class="btn ${q.open ? "btn-ghost" : "btn-primary"} btn-sm" style="width:auto;" data-qba="${q.queue_id}" data-open="${q.open ? "" : "1"}">${q.open ? "ปิดใช้" : "เปิดใช้"}</button></div>`).join("")}</details>`;
  }
  window.AgroLinkQueueBillAccess = async (box) => {
    if (!el) { el = box; el.addEventListener("click", async (e) => { const b = e.target.closest("[data-qba]"); if (!b) return; const open = Boolean(b.dataset.open); if (!open && !window.confirm("ปิดแล้วคิวเขียนและแก้ใบไม่ได้ ข้อมูลเดิมยังอยู่")) return; b.disabled = true; try { d = await AgroLinkAdminAPI.put(`/admin/truck-queues/bills/${b.dataset.qba}`, { open }); toast(open ? "เปิดใช้แล้ว" : "ปิดใช้แล้ว"); draw(); } catch (z) { toast("บันทึกไม่สำเร็จ ลองใหม่", true); b.disabled = false; } }); } // eslint-disable-line no-alert
    try { d = await AgroLinkAdminAPI.get("/admin/truck-queues/bills"); draw(); } catch (e) { el.innerHTML = ""; }
  };
}());
