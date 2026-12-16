// ระบบรวบรวมข้าว ระยะ 2 (grant_rice_procurement_phase2.sql) — จุดรวบรวม · แปรรูป/รวม/ผสม/สีล็อต + สายล็อต ·
// ผลตรวจคุณภาพ · ใบชั่งต้นทาง/ปลายทาง · ภาพหลักฐาน · e-POD
// โหลดก่อน dashboard.js — ฟังก์ชันในไฟล์นี้เรียกตัวช่วยของ dashboard.js (API, esc, num, money, dt, dOnly, toast, run, errText,
// table, badge, LOTS, RICE_TYPE, FORM_TH, renderDetail, loadLots, loadMarket, loadAllocations) ตอนถูกเรียกเท่านั้น

const OPS_ERR = {
  invalid_center_name: "ชื่อจุดรวบรวม 2–200 ตัวอักษร", invalid_center_kind: "เลือกประเภทจุดรวบรวม", invalid_address: "กรอกที่อยู่ (อย่างน้อย 5 ตัวอักษร)",
  invalid_capacity: "ความจุไม่ถูกต้อง", invalid_unload_rate: "อัตรารับเข้าต่อวันไม่ถูกต้อง", invalid_receiving_days: "วันรับสินค้าไม่ถูกต้อง",
  center_not_found: "ไม่พบจุดรวบรวม (หรือเลิกใช้แล้ว)",
  center_over_capacity: (e) => `เกินความจุของจุดรวบรวม (ว่างอีก ${num(e.free)} จาก ${num(e.capacity)} ตัน)`,
  capacity_below_stock: (e) => `ความจุต้องไม่น้อยกว่าสต็อกที่มีอยู่ ${num(e.stock)} ตัน`,
  center_has_stock: (e) => `ยังมีสต็อก ${num(e.stock)} ตันในจุดนี้ — ย้าย/ขาย/ปิดล็อตก่อนเลิกใช้`,
  invalid_process: "เลือกกระบวนการ", sources_required: "เลือกล็อตต้นทางอย่างน้อย 1 ล็อต", invalid_sources: "ล็อตต้นทางไม่ถูกต้องหรือซ้ำกัน",
  invalid_source_qty: "ใส่ปริมาณที่ใช้ของแต่ละล็อตที่เลือก",
  invalid_output_qty: (e) => `ปริมาณที่ได้ต้องมากกว่า 0 และไม่เกินปริมาณที่ใช้รวม${e.input ? ` ${num(e.input)} ตัน` : ""}`,
  invalid_processed_at: "เวลาแปรรูปไม่ถูกต้อง", place_required: "กรอกสถานที่แปรรูป", responsible_required: "กรอกชื่อผู้รับผิดชอบ",
  mixed_lots_need_blend: "ล็อตต่างชนิดหรือพันธุ์กัน — เลือก \"ผสมล็อต\" และระบุชนิดข้าวของล็อตใหม่",
  blend_forms_differ: "ผสมได้เฉพาะรูปแบบเดียวกัน (ข้าวเปลือกกับข้าวเปลือก / ข้าวสารกับข้าวสาร)", mill_needs_paddy: "การสีใช้ได้เฉพาะล็อตข้าวเปลือก",
  invalid_rice_type: "เลือกชนิดข้าวของล็อตใหม่", invalid_level: "ระดับการตรวจไม่ถูกต้อง", invalid_result: "เลือกผลตรวจ ผ่าน / ไม่ผ่าน",
  inspector_name_required: "กรอกชื่อผู้ตรวจ", parameters_required: "กรอกค่าที่ตรวจอย่างน้อย 1 รายการ", invalid_parameter: "มีค่าตรวจที่ไม่รองรับในระดับนี้",
  invalid_parameter_value: "ค่าตรวจต้องอยู่ระหว่าง 0–100%", level_mismatch_lot: "ระดับการตรวจไม่ตรงกับรูปแบบข้าวของล็อต",
  invalid_tested_at: "เวลาตรวจไม่ถูกต้อง", invalid_instrument: "ชื่อเครื่องมือยาวเกินไป", invalid_lab_name: "ชื่อห้องแล็บยาวเกินไป",
  invalid_side: "ฝั่งใบชั่งไม่ถูกต้อง", invalid_ticket_no: "กรอกเลขใบชั่ง", invalid_weighbridge: "ชื่อเครื่องชั่งยาวเกินไป",
  invalid_weights: "น้ำหนักไม่ถูกต้อง (น้ำหนักรวมต้องมากกว่าน้ำหนักรถเปล่า และไม่เกิน 200,000 กก.)", invalid_weighed_at: "เวลาชั่งไม่ถูกต้อง",
  invalid_data_source: "แหล่งข้อมูลใบชั่งไม่ถูกต้อง", wrong_side_for_role: "ผู้ขายบันทึกใบชั่งต้นทาง ผู้ซื้อบันทึกใบชั่งปลายทาง",
  ticket_already_recorded: "บันทึกใบชั่งฝั่งนี้แล้ว (แก้ไม่ได้ — ติดต่อทีมงาน AgroLink ถ้าผิด)",
  weight_review_pending: "น้ำหนักต้นทาง-ปลายทางต่างเกินเกณฑ์ — รอทีมงาน AgroLink ตรวจก่อนจึงยืนยันรับได้ (โต้แย้งได้ทันที)",
  received_by_required: "กรอกชื่อผู้รับสินค้าปลายทาง", buyer_only: "เฉพาะผู้ซื้อ", file_not_found: "ไม่พบไฟล์",
  file_already_attached: "ไฟล์นี้ผูกกับรายการอื่นแล้ว", invalid_files: "ไฟล์ไม่ถูกต้อง (สูงสุด 8 ไฟล์)",
  file_too_large: "ไฟล์ใหญ่เกินไป (สูงสุดประมาณ 3.5 MB ต่อไฟล์)", unsupported_file_type: "รองรับเฉพาะรูปภาพ (JPG / PNG / WebP) และ PDF",
  invalid_weight_tolerance: "เกณฑ์น้ำหนักต่างได้ 0–10%", delivery_not_found: "ไม่พบรายการส่งมอบ",
};

const FILE_KIND = { loading_photo: "ภาพขึ้นรถ", weigh_photo: "ภาพใบชั่ง", pod_photo: "ภาพรับสินค้า (POD)", quality_photo: "ภาพตรวจคุณภาพ", lab_report: "ผลแล็บ", disbursement_evidence: "หลักฐานการเบิก", payment_slip: "สลิปการโอน", inspection_evidence: "หลักฐานผู้ตรวจ" };
const QP = {
  paddy: [["moisture", "ความชื้น"], ["foreign_matter", "สิ่งเจือปน"], ["shrunken", "เมล็ดลีบ"], ["damaged", "เมล็ดเสีย"], ["red_kernel", "ข้าวแดง"], ["purity", "ความบริสุทธิ์"]],
  milled: [["moisture", "ความชื้น"], ["broken", "ข้าวหัก"], ["whole", "ต้นข้าว"], ["yellow", "เมล็ดเหลือง"], ["foreign_matter", "สิ่งเจือปน"], ["chalky", "ท้องไข่"], ["damaged", "เมล็ดเสีย"], ["purity", "ความบริสุทธิ์"]],
};
const QP_TH = Object.fromEntries([...QP.paddy, ...QP.milled]);
const CENTER_KIND = {
  coop_point: "จุดรับซื้อสหกรณ์", mill: "โรงสี", warehouse: "โกดังข้าวเปลือก", silo: "ไซโล", milled_store: "คลังข้าวสาร",
  provincial_hub: "ศูนย์รวบรวมระดับจังหวัด", export_staging: "คลังพักก่อนส่งออก",
};
const ORIGIN_TH = { declared: "แจ้งเอง", merge: "จากการรวมล็อต", blend: "จากการผสมล็อต", mill: "จากการสี", clean: "จากการปรับปรุงคุณภาพ" };
const PROC_TH = { merge: "รวมล็อต", blend: "ผสมล็อต", mill: "สีข้าว", clean: "ปรับปรุงคุณภาพ" };
const INSPECTOR_TH = { supplier: "ผู้ขายตรวจเอง", buyer: "ผู้ซื้อตรวจรับ", platform: "ผู้ตรวจ AgroLink" };
const kg = (n) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 });
const byK = (attr, name, key) => document.querySelector(`[${attr}="${name}"][data-k="${CSS.escape(key)}"]`);

// ---------------------------------------------------------------- อัปโหลดไฟล์หลักฐาน (ภาพย่อเป็น JPEG ด้านยาว ≤ 1600 px)
async function shrinkImage(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok) => { c.toBlob(ok, "image/jpeg", 0.82); });
}
const toBase64 = (blob) => new Promise((ok, bad) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1]);
  r.onerror = () => bad(r.error);
  r.readAsDataURL(blob);
});
const fail = (error) => { const e = new Error(error); e.body = { error }; throw e; };
async function uploadOne(file, purpose) {
  let blob = file; let type = file.type; let name = file.name || "file";
  if (/^image\/(jpeg|png|webp|gif|bmp)$/.test(type)) {
    try { blob = await shrinkImage(file); type = "image/jpeg"; name = `${name.replace(/\.[^.]+$/, "")}.jpg`; } catch (e) { fail("unsupported_file_type"); }
  } else if (type !== "application/pdf") fail("unsupported_file_type");
  if (blob.size > 3.5 * 1024 * 1024) fail("file_too_large");
  const r = await API.post("/storage/upload", { purpose, filename: name.slice(0, 200), content_type: type, file_base64: await toBase64(blob), uploaded_by: "ricetrade-portal" });
  return r.file_id;
}
async function uploadFiles(input, purpose) {
  if (!input || !input.files || !input.files.length) return [];
  if (input.files.length > 8) fail("invalid_files");
  const ids = [];
  for (const f of input.files) ids.push(await uploadOne(f, purpose)); // eslint-disable-line no-await-in-loop
  return ids;
}
const fileInput = (attr, name, key, label, accept = "image/*") => `<div class="field"><label>${label}</label><input type="file" ${attr}="${name}" data-k="${esc(key)}" accept="${accept}" multiple></div>`;

function filesHtml(files) {
  if (!files || !files.length) return "";
  return `<div class="detail-line rt-files">📎 ${files.map((f, i) => `<button type="button" class="btn btn-ghost btn-sm" data-file-open="${esc(f.file_id)}">${esc(FILE_KIND[f.kind] || "ไฟล์")} ${i + 1}</button>`).join("")}</div>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-file-open]");
  if (!b) return;
  const w = window.open("", "_blank");
  try {
    const url = URL.createObjectURL(await API.getBlob(`/ricetrade/files/${b.dataset.fileOpen}`));
    if (w) w.location.href = url; else window.open(url, "_blank");
  } catch (err) { if (w) w.close(); toast(errText(err), true); }
});

// ---------------------------------------------------------------- ผลตรวจคุณภาพ
const paramsText = (p) => Object.entries(p || {}).map(([k, v]) => `${QP_TH[k] || k} ${num(v)}%`).join(" · ");
function testsHtml(tests) {
  if (!tests || !tests.length) return "";
  return `<div class="detail-line" style="margin-top:4px;">🧪 ผลตรวจคุณภาพ</div>${tests.map((t) => `
    <div class="detail-line muted" style="padding-left:12px;">${dt(t.tested_at)} · <strong>${esc(INSPECTOR_TH[t.inspector_role] || t.inspector_role)}</strong> ${esc(t.inspector_name || "")}
      · ${t.result === "pass" ? '<span class="badge status-approved">ผ่าน</span>' : '<span class="badge status-declined">ไม่ผ่าน</span>'}
      · ${esc(paramsText(t.parameters))}${t.instrument ? ` · ${esc(t.instrument)}` : ""}${t.lab_name ? ` · แล็บ ${esc(t.lab_name)}` : ""}</div>
    ${t.files && t.files.length ? `<div style="padding-left:12px;">${filesHtml(t.files)}</div>` : ""}`).join("")}`;
}
function qualityForm(key, level, reload, title) {
  return `
    <div class="rt-sub">
      <h4>🧪 ${esc(title || "บันทึกผลตรวจคุณภาพ")} — ${level === "paddy" ? "ข้าวเปลือก" : "ข้าวสาร"} (หน่วย %)</h4>
      <div class="form-grid">
        ${QP[level].map(([p, l]) => `<div class="field"><label>${l}</label><input type="number" min="0" max="100" step="0.01" data-qp="${p}" data-k="${esc(key)}"></div>`).join("")}
        <div class="field"><label>ผลตรวจ</label><select data-qf="result" data-k="${esc(key)}"><option value="pass">ผ่าน</option><option value="fail">ไม่ผ่าน</option></select></div>
        <div class="field"><label>ชื่อผู้ตรวจ</label><input type="text" maxlength="200" data-qf="name" data-k="${esc(key)}"></div>
        <div class="field"><label>เครื่องมือ (ถ้ามี)</label><input type="text" maxlength="200" placeholder="เช่น เครื่องวัดความชื้น" data-qf="instrument" data-k="${esc(key)}"></div>
        <div class="field"><label>ห้องแล็บ (ถ้ามี)</label><input type="text" maxlength="200" data-qf="lab" data-k="${esc(key)}"></div>
        ${fileInput("data-qf", "photos", key, "ภาพตัวอย่างข้าว")}
        ${fileInput("data-qf", "labfiles", key, "ผลแล็บ (PDF/ภาพ)", "application/pdf,image/*")}
        <div class="field full"><label>หมายเหตุ</label><input type="text" maxlength="500" data-qf="note" data-k="${esc(key)}"></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-qt-save="${esc(key)}" data-level="${level}" data-reload="${esc(reload)}">บันทึกผลตรวจ</button></div>
    </div>`;
}
async function readQualityForm(key, level) {
  const parameters = {};
  for (const [p] of QP[level]) {
    const v = byK("data-qp", p, key).value.trim();
    if (v !== "") parameters[p] = Number(v);
  }
  const f = (n) => byK("data-qf", n, key);
  return {
    level, parameters, result: f("result").value, inspector_name: f("name").value.trim(), instrument: f("instrument").value.trim(),
    lab_name: f("lab").value.trim(), note: f("note").value.trim(),
    photo_file_ids: await uploadFiles(f("photos"), "rice_quality_photo"), lab_report_file_ids: await uploadFiles(f("labfiles"), "rice_lab_report"),
  };
}

// ---------------------------------------------------------------- ใบชั่ง · เที่ยวส่งมอบ
function ticketForm(deliveryId, side, reload) {
  const k = `tk:${deliveryId}`;
  return `
    <div class="rt-sub">
      <h4>⚖️ ใบชั่ง${side === "origin" ? "ต้นทาง (ผู้ขาย)" : "ปลายทาง (ผู้ซื้อ)"} — บันทึกแล้วแก้ไม่ได้</h4>
      <div class="form-grid">
        <div class="field"><label>เลขใบชั่ง</label><input type="text" maxlength="100" data-tf="no" data-k="${esc(k)}"></div>
        <div class="field"><label>เครื่องชั่ง</label><input type="text" maxlength="200" data-tf="bridge" data-k="${esc(k)}"></div>
        <div class="field"><label>น้ำหนักรวม (กก.)</label><input type="number" min="1" step="1" data-tf="gross" data-k="${esc(k)}"></div>
        <div class="field"><label>น้ำหนักรถเปล่า (กก.)</label><input type="number" min="1" step="1" data-tf="tare" data-k="${esc(k)}"></div>
        <div class="field"><label>ที่มาข้อมูล</label><select data-tf="source" data-k="${esc(k)}"><option value="manual">กรอกเอง</option><option value="excel">ไฟล์ Excel</option><option value="serial">เครื่องชั่งต่อตรง</option><option value="api">ระบบเครื่องชั่ง (API)</option></select></div>
        ${fileInput("data-tf", "photos", k, "ภาพใบชั่ง")}
      </div>
      <div class="detail-line muted" data-tf-net="${esc(k)}"></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-tk-save="${esc(deliveryId)}" data-side="${side}" data-reload="${esc(reload)}">บันทึกใบชั่ง</button></div>
    </div>`;
}
function ticketsHtml(x) {
  const t = x.tickets || [];
  const line = (side, label) => {
    const k = t.find((y) => y.side === side);
    return k ? `<div class="detail-line">⚖️ ${label} ใบ ${esc(k.ticket_no)}${k.weighbridge ? ` (${esc(k.weighbridge)})` : ""} · สุทธิ <strong>${kg(k.net_kg)} กก.</strong> <span class="muted">(รวม ${kg(k.gross_kg)} − รถ ${kg(k.tare_kg)})</span></div>`
      : `<div class="detail-line muted">⚖️ ${label}: ยังไม่บันทึก</div>`;
  };
  let diff = "";
  if (x.weight_diff_percent != null) {
    diff = x.weight_flag
      ? (x.weight_reviewed_at ? `<div class="detail-line">น้ำหนักต่างกัน ${num(x.weight_diff_percent, 3)}% — ทีมงาน AgroLink ตรวจแล้ว: ${esc(x.weight_review_note || "")}</div>`
        : `<div class="detail-line rt-flag">⚠ น้ำหนักต่างกัน ${num(x.weight_diff_percent, 3)}% เกินเกณฑ์ — รอทีมงาน AgroLink ตรวจ (ระบบไม่ปรับยอดเอง)</div>`)
      : `<div class="detail-line" style="color:var(--green-700);">✓ น้ำหนักต่างกัน ${num(x.weight_diff_percent, 3)}% อยู่ในเกณฑ์</div>`;
  }
  return line("origin", "ต้นทาง") + line("destination", "ปลายทาง") + diff;
}
/** การ์ดเที่ยวส่งมอบ — opts: { buyer, roundId, level, reqs } หรือ { supplier, reqs, lotId }
 *  level = ข้าว (แบบฟอร์มตรวจของข้าว) · reqs = ข้อกำหนดคุณภาพของผู้ซื้อ (F3: ผลตรวจตามข้อกำหนด · rice-qc.js) */
function deliveryCard(x, opts) {
  const reload = opts.buyer ? `round:${opts.roundId}` : "alloc";
  const has = (side) => (x.tickets || []).some((t) => t.side === side);
  const reqs = opts.reqs || [];
  const id = esc(x.delivery_id);
  let actions = "";
  if (x.status === "recorded" && opts.supplier) {
    const origin = !has("origin");
    const insp = reqs.length > 0;
    actions = `${supplierQcBox(x, opts)}${origin || insp ? `<div class="action-row">
        ${origin ? `<button type="button" class="btn btn-ghost btn-sm" data-dlv-toggle="${id}">⚖️ บันทึกใบชั่งต้นทาง</button>` : ""}
        ${insp ? `<button type="button" class="btn btn-ghost btn-sm" data-dlv-toggle="qc-${id}">🧪 บันทึกผลตรวจต้นทาง</button>` : ""}</div>` : ""}
      ${origin ? `<div data-dlv-box="${id}" hidden>${ticketForm(x.delivery_id, "origin", reload)}</div>` : ""}
      ${insp ? `<div data-dlv-box="qc-${id}" hidden>${inspectionForm(x, reqs, "origin", reload)}</div>` : ""}`;
  } else if (opts.supplier) {
    actions = supplierQcBox(x, opts);
  } else if (x.status === "recorded" && opts.buyer) {
    actions = `<div class="action-row">
        <button type="button" class="btn btn-primary btn-sm" data-dlv-toggle="${id}">📦 ตรวจรับ / ตัดสินการรับ</button>
        <button type="button" class="btn btn-decline btn-sm" data-dlv-decide="${id}" data-r="${esc(opts.roundId)}">โต้แย้ง</button></div>
      <div data-dlv-box="${id}"${x.conditional_percent != null ? "" : " hidden"}>
        ${has("destination") ? "" : ticketForm(x.delivery_id, "destination", reload)}
        ${opts.level ? qualityForm(`dlv:${x.delivery_id}`, opts.level, reload, "ตรวจรับคุณภาพปลายทาง") : ""}
        ${!opts.level && reqs.length ? inspectionForm(x, reqs, "destination", reload) : ""}
        ${decisionBox(x, opts)}
      </div>`;
  }
  return `
    <div class="rt-sub">
      <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
        <strong>${dOnly(x.delivered_on)} · ${esc(x.supplier_name)} · ${num(x.quantity)} ตัน</strong>
        <span>${badge(DSTATE, x.status)}${x.weight_flag && !x.weight_reviewed_at ? ' <span class="badge status-declined">⚠ น้ำหนักต่าง</span>' : ""}</span>
      </div>
      <div class="detail-line muted">${x.ticket_ref ? `ใบชั่ง ${esc(x.ticket_ref)} · ` : ""}${x.vehicle_plate ? `ทะเบียน ${esc(x.vehicle_plate)}` : ""}${x.note ? ` · ${esc(x.note)}` : ""}</div>
      ${typeof tripLine === "function" ? tripLine(x) : ""}
      ${x.lot_no ? `<div class="detail-line">🏷️ ล็อต/แบตช์ <strong>${esc(x.lot_no)}</strong>${x.manufactured_on ? ` · ผลิต ${dOnly(x.manufactured_on)}` : ""}</div>` : ""}
      ${ticketsHtml(x)}
      ${x.received_by ? `<div class="detail-line">✅ ผู้รับสินค้า <strong>${esc(x.received_by)}</strong> · ${dt(x.received_at)}</div>` : ""}
      ${x.buyer_note && x.acceptance !== "conditional" && x.status !== "rejected" ? `<div class="detail-line muted">ผู้ซื้อ: ${esc(x.buyer_note)}</div>` : ""}
      ${qcStatusHtml(x)}
      ${filesHtml(x.files)}
      ${testsHtml(x.tests)}
      ${inspectionsHtml(x.inspections)}
      ${(x.inspections || []).length || x.status !== "recorded" ? `<div class="action-row">${reportBtn(x)}</div>` : ""}
      ${actions}
    </div>`;
}

async function reloadBy(tag) {
  if (!tag) return;
  if (tag.startsWith("round:")) await renderDetail(tag.slice(6));
  else if (tag === "alloc") await loadAllocations();
  else if (tag === "lots") { await loadLots(); await loadMarket(); }
}
document.addEventListener("input", (e) => {
  const i = e.target.closest("[data-tf]");
  if (!i || !["gross", "tare"].includes(i.dataset.tf)) return;
  const k = i.dataset.k;
  const g = Number(byK("data-tf", "gross", k).value || 0);
  const t = Number(byK("data-tf", "tare", k).value || 0);
  const el = document.querySelector(`[data-tf-net="${CSS.escape(k)}"]`);
  if (el) el.textContent = g && t ? (g > t ? `น้ำหนักสุทธิ ${kg(g - t)} กก. (${num((g - t) / 1000, 3)} ตัน)` : "น้ำหนักรวมต้องมากกว่าน้ำหนักรถเปล่า") : "";
});
document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-dlv-toggle]"))) {
    const box = document.querySelector(`[data-dlv-box="${CSS.escape(b.dataset.dlvToggle)}"]`);
    if (box) box.hidden = !box.hidden;
  } else if ((b = e.target.closest("[data-tk-save]"))) {
    const id = b.dataset.tkSave;
    const k = `tk:${id}`;
    const f = (n) => byK("data-tf", n, k);
    await run(b, async () => API.post(`/ricetrade/deliveries/${id}/tickets`, {
      side: b.dataset.side, ticket_no: f("no").value.trim(), weighbridge: f("bridge").value.trim(), gross_kg: Number(f("gross").value),
      tare_kg: Number(f("tare").value), data_source: f("source").value, photo_file_ids: await uploadFiles(f("photos"), "rice_weigh_ticket"),
    }), (r) => (r.weight_check ? (r.weight_check.flag ? `บันทึกแล้ว — น้ำหนักต่างกัน ${num(r.weight_check.diffPercent, 3)}% เกินเกณฑ์ ${num(r.weight_check.tolerance_percent)}% ส่งให้ทีมงานตรวจ`
      : `บันทึกแล้ว — น้ำหนักต่างกัน ${num(r.weight_check.diffPercent, 3)}% อยู่ในเกณฑ์`) : `บันทึกใบชั่งแล้ว สุทธิ ${kg(r.net_kg)} กก.`), () => reloadBy(b.dataset.reload));
  } else if ((b = e.target.closest("[data-qt-save]"))) {
    const key = b.dataset.qtSave;
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    const path = kind === "lot" ? `/ricetrade/lots/${id}/quality-tests` : `/ricetrade/deliveries/${id}/quality-tests`;
    await run(b, async () => API.post(path, await readQualityForm(key, b.dataset.level)), "บันทึกผลตรวจแล้ว", () => reloadBy(b.dataset.reload));
  }
});

// ---------------------------------------------------------------- จุดรวบรวม
let CENTERS = [];
const centerName = (id) => { const c = CENTERS.find((x) => x.center_id === id); return c ? c.name : ""; };
function centerOptions(sel) {
  const opts = '<option value="">— ไม่ระบุ —</option>' + CENTERS.filter((c) => c.active).map((c) => `<option value="${esc(c.center_id)}">${esc(c.name)} — ว่าง ${num(c.free_tons)} ตัน</option>`).join("");
  ["ltCenter", "pcCenter"].forEach((id) => { const el = document.getElementById(id); if (el) { const v = el.value; el.innerHTML = opts; el.value = v; } });
  return sel;
}
document.getElementById("ccKind").innerHTML = Object.entries(CENTER_KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
async function loadCenters() {
  const el = document.getElementById("centerList");
  try {
    CENTERS = await API.get("/ricetrade/centers");
    centerOptions();
    el.innerHTML = CENTERS.length ? CENTERS.map((c) => {
      const pct = Number(c.capacity_tons) ? Math.min(100, (Number(c.stock_tons) / Number(c.capacity_tons)) * 100) : 0;
      const k = esc(c.center_id);
      const fac = [c.has_weighbridge && "เครื่องชั่งรถ", c.has_dryer && "เครื่องอบ", c.has_cleaner && "เครื่องคัด", c.cross_docking && "Cross-docking"].filter(Boolean);
      return `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(c.name)}</span><span><span class="rt-chip">${esc(CENTER_KIND[c.kind] || c.kind)}</span>${c.active ? "" : '<span class="badge status-declined">เลิกใช้</span>'}</span></div>
        <div class="detail-line muted">${esc(c.address)} จ.${esc(c.province)} · ⏰ ${esc(c.open_time)}–${esc(c.close_time)}${c.unload_tons_per_day ? ` · รับเข้าได้ ${num(c.unload_tons_per_day)} ตัน/วัน` : ""}</div>
        <div class="rt-bar${pct >= 90 ? " warn" : ""}"><span style="width:${pct.toFixed(1)}%;"></span></div>
        <div class="detail-line">สต็อก <strong>${num(c.stock_tons)}</strong> / ความจุ ${num(c.capacity_tons)} ตัน · <strong style="color:var(--green-700);">ว่าง ${num(c.free_tons)} ตัน</strong> · ${c.lot_count} ล็อต</div>
        ${fac.length ? `<div class="detail-line">${fac.map((f) => `<span class="rt-chip">${f}</span>`).join("")}</div>` : ""}
        ${c.note ? `<div class="detail-line muted">${esc(c.note)}</div>` : ""}
        ${c.active ? `<div class="action-row">
          <input type="number" min="1" step="0.01" value="${Number(c.capacity_tons)}" data-cc-cap="${k}" style="max-width:120px;">
          <button type="button" class="btn btn-ghost btn-sm" data-cc-save="${k}">แก้ความจุ</button>
          <button type="button" class="btn btn-decline btn-sm" data-cc-off="${k}">เลิกใช้</button></div>` : ""}
      </div>`;
    }).join("") : '<div class="empty-state">ยังไม่มีจุดรวบรวม — เพิ่มด้านล่าง แล้วเลือกจุดตอนเพิ่มล็อต</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("centerList").addEventListener("click", async (e) => {
  const s = e.target.closest("[data-cc-save]");
  const o = e.target.closest("[data-cc-off]");
  if (s) {
    const c = CENTERS.find((x) => x.center_id === s.dataset.ccSave);
    const cap = Number(document.querySelector(`[data-cc-cap="${CSS.escape(c.center_id)}"]`).value);
    await run(s, () => API.put(`/ricetrade/centers/${c.center_id}`, { ...c, capacity_tons: cap }), "แก้ความจุแล้ว", loadCenters);
  } else if (o && confirm("เลิกใช้จุดรวบรวมนี้? (ต้องไม่มีสต็อกเหลือ)")) {
    await run(o, () => API.post(`/ricetrade/centers/${o.dataset.ccOff}/deactivate`, {}), "เลิกใช้แล้ว", loadCenters);
  }
});
document.getElementById("centerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const ck = (id) => document.getElementById(id).checked;
  const r = await run(e.submitter, () => API.post("/ricetrade/centers", {
    name: v("ccName"), kind: v("ccKind"), address: v("ccAddr"), province: v("ccProv"), capacity_tons: Number(v("ccCap")),
    unload_tons_per_day: v("ccUnload") === "" ? null : Number(v("ccUnload")), open_time: v("ccOpen"), close_time: v("ccClose"),
    has_weighbridge: ck("ccWeigh"), has_dryer: ck("ccDryer"), has_cleaner: ck("ccCleaner"), cross_docking: ck("ccCross"), note: v("ccNote"),
  }), (x) => `เพิ่มจุดรวบรวม ${x.name} แล้ว`, loadCenters);
  if (r) document.getElementById("centerForm").reset();
  if (e.submitter) e.submitter.disabled = false;
});

// ---------------------------------------------------------------- แปรรูป / รวม / ผสม / สีล็อต
function renderProcSources() {
  const box = document.getElementById("pcSources");
  if (!box) return;
  const proc = document.getElementById("pcProcess").value;
  const list = LOTS.filter((l) => l.status === "active" && Number(l.free_stock) > 0 && (proc !== "mill" || l.product_form === "paddy")
    && (proc === "clean" || l.quality_status !== "failed"));
  box.innerHTML = list.length ? list.map((l) => `
    <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:4px; font-size:13.5px;">
      <label style="display:inline-flex; gap:6px; align-items:center; min-width:320px;"><input type="checkbox" data-ps="${esc(l.lot_id)}" style="width:auto;">
        ${esc(l.lot_no)} · ${esc(FORM_TH[l.product_form])} ${esc(RICE_TYPE[l.rice_type] || l.rice_type)}${l.variety ? ` (${esc(l.variety)})` : ""} · ขายได้ ${num(l.free_stock)} ตัน</label>
      <input type="number" min="0.01" step="0.01" max="${Number(l.free_stock)}" placeholder="ตันที่ใช้" data-psq="${esc(l.lot_id)}" style="max-width:110px;">
    </div>`).join("") : `<div class="muted" style="font-size:13px;">ไม่มีล็อตที่ใช้ได้${proc === "mill" ? " (การสีใช้ล็อตข้าวเปลือก)" : ""}</div>`;
  procCalc();
}
function procSources() {
  return Array.from(document.querySelectorAll("[data-ps]")).filter((c) => c.checked).map((c) => ({
    lot_id: c.dataset.ps, qty: Number(document.querySelector(`[data-psq="${CSS.escape(c.dataset.ps)}"]`).value || 0),
  }));
}
function procCalc() {
  const el = document.getElementById("pcCalc");
  if (!el) return;
  const input = procSources().reduce((s, x) => s + x.qty, 0);
  const out = Number(document.getElementById("pcOutput").value || 0);
  el.innerHTML = input ? `ใช้ต้นทางรวม <strong>${num(input)}</strong> ตัน → ได้ ${num(out)} ตัน${out && out <= input ? ` · อัตราสูญเสีย <strong>${num(((input - out) / input) * 100)}%</strong>` : (out > input ? ' <span class="rt-flag">(ปริมาณที่ได้มากกว่าที่ใช้)</span>' : "")}` : "";
}
const PC_TYPES = { hom_mali: "ข้าวหอมมะลิ", pathum_thani: "ข้าวหอมปทุมธานี", white: "ข้าวขาว", glutinous: "ข้าวเหนียว", parboiled: "ข้าวนึ่ง", brown: "ข้าวกล้อง", colored: "ข้าวสี", other: "ข้าวอื่น ๆ" };
document.getElementById("pcType").innerHTML = '<option value="">— ตามล็อตต้นทาง —</option>' + Object.entries(PC_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
document.getElementById("pcProcess").addEventListener("change", renderProcSources);
document.getElementById("procForm").addEventListener("input", (e) => {
  if (e.target.closest("[data-ps],[data-psq],#pcOutput")) procCalc();
  const q = e.target.closest("[data-psq]");
  if (q && Number(q.value) > 0) document.querySelector(`[data-ps="${CSS.escape(q.dataset.psq)}"]`).checked = true;
});
document.getElementById("procForm").addEventListener("change", (e) => { if (e.target.closest("[data-ps]")) procCalc(); });
document.getElementById("procForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const r = await run(e.submitter, () => API.post("/ricetrade/lots/process", {
    process: v("pcProcess"), sources: procSources(), output_qty: Number(v("pcOutput")), rice_type: v("pcType") || undefined,
    variety: v("pcVariety"), place: v("pcPlace"), responsible: v("pcResp"), moisture_percent: v("pcMoist") === "" ? null : Number(v("pcMoist")),
    warehouse_name: v("pcWh"), warehouse_address: v("pcAddr"), province: v("pcProv"), center_id: v("pcCenter") || null, note: v("pcNote"),
  }), (x) => `สร้างล็อต ${x.lot_no} แล้ว ${num(x.on_hand)} ตัน · อัตราสูญเสีย ${num(x.loss_percent)}% — บันทึกผลตรวจคุณภาพก่อนขาย`,
  async () => { await loadLots(); await loadMarket(); await loadCenters(); });
  if (r) { document.getElementById("procForm").reset(); renderProcSources(); }
  if (e.submitter) e.submitter.disabled = false;
});

// ---------------------------------------------------------------- สายล็อต + ปุ่มบนการ์ดล็อต
function lotExtras(l) {
  const k = esc(l.lot_id);
  return {
    chips: `${l.origin_kind && l.origin_kind !== "declared" ? `<span class="rt-chip">${esc(ORIGIN_TH[l.origin_kind])}</span>` : ""}${l.center_id ? `<span class="rt-chip">🏬 ${esc(centerName(l.center_id) || "จุดรวบรวม")}</span>` : ""}${l.quality_status === "passed" ? '<span class="badge status-approved">ผ่านคุณภาพ</span>' : ""}`,
    buttons: `<button type="button" class="btn btn-ghost btn-sm" data-lot-qt="${k}">🧪 ผลตรวจ</button><button type="button" class="btn btn-ghost btn-sm" data-lot-trace="${k}">🧬 สายล็อต</button><a class="btn btn-ghost btn-sm" href="passport.html?lot=${k}" target="_blank" rel="noopener">🛂 Quality Passport</a>`,
    box: `<div data-lot-ops-box="${k}"></div>`,
  };
}
function traceHtml(t) {
  const lotLine = (x) => `${esc(x.lot_no)} · ${esc(FORM_TH[x.product_form])} ${esc(RICE_TYPE[x.rice_type] || x.rice_type)}${x.variety ? ` (${esc(x.variety)})` : ""}${x.verification === "verified" ? " ✔" : ""}`;
  const procOf = (id) => t.processes.find((p) => p.child_lot_id === id);
  const procText = (p) => (p ? `${esc(PROC_TH[p.process] || p.process)} ${num(p.input_qty)} → ${num(p.output_qty)} ตัน (สูญเสีย ${num(p.loss_percent)}%) · ${esc(p.place)} · ${esc(p.responsible)} · ${dt(p.processed_at)}` : "");
  const me = procOf(t.lot.lot_id);
  return `
    <div class="rt-sub">
      <h4>🧬 สายล็อต ${esc(t.lot.lot_no)}</h4>
      ${me ? `<div class="detail-line">สร้างจาก: ${procText(me)}</div>` : '<div class="detail-line muted">ล็อตต้นทาง (แจ้งเอง/รับเข้า)</div>'}
      ${t.sources.length ? `<div class="detail-line" style="font-weight:600;">⬆ ล็อตต้นทาง</div>${table(["ชั้น", "ล็อต", "ผู้ขาย", "ปริมาณที่ใช้ (ตัน)", "กระบวนการของล็อตนั้น"],
    t.sources.map((x) => [x.depth, lotLine(x), esc(x.supplier_name || ""), num(x.qty), procText(procOf(x.parent))]))}` : ""}
      ${t.products.length ? `<div class="detail-line" style="font-weight:600;">⬇ ล็อตที่ผลิตจากล็อตนี้</div>${table(["ชั้น", "ล็อต", "ใช้จากต้นทาง (ตัน)", "กระบวนการ"],
    t.products.map((x) => [x.depth, lotLine(x), num(x.qty), procText(procOf(x.child))]))}` : ""}
      ${testsHtml(t.tests)}
    </div>`;
}
document.getElementById("lotList").addEventListener("click", async (e) => {
  const q = e.target.closest("[data-lot-qt]");
  const tr = e.target.closest("[data-lot-trace]");
  const id = (q && q.dataset.lotQt) || (tr && tr.dataset.lotTrace);
  if (!id) return;
  const box = document.querySelector(`[data-lot-ops-box="${CSS.escape(id)}"]`);
  const mode = q ? "qt" : "trace";
  if (box.dataset.mode === mode) { box.innerHTML = ""; box.dataset.mode = ""; return; }
  box.dataset.mode = mode;
  const l = LOTS.find((x) => x.lot_id === id);
  try {
    const t = await API.get(`/ricetrade/lots/${id}/trace`);
    box.innerHTML = mode === "qt"
      ? `${t.tests.filter((x) => x.lot_id === id).length ? `<div class="rt-sub">${testsHtml(t.tests.filter((x) => x.lot_id === id))}</div>` : ""}${l.status === "active" ? qualityForm(`lot:${id}`, l.product_form, "lots", "ผู้ขายตรวจเอง (สถานะ \"ตรวจแล้ว\" ให้เฉพาะผู้ตรวจ AgroLink)") : ""}`
      : traceHtml(t);
  } catch (err) { box.innerHTML = ""; box.dataset.mode = ""; toast(errText(err), true); }
});
