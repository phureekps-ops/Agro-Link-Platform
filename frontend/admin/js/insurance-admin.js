// บริษัทประกันภัย — ทีมงาน (backend /admin/insurance · grant_insurance_i1.sql)
// อัตราค่าธรรมเนียม AgroLink (% ของเบี้ย) · สรุปรายบริษัท · ค่าธรรมเนียมจากบริษัท: แจ้งโอน → ยืนยัน/ตีกลับ/ยกเว้น
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function insuranceAdmin() {
  const el = document.getElementById("insuranceAdmin");
  if (!el) return;
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const day = (v) => (v ? new Date(String(v).length === 10 ? `${v}T00:00:00` : v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  const ST = { due: "status-pending", reported: "status-active", paid: "status-approved", waived: "status-declined" };
  const ERR = { note_required: "กรอกหมายเหตุ", charge_status_conflict: "สถานะเปลี่ยนไปแล้ว", invalid_input: "ข้อมูลไม่ถูกต้อง" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง ${b.field}` : ERR[b.error || e.message] || e.message; };
  let status = "reported";

  async function load() {
    let ov; let fees;
    try {
      [ov, fees] = await Promise.all([AgroLinkAdminAPI.get("/admin/insurance/overview"), AgroLinkAdminAPI.get(`/admin/insurance/fees${status ? `?status=${status}` : ""}`)]);
    } catch (err) {
      el.innerHTML = `<div class="detail-line muted">${err.status === 500 ? "ยังไม่ได้รัน grant_insurance_i1.sql บนฐานข้อมูล" : escapeHtml(errText(err))}</div>`;
      return;
    }
    const s = ov.settings;
    el.innerHTML = `
      <div class="panel"><div class="form-grid">
        <div class="field"><label>ค่าธรรมเนียม AgroLink (% ของเบี้ย)</label><input type="number" id="insPct" min="0" max="50" step="0.01" value="${s.fee_percent}"></div>
        <div class="field"><label>ครบกำหนดชำระ (วันหลังออกกรมธรรม์)</label><input type="number" id="insDays" min="1" max="120" value="${s.due_days}"></div>
        <div class="field" style="grid-column:1/-1;"><label>วิธีชำระค่าธรรมเนียม (แสดงในพอร์ทัลบริษัท)</label><input id="insIns" maxlength="1000" value="${escapeHtml(s.payment_instructions || "")}" placeholder="เช่น โอนเข้าบัญชี บจ. … ธ.… เลขที่ …"></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-approve btn-sm" id="insSave">บันทึกอัตรา</button>
        <span class="muted" style="font-size:12.5px;">มีผลกับกรมธรรม์ที่ออกหลังบันทึก · แก้ล่าสุด ${day(s.updated_at)} โดย ${escapeHtml(s.updated_by)}${Number(s.fee_percent) === 0 ? " · ตอนนี้ 0% = ยังไม่เก็บค่าธรรมเนียม" : ""}</span></div></div>
      <div class="section-title" style="font-size:16px; margin-top:16px;">สรุปรายบริษัท</div>
      ${ov.insurers.length ? `<table class="data-table" style="width:100%;"><thead><tr><th>บริษัท</th><th>KYB</th><th>แบบประกันที่เปิดรับ</th><th>ใบสมัครรอพิจารณา</th><th>กรมธรรม์คุ้มครองอยู่</th><th>เบี้ยรวม (บาท)</th><th>เคลมรอ/จ่ายแล้ว (บาท)</th><th>ค่าธรรมเนียมค้าง (บาท)</th></tr></thead><tbody>
        ${ov.insurers.map((x) => `<tr><td>${escapeHtml(x.org_name)}</td><td>${escapeHtml(x.kyb_status)}</td><td>${x.products}</td><td>${x.pending_apps}</td><td>${x.active_policies}</td><td>${baht(x.premium_total)}</td>
          <td>${x.open_claims} / ${baht(x.claims_paid)}</td><td>${baht(x.fees_outstanding)}</td></tr>`).join("")}</tbody></table>` : '<div class="detail-line muted">ยังไม่มีบริษัทประกันภัยในระบบ — สมัครที่หน้า "สมัครเป็นผู้ให้บริการ" แล้วอนุมัติ KYB</div>'}
      <div class="section-title" style="font-size:16px; margin-top:16px;">ค่าธรรมเนียมจากบริษัทประกันภัย</div>
      <div class="filter-bar"><div class="field"><label>สถานะ</label><select id="insSt">${[["reported", "แจ้งโอนแล้ว — รอตรวจ"], ["due", "ค้างชำระ"], ["paid", "ชำระแล้ว"], ["waived", "ยกเว้น"], ["", "ทั้งหมด"]]
        .map(([k, t]) => `<option value="${k}"${k === status ? " selected" : ""}>${t}</option>`).join("")}</select></div></div>
      ${fees.fees.map((f) => `<div class="item-card"><div class="row"><span class="title">${escapeHtml(f.charge_no)} · ${escapeHtml(f.insurer_name)}</span><span class="badge ${ST[f.status]}">${escapeHtml(f.status_th)}</span></div>
        <div class="detail-line">กรมธรรม์ ${escapeHtml(f.policy_no)} · จังหวัดผู้เอาประกัน ${escapeHtml(f.province_name_th || "–")} · เบี้ย ${baht(f.base_amount)} × ${baht(f.fee_percent)}% = <strong>${baht(f.fee_amount)} บาท</strong> · ครบกำหนด ${day(f.due_date)}</div>
        ${f.bank_ref ? `<div class="detail-line">แจ้งโอน ${day(f.paid_on)} · อ้างอิง ${escapeHtml(f.bank_ref)}${f.evidence_url ? ` · <a href="${escapeHtml(f.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a>` : ""}</div>` : ""}
        ${f.decision_note ? `<div class="detail-line muted">${escapeHtml(f.decision_note)}</div>` : ""}
        ${["due", "reported"].includes(f.status) ? `<div class="action-row"><input data-note="${f.charge_id}" maxlength="500" placeholder="หมายเหตุ (จำเป็นเมื่อตีกลับ/ยกเว้น)" style="max-width:280px;">
          <button type="button" class="btn btn-approve btn-sm" data-act="confirm" data-id="${f.charge_id}">ยืนยันรับเงิน</button>
          ${f.status === "reported" ? `<button type="button" class="btn btn-decline btn-sm" data-act="reject" data-id="${f.charge_id}">ตีกลับ</button>` : ""}
          <button type="button" class="btn btn-decline btn-sm" data-act="waive" data-id="${f.charge_id}">ยกเว้น</button></div>` : ""}</div>`).join("") || '<div class="detail-line muted">ไม่มีรายการ</div>'}`;
    document.getElementById("insSt").addEventListener("change", (e) => { status = e.target.value; load(); });
    document.getElementById("insSave").addEventListener("click", async () => {
      try {
        await AgroLinkAdminAPI.put("/admin/insurance/settings", { fee_percent: Number(document.getElementById("insPct").value), due_days: Number(document.getElementById("insDays").value),
          payment_instructions: document.getElementById("insIns").value.trim() || null });
        toast("บันทึกอัตราแล้ว"); load();
      } catch (err) { toast(errText(err), true); }
    });
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      const note = (el.querySelector(`[data-note="${b.dataset.id}"]`) || {}).value || "";
      try { await AgroLinkAdminAPI.post(`/admin/insurance/fees/${b.dataset.id}/${b.dataset.act}`, { note: note.trim() || null }); toast("บันทึกแล้ว"); load(); } catch (err) { toast(errText(err), true); }
    }));
  }
  document.querySelectorAll('[data-page="insurance"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
