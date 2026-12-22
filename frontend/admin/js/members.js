// สมาชิกทั้งประเทศ — ส่วนกลาง (backend /admin/members · /admin/member-links · grant_national_member_m1.sql)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function nationalMembers() {
  const el = document.getElementById("nationalMembers"); if (!el) return;
  const PROVS = typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : [];
  const TYPE = { individual: "บุคคล", organization: "องค์กร" }; const VER = { verified: ["ตรวจสอบแล้ว", "status-approved"], contact: ["ยืนยันเบอร์/LINE", "status-pending"], none: ["ยังไม่ยืนยัน", "status-declined"] };
  const KIND = { merged: "รวมเลขสมาชิก", merged_away: "ถูกรวมเข้ากับเลขอื่น", account_unlinked: "แยกบัญชีออก", restored: "กลับมาใช้เลขเดิม", manage_linked: "เชื่อมผู้ดูแลองค์กร", manage_ended: "เลิกเป็นผู้ดูแล", registered: "สมัครสมาชิก", activated: "เปิดบริการ" };
  const BST = { active: "เปิดใช้แล้ว", review: "รอตรวจสอบ", rejected: "ไม่ผ่าน", not_activated: "ยังไม่เปิดบริการ", contact: "ทีมงานต้องติดต่อกลับ" };
  const ERR = { membership_not_ready: "ยังไม่ได้รัน grant_national_member_m1.sql", link_not_found: "รายการนี้ถูกยกเลิกไปแล้ว", primary_account: "บัญชีหลักของเลขสมาชิกแยกออกไม่ได้", member_not_found: "ไม่พบสมาชิก" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field === "reason" ? "ใส่เหตุผลอย่างน้อย 5 ตัวอักษร" : ERR[b.error || e.message] || e.message; };
  const num = (n) => Number(n || 0).toLocaleString("th-TH"); const when = (v) => new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }); const h = escapeHtml;
  const SRC = { legacy: "มีบัญชีก่อนเปิดระบบสมาชิก", web: "ฟอร์มสมัครเดิม", main_web: "เว็บไซต์หลัก", provincial_web: "เว็บไซต์จังหวัด", referral: "ลิงก์แนะนำ / QR", staff: "เจ้าหน้าที่ช่วยสมัคร" };
  const f = { q: "", region: "", type: "", verification: "", source: "", activated: "", page: 1 }; let seq = 0;

  function shell(s) {
    const card = (label, v, note) => `<div class="stat-card"><div class="label">${label}</div><div class="value">${num(v)}</div>${note ? `<div class="sub">${note}</div>` : ""}</div>`;
    const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, t]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${h(t)}</option>`).join("")}</select>`;
    el.innerHTML = `
      ${s.missing ? `<div class="error-box show">มี ${num(s.missing)} บัญชีที่ยังไม่มีเลขสมาชิก — รัน grant_national_member_m1.sql ซ้ำเพื่อออกเลขให้</div>` : ""}
      <div class="summary-grid" id="nmStats">${card("สมาชิกทั้งหมด", s.total, `บุคคล ${num(s.individuals)} · องค์กร ${num(s.organizations)}`)}${card("ใหม่เดือนนี้", s.new_month)}${card("ตรวจสอบตัวตนแล้ว", s.verified)}${card("ยังไม่เปิดบริการ", s.not_activated)}${card("ใช้หลายบัญชี", s.multi_account)}${card("ยังไม่ระบุจังหวัด", s.no_province)}</div>
      <p class="muted" style="font-size:12.5px;">ไม่นับข้อมูลตัวอย่าง พันธมิตรจังหวัด และบัญชีที่ปิดแล้ว · ความยินยอม: ${s.consents.map((c) => `${h(c.title_th)} ${num(c.granted)} ราย`).join(" · ")}</p>
      <div class="filter-bar">
        <div class="field"><label for="nmQ">ค้นหา</label><input id="nmQ" type="search" maxlength="80" placeholder="เลขสมาชิก หรือชื่อ" value="${h(f.q)}"></div>
        <div class="field"><label for="nmRegion">จังหวัด</label>${sel("nmRegion", [["", "ทุกจังหวัด"], ["none", "ยังไม่ระบุ"], ...PROVS.map((x) => [x[0], x[1]])], f.region)}</div>
        <div class="field"><label for="nmType">ประเภท</label>${sel("nmType", [["", "ทั้งหมด"], ["individual", "บุคคล"], ["organization", "องค์กร"]], f.type)}</div>
        <div class="field"><label for="nmVer">ตัวตน</label>${sel("nmVer", [["", "ทั้งหมด"], ...Object.entries(VER).map(([k, v]) => [k, v[0]])], f.verification)}</div>
        <div class="field"><label for="nmSrc">ช่องทางสมัคร</label>${sel("nmSrc", [["", "ทั้งหมด"], ...Object.entries(SRC)], f.source)}</div>
        <div class="field"><label for="nmAct">การเปิดบริการ</label>${sel("nmAct", [["", "ทั้งหมด"], ["0", "ยังไม่เปิดบริการ"]], f.activated)}</div>
      </div><div id="nmList"></div>`;
  }
  async function list() {
    const mine = seq += 1; const box = document.getElementById("nmList"); box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/members?${new URLSearchParams(f)}`); if (mine !== seq) return; // มีการค้นหาใหม่กว่าแล้ว
      const pages = Math.max(1, Math.ceil(d.total / d.page_size));
      box.innerHTML = d.members.length ? `<div class="muted" style="margin:6px 0;">${num(d.total)} ราย</div>
        ${d.members.map((m) => `<div class="item-card"><div class="row"><span class="title">${h(m.display_name)} <span class="muted">${TYPE[m.member_type]}</span></span><span class="badge ${VER[m.verification][1]}">${VER[m.verification][0]}</span></div>
          <div class="detail-line"><strong>${h(m.member_code)}</strong> · ${h(m.province_name_th || "ยังไม่ระบุจังหวัด")} · ${h(m.kinds_th.join(", ") || "ยังไม่เปิดบริการ")}${m.managed ? ` · ดูแล ${num(m.managed)} องค์กร` : ""}</div>
          <div class="detail-line muted">สมัคร ${when(m.created_at)} · ${SRC[m.source]}</div>
          <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-open="${m.member_id}" aria-expanded="false">รายละเอียด</button></div><div data-detail="${m.member_id}"></div></div>`).join("")}
        ${pages > 1 ? `<div class="action-row" style="align-items:center;"><button type="button" class="btn btn-ghost btn-sm" data-go="${d.page - 1}" ${d.page <= 1 ? "disabled" : ""}>ก่อนหน้า</button><span>หน้า ${num(d.page)} / ${num(pages)}</span><button type="button" class="btn btn-ghost btn-sm" data-go="${d.page + 1}" ${d.page >= pages ? "disabled" : ""}>ถัดไป</button></div>` : ""}` : '<div class="empty-state">ไม่พบสมาชิกตามเงื่อนไขนี้</div>';
    } catch (e) { if (mine === seq) box.innerHTML = `<div class="empty-state">${h(errText(e))}</div>`; }
  }
  async function detail(id) {
    const box = el.querySelector(`[data-detail="${id}"]`); const btn = el.querySelector(`[data-open="${id}"]`); btn.setAttribute("aria-expanded", "true"); btn.textContent = "ปิดรายละเอียด";
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/members/${id}`);
      const line = (a, label) => `<div class="detail-line">${h(a.name)} <span class="muted">${h([a.kind_th, a.member_code].filter(Boolean).join(" · "))}</span>${label ? ` <button type="button" class="btn btn-decline btn-sm" data-unlink="${a.link_id}" data-of="${id}">${label}</button>` : ""}</div>`;
      const self = d.accounts.filter((a) => a.relation === "self"); const mng = d.accounts.filter((a) => a.relation === "manages"); const can = self.some((a) => a.removable) || mng.length || d.managers.length;
      box.innerHTML = `<div class="panel" style="margin-top:8px;">
        ${d.registration ? `<strong>การสมัคร</strong><div class="detail-line">${SRC[d.registration.channel]}${d.registration.page_province ? ` จังหวัด${h(d.registration.page_province)}` : ""}${d.registration.code ? ` · รหัส ${h(d.registration.code)} (${h(d.registration.label)}) ${h(d.registration.agent_name)}` : ""}${d.registration.assisted_by ? ` · ผู้ช่วยสมัคร ${h(d.registration.assisted_by)}` : ""}</div>` : ""}
        ${d.businesses && d.businesses.length ? `<strong>ธุรกิจ</strong>${d.businesses.map((b) => `<div class="detail-line">${h(b.th)}${b.note ? ` (${h(b.note)})` : ""} <span class="muted">${BST[b.status]}</span></div>`).join("")}` : ""}
        <strong>บัญชีในเลขนี้</strong>${self.length ? "" : '<div class="detail-line muted">ยังไม่มี</div>'}${self.map((a) => line(a, a.removable ? "แยกบัญชี" : "")).join("")}
        ${mng.length ? `<strong>องค์กรที่ดูแล</strong>${mng.map((a) => line(a, "เลิกเชื่อม")).join("")}` : ""}${d.managers.length ? `<strong>ผู้ดูแลองค์กร</strong>${d.managers.map((a) => line(a, "เลิกเชื่อม")).join("")}` : ""}
        ${can ? `<div class="field" style="max-width:380px;"><label>เหตุผล (จำเป็นเมื่อแยกหรือเลิกเชื่อม)</label><input data-reason="${id}" maxlength="500"></div>` : ""}
        ${d.previous_codes.length ? `<div class="detail-line muted">เลขเดิมที่รวมเข้ามา: ${d.previous_codes.map(h).join(", ")}</div>` : ""}
        <strong>ความยินยอม</strong>${d.consents.map((c) => `<div class="detail-line">${h(c.title_th)}: ${c.granted ? (c.optional ? "ยินยอม" : "รับทราบ") : c.outdated ? "ต้องขอใหม่ (ข้อความเปลี่ยน)" : c.answered_at ? "ไม่ยินยอม" : "ยังไม่ได้ตอบ"}${c.answered_at ? ` <span class="muted">${when(c.answered_at)}</span>` : ""}</div>`).join("")}
        ${d.events.length ? `<strong>ประวัติ</strong>${d.events.map((x) => `<div class="detail-line muted">${when(x.created_at)} · ${KIND[x.kind]} ${h([x.detail.name, x.detail.from, x.detail.into, x.detail.code, x.detail.organization, x.detail.person].filter(Boolean).join(" · "))}${x.detail.reason ? ` · เหตุผล: ${h(x.detail.reason)}` : ""}${x.actor.startsWith("admin") ? " · โดยส่วนกลาง" : ""}</div>`).join("")}` : ""}</div>`;
    } catch (e) { box.innerHTML = `<div class="empty-state">${h(errText(e))}</div>`; }
  }
  async function load() { try { shell(await AgroLinkAdminAPI.get("/admin/members/stats")); list(); } catch (e) { el.innerHTML = `<div class="empty-state">${h(errText(e))}</div>`; } }

  let timer; const refilter = () => { f.page = 1; list(); };
  el.addEventListener("input", (e) => { if (e.target.id === "nmQ") { f.q = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(refilter, 300); } });
  el.addEventListener("change", (e) => { const k = { nmRegion: "region", nmType: "type", nmVer: "verification", nmSrc: "source", nmAct: "activated" }[e.target.id]; if (k) { f[k] = e.target.value; refilter(); } });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.go) { f.page = Number(d.go); list(); } else if (d.open) {
      if (b.getAttribute("aria-expanded") === "true") { b.setAttribute("aria-expanded", "false"); b.textContent = "รายละเอียด"; el.querySelector(`[data-detail="${d.open}"]`).innerHTML = ""; } else detail(d.open);
    } else if (d.unlink) {
      b.disabled = true;
      try { const r = await AgroLinkAdminAPI.post(`/admin/member-links/${d.unlink}/end`, { reason: el.querySelector(`[data-reason="${d.of}"]`).value.trim() }); toast(r.member_code ? `แยกบัญชีแล้ว กลับไปใช้เลข ${r.member_code}` : "เลิกเชื่อมแล้ว"); load(); } catch (err) { b.disabled = false; toast(errText(err), true); }
    }
  });
  document.querySelectorAll('[data-page="national-members"]').forEach((x) => x.addEventListener("click", load));
}());
