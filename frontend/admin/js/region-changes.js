// คำขอเปลี่ยนจังหวัดของสมาชิก — ส่วนกลาง (backend /admin/region-changes · /region-direct · grant_provincial_agent_p5.sql)
// อนุมัติ = มีผลตั้งแต่เวลาที่อนุมัติ (ส่วนแบ่งตัวแทน/KPI ก่อนหน้ายังนับจังหวัดเดิม) · แก้ตรงได้สำหรับข้อมูลที่ขาด/ผิด พร้อมประวัติ
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function regionChanges() {
  const el = document.getElementById("regionChanges");
  if (!el) return;
  const PROVS = typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : [];
  const DISTS = typeof TH_DISTRICTS !== "undefined" ? TH_DISTRICTS : [];
  const dist = (c) => { const d = DISTS.find((x) => x[0] === c); return d ? ` อ.${d[1]}` : ""; };
  const ST = { pending: ["รอตรวจ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ยกเลิก", "status-declined"] };
  const KIND = { organization: "องค์กร", farmer: "เกษตรกร" };
  const ERR = { request_not_pending: "คำขอนี้ตัดสินแล้ว", region_changed_since_request: "จังหวัดของสมาชิกถูกเปลี่ยนไปแล้วหลังยื่นคำขอ — ไม่อนุมัติแล้วให้ยื่นใหม่",
    no_change: "จังหวัด/อำเภอนี้เป็นค่าปัจจุบันอยู่แล้ว", pending_exists: "สมาชิกนี้มีคำขอรอตรวจอยู่ — ตัดสินคำขอนั้นก่อน", subject_not_found: "ไม่พบสมาชิก", invalid_input: "ข้อมูลไม่ถูกต้อง" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง ${b.field}` : ERR[b.error || e.message] || e.message; };
  let status = "pending";

  async function load() {
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/region-changes?status=${status}`);
      el.innerHTML = `
        <div class="section-title" style="font-size:16px; margin-top:18px;">📍 คำขอเปลี่ยนจังหวัดของสมาชิก</div>
        <p class="muted" style="font-size:12.5px; margin:-4px 0 8px;">สมาชิกยื่นที่หน้า "จังหวัดของบัญชี" · อนุมัติแล้วมีผลทันที ไม่ย้อนหลัง — ค่าธรรมเนียม/ธุรกรรมก่อนอนุมัติยังนับให้จังหวัดเดิม (ส่วนแบ่งตัวแทนและ KPI)</p>
        <div class="filter-bar"><div class="field"><label>สถานะ</label><select id="rcStatus">${["pending", "approved", "rejected", "cancelled", "all"].map((s) => `<option value="${s}" ${s === status ? "selected" : ""}>${s === "all" ? "ทั้งหมด" : ST[s][0]}</option>`).join("")}</select></div></div>
        ${d.requests.map((r) => `<div class="item-card" data-rc="${r.request_id}">
          <div class="row"><span class="title">${escapeHtml(r.subject_name)} <span class="muted">(${KIND[r.subject_type]})</span></span><span class="badge ${ST[r.status][1]}">${ST[r.status][0]}</span></div>
          <div class="detail-line"><strong>${escapeHtml(r.from_name || "ไม่ระบุ")}${escapeHtml(dist(r.from_district))}</strong> → <strong>${escapeHtml(r.to_name)}${escapeHtml(dist(r.to_district))}</strong>
            <span class="muted"> · ตัวแทน: ${escapeHtml(r.from_agent || "–")} → ${escapeHtml(r.to_agent || "–")}</span></div>
          <div class="detail-line">เหตุผล: ${escapeHtml(r.reason)}${r.evidence_url ? ` · <a href="${escapeHtml(r.evidence_url)}" target="_blank" rel="noopener noreferrer">เอกสาร</a>` : ""}</div>
          <div class="detail-line muted">ยื่นเมื่อ ${new Date(r.created_at).toLocaleString("th-TH")}${r.decided_at ? ` · ตัดสินเมื่อ ${new Date(r.decided_at).toLocaleString("th-TH")}` : ""}${r.decision_note ? ` · ${escapeHtml(r.decision_note)}` : ""}</div>
          ${r.status === "pending" ? `<div class="action-row"><input data-note="${r.request_id}" maxlength="500" placeholder="หมายเหตุ (จำเป็นเมื่อไม่อนุมัติ)" style="max-width:300px;">
            <button type="button" class="btn btn-approve btn-sm" data-ok="${r.request_id}">อนุมัติ</button>
            <button type="button" class="btn btn-decline btn-sm" data-no="${r.request_id}">ไม่อนุมัติ</button></div>` : ""}</div>`).join("")
    || '<div class="detail-line muted">ไม่มีคำขอ</div>'}
        <details style="margin-top:8px;"><summary class="muted">แก้จังหวัดของสมาชิกโดยตรง (เติมข้อมูลที่ขาด/ผิด)</summary>
          <div class="panel" style="margin-top:8px;"><div class="form-grid">
            <div class="field"><label>ประเภท</label><select id="rdType"><option value="organization">องค์กร</option><option value="farmer">เกษตรกร</option></select></div>
            <div class="field"><label>รหัสสมาชิก (org_id / farmer_id)</label><input id="rdId" maxlength="36"></div>
            <div class="field"><label>จังหวัด</label><select id="rdProv"><option value="">— เลือก —</option>${PROVS.map((x) => `<option value="${x[0]}">${escapeHtml(x[1])}</option>`).join("")}</select></div>
            <div class="field"><label>อำเภอ</label><select id="rdDist"><option value="">— ไม่ระบุ —</option></select></div>
            <div class="field"><label>เหตุผล/หลักฐาน</label><input id="rdNote" maxlength="500"></div></div>
            <button type="button" class="btn btn-primary btn-sm" id="rdSave">บันทึก (มีผลทันที)</button></div></details>`;
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  el.addEventListener("change", (e) => {
    if (e.target.id === "rcStatus") { status = e.target.value; load(); }
    if (e.target.id === "rdProv") {
      const v = e.target.value;
      document.getElementById("rdDist").innerHTML = `<option value="">— ไม่ระบุ —</option>${DISTS.filter((x) => x[2] === v).map((x) => `<option value="${x[0]}">${escapeHtml(x[1])}</option>`).join("")}`;
    }
  });
  el.addEventListener("click", async (e) => {
    const t = e.target;
    const id = t.dataset.ok || t.dataset.no;
    try {
      if (id) {
        const note = (el.querySelector(`[data-note="${id}"]`) || {}).value || "";
        await AgroLinkAdminAPI.post(`/admin/region-changes/${id}/${t.dataset.ok ? "approve" : "reject"}`, { note: note.trim() });
        toast(t.dataset.ok ? "อนุมัติแล้ว — จังหวัดใหม่มีผลตั้งแต่ตอนนี้" : "ไม่อนุมัติแล้ว"); load();
      } else if (t.id === "rdSave") {
        await AgroLinkAdminAPI.post("/admin/region-direct", { subject_type: document.getElementById("rdType").value, subject_id: document.getElementById("rdId").value.trim(),
          to_region: document.getElementById("rdProv").value, to_district: document.getElementById("rdDist").value || null, note: document.getElementById("rdNote").value.trim() });
        toast("แก้จังหวัดแล้ว (บันทึกประวัติ)"); load();
      }
    } catch (err) { toast(errText(err), true); }
  });
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
