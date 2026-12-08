// ระบบจัดซื้อสินค้าเกษตร F3 (grant_feed_procurement_f3.sql) — ผลตรวจคุณภาพรายเที่ยวตามข้อกำหนดของผู้ซื้อ · รับเต็ม / รับแบบมีเงื่อนไข (หัก %) /
// ปฏิเสธ · ผู้ขายตอบข้อเสนอหักราคา · รับคืนสินค้าที่ถูกปฏิเสธ · รายงานคุณภาพ · สินค้าตามสถานะ
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js / rice-ops.js (API, esc, num, money, dt, dOnly, toast, run, errText, table, badge,
// filesHtml, fileInput, uploadFiles, renderDetail, loadAllocations) ตอนถูกเรียกเท่านั้น

const QC_ERR = {
  no_quality_requirements: "ความต้องการซื้อนี้ไม่มีข้อกำหนดคุณภาพ", sample_id_required: "กรอกรหัสตัวอย่าง (Sample ID)", invalid_lot_ref: "ล็อต/แบตช์ยาวเกินไป",
  inspector_name_required: "กรอกชื่อผู้ตรวจ", measurement_required: "กรอกค่าที่ตรวจอย่างน้อย 1 ค่า",
  invalid_measurement: (e) => `ค่าที่ตรวจไม่ถูกต้อง${e.key ? ` (${e.key})` : ""}`, invalid_tested_at: "วันเวลาที่ตรวจไม่ถูกต้อง (ห้ามเป็นอนาคต)",
  invalid_sampled_at: "วันเวลาเก็บตัวอย่างต้องไม่หลังเวลาตรวจ", invalid_lab_name: "ชื่อแล็บยาวเกินไป", invalid_decision: "เลือกการตัดสิน",
  invalid_deduction_percent: "% หักราคาต้องมากกว่า 0 และน้อยกว่า 100", no_conditional_pending: "ไม่มีข้อเสนอหักราคาที่รอตอบ",
  accept_required: "เลือกยอมรับหรือไม่ยอมรับ", not_awaiting_return: "เที่ยวนี้ไม่ได้รอรับคืน", no_lot: "เที่ยวนี้ไม่ได้ส่งจากล็อตข้าว",
  supplier_only: "เฉพาะผู้ขายของเที่ยวนี้", use_commodity_inspection: "สินค้านี้ใช้แบบฟอร์มผลตรวจตามข้อกำหนดของผู้ซื้อ",
};
const SUGGEST_TH = {
  accept: ["แนะนำ: รับ", "status-approved"], conditional: ["แนะนำ: รับแบบมีเงื่อนไข", "status-pending"],
  reject: ["แนะนำ: ปฏิเสธ", "status-declined"], incomplete: ["ยังตรวจค่าบังคับไม่ครบ", "status-pending"],
};
const LINE_TH = { ok: "", deduct: "หัก", negotiate: "นอกเกณฑ์", reject: "เกินเกณฑ์ปฏิเสธ", not_measured: "ไม่ได้ตรวจ" };
const QE_KIND_TH = {
  inspection: "บันทึกผลตรวจ", accepted: "ผู้ซื้อรับเต็ม", conditional_proposed: "ผู้ซื้อเสนอรับแบบมีเงื่อนไข", conditional_accepted: "ผู้ขายยอมรับการหักราคา",
  conditional_declined: "ผู้ขายไม่ยอมรับการหักราคา", rejected: "ผู้ซื้อปฏิเสธคุณภาพ", disputed: "ผู้ซื้อโต้แย้ง", returned: "ผู้ขายรับคืนสินค้า",
};
const qcEl = (n, k) => document.querySelector(`[data-qc="${n}"][data-k="${CSS.escape(k)}"]`);
const qcRange = (q) => [q.min != null ? `≥ ${num(q.min, 3)}` : "", q.max != null ? `≤ ${num(q.max, 3)}` : ""].filter(Boolean).join(" ");

// ---------------------------------------------------------------- ฟอร์มผลตรวจ (ต้นทาง = ผู้ขาย · ปลายทาง = ผู้ซื้อ)
function inspectionForm(x, reqs, side, reload) {
  const k = `qc:${x.delivery_id}`;
  return `
    <div class="rt-sub">
      <h4>🧪 ${side === "origin" ? "ผลตรวจต้นทาง (ก่อนส่ง / COA)" : "ผลตรวจรับปลายทาง"} — ตามข้อกำหนดของผู้ซื้อ</h4>
      <div class="form-grid">
        <div class="field"><label>รหัสตัวอย่าง (Sample ID)</label><input type="text" maxlength="60" data-qc="sample" data-k="${esc(k)}"></div>
        <div class="field"><label>ล็อต / แบตช์ของผู้ขาย</label><input type="text" maxlength="80" data-qc="lot" data-k="${esc(k)}"></div>
        <div class="field"><label>เก็บตัวอย่างเมื่อ</label><input type="datetime-local" data-qc="sampled" data-k="${esc(k)}"></div>
        <div class="field"><label>ตรวจเมื่อ (ว่าง = ตอนนี้)</label><input type="datetime-local" data-qc="tested" data-k="${esc(k)}"></div>
        ${reqs.map((q) => `<div class="field"><label>${esc(q.name)}${q.unit ? ` (${esc(q.unit)})` : ""}${q.required === false ? "" : " *"}
          <span class="muted" style="font-weight:400;">${esc(qcRange(q))}</span></label>
          <input type="number" step="any" data-qm="${esc(q.key)}" data-k="${esc(k)}"></div>`).join("")}
        <div class="field"><label>ชื่อผู้ตรวจ</label><input type="text" maxlength="200" data-qc="name" data-k="${esc(k)}"></div>
        <div class="field"><label>ห้องปฏิบัติการ (ถ้ามี)</label><input type="text" maxlength="200" data-qc="lab" data-k="${esc(k)}"></div>
        <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-qc="note" data-k="${esc(k)}"></div>
        ${fileInput("data-qc", "photos", k, "ภาพตัวอย่าง")}
        ${fileInput("data-qc", "labfiles", k, "ใบรายงานผลแล็บ (รูป/PDF)", "image/*,application/pdf")}
      </div>
      <div class="detail-line muted" style="font-size:12px;">* = ค่าบังคับ · ระบบเทียบข้อกำหนดและคำนวณ % หักตามสูตรที่ผู้ซื้อประกาศไว้ — ผู้ซื้อเป็นผู้ตัดสินรับ/ปฏิเสธ</div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-qc-save="${esc(x.delivery_id)}" data-reload="${esc(reload)}">บันทึกผลตรวจ</button></div>
    </div>`;
}
async function readInspectionForm(id) {
  const k = `qc:${id}`;
  const measured = {};
  document.querySelectorAll(`[data-qm][data-k="${CSS.escape(k)}"]`).forEach((i) => { if (i.value.trim() !== "") measured[i.dataset.qm] = Number(i.value); });
  const iso = (n) => (qcEl(n, k).value ? new Date(qcEl(n, k).value).toISOString() : null);
  return {
    sample_id: qcEl("sample", k).value.trim(), lot_ref: qcEl("lot", k).value.trim(), sampled_at: iso("sampled"), tested_at: iso("tested"), measured,
    inspector_name: qcEl("name", k).value.trim(), lab_name: qcEl("lab", k).value.trim(), note: qcEl("note", k).value.trim(),
    photo_file_ids: await uploadFiles(qcEl("photos", k), "rice_quality_photo"), lab_report_file_ids: await uploadFiles(qcEl("labfiles", k), "rice_lab_report"),
  };
}
function evalLinesText(lines) {
  return (lines || []).filter((l) => l.value !== null || l.status === "not_measured").map((l) => {
    const color = { deduct: "#b45309", negotiate: "#b45309", reject: "var(--red-600, #c0392b)" }[l.status];
    const tag = LINE_TH[l.status] ? ` ${LINE_TH[l.status]}${l.status === "deduct" ? ` ${num(l.deduct, 3)}%` : ""}` : "";
    const v = l.value === null ? "" : ` ${num(l.value, 3)}${l.unit ? ` ${l.unit}` : ""}`;
    return `<span${color ? ` style="color:${color}; font-weight:600;"` : ""}>${esc(l.name)}${esc(v)}${esc(tag)}</span>`;
  }).join(" · ");
}
function inspectionsHtml(list) {
  if (!list || !list.length) return "";
  return `<div class="detail-line" style="margin-top:4px;">🧪 ผลตรวจตามข้อกำหนด</div>${list.map((i) => `
    <div class="detail-line" style="padding-left:12px;">
      <strong>${i.side === "origin" ? "ต้นทาง" : "ปลายทาง"}</strong> · ตัวอย่าง ${esc(i.sample_id)}${i.lot_ref ? ` · ล็อต ${esc(i.lot_ref)}` : ""}
      ${i.quality_class ? ` · <span class="rt-chip">ระดับ ${esc(i.quality_class)}</span>` : ""} ${badge(SUGGEST_TH, i.suggestion)}
      ${Number(i.deduction_percent) > 0 ? ` · หักตามสูตร <strong>${num(i.deduction_percent, 3)}%</strong>` : ""}
      <div class="muted" style="font-size:13px;">${evalLinesText(i.evaluation)}</div>
      <div class="muted" style="font-size:12px;">${esc(i.inspector_name)}${i.lab_name ? ` · แล็บ ${esc(i.lab_name)}` : ""} · ตรวจ ${dt(i.tested_at)}${i.note ? ` · ${esc(i.note)}` : ""}</div>
      ${i.files && i.files.length ? filesHtml(i.files) : ""}
    </div>`).join("")}`;
}

// ---------------------------------------------------------------- สรุปผลการรับ (ทุกบทบาท)
function qcStatusHtml(x) {
  const out = [];
  if (x.status === "confirmed" && x.acceptance === "conditional") out.push(`<div class="detail-line"><span class="badge status-pending">รับแบบมีเงื่อนไข</span> หักราคา <strong>${num(x.quality_deduction_percent, 3)}%</strong>${x.buyer_note ? ` — ${esc(x.buyer_note)}` : ""}</div>`);
  if (x.status === "recorded" && x.conditional_percent != null) {
    out.push(`<div class="detail-line rt-flag">⏳ ผู้ซื้อเสนอรับแบบมีเงื่อนไข หักราคา <strong>${num(x.conditional_percent, 3)}%</strong> — ${esc(x.conditional_note || "")} · รอผู้ขายตอบ</div>`);
  }
  if (x.status === "rejected") {
    out.push(`<div class="detail-line rt-flag">⛔ ปฏิเสธคุณภาพ: ${esc(x.reject_reason || "")} — ยอดนี้ไม่นับ ส่งทดแทนได้</div>`);
    out.push(x.returned_at ? `<div class="detail-line muted">↩️ ผู้ขายรับคืนแล้ว ${dt(x.returned_at)}${x.return_note ? ` · ${esc(x.return_note)}` : ""}</div>`
      : '<div class="detail-line muted">↩️ รอผู้ขายรับคืนสินค้า</div>');
  }
  return out.join("");
}
const reportBtn = (x) => `<button type="button" class="btn btn-ghost btn-sm" data-qc-report="${esc(x.delivery_id)}">📄 รายงานคุณภาพ</button>`;

// ---------------------------------------------------------------- ผู้ซื้อ: ตัดสินการรับ
function latestSuggestion(x) {
  const d = (x.inspections || []).filter((i) => i.side === "destination");
  return d.length ? d[d.length - 1] : null;
}
function decisionBox(x, opts) {
  const id = esc(x.delivery_id);
  const s = latestSuggestion(x);
  const pct = x.conditional_percent != null ? Number(x.conditional_percent) : (s && Number(s.deduction_percent) > 0 ? Number(s.deduction_percent) : "");
  return `
    <div class="rt-sub">
      <h4>✅ ตัดสินการรับสินค้า (e-POD)</h4>
      ${s ? `<div class="detail-line">ผลตรวจล่าสุด: ${badge(SUGGEST_TH, s.suggestion)}${Number(s.deduction_percent) > 0 ? ` หักตามสูตร ${num(s.deduction_percent, 3)}%` : ""}</div>` : ""}
      <div class="form-grid">
        <div class="field"><label>ชื่อผู้รับสินค้า (รับเต็ม/มีเงื่อนไข)</label><input type="text" maxlength="200" data-qd="by" data-k="${id}" value="${esc(x.received_by || "")}"></div>
        ${fileInput("data-qd", "photos", x.delivery_id, "ภาพรับสินค้า / ใบรับของที่เซ็นแล้ว")}
        <div class="field"><label>หักราคา % (รับแบบมีเงื่อนไข)</label><input type="number" min="0.01" max="99.99" step="0.01" data-qd="pct" data-k="${id}" value="${pct}"></div>
        <div class="field"><label>เหตุผล (มีเงื่อนไข / ปฏิเสธ)</label><input type="text" maxlength="500" data-qd="note" data-k="${id}" value="${esc(x.conditional_note || "")}"></div>
      </div>
      <div class="action-row">
        <button type="button" class="btn btn-approve btn-sm" data-qd-act="accept" data-id="${id}" data-r="${esc(opts.roundId)}">รับเต็ม ${num(x.quantity)} ตัน</button>
        <button type="button" class="btn btn-primary btn-sm" data-qd-act="conditional" data-id="${id}" data-r="${esc(opts.roundId)}">${x.conditional_percent != null ? "แก้ข้อเสนอหักราคา" : "รับแบบมีเงื่อนไข (หักราคา)"}</button>
        <button type="button" class="btn btn-decline btn-sm" data-qd-act="reject" data-id="${id}" data-r="${esc(opts.roundId)}">ปฏิเสธคุณภาพ</button>
      </div>
      <div class="detail-line muted" style="font-size:12px;">รับแบบมีเงื่อนไข = ผู้ขายต้องยอมรับ % หักก่อน แล้วระบบหักในใบแจ้งหนี้ค่าสินค้าให้เอง · ปฏิเสธ = ยอดนี้ไม่นับ ผู้ขายรับคืนและส่งทดแทน</div>
      ${x.weight_flag && !x.weight_reviewed_at ? '<div class="detail-line rt-flag">รับสินค้าได้หลังทีมงานตรวจน้ำหนัก — หรือปฏิเสธ/โต้แย้ง</div>' : ""}
    </div>`;
}

// ---------------------------------------------------------------- ผู้ขาย: ตอบข้อเสนอหักราคา · รับคืน
function supplierQcBox(x, opts) {
  const id = esc(x.delivery_id);
  if (x.status === "recorded" && x.conditional_percent != null) {
    return `<div class="rt-sub">
      <h4>ผู้ซื้อขอหักราคา ${num(x.conditional_percent, 3)}%</h4>
      <div class="detail-line">${esc(x.conditional_note || "")}</div>
      <div class="form-grid"><div class="field"><label>เหตุผลถ้าไม่ยอมรับ</label><input type="text" maxlength="500" data-qs="note" data-k="${id}"></div></div>
      <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-qs-resp="1" data-id="${id}">ยอมรับการหัก</button>
        <button type="button" class="btn btn-decline btn-sm" data-qs-resp="0" data-id="${id}">ไม่ยอมรับ</button></div></div>`;
  }
  if (x.status === "rejected" && !x.returned_at) {
    return `<div class="rt-sub">
      <h4>↩️ บันทึกรับคืนสินค้าที่ถูกปฏิเสธ</h4>
      <div class="form-grid"><div class="field"><label>หมายเหตุ (เช่น รับคืนเข้าคลังไหน)</label><input type="text" maxlength="500" data-qs="rnote" data-k="${id}"></div>
        ${opts.lotId ? `<div class="field"><label style="display:inline-flex; gap:6px; align-items:center; margin-top:22px;"><input type="checkbox" data-qs="tolot" data-k="${id}" style="width:auto;"> คืนยอดเข้าล็อตเดิม</label></div>` : ""}</div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-qs-return="${id}">บันทึกรับคืนแล้ว</button></div></div>`;
  }
  return "";
}

// ---------------------------------------------------------------- รายงานคุณภาพ (พิมพ์ได้)
async function openQualityReport(id) {
  const w = window.open("", "_blank");
  try {
    const r = await API.get(`/ricetrade/deliveries/${id}/quality-report`);
    const d = r.delivery;
    const res = d.status === "confirmed" ? (d.acceptance === "conditional" ? `รับแบบมีเงื่อนไข หักราคา ${num(d.quality_deduction_percent, 3)}%` : "รับเต็ม")
      : (d.status === "rejected" ? `ปฏิเสธคุณภาพ: ${d.reject_reason || ""}${d.returned_at ? ` (ผู้ขายรับคืนแล้ว ${dt(d.returned_at)})` : ""}`
        : (d.status === "disputed" ? `โต้แย้ง: ${d.buyer_note || ""}` : (d.conditional_percent != null ? `รอผู้ขายตอบข้อเสนอหัก ${num(d.conditional_percent, 3)}%` : "รอตรวจรับ")));
    const rows = (arr) => arr.map((c) => `<tr>${c.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("");
    const reqRule = (q) => [q.deduct_percent != null ? `หัก ${num(q.deduct_percent, 3)}%/หน่วย` : "", q.reject_deviation != null ? `ปฏิเสธเมื่อเกิน > ${num(q.reject_deviation, 3)}` : ""].filter(Boolean).join(", ");
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><title>รายงานคุณภาพ ${esc(r.round.po_number || r.round.round_no)}</title>
      <style>body{font-family:'Sarabun','Noto Sans Thai',sans-serif;margin:28px;color:#1f2937;font-size:14px}h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:20px 0 6px}
      table{border-collapse:collapse;width:100%;margin:4px 0}td,th{border:1px solid #d1d5db;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f3f4f6}
      .muted{color:#6b7280}.box{border:1px solid #d1d5db;border-radius:8px;padding:10px 14px;margin:8px 0}@media print{button{display:none}}</style></head><body>
      <button onclick="window.print()" style="float:right">พิมพ์</button>
      <h1>รายงานคุณภาพ (Quality Inspection Report)</h1>
      <div class="muted">AgroLink · ออกเมื่อ ${dt(r.generated_at)}</div>
      <div class="box">สินค้า <strong>${esc(r.round.commodity_name || r.round.product_description)}</strong>${r.round.grade ? ` · ${esc(r.round.grade)}` : ""} ·
        ความต้องการซื้อ ${esc(r.round.round_no)} · ใบสั่งซื้อ ${esc(r.round.po_number || "-")}<br>
        ผู้ขาย ${esc(r.round.supplier_name)} → ผู้ซื้อ ${esc(r.round.buyer_name)}<br>
        เที่ยวส่งมอบ ${dOnly(d.delivered_on)} · ${num(d.quantity)} ตัน${d.lot_no ? ` · ล็อต ${esc(d.lot_no)}${d.manufactured_on ? ` (ผลิต ${dOnly(d.manufactured_on)})` : ""}` : ""}${d.vehicle_plate ? ` · ทะเบียน ${esc(d.vehicle_plate)}` : ""}${d.received_by ? ` · ผู้รับสินค้า ${esc(d.received_by)}` : ""}<br>
        <strong>ผลการรับ: ${esc(res)}</strong></div>
      <h2>ข้อกำหนดคุณภาพของผู้ซื้อ</h2>
      <table><tr><th>ค่าที่ตรวจ</th><th>หน่วย</th><th>เกณฑ์</th><th>บังคับ</th><th>สูตรหัก / ปฏิเสธ</th></tr>
        ${rows(r.requirements.map((q) => [esc(q.name), esc(q.unit || ""), esc(qcRange(q) || "แจ้งค่า"), q.required === false ? "ไม่" : "ใช่", esc(reqRule(q) || "-")]))}</table>
      <h2>ผลตรวจ</h2>
      ${r.inspections.length ? r.inspections.map((i) => `<div class="box"><strong>${i.side === "origin" ? "ต้นทาง (ผู้ขาย)" : "ปลายทาง (ผู้ซื้อ)"}</strong> · ตัวอย่าง ${esc(i.sample_id)}${i.lot_ref ? ` · ล็อต ${esc(i.lot_ref)}` : ""}
        · ${esc(i.inspector_name)} (${esc(i.inspector_org)})${i.lab_name ? ` · แล็บ ${esc(i.lab_name)}` : ""}<br>
        <span class="muted">เก็บตัวอย่าง ${i.sampled_at ? dt(i.sampled_at) : "-"} · ตรวจ ${dt(i.tested_at)}</span>
        <table><tr><th>ค่าที่ตรวจ</th><th>ผล</th><th>เกณฑ์</th><th>เกิน/ขาด</th><th>สถานะ</th></tr>
        ${rows((i.evaluation || []).map((l) => [esc(l.name), l.value === null ? "-" : num(l.value, 3), esc(qcRange(l) || "-"), l.deviation ? num(l.deviation, 3) : "-",
    esc(LINE_TH[l.status] || "ผ่าน") + (l.status === "deduct" ? ` ${num(l.deduct, 3)}%` : "")]))}</table>
        ระดับ ${esc(i.quality_class || "-")} · ${esc((SUGGEST_TH[i.suggestion] || [i.suggestion])[0])}${Number(i.deduction_percent) > 0 ? ` · หักตามสูตร ${num(i.deduction_percent, 3)}%` : ""}${i.note ? `<br>${esc(i.note)}` : ""}</div>`).join("")
    : '<div class="muted">ยังไม่มีผลตรวจตามข้อกำหนด</div>'}
      ${r.tickets.length ? `<h2>ใบชั่งน้ำหนัก</h2><table><tr><th>ฝั่ง</th><th>เลขที่</th><th>เครื่องชั่ง</th><th>สุทธิ (กก.)</th><th>เวลา</th></tr>
        ${rows(r.tickets.map((t) => [t.side === "origin" ? "ต้นทาง" : "ปลายทาง", esc(t.ticket_no), esc(t.weighbridge || "-"), num(t.net_kg, 0), dt(t.weighed_at)]))}</table>
        ${d.weight_diff_percent != null ? `<div class="muted">น้ำหนักต่างกัน ${num(d.weight_diff_percent, 3)}%</div>` : ""}` : ""}
      <h2>ประวัติการตรวจและผู้อนุมัติ</h2>
      <table><tr><th>เวลา</th><th>ขั้นตอน</th><th>ผู้ดำเนินการ</th><th>รายละเอียด</th></tr>
        ${rows(r.events.map((e) => [dt(e.at), esc(QE_KIND_TH[e.kind] || e.kind), `${esc(e.actor_org || "")}${e.actor_name ? ` · ${esc(e.actor_name)}` : ""}`,
    esc([e.detail.sample_id && `ตัวอย่าง ${e.detail.sample_id}`, e.detail.percent != null && `${e.detail.percent}%`, e.detail.deduction_percent > 0 && `หักตามสูตร ${e.detail.deduction_percent}%`,
      e.detail.note, e.detail.to_lot && "คืนเข้าล็อต"].filter(Boolean).join(" · "))]))}</table>
      </body></html>`);
    w.document.close();
  } catch (err) { w.close(); toast(errText(err), true); }
}

// ---------------------------------------------------------------- เหตุการณ์คลิก
document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-qc-save]"))) {
    const id = b.dataset.qcSave;
    await run(b, async () => API.post(`/ricetrade/deliveries/${id}/inspections`, await readInspectionForm(id)),
      (r) => `บันทึกผลตรวจแล้ว — ${(SUGGEST_TH[r.suggestion] || [r.suggestion])[0]}${r.deduction_percent > 0 ? ` (หักตามสูตร ${num(r.deduction_percent, 3)}%)` : ""}`,
      () => reloadBy(b.dataset.reload));
  } else if ((b = e.target.closest("[data-qd-act]"))) {
    const id = b.dataset.id;
    const act = b.dataset.qdAct;
    const v = (n) => document.querySelector(`[data-qd="${n}"][data-k="${CSS.escape(id)}"]`);
    const body = { decision: act, note: v("note").value.trim() };
    if (act !== "reject") {
      body.received_by = v("by").value.trim();
      if (!body.received_by) { toast(OPS_ERR.received_by_required || "กรอกชื่อผู้รับสินค้า", true); return; }
    }
    if (act === "conditional") body.deduction_percent = Number(v("pct").value);
    if (act !== "accept" && !body.note) { toast("กรอกเหตุผล", true); return; }
    if (act === "reject" && !confirm("ปฏิเสธคุณภาพของเที่ยวนี้? ยอดนี้จะไม่นับ และผู้ขายต้องรับคืน/ส่งทดแทน")) return;
    await run(b, async () => API.post(`/ricetrade/deliveries/${id}/decision`, { ...body, photo_file_ids: await uploadFiles(v("photos"), "rice_pod_photo") }),
      { accept: "รับสินค้าแล้ว (e-POD)", conditional: "ส่งข้อเสนอหักราคาให้ผู้ขายแล้ว", reject: "บันทึกการปฏิเสธแล้ว" }[act], () => renderDetail(b.dataset.r));
  } else if ((b = e.target.closest("[data-qs-resp]"))) {
    const id = b.dataset.id;
    const accept = b.dataset.qsResp === "1";
    const note = document.querySelector(`[data-qs="note"][data-k="${CSS.escape(id)}"]`).value.trim();
    if (!accept && !note) { toast("กรอกเหตุผลที่ไม่ยอมรับ", true); return; }
    await run(b, () => API.post(`/ricetrade/deliveries/${id}/conditional-response`, { accept, note }),
      accept ? "ยอมรับการหักราคาแล้ว — ผู้ซื้อรับสินค้าแล้ว" : "แจ้งผู้ซื้อว่าไม่ยอมรับแล้ว", loadAllocations);
  } else if ((b = e.target.closest("[data-qs-return]"))) {
    const id = b.dataset.qsReturn;
    const tl = document.querySelector(`[data-qs="tolot"][data-k="${CSS.escape(id)}"]`);
    await run(b, () => API.post(`/ricetrade/deliveries/${id}/return`, {
      note: document.querySelector(`[data-qs="rnote"][data-k="${CSS.escape(id)}"]`).value.trim(), to_lot: !!(tl && tl.checked),
    }), "บันทึกรับคืนแล้ว", loadAllocations);
  } else if ((b = e.target.closest("[data-qc-report]"))) {
    await openQualityReport(b.dataset.qcReport);
  }
});

// ---------------------------------------------------------------- สินค้าตามสถานะ
async function loadStockStatus(elId, side) {
  const el = document.getElementById(elId);
  if (!el) return;
  try {
    const r = await API.get("/ricetrade/stock-status");
    const s = r[side];
    if (!s || !s.commodities.length) { el.innerHTML = '<div class="empty-state">ยังไม่มีสัญญาซื้อขาย</div>'; return; }
    const t = (n) => (Number(n) ? num(n) : '<span class="muted">0</span>');
    const ded = (x) => (x.avg_deduction_percent ? `<div class="muted" style="font-size:12px;">หักเฉลี่ย ${num(x.avg_deduction_percent)}%</div>` : "");
    const rej = (x) => `${t(x.rejected_unreturned)}${Number(x.rejected_returned) ? `<div class="muted" style="font-size:12px;">รับคืนแล้ว ${num(x.rejected_returned)}</div>` : ""}`;
    el.innerHTML = side === "supplier"
      ? table(["สินค้า", "พร้อมขาย (ประกาศ)", "ผูกพันรอส่ง", "ระหว่างขนส่ง", "ส่งมอบแล้ว", "ถูกปฏิเสธ รอรับคืน"], s.commodities.map((x) => [
        esc(x.name_th), `${t(x.available)}${Number(x.expected) ? `<div class="muted" style="font-size:12px;">+ กำลังผลิต ${num(x.expected)}</div>` : ""}`, t(x.open),
        `${t(x.in_transit)}${Number(x.conditional_pending) ? `<div class="muted" style="font-size:12px;">รอตอบหักราคา ${num(x.conditional_pending)}</div>` : ""}`,
        `${t(x.delivered)}${ded(x)}`, rej(x)]))
        + (s.rice_lots && (Number(s.rice_lots.free) || Number(s.rice_lots.reserved)) ? `<div class="detail-line muted">ล็อตข้าว: ขายได้ ${num(s.rice_lots.free)} · จองแล้ว ${num(s.rice_lots.reserved)} · ระงับ ${num(s.rice_lots.blocked)} ตัน</div>` : "")
      : table(["สินค้า", "ทำสัญญา", "ยังไม่ส่ง", "ระหว่างขนส่ง", "รับแล้ว", "ปฏิเสธ รอผู้ขายรับคืน"], s.commodities.map((x) => [
        esc(x.name_th), t(x.contracted), t(x.open), `${t(x.in_transit)}${Number(x.conditional_pending) ? `<div class="muted" style="font-size:12px;">รอผู้ขายตอบ ${num(x.conditional_pending)}</div>` : ""}`,
        `${t(x.delivered)}${Number(x.delivered_conditional) ? `<div class="muted" style="font-size:12px;">มีเงื่อนไข ${num(x.delivered_conditional)}</div>` : ""}${ded(x)}`, rej(x)]));
    el.insertAdjacentHTML("beforeend", '<div class="detail-line muted" style="font-size:12px;">หน่วย: ตัน · ยอดที่ถูกปฏิเสธ/โต้แย้งไม่นับเป็นส่งมอบ และนับกลับเป็น "ยังไม่ส่ง"</div>');
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
