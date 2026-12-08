// ระบบจัดซื้อ P3 (grant_framework_agreement_p3.sql) — สัญญาระยะยาว + สั่งซื้อเป็นงวด (ทุกสินค้า)
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js / rice-commodity.js / rice-feed.js / rice-compliance.js (API, ME, POINTS, COMMODITIES,
// loadCommodities, comById, unitOptions, esc, num, money, dOnly, dt, toast, run, errText, table, badge, qualityRows, qualityReqText,
// ensureCompliance, COMPLIANCE, showPage) ตอนถูกเรียกเท่านั้น

const FA_ERR = {
  framework_not_found: "ไม่พบสัญญา", supplier_required: "เลือกผู้ขาย", invalid_supplier: "เลือกผู้ขายที่ไม่ใช่องค์กรของท่าน",
  invalid_validity: "ช่วงสัญญาไม่ถูกต้อง (เริ่มวันนี้หรือหลังจากนี้ · ไม่เกิน 3 ปี)", invalid_lead_days: "แจ้งล่วงหน้า 0–60 วัน",
  invalid_confirm_hours: "เวลาให้ผู้ขายยืนยันงวด 1–168 ชั่วโมง", invalid_max_qty: "กรอกเพดานปริมาณตลอดสัญญา", invalid_min_qty: "ปริมาณขั้นต่ำต้องไม่เกินเพดาน",
  invalid_call_off_min_qty: "ขั้นต่ำต่องวดต้องไม่เกินเพดาน", invalid_title: "ชื่อสัญญายาวเกินไป",
  framework_not_proposed: "สัญญานี้ไม่ได้รอการตอบแล้ว", framework_not_active: "สัญญานี้ไม่ได้อยู่ในสถานะใช้งาน", framework_expired: "สัญญาหมดอายุแล้ว",
  invalid_origin_address: "กรอกที่อยู่ต้นทาง (จุดขึ้นรถ)", invalid_origin_province: "กรอกจังหวัดต้นทาง", invalid_effective_from: "วันเริ่มใช้ราคาต้องไม่ก่อนวันนี้และไม่เกินวันสิ้นสุดสัญญา",
  price_change_pending: "มีข้อเสนอปรับราคาที่รอตอบอยู่แล้ว", cannot_respond_own_proposal: "ตอบข้อเสนอของตนเองไม่ได้", price_not_found: "ไม่พบข้อเสนอราคา",
  call_off_too_soon: (e) => `ต้องแจ้งล่วงหน้า — ส่งได้เร็วสุด ${dOnly(e.earliest)}`, call_off_after_validity: (e) => `วันส่งต้องไม่เกินวันสิ้นสุดสัญญา ${dOnly(e.valid_to)}`,
  below_call_off_min: (e) => `ต่ำกว่าขั้นต่ำต่องวด ${num(e.min_tons)} ตัน`, exceeds_framework: (e) => `เกินเพดานสัญญา — สั่งได้อีก ${num(e.remaining_tons)} ตัน`,
  buyer_only: "เฉพาะผู้ซื้อของสัญญา", supplier_only: "เฉพาะผู้ขายของสัญญา",
};
const FA_STATUS = {
  proposed: ["รอผู้ขายตอบ", "status-pending"], active: ["ใช้งาน", "status-approved"], declined: ["ผู้ขายปฏิเสธ", "status-declined"],
  terminated: ["ยุติแล้ว", "status-declined"], withdrawn: ["ถอนแล้ว", "status-declined"],
};
const PRICE_ST = { proposed: "รอตอบ", accepted: "ใช้", rejected: "ไม่รับ", cancelled: "ยกเลิก" };
const faEl = (n, k) => document.querySelector(`[data-fa="${n}"][data-k="${CSS.escape(k)}"]`);
let FA_LIST = [];
let FA_FROM = null; // ทำสัญญาต่อจากรายการซื้อ { allocation_id, label }

// ---------------------------------------------------------------- ฟอร์มเสนอสัญญา (ผู้ซื้อ)
async function initFaForm() {
  const box = document.getElementById("faFormBox");
  if (!box) return;
  if (!ME.roles.exporter) { box.hidden = true; return; }
  box.hidden = false;
  await loadCommodities();
  const sel = document.getElementById("faCommodity");
  if (!sel.options.length) {
    sel.innerHTML = COMMODITIES.map((c) => `<option value="${esc(c.commodity_id)}">${esc(c.name_th)}${DOMAIN_SUFFIX[c.domain] || ""}</option>`).join("");
    sel.addEventListener("change", faCommodityChanged);
  }
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  if (!document.getElementById("faFrom").value) document.getElementById("faFrom").value = today;
  faCommodityChanged();
}
async function faCommodityChanged() {
  const com = comById(document.getElementById("faCommodity").value);
  document.getElementById("faUnit").innerHTML = unitOptions(com, "ton");
  document.getElementById("faQuality").innerHTML = com && com.domain !== "rice" ? qualityRows("fa", com) : "";
  const sup = document.getElementById("faSupplier");
  sup.innerHTML = '<option value="">กำลังโหลด…</option>';
  try {
    const list = await API.get(`/ricetrade/suppliers?commodity_id=${encodeURIComponent(com ? com.commodity_id : "")}`);
    sup.innerHTML = '<option value="">— เลือกผู้ขาย —</option>' + list.map((x) => `<option value="${esc(x.org_id)}">${esc(x.org_name)}${Number(x.listed_tons) ? ` · ประกาศ ${num(x.listed_tons, 0)} ตัน` : ""}</option>`).join("");
  } catch (err) { sup.innerHTML = `<option value="">${esc(errText(err))}</option>`; }
}
function faFromMode(on) {
  ["faCommodity", "faSupplier"].forEach((id) => {
    const el = document.getElementById(id);
    el.disabled = !!on;
    el.closest(".field").hidden = !!on;
  });
  document.getElementById("faQuality").hidden = !!on; // ใช้ข้อกำหนดคุณภาพของรายการซื้อเดิม
  const n = document.getElementById("faFromNote");
  n.hidden = !on;
  n.innerHTML = on ? `📎 ต่อจากรายการซื้อ ${esc(FA_FROM.label)} — ใช้ผู้ขาย สินค้า ราคา ข้อกำหนดคุณภาพ และต้นทาง ของรายการนั้น (แก้ราคาได้) <button type="button" class="btn btn-ghost btn-sm" id="faFromClear">ไม่ใช้</button>` : "";
}
function readFaQuality() {
  const q = (name, key) => document.querySelector(`[data-qr="${name}"][data-key="${CSS.escape(key)}"][data-k="fa"]`);
  const n = (el) => (el && el.value.trim() !== "" ? Number(el.value) : null);
  const uses = Array.from(document.querySelectorAll('[data-qr="use"][data-k="fa"]'));
  if (!uses.length) return undefined;
  return uses.filter((c) => c.checked).map((c) => ({
    key: c.dataset.key, min: n(q("min", c.dataset.key)), max: n(q("max", c.dataset.key)), target: n(q("target", c.dataset.key)), required: q("req", c.dataset.key).checked,
    deduct_percent: n(q("ded", c.dataset.key)), reject_deviation: n(q("rej", c.dataset.key)),
  }));
}
document.getElementById("faForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const num0 = (id) => (v(id) === "" ? null : Number(v(id)));
  const body = {
    title: v("faTitle") || undefined, grade: v("faGrade") || undefined, price_basis: v("faBasis"), unit_code: v("faUnit"),
    max_qty: num0("faMax"), min_qty: num0("faMin"), call_off_min_qty: num0("faCallMin"), valid_from: v("faFrom"), valid_to: v("faTo"),
    lead_days: num0("faLead") ?? 0, confirm_hours: num0("faConfirm") ?? 24, payment_terms: v("faPay") || undefined, packaging: v("faPack") || undefined,
    notes: v("faNotes") || undefined, unit_price: num0("faPrice") ?? undefined,
  };
  if (FA_FROM) body.from_allocation_id = FA_FROM.allocation_id;
  else Object.assign(body, { supplier_org_id: v("faSupplier"), commodity_id: v("faCommodity"), quality_requirements: readFaQuality() });
  const r = await run(e.submitter, () => API.post("/ricetrade/frameworks", body), (x) => `เสนอสัญญา ${x.fa_no} แล้ว — รอผู้ขายตอบ`, loadFrameworks);
  if (r) { document.getElementById("faForm").reset(); FA_FROM = null; faFromMode(false); initFaForm(); }
  if (e.submitter) e.submitter.disabled = false;
});

// ---------------------------------------------------------------- รายการสัญญา
function faCard(f) {
  const k = esc(f.fa_id);
  const buyer = f.my_role === "buyer";
  const max = Number(f.max_tons);
  const called = Number(f.called_tons);
  const deliv = Number(f.delivered_tons);
  const pct = (x) => (max ? Math.min(100, (x / max) * 100) : 0).toFixed(1);
  const pending = (f.prices || []).find((p) => p.status === "proposed");
  const mineMe = ME.org.org_id;
  let actions = "";
  if (f.status === "proposed" && !buyer) {
    const regs = f.compliance_required ? (COMPLIANCE || []).filter((d) => d.kind === "product_registration" && d.commodity_id === f.commodity_id && d.valid) : [];
    actions = `<div class="rt-sub"><h4>ตอบรับสัญญา</h4><div class="form-grid">
        <div class="field full"><label>ที่อยู่ต้นทาง (จุดขึ้นรถ)</label><input type="text" maxlength="500" data-fa="origin" data-k="${k}" value="${esc(f.origin_address || "")}"></div>
        <div class="field"><label>จังหวัด</label><input type="text" maxlength="100" data-fa="province" data-k="${k}" value="${esc(f.origin_province || "")}"></div>
        ${f.compliance_required ? `<div class="field"><label>ทะเบียนผลิตภัณฑ์</label>${regs.length ? `<select data-fa="reg" data-k="${k}">${regs.map((d) => `<option value="${esc(d.doc_id)}">${esc(d.doc_no)}${d.product_name ? ` · ${esc(d.product_name)}` : ""}</option>`).join("")}</select>`
    : '<div class="rt-flag" style="font-size:13px;">ยังไม่มีทะเบียนของสินค้านี้ที่ใช้ได้ — ยื่นที่เมนู "📑 ทะเบียน / ใบอนุญาต"</div>'}</div>` : ""}
        <div class="field"><label>หมายเหตุ (จำเป็นถ้าปฏิเสธ)</label><input type="text" maxlength="500" data-fa="note" data-k="${k}"></div></div>
      <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-fa-respond="1" data-k="${k}">ยอมรับสัญญา</button>
        <button type="button" class="btn btn-decline btn-sm" data-fa-respond="0" data-k="${k}">ปฏิเสธ</button></div></div>`;
  } else if (f.status === "proposed" && buyer) {
    actions = `<div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-fa-withdraw="${k}">ถอนข้อเสนอสัญญา</button></div>`;
  } else if (f.status === "active" && !f.expired) {
    const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    const pts = (typeof POINTS !== "undefined" ? POINTS : []).filter((p) => p.active !== false);
    const com = comById(f.commodity_id);
    actions = `
      ${pending ? (pending.proposed_by === mineMe ? `<div class="detail-line rt-flag">⏳ ท่านเสนอปรับราคาเป็น ${money(pending.unit_price)} บาท/ตัน ตั้งแต่ ${dOnly(pending.effective_from)} — รออีกฝ่ายตอบ</div>`
    : `<div class="rt-sub"><h4>อีกฝ่ายเสนอปรับราคาเป็น ${money(pending.unit_price)} บาท/ตัน ตั้งแต่ ${dOnly(pending.effective_from)}</h4>${pending.note ? `<div class="detail-line">${esc(pending.note)}</div>` : ""}
        <div class="action-row"><input type="text" maxlength="500" placeholder="หมายเหตุ" data-fa="pnote" data-k="${k}" style="max-width:240px;">
        <button type="button" class="btn btn-approve btn-sm" data-fa-price-resp="1" data-k="${k}" data-p="${esc(pending.price_id)}">ยอมรับราคาใหม่</button>
        <button type="button" class="btn btn-decline btn-sm" data-fa-price-resp="0" data-k="${k}" data-p="${esc(pending.price_id)}">ไม่รับ</button></div></div>`) : ""}
      ${buyer ? `<div class="rt-sub"><h4>📦 สั่งงวด (สั่งได้อีก ${num(f.remaining_tons)} ตัน · ราคาที่มีผลวันนี้ ${money(f.current_price)} บาท/ตัน)</h4><div class="form-grid">
          <div class="field"><label>ปริมาณ</label><input type="number" min="0.001" step="any" data-fa="qty" data-k="${k}"></div>
          <div class="field"><label>หน่วย</label><select data-fa="unit" data-k="${k}">${unitOptions(com, f.original_unit || "ton")}</select></div>
          <div class="field"><label>ส่งตั้งแต่ (แจ้งล่วงหน้า ${f.lead_days} วัน)</label><input type="date" min="${today}" data-fa="from" data-k="${k}"></div>
          <div class="field"><label>ส่งถึง</label><input type="date" max="${esc(f.valid_to)}" data-fa="to" data-k="${k}"></div>
          <div class="field"><label>จุดรับสินค้า</label><select data-fa="point" data-k="${k}">${pts.map((p) => `<option value="${esc(p.point_id)}">${esc(p.name)} จ.${esc(p.province)}</option>`).join("")}</select></div>
          <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-fa="cnote" data-k="${k}"></div></div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-fa-calloff="${k}">สั่งงวด → ส่งให้ผู้ขายยืนยัน</button></div></div>` : ""}
      ${pending ? "" : `<div class="action-row" style="margin-top:6px;"><input type="number" min="1" step="0.01" placeholder="ราคาใหม่ บาท/ตัน" data-fa="nprice" data-k="${k}" style="max-width:150px;">
        <input type="date" min="${today}" max="${esc(f.valid_to)}" value="${today}" data-fa="neff" data-k="${k}" style="max-width:160px;">
        <input type="text" maxlength="500" placeholder="เหตุผล" data-fa="nnote" data-k="${k}" style="max-width:200px;">
        <button type="button" class="btn btn-ghost btn-sm" data-fa-price="${k}">เสนอปรับราคา</button></div>`}
      <div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-fa-terminate="${k}">ยุติสัญญา</button></div>`;
  }
  return `
    <div class="item-card" style="grid-column:1/-1;">
      <div class="row"><span class="title">📜 ${esc(f.fa_no)} — ${esc(f.title)}</span><span>${f.expired ? '<span class="badge status-declined">หมดอายุ</span>' : badge(FA_STATUS, f.status)}</span></div>
      <div class="detail-line">${buyer ? `ผู้ขาย <strong>${esc(f.supplier_name)}</strong>` : `ผู้ซื้อ <strong>${esc(f.buyer_name)}</strong>`} · ${esc(f.commodity_name)}${f.grade ? ` · ${esc(f.grade)}` : ""}
        · ราคาที่มีผล <strong>${money(f.current_price)} บาท/ตัน</strong> ${f.price_basis === "delivered" ? "(ส่งถึง)" : "(หน้าคลัง)"}</div>
      <div class="detail-line muted">สัญญา ${dOnly(f.valid_from)} – ${dOnly(f.valid_to)} · เพดาน ${num(max)} ตัน${f.min_tons != null ? ` · ผู้ซื้อตั้งใจซื้ออย่างน้อย ${num(f.min_tons)} ตัน` : ""}
        · ขั้นต่ำต่องวด ${num(f.call_off_min_tons)} ตัน · แจ้งล่วงหน้า ${f.lead_days} วัน · ผู้ขายยืนยันงวดภายใน ${f.confirm_hours} ชม.${f.payment_terms ? ` · ${esc(f.payment_terms)}` : ""}</div>
      ${f.origin_address ? `<div class="detail-line muted">ต้นทาง ${esc(f.origin_address)} จ.${esc(f.origin_province)}${f.registration_no ? ` · ทะเบียน ${esc(f.registration_no)}${f.registration_expires_on ? ` (ถึง ${dOnly(f.registration_expires_on)})` : ""}` : ""}</div>` : ""}
      ${qualityReqText(f.quality_requirements)}
      <div class="rt-bar"><span style="width:${pct(called)}%;"></span></div>
      <div class="detail-line">สั่งแล้ว <strong>${num(called)}</strong> · ส่งมอบรับแล้ว ${num(deliv)} · สั่งได้อีก <strong style="color:var(--green-700);">${num(f.remaining_tons)}</strong> / ${num(max)} ตัน
        ${f.min_tons != null && called < Number(f.min_tons) ? ` · <span class="muted">ยังต่ำกว่าที่ตั้งใจซื้อ ${num(Number(f.min_tons) - called)} ตัน</span>` : ""}</div>
      ${(f.prices || []).length > 1 ? `<div class="detail-line muted">ประวัติราคา: ${f.prices.map((p) => `${money(p.unit_price)} (${dOnly(p.effective_from)} · ${PRICE_ST[p.status]})`).join(" → ")}</div>` : ""}
      ${(f.call_offs || []).length ? table(["งวด", "ปริมาณ (ตัน)", "ส่ง", "ราคา", "สถานะ", "ใบสั่งซื้อ / รับแล้ว"], f.call_offs.map((c) => [
    esc(c.round_no), num(c.quantity), `${dOnly(c.delivery_from)} – ${dOnly(c.delivery_to)}`, money(c.unit_price),
    `${badge(STATUS, c.status)}${c.allocation_state === "pending_mill" ? '<br><span class="muted">รอผู้ขายยืนยัน</span>' : ""}`,
    c.po_number ? `${esc(c.po_number)}<br><span class="muted">รับแล้ว ${num(c.delivered)}</span>` : "-",
  ])) : ""}
      ${f.terminate_reason ? `<div class="detail-line muted">ยุติ: ${esc(f.terminate_reason)} (${dt(f.terminated_at)})</div>` : ""}
      ${f.respond_note ? `<div class="detail-line muted">ผู้ขาย: ${esc(f.respond_note)}</div>` : ""}
      ${actions}
    </div>`;
}
async function loadFrameworks() {
  const el = document.getElementById("faList");
  if (!el) return;
  try {
    await Promise.all([loadCommodities(), ensureCompliance()]);
    FA_LIST = await API.get("/ricetrade/frameworks");
    el.innerHTML = FA_LIST.length ? FA_LIST.map(faCard).join("") : '<div class="empty-state">ยังไม่มีสัญญาระยะยาว</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-fa-respond]"))) {
    const k = b.dataset.k;
    const accept = b.dataset.faRespond === "1";
    const reg = faEl("reg", k);
    await run(b, () => API.post(`/ricetrade/frameworks/${k}/respond`, {
      accept, origin_address: faEl("origin", k).value.trim(), origin_province: faEl("province", k).value.trim(), note: faEl("note", k).value.trim(),
      registration_doc_id: reg ? reg.value : undefined,
    }), accept ? "ยอมรับสัญญาแล้ว — ผู้ซื้อสั่งงวดได้" : "ปฏิเสธสัญญาแล้ว", loadFrameworks);
  } else if ((b = e.target.closest("[data-fa-withdraw]"))) {
    if (!confirm("ถอนข้อเสนอสัญญานี้?")) return;
    await run(b, () => API.post(`/ricetrade/frameworks/${b.dataset.faWithdraw}/withdraw`, {}), "ถอนแล้ว", loadFrameworks);
  } else if ((b = e.target.closest("[data-fa-terminate]"))) {
    const reason = prompt("เหตุผลที่ยุติสัญญา (อีกฝ่ายจะเห็น) — งวดที่ออกใบสั่งซื้อแล้วยังดำเนินต่อ");
    if (!reason || !reason.trim()) return;
    await run(b, () => API.post(`/ricetrade/frameworks/${b.dataset.faTerminate}/terminate`, { reason }), "ยุติสัญญาแล้ว", loadFrameworks);
  } else if ((b = e.target.closest("[data-fa-price]"))) {
    const k = b.dataset.faPrice;
    await run(b, () => API.post(`/ricetrade/frameworks/${k}/prices`, {
      unit_price: Number(faEl("nprice", k).value), effective_from: faEl("neff", k).value, note: faEl("nnote", k).value.trim(),
    }), "เสนอปรับราคาแล้ว — รออีกฝ่ายตอบ", loadFrameworks);
  } else if ((b = e.target.closest("[data-fa-price-resp]"))) {
    const k = b.dataset.k;
    const accept = b.dataset.faPriceResp === "1";
    await run(b, () => API.post(`/ricetrade/frameworks/${k}/prices/${b.dataset.p}/respond`, { accept, note: faEl("pnote", k).value.trim() }),
      accept ? "ยอมรับราคาใหม่แล้ว" : "ไม่รับราคาใหม่", loadFrameworks);
  } else if ((b = e.target.closest("[data-fa-calloff]"))) {
    const k = b.dataset.faCalloff;
    await run(b, () => API.post(`/ricetrade/frameworks/${k}/call-offs`, {
      quantity: Number(faEl("qty", k).value), unit_code: faEl("unit", k).value, delivery_from: faEl("from", k).value, delivery_to: faEl("to", k).value,
      receiving_point_id: faEl("point", k).value, note: faEl("cnote", k).value.trim(),
    }), (x) => `สั่งงวด ${x.round_no} แล้ว ${num(x.quantity)} ตัน × ${money(x.unit_price)} — รอผู้ขายยืนยันภายใน ${dt(x.mill_deadline)}`, loadFrameworks);
  } else if ((b = e.target.closest("[data-fa-from]"))) {
    FA_FROM = { allocation_id: b.dataset.faFrom, label: b.dataset.faLabel || "" };
    showPage("frameworks");
    await initFaForm();
    faFromMode(true);
    document.getElementById("faPrice").value = b.dataset.faPrice0 || "";
    loadFrameworks();
    document.getElementById("faForm").scrollIntoView({ behavior: "smooth" });
  } else if ((b = e.target.closest("#faFromClear"))) {
    FA_FROM = null; faFromMode(false);
  }
});
