// ที่ปรึกษาธุรกิจจังหวัด ที่ CEO แต่งตั้ง (backend /agent/advisors · grant_provincial_advisor_ad1.sql) โหลดก่อน dashboard.js
// CEO แต่งตั้งและกำหนดอัตรา · ผู้จัดการสำนักงานและฝ่ายบัญชีดูยอดและบันทึกการจ่าย
/* global AgroLinkAgentAPI, content, esc, num, day, baht, periodTh, toast, errText, render, province, current */
let avCode = null; // รหัสเชิญที่เพิ่งออก (แสดงครั้งเดียว)
let avOpen = null;
let avKind = "paid";
const AV_ST = { invited: "status-pending", active: "status-approved", suspended: "status-declined", ended: "status-declined" };
const AV_STMT = { waiting: ["รอจังหวัดได้รับเงิน", "status-pending"], due: ["พร้อมจ่าย", "status-active"], paid: ["จ่ายแล้ว", "status-approved"] };
const AV_EV = { invited: "แต่งตั้งและออกรหัสเชิญ", code_reissued: "ออกรหัสเชิญใหม่", accepted: "ที่ปรึกษาตอบรับ", rate_proposed: "เสนออัตราใหม่", rate_acknowledged: "ที่ปรึกษารับทราบอัตรา", suspended: "ระงับชั่วคราว", resumed: "เปิดใช้งานต่อ", ended: "พ้นตำแหน่ง", renewed: "ต่ออายุ", identity_checked: "ตรวจเอกสารยืนยันตัวตนแล้ว", paid: "บันทึกการจ่าย" };
const avLink = (code) => new URL(`../advisor.html?invite=${code}`, window.location.href).href;
const avPeriod = (p) => periodTh(String(p).slice(0, 7));
const avRate = (a) => (a.kind === "honorary" ? "ไม่รับส่วนแบ่ง" : `${a.percent === null ? (a.proposed ? a.proposed.percent : 0) : a.percent}%${a.next_rate ? `<div class="muted av-s">${a.next_rate.percent}% ตั้งแต่ ${avPeriod(a.next_rate.effective_from)}</div>` : ""}${a.proposed && a.percent !== null ? `<div class="muted av-s">เสนอ ${a.proposed.percent}% รอรับทราบ</div>` : ""}`);

async function advisors() {
  const d = await AgroLinkAgentAPI.get("/agent/advisors");
  const live = d.advisors.filter((a) => a.status !== "ended"); const past = d.advisors.filter((a) => a.status === "ended");
  const sum = (k) => d.advisors.reduce((t, a) => t + a.money[k], 0); const est = d.advisors.reduce((t, a) => t + a.estimate.amount, 0);
  const card = (label, value, sub) => `<div class="stat-card"><div class="label">${label}</div><div class="value" style="font-size:20px;">${value}</div><div class="sub">${sub}</div></div>`;
  const row = (a) => `<tr data-av="${a.advisor_id}"><td><button type="button" class="av-name" data-avopen="${a.advisor_id}" aria-expanded="${avOpen === a.advisor_id}">${esc(a.name)}</button><div class="muted av-s">${esc(a.advisor_no)} · ${esc(a.province_name_th)}</div></td>
      <td><span class="badge ${a.expired ? "status-pending" : AV_ST[a.status]}">${esc(a.status_th)}</span>${a.ends_on && a.status !== "ended" ? `<div class="muted av-s">ถึง ${day(a.ends_on)}</div>` : a.code_expired ? '<div class="muted av-s">รหัสเชิญหมดอายุ</div>' : ""}</td>
      <td>${avRate(a)}</td><td class="ag-num">${num(a.referred)}</td><td class="ag-num">${baht(a.estimate.amount)}</td><td class="ag-num">${baht(a.money.waiting)}</td><td class="ag-num"><strong>${baht(a.money.due)}</strong></td></tr>`;
  const table = (rows, empty) => `<div class="panel" style="overflow-x:auto;"><table class="ag-tbl av-tbl"><thead><tr><th>ที่ปรึกษา</th><th>สถานะ</th><th>อัตรา</th><th class="ag-num">รายที่แนะนำ</th><th class="ag-num">ประมาณการ</th><th class="ag-num">รอจังหวัดได้รับเงิน</th><th class="ag-num">พร้อมจ่าย</th></tr></thead>
      <tbody>${rows.map(row).join("") || `<tr><td colspan="7" class="muted">${empty}</td></tr>`}</tbody></table></div>`;
  const t = typeof current === "function" ? current() : null;
  content.innerHTML = `
    ${avCode ? `<div class="panel" id="avNew" style="margin-bottom:12px; border:1px solid var(--green-700, #15803d);"><strong>ส่งลิงก์นี้ให้ ${esc(avCode.name)} เพื่อตอบรับ (แสดงครั้งเดียว ใช้ได้ 14 วัน)</strong>
      <div class="code-box" style="margin:8px 0;">${esc(avLink(avCode.code))}</div><button type="button" class="btn btn-primary btn-sm" data-avcopy="${esc(avLink(avCode.code))}">คัดลอกลิงก์</button> <button type="button" class="btn btn-ghost btn-sm" id="avNewOk">ส่งแล้ว ปิด</button></div>` : ""}
    <div class="summary-grid" style="margin-bottom:12px;">${card("ที่ปรึกษาที่ใช้งาน", num(live.filter((a) => a.status === "active" && !a.expired).length), `รอตอบรับ ${num(live.filter((a) => a.status === "invited").length)} คน`)}${card("ประมาณการยังไม่สรุป", baht(est), "รอส่วนกลางอนุมัติใบของจังหวัด")}
      ${card("พร้อมจ่าย", baht(sum("due")), `รอจังหวัดได้รับเงินอีก ${baht(sum("waiting"))}`)}${card("จ่ายแล้วทั้งหมด", baht(sum("paid")), "ก่อนหักภาษี ณ ที่จ่าย")}</div>
    ${d.can.manage && t ? `<details class="panel" id="avAdd" style="margin-bottom:12px;" ${live.length ? "" : "open"}><summary><strong>+ แต่งตั้งที่ปรึกษา จังหวัด${esc(t.province_name_th)}</strong></summary>
      <div class="form-grid" style="margin-top:10px;"><div class="field"><label for="avName">ชื่อบุคคลหรือองค์กร</label><input id="avName" maxlength="200"></div>
        <div class="field"><label for="avKind">รูปแบบ</label><select id="avKind"><option value="paid" ${avKind === "paid" ? "selected" : ""}>รับส่วนแบ่ง</option><option value="honorary" ${avKind === "honorary" ? "selected" : ""}>กิตติมศักดิ์ ไม่รับส่วนแบ่ง</option></select></div>
        <div class="field" id="avPctBox" ${avKind === "honorary" ? "hidden" : ""}><label for="avPct">อัตรา % ของส่วนแบ่งที่จังหวัดได้ (ไม่เกิน ${d.cap.current}%)</label><input id="avPct" type="number" min="0" max="${d.cap.current}" step="0.01" inputmode="decimal"></div>
        <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="avGo">แต่งตั้งและออกลิงก์เชิญ</button></div></div>
      <div class="detail-line muted" id="avEx">${avExample()}</div><div class="detail-line muted">ข้าราชการและพนักงานหน่วยงานรัฐให้เลือกแบบกิตติมศักดิ์ ผู้บริหารสหกรณ์หรือสมาคมที่แนะนำสมาชิกในนามองค์กร ให้แต่งตั้งองค์กรเป็นที่ปรึกษา</div></details>` : ""}
    ${d.cap.next ? `<div class="detail-line muted" style="margin-bottom:8px;">ส่วนกลางปรับเพดานเป็น ${d.cap.next.cap_percent}% ตั้งแต่ ${avPeriod(d.cap.next.effective_from)} อัตราที่สูงกว่านี้จะคิดเท่าเพดาน</div>` : ""}
    ${table(live, "ยังไม่มีที่ปรึกษา")}
    <div id="avDetail"></div>
    ${past.length ? `<details style="margin-top:12px;"><summary>พ้นตำแหน่งแล้ว ${num(past.length)} คน</summary>${table(past, "")}</details>` : ""}`;
  if (avOpen && d.advisors.some((a) => a.advisor_id === avOpen)) await avDetail(d.can); else avOpen = null;
  avWire(d);
}
function avExample() {
  const p = Number((document.getElementById("avPct") || {}).value || 20); const f = (v) => num(Math.floor(v * p) / 100);
  return `ตัวอย่าง อัตรา ${p}%: จังหวัดได้ส่วนแบ่งจากรายการของสมาชิกที่แนะนำ 350 บาท ที่ปรึกษาได้ ${f(350)} บาท จังหวัดเหลือ ${num(350 - Math.floor(350 * p) / 100)} บาท ส่วนกลางและกองทุนได้เท่าเดิม`;
}
async function avDetail(can) {
  const r = await AgroLinkAgentAPI.get(`/agent/advisors/${avOpen}`); const a = r.advisor; const due = r.statements.filter((s) => s.status === "due").reduce((t, s) => t + s.total, 0); const on = ["active", "suspended"].includes(a.status);
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  document.getElementById("avDetail").innerHTML = `<div class="panel" id="avPanel" style="margin-top:12px;">
    <div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><h3 style="margin:0; font-size:17px;">${esc(a.name)}</h3><button type="button" class="btn btn-ghost btn-sm" id="avClose">ปิด</button></div>
    <div class="detail-line">${esc(a.kind_th)} · ${esc(a.status_th)}${a.member_code ? ` · เลขสมาชิก ${esc(a.member_code)}` : ""}${a.starts_on ? ` · ${day(a.starts_on)} ถึง ${day(a.ends_on)}` : ""}</div>
    ${a.status_note && a.status !== "active" ? `<div class="detail-line">เหตุผล${a.suspended_by === "hq" ? " (ส่วนกลางระงับ)" : ""}: ${esc(a.status_note)}</div>` : ""}${a.invite_code && a.status === "active" ? `<div class="detail-line">ลิงก์แนะนำ: ${esc(a.invite_code)}</div>` : ""}
    ${can.manage && a.status !== "ended" ? `<div class="av-act">
      ${a.kind === "paid" ? `<span><label for="avNewPct">อัตราใหม่ %</label> <input id="avNewPct" type="number" min="0" max="100" step="0.01" inputmode="decimal"> <button type="button" class="btn btn-ghost btn-sm" id="avRateGo">เสนออัตรา</button></span>` : ""}
      ${a.status === "invited" ? '<button type="button" class="btn btn-ghost btn-sm" id="avCodeGo">ออกลิงก์เชิญใหม่</button>' : ""}${a.renewable ? '<button type="button" class="btn btn-primary btn-sm" id="avRenew">ต่ออายุ 1 ปี</button>' : ""}
      ${a.status === "active" ? '<button type="button" class="btn btn-ghost btn-sm" data-avst="suspended">ระงับชั่วคราว</button>' : ""}${a.status === "suspended" && a.suspended_by !== "hq" ? '<button type="button" class="btn btn-ghost btn-sm" data-avst="active">เปิดใช้งานต่อ</button>' : ""}
      <button type="button" class="btn btn-decline btn-sm" data-avst="ended">${a.status === "invited" ? "ยกเลิกคำเชิญ" : "ให้พ้นตำแหน่ง"}</button></div>
      <div id="avWhy" hidden class="av-act"><span style="flex:1 1 240px;"><label for="avReason">เหตุผล (ที่ปรึกษาจะเห็นข้อความนี้)</label> <input id="avReason" maxlength="300" style="width:100%;"></span><button type="button" class="btn btn-primary btn-sm" id="avWhyGo">ยืนยัน</button><button type="button" class="btn btn-ghost btn-sm" id="avWhyNo">ไม่ทำ</button></div>
      ${a.kind === "paid" && on ? '<div class="detail-line muted">อัตราใหม่มีผลเดือนถัดจากเดือนที่ที่ปรึกษากดรับทราบ ไม่ย้อนหลัง</div>' : ""}` : ""}
    ${can.pay && due > 0 ? `<div class="av-pay" id="avPay"><strong>จ่ายที่ปรึกษา ${baht(due)}</strong>${a.identity_checked_at ? `<div class="form-grid" style="margin-top:8px;"><div class="field"><label for="avPaid">วันที่โอน</label><input id="avPaid" type="date" max="${today}" value="${today}"></div>
        <div class="field"><label for="avRef">เลขอ้างอิงการโอน</label><input id="avRef" maxlength="120"></div><div class="field"><label for="avTax">ภาษีหัก ณ ที่จ่าย (บาท)</label><input id="avTax" type="number" min="0" step="0.01" inputmode="decimal" value="0"></div>
        <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="avPayGo">บันทึกว่าโอนแล้ว</button></div></div><div class="detail-line" id="avNet">โอนสุทธิ ${baht(due)}</div>` :
    '<div class="detail-line">ตรวจบัตรประชาชนหรือหนังสือรับรองของผู้รับเงินก่อนจ่ายครั้งแรก ระบบบันทึกเฉพาะว่าตรวจแล้ว ไม่เก็บเลขบัตร</div><button type="button" class="btn btn-primary btn-sm" id="avIdGo">ตรวจเอกสารแล้ว</button>'}</div>` : ""}
    <h4 class="av-h">สมาชิกที่แนะนำ ${num(r.referred.length)} ราย</h4>
    ${r.referred.length ? `<div style="overflow-x:auto;"><table class="ag-tbl av-sub"><thead><tr><th>ชื่อ</th><th>สมัครเมื่อ</th><th>สถานะ</th><th class="ag-num">ส่วนแบ่งที่ให้แล้ว</th></tr></thead><tbody>${r.referred.map((m) => `<tr><td>${esc(m.name)}${m.own ? '<div class="muted av-s">ธุรกิจของที่ปรึกษาเอง ไม่นับส่วนแบ่ง</div>' : ""}</td><td>${day(m.joined_at)}</td><td>${esc(m.step_th)}</td><td class="ag-num">${baht(m.share)}</td></tr>`).join("")}</tbody></table></div>` : '<div class="muted">ยังไม่มี</div>'}
    ${a.kind === "paid" ? `<h4 class="av-h">ใบแจ้งยอด</h4>${r.statements.length ? `<div style="overflow-x:auto;"><table class="ag-tbl av-sub"><thead><tr><th>เดือน</th><th>เลขที่</th><th class="ag-num">ยอด</th><th>สถานะ</th></tr></thead><tbody>${r.statements.map((s) => `<tr><td>${esc(periodTh(s.period))}</td><td>${esc(s.statement_no)}</td><td class="ag-num ${s.total < 0 ? "ag-neg" : ""}">${baht(s.total)}</td>
      <td><span class="badge ${AV_STMT[s.status][1]}">${AV_STMT[s.status][0]}</span>${s.paid_on ? `<div class="muted av-s">${day(s.paid_on)} · ${esc(s.bank_ref)}${s.withheld ? ` · หักภาษี ${baht(s.withheld)} จากยอดจ่ายรวม ${baht(s.payment_amount)}` : ""}</div>` : ""}</td></tr>`).join("")}</tbody></table></div>` : '<div class="muted">ออกเองเมื่อส่วนกลางอนุมัติใบแจ้งยอดของจังหวัด</div>'}` : ""}
    <details style="margin-top:12px;"><summary>ประวัติ</summary><ul class="av-ev">${r.events.map((e) => `<li>${day(e.created_at)} · ${AV_EV[e.kind] || esc(e.kind)}${e.detail.percent !== undefined && e.detail.percent !== null ? ` ${esc(e.detail.percent)}%` : ""}${e.detail.reason ? ` (${esc(e.detail.reason)})` : ""}${e.detail.amount ? ` ${baht(e.detail.amount)}` : ""}</li>`).join("")}</ul></details></div>`;
  document.getElementById("avPanel").dataset.due = due;
}
function avWire(d) {
  const $ = (id) => document.getElementById(id); const on = (id, ev, fn) => { const x = $(id); if (x) x.addEventListener(ev, fn); };
  /** กันกดซ้ำ และโหลดใหม่เมื่อสำเร็จ */
  const go = (id, fn, done) => on(id, "click", async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); if (done) toast(done); render(); } catch (err) { toast(errText(err), true); b.disabled = false; } });
  const post = (p, b) => AgroLinkAgentAPI.post(`/agent/advisors/${avOpen}${p}`, b || {});
  content.querySelectorAll("[data-avopen]").forEach((b) => b.addEventListener("click", async () => { avOpen = avOpen === b.dataset.avopen ? null : b.dataset.avopen; await render(); const p = $("avPanel"); if (p) p.scrollIntoView({ block: "nearest", behavior: "smooth" }); }));
  content.querySelectorAll("[data-avcopy]").forEach((b) => b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(b.dataset.avcopy); toast("คัดลอกแล้ว"); } catch (e) { toast("คัดลอกไม่ได้ เลือกข้อความแล้วคัดลอกเอง", true); } }));
  on("avNewOk", "click", () => { avCode = null; render(); }); on("avClose", "click", () => { avOpen = null; render(); });
  on("avKind", "change", (e) => { avKind = e.target.value; $("avPctBox").hidden = avKind === "honorary"; $("avEx").hidden = avKind === "honorary"; }); on("avPct", "input", () => { $("avEx").textContent = avExample(); }); if ($("avEx")) $("avEx").hidden = avKind === "honorary";
  go("avGo", async () => { const name = $("avName").value.trim(); const r = await AgroLinkAgentAPI.post("/agent/advisors", { province, name, kind: avKind, ...(avKind === "paid" ? { percent: $("avPct").value } : {}) }); avCode = { name, code: r.code }; });
  go("avCodeGo", async () => { const r = await post("/code"); avCode = { name: r.advisor.name, code: r.code }; });
  go("avRateGo", () => post("/rate", { percent: $("avNewPct").value }), "เสนออัตราแล้ว รอที่ปรึกษารับทราบ"); go("avRenew", () => post("/renew"), "ต่ออายุแล้ว"); go("avIdGo", () => post("/identity"), "บันทึกแล้ว");
  let to = null; content.querySelectorAll("[data-avst]").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.avst === "active") { try { await post("/status", { status: "active" }); toast("เปิดใช้งานแล้ว"); render(); } catch (err) { toast(errText(err), true); } return; }
    to = b.dataset.avst; $("avWhy").hidden = false; $("avWhyGo").textContent = b.textContent; $("avReason").focus();
  }));
  on("avWhyNo", "click", () => { $("avWhy").hidden = true; }); go("avWhyGo", () => post("/status", { status: to, reason: $("avReason").value.trim() }), "บันทึกแล้ว");
  const due = Number(($("avPanel") || { dataset: {} }).dataset.due || 0);
  on("avTax", "input", () => { $("avNet").textContent = `โอนสุทธิ ${baht(due - Number($("avTax").value || 0))}`; });
  go("avPayGo", () => post("/pay", { paid_on: $("avPaid").value, bank_ref: $("avRef").value.trim(), withheld: $("avTax").value, amount: due }), "บันทึกการจ่ายแล้ว");
}
