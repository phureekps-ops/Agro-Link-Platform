// Rice Procurement SDS R4 — ทีมพนักงาน · ผลจัดสรรแนะนำจากเจ้าหน้าที่จัดซื้อ AgroLink · ผู้ตรวจคุณภาพภายนอก (backend/src/routes/riceRoles.js)
// โหลดหลัง rice-settle.js ก่อน dashboard.js — ใช้ตัวช่วยของ dashboard.js (API, ME, esc, num, money, dOnly, dt, toast, errText, run, table, badge) ตอนถูกเรียกเท่านั้น
// Quality Passport ของล็อตเปิดที่ passport.html?lot=

const RO_ERR = {
  invalid_full_name: "ชื่อ-นามสกุล 3–120 ตัวอักษร", invalid_national_id: "เลขบัตรประชาชนต้องมี 13 หลัก", invalid_role_code: "เลือกบทบาท",
  staff_exists: "มีพนักงานเลขบัตรนี้ในทีมแล้ว", team_limit: (b) => `ทีมมีได้สูงสุด ${b.max} คน`, staff_not_found: "ไม่พบพนักงาน", staff_inactive: "พนักงานนี้ออกจากทีมแล้ว",
  owner_only: "เฉพาะบัญชีองค์กรเท่านั้น", staff_permission_denied: "บทบาทของท่านทำรายการนี้ไม่ได้ — ติดต่อผู้ดูแลบัญชีองค์กร",
  staff_member_inactive: "บัญชีพนักงานนี้ถูกปิดแล้ว", staff_role_not_allowed: "บัญชีพนักงานนี้ไม่มีสิทธิ์ในระบบจัดซื้อ",
  recommendation_not_pending: "ร่างนี้ถูกใช้/แทนที่ไปแล้ว — โหลดใหม่", recommendation_not_found: "ไม่พบร่างผลจัดสรร", round_not_allocating: "รอบนี้ไม่ได้อยู่ระหว่างจัดสรร",
  inspector_required: "เลือกผู้ตรวจ", target_required: "เลือกล็อตหรือเที่ยวส่งมอบ 1 รายการ", scope_required: "ระบุขอบเขตการตรวจ (อย่างน้อย 5 ตัวอักษร)",
  inspector_not_verified: "ผู้ตรวจรายนี้ยังไม่ผ่านการตรวจสอบ", target_not_found: "ไม่พบล็อต/เที่ยว หรือท่านไม่มีสิทธิ์ขอตรวจ", cannot_inspect_own_request: "ขอให้ตัวเองตรวจไม่ได้",
  inspection_request_open: "มีคำขอตรวจที่ยังไม่เสร็จสำหรับรายการนี้อยู่แล้ว", request_not_found: "ไม่พบคำขอตรวจ", request_not_cancellable: "ยกเลิกได้เฉพาะก่อนผู้ตรวจรับงาน",
  request_not_open: "คำขอนี้ตอบไปแล้ว", request_not_accepted: "ต้องรับงานก่อนบันทึกผล", invalid_result: "เลือกผลการตรวจ",
  invalid_measurement_key: (b) => `ค่าที่วัด "${b.key}" ไม่อยู่ในข้อกำหนด`, invalid_measurement: "ค่าที่วัดไม่ถูกต้อง", measurements_required: "กรอกค่าที่วัดอย่างน้อย 1 ค่า",
  equipment_required: "ระบุเครื่องมือที่ใช้", calibration_required: "ระบุข้อมูลการสอบเทียบเครื่องมือ", sample_ref_required: "ระบุรหัสตัวอย่าง", inspector_name_required: "ระบุชื่อผู้ตรวจ",
  invalid_inspected_at: "วันเวลาที่ตรวจไม่ถูกต้อง (ไม่เป็นเวลาในอนาคต)", third_party_inspection_failed: (b) => `ผู้ตรวจภายนอกให้ผล ${b.result === "FAIL" ? "ไม่ผ่าน" : "ต้องตรวจซ้ำ"} (${b.request_no || ""}) — รับเต็มไม่ได้ เลือกรับแบบหักราคาหรือปฏิเสธ`,
};
const STAFF_ROLE_TH = { "rice.warehouse": "ผู้ดูแลคลัง", "rice.viewer": "ดูอย่างเดียว" };
const WH_PAGES = ["overview", "centers", "lots", "allocations", "inspection"];
const INSP_ST = {
  requested: ["รอผู้ตรวจรับงาน", "status-pending"], accepted: ["ผู้ตรวจรับงานแล้ว", "status-active"], declined: ["ผู้ตรวจปฏิเสธ", "status-declined"],
  completed: ["เสร็จแล้ว", "status-approved"], cancelled: ["ยกเลิก", "status-declined"],
};
const INSP_RES = { PASS: ["ผ่าน", "status-approved"], CONDITIONAL_PASS: ["ผ่านแบบมีเงื่อนไข", "status-pending"], FAIL: ["ไม่ผ่าน", "status-declined"], RETEST_REQUIRED: ["ต้องตรวจซ้ำ", "status-pending"] };
const LOT_PARAM_TH = { moisture: "ความชื้น %", foreign_matter: "สิ่งเจือปน %", whole_kernel: "ต้นข้าว %", broken: "ข้าวหัก %", yellow: "เมล็ดเหลือง %", damaged: "เมล็ดเสีย %", chalky: "ท้องไข่ %", red: "ข้าวแดง %", whiteness: "ความขาว", purity: "ความบริสุทธิ์ %" };
const roText = (err) => { const b = (err && err.body) || {}; const m = RO_ERR[b.error]; return m ? (typeof m === "function" ? m(b) : m) : errText(err); };
const roRun = async (btn, fn, ok, reload) => {
  if (btn) btn.disabled = true;
  try { const r = await fn(); if (ok) toast(typeof ok === "function" ? ok(r) : ok); if (reload) await reload(); return r; } catch (err) { toast(roText(err), true); if (btn) btn.disabled = false; return null; }
};
const isWarehouse = () => !!(ME && ME.staff && ME.staff.role_code === "rice.warehouse");

// ---------------------------------------------------------------- ทีมงาน (บัญชีองค์กรเท่านั้น)
async function loadTeam() {
  const el = document.getElementById("teamList");
  if (!el) return;
  try {
    const x = await API.get("/ricetrade/team");
    const active = x.team.filter((m) => m.status === "Active").length;
    el.innerHTML = `<div class="detail-line muted">ใช้งานอยู่ ${active} / ${x.max} คน</div>${x.team.length ? table(["ชื่อ", "บทบาท", "สถานะ", "เพิ่มเมื่อ", ""], x.team.map((m) => [
      `<strong>${esc(m.full_name)}</strong>`,
      m.status === "Active" ? `<select data-tm-role="${esc(m.member_id)}">${x.roles.map((r) => `<option value="${esc(r.role_code)}"${r.role_code === m.role_code ? " selected" : ""}>${esc(r.role_th)}</option>`).join("")}</select>` : esc(m.role_th),
      m.status === "Active" ? '<span class="badge status-approved">ใช้งาน</span>' : '<span class="badge status-declined">ออกจากทีมแล้ว</span>', dOnly(m.created_at),
      m.status === "Active" ? `<button type="button" class="btn btn-decline btn-sm" data-tm-off="${esc(m.member_id)}" data-name="${esc(m.full_name)}">ปิดบัญชี</button>` : "",
    ])) : '<div class="empty-state">ยังไม่มีพนักงาน — เพิ่มด้านบน</div>'}`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(roText(err))}</div>`; }
}
document.getElementById("teamForm") && document.getElementById("teamForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const name = v("tmName");
  const r = await roRun(e.submitter, () => API.post("/ricetrade/team", { full_name: name, national_id: v("tmNid"), role_code: v("tmRole") }), "เพิ่มพนักงานแล้ว", loadTeam);
  if (r) {
    document.getElementById("teamForm").reset();
    document.getElementById("tmCode").innerHTML = `<div class="panel" style="border:1px solid #f2c94c; background:#fffbea;">
      <div class="detail-line"><strong>รหัสเข้าระบบของ ${esc(name)}</strong> — แสดงครั้งเดียว ส่งให้พนักงานทางช่องทางที่ปลอดภัย</div>
      <div class="detail-line"><code style="font-size:14px; user-select:all;">${esc(r.login_code)}</code></div>
      <div class="detail-line muted">พนักงานเข้าที่หน้าเข้าสู่ระบบของพอร์ทัลนี้ด้วยรหัสนี้ (ถ้าเปิด OTP/LINE ไว้ ใช้รหัสครั้งแรกเพื่อผูกเบอร์มือถือ/LINE ของตนเอง)</div></div>`;
  }
  if (e.submitter) e.submitter.disabled = false;
});
document.getElementById("teamList") && document.getElementById("teamList").addEventListener("change", async (e) => {
  const s = e.target.closest("[data-tm-role]");
  if (!s) return;
  await roRun(null, () => API.post(`/ricetrade/team/${s.dataset.tmRole}/role`, { role_code: s.value }), "เปลี่ยนบทบาทแล้ว", loadTeam);
});
document.getElementById("teamList") && document.getElementById("teamList").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tm-off]");
  if (!b || !confirm(`ปิดบัญชีของ ${b.dataset.name}? พนักงานจะเข้าระบบไม่ได้ทันที`)) return;
  await roRun(b, () => API.post(`/ricetrade/team/${b.dataset.tmOff}/deactivate`, {}), "ปิดบัญชีแล้ว", loadTeam);
});

// ---------------------------------------------------------------- ผลจัดสรรแนะนำ (ในรายละเอียดรอบของผู้ซื้อ)
async function loadRecBox(roundId) {
  const box = document.querySelector(`[data-rec-box="${CSS.escape(roundId)}"]`);
  if (!box) return;
  try {
    const x = await API.get(`/ricetrade/rounds/${roundId}/recommendation`);
    const r = x.recommendation;
    if (!r) { box.innerHTML = ""; return; }
    box.innerHTML = `
      <div class="rt-sub" style="border:1px solid #b7d7c0; background:#f3faf5; border-radius:8px; padding:10px 12px; margin:8px 0;">
        <div class="detail-line" style="font-weight:700;">🧑‍💼 ผลจัดสรรแนะนำจากเจ้าหน้าที่จัดซื้อ AgroLink <span class="muted" style="font-weight:400;">· ${dt(r.created_at)}</span></div>
        ${table(["ผู้ขาย", "ปริมาณ", "ราคา", "ต้นทุนถึงจุดรับ"], r.lines.map((l) => [esc(l.supplier_name || "-"), num(l.quantity), `${money(l.unit_price)}${l.price_basis === "delivered" ? " (ส่งถึง)" : " (หน้าโรงสี)"}`, money(l.landed)]))}
        <div class="detail-line">รวม <strong>${num(r.total)}</strong>${r.note ? ` · หมายเหตุ: ${esc(r.note)}` : ""}</div>
        <div class="detail-line muted">เป็นข้อเสนอเท่านั้น — ใช้แล้วผลจัดสรรด้านล่างจะเปลี่ยนตามร่างนี้ และท่านยังต้องกดยืนยันผลจัดสรรเองตามปกติ</div>
        ${x.can_apply ? `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-rec-apply="${esc(r.rec_id)}" data-round="${esc(roundId)}">ใช้ร่างนี้</button>
          <button type="button" class="btn btn-ghost btn-sm" data-rec-dismiss="${esc(r.rec_id)}" data-round="${esc(roundId)}">ไม่ใช้</button></div>` : ""}
      </div>`;
  } catch (err) { box.innerHTML = ""; }
}
document.addEventListener("click", async (e) => {
  const a = e.target.closest("[data-rec-apply]");
  const d = e.target.closest("[data-rec-dismiss]");
  if (a) {
    if (!confirm("แทนผลจัดสรรที่ยังไม่ยืนยันด้วยร่างของเจ้าหน้าที่? (ยังต้องกดยืนยันผลจัดสรรเอง)")) return;
    await roRun(a, () => API.post(`/ricetrade/rounds/${a.dataset.round}/recommendation/${a.dataset.recApply}/apply`, {}), (r) => `ใช้ร่างแล้ว — รวม ${num(r.total)} · ตรวจแล้วกดยืนยันผลจัดสรร`, () => renderDetail(a.dataset.round, "exporter"));
  } else if (d) {
    const note = prompt("เหตุผลที่ไม่ใช้ (เจ้าหน้าที่จะเห็น — เว้นว่างได้)");
    if (note === null) return;
    await roRun(d, () => API.post(`/ricetrade/rounds/${d.dataset.round}/recommendation/${d.dataset.recDismiss}/dismiss`, { note }), "บันทึกว่าไม่ใช้แล้ว", () => loadRecBox(d.dataset.round));
  }
});

// ---------------------------------------------------------------- ผู้ตรวจคุณภาพภายนอก
let INSP = { requests: [], is_inspector: false };
let INSP_TARGETS = null;
async function initInspectionForm() {
  const f = document.getElementById("inspForm");
  if (!f || isWarehouse() || (ME && ME.staff) || !(ME.roles.supplier || ME.roles.exporter)) { if (f) f.closest("[data-insp-form-wrap]").style.display = "none"; return; }
  try {
    const [ins, t] = await Promise.all([API.get("/ricetrade/inspectors"), API.get("/ricetrade/inspection-targets")]);
    INSP_TARGETS = t;
    document.getElementById("inspWho").innerHTML = ins.length ? ins.map((o) => `<option value="${esc(o.org_id)}">${esc(o.org_name)}</option>`).join("") : '<option value="">— ยังไม่มีผู้ตรวจที่ผ่านการตรวจสอบ —</option>';
    renderInspTargets();
  } catch (err) { toast(roText(err), true); }
}
function renderInspTargets() {
  const kind = document.getElementById("inspKind").value;
  const t = INSP_TARGETS || { lots: [], deliveries: [] };
  const opts = kind === "lot"
    ? t.lots.map((l) => `<option value="${esc(l.lot_id)}">${esc(l.lot_no)} · ${esc(RICE_TYPE[l.rice_type] || l.rice_type || "")} ${esc(l.variety || "")} · ${num(l.on_hand)} ตัน · ${l.side === "supplier" ? "ล็อตของท่าน" : `ของ ${esc(l.supplier_name)}`}</option>`)
    : t.deliveries.map((d) => `<option value="${esc(d.delivery_id)}">${dOnly(d.delivered_on)} · ${esc(d.po_number || d.round_no)} · ${num(d.quantity)} ${esc(d.quantity_unit || "ตัน")} · ${d.side === "supplier" ? `ส่งให้ ${esc(d.buyer_name)}` : `จาก ${esc(d.supplier_name)}`}</option>`);
  document.getElementById("inspTarget").innerHTML = opts.length ? opts.join("") : '<option value="">— ไม่มีรายการ —</option>';
}
document.getElementById("inspKind") && document.getElementById("inspKind").addEventListener("change", renderInspTargets);
document.getElementById("inspForm") && document.getElementById("inspForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const body = { inspector_org_id: v("inspWho"), scope: v("inspScope"), inspection_location: v("inspLoc") || null };
  body[v("inspKind") === "lot" ? "lot_id" : "delivery_id"] = v("inspTarget");
  const r = await roRun(e.submitter, () => API.post("/ricetrade/inspection-requests", body), (x) => `ส่งคำขอ ${x.request_no} แล้ว — รอผู้ตรวจรับงาน`, loadInspections);
  if (r) { document.getElementById("inspScope").value = ""; document.getElementById("inspLoc").value = ""; }
  if (e.submitter) e.submitter.disabled = false;
});

function inspTarget(q) {
  return q.lot_id
    ? `ล็อต <strong>${esc(q.lot_no)}</strong> · ${esc(RICE_TYPE[q.rice_type] || q.rice_type || "")} ${esc(q.variety || "")} · ${esc(q.warehouse_name || "")} จ.${esc(q.lot_province || "")}`
    : `เที่ยวส่งมอบ ${dOnly(q.delivered_on)} · ${num(q.delivery_qty)} ตัน${q.vehicle_plate ? ` · ทะเบียน ${esc(q.vehicle_plate)}` : ""} · ${esc(q.round_no || "")}`;
}
function measureKeys(q) {
  const reqs = Array.isArray(q.quality_requirements) && q.delivery_id ? q.quality_requirements : [];
  return reqs.length ? reqs.map((r) => [r.key, `${r.label || r.key}${r.unit ? ` (${r.unit})` : ""}`]) : Object.entries(LOT_PARAM_TH);
}
function resultForm(q) {
  const k = esc(q.request_id);
  const now = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16);
  return `
    <div class="rt-sub" data-insp-res-box="${k}" style="display:none; border-top:1px dashed var(--gray-300); margin-top:8px; padding-top:8px;">
      <div class="detail-line" style="font-weight:700;">บันทึกผลตรวจ</div>
      <div class="form-grid">
        ${measureKeys(q).map(([key, label]) => `<div class="field"><label>${esc(label)}</label><input type="number" step="0.01" min="0" data-ir-m="${k}" data-key="${esc(key)}"></div>`).join("")}
      </div>
      <div class="form-grid">
        <div class="field"><label>ผลการตรวจ *</label><select data-ir="result" data-k="${k}"><option value="PASS">ผ่าน (PASS)</option><option value="CONDITIONAL_PASS">ผ่านแบบมีเงื่อนไข</option><option value="FAIL">ไม่ผ่าน (FAIL)</option><option value="RETEST_REQUIRED">ต้องตรวจซ้ำ</option></select></div>
        <div class="field"><label>วันเวลาที่ตรวจ *</label><input type="datetime-local" data-ir="inspected_at" data-k="${k}" value="${now}"></div>
        <div class="field"><label>ชื่อผู้ตรวจ *</label><input type="text" maxlength="200" data-ir="inspector_name" data-k="${k}"></div>
        <div class="field"><label>รหัสตัวอย่าง *</label><input type="text" maxlength="120" data-ir="sample_ref" data-k="${k}"></div>
        <div class="field"><label>ปริมาณตัวอย่าง</label><input type="text" maxlength="60" data-ir="sample_qty" data-k="${k}" placeholder="เช่น 2 กก."></div>
        <div class="field"><label>ห้องปฏิบัติการ</label><input type="text" maxlength="200" data-ir="lab_name" data-k="${k}"></div>
        <div class="field full"><label>เครื่องมือที่ใช้ *</label><input type="text" maxlength="300" data-ir="equipment" data-k="${k}"></div>
        <div class="field full"><label>การสอบเทียบเครื่องมือ * (วันที่ / หน่วยงาน / เลขใบรับรอง)</label><input type="text" maxlength="300" data-ir="calibration" data-k="${k}"></div>
        <div class="field full"><label>หมายเหตุ</label><input type="text" maxlength="1000" data-ir="note" data-k="${k}"></div>
        <div class="field full"><label>หลักฐาน (ภาพ/PDF สูงสุด 8 ไฟล์)</label><input type="file" data-ir-files="${k}" accept="image/*,application/pdf" multiple></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-insp-save="${k}">บันทึกผล</button></div>
    </div>`;
}
function inspCard(q) {
  const k = esc(q.request_id);
  const side = q.to_me ? "งานตรวจที่ส่งถึงท่าน" : q.by_me ? "คำขอของท่าน" : "คำขอตรวจล็อตของท่านจากผู้ซื้อ";
  const res = q.result ? badge(INSP_RES, q.result) : "";
  return `
    <div class="item-card" style="grid-column:1/-1;">
      <div class="row"><span class="title">${esc(q.request_no)} — ${side}</span><span>${badge(INSP_ST, q.status)} ${res}</span></div>
      <div class="detail-line">${inspTarget(q)}</div>
      <div class="detail-line">ผู้ขอ: <strong>${esc(q.requester_name)}</strong> (${q.requester_side === "buyer" ? "ผู้ซื้อ" : "ผู้ขาย"}) · ผู้ตรวจ: <strong>${esc(q.inspector_org_name)}</strong> · ขอเมื่อ ${dt(q.created_at)}</div>
      <div class="detail-line muted">ขอบเขต: ${esc(q.scope)}${q.inspection_location ? ` · สถานที่: ${esc(q.inspection_location)}` : ""}</div>
      ${q.response_note ? `<div class="detail-line muted">ผู้ตรวจตอบ: ${esc(q.response_note)}</div>` : ""}
      ${q.status === "completed" ? `<div class="detail-line">ผล ${res} · ${Object.entries(q.measurements || {}).map(([mk, mv]) => `${esc(LOT_PARAM_TH[mk] || mk)} ${num(mv)}`).join(" · ")}${q.evaluation && q.evaluation.quality_class ? ` · ชั้นคุณภาพตามข้อกำหนด: ${esc(q.evaluation.quality_class)}` : ""}</div>
        <div class="detail-line muted">${esc(q.inspector_name || "")} · ${dt(q.inspected_at)} · ตัวอย่าง ${esc(q.sample_ref || "")}${q.sample_qty ? ` (${esc(q.sample_qty)})` : ""} · ${esc(q.equipment || "")} · สอบเทียบ: ${esc(q.calibration || "")}${q.lab_name ? ` · ${esc(q.lab_name)}` : ""}</div>
        ${q.result_note ? `<div class="detail-line muted">หมายเหตุ: ${esc(q.result_note)}</div>` : ""}${(q.file_ids || []).length ? `<div class="detail-line">${q.file_ids.map((f, i) => `<button type="button" class="btn btn-ghost btn-sm" data-file-open="${esc(f)}">📎 หลักฐาน ${i + 1}</button>`).join(" · ")}</div>` : ""}` : ""}
      <div class="action-row">
        ${q.to_me && q.status === "requested" ? `<button type="button" class="btn btn-approve btn-sm" data-insp-accept="${k}">รับงาน</button><button type="button" class="btn btn-decline btn-sm" data-insp-decline="${k}">ปฏิเสธ</button>` : ""}
        ${q.to_me && q.status === "accepted" ? `<button type="button" class="btn btn-primary btn-sm" data-insp-open="${k}">บันทึกผลตรวจ</button>` : ""}
        ${q.by_me && q.status === "requested" ? `<button type="button" class="btn btn-ghost btn-sm" data-insp-cancel="${k}">ยกเลิกคำขอ</button>` : ""}
        ${q.lot_id && (q.status === "completed" || q.to_me) ? `<a class="btn btn-ghost btn-sm" href="passport.html?lot=${esc(q.lot_id)}" target="_blank" rel="noopener">🛂 Quality Passport</a>` : ""}
      </div>
      ${q.to_me && q.status === "accepted" ? resultForm(q) : ""}
    </div>`;
}
async function loadInspections() {
  const el = document.getElementById("inspList");
  if (!el) return;
  try {
    INSP = await API.get("/ricetrade/inspection-requests");
    const todo = INSP.requests.filter((q) => q.to_me && ["requested", "accepted"].includes(q.status)).length;
    const b = document.getElementById("inspBadge");
    if (b) { b.textContent = todo ? String(todo) : ""; b.style.display = todo ? "" : "none"; }
    const inbox = INSP.requests.filter((q) => q.to_me);
    const mine = INSP.requests.filter((q) => !q.to_me);
    el.innerHTML = `
      ${INSP.is_inspector ? `<div class="section-title" style="font-size:15px;">📥 งานตรวจที่ส่งถึงท่าน (${inbox.length})</div>
        <div class="card-list">${inbox.length ? inbox.map(inspCard).join("") : '<div class="empty-state">ยังไม่มีงานตรวจ</div>'}</div>` : ""}
      ${ME.roles.supplier || ME.roles.exporter ? `<div class="section-title" style="font-size:15px; margin-top:14px;">📤 คำขอตรวจของท่าน / ล็อตของท่าน (${mine.length})</div>
        <div class="card-list">${mine.length ? mine.map(inspCard).join("") : '<div class="empty-state">ยังไม่มีคำขอตรวจ</div>'}</div>` : ""}`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(roText(err))}</div>`; }
}
document.getElementById("inspList") && document.getElementById("inspList").addEventListener("click", async (e) => {
  const acc = e.target.closest("[data-insp-accept]");
  const dec = e.target.closest("[data-insp-decline]");
  const cancel = e.target.closest("[data-insp-cancel]");
  const open = e.target.closest("[data-insp-open]");
  const save = e.target.closest("[data-insp-save]");
  if (acc) {
    await roRun(acc, () => API.post(`/ricetrade/inspection-requests/${acc.dataset.inspAccept}/respond`, { accept: true }), "รับงานแล้ว — บันทึกผลเมื่อตรวจเสร็จ", loadInspections);
  } else if (dec) {
    const note = prompt("เหตุผลที่ปฏิเสธ (ผู้ขอจะเห็น)");
    if (!note || !note.trim()) return;
    await roRun(dec, () => API.post(`/ricetrade/inspection-requests/${dec.dataset.inspDecline}/respond`, { accept: false, note }), "ปฏิเสธงานแล้ว", loadInspections);
  } else if (cancel) {
    if (!confirm("ยกเลิกคำขอตรวจนี้?")) return;
    await roRun(cancel, () => API.post(`/ricetrade/inspection-requests/${cancel.dataset.inspCancel}/cancel`, {}), "ยกเลิกแล้ว", loadInspections);
  } else if (open) {
    const box = document.querySelector(`[data-insp-res-box="${CSS.escape(open.dataset.inspOpen)}"]`);
    if (box) box.style.display = box.style.display === "none" ? "" : "none";
  } else if (save) {
    const id = save.dataset.inspSave;
    const f = (name) => { const x = document.querySelector(`[data-ir="${name}"][data-k="${CSS.escape(id)}"]`); return x ? x.value.trim() : ""; };
    const measurements = {};
    document.querySelectorAll(`[data-ir-m="${CSS.escape(id)}"]`).forEach((i) => { if (i.value !== "") measurements[i.dataset.key] = Number(i.value); });
    const at = f("inspected_at");
    if (f("result") !== "PASS" && !confirm(`ยืนยันผล "${INSP_RES[f("result")][0]}"? ${f("result") === "FAIL" ? "ล็อต/เที่ยวนี้จะถูกบันทึกว่าไม่ผ่านคุณภาพ" : ""}`)) return;
    await roRun(save, async () => {
      const files = await uploadFiles(document.querySelector(`[data-ir-files="${CSS.escape(id)}"]`), "rice_inspection_evidence");
      return API.post(`/ricetrade/inspection-requests/${id}/result`, {
        result: f("result"), measurements, inspected_at: at ? new Date(`${at}:00+07:00`).toISOString() : "", inspector_name: f("inspector_name"),
        sample_ref: f("sample_ref"), sample_qty: f("sample_qty"), lab_name: f("lab_name"), equipment: f("equipment"), calibration: f("calibration"), note: f("note"), file_ids: files,
      });
    }, "บันทึกผลตรวจแล้ว — ผู้ขอและเจ้าของล็อตเห็นผลทันที", loadInspections);
  }
});
