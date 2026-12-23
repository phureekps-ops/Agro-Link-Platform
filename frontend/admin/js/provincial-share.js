// ส่วนแบ่งรายได้พันธมิตรจังหวัด — ส่วนกลาง (backend /admin/provincial/share-rules · /statements · grant_provincial_agent_p2.sql)
// อัตรา % ต่อประเภทรายได้ (ทั่วไป + เฉพาะพันธมิตรตามสัญญา) · ใบแจ้งยอดรายเดือน: ออก/คำนวณใหม่ → ปรับยอด → อนุมัติ → บันทึกการโอน · ยกเลิกแล้วออกใหม่
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function provincialShare() {
  const el = document.getElementById("provincialShare");
  if (!el) return;
  const ST = { draft: ["ร่าง", "status-pending"], approved: ["อนุมัติแล้ว รอโอน", "status-active"], paid: ["โอนแล้ว", "status-approved"], void: ["ยกเลิก", "status-declined"] };
  const KIND = { share: "ส่วนแบ่ง", reversal: "หักคืน", manual: "ปรับยอด" };
  const SIDE = { buyer: "ฝั่งผู้ซื้อ", seller: "ฝั่งผู้ขาย" };
  const ERR = { rule_in_use: "อัตรานี้ถูกใช้ในใบแจ้งยอดที่อนุมัติแล้ว — ตั้งอัตราใหม่ให้มีผลเดือนถัดไปแทน", base_rule_required: "อัตราทั่วไปแถวแรกปิดไม่ได้ (ตั้งเป็น 0% แทน)",
    agent_not_found: "ไม่พบ CEO จังหวัด", statement_locked: "ใบแจ้งยอดนี้อนุมัติแล้ว แก้ไม่ได้", statement_not_draft: "ใบนี้ไม่ใช่ร่างแล้ว", negative_total: "ยอดรวมติดลบ — ปรับยอดหรือรวมกับรอบถัดไป",
    statement_not_approved: "ต้องอนุมัติก่อนบันทึกการโอน", nothing_to_pay: "ยอดเป็นศูนย์ ไม่ต้องโอน", statement_not_voidable: "ใบที่โอนแล้วยกเลิกไม่ได้", invalid_input: "ข้อมูลไม่ถูกต้อง" };
  const FIELD = { revenue_type: "ประเภทรายได้", share_percent: "อัตรา %", effective_from: "เดือนที่เริ่มใช้", period: "เดือน", amount: "จำนวนเงิน", note: "เหตุผล",
    paid_on: "วันที่โอน", bank_ref: "เลขอ้างอิงการโอน", evidence_url: "ลิงก์หลักฐาน (https://)", reason: "เหตุผลที่ยกเลิก" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const bkk = () => new Date(Date.now() + 7 * 3600e3);
  const lastMonth = () => { const d = bkk(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
  let period = lastMonth();
  let open = null;

  async function load() {
    try {
      const [rs, ag, st] = await Promise.all([
        AgroLinkAdminAPI.get("/admin/provincial/share-rules"),
        AgroLinkAdminAPI.get("/admin/provincial/agents"),
        AgroLinkAdminAPI.get(`/admin/provincial/statements?period=${period}`),
      ]);
      const label = Object.fromEntries(rs.types.map((x) => [x.revenue_type, x.label]));
      const general = rs.rules.filter((r) => !r.agent_org_id);
      const overrides = rs.rules.filter((r) => r.agent_org_id);
      const nowRate = (type) => general.filter((r) => r.revenue_type === type && r.effective_from <= rs.current_month).pop();
      const ruleRow = (r) => `<tr style="border-top:1px solid #eef0ee;"><td style="padding:5px 6px;">${escapeHtml(r.agent_name || "ทั่วไป (ทุก CEO จังหวัด)")}</td><td>${escapeHtml(label[r.revenue_type] || r.revenue_type)}</td>
        <td style="text-align:right;">${r.share_percent}%</td><td>${escapeHtml(r.effective_from)}${r.effective_from > rs.current_month ? ' <span class="badge status-pending">ล่วงหน้า</span>' : ""}</td>
        <td class="muted" style="font-size:12px;">${escapeHtml(r.note || "")}${r.in_use ? " · ใช้ในใบที่อนุมัติแล้ว" : ""}</td>
        <td>${r.is_base ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-off="${r.rule_id}">ปิด</button>`}</td></tr>`;
      el.innerHTML = `
        <div class="section-title" style="font-size:16px;">💰 อัตราส่วนแบ่งรายได้ CEO จังหวัด</div>
        <p class="muted" style="font-size:12.5px; margin:-4px 0 8px;">คิดจากค่าธรรมเนียมที่ AgroLink ได้รับเงินแล้ว ของสมาชิกทุกรายในจังหวัด ระหว่างที่ CEO จังหวัดถือเขต (ช่วงที่เขตถูกระงับไม่นับ) · บริการที่แบ่งสองฝั่ง คูณอัตรานี้กับส่วนของแต่ละฝั่ง ·
          แต่ละรายการใช้อัตราที่มีผล ณ เดือนที่ได้รับเงิน · อัตราเฉพาะ CEO จังหวัด (ตามสัญญา) ใช้แทนอัตราทั่วไป · ค่าแพ็กเกจสหกรณ์ยังไม่มีบันทึกยอดเงินในระบบ จึงยังไม่นับ</p>
        <div class="summary-grid" style="margin-bottom:10px;">${rs.types.map((x) => { const r = nowRate(x.revenue_type); return `<div class="stat-card"><div class="label">${escapeHtml(x.label)}</div><div class="value">${r ? r.share_percent : 0}%</div><div class="sub">อัตราทั่วไปเดือนนี้</div></div>`; }).join("")}</div>
        <div class="panel" style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13.5px;" id="psRules">
          <thead><tr style="text-align:left; color:var(--gray-500);"><th style="padding:5px 6px;">ใช้กับ</th><th>ประเภทรายได้</th><th style="text-align:right;">อัตรา</th><th>เริ่มใช้ (เดือน)</th><th>หมายเหตุ</th><th></th></tr></thead>
          <tbody>${general.map(ruleRow).join("")}${overrides.map(ruleRow).join("")}</tbody></table>
          <div class="form-grid" style="margin-top:10px;">
            <div class="field"><label>ใช้กับ</label><select id="psAgent"><option value="">ทั่วไป (ทุก CEO จังหวัด)</option>${ag.agents.filter((a) => a.ready).map((a) => `<option value="${a.org_id}">${escapeHtml(a.org_name)}</option>`).join("")}</select></div>
            <div class="field"><label>ประเภทรายได้</label><select id="psType">${rs.types.map((x) => `<option value="${x.revenue_type}">${escapeHtml(x.label)}</option>`).join("")}</select></div>
            <div class="field"><label>อัตรา %</label><input id="psPct" type="number" min="0" max="100" step="0.01" placeholder="เช่น 10"></div>
            <div class="field"><label>เริ่มใช้เดือน</label><input id="psFrom" type="month" value="${rs.current_month}"></div>
            <div class="field"><label>หมายเหตุ/เลขสัญญา</label><input id="psNote" maxlength="300"></div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="psSave">บันทึกอัตรา</button></div>

        <div class="section-title" style="font-size:16px; margin-top:18px;">🧾 ใบแจ้งยอดรายเดือน</div>
        <div class="filter-bar"><div class="field"><label>เดือน</label><input type="month" id="psPeriod" value="${period}" max="${rs.current_month}"></div>
          <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="psGen">ออก/คำนวณใบแจ้งยอดทุก CEO จังหวัด</button></div></div>
        <p class="muted" style="font-size:12.5px; margin:-4px 0 8px;">ใบร่างคำนวณใหม่ได้ทุกเมื่อ (รายการปรับยอดคงอยู่) · ค่าธรรมเนียมที่ยืนยันย้อนหลังหลังใบเดือนก่อนอนุมัติแล้วจะเข้าใบเดือนถัดไป ·
          ใบที่อนุมัติแล้วแก้ไม่ได้ — ยกเลิกแล้วออกใหม่ได้ก่อนโอน</p>
        <div class="panel" style="overflow-x:auto;">${st.statements.length ? `<table style="width:100%; border-collapse:collapse; font-size:13.5px;" id="psList">
          <thead><tr style="text-align:left; color:var(--gray-500);"><th style="padding:5px 6px;">CEO จังหวัด</th><th>เลขที่</th><th>สถานะ</th><th style="text-align:right;">ฐาน (บาท)</th><th style="text-align:right;">ส่วนแบ่ง (บาท)</th><th style="text-align:right;">รายการ</th><th></th></tr></thead>
          <tbody>${st.statements.map((s) => `<tr style="border-top:1px solid #eef0ee;"><td style="padding:5px 6px;">${escapeHtml(s.agent_name)}</td><td>${escapeHtml(s.statement_no)}</td>
            <td><span class="badge ${ST[s.status][1]}">${ST[s.status][0]}</span></td><td style="text-align:right;">${baht(s.base_total)}</td><td style="text-align:right;"><strong>${baht(s.share_total)}</strong></td>
            <td style="text-align:right;">${s.line_count}</td><td><button type="button" class="btn btn-ghost btn-sm" data-open="${s.statement_id}">${open === s.statement_id ? "ปิด" : "ดู/จัดการ"}</button></td></tr>
            ${open === s.statement_id ? `<tr><td colspan="7" id="psDetail" style="padding:8px 6px 14px;"><div class="loading-line">กำลังโหลด…</div></td></tr>` : ""}`).join("")}</tbody></table>`
    : '<div class="detail-line muted">ยังไม่มีใบแจ้งยอดของเดือนนี้ — กด "ออก/คำนวณใบแจ้งยอดทุก CEO จังหวัด" (CEO จังหวัดที่ไม่มีรายการจะไม่ถูกสร้างใบ)</div>'}</div>`;
      if (open && document.getElementById("psDetail")) await detail(open);
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  async function detail(id) {
    const box = document.getElementById("psDetail");
    const d = await AgroLinkAdminAPI.get(`/admin/provincial/statements/${id}`);
    const s = d.statement;
    box.innerHTML = `
      <div class="detail-line"><strong>${escapeHtml(s.statement_no)} · ${escapeHtml(s.agent_name)} · ${escapeHtml(s.period)}</strong>
        ${s.approved_at ? ` · อนุมัติ ${new Date(s.approved_at).toLocaleString("th-TH")}` : ""}${s.status === "paid" ? ` · โอน ${escapeHtml(s.paid_on)} อ้างอิง ${escapeHtml(s.bank_ref)}${s.evidence_url ? ` · <a href="${escapeHtml(s.evidence_url)}" target="_blank" rel="noopener">หลักฐาน</a>` : ""}` : ""}
        ${s.status === "void" ? ` · ยกเลิก: ${escapeHtml(s.void_reason || "")}` : ""}</div>
      <div class="detail-line">${d.summary.groups.map((g) => `${escapeHtml(g.label)}: ฐาน ${baht(g.base_amount)} → <strong>${baht(g.share_amount)}</strong>`).join(" · ") || "ไม่มีรายการ"}</div>
      <div style="max-height:320px; overflow:auto; margin:8px 0;"><table style="width:100%; border-collapse:collapse; font-size:12.5px;" id="psLines">
        <thead><tr style="text-align:left; color:var(--gray-500);"><th>ชนิด</th><th>ประเภท/เลขที่</th><th>ผู้จ่าย</th><th>จังหวัด</th><th>รับเงิน</th><th style="text-align:right;">ฐาน</th><th style="text-align:right;">%</th><th style="text-align:right;">ส่วนแบ่ง</th><th></th></tr></thead>
        <tbody>${d.lines.map((l) => `<tr style="border-top:1px solid #f1f3f1;${l.voided ? " text-decoration:line-through; color:#9ca3af;" : ""}"><td>${KIND[l.kind]}${SIDE[l.side] ? `<div class="muted">${SIDE[l.side]}</div>` : ""}</td>
          <td>${l.kind === "manual" ? escapeHtml(l.note) : `${escapeHtml(l.revenue_type)} ${escapeHtml(l.source_no || "")}`}</td><td>${escapeHtml(l.payer_name || "")}</td><td>${escapeHtml(l.province_name_th || "")}${SIDE[l.side] && l.party_name ? `<div class="muted">${escapeHtml(l.party_name)}</div>` : ""}</td>
          <td>${l.recognized_at ? new Date(l.recognized_at).toLocaleDateString("th-TH") : ""}</td><td style="text-align:right;">${l.kind === "manual" ? "" : baht(l.base_amount)}${SIDE[l.side] ? `<div class="muted">จาก ${baht(l.fee_amount)}</div>` : ""}</td>
          <td style="text-align:right;">${l.share_percent === null ? "" : l.share_percent}</td><td style="text-align:right;">${baht(l.share_amount)}${l.capped ? '<div class="muted">ติดเพดาน</div>' : ""}</td>
          <td>${l.kind === "manual" && s.status === "draft" ? `<button type="button" class="btn btn-ghost btn-sm" data-unadj="${l.line_id}">ลบ</button>` : ""}</td></tr>`).join("")}</tbody></table></div>
      <div class="detail-line"><strong>รวมส่วนแบ่ง ${baht(s.share_total)} บาท</strong> (ฐาน ${baht(s.base_total)} บาท)</div>
      ${s.status === "draft" ? `<div class="form-grid"><div class="field"><label>ปรับยอด (บาท, ติดลบ = หัก)</label><input id="psAdjAmt" type="number" step="0.01"></div>
          <div class="field"><label>เหตุผล</label><input id="psAdjNote" maxlength="300"></div></div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="psAdj">เพิ่มรายการปรับยอด</button>
          <button type="button" class="btn btn-ghost btn-sm" data-regen="${s.agent_org_id}">คำนวณใหม่</button>
          <button type="button" class="btn btn-approve btn-sm" id="psApprove">อนุมัติใบแจ้งยอด</button></div>` : ""}
      ${s.status === "approved" ? `<div class="form-grid"><div class="field"><label>วันที่โอน</label><input id="psPaidOn" type="date" value="${bkk().toISOString().slice(0, 10)}"></div>
          <div class="field"><label>เลขอ้างอิงการโอน</label><input id="psRef" maxlength="120"></div>
          <div class="field"><label>ลิงก์หลักฐาน (ไม่บังคับ)</label><input id="psEv" maxlength="500" placeholder="https://"></div></div>
        <button type="button" class="btn btn-approve btn-sm" id="psPaid">บันทึกว่าโอนแล้ว</button>` : ""}
      ${["draft", "approved"].includes(s.status) ? `<div class="action-row" style="margin-top:8px;"><input id="psVoidReason" maxlength="300" placeholder="เหตุผลที่ยกเลิกใบ" style="max-width:280px;">
        <button type="button" class="btn btn-decline btn-sm" id="psVoid">ยกเลิกใบแจ้งยอด</button></div>` : ""}`;
  }

  const val = (id) => (document.getElementById(id) || {}).value || "";
  async function act(fn, msg) {
    try { await fn(); if (msg) toast(msg); await load(); } catch (err) { toast(errText(err), true); }
  }

  el.addEventListener("change", (e) => {
    if (e.target.id === "psPeriod" && e.target.value) { period = e.target.value; open = null; load(); }
  });
  el.addEventListener("click", (e) => {
    const t = e.target;
    if (t.id === "psSave") {
      act(() => AgroLinkAdminAPI.post("/admin/provincial/share-rules", { agent_org_id: val("psAgent") || null, revenue_type: val("psType"), share_percent: val("psPct"), effective_from: val("psFrom"), note: val("psNote") }), "บันทึกอัตราแล้ว");
    } else if (t.dataset.off) {
      act(() => AgroLinkAdminAPI.post(`/admin/provincial/share-rules/${t.dataset.off}/deactivate`, {}), "ปิดอัตราแล้ว");
    } else if (t.id === "psGen") {
      act(async () => {
        const r = await AgroLinkAdminAPI.post("/admin/provincial/statements/generate", { period });
        const made = r.results.filter((x) => x.statement_id && !x.locked).length;
        const locked = r.results.filter((x) => x.locked).length;
        toast(`คำนวณแล้ว ${made} ใบ${locked ? ` · อนุมัติแล้ว (ไม่เปลี่ยน) ${locked} ใบ` : ""}`);
      });
    } else if (t.dataset.open) {
      open = open === t.dataset.open ? null : t.dataset.open; load();
    } else if (t.dataset.regen) {
      act(() => AgroLinkAdminAPI.post("/admin/provincial/statements/generate", { period, agent_org_id: t.dataset.regen }), "คำนวณใหม่แล้ว");
    } else if (t.id === "psAdj") {
      act(() => AgroLinkAdminAPI.post(`/admin/provincial/statements/${open}/adjust`, { amount: val("psAdjAmt"), note: val("psAdjNote") }), "เพิ่มรายการปรับยอดแล้ว");
    } else if (t.dataset.unadj) {
      act(() => AgroLinkAdminAPI.post(`/admin/provincial/statements/${open}/adjust/${t.dataset.unadj}/remove`, {}), "ลบรายการปรับยอดแล้ว");
    } else if (t.id === "psApprove") {
      act(() => AgroLinkAdminAPI.post(`/admin/provincial/statements/${open}/approve`, {}), "อนุมัติแล้ว");
    } else if (t.id === "psPaid") {
      act(() => AgroLinkAdminAPI.post(`/admin/provincial/statements/${open}/paid`, { paid_on: val("psPaidOn"), bank_ref: val("psRef"), evidence_url: val("psEv") }), "บันทึกการโอนแล้ว");
    } else if (t.id === "psVoid") {
      act(() => AgroLinkAdminAPI.post(`/admin/provincial/statements/${open}/void`, { reason: val("psVoidReason") }), "ยกเลิกใบแจ้งยอดแล้ว");
    }
  });

  // โหลดเมื่อเปิดหน้า "พันธมิตรจังหวัด" ในแอดมิน
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
  document.addEventListener("share-policy-changed", load); // เปลี่ยนวิธีแบ่ง (share-policy.js) แล้วใบร่างถูกคำนวณใหม่
}());
