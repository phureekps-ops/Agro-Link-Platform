// ระบบจัดซื้อปุ๋ย P2 (grant_fertilizer_procurement_p2.sql) — เอกสารกำกับของผู้ขาย (ทะเบียนผลิตภัณฑ์ / ใบอนุญาต) ·
// เลือกทะเบียนตอนเสนอราคา · ผู้ซื้อเห็นเลขทะเบียน/ใบอนุญาตและเปิดไฟล์ได้
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js / rice-ops.js / rice-commodity.js (API, ME, esc, num, dOnly, dt, toast, run, errText, table,
// badge, uploadFiles, loadCommodities, COMMODITIES) ตอนถูกเรียกเท่านั้น

const COMP_ERR = {
  license_required: "ต้องมีใบอนุญาต (ขาย / ผลิต / นำเข้า) ที่ทีมงานตรวจแล้วและยังไม่หมดอายุ — ยื่นได้ที่เมนู \"📑 ทะเบียน / ใบอนุญาต\"",
  registration_required: "เลือกทะเบียนผลิตภัณฑ์ที่ใช้เสนอขาย",
  registration_invalid: (e) => ({
    none: "ยังไม่มีทะเบียนผลิตภัณฑ์ของสินค้านี้ที่ทีมงานตรวจแล้ว", not_found: "ไม่พบทะเบียนผลิตภัณฑ์",
    commodity_mismatch: "ทะเบียนนี้เป็นของสินค้าอื่น — เลือกทะเบียนของสูตรที่ผู้ซื้อต้องการ",
    not_verified: "ทะเบียนนี้ยังไม่ผ่านการตรวจของทีมงาน", expired: `ทะเบียนหมดอายุแล้ว${e.expires_on ? ` (${dOnly(e.expires_on)})` : ""} — ยื่นฉบับต่ออายุ`,
  }[e.reason] || "ทะเบียนผลิตภัณฑ์ใช้ไม่ได้"),
  invalid_doc_kind: "เลือกประเภทเอกสาร", invalid_doc_no: "กรอกเลขที่เอกสาร (2–60 ตัวอักษร)", registration_commodity_required: "ทะเบียนผลิตภัณฑ์ต้องเลือกสินค้า",
  invalid_issued_on: "วันที่ออกไม่ถูกต้อง (ห้ามเป็นอนาคต)", invalid_expires_on: "วันหมดอายุต้องไม่ก่อนวันที่ออก", doc_file_required: "แนบไฟล์เอกสารอย่างน้อย 1 ไฟล์",
  doc_exists: "มีเอกสารเลขนี้อยู่แล้ว", doc_not_editable: "แก้ได้เฉพาะเอกสารที่รอตรวจหรือไม่ผ่าน", doc_not_found: "ไม่พบเอกสาร",
  lot_no_required: "สินค้านี้ต้องระบุเลขล็อต/แบตช์", manufactured_on_required: "สินค้านี้ต้องระบุวันผลิต",
  invalid_manufactured_on: "วันผลิตต้องไม่หลังวันที่ส่ง", invalid_lot_no: "เลขล็อตยาวเกินไป",
};
const DOC_KIND_TH = { product_registration: "ทะเบียนผลิตภัณฑ์", sales_license: "ใบอนุญาตขาย", production_license: "ใบอนุญาตผลิต", import_license: "ใบอนุญาตนำเข้า" };
const DOC_STATUS = {
  pending: ["รอทีมงานตรวจ", "status-pending"], verified: ["ตรวจแล้ว", "status-approved"], rejected: ["ไม่ผ่าน", "status-declined"], revoked: ["เพิกถอน", "status-declined"],
};
let COMPLIANCE = null;
async function ensureCompliance(force) {
  if (!ME || !ME.roles.supplier) return [];
  if (COMPLIANCE && !force) return COMPLIANCE;
  try { COMPLIANCE = await API.get("/ricetrade/compliance/mine"); } catch (e) { COMPLIANCE = []; }
  return COMPLIANCE;
}
const docStateHtml = (d) => {
  if (d.status === "verified" && !d.valid) return '<span class="badge status-declined">หมดอายุ</span>';
  const soon = d.status === "verified" && d.days_to_expiry != null && d.days_to_expiry <= 60;
  return `${badge(DOC_STATUS, d.status)}${soon ? ` <span class="badge status-pending">หมดอายุใน ${d.days_to_expiry} วัน</span>` : ""}`;
};
const compFileBtns = (ids) => (ids || []).map((f, i) => `<button type="button" class="btn btn-ghost btn-sm" data-comp-file="${esc(f.file_id || f)}">ไฟล์ ${i + 1}</button>`).join("");

// ---------------------------------------------------------------- หน้าเอกสารของผู้ขาย
async function loadCompliance() {
  const el = document.getElementById("compList");
  if (!el) return;
  await loadCommodities();
  const sel = document.getElementById("cpCommodity");
  if (sel && !sel.options.length) {
    sel.innerHTML = COMMODITIES.filter((c) => c.compliance_required).concat(COMMODITIES.filter((c) => !c.compliance_required))
      .map((c) => `<option value="${esc(c.commodity_id)}">${esc(c.name_th)}${c.compliance_required ? " — ต้องมีทะเบียน" : ""}</option>`).join("");
  }
  try {
    const list = await ensureCompliance(true);
    const lic = list.some((d) => d.kind !== "product_registration" && d.valid);
    const need = COMMODITIES.filter((c) => c.compliance_required);
    el.innerHTML = `
      <div class="detail-line">${lic ? '<span class="badge status-approved">มีใบอนุญาตที่ใช้ได้</span>' : '<span class="badge status-declined">ยังไม่มีใบอนุญาตที่ใช้ได้</span> — ต้องมีอย่างน้อย 1 ใบ (ขาย / ผลิต / นำเข้า) จึงเสนอขายสินค้าที่ต้องมีเอกสารกำกับได้'}</div>
      ${need.length ? `<div class="detail-line muted">สินค้าที่ต้องมีทะเบียนผลิตภัณฑ์: ${need.map((c) => {
    const ok = list.some((d) => d.kind === "product_registration" && d.commodity_id === c.commodity_id && d.valid);
    return `<span class="rt-chip"${ok ? ' style="border-color:var(--green-600);"' : ""}>${ok ? "✓ " : ""}${esc(c.name_th)}</span>`;
  }).join("")}</div>` : ""}
      ${list.length ? table(["เอกสาร", "เลขที่ / สินค้า", "หน่วยงานที่ออก", "วันที่ออก – หมดอายุ", "สถานะ", ""], list.map((d) => [
    esc(DOC_KIND_TH[d.kind] || d.kind),
    `<strong>${esc(d.doc_no)}</strong>${d.commodity_name ? `<br><span class="muted">${esc(d.commodity_name)}${d.product_name ? ` · ${esc(d.product_name)}` : ""}</span>` : ""}`,
    esc(d.issuer || "-"),
    `${d.issued_on ? `${dOnly(d.issued_on)} – ` : ""}${d.expires_on ? `${d.issued_on ? "" : "หมดอายุ "}${dOnly(d.expires_on)}` : "ไม่ระบุวันหมดอายุ"}`,
    `${docStateHtml(d)}${d.review_note ? `<br><span class="muted">${esc(d.review_note)}</span>` : ""}`,
    `${compFileBtns(d.files)}${["pending", "rejected"].includes(d.status) ? ` <button type="button" class="btn btn-ghost btn-sm" data-comp-edit="${esc(d.doc_id)}">แก้ไข</button>` : ""}
       <button type="button" class="btn btn-decline btn-sm" data-comp-withdraw="${esc(d.doc_id)}">ถอน</button>`,
  ])) : '<div class="empty-state">ยังไม่มีเอกสาร — ยื่นด้านล่าง</div>'}`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function compKindChanged() {
  const reg = document.getElementById("cpKind").value === "product_registration";
  document.querySelectorAll("#compForm [data-reg-only]").forEach((x) => { x.hidden = !reg; });
}
function compReset() {
  document.getElementById("compForm").reset();
  document.getElementById("cpId").value = "";
  document.getElementById("cpSubmit").textContent = "ยื่นเอกสารให้ทีมงานตรวจ";
  document.getElementById("cpCancel").hidden = true;
  compKindChanged();
}
document.getElementById("cpKind").innerHTML = Object.entries(DOC_KIND_TH).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
document.getElementById("cpKind").addEventListener("change", compKindChanged);
document.getElementById("cpCancel").addEventListener("click", compReset);
compKindChanged();
document.getElementById("compForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const id = v("cpId");
  const r = await run(e.submitter, async () => {
    const files = await uploadFiles(document.getElementById("cpFiles"), "supplier_compliance");
    const body = {
      kind: v("cpKind"), doc_no: v("cpNo"), commodity_id: v("cpKind") === "product_registration" ? v("cpCommodity") : null, product_name: v("cpProduct"),
      issuer: v("cpIssuer"), issued_on: v("cpIssued") || null, expires_on: v("cpExpires") || null, note: v("cpNote"), file_ids: files,
    };
    return id ? API.put(`/ricetrade/compliance/${id}`, body) : API.post("/ricetrade/compliance", body);
  }, id ? "แก้ไขแล้ว — ส่งให้ทีมงานตรวจใหม่" : "ยื่นเอกสารแล้ว — รอทีมงาน AgroLink ตรวจ", loadCompliance);
  if (r) compReset();
  if (e.submitter) e.submitter.disabled = false;
});
document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-comp-file]"))) {
    const w = window.open("", "_blank");
    try {
      const url = URL.createObjectURL(await API.getBlob(`/ricetrade/compliance/files/${b.dataset.compFile}`));
      if (w) w.location.href = url; else window.open(url, "_blank");
    } catch (err) { if (w) w.close(); toast(errText(err), true); }
  } else if ((b = e.target.closest("[data-comp-edit]"))) {
    const d = (COMPLIANCE || []).find((x) => x.doc_id === b.dataset.compEdit);
    if (!d) return;
    const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
    set("cpId", d.doc_id); set("cpKind", d.kind); set("cpNo", d.doc_no); set("cpCommodity", d.commodity_id || ""); set("cpProduct", d.product_name);
    set("cpIssuer", d.issuer); set("cpIssued", d.issued_on); set("cpExpires", d.expires_on); set("cpNote", d.note);
    document.getElementById("cpSubmit").textContent = "บันทึกและส่งตรวจใหม่ (ไม่เลือกไฟล์ = ใช้ไฟล์เดิม)";
    document.getElementById("cpCancel").hidden = false;
    compKindChanged();
    document.getElementById("compForm").scrollIntoView({ behavior: "smooth" });
  } else if ((b = e.target.closest("[data-comp-withdraw]"))) {
    if (!confirm("ถอนเอกสารนี้? ข้อเสนอที่อ้างเอกสารนี้จะยืนยันใบสั่งซื้อไม่ได้")) return;
    await run(b, () => API.post(`/ricetrade/compliance/${b.dataset.compWithdraw}/withdraw`, {}), "ถอนเอกสารแล้ว", loadCompliance);
  }
});

// ---------------------------------------------------------------- ผู้ขาย: เลือกทะเบียนตอนเสนอราคา
function regSelect(r, k) {
  if (!r.compliance_required) return "";
  const regs = (COMPLIANCE || []).filter((d) => d.kind === "product_registration" && d.commodity_id === r.commodity_id && d.valid);
  const lic = (COMPLIANCE || []).some((d) => d.kind !== "product_registration" && d.valid);
  return `<div class="field full"><label>ทะเบียนผลิตภัณฑ์ที่เสนอขาย (บังคับ — ผู้ซื้อเห็นเลขทะเบียนและเปิดไฟล์ได้)</label>
    ${regs.length ? `<select data-of="reg" data-r="${k}">${regs.map((d) => `<option value="${esc(d.doc_id)}"${d.doc_id === r.my_registration_doc_id ? " selected" : ""}>${esc(d.doc_no)}${d.product_name ? ` · ${esc(d.product_name)}` : ""}${d.expires_on ? ` · หมดอายุ ${dOnly(d.expires_on)}` : ""}</option>`).join("")}</select>`
    : '<div class="rt-flag" style="font-size:13px;">ยังไม่มีทะเบียนของสินค้านี้ที่ทีมงานตรวจแล้ว — ยื่นที่เมนู "📑 ทะเบียน / ใบอนุญาต"</div>'}
    ${lic ? "" : '<div class="rt-flag" style="font-size:13px;">ยังไม่มีใบอนุญาตที่ใช้ได้</div>'}</div>`;
}
const regBody = (id) => { const el = document.querySelector(`[data-of="reg"][data-r="${CSS.escape(id)}"]`); return el ? { registration_doc_id: el.value } : {}; };

// ---------------------------------------------------------------- ผู้ซื้อ: เอกสารกำกับของข้อเสนอ
function complianceCell(o) {
  const g = o.registration;
  const l = o.license;
  return `${g ? `ทะเบียน <strong>${esc(g.doc_no)}</strong>${g.product_name ? ` · ${esc(g.product_name)}` : ""}<br><span class="muted">${g.expires_on ? `หมดอายุ ${dOnly(g.expires_on)}` : "ไม่ระบุวันหมดอายุ"}</span>
      ${g.valid ? "" : ' <span class="badge status-declined">ใช้ไม่ได้แล้ว</span>'} ${compFileBtns(g.files)}` : '<span class="muted">ไม่ได้อ้างทะเบียน</span>'}
    <br>${l ? `${esc(DOC_KIND_TH[l.kind] || "ใบอนุญาต")} <strong>${esc(l.doc_no)}</strong>${l.expires_on ? ` <span class="muted">ถึง ${dOnly(l.expires_on)}</span>` : ""} ${compFileBtns(l.files)}`
    : '<span class="rt-flag">ไม่มีใบอนุญาตที่ใช้ได้ในขณะนี้</span>'}`;
}
