// Rice Procurement SDS R4 — เจ้าหน้าที่จัดซื้อ AgroLink: ดูทุกรอบ (ข้อเสนอ · ต่อรอง · ผลจัดสรร · Master PO · สรุปยอด) + ร่างผลจัดสรรแนะนำให้ผู้ซื้อ (backend/src/routes/riceRoles.js)
// ผู้ซื้อเป็นผู้ตัดสินใจ: ร่างของเจ้าหน้าที่เป็นข้อเสนอ ผู้ซื้อกด "ใช้ร่างนี้" แล้วยังต้องยืนยันผลจัดสรรเอง
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast) · หน้า "🧑‍💼 เจ้าหน้าที่จัดซื้อ"
(function procurementDesk() {
  const el = document.getElementById("procDesk");
  if (!el) return;
  const esc = escapeHtml;
  const num = (n) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dt = (d) => (d ? new Date(d).toLocaleString("th-TH", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "-");
  const ST = {
    pending_exporter: "รอผู้ซื้อตอบรับ", pending_approval: "รอทีมงานเปิดตลาด", open: "เปิดรับข้อเสนอ", allocating: "กำลังจัดสรร", awaiting_mills: "รอผู้ขายยืนยัน",
    completed: "ออกใบสั่งซื้อแล้ว", cancelled: "ยกเลิก",
  };
  const AST = { proposed: "ร่าง (ผู้ซื้อยังไม่ยืนยัน)", pending_mill: "รอผู้ขายยืนยัน", accepted: "ผู้ขายรับแล้ว", declined: "ผู้ขายไม่รับ", expired: "หมดเวลา", cancelled: "ยกเลิก" };
  const RST = { pending: ["รอผู้ซื้อพิจารณา", "status-pending"], applied: ["ผู้ซื้อใช้แล้ว", "status-approved"], dismissed: ["ผู้ซื้อไม่ใช้", "status-declined"], superseded: ["ถูกแทนด้วยร่างใหม่", "status-declined"], expired: ["หมดอายุ", "status-declined"] };
  const OST = { active: "ใช้งาน", withdrawn: "ถอนแล้ว", disqualified: "ตัดสิทธิ์" };
  const SRC = { auto: "ระบบเสนอ", manual: "ปรับเอง", score: "คะแนนจับคู่" };
  const NST = { pending: "รอตอบ", accepted: "ตกลง", rejected: "ปฏิเสธ", countered: "เสนอกลับ", withdrawn: "ถอน", expired: "หมดอายุ" };
  const ALLOC = {
    below_min: (e) => `ต่ำกว่าขั้นต่ำ ${num(e.need)}`, over_offer_max: (e) => `เกินปริมาณที่ผู้ขายเสนอ (${num(e.max)})`,
    over_share_cap: (e) => `เกินสัดส่วนสูงสุดต่อราย (${num(e.max)})`, over_max_mills: (e) => `เกินจำนวนผู้ขายสูงสุด ${e.max} ราย`, over_round_quantity: (e) => `รวม ${num(e.total)} เกินปริมาณรอบ ${num(e.quantity)}`,
    offer_not_found: () => "ข้อเสนอไม่อยู่ในรอบนี้/ถอนแล้ว", duplicate_offer: () => "ผู้ขายซ้ำ", invalid_quantity: () => "ปริมาณไม่ถูกต้อง",
    quality_failed: () => "ล็อตของผู้ขายไม่ผ่านคุณภาพ", technical_failed: () => "ข้อเสนอไม่ผ่านประเมินเทคนิค", technical_pending: () => "ข้อเสนอยังไม่ผ่านประเมินเทคนิค",
  };
  const ERR = { round_not_allocating: "รอบนี้ไม่ได้อยู่ระหว่างจัดสรรแล้ว", lines_required: "กรอกปริมาณอย่างน้อย 1 ราย", invalid_note: "หมายเหตุยาวเกิน", round_not_found: "ไม่พบรอบ" };
  const errTh = (e) => (e && e.message === "allocation_invalid" && e.body ? (e.body.errors || []).map((x) => (ALLOC[x.code] ? ALLOC[x.code](x) : x.code)).join(" · ") : ERR[e && e.message] || (e && e.message) || "");
  const badge = (m, s) => { const [l, c] = m[s] || [s, "status-pending"]; return `<span class="badge ${c}">${esc(l)}</span>`; };
  const table = (h, rows) => `<div class="table-wrap"><table class="data-table"><thead><tr>${h.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  let OPEN = null;
  let SEQ = 0;

  async function load() {
    const my = ++SEQ;
    const status = (document.getElementById("pdStatus") || {}).value || "allocating";
    const q = (document.getElementById("pdQ") || {}).value || "";
    try {
      const rows = await AgroLinkAdminAPI.get(`/admin/procurement-desk/rounds?status=${encodeURIComponent(status === "all" ? "" : status)}&q=${encodeURIComponent(q.trim())}`);
      if (my !== SEQ) return;
      el.innerHTML = `
        <div class="panel" style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-end;">
          <div class="field"><label>สถานะ</label><select id="pdStatus">${[["allocating", "กำลังจัดสรร"], ["open", "เปิดรับข้อเสนอ"], ["awaiting_mills", "รอผู้ขายยืนยัน"], ["completed", "ออกใบสั่งซื้อแล้ว"], ["all", "ทั้งหมด"]]
            .map(([v, l]) => `<option value="${v}"${v === status ? " selected" : ""}>${l}</option>`).join("")}</select></div>
          <div class="field"><label>ค้นหา (เลขรอบ / สินค้า / ผู้ซื้อ)</label><input id="pdQ" type="text" value="${esc(q)}" maxlength="80"></div>
          <button type="button" class="btn btn-primary btn-sm" data-pd-search="1">ค้นหา</button>
        </div>
        ${rows.length ? table(["รอบ", "ผู้ซื้อ", "ปริมาณ", "ข้อเสนอ", "จัดสรรแล้ว", "ต่อรองค้าง", "สถานะ", ""], rows.map((r) => [
          `<strong>${esc(r.round_no)}</strong><br><span class="muted">${esc(r.product_description)}</span>${r.master_no ? `<br><span class="muted">${esc(r.master_no)}</span>` : ""}`,
          esc(r.buyer_name), `${num(r.quantity)} ${esc(r.quantity_unit)}`, String(r.offers), num(r.allocated_qty), r.pending_proposals ? `<span class="badge status-pending">${r.pending_proposals}</span>` : "-",
          `${esc(ST[r.status] || r.status)}${r.has_recommendation ? '<br><span class="badge status-pending">มีร่างรอผู้ซื้อ</span>' : ""}`,
          `<button type="button" class="btn btn-ghost btn-sm" data-pd-open="${esc(r.round_id)}">${OPEN === r.round_id ? "ซ่อน" : "เปิด"}</button>`,
        ])) : '<div class="empty-state">ไม่มีรอบตามเงื่อนไข</div>'}
        <div id="pdDetail"></div>`;
      if (OPEN) detail(OPEN);
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errTh(err))}</div>`; }
  }

  async function detail(id) {
    const box = document.getElementById("pdDetail");
    if (!box) return;
    box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try {
      const x = await AgroLinkAdminAPI.get(`/admin/procurement-desk/rounds/${id}`);
      const r = x.round;
      const unit = esc(r.quantity_unit || "ตัน");
      const active = x.offers.filter((o) => o.status === "active");
      const cur = Object.fromEntries(x.allocations.filter((a) => ["proposed", "pending_mill", "accepted"].includes(a.state)).map((a) => [a.offer_id, Number(a.quantity)]));
      box.innerHTML = `
        <div class="panel" style="margin-top:14px;">
          <div class="section-title" style="font-size:16px;">${esc(r.round_no)} — ${esc(r.product_description)}</div>
          <div class="detail-line">ผู้ซื้อ <strong>${esc(r.buyer_name)}</strong>${r.broker_name ? ` · หยง ${esc(r.broker_name)}` : ""} · ${num(r.quantity)} ${unit} · ส่งมอบ ${esc(r.delivery_from)} – ${esc(r.delivery_to)} · ${esc(ST[r.status] || r.status)}</div>
          <div class="detail-line muted">ขั้นต่ำต่อราย ${r.min_lot ? num(r.min_lot) : "-"} · ผู้ขายสูงสุด ${r.max_mills || "-"} ราย · สัดส่วนสูงสุด ${r.max_share_percent ? `${num(r.max_share_percent)}%` : "-"}${r.target_price ? ` · ราคาเป้าหมาย ${money(r.target_price)}` : ""}</div>
          <h4 style="margin:12px 0 6px;">ข้อเสนอ (ราคาตามที่ต่อรองล่าสุด)</h4>
          ${x.offers.length ? table(["ผู้ขาย", "ราคา", "ปริมาณที่เสนอ", "ค่าขนส่งต่ำสุด", "เงื่อนไขที่ตกลง", "สถานะ", r.status === "allocating" ? "ร่างจัดสรร" : ""], x.offers.map((o) => [
            `<strong>${esc(o.supplier_name)}</strong><br><span class="muted">${esc(o.origin_province || "")}</span>`,
            `${money(o.terms.unit_price)}<br><span class="muted">${o.price_basis === "delivered" ? "ส่งถึง" : "หน้าโรงสี"}</span>`,
            `${num(o.min_qty || 0)} – ${num(o.terms.quantity)}`, o.best_transport ? money(o.best_transport) : "-",
            esc([o.terms.packaging, o.terms.transport_terms, o.terms.quality_terms].filter(Boolean).join(" · ") || "-"), esc(OST[o.status] || o.status),
            r.status === "allocating" && o.status === "active" ? `<input type="number" min="0" step="0.01" style="max-width:110px;" data-pd-q="${esc(o.offer_id)}" value="${cur[o.offer_id] || ""}">` : "",
          ])) : '<div class="empty-state">ยังไม่มีข้อเสนอ</div>'}
          ${r.status === "allocating" && active.length ? `
            <div class="field" style="margin-top:8px;"><label>เหตุผล / หมายเหตุถึงผู้ซื้อ</label><input type="text" id="pdNote" maxlength="1000" placeholder="เช่น กระจาย 2 แหล่ง ลดความเสี่ยงส่งไม่ทัน"></div>
            <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-pd-rec="${esc(r.round_id)}">ส่งร่างผลจัดสรรให้ผู้ซื้อ</button>
            <span class="muted" style="font-size:12.5px;">ร่างใหม่แทนร่างเดิมที่ผู้ซื้อยังไม่พิจารณา · ผู้ซื้อเป็นผู้ตัดสินใจและยืนยันเอง</span></div>` : ""}
          <h4 style="margin:14px 0 6px;">ผลจัดสรร</h4>
          ${x.allocations.length ? table(["ผู้ขาย", "ปริมาณ", "ราคา", "ต้นทุนถึงจุดรับ", "ที่มา", "สถานะ", "ใบสั่งซื้อ"], x.allocations.map((a) => [esc(a.supplier_name), num(a.quantity), money(a.unit_price), money(a.landed_per_unit),
            esc(SRC[a.source] || a.source || "-"), esc(AST[a.state] || a.state), esc(a.po_number || "-")])) : '<div class="empty-state">ยังไม่มี</div>'}
          <h4 style="margin:14px 0 6px;">ร่างผลจัดสรรของเจ้าหน้าที่</h4>
          ${x.recommendations.length ? table(["ส่งเมื่อ", "รวม", "หมายเหตุ", "ผลการพิจารณา"], x.recommendations.map((c) => [dt(c.created_at), num(c.total), esc(c.note || "-"), `${badge(RST, c.status)}${c.decision_note ? `<br><span class="muted">${esc(c.decision_note)}</span>` : ""}`])) : '<div class="empty-state">ยังไม่มี</div>'}
          <h4 style="margin:14px 0 6px;">ประวัติการต่อรอง (${x.negotiations.length})</h4>
          ${x.negotiations.length ? table(["เวลา", "ฝ่าย", "ข้อความ / ข้อเสนอ", "สถานะ"], x.negotiations.map((n) => [dt(n.created_at), esc(n.author_side === "buyer" ? "ผู้ซื้อ" : "ผู้ขาย"),
            `${esc(n.message || "")}${n.proposed ? `<br><span class="muted">${esc(Object.entries(n.proposed).map(([k, v]) => `${k}: ${v}`).join(" · "))}</span>` : ""}`, esc(n.kind === "proposal" ? NST[n.status] || n.status : "ข้อความ")])) : '<div class="empty-state">ไม่มี</div>'}
          ${x.master ? `<h4 style="margin:14px 0 6px;">ใบสั่งซื้อหลัก</h4><div class="detail-line"><strong>${esc(x.master.master_no)}</strong> v${x.master.version} · ${esc(x.master.status)}${x.master.pending_amendments ? ` · คำขอแก้ไขค้าง ${x.master.pending_amendments}` : ""}</div>
            ${(x.master.settlements || []).length ? `<div class="detail-line muted">สรุปยอด: ${x.master.settlements.map((s) => `${esc(s.settlement_no)} (${esc(s.status)}) ${money(s.net_payable)}`).join(" · ")}</div>` : ""}` : ""}
        </div>`;
    } catch (err) { box.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errTh(err))}</div>`; }
  }

  el.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.closest("[data-pd-search]")) { OPEN = null; load(); return; }
    const o = t.closest("[data-pd-open]");
    if (o) { OPEN = OPEN === o.dataset.pdOpen ? null : o.dataset.pdOpen; load(); return; }
    const rec = t.closest("[data-pd-rec]");
    if (rec) {
      const lines = [...el.querySelectorAll("[data-pd-q]")].filter((i) => Number(i.value) > 0).map((i) => ({ offer_id: i.dataset.pdQ, quantity: Number(i.value) }));
      rec.disabled = true;
      try {
        const r = await AgroLinkAdminAPI.post(`/admin/procurement-desk/rounds/${rec.dataset.pdRec}/recommendation`, { lines, note: (document.getElementById("pdNote") || {}).value || "" });
        toast(`ส่งร่างให้ผู้ซื้อแล้ว — รวม ${num(r.total)}${Number(r.shortfall) > 0 ? ` (ขาด ${num(r.shortfall)})` : ""}`);
        load();
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); rec.disabled = false; }
    }
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.id === "pdQ") { e.preventDefault(); OPEN = null; load(); } });
  document.querySelectorAll('[data-page="procurement-desk"]').forEach((b) => b.addEventListener("click", load));
}());
