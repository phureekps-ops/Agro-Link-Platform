// ศูนย์บัญชาการสมาชิกระดับประเทศ — ส่วนกลาง (backend /admin/national-command · lib/nationalCommand.js) · โหลดหลัง js/dashboard.js
(function commandCenter() {
  const el = document.getElementById("nationalCommand");
  if (!el) return;
  const esc = escapeHtml; const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const SHADE = [["#eef4f0", "#1b3a1f"], ["#cfe5d6", "#1b3a1f"], ["#93c5a5", "#12301a"], ["#3f8f63", "#ffffff"], ["#14532d", "#ffffff"]];
  let d = null; let pick = null; let all = false; let sort = "urgent";
  const CSS = `<style>
    #nationalCommand .nc-zone{margin:12px 0 0}#nationalCommand .nc-zone h4{margin:0 0 6px;font-size:13px;color:#5b6b63;font-weight:600}
    #nationalCommand .nc-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(62px,1fr));gap:6px}
    #nationalCommand .nc-tile{position:relative;border:3px solid transparent;border-radius:8px;padding:6px 4px;text-align:center;font:inherit;cursor:pointer;min-height:48px;line-height:1.3}
    #nationalCommand .nc-tile b{display:block;font-size:12.5px;letter-spacing:.3px}#nationalCommand .nc-tile span{font-size:12px}
    #nationalCommand .nc-tile.live{border-color:#f59e0b}#nationalCommand .nc-tile[aria-pressed=true]{outline:3px solid #1d4ed8;outline-offset:1px}
    #nationalCommand .nc-tile.warn::after{content:"!";position:absolute;top:-6px;right:-5px;width:17px;height:17px;border-radius:50%;background:#b91c1c;color:#fff;font-size:12px;font-weight:700;line-height:17px}
    #nationalCommand .nc-key{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12.5px;color:#4a554d;margin-top:10px;align-items:center}#nationalCommand .nc-key i{display:inline-block;width:16px;height:16px;border-radius:4px;vertical-align:-3px;margin-right:4px;box-sizing:border-box}
    #nationalCommand table{width:100%;border-collapse:collapse;font-size:13.5px}#nationalCommand th{text-align:left;color:#5b6b63;font-weight:600;padding:6px 10px 6px 0;white-space:nowrap}#nationalCommand td{padding:7px 10px 7px 0;border-top:1px solid #eef0ee;vertical-align:baseline}
    #nationalCommand .n{text-align:right;white-space:nowrap}#nationalCommand .nc-scroll{overflow-x:auto}#nationalCommand .nc-scroll table{min-width:680px}
  </style>`;
  const cuts = (list) => { const v = list.map((p) => p.members).filter(Boolean).sort((a, b) => a - b); return [0.25, 0.5, 0.8].map((q) => v[Math.floor(q * v.length)] || 0); };
  const needs = (p) => (p.needs.length ? p.needs.map((n) => `${esc(n.th)}${n.n ? ` <b>${num(n.n)}</b>` : ""}`).join(" · ") : '<span class="muted">ไม่มีเรื่องค้าง</span>');
  const partner = (p) => (p.partner ? `${esc(p.partner)}${p.live ? "" : ' <span class="badge status-declined">ระงับ</span>'}` : '<span class="muted">ส่วนกลางดูแล</span>');

  function render() {
    const t = d.totals; const c = cuts(d.provinces); const level = (m) => (!m ? 0 : m <= c[0] ? 1 : m <= c[1] ? 2 : m <= c[2] ? 3 : 4);
    const card = (l, v, s) => `<div class="stat-card"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${s}</div></div>`;
    const zones = [...new Set(d.provinces.map((p) => p.zone))]; const help = d.provinces.filter((p) => p.urgent > 0).sort((a, b) => b.urgent - a.urgent);
    const rows = (all ? [...d.provinces].sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name, "th") : b[sort] - a[sort])) : help.slice(0, 10));
    const sel = d.provinces.find((p) => p.iso === pick);
    el.innerHTML = `${CSS}<div class="summary-grid">
        ${card("สมาชิกทั้งประเทศ", num(t.members), `ใหม่เดือนนี้ ${num(t.new_month)}`)}${card("จังหวัดที่มีพันธมิตร", `${num(t.with_partner)} / ${num(t.provinces)}`, `ดูแลสมาชิก ${t.covered_rate}% ของทั้งหมด`)}
        ${card("สมาชิกที่ทำธุรกรรม", num(t.transacted), `${t.members ? Math.round((t.transacted / t.members) * 1000) / 10 : 0}% ของสมาชิก`)}${card("จังหวัดที่ต้องช่วย", num(help.length), help.length ? `มากที่สุด: ${esc(help[0].name)}` : "ไม่มีเรื่องค้าง")}</div>
      <div class="panel" style="margin-top:14px;"><strong>ทั้ง ${num(t.provinces)} จังหวัด</strong><div class="detail-line muted">เลือกจังหวัดเพื่อดูรายละเอียด${t.no_province ? ` · สมาชิกที่ยังไม่มีจังหวัด ${num(t.no_province)} ราย` : ""}</div>
        ${zones.map((z) => { const list = d.provinces.filter((p) => p.zone === z); return `<div class="nc-zone"><h4>${esc(z)} · พันธมิตร ${list.filter((p) => p.live).length}/${list.length}</h4><div class="nc-tiles">${list.map((p) => { const [bg, fg] = SHADE[level(p.members)];
          return `<button type="button" class="nc-tile${p.live ? " live" : ""}${p.urgent ? " warn" : ""}" style="background:${bg};color:${fg};" data-nc="${p.iso}" aria-pressed="${pick === p.iso}" title="${esc(p.name)}" aria-label="${esc(p.name)} สมาชิก ${num(p.members)} ราย ${p.live ? "มีพันธมิตร" : "ไม่มีพันธมิตร"}${p.urgent ? " มีเรื่องที่ต้องช่วย" : ""}"><b>${esc(p.abbr || p.name)}</b><span>${num(p.members)}</span></button>`; }).join("")}</div></div>`; }).join("")}
        <div class="nc-key"><span>จำนวนสมาชิก: ${SHADE.map(([bg], i) => `<i style="background:${bg};border:1px solid #cfd8d3;"></i>${["ไม่มี", "น้อย", "", "", "มาก"][i]}`).join(" ")}</span><span><i style="background:#fff;border:3px solid #f59e0b;"></i>มีพันธมิตร</span><span><i style="background:#b91c1c;border-radius:50%;color:#fff;text-align:center;font-size:12px;line-height:16px;font-style:normal;font-weight:700;">!</i>ต้องช่วย</span></div></div>
      ${sel ? `<div class="panel" id="ncPick" style="margin-top:12px;"><strong>${esc(sel.name)}</strong> <span class="muted">${sel.iso}</span><div class="detail-line">พันธมิตร: ${partner(sel)}</div>
        <div class="detail-line">สมาชิก <b>${num(sel.members)}</b> · ใหม่เดือนนี้ <b>${num(sel.new_month)}</b> · พร้อมใช้งาน <b>${num(sel.ready)}</b> · ทำธุรกรรม <b>${num(sel.transacted)}</b></div><div class="detail-line">ต้องช่วย: ${needs(sel)}</div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-go="member-dashboard">ดูกราฟของจังหวัด</button>${document.querySelector('.admin-nav-item[data-page="member-queue"]').dataset.off ? "" : '<button type="button" class="btn btn-ghost btn-sm" data-go="member-queue">ไปที่คิวติดตามสมาชิก</button>'}</div></div>` : ""}
      <div class="section-title" style="font-size:16px; margin-top:18px;">${all ? "ทุกจังหวัด" : "จังหวัดที่ต้องช่วยก่อน"}</div>
      <div class="panel nc-scroll">${rows.length ? `<table id="ncTable"><thead><tr><th>จังหวัด</th><th>พันธมิตร</th><th class="n">สมาชิก</th><th class="n">ใหม่เดือนนี้</th><th class="n">ทำธุรกรรม</th><th>เรื่องที่ต้องช่วย</th></tr></thead><tbody>${rows.map((p) => `<tr><td>${esc(p.name)}</td><td>${partner(p)}</td><td class="n">${num(p.members)}</td><td class="n">${num(p.new_month)}</td><td class="n">${num(p.transacted)}</td><td>${needs(p)}</td></tr>`).join("")}</tbody></table>` : '<div class="detail-line muted">ไม่มีจังหวัดที่มีเรื่องค้าง</div>'}</div>
      <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="ncAll">${all ? "ดูเฉพาะจังหวัดที่ต้องช่วย" : "ดูทุกจังหวัด"}</button>${all ? `<label class="muted" style="font-size:13px;">เรียงตาม <select id="ncSort">${[["urgent", "เรื่องที่ต้องช่วย"], ["members", "สมาชิก"], ["new_month", "ใหม่เดือนนี้"], ["transacted", "ทำธุรกรรม"], ["name", "ชื่อจังหวัด"]].map(([k, v]) => `<option value="${k}"${sort === k ? " selected" : ""}>${v}</option>`).join("")}</select></label>` : ""}</div>
      <details style="margin-top:10px;"><summary class="muted" style="font-size:13px;">ความหมายของเรื่องที่ต้องช่วย</summary>${d.needs.map((n) => `<div class="detail-line"><b>${esc(n.th)}</b> — ${esc(n.def)}</div>`).join("")}</details>`;
  }
  async function load() {
    el.innerHTML = '<div class="loading-line">กำลังรวมข้อมูลทั้งประเทศ…</div>';
    try { d = await AgroLinkAdminAPI.get("/admin/national-command"); render(); } catch (e) { el.innerHTML = `<div class="empty-state">${esc(e.message === "membership_not_ready" ? "ศูนย์บัญชาการจะแสดงหลังรัน SQL ของระบบสมาชิกช่วง 1–5" : e.message)}</div>`; }
  }
  el.addEventListener("click", (e) => {
    const t = e.target.closest("[data-nc]"); const g = e.target.closest("[data-go]");
    if (t) { pick = pick === t.dataset.nc ? null : t.dataset.nc; render(); const b = document.getElementById("ncPick"); if (b) b.scrollIntoView({ behavior: "smooth", block: "nearest" }); else el.querySelector(`[data-nc="${t.dataset.nc}"]`).focus(); } else if (e.target.id === "ncAll") { all = !all; render(); } else if (g) {
      document.querySelector(`.admin-nav-item[data-page="${g.dataset.go}"]`).click();
      if (g.dataset.go === "member-dashboard") setTimeout(() => { const s = document.getElementById("mdRegion"); if (s) { s.value = pick; s.dispatchEvent(new Event("change", { bubbles: true })); } }, 400);
    }
  });
  el.addEventListener("change", (e) => { if (e.target.id === "ncSort") { sort = e.target.value; render(); } });
  document.querySelectorAll('[data-page="national-command"]').forEach((b) => b.addEventListener("click", load));
}());
