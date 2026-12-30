// พันธมิตรจังหวัด AgroLink — ส่วนกลาง (backend /admin/provincial/* · grant_provincial_agent_p1.sql)
// มอบเขต (ทุกจังหวัดมี CEO ได้หลายราย · 1 รายถือได้หลายจังหวัด) · เปลี่ยนสถานะ นำร่อง/ใช้งาน/ระงับ/สิ้นสุด · อนุมัติ/ตีกลับหน้าเว็บจังหวัด
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function provincialAgents() {
  const el = document.getElementById("provincialAdmin");
  if (!el) return;
  const ST = { pilot: ["นำร่อง", "status-pending"], active: ["ใช้งาน", "status-approved"], suspended: ["ระงับชั่วคราว", "status-declined"] };
  const NEXT = { pilot: [["active", "เปิดใช้งาน"], ["suspended", "ระงับ"], ["ended", "สิ้นสุด"]], active: [["suspended", "ระงับ"], ["ended", "สิ้นสุด"]],
    suspended: [["active", "เปิดคืน"], ["ended", "สิ้นสุด"]] };
  const PAGE = { draft: "ร่าง", pending: "รอตรวจ", published: "เผยแพร่", rejected: "ตีกลับ" };
  const ERR = { province_taken: "เพิ่ม CEO รายใหม่ไม่ได้ ต้องรัน grant_provincial_multi_ceo_mc1.sql ก่อน", exclusive_contract: "สัญญาของ CEO เดิมระบุว่าจังหวัดนี้มีรายเดียว ตกลงแก้สัญญากับ CEO เดิมก่อน", agent_has_province: "รายนี้ดูแลจังหวัดนี้อยู่แล้ว", multi_ceo_not_ready: "ยังไม่ได้รัน grant_provincial_multi_ceo_mc1.sql", agent_not_verified: "CEO จังหวัดยังไม่ผ่าน KYB หรือบทบาทยังไม่อนุมัติ",
    invalid_transition: "เปลี่ยนสถานะนี้ไม่ได้", contract_required: "ต้องลงนามสัญญาให้ครบก่อนจึงมอบเขตได้", use_appointment_order: "สัญญานี้มาจากใบสมัคร ให้ออกคำสั่งแต่งตั้งที่เมนูคัดเลือก CEO จังหวัด", recheck_failed: "ยังคืนสิทธิ์ไม่ได้ สัญญา ใบประกาศ หรือบัญชีไม่ผ่านการตรวจซ้ำ ดูที่เมนูคัดเลือก CEO จังหวัด", page_not_pending: "หน้านี้ไม่ได้รอตรวจแล้ว", invalid_input: "ข้อมูลไม่ถูกต้อง" };
  const FIELD = { province_code: "จังหวัด", agent_org_id: "CEO จังหวัด", starts_on: "วันเริ่ม", ends_on: "วันสิ้นสุด", note: "เหตุผล/หมายเหตุ" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const SITE = new URL("../", window.location.href).href;
  const provinceUrl = (slug) => (["localhost", "127.0.0.1"].includes(window.location.hostname) ? `${SITE}province.html?p=${slug}` : `${SITE}province/${slug}`);
  let filter = "";
  /** สัญญาของ CEO เดิมเขียนว่ารายเดียว: ถามก่อน แล้วส่งซ้ำ */
  const askEx = async (send) => { try { return await send({}); } catch (x) { const b = (x && x.body) || {}; if (b.error !== "exclusive_contract" || !window.confirm(`สัญญาเดิมระบุว่าจังหวัดนี้มี CEO รายเดียว\n${b.contracts.map((k) => `${k.by} (${k.contract_no})`).join("\n")}\n\nเพิ่มรายใหม่ได้เมื่อตกลงแก้สัญญาเป็นหนังสือกับ CEO เดิมแล้ว\nตกลงแก้สัญญาแล้วใช่หรือไม่?`)) throw x; return send({ ack_exclusive: true }); } }; // eslint-disable-line no-alert

  async function load() {
    try {
      const [pv, ag, pages] = await Promise.all([
        AgroLinkAdminAPI.get("/admin/provincial/provinces"),
        AgroLinkAdminAPI.get("/admin/provincial/agents"),
        AgroLinkAdminAPI.get("/admin/provincial/pages"),
      ]);
      const pageKey=p=>escapeHtml(p.ceo_code ? "site-"+p.ceo_code : p.province_code);
      const visible=pages.pages.filter(p=>p.ceo_code && p.published_at);
      pages.pages=pages.pages.filter(p=>p.status==="pending");
      // รัน grant_provincial_contract_ct1.sql แล้ว: มอบเขตได้เฉพาะผู้ที่ลงนามสัญญาครบ (js/provincial-contracts.js)
      const ct = await AgroLinkAdminAPI.get("/admin/provincial/contracts").catch(() => null);
      const deals = ct && ct.ready ? ct.contracts.filter((k) => ["offered", "submitted"].includes(k.status) || (k.status === "signed" && !k.territory_id)) : null;
      const deal = (p) => deals.find((k) => k.province_code === p.province_code && k.status === "signed") || deals.find((k) => k.province_code === p.province_code);
      const list = (p) => (p.ceos && p.ceos.length ? p.ceos : p.territory_id ? [p] : []); // จังหวัดหลาย CEO = หลายรายการ
      const ready = ag.agents.filter((a) => a.ready);
      const assigned = pv.provinces.filter((p) => p.territory_id);
      const rows = pv.provinces.filter((p) => (filter === "open" ? p.territory_id : filter === "none" ? !p.territory_id : true));
      el.innerHTML = `
        <div class="summary-grid" style="margin-bottom:14px;">
          <div class="stat-card"><div class="label">จังหวัดที่มี CEO</div><div class="value">${num(assigned.length)} / ${num(pv.provinces.length)}</div></div>
          <div class="stat-card"><div class="label">CEO จังหวัดพร้อมรับเขต</div><div class="value">${num(ready.length)}</div><div class="sub">ผ่าน KYB + บทบาท · รอตรวจอีก ${num(ag.agents.length - ready.length)}</div></div>
          <div class="stat-card"><div class="label">หน้าเว็บรอตรวจ</div><div class="value">${num(pages.pages.length)}</div></div>
        </div>
        ${pages.pages.length ? `<div class="section-title" style="font-size:16px;">🌐 หน้าเว็บจังหวัดรอตรวจ</div>${pages.pages.map((p) => `<div class="item-card">
          <div class="row"><span class="title">${escapeHtml(p.province_name_th)} · ${escapeHtml(p.agent_name || "")}</span><span class="badge status-active">รอตรวจ</span></div>
          <div class="detail-line"><strong>${escapeHtml(p.draft.headline || "")}</strong></div>
          <div class="detail-line" style="white-space:pre-line;">${escapeHtml(p.draft.about || "")}</div>
          <div class="detail-line muted">${["office_address", "phone", "email", "line_id", "facebook_url"].filter((k) => p.draft[k]).map((k) => escapeHtml(p.draft[k])).join(" · ")}</div>
          ${(p.featured_names || []).length ? `<div class="detail-line"><strong>สมาชิกเด่น ${p.featured_names.length} ราย:</strong> ${p.featured_names.map((n) => escapeHtml(n)).join(" · ")}</div>` : ""}
          ${p.draft.logo_file_id ? `<div data-cover="${pageKey(p)}" data-asset="logo" class="detail-line muted">กำลังโหลดโลโก้…</div>` : ""}
          ${p.draft.cover_file_id ? `<div data-cover="${pageKey(p)}" class="detail-line muted">กำลังโหลดภาพปก…</div>` : ""}
          ${(p.draft.news || []).map(n=>`<div class="detail-line" style="white-space:pre-line;overflow-wrap:anywhere"><b>${escapeHtml(({news:"ข่าวสาร",product:"สินค้าเด่น",urgent:"ประกาศขายด่วน",transport:"บริการขนส่ง",event:"กิจกรรมในจังหวัด"})[n.kind]||"ข่าวสาร")} · ${escapeHtml(n.title)}</b> · ${escapeHtml(n.date)}${n.until?" ถึง "+escapeHtml(n.until):""}<br>${escapeHtml(n.body||"")}${n.url?` <a href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.url)}</a>`:""}</div>`).join("")}
          ${p.published ? `<div class="detail-line muted">ฉบับที่เผยแพร่อยู่: ${escapeHtml(p.published.headline || "")}</div>` : ""}
          <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-approve="${pageKey(p)}">อนุมัติเผยแพร่</button>
            <input data-reject-note="${pageKey(p)}" maxlength="500" placeholder="เหตุผลที่ตีกลับ" style="max-width:280px;">
            <button type="button" class="btn btn-decline btn-sm" data-reject="${pageKey(p)}">ตีกลับ</button></div></div>`).join("")}` : ""}
        ${visible.map(p=>`<div class="item-card"><b>${escapeHtml(p.province_name_th)} · ${escapeHtml(p.agent_name)}</b> · ${escapeHtml(p.published?.headline || "")}
          <button type="button" data-hide-page="${pageKey(p)}" class="btn btn-ghost btn-sm">ซ่อนเนื้อหาเว็บนี้</button></div>`).join("")}
        <div class="section-title" style="font-size:16px;">📍 77 จังหวัด</div>
        <div class="filter-bar"><div class="field"><label>แสดง</label><select id="pvFilter">
          <option value="" ${filter === "" ? "selected" : ""}>ทุกจังหวัด</option><option value="open" ${filter === "open" ? "selected" : ""}>มี CEO แล้ว</option>
          <option value="none" ${filter === "none" ? "selected" : ""}>ยังไม่มี CEO</option></select></div></div>
        <div class="panel" style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13.5px;">
          <thead><tr style="text-align:left; color:var(--gray-500);"><th style="padding:6px;">จังหวัด</th><th>CEO จังหวัด / สถานะ</th><th style="text-align:right;">องค์กร</th>
            <th style="text-align:right;">เกษตรกร</th><th style="text-align:right;">สมัครผ่านลิงก์</th><th>หน้าเว็บ</th><th>จัดการ</th></tr></thead>
          <tbody>${rows.map((p) => `<tr style="border-top:1px solid #eef0ee;" data-pv="${p.province_code}">
            <td style="padding:6px;"><a href="${provinceUrl(p.slug)}" target="_blank" rel="noopener">${escapeHtml(p.province_name_th)}</a><div class="muted" style="font-size:12px;">${escapeHtml(p.region_th)}</div>
              ${p.territory_id || p.subdomain_enabled ? `<label class="muted" style="font-size:12px; display:flex; gap:4px; align-items:center;" title="เปิดโดเมนย่อยของจังหวัด (ต้องตั้ง DNS wildcard ก่อน — DEPLOY.md ข้อ 68)"><input type="checkbox" data-sub="${p.province_code}" ${p.subdomain_enabled ? "checked" : ""} style="width:auto;"> โดเมนย่อย</label>
                ${p.subdomain_enabled ? `<a href="${escapeHtml(p.subdomain_url)}" target="_blank" rel="noopener" style="font-size:12px;">${escapeHtml(p.subdomain_url.replace("https://", ""))}</a>` : ""}` : ""}</td>
            <td>${list(p).length > 1 ? `<span class="badge status-active" style="font-size:11px;">CEO ${num(list(p).length)} ราย</span>` : ""}${list(p).map((t) => `<div style="padding:3px 0;">${escapeHtml(t.agent_name)} <span class="badge ${ST[t.status][1]}">${ST[t.status][0]}</span><div class="muted" style="font-size:12px;">${t.ceo_code ? `<strong>${escapeHtml(t.ceo_code)}</strong> · ` : ""}${t.scope_label ? `${escapeHtml(t.scope_label)} · ` : ""}ตั้งแต่ ${escapeHtml(t.starts_on)}${t.ends_on ? ` ถึง ${escapeHtml(t.ends_on)}` : ""}${t.contract_no ? ` · ${escapeHtml(t.contract_no)}` : ""}${t.shared ? ` · สมาชิก ${num(t.members)} ราย` : ""}</div></div>`).join("") || '<span class="muted">–</span>'}</td>
            <td style="text-align:right;">${num(p.organizations)}</td><td style="text-align:right;">${num(p.farmers)}</td><td style="text-align:right;">${p.territory_id ? num(p.referrals) : "–"}</td>
            <td>${p.page_status ? escapeHtml(PAGE[p.page_status]) : "–"}${p.published_at ? `<button type="button" data-hide-page="${p.province_code}" class="btn btn-ghost btn-sm">ซ่อนเนื้อหา</button>` : ""}</td>
            <td>${list(p).map((t) => `<select data-next="${t.territory_id}" aria-label="เปลี่ยนสถานะ ${escapeHtml(t.agent_name)}" style="max-width:130px; margin-bottom:4px;"><option value="">${p.multi_ceo ? escapeHtml(t.ceo_code) : "เปลี่ยนสถานะ"}…</option>${NEXT[t.status].map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>`).join("")}
              ${list(p).length && !pv.multi_ready ? "" : `${!deals ? `<button type="button" class="btn btn-ghost btn-sm" data-assign="${p.province_code}">${list(p).length ? "+ เพิ่ม CEO" : "มอบเขต"}</button>`
    : `${!deal(p) ? "" : deal(p).status !== "signed" ? `<div class="muted">รอลงนามสัญญา: ${escapeHtml(deal(p).agent_name)}</div>` : deal(p).from_application ? '<div class="muted">รอคำสั่งแต่งตั้งที่เมนูคัดเลือก CEO จังหวัด</div>' : `<button type="button" class="btn btn-ghost btn-sm" data-assign="${p.province_code}">มอบเขต</button>`}
              <button type="button" class="btn btn-ghost btn-sm" data-pick="${p.province_code}">${list(p).length || deal(p) ? "+ เพิ่ม CEO" : "คัดเลือกผู้สมัคร"}</button>`}`}</td></tr>
            <tr data-form="${p.province_code}" style="display:none;"><td colspan="7" style="padding:8px 6px 14px;"><div class="form-grid">
              ${deals ? `<input type="hidden" data-f="agent_org_id" value="${deal(p) ? deal(p).agent_org_id : ""}"><div class="field" style="grid-column:1/-1;">มอบเขตให้ <strong>${escapeHtml(deal(p) ? deal(p).agent_name : "")}</strong> ตามสัญญา ${escapeHtml(deal(p) ? deal(p).contract_no : "")} ตั้งแต่ ${escapeHtml(deal(p) ? deal(p).starts_on : "")} ถึง ${escapeHtml(deal(p) ? deal(p).ends_on : "")}</div>` : `<div class="field"><label>CEO จังหวัด</label><select data-f="agent_org_id"><option value="">— เลือก CEO จังหวัด —</option>${ready.map((a) => `<option value="${a.org_id}">${escapeHtml(a.org_name)}${a.territories.length ? ` (ถืออยู่ ${a.territories.length} จังหวัด)` : ""}</option>`).join("")}</select></div>`}
              <div class="field"><label>สถานะเริ่มต้น</label><select data-f="status"><option value="pilot">นำร่อง</option><option value="active">ใช้งาน</option></select></div>
              ${deals ? "" : `<div class="field"><label>วันเริ่ม</label><input type="date" data-f="starts_on" value="${today()}"></div>
              <div class="field"><label>วันสิ้นสุดสัญญา (ไม่บังคับ)</label><input type="date" data-f="ends_on"></div>
              <div class="field"><label>เลขที่สัญญา</label><input data-f="contract_no" maxlength="60"></div>`}
              ${!deals && list(p).length ? '<div class="field"><label>ขอบเขตที่ดูแล</label><input data-f="scope_label" maxlength="200" placeholder="เช่น อำเภอเมืองและตลาดกลาง"></div>' : ""}
              <div class="field"><label>หมายเหตุ</label><input data-f="note" maxlength="500"></div></div>
              ${list(p).length && !p.multi_ceo ? `<div class="detail-line" style="background:#fff7e0; border-radius:8px; padding:10px 12px; margin:8px 0;">จังหวัดนี้มี CEO อยู่แล้ว: <strong>${escapeHtml(list(p)[0].agent_name)}</strong><br>เมื่อเพิ่มรายใหม่ สมาชิกเดิมอยู่กับ CEO เดิม สมาชิกที่สมัครหลังจากนี้ให้ส่วนกลางยืนยันผู้ดูแลทีละราย</div>` : ""}
              <button type="button" class="btn btn-primary btn-sm" data-assign-save="${p.province_code}">บันทึกการมอบเขต</button>
              ${ready.length || deals ? "" : '<span class="detail-line muted"> ยังไม่มี CEO ที่ผ่าน KYB + บทบาท</span>'}</td></tr>`).join("")}</tbody></table></div>`;
      // ภาพปกร่างที่รอตรวจ (ต้องส่ง token)
      el.querySelectorAll("[data-cover]").forEach(async (box) => {
        try {
          const r = await fetch(`${API_BASE}/admin/provincial/pages/${box.dataset.cover}/cover?which=draft&asset=${box.dataset.asset || "cover"}`, { headers: { Authorization: `Bearer ${AgroLinkAdminAPI.getSession().access_token}` } });
          box.innerHTML = r.ok ? `<img src="${URL.createObjectURL(await r.blob())}" alt="ภาพปก" style="max-width:420px; max-height:200px; border-radius:8px;">` : "โหลดภาพปกไม่สำเร็จ";
        } catch (e) { box.textContent = "โหลดภาพปกไม่สำเร็จ"; }
      });
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  el.addEventListener("change", async (e) => {
    if (e.target.id === "pvFilter") { filter = e.target.value; load(); return; }
    if (e.target.dataset.sub) {
      try {
        const r = await AgroLinkAdminAPI.post(`/admin/provincial/provinces/${e.target.dataset.sub}/subdomain`, { enabled: e.target.checked });
        toast(r.enabled ? `เปิดโดเมนย่อยแล้ว: ${r.url.replace("https://", "")}` : "ปิดโดเมนย่อยแล้ว — กลับไปใช้หน้าแบบ path"); load();
      } catch (err) { toast(errText(err), true); e.target.checked = !e.target.checked; }
      return;
    }
    const s = e.target.closest("[data-next]");
    if (!s || !s.value) return;
    const to = s.value;
    let note = null;
    if (to === "ended") {
      note = window.prompt("เหตุผลที่สิ้นสุดเขต (ลิงก์ชวนของ CEO รายนี้จะปิด และหน้าเว็บจังหวัดที่ CEO รายนี้ดูแลจะถูกล้าง)"); // eslint-disable-line no-alert
      if (!note) { s.value = ""; return; }
    } else if (!window.confirm(`ยืนยันเปลี่ยนสถานะเป็น "${(NEXT.pilot.concat(NEXT.suspended).find(([k]) => k === to) || [0, to])[1]}"?${to === "suspended" ? "\nระหว่างระงับ คำสั่งซื้อที่ยืนยันระหว่างนั้นจะไม่นับส่วนแบ่งให้ CEO รายนี้ (เปิดคืนแล้วนับต่อ ไม่นับย้อนหลัง)" : ""}`)) { s.value = ""; return; } // eslint-disable-line no-alert
    try {
      await AgroLinkAdminAPI.post(`/admin/provincial/territories/${s.dataset.next}/status`, { status: to, note });
      toast("เปลี่ยนสถานะแล้ว"); load(); document.dispatchEvent(new CustomEvent("agrolink:territory-changed"));
    } catch (err) { toast(errText(err), true); s.value = ""; }
  });
  el.addEventListener("click", async (e) => {
    const t = e.target;
    const pk = t.closest("[data-pick]"); if (pk) { document.dispatchEvent(new CustomEvent("agrolink:select-agent", { detail: pk.dataset.pick })); return; }
    const a = t.closest("[data-assign]");
    if (a) { const f = el.querySelector(`[data-form="${a.dataset.assign}"]`); f.style.display = f.style.display === "none" ? "" : "none"; return; }
    const sv = t.closest("[data-assign-save]");
    const hide = t.closest("[data-hide-page]");
    const ap = t.closest("[data-approve]");
    const rj = t.closest("[data-reject]");
    try {
      if (sv) {
        const code = sv.dataset.assignSave;
        const f = el.querySelector(`[data-form="${code}"]`);
        const body = { province_code: code };
        f.querySelectorAll("[data-f]").forEach((i) => { if (i.value.trim()) body[i.dataset.f] = i.value.trim(); });
        const done = (await askEx((ack) => AgroLinkAdminAPI.post("/admin/provincial/territories", { ...body, ...ack }))).territory;
        document.dispatchEvent(new CustomEvent("agrolink:territory-changed"));
        toast(done.kept === undefined ? "มอบเขตแล้ว — ระบบสร้างลิงก์ชวนสมัครของหน้าเว็บจังหวัดให้ CEO จังหวัด" : `เพิ่ม CEO แล้ว สมาชิกเดิม ${num(done.kept)} รายอยู่กับ CEO เดิม`);
      } else if (hide) {
        if (!confirm("ซ่อนเนื้อหาที่เผยแพร่ของเว็บไซต์นี้และคงร่างไว้เพื่อส่งตรวจใหม่หรือไม่?")) return;
        await AgroLinkAdminAPI.post(`/admin/provincial/pages/${hide.dataset.hidePage}/withdraw`, {});
        toast("ซ่อนเนื้อหาแล้ว");
      } else if (ap) {
        await AgroLinkAdminAPI.post(`/admin/provincial/pages/${ap.dataset.approve}/approve`, {});
        toast("อนุมัติแล้ว — หน้าเว็บจังหวัดเผยแพร่ฉบับใหม่");
      } else if (rj) {
        const note = el.querySelector(`[data-reject-note="${rj.dataset.reject}"]`).value.trim();
        if (note.length < 2) { toast("กรอกเหตุผลที่ตีกลับ", true); return; }
        await AgroLinkAdminAPI.post(`/admin/provincial/pages/${rj.dataset.reject}/reject`, { note });
        toast("ตีกลับแล้ว");
      } else return;
      load();
    } catch (err) { toast(errText(err), true); }
  });
  document.addEventListener("agrolink:contracts-changed", load);
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
