// ที่ปรึกษาธุรกิจจังหวัด ที่ CEO แต่งตั้ง — ส่วนกลาง: เพดานอัตรา ตรวจสอบ และระงับ (backend /admin/provincial/advisors · /advisor-cap · grant_provincial_advisor_ad1.sql)
// CEO เป็นผู้แต่งตั้งและกำหนดอัตราเอง ส่วนกลางไม่ต้องอนุมัติรายคน · โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function provincialAdvisors() {
  const el = document.getElementById("provincialAdvisors");
  if (!el) return;
  const e = escapeHtml; const n = (v) => Number(v || 0).toLocaleString("th-TH"); const baht = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  const mon = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString("th-TH", { year: "numeric", month: "long", timeZone: "UTC" });
  const nextMonth = () => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
  const ERR = { duty_required: "บัญชีของท่านไม่มีหน้าที่ทำรายการนี้", advisor_status_conflict: "สถานะเปลี่ยนไปแล้ว กดโหลดใหม่", advisor_ended: "พ้นตำแหน่งแล้ว", advisor_not_ready: "ยังไม่ได้รัน grant_provincial_advisor_ad1.sql" };
  const FIELD = { cap_percent: "เพดาน %", effective_from: "เดือนที่เริ่มใช้ (ตั้งแต่เดือนหน้า)", reason: "เหตุผล", note: "หมายเหตุ" };
  const errText = (x) => { const b = (x && x.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || x.message] || x.message; };
  const badge = (a) => `<span class="badge ${a.status === "active" && !a.expired ? "status-approved" : a.status === "invited" || a.expired ? "status-pending" : "status-declined"}">${e(a.status_th)}</span>`;
  const TD = 'style="padding:6px; border-bottom:1px solid #eef0ee; vertical-align:top;"'; const NUM = 'style="padding:6px; border-bottom:1px solid #eef0ee; vertical-align:top; text-align:right; white-space:nowrap;"';
  let filter = ""; let asking = null;
  async function load() {
    try {
      const [cap, d] = await Promise.all([AgroLinkAdminAPI.get("/admin/provincial/advisor-cap").catch(() => null), AgroLinkAdminAPI.get("/admin/provincial/advisors")]);
      const head = '<div class="section-title" style="font-size:16px; margin-top:22px;">🤝 ที่ปรึกษาธุรกิจจังหวัด (CEO จังหวัดแต่งตั้งเอง)</div>';
      if (!d.ready) { el.innerHTML = `${head}<div class="panel" style="border:1px solid #e3ae36;">ยังไม่ได้รัน grant_provincial_advisor_ad1.sql จึงยังแต่งตั้งที่ปรึกษาไม่ได้ ส่วนอื่นใช้งานได้ตามปกติ</div>`; return; }
      const rows = d.advisors.filter((a) => !filter || a.status === filter); const T = (h, r) => `<th style="text-align:${r ? "right" : "left"}; padding:6px;">${h}</th>`;
      el.innerHTML = `${head}
        <p class="muted" style="font-size:13px; margin:-4px 0 8px;">CEO จังหวัดแต่งตั้งและกำหนดอัตราเอง ที่ปรึกษาได้ส่วนแบ่งจากส่วนของจังหวัด ส่วนกลางและกองทุนได้เท่าเดิม ส่วนกลางกำหนดเพดาน ตรวจสอบ และระงับได้</p>
        ${cap && cap.ready ? `<div class="panel" id="paCap"><strong>เพดานอัตราตอนนี้ ${n(cap.current)}% ของส่วนแบ่งที่จังหวัดได้รับ</strong>${cap.next ? `<div>เปลี่ยนเป็น ${n(cap.next.cap_percent)}% ตั้งแต่ ${mon(cap.next.effective_from)}</div>` : ""}
          <div class="form-grid" style="margin-top:8px;"><div class="field"><label for="paPct">เพดานใหม่ %</label><input id="paPct" type="number" min="0" max="100" step="0.01"></div><div class="field"><label for="paFrom">เริ่มใช้เดือน</label><input id="paFrom" type="month" min="${nextMonth()}" value="${nextMonth()}"></div>
            <div class="field"><label for="paNote">หมายเหตุ</label><input id="paNote" maxlength="300"></div><div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="paSave">ตั้งเพดาน</button></div></div>
          <div class="muted" style="font-size:13px;">อัตราของที่ปรึกษาที่สูงกว่าเพดานใหม่จะคิดเท่าเพดาน ไม่ย้อนหลัง</div></div>` : ""}
        <div class="field" style="max-width:240px; margin:10px 0;"><label for="paSt">สถานะ</label><select id="paSt">${[["", "ทั้งหมด"], ["active", "ใช้งาน"], ["invited", "รอตอบรับ"], ["suspended", "ระงับชั่วคราว"], ["ended", "พ้นตำแหน่ง"]].map(([k, th]) => `<option value="${k}" ${k === filter ? "selected" : ""}>${th} (${n(d.advisors.filter((a) => !k || a.status === k).length)})</option>`).join("")}</select></div>
        <div class="panel" style="overflow-x:auto;"><table style="width:100%; min-width:820px; border-collapse:collapse; font-size:13.5px;"><thead><tr>${T("ที่ปรึกษา")}${T("CEO จังหวัด")}${T("สถานะ")}${T("อัตรา")}${T("รายที่แนะนำ", 1)}${T("ค้างจ่าย (บาท)", 1)}${T("จ่ายแล้ว (บาท)", 1)}<th></th></tr></thead>
          <tbody>${rows.map((a) => `<tr data-pa="${a.advisor_id}"><td ${TD}>${e(a.name)}<div class="muted" style="font-size:12.5px;">${e(a.advisor_no)}${a.member_code ? ` · ${e(a.member_code)}` : ""}</div></td><td ${TD}>${e(a.province_name_th)}<div class="muted" style="font-size:12.5px;">${e(a.agent_name)}</div></td>
            <td ${TD}>${badge(a)}${a.status_note && a.status !== "active" ? `<div class="muted" style="font-size:12.5px;">${a.suspended_by === "hq" ? "ส่วนกลาง: " : ""}${e(a.status_note)}</div>` : a.ends_on ? `<div class="muted" style="font-size:12.5px;">ถึง ${day(a.ends_on)}</div>` : ""}</td>
            <td ${TD}>${a.kind === "honorary" ? "ไม่รับส่วนแบ่ง" : `${n(a.percent === null ? (a.proposed || {}).percent : a.percent)}%`}</td><td ${NUM}>${n(a.referred)}</td><td ${NUM}>${baht(a.money.due + a.money.waiting)}</td><td ${NUM}>${baht(a.money.paid)}</td>
            <td ${TD}>${a.status === "active" ? `<button type="button" class="btn btn-ghost btn-sm" data-ask="${a.advisor_id}|suspended">ระงับ</button>` : ""}${a.status === "suspended" ? `<button type="button" class="btn btn-ghost btn-sm" data-resume="${a.advisor_id}">เปิดใช้งานต่อ</button> <button type="button" class="btn btn-decline btn-sm" data-ask="${a.advisor_id}|ended">ให้พ้นตำแหน่ง</button>` : ""}</td></tr>
            ${asking && asking.id === a.advisor_id ? `<tr><td colspan="8" ${TD}><label for="paWhy">เหตุผลที่${asking.to === "ended" ? "ให้พ้นตำแหน่ง" : "ระงับ"} (ที่ปรึกษาและ CEO จะเห็น)</label> <input id="paWhy" maxlength="300" style="width:min(420px, 100%); padding:8px 10px; border:1px solid #cfd8d2; border-radius:8px; font:inherit; box-sizing:border-box;"> <button type="button" class="btn btn-primary btn-sm" id="paGo">ยืนยัน</button> <button type="button" class="btn btn-ghost btn-sm" id="paNo">ไม่ทำ</button></td></tr>` : ""}`).join("") || '<tr><td colspan="8" class="muted" style="padding:8px;">ยังไม่มีที่ปรึกษา</td></tr>'}</tbody></table></div>`;
      const $ = (id) => document.getElementById(id);
      const send = async (b, fn, done) => { b.disabled = true; try { await fn(); toast(done); asking = null; load(); } catch (x) { toast(errText(x), true); b.disabled = false; } };
      if ($("paSave")) $("paSave").addEventListener("click", (ev) => send(ev.currentTarget, () => AgroLinkAdminAPI.post("/admin/provincial/advisor-cap", { cap_percent: $("paPct").value, effective_from: $("paFrom").value, note: $("paNote").value.trim() }), "ตั้งเพดานแล้ว"));
      $("paSt").addEventListener("change", (ev) => { filter = ev.target.value; load(); });
      el.querySelectorAll("[data-ask]").forEach((b) => b.addEventListener("click", async () => { const [id, to] = b.dataset.ask.split("|"); asking = { id, to }; await load(); if ($("paWhy")) $("paWhy").focus(); }));
      el.querySelectorAll("[data-resume]").forEach((b) => b.addEventListener("click", () => send(b, () => AgroLinkAdminAPI.post(`/admin/provincial/advisors/${b.dataset.resume}/status`, { status: "active" }), "เปิดใช้งานแล้ว")));
      if ($("paNo")) { $("paNo").addEventListener("click", () => { asking = null; load(); }); $("paGo").addEventListener("click", (ev) => send(ev.currentTarget, () => AgroLinkAdminAPI.post(`/admin/provincial/advisors/${asking.id}/status`, { status: asking.to, reason: $("paWhy").value.trim() }), "บันทึกแล้ว")); }
    } catch (err) { el.innerHTML = `<div class="detail-line muted">โหลดรายชื่อที่ปรึกษาไม่สำเร็จ: ${e(errText(err))}</div>`; }
  }
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
