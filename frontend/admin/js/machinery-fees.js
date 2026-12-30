// แพ็กเกจพอร์ทัลสหกรณ์ T2 — ทีมงาน (backend/src/routes/adminMachineryFees.js)
// อัตราค่าธรรมเนียมเครื่องจักรกล + ส่วนแบ่งสหกรณ์ · ยืนยัน/ไม่พบยอด/ยกเว้น ค่าธรรมเนียมผู้ให้บริการ · ส่วนแบ่งรอโอนรายสหกรณ์ → บันทึกการโอน · ประวัติการโอน
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast) · แสดงในหน้า "ค่าธรรมเนียม & ค่าสมาชิก"
(function machineryFees() {
  const el = document.getElementById("machineryFeeAdmin");
  if (!el) return;
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const ST = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอตรวจ", "status-pending"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
  const SHARE = { accrued: "ส่วนแบ่งสะสม (รอผู้ให้บริการจ่าย)", payable: "ส่วนแบ่งรอโอนให้สหกรณ์", paid: "โอนส่วนแบ่งแล้ว", void: "ไม่มีส่วนแบ่ง (ยกเว้น)" };
  const ERR = {
    invalid_fee_percent: "อัตราค่าธรรมเนียม 0–20%", invalid_coop_share_percent: "ส่วนแบ่งสหกรณ์ 0–100%", invalid_due_days: "จำนวนวัน 1–90",
    nothing_payable: "สหกรณ์นี้ไม่มีส่วนแบ่งรอโอน", invalid_paid_on: "วันที่โอนต้องไม่เกินวันนี้", invalid_bank_ref: "กรอกเลขอ้างอิงการโอน",
    charge_status_conflict: "สถานะเปลี่ยนไปแล้ว — โหลดใหม่", note_required: "ต้องระบุเหตุผล",
  };
  const errTh = (e) => ERR[e && e.message] || (e && e.message) || "";
  const shareOf = (c) => (!c.coop_org_id ? null : c.status === "waived" ? "void" : c.coop_payout_id ? "paid" : c.status === "paid" ? "payable" : "accrued");
  let loading = 0;

  async function load() {
    const my = ++loading;
    const status = document.getElementById("mfaFilter") ? document.getElementById("mfaFilter").value : "reported";
    try {
      const [s, rows, shares, payouts, ai] = await Promise.all([
        AgroLinkAdminAPI.get("/admin/machinery-fees/settings"),
        AgroLinkAdminAPI.get(`/admin/machinery-fees/charges${status ? `?status=${status}` : ""}`),
        AgroLinkAdminAPI.get("/admin/coop-fee-shares"),
        AgroLinkAdminAPI.get("/admin/coop-fee-payouts"),
        AgroLinkAdminAPI.get("/admin/machinery-fees/ai").catch(() => null),
      ]);
      if (my !== loading) return;
      render(s, rows, shares, payouts, status, ai);
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }

  // AI คัดรถให้เกษตรกรพิจารณา (lib/machineryPick.js)
  const aiPanel = (a) => (!a ? "" : `
      <div class="panel" style="margin-bottom:12px;">
        <div style="font-weight:700; margin-bottom:6px;">AI คัดเครื่องจักรกลให้เกษตรกรพิจารณา</div>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));">
          <div class="field"><label>สถานะ</label><select id="mfaAiOpen"><option value="0"${a.ai_open ? "" : " selected"}>ปิด (ระบบคัดตามเกณฑ์)</option><option value="1"${a.ai_open ? " selected" : ""}>เปิดใช้ AI</option></select></div>
          <div class="field"><label>ครั้งต่อเกษตรกรต่อวัน</label><input id="mfaAiDaily" type="number" min="1" max="100" step="1" value="${a.ai_daily}"></div>
          <div class="field"><label>งบต่อเดือน (ดอลลาร์สหรัฐ)</label><input id="mfaAiBudget" type="number" min="0" max="1000" step="0.5" value="${a.ai_budget_usd}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" id="mfaAiSave">บันทึกการใช้ AI</button>
          <span style="font-size:12px; color:var(--gray-500);">เดือนนี้ใช้ ${a.ai_spent_usd.toFixed(3)} ดอลลาร์ · AI คัดให้ ${a.shown} ครั้ง · กดเรียกต่อ ${a.booked} ครั้ง (เลือกรายแรก ${a.took_first}) · AI ตอบไม่ได้ ระบบคัดแทน ${a.fell_back} ครั้ง</span></div>
        ${a.ai_ready ? "" : '<div class="detail-line" style="color:#9a6300;">ยังไม่ได้ใส่ GEMINI_API_KEY ใน Render จึงยังใช้การคัดตามเกณฑ์ของระบบ</div>'}
      </div>`);
  function render(s, rows, shares, payouts, status, ai) {
    const payable = shares.filter((x) => x.payable > 0);
    el.innerHTML = `
      <div class="panel" style="margin-bottom:12px;">
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));">
          <div class="field"><label>ค่าธรรมเนียม (% ของค่าบริการจริง)</label><input id="mfaFee" type="number" min="0" max="20" step="0.01" value="${Number(s.fee_percent)}"></div>
          <div class="field"><label>ส่วนแบ่งสหกรณ์ (% ของค่าธรรมเนียม)</label><input id="mfaShare" type="number" min="0" max="100" step="0.01" value="${Number(s.coop_share_percent)}"></div>
          <div class="field"><label>ชำระภายใน (วัน)</label><input id="mfaDays" type="number" min="1" max="90" step="1" value="${s.due_days}"></div>
          <div class="field full"><label>ช่องทางชำระ (ผู้ให้บริการเห็น)</label><textarea id="mfaPay" rows="2" maxlength="1000">${escapeHtml(s.payment_instructions || "")}</textarea></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" id="mfaSave">บันทึกอัตรา</button>
          <span style="font-size:12px; color:var(--gray-500);">ค่าธรรมเนียม 0% = ไม่ออกยอด · อัตราใหม่ใช้กับงานที่บันทึกเสร็จหลังจากนี้</span></div>
      </div>
${aiPanel(ai)}
      <div style="font-weight:700; margin:10px 0 6px;">ส่วนแบ่งรอโอนให้สหกรณ์</div>
      <div class="card-list" id="mfaShares">${payable.length ? payable.map((x) => `
        <div class="item-card" data-mfa-coop="${escapeHtml(x.coop_org_id)}">
          <div class="row"><span class="title">${escapeHtml(x.coop_name)}</span><span class="badge status-pending">${money(x.payable)} บาท</span></div>
          <div class="detail-line">${x.payable_charges} งาน · สะสมรอผู้ให้บริการจ่ายอีก ${money(x.accrued)} · โอนแล้วรวม ${money(x.paid)}</div>
          <div class="action-row" style="flex-wrap:wrap;">
            <input type="date" data-mfa-paid-on value="${today()}" max="${today()}" style="max-width:160px;">
            <input type="text" data-mfa-ref maxlength="120" placeholder="เลขอ้างอิงการโอน" style="max-width:200px;">
            <input type="text" data-mfa-note maxlength="500" placeholder="หมายเหตุ (ไม่บังคับ)">
            <button type="button" class="btn btn-approve btn-sm" data-mfa-payout>บันทึกโอน ${money(x.payable)} บาท</button>
          </div>
        </div>`).join("") : '<div class="empty-state">ไม่มีส่วนแบ่งรอโอน</div>'}</div>

      <div style="font-weight:700; margin:14px 0 6px;">ค่าธรรมเนียมจากผู้ให้บริการ</div>
      <div class="action-row" style="margin-bottom:10px;">
        <select id="mfaFilter" style="max-width:220px;">${[["", "ทุกสถานะ"], ["reported", "แจ้งโอนแล้ว รอตรวจ"], ["due", "รอชำระ"], ["paid", "ชำระแล้ว"], ["waived", "ยกเว้น"]]
          .map(([v, l]) => `<option value="${v}"${v === status ? " selected" : ""}>${l}</option>`).join("")}</select>
      </div>
      <div class="card-list" id="mfaCharges">${rows.length ? rows.map((c) => {
        const [label, cls] = ST[c.status] || [c.status, "status-pending"];
        const sh = shareOf(c);
        return `
        <div class="item-card" data-mfa-charge="${escapeHtml(c.charge_id)}">
          <div class="row"><span class="title">${escapeHtml(c.charge_no)} — ${escapeHtml(c.provider_name)}</span><span class="badge ${cls}">${label}</span></div>
          <div class="detail-line"><strong>${money(c.fee_amount)} บาท</strong> = ${money(c.base_amount)} × ${Number(c.fee_percent)}% · ${escapeHtml(c.label_th)} · ${escapeHtml(c.farmer_name)} · เสร็จ ${escapeHtml(c.completed_on || "-")}</div>
          ${c.coop_name ? `<div class="detail-line">🤝 ${escapeHtml(c.coop_name)} · ส่วนแบ่ง ${Number(c.coop_share_percent)}% = ${money(c.coop_share_amount)} บาท · ${SHARE[sh] || ""}</div>` : ""}
          <div class="detail-line muted">ครบกำหนด ${escapeHtml(c.due_date)}${c.status === "due" && c.due_date < today() ? ' <span style="color:#b42318;">(เลยกำหนด)</span>' : ""}${c.reported_at ? ` · แจ้งโอน ${escapeHtml(c.paid_on || "")} อ้างอิง ${escapeHtml(c.bank_ref || "")}` : ""}</div>
          ${c.decision_note ? `<div class="detail-line muted">ทีมงาน: ${escapeHtml(c.decision_note)}</div>` : ""}
          ${["due", "reported"].includes(c.status) ? `<div class="action-row">
            <button type="button" class="btn btn-approve btn-sm" data-mfa-act="confirm">ยืนยันรับเงิน</button>
            ${c.status === "reported" ? '<button type="button" class="btn btn-decline btn-sm" data-mfa-act="reject">ไม่พบยอดโอน</button>' : ""}
            <button type="button" class="btn btn-ghost btn-sm" data-mfa-act="waive">ยกเว้น</button></div>` : ""}
        </div>`;
      }).join("") : '<div class="empty-state">ไม่มีรายการ</div>'}</div>

      <div style="font-weight:700; margin:14px 0 6px;">ประวัติการโอนส่วนแบ่งให้สหกรณ์</div>
      <div class="card-list" id="mfaPayouts">${payouts.length ? payouts.map((p) => `
        <div class="item-card">
          <div class="row"><span class="title">${escapeHtml(p.payout_no)} — ${escapeHtml(p.coop_name)}</span><span class="badge status-approved">${money(p.amount)} บาท</span></div>
          <div class="detail-line">โอน ${escapeHtml(p.paid_on)} · ${p.charges} งาน · อ้างอิง ${escapeHtml(p.bank_ref)}${p.note ? ` · ${escapeHtml(p.note)}` : ""}</div>
          <div class="detail-line muted">บันทึกโดย ${escapeHtml(p.created_by)}</div>
        </div>`).join("") : '<div class="empty-state">ยังไม่มีการโอน</div>'}</div>`;
  }

  el.addEventListener("change", (e) => { if (e.target.id === "mfaFilter") load(); });
  el.addEventListener("click", async (e) => {
    const save = e.target.closest("#mfaSave");
    const act = e.target.closest("[data-mfa-act]");
    const pay = e.target.closest("[data-mfa-payout]");
    if (e.target.closest("#mfaAiSave")) {
      const v = (id) => document.getElementById(id).value;
      try { await AgroLinkAdminAPI.put("/admin/machinery-fees/ai", { ai_open: v("mfaAiOpen") === "1", ai_daily: Number(v("mfaAiDaily")), ai_budget_usd: Number(v("mfaAiBudget")) }); toast("บันทึกการใช้ AI แล้ว"); await load(); } catch (err) { toast(errTh(err), true); }
      return;
    }
    if (save) {
      const v = (id) => document.getElementById(id).value;
      try {
        await AgroLinkAdminAPI.put("/admin/machinery-fees/settings", {
          fee_percent: Number(v("mfaFee")), coop_share_percent: Number(v("mfaShare")), due_days: Number(v("mfaDays")), payment_instructions: v("mfaPay"),
        });
        toast("บันทึกอัตราค่าธรรมเนียมเครื่องจักรกลแล้ว");
        await load();
      } catch (err) { toast(errTh(err), true); }
      return;
    }
    if (act) {
      const a = act.dataset.mfaAct;
      const id = act.closest("[data-mfa-charge]").dataset.mfaCharge;
      let note = null;
      if (a !== "confirm") {
        note = prompt(a === "reject" ? "เหตุผล (ผู้ให้บริการจะเห็น เช่น ยังไม่พบยอดเข้าบัญชี)" : "เหตุผลที่ยกเว้น (สหกรณ์จะไม่ได้ส่วนแบ่งของงานนี้)");
        if (!note || !note.trim()) return;
      }
      act.disabled = true;
      try {
        await AgroLinkAdminAPI.post(`/admin/machinery-fees/charges/${id}/${a}`, { note });
        toast({ confirm: "ยืนยันรับเงินแล้ว", reject: "ส่งกลับให้ผู้ให้บริการแจ้งใหม่แล้ว", waive: "ยกเว้นแล้ว" }[a]);
        await load();
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); act.disabled = false; }
      return;
    }
    if (pay) {
      const card = pay.closest("[data-mfa-coop]");
      const ref = card.querySelector("[data-mfa-ref]").value.trim();
      if (ref.length < 2) { toast("กรอกเลขอ้างอิงการโอน", true); return; }
      pay.disabled = true;
      try {
        const p = await AgroLinkAdminAPI.post("/admin/coop-fee-payouts", {
          coop_org_id: card.dataset.mfaCoop, paid_on: card.querySelector("[data-mfa-paid-on]").value, bank_ref: ref, note: card.querySelector("[data-mfa-note]").value.trim(),
        });
        toast(`บันทึกโอน ${p.payout_no} แล้ว`);
        await load();
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); pay.disabled = false; }
    }
  });
  document.querySelectorAll('[data-page="seller-fees"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
