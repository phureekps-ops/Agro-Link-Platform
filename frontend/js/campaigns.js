/**
 * ผลของลิงก์แนะนำและแคมเปญ — ใช้ร่วมกันในพอร์ทัลพันธมิตรจังหวัด (แท็บลิงก์ชวนสมัคร) และผู้ดูแลระบบ (backend /admin/campaigns) · grant_national_member_m5.sql
 *   AgroLinkCampaigns.funnel(stats)          แถบผล เข้าชม → สมัคร → … → ทำซ้ำ และมูลค่า
 *   AgroLinkCampaigns.png(svg, code, label)  ดาวน์โหลด QR เป็นรูป พร้อมรหัสใต้ภาพ
 *   AgroLinkCampaigns.admin({ el, api, toast, people })  หน้ารวมทุกจังหวัด และสร้างลิงก์/QR ของส่วนกลาง (ข้อ 103) · people(ลิงก์) = เปิดรายชื่อผู้สมัคร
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

  const ERR = { membership_not_ready: "ยังไม่พร้อมใช้ ต้องรัน grant_national_member_m5.sql ก่อน", hq_invite_not_ready: "ต้องรัน grant_national_member_m9.sql ก่อน", partner_invite: "ลิงก์ของ CEO จังหวัด ต้องให้ CEO จังหวัดเปิดปิดเอง", invite_not_found: "ไม่พบลิงก์นี้" };
  const FIELD = { region: "จังหวัด", label: "ชื่อลิงก์", kind: "กลุ่มเป้าหมาย", goal: "เป้าผู้สมัคร" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const joinUrl = (code) => `${new URL("../", window.location.href).href}signup.html?ref=${code}`;
  function admin({ el, api, toast = () => {}, people = null }) {
    const f = { q: "", region: "", kind: "", office: "", page: 1 }; let last = null; let newRegion = ""; let seq = 0; const provs = typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : [];
    const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`).join("");
    async function load() {
      const mine = seq += 1; const typing = document.activeElement && document.activeElement.id === "cpQ"; if (!el.innerHTML) el.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
      let d; try { d = await api.get(`/admin/campaigns?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== ""))}`); } catch (e) { if (mine === seq) el.innerHTML = `<div class="empty-state">${esc(ERR[((e && e.body) || {}).error || e.message] || e.message)}</div>`; return; }
      if (mine !== seq) return; f.page = d.page; last = d; const pages = Math.max(1, Math.ceil(d.count / d.page_size)); const kind = new Map(d.kinds.map((k) => [k.code, k.th]));
      el.innerHTML = `${d.can_create ? `<details class="panel" id="cpNew" style="margin-bottom:12px;"${d.count ? "" : " open"}><summary><strong>+ สร้างลิงก์ของส่วนกลาง</strong></summary>
          <div class="detail-line muted" style="margin-top:8px;">ใช้กับจังหวัดที่ส่วนกลางดูแลเอง หรือกิจกรรมของส่วนกลาง สร้างแยกตามงานเพื่อดูว่างานไหนได้สมาชิกจริง</div><div class="form-grid" style="margin-top:8px;">
          <div class="field"><label for="cpnRegion">จังหวัด</label><select id="cpnRegion">${opts([["", "เลือกจังหวัด"], ...provs.map((p) => [p[0], p[1]])], newRegion || f.region)}</select></div><div class="field"><label for="cpnKind">กลุ่มเป้าหมาย</label><select id="cpnKind">${opts(d.new_kinds.map((k) => [k.code, k.th]), "")}</select></div>
          <div class="field"><label for="cpnLabel">ชื่อลิงก์</label><input id="cpnLabel" maxlength="100" placeholder="เช่น ประชุมสหกรณ์อำเภอโกสุมพิสัย"></div><div class="field"><label for="cpnGoal">เป้าผู้สมัคร (ไม่บังคับ)</label><input id="cpnGoal" inputmode="numeric" maxlength="7"></div></div>
          <button type="button" class="btn btn-primary btn-sm" id="cpnAdd" style="margin-top:8px;">สร้างลิงก์</button></details>` : ""}<div class="filter-bar"><div class="field"><label for="cpQ">ค้นหา</label><input id="cpQ" type="search" maxlength="80" placeholder="รหัส ชื่อลิงก์ หรือ CEO จังหวัด" value="${esc(f.q)}"></div>
          <div class="field"><label for="cpRegion">จังหวัด</label><select id="cpRegion">${opts([["", "ทุกจังหวัด"], ...provs.map((p) => [p[0], p[1]])], f.region)}</select></div><div class="field"><label for="cpKind">กลุ่มเป้าหมาย</label><select id="cpKind">${opts([["", "ทุกกลุ่ม"], ...d.kinds.map((k) => [k.code, k.th]), ["old", "ลิงก์แบบเดิม"]], f.kind)}</select></div><div class="field"><label for="cpOffice">เจ้าของลิงก์</label><select id="cpOffice">${opts([["", "ทั้งหมด"], ["hq", "ส่วนกลาง"], ["partner", "CEO จังหวัด"]], f.office)}</select></div></div>
        <div class="panel" style="margin-bottom:12px;"><strong>รวม ${num(d.count)} ลิงก์</strong> <span class="muted">สมัครใน 30 วัน ${num(d.total.last_30d)} ราย</span>${funnel(d.total)}</div>
        <div style="display:grid; gap:10px;">${d.invites.map((i) => `<div class="item-card" data-cpi="${i.invite_id}"><div class="row"><span class="title">${esc(i.label)}</span><span class="badge ${i.active ? "status-approved" : "status-declined"}">${i.active ? "ใช้งาน" : "ปิดแล้ว"}</span></div>
          <div class="detail-line"><strong>${esc(i.code)}</strong> · ${esc(i.province_name_th)} · ${esc(kind.get(i.kind) || "ลิงก์แบบเดิม")}</div><div class="detail-line muted">${esc(i.agent_name)}${i.member_name ? ` · ${esc(i.member_name)}` : ""} · สร้างเมื่อ ${new Date(i.created_at).toLocaleDateString("th-TH", { dateStyle: "medium" })}</div>${funnel(i.stats, i.goal)}
          <div class="action-row" style="flex-wrap:wrap;">${i.active ? '<button type="button" class="btn btn-ghost btn-sm" data-cpa="copy">คัดลอกลิงก์</button><button type="button" class="btn btn-ghost btn-sm" data-cpa="qr" aria-expanded="false">QR</button>' : ""}${people && d.can_create ? '<button type="button" class="btn btn-ghost btn-sm" data-cpa="people">ดูรายชื่อ</button>' : ""}
            ${i.hq && d.can_create ? `<button type="button" class="btn btn-ghost btn-sm" data-cpa="toggle">${i.active ? "ปิดลิงก์" : "เปิดลิงก์อีกครั้ง"}</button>` : ""}</div><div data-cpqr></div></div>`).join("") || '<div class="empty-state">ไม่พบลิงก์ตามเงื่อนไข</div>'}</div>
        ${pages > 1 ? `<div class="action-row" style="align-items:center;"><button type="button" class="btn btn-ghost btn-sm" data-cp="${d.page - 1}" ${d.page <= 1 ? "disabled" : ""}>ก่อนหน้า</button><span>หน้า ${num(d.page)} / ${num(pages)}</span><button type="button" class="btn btn-ghost btn-sm" data-cp="${d.page + 1}" ${d.page >= pages ? "disabled" : ""}>ถัดไป</button></div>` : ""}`;
      if (typing) { const i = document.getElementById("cpQ"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }
    let timer; el.addEventListener("input", (e) => { if (e.target.id === "cpQ") { f.q = e.target.value.trim(); f.page = 1; clearTimeout(timer); timer = setTimeout(load, 300); } });
    el.addEventListener("change", (e) => { const k = { cpRegion: "region", cpKind: "kind", cpOffice: "office" }[e.target.id]; if (k) { f[k] = e.target.value; f.page = 1; load(); } });
    async function add() {
      const v = (id) => document.getElementById(id).value.trim(); if (!v("cpnRegion")) { toast("เลือกจังหวัดก่อน", true); return; }
      try { const r = await api.post("/admin/campaigns", { region: v("cpnRegion"), kind: v("cpnKind"), label: v("cpnLabel"), goal: v("cpnGoal") }); newRegion = v("cpnRegion"); Object.assign(f, { q: "", kind: "", office: "hq", region: newRegion, page: 1 }); toast(`สร้างลิงก์แล้ว รหัส ${r.invite.code}`); await load(); } catch (e) { toast(errText(e), true); }
    }
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return; if (b.id === "cpnAdd") { add(); return; } if (b.dataset.cp) { f.page = Number(b.dataset.cp); load(); return; }
      if (!b.dataset.cpa) return; const card = b.closest("[data-cpi]"); const i = last.invites.find((x) => x.invite_id === card.dataset.cpi); const url = joinUrl(i.code); const box = card.querySelector("[data-cpqr]");
      try {
        if (b.dataset.cpa === "copy") { try { await navigator.clipboard.writeText(url); toast("คัดลอกลิงก์แล้ว"); } catch { box.innerHTML = `<div class="detail-line" style="word-break:break-all;">${esc(url)}</div>`; } } else if (b.dataset.cpa === "people") people(i); else if (b.dataset.cpa === "toggle") { await api.post(`/admin/campaigns/${i.invite_id}/active`, { active: !i.active }); toast(i.active ? "ปิดลิงก์แล้ว ผลเดิมยังอยู่" : "เปิดลิงก์แล้ว"); await load(); } else if (box.innerHTML) { box.innerHTML = ""; b.setAttribute("aria-expanded", "false"); } else {
          const r = await api.post(`/admin/campaigns/${i.invite_id}/qr`, { text: url }); b.setAttribute("aria-expanded", "true");
          box.innerHTML = `<div style="width:170px; margin-top:10px;">${r.svg}</div><div class="detail-line" style="word-break:break-all;">${esc(url)}</div><button type="button" class="btn btn-ghost btn-sm" data-cpa="png">ดาวน์โหลดรูป QR</button>`; const s = box.querySelector("svg"); s.setAttribute("width", "170"); s.setAttribute("height", "170");
          box.querySelector("[data-cpa=png]").addEventListener("click", (x) => { x.stopPropagation(); png(r.svg, i.code, i.label).catch(() => toast("สร้างรูปไม่สำเร็จ ลองบันทึกภาพหน้าจอแทน", true)); });
        }
      } catch (err) { toast(errText(err), true); }
    });
    return { load };
  }
  return { funnel, png, admin };
}());
