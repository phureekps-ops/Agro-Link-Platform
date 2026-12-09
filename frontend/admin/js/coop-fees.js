// แพ็กเกจพอร์ทัลสหกรณ์ T3 — ทีมงาน (backend/src/routes/adminCoopFees.js)
// อัตราค่าธรรมเนียมการขายข้าวแยก ฟรี/Pro/Max · วันครบกำหนด · ส่วนแบ่งรายได้คาร์บอน (Max) · ยืนยัน/ไม่พบยอด/ยกเว้น ยอดของสหกรณ์
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast) · แสดงในหน้า "ค่าธรรมเนียม & ค่าสมาชิก"
(function coopFees() {
  const el = document.getElementById("coopFeeAdmin");
  if (!el) return;
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const T = { free: "ฟรี", pro: "Pro", max: "Max" };
  const FORM = { milled: "ข้าวสาร", paddy: "ข้าวเปลือก" };
  const ST = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอตรวจ", "status-pending"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
  const ERR = {
    invalid_rice_sale_fee_percent: "อัตราค่าธรรมเนียมแต่ละแพ็กเกจ 0–20%", invalid_due_days: "จำนวนวัน 1–90", invalid_carbon_share_percent: "ส่วนแบ่งคาร์บอน 0–50%",
    charge_status_conflict: "สถานะเปลี่ยนไปแล้ว — โหลดใหม่", note_required: "ต้องระบุเหตุผล",
  };
  const errTh = (e) => ERR[e && e.message] || (e && e.message) || "";
  let SEQ = 0;

  async function load() {
    const my = ++SEQ;
    const status = document.getElementById("cfaFilter") ? document.getElementById("cfaFilter").value : "reported";
    try {
      const [s, rows] = await Promise.all([
        AgroLinkAdminAPI.get("/admin/coop-fees/settings"),
        AgroLinkAdminAPI.get(`/admin/coop-fees/charges${status ? `?status=${status}` : ""}`),
      ]);
      if (my !== SEQ) return;
      render(s, rows, status);
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }

  function render(s, rows, status) {
    const r = s.rice_sale_fee_percent;
    el.innerHTML = `
      <div class="panel" style="margin-bottom:12px;">
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
          ${["free", "pro", "max"].map((t) => `<div class="field"><label>ค่าธรรมเนียมขายข้าว — แพ็กเกจ ${T[t]} (%)</label><input type="number" min="0" max="20" step="0.01" data-cfa-rate="${t}" value="${Number(r[t])}"></div>`).join("")}
          <div class="field"><label>ชำระภายใน (วัน)</label><input id="cfaDays" type="number" min="1" max="90" step="1" value="${s.sale_fee_due_days}"></div>
          <div class="field"><label>ส่วนแบ่งรายได้คาร์บอน AgroLink (%) — แพ็กเกจ Max</label><input id="cfaCarbon" type="number" min="0" max="50" step="0.01" value="${Number(s.carbon_share_percent)}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" id="cfaSave">บันทึกอัตรา</button>
          <span style="font-size:12px; color:var(--gray-500);">อัตราใหม่ใช้กับใบแจ้งหนี้ที่ชำระครบหลังจากนี้ · ส่วนแบ่งคาร์บอนปรับให้โครงการของสหกรณ์ทุกโครงการ (คำสั่งซื้อที่จับคู่แล้วคงอัตราเดิม) · ช่องทางชำระใช้ข้อความเดียวกับค่าแพ็กเกจ</span></div>
      </div>
      <div class="action-row" style="margin-bottom:10px;">
        <select id="cfaFilter" style="max-width:220px;">${[["", "ทุกสถานะ"], ["reported", "แจ้งโอนแล้ว รอตรวจ"], ["due", "รอชำระ"], ["paid", "ชำระแล้ว"], ["waived", "ยกเว้น"]]
          .map(([v, l]) => `<option value="${v}"${v === status ? " selected" : ""}>${l}</option>`).join("")}</select>
      </div>
      <div class="card-list" id="cfaCharges">${rows.length ? rows.map((c) => {
        const [label, cls] = ST[c.status] || [c.status, "status-pending"];
        return `
        <div class="item-card" data-cfa-charge="${escapeHtml(c.charge_id)}">
          <div class="row"><span class="title">${escapeHtml(c.charge_no)} — ${escapeHtml(c.coop_name)}</span><span class="badge ${cls}">${label}</span></div>
          <div class="detail-line"><strong>${money(c.fee_amount)} บาท</strong> = ${money(c.base_amount)} × ${Number(c.fee_percent)}% (แพ็กเกจ ${T[c.tier] || escapeHtml(c.tier)}) · ${FORM[c.product_form] || ""} · ใบแจ้งหนี้ ${escapeHtml(c.invoice_no)} · ผู้ซื้อ ${escapeHtml(c.buyer_name)}</div>
          <div class="detail-line muted">ครบกำหนด ${escapeHtml(c.due_date)}${c.status === "due" && c.due_date < today() ? ' <span style="color:#b42318;">(เลยกำหนด)</span>' : ""}${c.reported_at ? ` · แจ้งโอน ${escapeHtml(c.paid_on || "")} อ้างอิง ${escapeHtml(c.bank_ref || "")}` : ""}</div>
          ${c.report_note ? `<div class="detail-line muted">สหกรณ์: ${escapeHtml(c.report_note)}</div>` : ""}
          ${c.decision_note ? `<div class="detail-line muted">ทีมงาน: ${escapeHtml(c.decision_note)}</div>` : ""}
          ${["due", "reported"].includes(c.status) ? `<div class="action-row">
            <button type="button" class="btn btn-approve btn-sm" data-cfa-act="confirm">ยืนยันรับเงิน</button>
            ${c.status === "reported" ? '<button type="button" class="btn btn-decline btn-sm" data-cfa-act="reject">ไม่พบยอดโอน</button>' : ""}
            <button type="button" class="btn btn-ghost btn-sm" data-cfa-act="waive">ยกเว้น</button></div>` : ""}
        </div>`;
      }).join("") : '<div class="empty-state">ไม่มีรายการ</div>'}</div>`;
  }

  el.addEventListener("change", (e) => { if (e.target.id === "cfaFilter") load(); });
  el.addEventListener("click", async (e) => {
    const save = e.target.closest("#cfaSave");
    const act = e.target.closest("[data-cfa-act]");
    if (save) {
      const rates = {};
      el.querySelectorAll("[data-cfa-rate]").forEach((i) => { rates[i.dataset.cfaRate] = Number(i.value); });
      try {
        const r = await AgroLinkAdminAPI.put("/admin/coop-fees/settings", {
          rice_sale_fee_percent: rates, sale_fee_due_days: Number(document.getElementById("cfaDays").value), carbon_share_percent: Number(document.getElementById("cfaCarbon").value),
        });
        toast(`บันทึกอัตราแล้ว${r.carbon_projects_synced ? ` · ปรับโครงการคาร์บอนของสหกรณ์ ${r.carbon_projects_synced} โครงการ` : ""}`);
        await load();
      } catch (err) { toast(errTh(err), true); }
      return;
    }
    if (act) {
      const a = act.dataset.cfaAct;
      const id = act.closest("[data-cfa-charge]").dataset.cfaCharge;
      let note = null;
      if (a !== "confirm") {
        note = prompt(a === "reject" ? "เหตุผล (สหกรณ์จะเห็น เช่น ยังไม่พบยอดเข้าบัญชี)" : "เหตุผลที่ยกเว้น");
        if (!note || !note.trim()) return;
      }
      act.disabled = true;
      try {
        await AgroLinkAdminAPI.post(`/admin/coop-fees/charges/${id}/${a}`, { note });
        toast({ confirm: "ยืนยันรับเงินแล้ว", reject: "ส่งกลับให้สหกรณ์แจ้งใหม่แล้ว", waive: "ยกเว้นแล้ว" }[a]);
        await load();
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); act.disabled = false; }
    }
  });
  document.querySelectorAll('[data-page="seller-fees"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
