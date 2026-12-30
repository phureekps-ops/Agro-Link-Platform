// ระบบรวบรวมข้าว ระยะ 3 (grant_rice_procurement_phase3.sql) — สินเชื่อเพื่อรับซื้อ · ใบแจ้งหนี้ค่าข้าว/ค่าขนส่งแยกบัญชี ·
// การชำระเงินและการยืนยันรับเงิน · ตัวเลขสรุปตามบทบาท
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js / rice-ops.js (API, ME, esc, num, money, dt, dOnly, toast, run, errText,
// table, LOTS, FORM_TH, RICE_TYPE, uploadFiles, fileInput, filesHtml) ตอนถูกเรียกเท่านั้น

const FIN_ERR = {
  lender_required: "เลือกผู้ให้กู้", lender_not_verified: "ผู้ให้กู้รายนี้ยังไม่ผ่านการยืนยัน", lender_must_be_another_org: "ผู้ให้กู้ต้องเป็นองค์กรอื่น",
  invalid_amount: "จำนวนเงินไม่ถูกต้อง", purpose_required: "กรอกวัตถุประสงค์ (อย่างน้อย 5 ตัวอักษร)", allocation_not_found: "ไม่พบใบสั่งซื้อ",
  amount_exceeds_po_value: (e) => `เกินมูลค่าใบสั่งซื้อ ${money(e.po_value)} บาท`, finance_already_active: (e) => `ใบสั่งซื้อนี้มีคำขอที่ยังมีผลอยู่แล้ว (${e.app_no})`,
  application_not_found: "ไม่พบคำขอสินเชื่อ", application_not_submitted: "คำขอนี้พิจารณาแล้ว", application_not_approved: "คำขอนี้ยังไม่อนุมัติหรือปิดแล้ว",
  invalid_repayment_due: "วันครบกำหนดชำระต้องไม่ใช่อดีต", repayment_account_required: "กรอกบัญชีรับชำระ (ธนาคาร เลขบัญชี ชื่อบัญชี)",
  request_note_required: "กรอกรายละเอียดการเบิก (อย่างน้อย 5 ตัวอักษร)", evidence_required: "แนบหลักฐานอย่างน้อย 1 อย่าง (เลือกล็อต หรือแนบไฟล์)",
  invalid_lots: "ล็อตไม่ถูกต้อง", exceeds_approved_limit: (e) => `เกินวงเงินที่เบิกได้ (เบิกได้อีก ${money(e.available)} บาท)`,
  disbursement_not_found: "ไม่พบรายการเบิก", disbursement_already_decided: "รายการเบิกนี้ตัดสินแล้ว", paid_to_required: "กรอกว่าโอนให้ใคร",
  transfer_ref_required: "กรอกเลขอ้างอิงการโอน", invalid_disbursed_on: "วันที่โอนต้องไม่ใช่วันในอนาคต", invalid_paid_on: "วันที่จ่ายต้องไม่ใช่วันในอนาคต",
  exceeds_outstanding: (e) => `เกินยอดคงค้าง ${money(e.outstanding)} บาท`, finance_outstanding: (e) => `ยังมียอดคงค้าง ${money(e.outstanding)} บาท`,
  disbursement_pending: "ยังมีงวดที่รอพิจารณาการเบิก", lender_only: "เฉพาะผู้ให้กู้", supplier_only: "เฉพาะผู้ขาย", not_lender: "องค์กรนี้ยังไม่มีบทบาทผู้ให้กู้ที่ยืนยันแล้ว",
  invalid_kind: "ประเภทใบแจ้งหนี้ไม่ถูกต้อง", invalid_due_date: "วันครบกำหนดต้องไม่ใช่อดีต", invalid_pay_to_account: "บัญชีรับเงิน 5–300 ตัวอักษร",
  pay_to_account_required: "กรอกบัญชีรับเงิน (ธนาคาร เลขบัญชี ชื่อบัญชี)", invalid_deduction: (e) => `ยอดหักต้องน้อยกว่ายอดรวม${e.gross ? ` ${money(e.gross)} บาท` : ""}`,
  deduction_note_required: "ระบุเหตุผลการหักราคา", nothing_to_invoice: "ยังไม่มีเที่ยวที่ผู้ซื้อยืนยันรับและยังไม่ได้ออกใบแจ้งหนี้",
  invoice_not_found: "ไม่พบใบแจ้งหนี้", invoice_not_open: "ใบแจ้งหนี้นี้ชำระครบหรือยกเลิกแล้ว", invoice_has_payments: "มีการชำระที่บันทึกไว้แล้ว ยกเลิกไม่ได้",
  exceeds_invoice_remaining: (e) => `เกินยอดคงเหลือของใบแจ้งหนี้ ${money(e.remaining)} บาท`, payment_ref_required: "กรอกเลขอ้างอิงการโอน",
  invalid_method: "วิธีชำระไม่ถูกต้อง", payment_not_found: "ไม่พบรายการชำระ (ผู้รับเงินเท่านั้นที่ยืนยันได้)",
  payment_already_acknowledged: "ยืนยันรายการนี้แล้ว", no_surplus_to_return: "ไม่มีส่วนเกินที่ต้องคืน หรือบันทึกคืนแล้ว", not_exporter: "เฉพาะผู้ซื้อ",
};
const FSTATE = { submitted: ["รอผู้ให้กู้พิจารณา", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ถอนคำขอ", "status-declined"], closed: ["ปิดสินเชื่อแล้ว", "status-approved"] };
const DBSTATE = { requested: ["รอผู้ให้กู้โอน", "status-pending"], disbursed: ["โอนแล้ว", "status-approved"], rejected: ["ไม่อนุมัติงวดนี้", "status-declined"] };
const ISTATE = { issued: ["รอชำระ", "status-pending"], paid: ["ชำระครบ", "status-approved"], cancelled: ["ยกเลิก", "status-declined"] };
const PSTATE = { recorded: ["รอผู้รับเงินยืนยัน", "status-pending"], received: ["ผู้รับเงินยืนยันแล้ว", "status-approved"], not_received: ["ผู้รับแจ้งว่ายังไม่ได้รับ", "status-declined"] };
const METHOD_TH = { transfer: "โอนเงิน", cheque: "เช็ค", other: "อื่น ๆ" };
const KIND_TH = { rice: "ค่าสินค้า", freight: "ค่าขนส่ง" }; // rice = ค่าข้าว/วัตถุดิบ (ใช้ engine เดียวกัน)
const todayStr = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const plusDays = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const fv = (attr, name, key) => { const el = document.querySelector(`[${attr}="${name}"][data-k="${CSS.escape(key)}"]`); return el ? el.value.trim() : ""; };
const fel = (attr, name, key) => document.querySelector(`[${attr}="${name}"][data-k="${CSS.escape(key)}"]`);
const tile = (label, value, sub) => `<div class="stat-card"><div class="label">${label}</div><div class="value" style="font-size:20px;">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
function totalsLine(t) {
  if (!t) return "";
  const pct = t.approved ? Math.min(100, (t.disbursed / t.approved) * 100) : 0;
  return `<div class="rt-bar"><span style="width:${pct.toFixed(1)}%;"></span></div>
    <div class="detail-line">อนุมัติ <strong>${money(t.approved)}</strong> · เบิกแล้ว ${money(t.disbursed)}${t.pending ? ` · รอโอน ${money(t.pending)}` : ""} · ชำระคืน ${money(t.repaid)} ·
      <strong>คงค้าง ${money(t.outstanding)}</strong> · เบิกได้อีก ${money(t.available)} บาท</div>`;
}
function poLine(f) {
  return `<div class="detail-line">ใบสั่งซื้อ <strong>${esc(f.po_number || "-")}</strong> (${esc(f.round_no)}) · ${esc(f.product_description)} · ผู้ซื้อ ${esc(f.buyer_name)}</div>
    <div class="detail-line muted">${num(f.po_quantity)} ตัน × ${money(f.po_unit_price)} = <strong>${money(f.po_value)} บาท</strong> · ส่งมอบรับแล้ว ${num(f.delivered_confirmed)} ตัน · กำหนดส่ง ${dOnly(f.delivery_from)} – ${dOnly(f.delivery_to)}</div>`;
}

// ---------------------------------------------------------------- ผู้ขาย: ขอสินเชื่อ / ขอเบิก
let FIN_ALLOCS = [];
async function loadFinance() {
  const el = document.getElementById("finList");
  try {
    const [allocs, lenders, apps] = await Promise.all([API.get("/ricetrade/allocations/mine"), API.get("/ricetrade/lenders"), API.get("/ricetrade/finance/applications")]);
    FIN_ALLOCS = allocs.filter((a) => a.state === "accepted" && a.po_number);
    const busy = new Set(apps.as_supplier.filter((f) => ["submitted", "approved"].includes(f.status)).map((f) => f.allocation_id));
    const can = FIN_ALLOCS.filter((a) => !busy.has(a.allocation_id));
    document.getElementById("fnAlloc").innerHTML = can.length
      ? can.map((a) => `<option value="${esc(a.allocation_id)}">${esc(a.po_number)} · ${esc(a.product_description)} · ${num(a.quantity)} ตัน · ${money(a.quantity * a.unit_price)} บาท</option>`).join("")
      : '<option value="">— ยังไม่มีใบสั่งซื้อที่ขอสินเชื่อได้ —</option>';
    document.getElementById("fnLender").innerHTML = lenders.length ? lenders.map((l) => `<option value="${esc(l.org_id)}">${esc(l.org_name)}</option>`).join("")
      : '<option value="">— ยังไม่มีผู้ให้กู้ที่ผ่านการยืนยัน —</option>';
    el.innerHTML = apps.as_supplier.length ? apps.as_supplier.map((f) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(f.app_no)} — ${esc(f.lender_name)}</span>${badge(FSTATE, f.status)}</div>
        ${poLine(f)}
        <div class="detail-line">ขอ ${money(f.requested_amount)} บาท · ${esc(f.purpose)}</div>
        ${f.status === "approved" || f.status === "closed" ? `${totalsLine(f.totals)}<div class="detail-line muted">ครบกำหนดชำระ ${dOnly(f.repayment_due)} · บัญชีรับชำระ (ผู้ซื้อจ่ายค่าข้าวเข้าบัญชีนี้): ${esc(f.repayment_account)}${f.terms ? ` · เงื่อนไข: ${esc(f.terms)}` : ""}</div>` : ""}
        ${f.decision_note ? `<div class="detail-line muted">ผู้ให้กู้: ${esc(f.decision_note)}</div>` : ""}
        <div class="action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-fin-open="${esc(f.app_id)}">รายละเอียด / ขอเบิก</button>
          ${f.status === "submitted" ? `<button type="button" class="btn btn-decline btn-sm" data-fin-cancel="${esc(f.app_id)}">ถอนคำขอ</button>` : ""}
        </div>
        <div data-fin-box="${esc(f.app_id)}"></div>
      </div>`).join("") : '<div class="empty-state">ยังไม่มีคำขอสินเชื่อ</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function disbTable(list, lenderView) {
  if (!list.length) return '<div class="detail-line muted">ยังไม่มีการขอเบิก</div>';
  return list.map((d) => `
    <div class="rt-sub">
      <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>ขอเบิก ${money(d.amount)} บาท · ${dt(d.requested_at)}</strong>${badge(DBSTATE, d.status)}</div>
      <div class="detail-line">${esc(d.request_note)}</div>
      ${d.lots.length ? `<div class="detail-line muted">ล็อตอ้างอิง: ${d.lots.map((l) => `${esc(l.lot_no)} (${esc(FORM_TH[l.product_form])} ${esc(RICE_TYPE[l.rice_type] || l.rice_type)} ${num(l.on_hand)} ตัน · ${l.verification === "verified" ? "ตรวจแล้ว" : "แจ้งเอง"}${l.quality_status === "failed" ? " · ไม่ผ่านคุณภาพ" : ""})`).join(" · ")}</div>` : ""}
      ${filesHtml(d.files)}
      ${d.status === "disbursed" ? `<div class="detail-line">โอนให้ ${esc(d.paid_to)} · อ้างอิง ${esc(d.transfer_ref)} · ${dOnly(d.disbursed_on)}</div>` : ""}
      ${d.decision_note ? `<div class="detail-line muted">${esc(d.decision_note)}</div>` : ""}
      ${lenderView && d.status === "requested" ? `
        <div class="form-grid">
          <div class="field"><label>โอนให้ (ผู้รับเงิน)</label><input type="text" maxlength="500" placeholder="เช่น โอนตรงเข้าบัญชีเกษตรกรตามรายชื่อแนบ" data-db="paid_to" data-k="${esc(d.disb_id)}"></div>
          <div class="field"><label>เลขอ้างอิงการโอน</label><input type="text" maxlength="200" data-db="ref" data-k="${esc(d.disb_id)}"></div>
          <div class="field"><label>วันที่โอน</label><input type="date" max="${todayStr()}" value="${todayStr()}" data-db="on" data-k="${esc(d.disb_id)}"></div>
          <div class="field"><label>หมายเหตุ / เหตุผลที่ไม่อนุมัติ</label><input type="text" maxlength="1000" data-db="note" data-k="${esc(d.disb_id)}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-db-ok="${esc(d.disb_id)}">บันทึกว่าโอนแล้ว</button>
          <button type="button" class="btn btn-decline btn-sm" data-db-no="${esc(d.disb_id)}">ไม่อนุมัติงวดนี้</button></div>` : ""}
    </div>`).join("");
}
function repayTable(d) {
  const rows = d.repayments.map((r) => [dOnly(r.paid_on), money(r.amount), esc({ buyer_payment: "จากเงินค่าสินค้าที่ผู้ซื้อจ่าย", supplier: "ผู้ขายชำระเอง", other: "อื่น ๆ" }[r.source]), esc(`${r.invoice_no || ""} ${r.ref || ""}`), esc(r.note || "")]);
  return rows.length ? `<div class="detail-line" style="font-weight:600; margin-top:6px;">การชำระคืน</div>${table(["วันที่", "จำนวน (บาท)", "แหล่งเงิน", "อ้างอิง", "หมายเหตุ"], rows)}` : "";
}
async function renderFinDetail(id, lenderView) {
  const box = document.querySelector(`[data-${lenderView ? "lend" : "fin"}-box="${CSS.escape(id)}"]`);
  if (!box) return;
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  try {
    const d = await API.get(`/ricetrade/finance/applications/${id}`);
    const k = esc(id);
    let form = "";
    if (!lenderView && d.status === "approved" && d.totals.available > 0) {
      const lots = LOTS.filter((l) => l.status === "active");
      form = `
        <div class="rt-sub">
          <h4>➕ ขอเบิกงวดใหม่ (เบิกได้อีก ${money(d.totals.available)} บาท)</h4>
          <div class="form-grid">
            <div class="field"><label>จำนวน (บาท)</label><input type="number" min="1" step="0.01" max="${d.totals.available}" data-dr="amount" data-k="${k}"></div>
            <div class="field full"><label>รายละเอียด (รับซื้อจากใคร ปริมาณ ราคา)</label><input type="text" maxlength="1000" data-dr="note" data-k="${k}"></div>
            <div class="field full"><label>ล็อตที่รับซื้อแล้ว (หลักฐาน)</label><div style="display:flex; flex-wrap:wrap; gap:4px 14px; font-size:13px;">${lots.length ? lots.map((l) => `<label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" data-dr-lot="${esc(l.lot_id)}" data-k="${k}" style="width:auto;"> ${esc(l.lot_no)} · ${esc(FORM_TH[l.product_form])} ${num(l.on_hand)} ตัน</label>`).join("") : '<span class="muted">ยังไม่มีล็อต</span>'}</div></div>
            ${fileInput("data-dr", "files", id, "ใบรับซื้อ / ภาพ / เอกสารประกอบ", "application/pdf,image/*")}
          </div>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-dr-save="${k}">ส่งคำขอเบิก</button></div>
        </div>`;
    }
    let lenderForm = "";
    if (lenderView && d.status === "submitted") {
      lenderForm = `
        <div class="rt-sub">
          <h4>พิจารณาคำขอ</h4>
          <div class="form-grid">
            <div class="field"><label>วงเงินอนุมัติ (บาท) ไม่เกิน ${money(d.po_value)}</label><input type="number" min="1" step="0.01" max="${Number(d.po_value)}" value="${Number(d.requested_amount)}" data-ap="amount" data-k="${k}"></div>
            <div class="field"><label>ครบกำหนดชำระ</label><input type="date" min="${todayStr()}" value="${plusDays(90)}" data-ap="due" data-k="${k}"></div>
            <div class="field full"><label>บัญชีรับชำระ (ผู้ซื้อจ่ายค่าข้าวเข้าบัญชีนี้)</label><input type="text" maxlength="300" placeholder="ธนาคาร สาขา เลขบัญชี ชื่อบัญชี" data-ap="account" data-k="${k}"></div>
            <div class="field full"><label>เงื่อนไข (ดอกเบี้ย ค่าธรรมเนียม หลักประกัน — ตามนโยบายของท่าน)</label><input type="text" maxlength="2000" data-ap="terms" data-k="${k}"></div>
            <div class="field full"><label>หมายเหตุ / เหตุผล (จำเป็นถ้าไม่อนุมัติ)</label><input type="text" maxlength="1000" data-ap="note" data-k="${k}"></div>
          </div>
          <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-ap-ok="${k}">อนุมัติ</button>
            <button type="button" class="btn btn-decline btn-sm" data-ap-no="${k}">ไม่อนุมัติ</button></div>
        </div>`;
    }
    if (lenderView && d.status === "approved" && d.totals.outstanding > 0) {
      lenderForm = `
        <div class="rt-sub">
          <h4>บันทึกการชำระคืนที่ผู้ขายจ่ายเอง (คงค้าง ${money(d.totals.outstanding)} บาท)</h4>
          <div class="form-grid">
            <div class="field"><label>จำนวน (บาท)</label><input type="number" min="0.01" step="0.01" max="${d.totals.outstanding}" data-rp="amount" data-k="${k}"></div>
            <div class="field"><label>วันที่ได้รับ</label><input type="date" max="${todayStr()}" value="${todayStr()}" data-rp="on" data-k="${k}"></div>
            <div class="field"><label>อ้างอิง</label><input type="text" maxlength="200" data-rp="ref" data-k="${k}"></div>
            <div class="field"><label>แหล่งเงิน</label><select data-rp="source" data-k="${k}"><option value="supplier">ผู้ขายชำระเอง</option><option value="other">อื่น ๆ</option></select></div>
          </div>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-rp-save="${k}">บันทึกการชำระคืน</button></div>
        </div>`;
    }
    if (lenderView && d.status === "approved" && d.totals.outstanding <= 0 && d.totals.disbursed > 0 && !d.totals.pending) {
      lenderForm = `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-fin-close="${k}">ปิดสินเชื่อ (ชำระคืนครบแล้ว)</button></div>`;
    }
    box.innerHTML = `
      <div style="border-top:1px dashed var(--gray-300); margin-top:8px; padding-top:8px;">
        ${d.supply_plan ? `<div class="detail-line muted">แผนจัดหา: ${esc(d.supply_plan)}</div>` : ""}
        ${d.status === "submitted" ? lenderForm : ""}
        <div class="detail-line" style="font-weight:600; margin-top:6px;">งวดการเบิก</div>
        ${disbTable(d.disbursements, lenderView)}
        ${form}
        ${d.status !== "submitted" ? lenderForm : ""}
        ${repayTable(d)}
        ${d.invoices.length ? `<div class="detail-line" style="font-weight:600; margin-top:6px;">ใบแจ้งหนี้ค่าข้าวที่จ่ายเข้าบัญชีผู้ให้กู้</div>${table(["เลขที่", "ตัน", "ยอดสุทธิ", "ครบกำหนด", "สถานะ"], d.invoices.map((i) => [esc(i.invoice_no), num(i.quantity), money(i.net_amount), dOnly(i.due_date), badge(ISTATE, i.status)]))}` : ""}
      </div>`;
  } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("finForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const r = await run(e.submitter, () => API.post("/ricetrade/finance/applications", {
    allocation_id: v("fnAlloc"), lender_org_id: v("fnLender"), requested_amount: Number(v("fnAmount")), purpose: v("fnPurpose"), supply_plan: v("fnPlan"),
  }), (x) => `ยื่นคำขอ ${x.app_no} แล้ว — รอผู้ให้กู้พิจารณา`, loadFinance);
  if (r) document.getElementById("finForm").reset();
  if (e.submitter) e.submitter.disabled = false;
});
document.getElementById("finList").addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-fin-open]"))) {
    const box = document.querySelector(`[data-fin-box="${CSS.escape(b.dataset.finOpen)}"]`);
    if (box.innerHTML) { box.innerHTML = ""; return; }
    await renderFinDetail(b.dataset.finOpen, false);
  } else if ((b = e.target.closest("[data-fin-cancel]"))) {
    if (!confirm("ถอนคำขอสินเชื่อนี้?")) return;
    await run(b, () => API.post(`/ricetrade/finance/applications/${b.dataset.finCancel}/cancel`, {}), "ถอนคำขอแล้ว", loadFinance);
  } else if ((b = e.target.closest("[data-dr-save]"))) {
    const id = b.dataset.drSave;
    await run(b, async () => API.post(`/ricetrade/finance/applications/${id}/disbursements`, {
      amount: Number(fv("data-dr", "amount", id)), note: fv("data-dr", "note", id),
      lot_ids: Array.from(document.querySelectorAll(`[data-dr-lot][data-k="${CSS.escape(id)}"]`)).filter((c) => c.checked).map((c) => c.dataset.drLot),
      file_ids: await uploadFiles(fel("data-dr", "files", id), "rice_disbursement_evidence"),
    }), "ส่งคำขอเบิกแล้ว — รอผู้ให้กู้โอนและบันทึก", () => renderFinDetail(id, false));
  }
});

// ---------------------------------------------------------------- ผู้ให้กู้
async function loadLending() {
  const el = document.getElementById("lendList");
  try {
    const apps = (await API.get("/ricetrade/finance/applications")).as_lender;
    el.innerHTML = apps.length ? apps.map((f) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(f.app_no)} — ${esc(f.supplier_name)}</span>${badge(FSTATE, f.status)}</div>
        ${poLine(f)}
        <div class="detail-line">ขอ <strong>${money(f.requested_amount)} บาท</strong> · ${esc(f.purpose)} · ยื่นเมื่อ ${dt(f.created_at)}</div>
        ${f.status === "approved" || f.status === "closed" ? `${totalsLine(f.totals)}<div class="detail-line muted">ครบกำหนด ${dOnly(f.repayment_due)}${f.totals && f.totals.pending ? ` · <span style="color:#b54708;">มีงวดรอโอน ${money(f.totals.pending)} บาท</span>` : ""}</div>` : ""}
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-lend-open="${esc(f.app_id)}">รายละเอียด / ดำเนินการ</button></div>
        <div data-lend-box="${esc(f.app_id)}"></div>
      </div>`).join("") : '<div class="empty-state">ยังไม่มีคำขอสินเชื่อที่ยื่นถึงท่าน</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("lendList").addEventListener("click", async (e) => {
  let b;
  const reload = async (id) => { await loadLending(); await renderFinDetail(id, true); };
  if ((b = e.target.closest("[data-lend-open]"))) {
    const box = document.querySelector(`[data-lend-box="${CSS.escape(b.dataset.lendOpen)}"]`);
    if (box.innerHTML) { box.innerHTML = ""; return; }
    await renderFinDetail(b.dataset.lendOpen, true);
  } else if ((b = e.target.closest("[data-ap-ok]")) || (b = e.target.closest("[data-ap-no]"))) {
    const id = b.dataset.apOk || b.dataset.apNo;
    const ok = !!b.dataset.apOk;
    if (ok && !confirm("อนุมัติวงเงินนี้? ใบแจ้งหนี้ค่าข้าวของใบสั่งซื้อนี้จะให้ผู้ซื้อจ่ายเข้าบัญชีรับชำระที่ท่านระบุ")) return;
    await run(b, () => API.post(`/ricetrade/finance/applications/${id}/decision`, ok ? {
      approve: true, approved_amount: Number(fv("data-ap", "amount", id)), repayment_due: fv("data-ap", "due", id), repayment_account: fv("data-ap", "account", id),
      terms: fv("data-ap", "terms", id), note: fv("data-ap", "note", id),
    } : { approve: false, note: fv("data-ap", "note", id) }), ok ? "อนุมัติแล้ว" : "บันทึกว่าไม่อนุมัติแล้ว", () => reload(id));
  } else if ((b = e.target.closest("[data-db-ok]")) || (b = e.target.closest("[data-db-no]"))) {
    const id = b.dataset.dbOk || b.dataset.dbNo;
    const ok = !!b.dataset.dbOk;
    const appId = b.closest("[data-lend-box]").dataset.lendBox;
    await run(b, () => API.post(`/ricetrade/finance/disbursements/${id}/decision`, ok
      ? { disburse: true, paid_to: fv("data-db", "paid_to", id), transfer_ref: fv("data-db", "ref", id), disbursed_on: fv("data-db", "on", id), note: fv("data-db", "note", id) }
      : { disburse: false, note: fv("data-db", "note", id) }), ok ? "บันทึกการโอนแล้ว" : "บันทึกว่าไม่อนุมัติงวดนี้แล้ว", () => reload(appId));
  } else if ((b = e.target.closest("[data-rp-save]"))) {
    const id = b.dataset.rpSave;
    await run(b, () => API.post(`/ricetrade/finance/applications/${id}/repayments`, {
      amount: Number(fv("data-rp", "amount", id)), paid_on: fv("data-rp", "on", id), ref: fv("data-rp", "ref", id), source: fv("data-rp", "source", id),
    }), (r) => `บันทึกการชำระคืนแล้ว — คงค้าง ${money(r.outstanding)} บาท`, () => reload(id));
  } else if ((b = e.target.closest("[data-fin-close]"))) {
    const id = b.dataset.finClose;
    if (!confirm("ปิดสินเชื่อนี้? ใบแจ้งหนี้ค่าข้าวใบถัดไปจะให้ผู้ซื้อจ่ายผู้ขายตามปกติ")) return;
    await run(b, () => API.post(`/ricetrade/finance/applications/${id}/close`, {}), "ปิดสินเชื่อแล้ว", () => reload(id));
  }
});

// ---------------------------------------------------------------- ใบแจ้งหนี้ / ชำระเงิน
async function loadBilling() {
  const sumEl = document.getElementById("billSummary");
  const issueEl = document.getElementById("billIssueBox");
  const el = document.getElementById("billLists");
  try {
    const canIssue = ME.roles.supplier || ME.roles.carrier;
    const [inv, billable] = await Promise.all([API.get("/ricetrade/invoices"), canIssue ? API.get("/ricetrade/invoices/billable") : Promise.resolve([])]);
    const open = billable.filter((x) => Number(x.uninvoiced_qty) > 0 || x.trips_waiting_delivery > 0);
    issueEl.innerHTML = canIssue ? `
      <div class="detail-line" style="font-weight:700; margin-top:6px;">➕ ออกใบแจ้งหนี้ (เที่ยวที่ผู้ซื้อยืนยันรับแล้ว${ME.roles.carrier ? " · ค่าขนส่งราคาส่งถึง: เที่ยวที่ถึงปลายทางแล้ว" : ""})</div>
      ${open.length ? open.map((x) => {
        const k = `${x.allocation_id}:${x.kind}`;
        const gross = Number(x.uninvoiced_qty) * Number(x.unit_price);
        return `
        <div class="rt-sub">
          <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>${KIND_TH[x.kind]} · ${esc(x.po_number || x.round_no)}${x.order_no ? ` · ${esc(x.order_no)}` : ""} · ${esc(x.product_description)}</strong><span class="rt-chip">${x.kind === "rice" ? `ผู้ซื้อ ${esc(x.payer_name)}` : (x.basis === "trips" ? `ราคาส่งถึง · ผู้ขาย ${esc(x.payer_name)} เป็นผู้จ่าย` : `ต้นทาง ${esc(x.supplier_name)} จ.${esc(x.origin_province)} → ${esc(x.payer_name)}`)}</span></div>
          <div class="detail-line">ยังไม่ออกใบแจ้งหนี้ <strong>${num(x.uninvoiced_qty)} ตัน</strong> × ${money(x.unit_price)} = <strong>${money(gross)} บาท</strong> ${x.basis === "trips" ? `(เที่ยวที่ถึงปลายทางแล้ว ${num(x.confirmed_qty)} ตัน — ไม่ขึ้นกับผลตรวจรับของผู้ซื้อ)` : `(ผู้ซื้อรับแล้วทั้งหมด ${num(x.confirmed_qty)} ตัน)`}</div>
          ${Number(x.uninvoiced_detention) ? `<div class="detail-line">⏱️ ค่ารอลงสินค้า <strong>${money(x.uninvoiced_detention)} บาท</strong> (${num(x.uninvoiced_detention_minutes, 0)} นาทีที่เกินเวลาฟรี) — ระบบบวกให้อัตโนมัติ</div>` : ""}
          ${x.trips_waiting_delivery ? `<div class="detail-line muted">อีก ${num(x.trips_waiting_delivery, 0)} เที่ยวถึงปลายทางแล้วแต่ผู้ขายยังไม่บันทึกการส่งมอบอ้างเที่ยวรถ — ออกใบได้เมื่อบันทึกแล้ว</div>` : ""}
          ${Number(x.uninvoiced_quality_deduction) ? `<div class="detail-line">หักคุณภาพ (รับแบบมีเงื่อนไขที่ท่านยอมรับแล้ว) <strong>${money(x.uninvoiced_quality_deduction)} บาท</strong> — ระบบหักให้อัตโนมัติ ช่องด้านล่างใช้สำหรับส่วนหักอื่นเท่านั้น</div>` : ""}
          ${x.pay_to_lender ? `<div class="detail-line" style="color:#b54708;">มีสินเชื่อรับซื้อที่อนุมัติแล้ว — ผู้ซื้อต้องจ่ายเข้าบัญชีของผู้ให้กู้: ${esc(x.pay_to_lender.repayment_account)}</div>` : ""}
          ${Number(x.uninvoiced_qty) > 0 ? `<div class="form-grid">
            <div class="field"><label>ครบกำหนดชำระ</label><input type="date" min="${todayStr()}" value="${plusDays(x.kind === "rice" ? 15 : 7)}" data-iv="due" data-k="${esc(k)}"></div>
            ${x.pay_to_lender ? "" : `<div class="field full"><label>บัญชีรับเงิน (ธนาคาร เลขบัญชี ชื่อบัญชี)</label><input type="text" maxlength="300" data-iv="account" data-k="${esc(k)}"></div>`}
            <div class="field"><label>ส่วนหักอื่น (บาท) ถ้ามี</label><input type="number" min="0" step="0.01" value="0" data-iv="deduction" data-k="${esc(k)}"></div>
            <div class="field"><label>เหตุผลที่หัก</label><input type="text" maxlength="500" placeholder="เช่น คุณภาพไม่ตรงสเปก / ส่งช้า" data-iv="dnote" data-k="${esc(k)}"></div>
            <div class="field full"><label>หมายเหตุ</label><input type="text" maxlength="500" data-iv="note" data-k="${esc(k)}"></div>
          </div>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-iv-save="${esc(k)}">ออกใบแจ้งหนี้${KIND_TH[x.kind]}</button></div>` : ""}
        </div>`;
      }).join("") : '<div class="empty-state">ยังไม่มีเที่ยวที่ผู้ซื้อยืนยันรับและรอออกใบแจ้งหนี้</div>'}` : "";
    const group = (title, list, opts) => `
      <div class="section-title" style="margin-top:20px;">${title}</div>
      ${list.length ? list.map((i) => invoiceCard(i, opts)).join("") : '<div class="empty-state">ไม่มีรายการ</div>'}`;
    let html = "";
    if (inv.payable.length || ME.roles.exporter) {
      html += group("💸 ค่าสินค้าที่ต้องจ่าย (จ่ายผู้ขาย หรือบัญชีผู้ให้กู้ตามที่ระบุ)", inv.payable.filter((i) => i.kind === "rice"), { payer: true });
      html += group("🚚 ค่าขนส่งที่ต้องจ่าย (จ่ายผู้ขนส่ง — แยกบัญชีจากค่าสินค้า)", inv.payable.filter((i) => i.kind === "freight"), { payer: true });
    }
    if (canIssue) html += group("📤 ใบแจ้งหนี้ที่ท่านออก", inv.issued, { issuer: true });
    if (ME.roles.lender) html += group("🏦 ค่าสินค้าที่ผู้ซื้อจ่ายเข้าบัญชีของท่าน (ยืนยันรับเงิน → หักชำระหนี้อัตโนมัติ)", inv.lender, { lender: true });
    el.innerHTML = html;
    const pay = (l, kind) => l.filter((i) => i.status === "issued" && (!kind || i.kind === kind)).reduce((s, i) => s + Number(i.net_amount) - Number(i.received), 0);
    sumEl.innerHTML = `<div class="summary-grid" style="margin-bottom:10px;">
      ${inv.payable.length ? tile("ค่าสินค้าค้างจ่าย", `${money(pay(inv.payable, "rice"))}`, "บาท") + tile("ค่าขนส่งค้างจ่าย", `${money(pay(inv.payable, "freight"))}`, "บาท") : ""}
      ${inv.issued.length ? tile("รอรับเงินจากใบแจ้งหนี้ที่ออก", `${money(pay(inv.issued))}`, `เกินกำหนด ${inv.issued.filter((i) => i.overdue).length} ใบ`) : ""}
      ${inv.lender.length ? tile("รอยืนยันรับเงิน (บัญชีผู้ให้กู้)", `${inv.lender.reduce((s, i) => s + i.payments.filter((p) => p.status === "recorded").length, 0)}`, "รายการ") : ""}
    </div>`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function invoiceCard(i, opts) {
  const me = ME.org.org_id;
  const k = esc(i.invoice_id);
  const pays = i.payments.map((p) => `
    <div class="detail-line" style="padding-left:10px;">💳 ${dOnly(p.paid_on)} · ${money(p.amount)} บาท · ${esc(METHOD_TH[p.method] || p.method)} อ้างอิง ${esc(p.ref)} · ${badge(PSTATE, p.status)}
      ${Number(p.applied_to_loan) ? ` · หักชำระหนี้ ${money(p.applied_to_loan)}` : ""}${Number(p.surplus_to_supplier) ? ` · ส่วนเกินคืนผู้ขาย ${money(p.surplus_to_supplier)}${p.surplus_returned_at ? ` (คืนแล้ว อ้างอิง ${esc(p.surplus_ref)})` : ' <span style="color:#b54708;">(ยังไม่คืน)</span>'}` : ""}
      ${p.ack_note ? ` · ${esc(p.ack_note)}` : ""}</div>
    ${p.files && p.files.length ? `<div style="padding-left:10px;">${filesHtml(p.files)}</div>` : ""}
    ${p.status === "recorded" && p.payee_org_id === me ? `<div class="action-row" style="padding-left:10px;">
        <input type="text" maxlength="500" placeholder="หมายเหตุ (จำเป็นถ้ายังไม่ได้รับ)" data-ack="note" data-k="${esc(p.payment_id)}" style="max-width:260px;">
        <button type="button" class="btn btn-approve btn-sm" data-ack-ok="${esc(p.payment_id)}">ได้รับเงินแล้ว</button>
        <button type="button" class="btn btn-decline btn-sm" data-ack-no="${esc(p.payment_id)}">ยังไม่ได้รับ</button></div>` : ""}
    ${opts.lender && p.status === "received" && Number(p.surplus_to_supplier) > 0 && !p.surplus_returned_at ? `<div class="action-row" style="padding-left:10px;">
        <input type="text" maxlength="200" placeholder="เลขอ้างอิงการโอนคืนผู้ขาย" data-sr="ref" data-k="${esc(p.payment_id)}" style="max-width:260px;">
        <button type="button" class="btn btn-primary btn-sm" data-sr-save="${esc(p.payment_id)}">บันทึกว่าคืนส่วนเกินแล้ว</button></div>` : ""}`).join("");
  const payForm = opts.payer && i.status === "issued" && i.remaining > 0 ? `
    <div class="rt-sub">
      <h4>บันทึกการจ่าย (คงเหลือ ${money(i.remaining)} บาท) — โอนเข้า: ${esc(i.pay_to_account)}</h4>
      <div class="form-grid">
        <div class="field"><label>จำนวน (บาท)</label><input type="number" min="0.01" step="0.01" max="${i.remaining}" value="${i.remaining}" data-py="amount" data-k="${k}"></div>
        <div class="field"><label>วันที่จ่าย</label><input type="date" max="${todayStr()}" value="${todayStr()}" data-py="on" data-k="${k}"></div>
        <div class="field"><label>วิธีชำระ</label><select data-py="method" data-k="${k}"><option value="transfer">โอนเงิน</option><option value="cheque">เช็ค</option><option value="other">อื่น ๆ</option></select></div>
        <div class="field"><label>เลขอ้างอิง</label><input type="text" maxlength="200" data-py="ref" data-k="${k}"></div>
        ${fileInput("data-py", "files", i.invoice_id, "สลิป / หลักฐานการโอน", "application/pdf,image/*")}
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-py-save="${k}">บันทึกการจ่าย</button></div>
    </div>` : "";
  return `
    <div class="item-card" style="grid-column:1/-1; margin-bottom:10px;">
      <div class="row"><span class="title">${esc(i.invoice_no)} · ${KIND_TH[i.kind]}</span><span>${badge(ISTATE, i.status)}${i.overdue ? ' <span class="badge status-declined">เกินกำหนด</span>' : ""}</span></div>
      <div class="detail-line">${esc(i.po_number || i.round_no)} · ${esc(i.product_description)} · ผู้ออก ${esc(i.issuer_name)} → ผู้จ่าย ${esc(i.payer_name)}${i.kind === "freight" ? ` · ต้นทาง ${esc(i.supplier_name)}` : ""}</div>
      ${i.transport_order_no ? `<div class="detail-line muted">🚛 คำสั่งขนส่ง ${esc(i.transport_order_no)}</div>` : ""}
      <div class="detail-line">${num(i.quantity)} ตัน × ${money(i.unit_price)} = ${money(i.gross_amount)}${Number(i.surcharge_amount) ? ` + ค่ารอลงสินค้า ${money(i.surcharge_amount)}` : ""}${Number(i.deduction_amount) ? ` − หัก ${money(i.deduction_amount)}${Number(i.quality_deduction_amount) ? ` (คุณภาพ ${money(i.quality_deduction_amount)})` : ""} (${esc(i.deduction_note)})` : ""} = <strong>${money(i.net_amount)} บาท</strong> · ครบกำหนด ${dOnly(i.due_date)}</div>
      <div class="detail-line muted">จ่ายเข้า: ${esc(i.pay_to_account)}${i.lender_name ? ` (บัญชีรับชำระของผู้ให้กู้ ${esc(i.lender_name)})` : ""} · ยืนยันรับแล้ว ${money(i.received)}${i.pending ? ` · รอยืนยัน ${money(i.pending)}` : ""}</div>
      ${i.surcharge_note ? `<div class="detail-line muted">${esc(i.surcharge_note)}</div>` : ""}
      ${i.cancel_reason ? `<div class="detail-line muted">ยกเลิก: ${esc(i.cancel_reason)}</div>` : ""}
      ${pays}
      ${payForm}
      ${opts.issuer && i.status === "issued" && !i.payments.some((p) => p.status !== "not_received") ? `<div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-iv-cancel="${k}">ยกเลิกใบแจ้งหนี้</button></div>` : ""}
    </div>`;
}
document.getElementById("billIssueBox").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-iv-save]");
  if (!b) return;
  const k = b.dataset.ivSave;
  const [allocationId, kind] = k.split(":");
  await run(b, () => API.post("/ricetrade/invoices", {
    allocation_id: allocationId, kind, due_date: fv("data-iv", "due", k), pay_to_account: fv("data-iv", "account", k) || undefined,
    deduction_amount: Number(fv("data-iv", "deduction", k) || 0), deduction_note: fv("data-iv", "dnote", k), note: fv("data-iv", "note", k),
  }), (x) => `ออกใบแจ้งหนี้ ${x.invoice_no} แล้ว ${money(x.net_amount)} บาท`, loadBilling);
});
document.getElementById("billLists").addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-py-save]"))) {
    const id = b.dataset.pySave;
    await run(b, async () => API.post(`/ricetrade/invoices/${id}/payments`, {
      amount: Number(fv("data-py", "amount", id)), paid_on: fv("data-py", "on", id), method: fv("data-py", "method", id), ref: fv("data-py", "ref", id),
      file_ids: await uploadFiles(fel("data-py", "files", id), "rice_payment_slip"),
    }), "บันทึกการจ่ายแล้ว — รอผู้รับเงินยืนยัน", loadBilling);
  } else if ((b = e.target.closest("[data-ack-ok]")) || (b = e.target.closest("[data-ack-no]"))) {
    const id = b.dataset.ackOk || b.dataset.ackNo;
    const ok = !!b.dataset.ackOk;
    await run(b, () => API.post(`/ricetrade/payments/${id}/acknowledge`, { received: ok, note: fv("data-ack", "note", id) }),
      (r) => (ok ? `ยืนยันรับเงินแล้ว${r.applied_to_loan ? ` · หักชำระหนี้ ${money(r.applied_to_loan)} บาท` : ""}${r.surplus_to_supplier ? ` · ส่วนเกินคืนผู้ขาย ${money(r.surplus_to_supplier)} บาท` : ""}` : "แจ้งผู้จ่ายว่ายังไม่ได้รับเงินแล้ว"), loadBilling);
  } else if ((b = e.target.closest("[data-sr-save]"))) {
    const id = b.dataset.srSave;
    await run(b, () => API.post(`/ricetrade/payments/${id}/surplus-returned`, { ref: fv("data-sr", "ref", id) }), "บันทึกการคืนส่วนเกินแล้ว", loadBilling);
  } else if ((b = e.target.closest("[data-iv-cancel]"))) {
    const reason = prompt("เหตุผลที่ยกเลิกใบแจ้งหนี้ (เที่ยวในใบนี้จะกลับไปออกใบใหม่ได้)");
    if (!reason || !reason.trim()) return;
    await run(b, () => API.post(`/ricetrade/invoices/${b.dataset.ivCancel}/cancel`, { reason }), "ยกเลิกใบแจ้งหนี้แล้ว", loadBilling);
  }
});

// ---------------------------------------------------------------- ภาพรวมตามบทบาท
async function loadRoleSummary() {
  const box = document.getElementById("roleSummary");
  if (!box) return;
  try {
    const s = await API.get("/ricetrade/summary");
    let html = "";
    if (s.supplier) {
      const x = s.supplier;
      html += `<div class="detail-line" style="font-weight:700; margin-top:10px;">ผู้ขาย (โรงสี / สหกรณ์ / ผู้รวบรวม)</div><div class="summary-grid">
        ${tile("สต็อกข้าวเปลือก / ข้าวสาร", `${num(x.stock.paddy_on_hand)} / ${num(x.stock.milled_on_hand)}`, `ตัน · ขายได้ ${num(x.stock.free_stock)} · จอง ${num(x.stock.reserved)}`)}
        ${tile("ใบสั่งซื้อที่ได้รับ", `${num(x.orders.ordered)} ตัน`, `ส่งแล้ว ${num(x.orders.delivered)} · ต้องส่งอีก ${num(x.orders.ordered - x.orders.delivered)} ตัน`)}
        ${tile("วงเงินรับซื้อ", money(x.finance.approved), `เบิกแล้ว ${money(x.finance.disbursed)} · คงค้าง ${money(x.finance.outstanding)}${x.finance.submitted ? ` · รอพิจารณา ${x.finance.submitted}` : ""}`)}
        ${tile("ค่าสินค้ารอรับ", money(x.receivable.outstanding), `บาท · เกินกำหนด ${x.receivable.overdue} ใบ`)}
      </div>`;
    }
    if (s.buyer) {
      const x = s.buyer;
      html += `<div class="detail-line" style="font-weight:700; margin-top:10px;">ผู้ซื้อ</div><div class="summary-grid">
        ${tile("สัญญาซื้อ (ผู้ขายยืนยัน)", `${num(x.contracts.contracted)} ตัน`, `รับแล้ว ${num(x.contracts.received)} · ค้างส่ง ${num(x.contracts.contracted - x.contracts.received)} ตัน`)}
        ${tile("ต้นทุนถึงจุดรับเฉลี่ย", money(x.contracts.avg_landed), "บาท/ตัน")}
        ${tile("ความต้องการที่ยังเปิด", `${num(x.demand_open.open_qty)} ตัน`, "")}
        ${tile("ค้างจ่าย ค่าสินค้า / ค่าขนส่ง", `${money(x.payable.rice)}`, `ค่าขนส่ง ${money(x.payable.freight)} · เกินกำหนด ${x.payable.overdue} ใบ`)}
      </div>`;
    }
    if (s.lender) {
      const x = s.lender;
      html += `<div class="detail-line" style="font-weight:700; margin-top:10px;">ผู้ให้กู้</div><div class="summary-grid">
        ${tile("คำขอรอพิจารณา", x.submitted, "คำขอ")}
        ${tile("วงเงินอนุมัติ", money(x.approved), `เบิกจริง ${money(x.disbursed)}${x.pending_disbursement ? ` · รอโอน ${money(x.pending_disbursement)}` : ""}`)}
        ${tile("ชำระคืนแล้ว", money(x.repaid), "บาท")}
        ${tile("ยอดคงค้าง", money(x.outstanding), `รอยืนยันรับเงิน ${x.payments_to_confirm} รายการ`)}
      </div>`;
    }
    if (s.carrier) {
      html += `<div class="detail-line" style="font-weight:700; margin-top:10px;">ผู้ขนส่ง</div><div class="summary-grid">
        ${tile("ค่าขนส่งรอรับ", money(s.carrier.receivable), `${s.carrier.open_invoices} ใบแจ้งหนี้`)}</div>`;
    }
    box.innerHTML = html;
  } catch (err) { box.innerHTML = ""; }
}
