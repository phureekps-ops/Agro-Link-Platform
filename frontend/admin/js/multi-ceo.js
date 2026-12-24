// สมาชิกและขอบเขตของจังหวัดที่มีหลาย CEO — ส่วนกลาง (backend /admin/provincial/member-ceo · /territories/:id/scope · grant_provincial_multi_ceo_mc1.sql)
// ระบบเสนอ CEO จากตลาด อำเภอ หรือประเภทธุรกิจ · มีผลเมื่อส่วนกลางยืนยัน · ย้ายภายหลังได้พร้อมเหตุผล ไม่ย้อนหลัง
// โหลดหลัง js/dashboard.js และ js/districts.js
(function multiCeo() {
  const el = document.getElementById("multiCeo"); if (!el) return; const A = AgroLinkAdminAPI; const P = "/admin/provincial"; const e = escapeHtml;
  const ERR = { scope_taken: "", queue_changed: "รายการเปลี่ยนไปแล้ว ดูใหม่ก่อนยืนยัน", ceo_not_available: "CEO รายนี้ถูกระงับหรือสิ้นสุดแล้ว", member_not_found: "ไม่พบสมาชิกในจังหวัดนี้แล้ว", multi_ceo_not_ready: "ยังไม่ได้รัน grant_provincial_multi_ceo_mc1.sql", single_ceo_province: "จังหวัดนี้มี CEO รายเดียว", admin_duty_required: "บัญชีนี้ไม่มีหน้าที่ดูแลส่วนนี้" };
  const FIELD = { note: "เหตุผลที่ย้าย", markets: "ตลาด (ชื่อ 2 ตัวอักษรขึ้นไป)", districts: "อำเภอ", scope_label: "ขอบเขตที่ดูแล" };
  const errText = (x) => { const b = (x && x.body) || {}; return b.error === "scope_taken" ? `${distName(b.value)} อยู่ในขอบเขตของ ${b.by} แล้ว` : b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || x.message] || x.message; };
  const num = (v) => Number(v || 0).toLocaleString("th-TH"); const D = typeof TH_DISTRICTS === "undefined" ? [] : TH_DISTRICTS; const distName = (code) => (D.find((x) => x[0] === code) || [0, code])[1];
  const day = (v) => new Date(v).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit", timeZone: "Asia/Bangkok" });
  let q = { state: "waiting", province: "", territory: "", q: "", page: 1 }; let data = null; let biz = []; let scope = null; let hist = null;
  const css = `<style>#multiCeo .mc-t { width:100%; min-width:760px; border-collapse:collapse; font-size:14px; } #multiCeo .mc-t th { text-align:left; padding:6px; color:var(--gray-500); } #multiCeo .mc-t td { padding:8px 6px; border-top:1px solid #eef0ee; vertical-align:top; }
    #multiCeo .mc-chk { display:grid; grid-template-columns:repeat(auto-fill,minmax(170px,1fr)); gap:6px; max-height:220px; overflow:auto; padding:4px 0; } #multiCeo .mc-chk label { display:flex; gap:6px; align-items:center; font-size:14px; font-weight:400; } #multiCeo .mc-chk input { width:auto; }
    #multiCeo .mc-t select, #multiCeo .mc-t input { width:100%; min-height:40px; padding:6px 10px; border:1px solid #cfd8d2; border-radius:8px; background:#fff; font:inherit; font-size:14px; }
    #multiCeo .mc-ceo { padding:10px 0; border-top:1px solid #eef0ee; } #multiCeo .mc-ceo:first-child { border-top:0; }</style>`;
  const nameOf = (id) => { const t = data.ceos.find((x) => x.territory_id === id); return t ? t.agent_name : ""; };
  const label = (t) => `${t.ceo_code} ${t.agent_name}${t.scope_label ? ` · ${t.scope_label}` : ""}`;

  function scopeForm(t) {
    const has = (k, v) => t.scopes.some((s) => s.kind === k && s.value === v); const iso = isoOf[t.province_code];
    return `<div style="margin-top:10px; padding:12px 14px; background:#f7faf8; border-radius:8px;"><div class="form-grid"><div class="field"><label for="mcLabel">ขอบเขตที่ดูแล (แสดงบนหน้าเว็บจังหวัด)</label><input id="mcLabel" maxlength="200" value="${e(t.scope_label || "")}"></div>
        <div class="field"><label for="mcMk">ตลาด (บรรทัดละ 1 ตลาด ผู้สมัครเลือกได้ตอนสมัคร)</label><textarea id="mcMk" rows="3">${e(t.scopes.filter((s) => s.kind === "market").map((s) => s.value).join("\n"))}</textarea></div></div>
      <div class="field"><label>อำเภอหรือเขต</label><div class="mc-chk" id="mcDs">${D.filter((x) => x[2] === iso).map((x) => `<label><input type="checkbox" value="${x[0]}" ${has("district", x[0]) ? "checked" : ""}>${e(x[1])}</label>`).join("")}</div></div>
      <div class="field"><label>ประเภทธุรกิจ (ใช้เมื่อตลาดและอำเภอไม่ตรงกับรายใด)</label><div class="mc-chk" id="mcBz">${biz.map((x) => `<label><input type="checkbox" value="${x.code}" ${has("business", x.code) ? "checked" : ""}>${e(x.th)}</label>`).join("")}</div></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-scope-save="${t.territory_id}">บันทึกขอบเขต</button><button type="button" class="btn btn-ghost btn-sm" data-scope="">ปิด</button></div></div>`;
  }
  const isoOf = {}; const provTh = {};
  function row(m) {
    const list = data.ceos.filter((t) => t.province_code === m.province_code && ["pilot", "active"].includes(t.status)); const pick = m.territory_id || (m.suggest && m.suggest.territory_id) || ""; const key = `${m.member_id}|${m.province_code}`;
    return `<tr data-m="${m.member_id}" data-p="${m.province_code}"><td><strong>${e(m.name)}</strong><div class="muted" style="font-size:12.5px;">${e(m.member_code)} · สมัคร ${day(m.created_at)}</div></td>
      <td>${e(m.province)}${m.district_code ? ` · ${e(distName(m.district_code))}` : ""}<div class="muted" style="font-size:12.5px;">${[m.market ? `ค้าขายที่ ${e(m.market)}` : "", m.businesses.map(e).join(", ")].filter(Boolean).join(" · ")}</div>${m.invited_by ? `<div class="muted" style="font-size:12.5px;">สมัครผ่านลิงก์ของ ${e(m.invited_by)}</div>` : ""}</td>
      <td>${m.territory_id ? `${e(nameOf(m.territory_id))}<div class="muted" style="font-size:12.5px;">ตั้งแต่ ${day(m.since)} · ${e(m.basis_th)}</div>` : m.suggest ? `<span class="badge status-active">${e(m.suggest.basis_th)}</span>` : '<span class="muted">ไม่มีขอบเขตที่ตรง เลือกเอง</span>'}</td>
      <td><select aria-label="CEO ที่ดูแล ${e(m.name)}" data-ceo style="max-width:260px;"><option value="">เลือก CEO</option>${list.map((t) => `<option value="${t.territory_id}" ${t.territory_id === pick ? "selected" : ""}>${e(label(t))}</option>`).join("")}</select>
        ${m.territory_id ? '<input data-note maxlength="300" placeholder="เหตุผลที่ย้าย" aria-label="เหตุผลที่ย้าย" style="max-width:260px; margin-top:6px;">' : ""}
        <div class="action-row" style="margin-top:6px;"><button type="button" class="btn ${m.territory_id ? "btn-ghost" : "btn-approve"} btn-sm" data-ok>${m.territory_id ? "ย้าย" : "ยืนยัน"}</button>${m.territory_id ? '<button type="button" class="btn btn-ghost btn-sm" data-hist>ประวัติ</button>' : ""}</div>
        ${hist && hist.key === key ? `<ul style="margin:8px 0 0; padding-left:18px; font-size:13px; line-height:1.7;">${hist.rows.map((h) => `<li>${e(h.agent_name)} ${day(h.valid_from)} – ${h.valid_to ? day(h.valid_to) : "ปัจจุบัน"}${h.end_note ? ` (${e(h.end_note)})` : ""}</li>`).join("")}</ul>` : ""}</td></tr>`;
  }
  function render() {
    const provs = [...new Set(data.ceos.map((t) => t.province_code))]; const sel = (v, x) => (v === x ? "selected" : ""); const c = data.counts;
    el.innerHTML = `${css}<div class="section-title" style="font-size:16px; margin-top:18px;">👥 จังหวัดที่มีหลาย CEO</div>
      ${!data.ceos.length ? '<div class="panel detail-line">ยังไม่มี CEO ในจังหวัดที่เปิดให้มีหลายราย (กรุงเทพฯ ปทุมธานี นนทบุรี สมุทรปราการ สมุทรสาคร นครปฐม) มอบเขตในตาราง 77 จังหวัดก่อน</div>' : `
      <details class="panel" ${scope !== null ? "open" : ""} style="margin-bottom:12px;"><summary><strong>ขอบเขตของ CEO แต่ละราย</strong></summary>${data.ceos.map((t) => `<div class="mc-ceo"><div style="display:flex; gap:10px; justify-content:space-between; flex-wrap:wrap;"><div><strong>${e(t.agent_name)}</strong> <span class="muted">${e(t.ceo_code)} · ${e(provTh[t.province_code] || "")} · สมาชิก ${num(t.members)} ราย</span>
          <div class="muted" style="font-size:13px;">${t.scopes.length ? t.scopes.map((s) => e(s.kind === "district" ? distName(s.value) : s.label)).join(" · ") : "ยังไม่ได้ตั้งขอบเขต ระบบจึงเสนอ CEO รายนี้ให้ไม่ได้"}</div></div><button type="button" class="btn btn-ghost btn-sm" data-scope="${t.territory_id}">แก้ขอบเขต</button></div>${scope === t.territory_id ? scopeForm(t) : ""}</div>`).join("")}</details>
      <div class="panel"><div class="detail-line">สมาชิกที่ยังไม่ยืนยัน CEO อยู่กับส่วนกลาง และส่วนแบ่งของฝั่งนั้นเป็นของส่วนกลาง การยืนยันมีผลกับคำสั่งซื้อหลังจากนี้</div>
        <div class="filter-bar" style="margin-top:8px;"><div class="field"><label for="mcState">แสดง</label><select id="mcState"><option value="waiting" ${sel(q.state, "waiting")}>รอยืนยัน (${num(c.waiting)})</option><option value="assigned" ${sel(q.state, "assigned")}>มี CEO แล้ว (${num(c.assigned)})</option></select></div>
          <div class="field"><label for="mcProv">จังหวัด</label><select id="mcProv"><option value="">ทุกจังหวัด</option>${provs.map((p) => `<option value="${p}" ${sel(q.province, p)}>${e(provTh[p] || p)}</option>`).join("")}</select></div>
          <div class="field"><label for="mcCeo">CEO</label><select id="mcCeo"><option value="">ทุกราย</option>${data.ceos.filter((t) => !q.province || t.province_code === q.province).map((t) => `<option value="${t.territory_id}" ${sel(q.territory, t.territory_id)}>${e(t.agent_name)}</option>`).join("")}</select></div>
          <div class="field"><label for="mcQ">ค้นหา</label><input id="mcQ" value="${e(q.q)}" placeholder="ชื่อหรือเลขสมาชิก"></div></div>
        ${q.state === "waiting" && q.province && c.suggested ? `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-all="${c.suggested}">ยืนยันตามที่ระบบเสนอทั้งหมด ${num(c.suggested)} ราย</button></div>` : q.state === "waiting" && c.suggested ? '<div class="detail-line muted">เลือกจังหวัดเพื่อยืนยันตามที่ระบบเสนอพร้อมกันทั้งหมด</div>' : ""}
        ${data.members.length ? `<div style="overflow-x:auto;"><table class="mc-t"><thead><tr><th>สมาชิก</th><th>พื้นที่และธุรกิจ</th><th>${q.state === "waiting" ? "ระบบเสนอจาก" : "CEO ปัจจุบัน"}</th><th>CEO ที่ดูแล</th></tr></thead><tbody>${data.members.map(row).join("")}</tbody></table></div>` : `<p class="muted">${q.state === "waiting" ? "ไม่มีสมาชิกรอยืนยัน" : "ไม่พบสมาชิก"}</p>`}
        ${data.pages > 1 ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-pg="${data.page - 1}" ${data.page <= 1 ? "disabled" : ""}>ก่อนหน้า</button><span>หน้า ${data.page} / ${data.pages}</span><button type="button" class="btn btn-ghost btn-sm" data-pg="${data.page + 1}" ${data.page >= data.pages ? "disabled" : ""}>ถัดไป</button></div>` : ""}</div>`}`;
  }
  async function load() {
    try {
      const pv = await A.get(`${P}/provinces`); if (!pv.multi_ready) { el.innerHTML = '<div class="section-title" style="font-size:16px; margin-top:18px;">👥 จังหวัดที่มีหลาย CEO</div><div class="panel detail-line">ยังไม่ได้รัน grant_provincial_multi_ceo_mc1.sql</div>'; return; }
      pv.provinces.forEach((p) => { isoOf[p.province_code] = p.iso_code; provTh[p.province_code] = p.province_name_th; });
      if (!biz.length) biz = (await A.get("/membership/signup-options")).businesses;
      data = await A.get(`${P}/member-ceo?${new URLSearchParams(q)}`); render();
    } catch (x) { el.innerHTML = `<div class="detail-line muted">โหลดไม่สำเร็จ: ${e(errText(x))}</div>`; }
  }
  const set = (x) => { q = { ...q, page: 1, ...x }; hist = null; load(); };
  el.addEventListener("change", (ev) => { const t = ev.target; if (t.id === "mcState") set({ state: t.value }); else if (t.id === "mcProv") set({ province: t.value, territory: "" }); else if (t.id === "mcCeo") set({ territory: t.value }); else if (t.id === "mcQ") set({ q: t.value.trim() }); });
  el.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button"); if (!b) return; const tr = b.closest("tr[data-m]");
    try {
      if (b.dataset.scope !== undefined) { scope = b.dataset.scope && scope !== b.dataset.scope ? b.dataset.scope : ""; render(); return; }
      if (b.dataset.pg) { q.page = Number(b.dataset.pg); load(); return; }
      if (b.hasAttribute("data-hist")) { const key = `${tr.dataset.m}|${tr.dataset.p}`; hist = hist && hist.key === key ? null : { key, rows: (await A.get(`${P}/member-ceo/${tr.dataset.m}/history`)).history }; render(); return; }
      if (b.dataset.all) { const n = Number(b.dataset.all); if (!window.confirm(`ยืนยัน CEO ตามที่ระบบเสนอให้สมาชิก ${num(n)} รายในจังหวัด${provTh[q.province]}?`)) return; b.disabled = true; const r = await A.post(`${P}/member-ceo/confirm-all`, { province_code: q.province, count: n }); toast(`ยืนยันแล้ว ${num(r.confirmed)} ราย${r.more ? " ยังมีเหลือ กดอีกครั้ง" : ""}`); load(); return; } // eslint-disable-line no-alert
      if (b.hasAttribute("data-ok")) { const id = tr.querySelector("[data-ceo]").value; if (!id) { toast("เลือก CEO ก่อน", true); return; } const nt = tr.querySelector("[data-note]"); b.disabled = true; const r = await A.post(`${P}/member-ceo`, { member_id: tr.dataset.m, territory_id: id, note: nt ? nt.value.trim() : "" }); toast(r.unchanged ? "อยู่กับ CEO รายนี้แล้ว" : "บันทึกแล้ว"); load(); return; }
      if (b.dataset.scopeSave) {
        const on = (id) => [...document.querySelectorAll(`#${id} input:checked`)].map((i) => i.value); b.disabled = true;
        await A.put(`${P}/territories/${b.dataset.scopeSave}/scope`, { scope_label: document.getElementById("mcLabel").value, markets: document.getElementById("mcMk").value.split("\n"), districts: on("mcDs"), businesses: on("mcBz") }); toast("บันทึกขอบเขตแล้ว"); scope = ""; load();
      }
    } catch (x) { toast(errText(x), true); b.disabled = false; if (x.body && x.body.error === "queue_changed") load(); }
  });
  document.addEventListener("agrolink:territory-changed", load); document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
