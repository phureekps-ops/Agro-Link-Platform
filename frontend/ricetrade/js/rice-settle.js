// Rice Procurement SDS R3 — ใบสรุปยอดชำระ (Settlement) + ค่าธรรมเนียม AgroLink ของท่าน (backend/src/routes/riceSettlement.js)
// โหลดหลัง rice-mpo.js ก่อน dashboard.js — ใช้ตัวช่วยของ dashboard.js (API, esc, num, money, dOnly, dt, toast, errText, run, table, showPage) ตอนถูกเรียกเท่านั้น

const ST_ERR = {
  nothing_to_settle: "ยังไม่มีเที่ยวที่ผู้ซื้อรับแล้วที่ยังไม่สรุปยอด", settlement_open_exists: "รายการนี้มีใบสรุปยอดที่ยังไม่อนุมัติอยู่แล้ว",
  allocation_not_ordered: "รายการนี้ยังไม่ได้ออกใบสั่งซื้อ", invalid_vat_percent: "VAT ได้ 0% หรือ 7%", invalid_wht_percent: "หัก ณ ที่จ่ายได้ 0, 1, 2, 3 หรือ 5%",
  invalid_adjustments: "รายการปรับได้ไม่เกิน 10 รายการ", invalid_adjustment_label: "ชื่อรายการปรับ 2–120 ตัวอักษร",
  adjustment_reason_required: "รายการปรับต้องมีเหตุผล (อย่างน้อย 5 ตัวอักษร)", invalid_adjustment_amount: "จำนวนเงินรายการปรับไม่ถูกต้อง (บวก = เพิ่ม · ลบ = หัก)",
  only_preparer: "ทำได้เฉพาะฝ่ายที่จัดทำใบนี้", settlement_locked: "ใบนี้ส่ง/อนุมัติแล้ว แก้ไม่ได้", cannot_decide_own_settlement: "อนุมัติใบที่ท่านจัดทำเองไม่ได้ — อีกฝ่ายต้องเป็นผู้อนุมัติ",
  return_reason_required: "ระบุเหตุผลที่ตีกลับ", settlement_not_submitted: "ใบนี้ไม่ได้รออนุมัติ", only_buyer_records_payment: "ผู้ซื้อเป็นผู้บันทึกการจ่าย",
  settlement_not_approved: "ใบนี้ยังไม่ได้อนุมัติ", amount_must_equal_outstanding: "ยอดที่จ่ายต้องเท่ากับยอดค้างชำระ", invalid_paid_on: "วันที่โอนไม่ถูกต้อง (ไม่เป็นวันในอนาคต)",
  invalid_ref: "ระบุเลขอ้างอิงการโอน", only_supplier_acknowledges: "ผู้ขายเป็นผู้ยืนยันรับเงิน", payment_not_recorded: "ยังไม่มีการบันทึกการจ่าย",
  reason_required: "ระบุเหตุผล", invalid_bank_ref: "ระบุเลขอ้างอิงการโอน", charge_status_conflict: "สถานะเปลี่ยนไปแล้ว — โหลดใหม่", settlement_not_found: "ไม่พบใบสรุปยอด",
};
const ST_STATUS = {
  draft: ["ร่าง", "status-pending"], submitted: ["⏳ รออีกฝ่ายอนุมัติ", "status-pending"], returned: ["ถูกตีกลับ — แก้แล้วส่งใหม่", "status-declined"],
  approved: ["✅ อนุมัติแล้ว — รอผู้ซื้อจ่าย", "status-active"], payment_recorded: ["ผู้ซื้อบันทึกจ่ายแล้ว — รอผู้ขายยืนยัน", "status-active"],
  settled: ["✔ ปิดยอดแล้ว", "status-approved"], cancelled: ["ยกเลิก", "status-declined"],
};
const FEE_ST = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอทีมงานตรวจ", "status-pending"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
const FEE_TYPE = (f, unit) => (f.fee_type === "percent" ? `${num(f.rate, 4)}% ของมูลค่า` : f.fee_type === "per_unit" ? `${money(f.rate)} บาท/${esc(unit || "หน่วย")}` : `คงที่ ${money(f.rate)} บาท`);
let ST_CUR = null;
let ST_MASTER = "";
const stToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

async function loadSettlements() {
  const el = document.getElementById("stList");
  if (!el) return;
  try {
    const x = await API.get(`/ricetrade/settlements${ST_MASTER ? `?master_id=${encodeURIComponent(ST_MASTER)}` : ""}`);
    const waiting = x.statements.filter((s) => s.awaiting_me).length;
    const b = document.getElementById("stBadge");
    if (b) { b.textContent = waiting ? String(waiting) : ""; b.style.display = waiting ? "" : "none"; }
    const bill = x.billable.length ? table(["ใบสั่งซื้อ", "ผู้ขาย", "เที่ยวที่รับแล้วรอสรุป", ""], x.billable.map((r) => [
      `<strong>${esc(r.po_number)}</strong><br><span class="muted">${esc(r.master_no || r.round_no)}</span>`, esc(r.supplier_name),
      `${r.deliveries} เที่ยว · ${num(r.qty)} ${esc(r.quantity_unit)}`,
      r.has_open ? '<span class="muted">มีใบที่ยังไม่อนุมัติ</span>' : `<button type="button" class="btn btn-primary btn-sm" data-st-new="${esc(r.allocation_id)}">จัดทำใบสรุปยอด</button>`,
    ])) : '<div class="detail-line muted">ไม่มีเที่ยวที่รับแล้วรอสรุปยอด</div>';
    const list = x.statements.length ? table(["เลขที่", "ใบสั่งซื้อ / ผู้ขาย", "ปริมาณรับ", "ยอดสุทธิ", "ค้างชำระ", "สถานะ", ""], x.statements.map((s) => [
      `<strong>${esc(s.settlement_no)}</strong><br><span class="muted">จัดทำโดย${s.prepared_side === "buyer" ? "ผู้ซื้อ" : "ผู้ขาย"}</span>`,
      `${esc(s.po_number || "")}<br><span class="muted">${esc(s.supplier_name)}</span>`, `${num(s.accepted_qty)} ${esc(s.quantity_unit)}`,
      money(s.net_payable), ["payment_recorded", "settled"].includes(s.status) ? '<span class="muted">จ่ายแล้ว</span>' : s.status === "cancelled" ? "-" : money(s.outstanding), `${badge(ST_STATUS, s.status)}${s.awaiting_me ? '<br><span class="badge status-pending">รอท่าน</span>' : ""}`,
      `<button type="button" class="btn btn-ghost btn-sm" data-st-open="${esc(s.settlement_id)}">เปิด</button>`,
    ])) : '<div class="detail-line muted">ยังไม่มีใบสรุปยอด</div>';
    el.innerHTML = `${ST_MASTER ? `<div class="detail-line">กรองเฉพาะใบสั่งซื้อหลักที่เลือก <button type="button" class="btn btn-ghost btn-sm" data-st-allmasters="1">แสดงทั้งหมด</button></div>` : ""}
      <h4 style="margin:6px 0; font-size:14px;">รายการที่รอสรุปยอด</h4>${bill}
      <h4 style="margin:16px 0 6px; font-size:14px;">ใบสรุปยอดชำระ</h4>${list}`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
  loadMyFees();
}

async function loadMyFees() {
  const el = document.getElementById("stFees");
  if (!el) return;
  try {
    const rows = await API.get("/ricetrade/procurement-fees");
    el.innerHTML = rows.length ? table(["เลขที่", "จากใบสรุปยอด", "อัตรา", "ค่าธรรมเนียม (บาท)", "ครบกำหนด", "สถานะ", ""], rows.map((f) => [
      `<strong>${esc(f.charge_no)}</strong>`, `${esc(f.settlement_no)}<br><span class="muted">${esc(f.po_number || "")}</span>`, FEE_TYPE(f),
      `<strong>${money(f.fee_amount)}</strong><br><span class="muted">ฐาน ${money(f.basis_amount)}</span>`, dOnly(f.due_date),
      `${badge(FEE_ST, f.status)}${f.decision_note ? `<br><span class="muted">${esc(f.decision_note)}</span>` : ""}`,
      f.status === "due" && Number(f.fee_amount) > 0 ? `<div style="display:flex; gap:4px; flex-wrap:wrap;"><input type="date" max="${stToday()}" value="${stToday()}" data-fee-date="${esc(f.charge_id)}" style="max-width:150px;">
        <input type="text" maxlength="120" placeholder="เลขอ้างอิงการโอน" data-fee-ref="${esc(f.charge_id)}" style="max-width:170px;">
        <button type="button" class="btn btn-ghost btn-sm" data-fee-report="${esc(f.charge_id)}">แจ้งโอน</button></div>` : "",
    ])) : '<div class="detail-line muted">ยังไม่มีค่าธรรมเนียมที่ต้องชำระ</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

async function openSettlement(id) {
  const box = document.getElementById("stDetail");
  if (!box) return;
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  try { ST_CUR = await API.get(`/ricetrade/settlements/${id}`); renderSettlement(); } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

function adjRow(a = {}) {
  return `<div class="form-grid" data-adj-row="1" style="grid-template-columns: 2fr 1fr 3fr auto; align-items:end;">
    <div class="field"><label>รายการปรับ</label><input type="text" maxlength="120" data-adj="label" value="${esc(a.label || "")}" placeholder="เช่น ค่ากระสอบ · ค่าขนถ่าย"></div>
    <div class="field"><label>บาท (ลบ = หัก)</label><input type="number" step="0.01" data-adj="amount" value="${a.amount != null ? esc(a.amount) : ""}"></div>
    <div class="field"><label>เหตุผล</label><input type="text" maxlength="500" data-adj="reason" value="${esc(a.reason || "")}"></div>
    <button type="button" class="btn btn-ghost btn-sm" data-adj-del="1">ลบ</button></div>`;
}

function renderSettlement() {
  const s = ST_CUR;
  const box = document.getElementById("stDetail");
  const unit = s.quantity_unit;
  const line = (label, v, strong = false, sign = "") => `<tr><td>${label}</td><td style="text-align:right;">${strong ? "<strong>" : ""}${sign}${money(v)}${strong ? "</strong>" : ""}</td></tr>`;
  const adjs = (s.adjustments || []);
  const fi = s.freight_info || {};
  box.innerHTML = `<div class="panel" style="margin-top:14px;">
    <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <div class="section-title" style="margin:0;">🧮 ${esc(s.settlement_no)} ${badge(ST_STATUS, s.status)}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-st-close="1">ปิด</button></div>
    <div class="detail-line">${esc(s.po_number || "")} · ${esc(s.master_no || s.round_no)} · ผู้ขาย <strong>${esc(s.supplier_name)}</strong> · ผู้ซื้อ <strong>${esc(s.buyer_name)}</strong> · ราคา ${money(s.unit_price)} บาท/${esc(unit)} (${s.price_basis === "delivered" ? "ราคาส่งถึง" : "หน้าคลัง"})</div>
    <div class="detail-line muted">จัดทำโดย${s.prepared_side === "buyer" ? "ฝั่งผู้ซื้อ" : "ฝั่งผู้ขาย"} (${esc(s.prepared_label || "")}) · ${dt(s.created_at)}${s.decided_at ? ` · ${s.status === "returned" ? "ตีกลับ" : "อนุมัติ"}โดย ${esc(s.decided_label || "")} ${dt(s.decided_at)}${s.decision_note ? ` — “${esc(s.decision_note)}”` : ""}` : ""}</div>
    <h4 style="margin:12px 0 4px; font-size:14px;">เที่ยวที่ผู้ซื้อรับแล้วในใบนี้ (${s.deliveries.length})</h4>
    ${table(["วันที่ส่ง", "ใบชั่ง/ทะเบียน", `ปริมาณ (${esc(unit)})`, "การรับ", "หักคุณภาพ"], s.deliveries.map((d) => [
    dOnly(d.delivered_on), `${esc(d.ticket_ref || "-")}<br><span class="muted">${esc(d.vehicle_plate || "")}${d.destination_net_kg ? ` · ชั่งปลายทาง ${num(Number(d.destination_net_kg) / 1000, 3)} ตัน` : ""}</span>`,
    num(d.quantity), d.acceptance === "conditional" ? "รับแบบหักราคา" : "รับเต็ม", Number(d.deduction_percent) ? `${num(d.deduction_percent, 4)}%` : "-"]))}
    ${Number(s.rejected_qty) ? `<div class="detail-line muted">ปฏิเสธ (ไม่นับ) ${num(s.rejected_qty)} ${esc(unit)}</div>` : ""}
    <h4 style="margin:14px 0 4px; font-size:14px;">การคำนวณ</h4>
    <table class="rt-table" style="max-width:560px;"><tbody>
      ${line(`ยอดสินค้า ${num(s.accepted_qty)} ${esc(unit)} × ${money(s.unit_price)}`, s.gross_amount)}
      ${line("หักปรับคุณภาพ (ตามที่ตกลงรายเที่ยว)", s.quality_adjustment, false, "− ")}
      ${adjs.map((a) => line(`${esc(a.label)} <span class="muted">(${esc(a.reason)})</span>`, Math.abs(a.amount), false, a.amount < 0 ? "− " : "+ ")).join("")}
      ${line("ฐานก่อนภาษี", s.taxable_amount, true)}
      ${Number(s.vat_percent) ? line(`VAT ${num(s.vat_percent)}%`, s.vat_amount, false, "+ ") : ""}
      ${Number(s.wht_percent) ? line(`หัก ณ ที่จ่าย ${num(s.wht_percent)}%`, s.wht_amount, false, "− ") : ""}
      ${line("ยอดสุทธิที่ผู้ซื้อต้องชำระผู้ขาย", s.net_payable, true)}
      ${Number(s.paid_via_invoices) ? line("ชำระแล้วผ่านใบแจ้งหนี้ค่าสินค้า", s.paid_via_invoices, false, "− ") : ""}
      ${line("ค้างชำระ", s.outstanding, true)}
    </tbody></table>
    <div class="detail-line muted">🚚 ค่าขนส่ง: ${fi.payer === "supplier" ? "ผู้ขายเป็นผู้จ่าย (รวมในราคาส่งถึงแล้ว)" : "ผู้ซื้อจ่ายผู้ขนส่งแยกต่างหาก"}${Number(fi.invoiced_amount) ? ` · ใบแจ้งหนี้ค่าขนส่ง ${money(fi.invoiced_amount)} บาท (${(fi.carriers || []).map(esc).join(", ")})` : ""} — ไม่รวมในยอดนี้</div>
    ${s.lender_info ? `<div class="detail-line muted">🏦 สินเชื่อ ${esc(s.lender_info.app_no)} กับ ${esc(s.lender_info.lender_name)} — ชำระเข้าบัญชีที่ผู้ให้กู้กำหนด: ${esc(s.lender_info.repayment_account || "-")}</div>` : ""}
    <div class="detail-line">💼 ค่าธรรมเนียม AgroLink ของท่าน: ${s.fees.length ? s.fees.map((f) => `<strong>${money(f.fee_amount)} บาท</strong> (${FEE_TYPE(f, unit)} · ${esc(f.agreement_name || "")})`).join(" · ") : "ไม่มี"}${["draft", "submitted", "returned"].includes(s.status) ? ' <span class="muted">(ประมาณการ — คิดจริงเมื่ออนุมัติ)</span>' : ""}</div>
    ${s.payment_recorded_at ? `<div class="detail-line">💸 ผู้ซื้อบันทึกจ่าย ${money(s.payment_amount)} บาท วันที่ ${dOnly(s.payment_paid_on)} อ้างอิง ${esc(s.payment_ref)}${s.ack_note ? ` · ผู้ขาย: “${esc(s.ack_note)}”` : ""}</div>` : ""}
    ${s.note ? `<div class="detail-line muted">หมายเหตุ: ${esc(s.note)}</div>` : ""}
    <div id="stActions">${actionsHtml(s)}</div>
  </div>`;
}

function actionsHtml(s) {
  if (s.can_edit) {
    return `<div class="rt-sub" style="margin-top:12px;"><h4>แก้ไขใบสรุปยอด (ดึงเที่ยวที่รับเพิ่มให้อัตโนมัติเมื่อบันทึก)</h4>
      <div class="form-grid">
        <div class="field"><label>VAT</label><select id="stVat"><option value="0"${Number(s.vat_percent) === 0 ? " selected" : ""}>ไม่มี</option><option value="7"${Number(s.vat_percent) === 7 ? " selected" : ""}>7%</option></select></div>
        <div class="field"><label>หัก ณ ที่จ่าย</label><select id="stWht">${[0, 1, 2, 3, 5].map((w) => `<option value="${w}"${Number(s.wht_percent) === w ? " selected" : ""}>${w ? `${w}%` : "ไม่มี"}</option>`).join("")}</select></div>
        <div class="field full"><label>หมายเหตุ</label><input type="text" id="stNote" maxlength="1000" value="${esc(s.note || "")}"></div>
      </div>
      <div id="stAdjRows">${(s.adjustments || []).map(adjRow).join("")}</div>
      <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="stAdjAdd">+ รายการปรับอื่น</button>
        <button type="button" class="btn btn-ghost btn-sm" id="stSave">บันทึกและคำนวณใหม่</button>
        <button type="button" class="btn btn-primary btn-sm" id="stSubmit">ส่งให้อีกฝ่ายอนุมัติ…</button>
        <button type="button" class="btn btn-ghost btn-sm" id="stCancel">ยกเลิกใบนี้</button></div>
      <div id="stConfirm"></div></div>`;
  }
  if (s.can_decide) {
    return `<div class="rt-sub" style="margin-top:12px;"><h4>ตรวจและอนุมัติ</h4>
      <div class="field"><input type="text" id="stDecNote" maxlength="1000" placeholder="หมายเหตุ (จำเป็นเมื่อตีกลับ)"></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="stApprove">อนุมัติ…</button><button type="button" class="btn btn-ghost btn-sm" id="stReturn">ตีกลับให้แก้</button></div>
      <div id="stConfirm"></div></div>`;
  }
  if (s.can_pay) {
    return `<div class="rt-sub" style="margin-top:12px;"><h4>บันทึกการจ่าย (โอนนอกระบบแล้ว)</h4>
      <div class="form-grid"><div class="field"><label>วันที่โอน</label><input type="date" id="stPaidOn" max="${stToday()}" value="${stToday()}"></div>
        <div class="field"><label>เลขอ้างอิงการโอน</label><input type="text" id="stRef" maxlength="200"></div>
        <div class="field"><label>จำนวน (บาท)</label><input type="number" id="stAmt" step="0.01" value="${Number(s.outstanding)}" readonly></div></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="stPay">บันทึกการจ่าย…</button></div><div id="stConfirm"></div></div>`;
  }
  if (s.can_ack) {
    return `<div class="rt-sub" style="margin-top:12px;"><h4>ยืนยันการรับเงิน</h4>
      <div class="field"><input type="text" id="stAckNote" maxlength="500" placeholder="หมายเหตุ (จำเป็นเมื่อยังไม่ได้รับ)"></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="stAckYes">ได้รับเงินแล้ว — ปิดยอด</button><button type="button" class="btn btn-ghost btn-sm" id="stAckNo">ยังไม่ได้รับ</button></div></div>`;
  }
  return "";
}

function readEdit() {
  const adjustments = [...document.querySelectorAll("[data-adj-row]")].map((r) => ({
    label: r.querySelector('[data-adj="label"]').value.trim(), amount: Number(r.querySelector('[data-adj="amount"]').value), reason: r.querySelector('[data-adj="reason"]').value.trim(),
  })).filter((a) => a.label || a.amount || a.reason);
  return { vat_percent: Number(document.getElementById("stVat").value), wht_percent: Number(document.getElementById("stWht").value), note: document.getElementById("stNote").value.trim(), adjustments };
}
const stConfirm = (title, btnId, label) => {
  document.getElementById("stConfirm").innerHTML = `<div class="rt-sub" style="border-color:#e6c96b; background:#fffaf0; margin-top:8px;"><strong>${esc(title)}</strong>
    <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="${btnId}">${esc(label)}</button><button type="button" class="btn btn-ghost btn-sm" data-ng-cancel="1">ยกเลิก</button></div></div>`;
};

document.addEventListener("click", async (ev) => {
  const t = ev.target;
  const nw = t.closest("[data-st-new]");
  if (nw) {
    const r = await run(nw, () => API.post("/ricetrade/settlements", { allocation_id: nw.dataset.stNew }), (x) => `จัดทำ ${x.settlement_no} แล้ว — ตรวจแล้วส่งให้อีกฝ่ายอนุมัติ`);
    if (r) { await loadSettlements(); ST_CUR = r; renderSettlement(); document.getElementById("stDetail").scrollIntoView({ behavior: "smooth" }); }
    return;
  }
  const op = t.closest("[data-st-open]");
  if (op) { await openSettlement(op.dataset.stOpen); return; }
  const fm = t.closest("[data-st-master]");
  if (fm) { ST_MASTER = fm.dataset.stMaster; if (typeof showPage === "function") showPage("settlement"); await loadSettlements(); return; }
  if (t.closest("[data-st-allmasters]")) { ST_MASTER = ""; await loadSettlements(); return; }
  const fr = t.closest("[data-fee-report]");
  if (fr) {
    const id = fr.dataset.feeReport;
    await run(fr, () => API.post(`/ricetrade/procurement-fees/${id}/report`, {
      paid_on: document.querySelector(`[data-fee-date="${CSS.escape(id)}"]`).value, bank_ref: document.querySelector(`[data-fee-ref="${CSS.escape(id)}"]`).value.trim(),
    }), "แจ้งโอนแล้ว — รอทีมงานตรวจ", loadMyFees);
    return;
  }
  if (!ST_CUR) return;
  const s = ST_CUR;
  const reload = async () => { await openSettlement(s.settlement_id); loadSettlements(); };
  if (t.closest("[data-st-close]")) { ST_CUR = null; document.getElementById("stDetail").innerHTML = ""; return; }
  if (t.id === "stAdjAdd") { document.getElementById("stAdjRows").insertAdjacentHTML("beforeend", adjRow()); return; }
  if (t.closest("[data-adj-del]")) { t.closest("[data-adj-row]").remove(); return; }
  if (t.id === "stSave") { await run(t, () => API.put(`/ricetrade/settlements/${s.settlement_id}`, readEdit()), "บันทึกและคำนวณใหม่แล้ว", reload); return; }
  if (t.id === "stSubmit") { stConfirm(`ยืนยันส่ง ${s.settlement_no} ยอดสุทธิ ${money(s.net_payable)} บาท ให้อีกฝ่ายอนุมัติ? (ระบบบันทึกการแก้ไขให้ก่อนส่ง)`, "stSubmitOk", "ยืนยันส่ง"); return; }
  if (t.id === "stSubmitOk") {
    const edit = readEdit();
    await run(t, async () => { await API.put(`/ricetrade/settlements/${s.settlement_id}`, edit); return API.post(`/ricetrade/settlements/${s.settlement_id}/submit`, {}); }, "ส่งแล้ว — รออีกฝ่ายอนุมัติ", reload);
    return;
  }
  if (t.id === "stCancel") { await run(t, () => API.post(`/ricetrade/settlements/${s.settlement_id}/cancel`, {}), "ยกเลิกแล้ว — เที่ยวกลับไปรอสรุปยอด", async () => { ST_CUR = null; document.getElementById("stDetail").innerHTML = ""; await loadSettlements(); }); return; }
  if (t.id === "stApprove") { stConfirm(`ยืนยันอนุมัติยอดสุทธิ ${money(s.net_payable)} บาท (ค้างชำระ ${money(s.outstanding)})? อนุมัติแล้วยอดถูกล็อก และค่าธรรมเนียมเกิดตามข้อตกลง`, "stApproveOk", "ยืนยันอนุมัติ"); return; }
  if (t.id === "stApproveOk") { await run(t, () => API.post(`/ricetrade/settlements/${s.settlement_id}/decision`, { action: "approve", note: document.getElementById("stDecNote").value.trim() }), "อนุมัติแล้ว", reload); return; }
  if (t.id === "stReturn") { await run(t, () => API.post(`/ricetrade/settlements/${s.settlement_id}/decision`, { action: "return", note: document.getElementById("stDecNote").value.trim() }), "ตีกลับแล้ว", reload); return; }
  if (t.id === "stPay") { stConfirm(`ยืนยันบันทึกว่าโอน ${money(s.outstanding)} บาทแล้ว? ผู้ขายจะยืนยันการรับเงิน`, "stPayOk", "ยืนยันบันทึกการจ่าย"); return; }
  if (t.id === "stPayOk") {
    await run(t, () => API.post(`/ricetrade/settlements/${s.settlement_id}/payment`, { paid_on: document.getElementById("stPaidOn").value, ref: document.getElementById("stRef").value.trim(), amount: Number(s.outstanding) }), "บันทึกการจ่ายแล้ว — รอผู้ขายยืนยัน", reload);
    return;
  }
  if (t.id === "stAckYes" || t.id === "stAckNo") {
    await run(t, () => API.post(`/ricetrade/settlements/${s.settlement_id}/acknowledge`, { received: t.id === "stAckYes", note: document.getElementById("stAckNote").value.trim() }),
      t.id === "stAckYes" ? "ปิดยอดแล้ว" : "แจ้งผู้ซื้อว่ายังไม่ได้รับแล้ว", reload);
  }
});
