// National Rice Control Tower (ระบบรวบรวมข้าว ระยะ 3) — GET /admin/rice-control-tower
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function riceControlTower() {
  const el = document.getElementById("riceControlTower");
  if (!el) return;
  const n = (v, d = 2) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: d });
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // ตัวเลขในการ์ด: หลักล้านขึ้นไปแสดงเป็น "ล้านบาท" ให้อ่านง่าย
  const mb = (v) => (Math.abs(Number(v || 0)) >= 1e6 ? `${n(Number(v) / 1e6, 2)} ล้าน` : baht(v));
  const card = (label, value, sub, warn) => `<div class="stat-card"><div class="label">${label}</div><div class="value" style="font-size:20px;${warn ? " color:#b42318;" : ""}">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  const bar = (pct) => `<div style="height:8px; background:var(--gray-200); border-radius:999px; overflow:hidden; min-width:90px;"><span style="display:block; height:100%; width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%; background:var(--green-700);"></span></div>`;
  const th = (h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300); white-space:nowrap;">${h}</th>`;
  const td = (c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${c}</td>`;
  const tbl = (head, rows, empty) => (rows.length
    ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;"><thead><tr>${head.map(th).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(td).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<div class="empty-state">${empty}</div>`);
  const sec = (t) => `<div class="section-title" style="margin-top:18px;">${t}</div>`;
  const STATUS = { submitted: "รอพิจารณา", approved: "อนุมัติแล้ว" };

  async function load() {
    el.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try {
      const x = await AgroLinkAdminAPI.get("/admin/rice-control-tower");
      const s = x.settlement;
      el.innerHTML = `
        ${sec("📈 ความต้องการ → จับคู่ → ส่งมอบ")}
        <div class="summary-grid">
          ${card("ความต้องการซื้อรวม", `${n(x.demand.demand_qty)} ตัน`, `ยังเปิดอยู่ ${n(x.demand.demand_open_qty)} ตัน · ${x.demand.rounds_active} รอบ`)}
          ${card("จับคู่แล้ว (ผู้ขายยืนยัน)", `${n(x.matched.accepted_qty)} ตัน`, `ผู้ขาย ${x.matched.suppliers} ราย · ผู้ซื้อ ${x.matched.buyers} ราย`)}
          ${card("มูลค่าใบสั่งซื้อ (ค่าข้าว)", `${mb(x.matched.po_value)}`, `บาท · ค่าขนส่งตามสัญญา ${mb(x.matched.freight_value)} บาท`)}
          ${card("ส่งมอบแล้ว", `${n(x.delivery.delivered_pct, 1)}%`, `${n(x.delivery.confirmed_qty)} ตัน · ตรงเวลา ${n(x.delivery.on_time_pct, 1)}% ของเที่ยว`)}
          ${card("ระหว่างส่ง / รอผู้ซื้อรับ", `${n(x.delivery.in_transit_qty)} ตัน`, `${x.delivery.awaiting_receipt} เที่ยว`)}
          ${card("น้ำหนักต่างเกินเกณฑ์ รอตรวจ", `${x.delivery.weight_flags} เที่ยว`, `ผู้ซื้อโต้แย้ง ${n(x.delivery.disputed_qty)} ตัน`, x.delivery.weight_flags > 0)}
          ${card("รับแบบมีเงื่อนไข (หักราคา)", `${n(x.delivery.conditional_qty)} ตัน`, `รอผู้ขายตอบ ${x.delivery.conditional_pending || 0} เที่ยว`)}
          ${card("ปฏิเสธคุณภาพ", `${n(x.delivery.rejected_qty)} ตัน`, `ยังไม่รับคืน ${n(x.delivery.rejected_unreturned_qty)} ตัน`, Number(x.delivery.rejected_unreturned_qty) > 0)}
          ${x.transport ? card("คำสั่งขนส่ง (ขนส่งกลาง)", `${x.transport.open_orders} เปิดรับข้อเสนอ · ${x.transport.awarded_orders} มอบงานแล้ว`, `รถระหว่างทาง ${x.transport.trips_in_transit} เที่ยว${Number(x.transport.trips_no_signal) ? ` (สัญญาณหาย ${x.transport.trips_no_signal})` : ""} · ยังไม่กำหนดรถ ${x.transport.trips_unassigned} เที่ยว · คิวลงสินค้าวันนี้ ${x.transport.dock_today ?? 0} · ไม่มาตามนัด 7 วัน ${x.transport.dock_no_show_7d ?? 0}${x.transport.freight_supplier_outstanding != null ? ` · ค่าขนส่งราคาส่งถึงค้างจ่าย ${Number(x.transport.freight_supplier_outstanding).toLocaleString("th-TH")} บาท · ค่ารอลงสินค้า 30 วัน ${Number(x.transport.detention_30d).toLocaleString("th-TH")} บาท` : ""}`, x.transport.trips_unassigned > 0 || Number(x.transport.trips_no_signal) > 0) : ""}
          ${x.frameworks ? card("สัญญาระยะยาวที่ใช้งาน", `${x.frameworks.active} สัญญา`, `สั่งงวดแล้ว ${n(x.frameworks.called_tons)} / เพดาน ${n(x.frameworks.max_tons)} ตัน · รอผู้ขายตอบ ${x.frameworks.proposed}`) : ""}
        </div>
        ${sec("📦 สต็อกและคุณภาพ")}
        <div class="summary-grid">
          ${card("ข้าวเปลือก / ข้าวสาร คงเหลือ", `${n(x.stock.paddy)} / ${n(x.stock.milled)}`, `ตัน · ${x.stock.lots} ล็อต`)}
          ${card("ขายได้ (Free)", `${n(x.stock.free_stock)} ตัน`, `จองแล้ว ${n(x.stock.reserved)} ตัน`)}
          ${card("ล็อตตรวจแล้ว / ไม่ผ่าน", `${x.stock.lots_verified} / ${x.stock.lots_failed}`, "ล็อต", x.stock.lots_failed > 0)}
          ${card("จุดรวบรวม", `${x.stock.centers} จุด`, `ใช้ ${n(x.stock.center_stock)} / ${n(x.stock.capacity)} ตัน`)}
        </div>
        ${sec("💰 สินเชื่อเพื่อรับซื้อ (ผู้ให้กู้อนุมัติและโอนเอง)")}
        <div class="summary-grid">
          ${card("รอผู้ให้กู้พิจารณา", `${x.finance.submitted}`, "คำขอ")}
          ${card("วงเงินอนุมัติ", mb(x.finance.approved_amount), `สินเชื่อที่ยังเปิด ${x.finance.active_loans} ราย`)}
          ${card("เบิกจ่ายจริง", mb(x.finance.disbursed), `รอโอน ${mb(x.finance.pending_disbursement)}`)}
          ${card("ชำระคืน / คงค้าง", mb(x.finance.repaid), `คงค้าง ${mb(x.finance.outstanding)} · เลยกำหนด ${x.finance.past_due} ราย`, x.finance.past_due > 0)}
        </div>
        ${sec("🧾 การชำระเงิน — ค่าข้าวและค่าขนส่งแยกบัญชี")}
        <div class="summary-grid">
          ${card("ค่าข้าว: ออกใบแจ้งหนี้", mb(s.rice.invoiced), `ผู้รับยืนยันแล้ว ${mb(s.rice.received)} · รอยืนยัน ${mb(s.rice.awaiting_confirmation)}`)}
          ${card("ค่าข้าว: ค้างชำระ", mb(s.rice.outstanding), `เกินกำหนด ${s.rice.overdue} ใบ`, s.rice.overdue > 0)}
          ${card("ค่าขนส่ง: ออกใบแจ้งหนี้", mb(s.freight.invoiced), `ผู้รับยืนยันแล้ว ${mb(s.freight.received)} · รอยืนยัน ${mb(s.freight.awaiting_confirmation)}`)}
          ${card("ค่าขนส่ง: ค้างชำระ", mb(s.freight.outstanding), `เกินกำหนด ${s.freight.overdue} ใบ`, s.freight.overdue > 0)}
        </div>
        ${sec("🗺️ แหล่งข้าวตามจังหวัดต้นทาง")}
        ${tbl(["จังหวัด", "ผู้ขาย", "จับคู่แล้ว (ตัน)", "ส่งแล้ว (ตัน)", "ความคืบหน้า"], x.by_province.map((p) => [
          escapeHtml(p.province), p.suppliers, n(p.accepted_qty), n(p.delivered_qty), bar(Number(p.accepted_qty) ? (Number(p.delivered_qty) / Number(p.accepted_qty)) * 100 : 0),
        ]), "ยังไม่มีการจับคู่")}
        ${sec("⏳ คำสั่งซื้อที่ยังส่งไม่ครบ")}
        ${tbl(["รอบ", "สินค้า", "ผู้ซื้อ", "ต้องการ", "ผู้ขายยืนยัน", "ส่งแล้ว", "ส่งภายใน"], x.shortfall.map((r) => [
          escapeHtml(r.round_no), escapeHtml(r.product_description), escapeHtml(r.buyer_name), n(r.quantity),
          Number(r.accepted_qty) + 1e-9 < Number(r.quantity) ? `<span style="color:#b54708;">${n(r.accepted_qty)}</span>` : n(r.accepted_qty),
          `${n(r.delivered_qty)}${bar(Number(r.quantity) ? (Number(r.delivered_qty) / Number(r.quantity)) * 100 : 0)}`, escapeHtml(r.delivery_to),
        ]), "ไม่มีคำสั่งซื้อค้างส่ง")}
        ${sec("⚠️ ใบแจ้งหนี้เกินกำหนด")}
        ${tbl(["เลขที่", "ประเภท", "ผู้ออก", "ผู้จ่าย", "ยอด (บาท)", "ครบกำหนด", "จ่ายเข้า"], x.overdue_invoices.map((i) => [
          escapeHtml(i.invoice_no), i.kind === "rice" ? "ค่าข้าว" : "ค่าขนส่ง", escapeHtml(i.issuer_name), escapeHtml(i.payer_name), baht(i.net_amount), escapeHtml(i.due_date),
          i.lender_name ? `บัญชีผู้ให้กู้ ${escapeHtml(i.lender_name)}` : "ผู้ออก",
        ]), "ไม่มีใบแจ้งหนี้เกินกำหนด")}
        ${sec("🏦 สินเชื่อที่ยังเปิด")}
        ${tbl(["เลขที่", "ผู้ขาย", "ผู้ให้กู้", "สถานะ", "ขอ / อนุมัติ", "เบิกแล้ว", "ชำระคืน", "ครบกำหนด"], x.loans.map((f) => [
          escapeHtml(f.app_no), escapeHtml(f.supplier_name), escapeHtml(f.lender_name), STATUS[f.status] || escapeHtml(f.status),
          `${baht(f.requested_amount)} / ${f.approved_amount ? baht(f.approved_amount) : "-"}`, baht(f.disbursed), baht(f.repaid), escapeHtml(f.repayment_due || "-"),
        ]), "ไม่มีสินเชื่อที่ยังเปิด")}
        <div id="rctCarriers"><div class="loading-line">กำลังโหลดคะแนนผู้ขนส่ง…</div></div>`;
      loadCarriers();
    } catch (err) {
      el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
    }
  }
  // L4: คะแนนผู้ขนส่ง (GET /admin/carrier-scorecards)
  const GRADE_COLOR = { A: "#1f6b38", B: "#1a5fb4", C: "#8a5a00", D: "#b42318" };
  const TAG_TH = { late: "มาช้า", rude_driver: "คนขับไม่สุภาพ", dirty_truck: "รถไม่สะอาด", cargo_damage: "สินค้าเสียหาย", shortage: "น้ำหนักขาด",
    no_cover: "ไม่คลุมผ้าใบ", poor_communication: "ติดต่อยาก", on_time: "ตรงเวลา", good_driver: "คนขับดี", clean_truck: "รถสะอาด", good_communication: "ติดต่อสะดวก" };
  async function loadCarriers() {
    const box = document.getElementById("rctCarriers");
    if (!box) return;
    try {
      const x = await AgroLinkAdminAPI.get("/admin/carrier-scorecards");
      const pct = (c) => (c && c.pct != null ? `${n(c.pct, 1)}%` : "-");
      const rows = x.carriers.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)).map((c) => [
        escapeHtml(c.org_name),
        c.grade ? `<strong style="color:${GRADE_COLOR[c.grade]};">${c.grade} · ${c.score}</strong>` : '<span style="color:var(--gray-500);">ข้อมูลยังน้อย</span>',
        `${c.orders} งาน · ${n(c.trips_done, 0)}/${n(c.trips, 0)} เที่ยว`, pct(c.components.dock_on_time), `${c.counts.no_show}`, pct(c.components.pickup_on_time),
        pct(c.components.assignment), `${pct(c.components.weight)}${c.counts.shortage ? ` (ขาด ${c.counts.shortage})` : ""}`, pct(c.components.gps),
        c.rating.avg != null ? `${c.rating.avg} (${c.rating.count})` : "-",
      ]);
      box.innerHTML = `${sec(`🚚 คะแนนผู้ขนส่ง (${x.days} วัน)`)}
        ${tbl(["ผู้ขนส่ง", "เกรด", "งาน", "ตรงคิว", "ไม่มา", "ออกรับตามช่วง", "จัดรถทัน", "น้ำหนัก", "GPS", "ความพึงพอใจ"], rows, "ยังไม่มีผู้ขนส่งที่ได้งานในช่วงนี้")}
        ${sec("⭐ ความเห็นคะแนนต่ำล่าสุด (≤ 2 ดาว)")}
        ${tbl(["วันที่", "ผู้ขนส่ง", "งาน", "ดาว", "ป้าย / ความเห็น", "ผู้ขนส่งตอบ"], x.low_ratings.map((r) => [
          escapeHtml(new Date(r.created_at).toLocaleDateString("th-TH")), escapeHtml((x.carriers.find((c) => c.org_id === r.carrier_org_id) || {}).org_name || ""),
          `${escapeHtml(r.order_no)} #${r.trip_seq}`, "★".repeat(r.stars),
          `${r.tags.map((t) => escapeHtml(TAG_TH[t] || t)).join(" · ")}${r.comment ? `<br>${escapeHtml(r.comment)}` : ""}`, r.carrier_reply ? escapeHtml(r.carrier_reply) : "-",
        ]), "ไม่มีความเห็นคะแนนต่ำ")}`;
    } catch (err) { box.innerHTML = `<div class="empty-state">โหลดคะแนนผู้ขนส่งไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }
  document.getElementById("rctRefresh").addEventListener("click", load);
  document.querySelectorAll('[data-page="rice-control"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
