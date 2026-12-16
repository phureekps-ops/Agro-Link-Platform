// Rice Procurement SDS R3 — ทีมงาน: ข้อตกลงค่าธรรมเนียมระบบจัดซื้อ · ค่าธรรมเนียมที่เกิด · ใบสรุปยอดชำระ (backend/src/routes/riceSettlement.js)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast) · หน้า "💼 ค่าธรรมเนียมระบบจัดซื้อ"
(function procurementFees() {
  const el = document.getElementById("procFeeAdmin");
  if (!el) return;
  const esc = escapeHtml;
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const TYPE = { percent: "% ของมูลค่าที่รับจริง", per_unit: "บาทต่อหน่วย (ตัน)", fixed: "คงที่ต่อใบสรุปยอด" };
  const PAYER = { buyer: "ผู้ซื้อ", supplier: "ผู้ขาย" };
  const ST = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอตรวจ", "status-pending"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
  const SST = { draft: "ร่าง", submitted: "รออนุมัติ", returned: "ตีกลับ", approved: "อนุมัติแล้ว", payment_recorded: "บันทึกจ่ายแล้ว", settled: "ปิดยอด", cancelled: "ยกเลิก" };
  const ERR = {
    percent_over_cap: "อัตรา % ไม่เกิน 20", invalid_rate: "อัตราไม่ถูกต้อง", invalid_name: "ตั้งชื่อข้อตกลง 2–200 ตัวอักษร", invalid_fee_type: "เลือกแบบค่าธรรมเนียม",
    invalid_payer: "เลือกผู้จ่าย", invalid_valid_to: "วันสิ้นสุดต้องไม่ก่อนวันเริ่ม", reference_not_found: "ไม่พบผู้ซื้อ/ผู้ขาย/ใบสั่งซื้อหลักที่เลือก",
    charge_status_conflict: "สถานะเปลี่ยนไปแล้ว — โหลดใหม่", note_required: "ต้องระบุเหตุผล", query_too_short: "พิมพ์อย่างน้อย 2 ตัวอักษร",
  };
  const errTh = (e) => ERR[e && e.message] || (e && e.message) || "";
  const badge = (m, s) => { const [l, c] = m[s] || [s, "status-pending"]; return `<span class="badge ${c}">${esc(l)}</span>`; };
  const rateText = (g) => (g.fee_type === "percent" ? `${Number(g.rate)}%` : g.fee_type === "per_unit" ? `${money(g.rate)} บาท/ตัน` : `${money(g.rate)} บาท/ใบ`);
  const scope = (g) => [g.master_no ? `ใบสั่งซื้อหลัก ${esc(g.master_no)}` : "", g.supplier_name ? `ผู้ขาย ${esc(g.supplier_name)}` : "", g.buyer_name ? `ผู้ซื้อ ${esc(g.buyer_name)}` : ""]
    .filter(Boolean).join(" · ") || "ทั่วไป (ทุกรายการ)";
  const PICK = { buyer: null, supplier: null, master: null };
  let SEQ = 0;

  async function load() {
    const my = ++SEQ;
    const status = document.getElementById("pfaFilter") ? document.getElementById("pfaFilter").value : "reported";
    try {
      const [ags, charges, sts] = await Promise.all([
        AgroLinkAdminAPI.get("/admin/procurement-fees/agreements"),
        AgroLinkAdminAPI.get(`/admin/procurement-fees/charges${status ? `?status=${status}` : ""}`),
        AgroLinkAdminAPI.get("/admin/procurement-fees/settlements"),
      ]);
      if (my !== SEQ) return;
      render(ags, charges, sts, status);
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(err.message || "")}</div>`; }
  }

  const pickBox = (k, label) => `<div class="field"><label>${label}</label>
    <div style="display:flex; gap:6px;"><input type="text" data-pfa-q="${k}" placeholder="พิมพ์ชื่อ/เลขที่ แล้วกดค้น" value="${PICK[k] ? esc(PICK[k].label) : ""}" ${PICK[k] ? "readonly" : ""}>
    ${PICK[k] ? `<button type="button" class="btn btn-ghost btn-sm" data-pfa-clear="${k}">ล้าง</button>` : `<button type="button" class="btn btn-ghost btn-sm" data-pfa-search="${k}">ค้น</button>`}</div>
    <div data-pfa-results="${k}"></div></div>`;

  function render(ags, charges, sts, status) {
    el.innerHTML = `
      <div class="panel" style="margin-bottom:14px;">
        <div class="section-title" style="font-size:15px;">➕ ข้อตกลงค่าธรรมเนียมใหม่</div>
        <p style="font-size:12.5px; color:var(--gray-500); margin:-6px 0 10px;">ไม่ระบุผู้ซื้อ/ผู้ขาย/ใบสั่งซื้อหลัก = ใช้กับทุกรายการ · ข้อตกลงที่เจาะจงกว่าชนะ (ใบสั่งซื้อหลัก > ผู้ขาย > ผู้ซื้อ > ทั่วไป) · ผู้ซื้อและผู้ขายมีข้อตกลงของแต่ละฝ่ายได้พร้อมกัน · คิดเมื่ออนุมัติใบสรุปยอด จากมูลค่าก่อนภาษีที่รับจริง · ไม่มีข้อตกลงที่ตรง = ไม่มีค่าธรรมเนียม</p>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));">
          <div class="field"><label>ชื่อข้อตกลง</label><input type="text" id="pfaName" maxlength="200" placeholder="เช่น ผู้ขายทั่วไป 0.5%"></div>
          <div class="field"><label>แบบ</label><select id="pfaType">${Object.entries(TYPE).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
          <div class="field"><label>อัตรา</label><input type="number" id="pfaRate" min="0" step="0.0001"></div>
          <div class="field"><label>ผู้จ่าย</label><select id="pfaPayer"><option value="supplier">ผู้ขาย</option><option value="buyer">ผู้ซื้อ</option></select></div>
          <div class="field"><label>มีผลตั้งแต่</label><input type="date" id="pfaFrom" value="${today()}"></div>
          <div class="field"><label>ถึง (ว่าง = ไม่กำหนด)</label><input type="date" id="pfaTo"></div>
          ${pickBox("buyer", "เฉพาะผู้ซื้อ (ไม่บังคับ)")}${pickBox("supplier", "เฉพาะผู้ขาย (ไม่บังคับ)")}${pickBox("master", "เฉพาะใบสั่งซื้อหลัก/สัญญา (ไม่บังคับ)")}
          <div class="field" style="grid-column:1/-1;"><label>หมายเหตุ</label><input type="text" id="pfaNote" maxlength="1000"></div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="pfaCreate">บันทึกข้อตกลง</button>
      </div>
      <div class="section-title" style="font-size:15px;">📜 ข้อตกลงทั้งหมด (${ags.length})</div>
      ${ags.length ? `<table class="data-table"><thead><tr><th>ชื่อ</th><th>ขอบเขต</th><th>อัตรา</th><th>ผู้จ่าย</th><th>ช่วงเวลา</th><th>ใช้แล้ว</th><th></th></tr></thead><tbody>${ags.map((g) => `
        <tr style="${g.active ? "" : "opacity:0.55;"}"><td><strong>${esc(g.name)}</strong>${g.note ? `<br><span class="muted">${esc(g.note)}</span>` : ""}</td><td>${scope(g)}</td>
          <td>${rateText(g)}<br><span class="muted">${TYPE[g.fee_type]}</span></td><td>${PAYER[g.payer]}</td>
          <td>${esc(String(g.valid_from).slice(0, 10))} – ${g.valid_to ? esc(String(g.valid_to).slice(0, 10)) : "ไม่กำหนด"}</td><td>${g.charge_count} รายการ</td>
          <td><input type="number" step="0.0001" min="0" value="${Number(g.rate)}" data-pfa-rate="${esc(g.agreement_id)}" style="max-width:110px;">
            <button type="button" class="btn btn-ghost btn-sm" data-pfa-setrate="${esc(g.agreement_id)}">ปรับอัตรา</button>
            <button type="button" class="btn btn-ghost btn-sm" data-pfa-toggle="${esc(g.agreement_id)}" data-on="${g.active ? "0" : "1"}">${g.active ? "ปิดใช้" : "เปิดใช้"}</button></td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">ยังไม่มีข้อตกลง — ยังไม่มีการเก็บค่าธรรมเนียมระบบจัดซื้อ</div>'}
      <div class="section-title" style="font-size:15px; margin-top:20px;">💼 ค่าธรรมเนียมที่เกิด
        <select id="pfaFilter" style="max-width:200px; margin-left:8px;">${[["reported", "แจ้งโอนแล้ว รอตรวจ"], ["due", "รอชำระ"], ["paid", "ชำระแล้ว"], ["waived", "ยกเว้น"], ["", "ทั้งหมด"]].map(([v, l]) => `<option value="${v}"${v === status ? " selected" : ""}>${l}</option>`).join("")}</select></div>
      ${charges.length ? `<table class="data-table"><thead><tr><th>เลขที่</th><th>ผู้จ่าย</th><th>จาก</th><th>ข้อตกลง</th><th>ค่าธรรมเนียม</th><th>ครบกำหนด</th><th>สถานะ</th><th></th></tr></thead><tbody>${charges.map((f) => `
        <tr><td><strong>${esc(f.charge_no)}</strong></td><td>${esc(f.payer_name)}<br><span class="muted">${PAYER[f.payer_side]}</span></td>
          <td>${esc(f.settlement_no)}<br><span class="muted">${esc(f.po_number || "")} · ฐาน ${money(f.basis_amount)}</span></td><td>${esc(f.agreement_name)}<br><span class="muted">${rateText(f)}</span></td>
          <td><strong>${money(f.fee_amount)}</strong></td><td>${esc(f.due_date)}</td>
          <td>${badge(ST, f.status)}${f.bank_ref ? `<br><span class="muted">โอน ${esc(f.paid_on || "")} · ${esc(f.bank_ref)}</span>` : ""}${f.decision_note ? `<br><span class="muted">${esc(f.decision_note)}</span>` : ""}</td>
          <td>${["due", "reported"].includes(f.status) ? `<input type="text" maxlength="500" placeholder="หมายเหตุ" data-pfa-note="${esc(f.charge_id)}" style="max-width:150px;">
            <button type="button" class="btn btn-primary btn-sm" data-pfa-act="paid" data-id="${esc(f.charge_id)}">ยืนยันรับเงิน</button>
            ${f.status === "reported" ? `<button type="button" class="btn btn-ghost btn-sm" data-pfa-act="reject" data-id="${esc(f.charge_id)}">ไม่พบยอด</button>` : ""}
            <button type="button" class="btn btn-ghost btn-sm" data-pfa-act="waive" data-id="${esc(f.charge_id)}">ยกเว้น</button>` : ""}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">ไม่มีรายการ</div>'}
      <div class="section-title" style="font-size:15px; margin-top:20px;">🧮 ใบสรุปยอดชำระล่าสุด (ดูอย่างเดียว · คู่สัญญาเป็นผู้อนุมัติ/ยืนยันเงิน)</div>
      ${sts.length ? `<table class="data-table"><thead><tr><th>เลขที่</th><th>ใบสั่งซื้อ</th><th>ผู้ซื้อ → ผู้ขาย</th><th>ฐานก่อนภาษี</th><th>ยอดสุทธิ</th><th>ค้าง</th><th>สถานะ</th></tr></thead><tbody>${sts.slice(0, 100).map((s) => `
        <tr><td>${esc(s.settlement_no)}</td><td>${esc(s.po_number || "")}<br><span class="muted">${esc(s.round_no)}</span></td><td>${esc(s.buyer_name)} → ${esc(s.supplier_name)}</td>
          <td>${money(s.taxable_amount)}</td><td>${money(s.net_payable)}</td><td>${["payment_recorded", "settled"].includes(s.status) ? "จ่ายแล้ว" : s.status === "cancelled" ? "-" : money(s.outstanding)}</td><td>${esc(SST[s.status] || s.status)}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">ยังไม่มีใบสรุปยอด</div>'}`;
  }

  el.addEventListener("change", (e) => { if (e.target.id === "pfaFilter") load(); });
  el.addEventListener("click", async (e) => {
    const t = e.target;
    const sr = t.closest("[data-pfa-search]");
    if (sr) {
      const k = sr.dataset.pfaSearch;
      const q = el.querySelector(`[data-pfa-q="${k}"]`).value.trim();
      const box = el.querySelector(`[data-pfa-results="${k}"]`);
      try {
        const r = await AgroLinkAdminAPI.get(`/admin/procurement-fees/parties?q=${encodeURIComponent(q)}`);
        const items = k === "master" ? r.masters.map((m) => ({ id: m.master_id, label: `${m.master_no} · ${m.round_no} · ${m.buyer_name}` }))
          : r.orgs.filter((o) => (k === "buyer" ? o.roles.includes("Buyer") || o.roles.includes("RiceBroker") : o.roles.some((x) => x !== "Buyer" && x !== "RiceBroker")))
            .map((o) => ({ id: o.org_id, label: `${o.org_name} (${o.roles.join(", ")})` }));
        box.innerHTML = items.length ? items.map((i) => `<button type="button" class="btn btn-ghost btn-sm" style="display:block; margin-top:4px; text-align:left;" data-pfa-pick="${k}" data-id="${esc(i.id)}" data-label="${esc(i.label)}">${esc(i.label)}</button>`).join("") : '<div class="muted" style="font-size:12px;">ไม่พบ</div>';
      } catch (err) { toast(errTh(err), true); }
      return;
    }
    const pk = t.closest("[data-pfa-pick]");
    if (pk) {
      PICK[pk.dataset.pfaPick] = { id: pk.dataset.id, label: pk.dataset.label };
      const input = el.querySelector(`[data-pfa-q="${pk.dataset.pfaPick}"]`);
      input.value = pk.dataset.label; input.readOnly = true;
      el.querySelector(`[data-pfa-results="${pk.dataset.pfaPick}"]`).innerHTML = '<div class="muted" style="font-size:12px;">✔ เลือกแล้ว (กด "ล้าง" ได้หลังบันทึก/โหลดใหม่)</div>';
      return;
    }
    const cl = t.closest("[data-pfa-clear]");
    if (cl) { PICK[cl.dataset.pfaClear] = null; load(); return; }
    if (t.id === "pfaCreate") {
      t.disabled = true;
      try {
        await AgroLinkAdminAPI.post("/admin/procurement-fees/agreements", {
          name: document.getElementById("pfaName").value.trim(), fee_type: document.getElementById("pfaType").value, rate: Number(document.getElementById("pfaRate").value),
          payer: document.getElementById("pfaPayer").value, valid_from: document.getElementById("pfaFrom").value, valid_to: document.getElementById("pfaTo").value || null,
          buyer_org_id: PICK.buyer ? PICK.buyer.id : null, supplier_org_id: PICK.supplier ? PICK.supplier.id : null, master_id: PICK.master ? PICK.master.id : null,
          note: document.getElementById("pfaNote").value.trim(),
        });
        PICK.buyer = null; PICK.supplier = null; PICK.master = null;
        toast("บันทึกข้อตกลงแล้ว"); load();
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); t.disabled = false; }
      return;
    }
    const setr = t.closest("[data-pfa-setrate]");
    if (setr) {
      const id = setr.dataset.pfaSetrate;
      try { await AgroLinkAdminAPI.put(`/admin/procurement-fees/agreements/${id}`, { rate: Number(el.querySelector(`[data-pfa-rate="${id}"]`).value) }); toast("ปรับอัตราแล้ว — มีผลกับใบสรุปยอดที่อนุมัติหลังจากนี้"); load(); } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); }
      return;
    }
    const tg = t.closest("[data-pfa-toggle]");
    if (tg) {
      try { await AgroLinkAdminAPI.put(`/admin/procurement-fees/agreements/${tg.dataset.pfaToggle}`, { active: tg.dataset.on === "1" }); toast(tg.dataset.on === "1" ? "เปิดใช้แล้ว" : "ปิดใช้แล้ว"); load(); } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); }
      return;
    }
    const act = t.closest("[data-pfa-act]");
    if (act) {
      act.disabled = true;
      try {
        await AgroLinkAdminAPI.post(`/admin/procurement-fees/charges/${act.dataset.id}/decision`, { action: act.dataset.pfaAct, note: (el.querySelector(`[data-pfa-note="${act.dataset.id}"]`) || {}).value || "" });
        toast({ paid: "ยืนยันรับเงินแล้ว", reject: "ส่งกลับให้ผู้จ่ายแจ้งใหม่แล้ว", waive: "ยกเว้นแล้ว" }[act.dataset.pfaAct]); load();
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); act.disabled = false; }
    }
  });
  document.querySelectorAll('[data-page="procurement-fees"]').forEach((b) => b.addEventListener("click", load));
}());
