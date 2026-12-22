/**
 * ผลของลิงก์แนะนำและแคมเปญ — ใช้ร่วมกันในพอร์ทัลพันธมิตรจังหวัด (แท็บลิงก์ชวนสมัคร) และผู้ดูแลระบบ (backend /admin/campaigns) · grant_national_member_m5.sql
 *   AgroLinkCampaigns.funnel(stats)          แถบผล เข้าชม → สมัคร → … → ทำซ้ำ และมูลค่า
 *   AgroLinkCampaigns.png(svg, code, label)  ดาวน์โหลด QR เป็นรูป พร้อมรหัสใต้ภาพ
 *   AgroLinkCampaigns.admin({ el, api })     หน้ารวมทุกจังหวัด
 */
window.AgroLinkCampaigns = (function () {
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 });
  const STEPS = [["visits", "เข้าชม"], ["registered", "สมัคร"], ["activated", "เปิดบริการ"], ["verified", "ผ่านการตรวจสอบ"], ["transacted", "ทำธุรกรรม"], ["repeated", "ทำซ้ำ"]];
  function funnel(s, goal) {
    if (!s) return '<div class="detail-line muted">กำลังนับผล…</div>';
    const pct = (k) => (k === "visits" || k === "registered" || !s.registered ? "" : `<small class="muted" style="display:block; font-size:12px;">${Math.round((s[k] / s.registered) * 100)}% ของที่สมัคร</small>`);
    return `<div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(104px,1fr)); gap:6px; margin:8px 0;">${STEPS.map(([k, th]) => `<div style="background:#f4f8f5; border-radius:8px; padding:7px 9px;"><div class="muted" style="font-size:12px;">${th}</div><strong style="font-size:17px;">${num(s[k])}</strong>${k === "registered" && goal ? `<small class="muted"> / ${num(goal)}</small>` : ""}${pct(k)}</div>`).join("")}
      <div style="background:#f4f8f5; border-radius:8px; padding:7px 9px;"><div class="muted" style="font-size:12px;">มูลค่าธุรกรรม</div><strong style="font-size:17px;">${num(s.value)}</strong> <small class="muted">บาท</small></div></div>`;
  }
  async function png(svg, code, label) {
    const box = document.createElement("div"); box.innerHTML = svg; const el = box.querySelector("svg"); const S = 1000; el.setAttribute("width", S); el.setAttribute("height", S); el.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const img = new Image(); await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(el.outerHTML)}`; });
    const c = document.createElement("canvas"); c.width = S; c.height = S + 190; const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingEnabled = false; x.drawImage(img, 50, 50, S - 100, S - 100); // เว้นขอบขาวให้กล้องอ่านง่าย
    x.fillStyle = "#14532d"; x.textAlign = "center"; x.font = '700 62px "Noto Sans Thai", sans-serif'; x.fillText(code, S / 2, S + 50, S - 80); x.fillStyle = "#374151"; x.font = '400 40px "Noto Sans Thai", sans-serif'; x.fillText(label, S / 2, S + 125, S - 80);
    const a = document.createElement("a"); a.download = `AgroLink ${code}.png`; a.href = c.toDataURL("image/png"); a.click();
  }

  const ERR = { membership_not_ready: "ยังไม่พร้อมใช้ ต้องรัน grant_national_member_m5.sql ก่อน" };
  function admin({ el, api }) {
    const f = { q: "", region: "", kind: "", page: 1 }; let seq = 0; const provs = typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : [];
    const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`).join("");
    async function load() {
      const mine = seq += 1; const typing = document.activeElement && document.activeElement.id === "cpQ"; if (!el.innerHTML) el.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
      let d; try { d = await api.get(`/admin/campaigns?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== ""))}`); } catch (e) { if (mine === seq) el.innerHTML = `<div class="empty-state">${esc(ERR[((e && e.body) || {}).error || e.message] || e.message)}</div>`; return; }
      if (mine !== seq) return; f.page = d.page; const pages = Math.max(1, Math.ceil(d.count / d.page_size)); const kind = new Map(d.kinds.map((k) => [k.code, k.th]));
      el.innerHTML = `<div class="filter-bar"><div class="field"><label for="cpQ">ค้นหา</label><input id="cpQ" type="search" maxlength="80" placeholder="รหัส ชื่อลิงก์ หรือพันธมิตร" value="${esc(f.q)}"></div>
          <div class="field"><label for="cpRegion">จังหวัด</label><select id="cpRegion">${opts([["", "ทุกจังหวัด"], ...provs.map((p) => [p[0], p[1]])], f.region)}</select></div><div class="field"><label for="cpKind">กลุ่มเป้าหมาย</label><select id="cpKind">${opts([["", "ทุกกลุ่ม"], ...d.kinds.map((k) => [k.code, k.th]), ["old", "ลิงก์แบบเดิม"]], f.kind)}</select></div></div>
        <div class="panel" style="margin-bottom:12px;"><strong>รวม ${num(d.count)} ลิงก์</strong> <span class="muted">สมัครใน 30 วัน ${num(d.total.last_30d)} ราย</span>${funnel(d.total)}</div>
        <div style="display:grid; gap:10px;">${d.invites.map((i) => `<div class="item-card"><div class="row"><span class="title">${esc(i.label)}</span><span class="badge ${i.active ? "status-approved" : "status-declined"}">${i.active ? "ใช้งาน" : "ปิดแล้ว"}</span></div>
          <div class="detail-line"><strong>${esc(i.code)}</strong> · ${esc(i.province_name_th)} · ${esc(kind.get(i.kind) || "ลิงก์แบบเดิม")}</div><div class="detail-line muted">${esc(i.agent_name)}${i.member_name ? ` · ${esc(i.member_name)}` : ""} · สร้างเมื่อ ${new Date(i.created_at).toLocaleDateString("th-TH", { dateStyle: "medium" })}</div>${funnel(i.stats, i.goal)}</div>`).join("") || '<div class="empty-state">ไม่พบลิงก์ตามเงื่อนไข</div>'}</div>
        ${pages > 1 ? `<div class="action-row" style="align-items:center;"><button type="button" class="btn btn-ghost btn-sm" data-cp="${d.page - 1}" ${d.page <= 1 ? "disabled" : ""}>ก่อนหน้า</button><span>หน้า ${num(d.page)} / ${num(pages)}</span><button type="button" class="btn btn-ghost btn-sm" data-cp="${d.page + 1}" ${d.page >= pages ? "disabled" : ""}>ถัดไป</button></div>` : ""}`;
      if (typing) { const i = document.getElementById("cpQ"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }
    let timer; el.addEventListener("input", (e) => { if (e.target.id === "cpQ") { f.q = e.target.value.trim(); f.page = 1; clearTimeout(timer); timer = setTimeout(load, 300); } });
    el.addEventListener("change", (e) => { const k = { cpRegion: "region", cpKind: "kind" }[e.target.id]; if (k) { f[k] = e.target.value; f.page = 1; load(); } });
    el.addEventListener("click", (e) => { const b = e.target.closest("[data-cp]"); if (b) { f.page = Number(b.dataset.cp); load(); } });
    return { load };
  }
  return { funnel, png, admin };
}());
