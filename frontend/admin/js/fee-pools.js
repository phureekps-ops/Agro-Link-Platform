// ยอดแบ่งค่าธรรมเนียมทุกส่วน และกองทุน Reward / Marketing — ส่วนกลาง (backend /admin/provincial/fee-splits · /pools · grant_provincial_multi_ceo_mc1.sql)
// โหลดหลัง js/dashboard.js
(function feePools() {
  const el = document.getElementById("feePools"); if (!el) return; const A = AgroLinkAdminAPI; const P = "/admin/provincial"; const e = escapeHtml;
  const ERR = { pool_not_enough: "", second_person_required: "ผู้ขอกับผู้อนุมัติต้องเป็นคนละคน", request_status_conflict: "สถานะเปลี่ยนไปแล้ว โหลดใหม่", multi_ceo_not_ready: "ยังไม่ได้รัน grant_provincial_multi_ceo_mc1.sql", admin_duty_required: "บัญชีนี้ไม่มีหน้าที่การเงิน" };
  const FIELD = { amount: "จำนวนเงิน", purpose: "ใช้ทำอะไร (5 ตัวอักษรขึ้นไป)", payee: "จ่ายให้", note: "เหตุผล", paid_on: "วันที่จ่าย", bank_ref: "เลขอ้างอิงธนาคาร", evidence_url: "ลิงก์หลักฐาน (https://)", category: "ประเภท" };
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const errText = (x) => { const b = (x && x.body) || {}; return b.error === "pool_not_enough" ? `กองทุนมีเงินคงเหลือ ${baht(b.balance)} บาท ไม่พอสำหรับรายการนี้` : b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || x.message] || x.message; };
  const month = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7); const day = (v) => new Date(v).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit", timeZone: "Asia/Bangkok" });
  const ST = { pending: ["รออนุมัติ", "status-pending"], approved: ["อนุมัติแล้ว รอจ่าย", "status-active"], paid: ["จ่ายแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ผู้ขอยกเลิก", "status-declined"] };
  const PART = [["hq", "AgroLink ส่วนกลาง"], ["buyer", "CEO ฝั่งผู้ซื้อ"], ["seller", "CEO ฝั่งผู้ขาย"], ["reward", "Reward Pool"], ["marketing", "Marketing Pool"], ["logistics", "ส่วนแบ่งขนส่ง"], ["held", "พักไว้รอตัดสินสิทธิ"]];
  let period = month(); let s = null; let p = null; let act = null; let ask = "";
  const css = `<style>#feePools .fp-t { width:100%; min-width:820px; border-collapse:collapse; font-size:14px; } #feePools .fp-t th { text-align:left; padding:6px; color:var(--gray-500); } #feePools .fp-t td { padding:8px 6px; border-top:1px solid #eef0ee; vertical-align:top; } #feePools .fp-n { text-align:right !important; white-space:nowrap; }
    #feePools .fp-g { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:12px; } #feePools .fp-g .panel { margin:0; } #feePools .fp-b { font-size:24px; font-weight:700; }</style>`;
  const leg = (amount, code, name, why, province) => `${baht(amount)}<div class="muted" style="font-size:12px;">${code ? `${e(name)}` : `${e(why)}${province ? ` (${e(province)})` : ""} เข้าส่วนกลาง`}</div>`;
  function askForm(x) {
    return `<div style="margin-top:12px; padding-top:12px; border-top:1px solid #eef0ee;"><div class="field"><label for="fpC">ประเภท</label><select id="fpC">${x.categories.map((c) => `<option value="${c.code}">${e(c.th)}</option>`).join("")}</select></div><div class="field"><label for="fpA">จำนวนเงิน (บาท)</label><input id="fpA" type="number" min="0.01" step="0.01"></div>
      <div class="field"><label for="fpY">จ่ายให้</label><input id="fpY" maxlength="200"></div><div class="field"><label for="fpU">ใช้ทำอะไร</label><input id="fpU" maxlength="500"></div>${x.pool === "reward" ? '<div class="detail-line muted">ให้รางวัลจากธุรกรรมที่สำเร็จแล้วเท่านั้น ไม่ให้จากการชวนลงทุนหรือหาสมาชิก</div>' : ""}
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-ask-save="${x.pool}">ส่งขออนุมัติ</button><button type="button" class="btn btn-ghost btn-sm" data-ask="">ปิด</button></div></div>`;
  }
  function reqRow(r) {
    const who = act && act.id === r.request_id ? act.kind : ""; const btn = (k, th, cls) => `<button type="button" class="btn ${cls} btn-sm" data-act="${k}" data-id="${r.request_id}">${th}</button>`;
    const form = who === "reject" ? `<div class="action-row"><input id="fpN" maxlength="500" placeholder="เหตุผล" aria-label="เหตุผล">${btn("reject-ok", r.mine ? "ยืนยันยกเลิก" : "ยืนยันไม่อนุมัติ", "btn-decline")}</div>`
      : who === "paid" ? `<div class="form-grid" style="margin-top:8px;"><div class="field"><label for="fpD">วันที่จ่าย</label><input id="fpD" type="date" value="${new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)}"></div><div class="field"><label for="fpR">เลขอ้างอิงธนาคาร</label><input id="fpR" maxlength="120"></div><div class="field"><label for="fpE">ลิงก์หลักฐาน</label><input id="fpE" type="url" maxlength="500" placeholder="https://"></div></div>${btn("paid-ok", "บันทึกการจ่าย", "btn-primary")}` : "";
    return `<tr><td>${e(r.request_no)}<div class="muted" style="font-size:12.5px;">${day(r.created_at)}</div></td><td>${r.pool === "reward" ? "Reward" : "Marketing"}<div class="muted" style="font-size:12.5px;">${e(r.category_th)}</div></td><td>${e(r.purpose)}<div class="muted" style="font-size:12.5px;">จ่ายให้ ${e(r.payee)}</div>${r.decision_note ? `<div class="muted" style="font-size:12.5px;">${e(r.decision_note)}</div>` : ""}${form}</td><td class="fp-n">${baht(r.amount)}</td>
      <td><span class="badge ${ST[r.status][1]}">${ST[r.status][0]}</span>${r.status === "paid" ? `<div class="muted" style="font-size:12.5px;">${day(r.paid_on)} · ${e(r.bank_ref)} · <a href="${e(r.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a></div>` : ""}</td>
      <td><div class="action-row" style="margin:0;">${r.status === "pending" ? (r.mine ? `<span class="muted" style="font-size:12.5px;">รออีกคนอนุมัติ</span>${btn("reject", "ยกเลิก", "btn-ghost")}` : `${btn("approve", "อนุมัติ", "btn-approve")}${btn("reject", "ไม่อนุมัติ", "btn-ghost")}`) : r.status === "approved" ? btn("paid", "บันทึกการจ่าย", "btn-ghost") : ""}</div></td></tr>`;
  }
  function render() {
    const t = s.total; const share = (v) => (t.fee ? `${Math.round((v / t.fee) * 1000) / 10}%` : "–");
    el.innerHTML = `${css}<div class="section-title" style="font-size:16px; margin-top:22px;">🧾 ยอดแบ่งค่าธรรมเนียม</div>
      <div class="panel"><div class="filter-bar"><div class="field"><label for="fpM">เดือนที่ได้รับค่าธรรมเนียม</label><input type="month" id="fpM" value="${period}" max="${month()}"></div></div>
        ${t.count ? `<div class="detail-line">${num(t.count)} รายการ ค่าธรรมเนียมรวม <strong>${baht(t.fee)} บาท</strong> ${s.balanced ? '<span class="badge status-approved">แบ่งครบ 100%</span>' : '<span class="badge status-declined">ยอดรวมไม่ตรง แจ้งทีมพัฒนา</span>'}</div>
          <div class="summary-grid" style="margin:10px 0;">${PART.filter(([k]) => !["logistics", "held"].includes(k) || t[k]).map(([k, th]) => `<div class="stat-card"><div class="label">${th}</div><div class="value">${baht(t[k])}</div><div class="sub">${share(t[k])}</div></div>`).join("")}</div>
          ${s.reasons.length ? `<div class="detail-line muted">ส่วนของ CEO ที่เข้าส่วนกลาง: ${s.reasons.map((r) => `${e(r.th)} ${num(r.count)} ฝั่ง`).join(" · ")}</div>` : ""}
          <details style="margin-top:8px;"><summary>ดูรายการ${s.rows.length >= s.limit ? ` (ล่าสุด ${s.limit})` : ""}</summary><div style="overflow-x:auto;"><table class="fp-t"><thead><tr><th>รายการ</th><th>ยืนยันคำสั่งซื้อ</th><th class="fp-n">ค่าธรรมเนียม</th><th class="fp-n">ส่วนกลาง</th><th class="fp-n">CEO ฝั่งผู้ซื้อ</th><th class="fp-n">CEO ฝั่งผู้ขาย</th><th class="fp-n">Reward</th><th class="fp-n">Marketing</th></tr></thead>
            <tbody>${s.rows.map((r) => `<tr ${r.status === "reversed" ? 'style="opacity:.6;"' : ""}><td>${e(r.source_no || "")}<div class="muted" style="font-size:12px;">${e(r.label)}${r.category ? ` · ${e(r.category)}` : ""}${r.status === "reversed" ? " · คืนหรือยกเลิกแล้ว" : ""}</div></td><td>${day(r.order_at)}</td><td class="fp-n">${baht(r.fee)}</td><td class="fp-n">${baht(r.hq)}</td><td class="fp-n">${leg(r.buyer, r.buyer_reason === "ok", r.buyer_ceo, r.buyer_reason_th, r.buyer_province)}</td><td class="fp-n">${leg(r.seller, r.seller_reason === "ok", r.seller_ceo, r.seller_reason_th, r.seller_province)}</td><td class="fp-n">${baht(r.reward)}</td><td class="fp-n">${baht(r.marketing)}</td></tr>`).join("")}</tbody></table></div></details>`
    : '<p class="muted">ยังไม่มีค่าธรรมเนียมที่แบ่งแบบแยกขาในเดือนนี้ เปิดใช้ที่ "วิธีแบ่งต่อบริการ" ด้านบน</p>'}</div>
      <div class="section-title" style="font-size:16px; margin-top:22px;">🎁 Reward Pool และ Marketing Pool</div>
      <div class="fp-g">${p.pools.map((x) => `<div class="panel"><strong>${e(x.th)}</strong><div class="muted" style="font-size:13px;">คงเหลือใช้ได้</div><div class="fp-b">${baht(x.balance)} บาท</div><div class="detail-line muted">เข้าสะสม ${baht(x.received)} · จ่ายแล้ว ${baht(x.paid)} · อนุมัติรอจ่าย ${baht(x.approved)}</div>
        ${ask === x.pool ? askForm(x) : `<button type="button" class="btn btn-ghost btn-sm" data-ask="${x.pool}" style="margin-top:8px;">ขอใช้เงิน</button>`}</div>`).join("")}</div>
      ${p.requests.length ? `<div class="panel" style="overflow-x:auto; margin-top:12px;"><table class="fp-t"><thead><tr><th>เลขที่</th><th>กองทุน</th><th>รายละเอียด</th><th class="fp-n">จำนวน (บาท)</th><th>สถานะ</th><th></th></tr></thead><tbody>${p.requests.map(reqRow).join("")}</tbody></table></div>` : ""}`;
  }
  async function load() {
    try { [s, p] = await Promise.all([A.get(`${P}/fee-splits?period=${period}`), A.get(`${P}/pools`)]); render(); }
    catch (x) { el.innerHTML = `<div class="section-title" style="font-size:16px; margin-top:22px;">🧾 ยอดแบ่งค่าธรรมเนียม</div><div class="panel detail-line">${e(errText(x))}</div>`; }
  }
  const val = (id) => (document.getElementById(id) || {}).value || "";
  el.addEventListener("change", (ev) => { if (ev.target.id === "fpM" && ev.target.value) { period = ev.target.value; load(); } });
  el.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    try {
      if (b.dataset.ask !== undefined) { ask = b.dataset.ask; render(); return; }
      if (b.dataset.askSave) { b.disabled = true; p = await A.post(`${P}/pools`, { pool: b.dataset.askSave, category: val("fpC"), amount: val("fpA"), payee: val("fpY"), purpose: val("fpU") }); ask = ""; toast("ส่งขออนุมัติแล้ว รอผู้ดูแลอีกคนอนุมัติ"); render(); return; }
      const k = b.dataset.act; if (!k) return; const url = `${P}/pools/${b.dataset.id}`; if (["reject", "paid"].includes(k)) { act = act && act.id === b.dataset.id && act.kind === k ? null : { id: b.dataset.id, kind: k }; render(); return; }
      b.disabled = true; if (k === "approve") p = await A.post(`${url}/approve`, {}); else if (k === "reject-ok") p = await A.post(`${url}/reject`, { note: val("fpN") }); else p = await A.post(`${url}/paid`, { paid_on: val("fpD"), bank_ref: val("fpR"), evidence_url: val("fpE") }); act = null; toast("บันทึกแล้ว"); render();
    } catch (x) { toast(errText(x), true); b.disabled = false; }
  });
  document.addEventListener("share-policy-changed", load); document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
