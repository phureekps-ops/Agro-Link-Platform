// พอร์ทัลตัวแทน AgroLink ประจำจังหวัด ระยะ 1 (backend /agent · grant_provincial_agent_p1.sql)
// ภาพรวมจังหวัด · องค์กรในจังหวัด (รายชื่อ + ยอดรวม) · สหกรณ์ที่ยังไม่เข้าระบบ · ลิงก์/QR ชวนสมัคร · หน้าเว็บจังหวัด (ส่วนกลางอนุมัติก่อนเผยแพร่)
// ระยะ 2: ส่วนแบ่งรายได้ (อัตรา · ใบแจ้งยอดที่อนุมัติแล้ว · ประมาณการเดือนนี้ — ยอดรวมตามประเภท ไม่มีรายชื่อผู้จ่าย)
const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3200);
}
const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => Number(v || 0).toLocaleString("th-TH");
const money = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 });
const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
const ERR = {
  province_not_assigned: "จังหวัดนี้ไม่อยู่ในเขตของท่าน", territory_suspended: "เขตนี้ถูกระงับชั่วคราว — ติดต่อทีมงาน AgroLink",
  page_incomplete: "กรอกหัวข้อหน้าเว็บก่อนส่งตรวจ", page_already_pending: "ส่งตรวจแล้ว รอส่วนกลางอนุมัติ", page_not_changed: "ยังไม่มีการแก้ไขจากฉบับที่เผยแพร่",
  default_invite_fixed: "ลิงก์ของหน้าเว็บจังหวัดปิดไม่ได้", invite_limit: "สร้างลิงก์ได้ไม่เกิน 200 ลิงก์", invalid_input: "ข้อมูลไม่ถูกต้อง",
};
const FIELD_TH = { headline: "หัวข้อหน้าเว็บ", about: "เกี่ยวกับตัวแทน/บริการในจังหวัด", office_address: "ที่อยู่สำนักงาน", phone: "โทรศัพท์",
  email: "อีเมล", line_id: "LINE ID", facebook_url: "Facebook (https://…)", label: "ชื่อลิงก์" };
const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD_TH[b.field] || b.field}` : ERR[b.error || e.message] || e.message || "ไม่สำเร็จ"; };
const PAGE_ST = { draft: ["ร่าง (ยังไม่ส่งตรวจ)", "status-pending"], pending: ["รอส่วนกลางอนุมัติ", "status-active"], published: ["เผยแพร่แล้ว", "status-approved"], rejected: ["ส่วนกลางตีกลับ", "status-declined"] };
const districtName = (code) => { const d = (window.TH_DISTRICTS || []).find((x) => x[0] === code); return d ? d[1] : ""; };
const SITE = new URL("../", window.location.href).href;
const provinceUrl = (slug) => (["localhost", "127.0.0.1"].includes(window.location.hostname) ? `${SITE}province.html?p=${slug}` : `${SITE}province/${slug}`);
const joinUrls = (code) => ({ farmer: `${SITE}register.html?ref=${code}`, org: `${SITE}register-provider.html?ref=${code}` });

let me = null;
let province = "";
let tab = "overview";
const content = document.getElementById("content");
const current = () => me.territories.find((t) => t.province_code === province);

function showGate(title, body) {
  document.getElementById("mainContainer").innerHTML = `<div class="empty-state" style="padding:60px 24px;"><div style="font-size:40px; margin-bottom:14px;">⏳</div>
    <div style="font-size:17px; font-weight:700; color:var(--green-900); margin-bottom:8px;">${esc(title)}</div><div style="font-size:14px;">${body}</div></div>`;
}

async function init() {
  AgroLinkAgentAPI.requireSessionOrRedirect();
  document.getElementById("logoutBtn").addEventListener("click", () => AgroLinkAgentAPI.logout());
  try {
    me = await AgroLinkAgentAPI.get("/agent/me");
  } catch (err) {
    const b = err.body || {};
    document.getElementById("orgName").textContent = b.org_name || "-";
    if (err.message === "kyb_not_verified") return showGate(`ใบสมัครอยู่ในสถานะ: ${b.kyb_status === "Rejected" ? "ถูกปฏิเสธ" : "รอตรวจสอบ (KYB)"}`, "ทีมงาน AgroLink กำลังตรวจข้อมูลธุรกิจของท่าน");
    if (err.message === "role_not_verified") return showGate("บทบาทตัวแทนประจำจังหวัดยังไม่ได้รับอนุมัติ", "ทีมงาน AgroLink จะอนุมัติบทบาทและมอบเขตจังหวัดให้ท่าน");
    content.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${esc(err.message)}</div>`;
    return null;
  }
  document.getElementById("orgName").textContent = me.org.org_name;
  if (!me.territories.length) {
    // เขตสิ้นสุดแล้วแต่ยังมีใบแจ้งยอด = ดูส่วนแบ่งรายได้ได้อย่างเดียว
    let rev = null;
    try { rev = await AgroLinkAgentAPI.get("/agent/revenue"); } catch (err) { rev = null; }
    if (!rev || !rev.statements.length) return showGate("ยังไม่ได้รับมอบเขตจังหวัด", "ทีมงาน AgroLink จะมอบเขตจังหวัดตามสัญญาตัวแทน — เมื่อได้รับแล้วหน้านี้จะแสดงข้อมูลจังหวัดของท่าน");
    tab = "revenue";
    document.querySelectorAll(".ag-tab").forEach((x) => { x.style.display = x.dataset.tab === "revenue" ? "" : "none"; x.classList.toggle("active", x.dataset.tab === "revenue"); });
    document.getElementById("tabs").style.display = "";
    content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try { await revenue(); } catch (err) { content.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
    return null;
  }
  const sel = document.getElementById("provinceSelect");
  sel.innerHTML = me.territories.map((t) => `<option value="${t.province_code}">${esc(t.province_name_th)}</option>`).join("");
  const live = me.territories.find((t) => ["pilot", "active"].includes(t.status));
  province = (live || me.territories[0]).province_code;
  sel.value = province;
  sel.addEventListener("change", () => { province = sel.value; render(); });
  document.getElementById("provinceBar").style.display = "";
  document.getElementById("tabs").style.display = "";
  document.getElementById("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    tab = b.dataset.tab;
    document.querySelectorAll(".ag-tab").forEach((x) => x.classList.toggle("active", x === b));
    render();
  });
  return render();
}

async function render() {
  if (tab === "revenue") {
    content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try { await revenue(); } catch (err) { content.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
    return;
  }
  const t = current();
  const badge = { pilot: "status-pending", active: "status-approved", suspended: "status-declined" }[t.status] || "status-pending";
  document.getElementById("territoryBadge").innerHTML = `<span class="badge ${badge}">${esc(t.status_th)}</span> <span class="detail-line muted" style="display:inline;">ตั้งแต่ ${day(t.starts_on)}${t.ends_on ? ` ถึง ${day(t.ends_on)}` : ""}${t.contract_no ? ` · สัญญา ${esc(t.contract_no)}` : ""}</span>`;
  if (t.status === "suspended") { content.innerHTML = `<div class="empty-state">${ERR.territory_suspended}</div>`; return; }
  content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  try {
    await ({ overview, members, prospects, invites, page }[tab])(t);
  } catch (err) { content.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

// ---------------------------------------------------------------- ภาพรวม
async function overview(t) {
  const d = await AgroLinkAgentAPI.get(`/agent/overview?province=${province}`);
  const s = d.stats;
  const card = (label, value, sub) => `<div class="stat-card"><div class="label">${esc(label)}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  const pg = d.page ? PAGE_ST[d.page.status] : PAGE_ST.draft;
  content.innerHTML = `
    <div class="summary-grid">
      ${card("องค์กรในจังหวัด", num(s.organizations.total), `ผ่าน KYB ${num(s.organizations.verified)} · ใหม่ 30 วัน ${num(s.organizations.new_30d)}`)}
      ${card("เกษตรกร", num(s.farmers.total), `ใหม่ 30 วัน ${num(s.farmers.new_30d)}`)}
      ${card("สหกรณ์เข้าระบบแล้ว", `${num(s.coops.joined)} / ${num(s.coops.official)}`, "จากทะเบียนสหกรณ์ทางการ (ยังดำเนินกิจการ)")}
      ${card("คำสั่งซื้อส่งมอบแล้ว (30 วัน)", num(s.marketplace.orders_30d), `มูลค่า ${money(s.marketplace.value_30d)} บาท · ทั้งหมด ${num(s.marketplace.orders)} รายการ`)}
      ${card("สมัครผ่านลิงก์ของท่าน", num(d.referrals.total), `เกษตรกร ${num(d.referrals.farmers)} · องค์กร ${num(d.referrals.organizations)} · 30 วัน ${num(d.referrals.new_30d)}`)}
      ${card("หน้าเว็บจังหวัด", `<span class="badge ${pg[1]}">${pg[0]}</span>`, `<a href="${provinceUrl(t.slug)}" target="_blank" rel="noopener">เปิดหน้าเว็บ</a>`)}
    </div>
    <div class="section-title" style="font-size:16px;">องค์กรแยกตามประเภท</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>ประเภท</th><th style="text-align:right;">ทั้งหมด</th><th style="text-align:right;">ผ่าน KYB</th><th style="text-align:right;">ใหม่ 30 วัน</th></tr></thead>
      <tbody>${s.organizations.by_type.map((r) => `<tr><td>${esc(r.label)}</td><td style="text-align:right;">${num(r.total)}</td><td style="text-align:right;">${num(r.verified)}</td><td style="text-align:right;">${num(r.new_30d)}</td></tr>`).join("")
        || '<tr><td colspan="4" class="muted">ยังไม่มีองค์กรในจังหวัด</td></tr>'}</tbody></table></div>`;
}

// ---------------------------------------------------------------- องค์กรในจังหวัด
let memberFilter = { type: "", q: "", kyb: "" };
async function members() {
  const qs = new URLSearchParams({ province, ...memberFilter });
  [...qs.keys()].forEach((k) => { if (!qs.get(k)) qs.delete(k); });
  const d = await AgroLinkAgentAPI.get(`/agent/members?${qs}`);
  const ov = await AgroLinkAgentAPI.get(`/agent/overview?province=${province}`);
  const KYB = { Verified: ["ผ่าน KYB", "status-approved"], Pending: ["รอตรวจ", "status-pending"], Rejected: ["ไม่ผ่าน", "status-declined"] };
  content.innerHTML = `
    <div class="filter-bar">
      <div class="field"><label>ค้นหาชื่อ</label><input id="mQ" value="${esc(memberFilter.q)}" placeholder="ชื่อองค์กร"></div>
      <div class="field"><label>ประเภท</label><select id="mType"><option value="">ทั้งหมด</option>${ov.stats.organizations.by_type.map((r) => `<option value="${r.org_type}" ${r.org_type === memberFilter.type ? "selected" : ""}>${esc(r.label)} (${num(r.total)})</option>`).join("")}</select></div>
      <div class="field"><label>สถานะ</label><select id="mKyb"><option value="">ทั้งหมด</option>${Object.keys(KYB).map((k) => `<option value="${k}" ${k === memberFilter.kyb ? "selected" : ""}>${KYB[k][0]}</option>`).join("")}</select></div>
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="mGo">ค้นหา</button></div>
    </div>
    <div class="detail-line muted">แสดง ${num(d.members.length)} รายการล่าสุด${d.members.length >= d.limit ? ` (สูงสุด ${d.limit} — ใช้ตัวกรองเพื่อหาเพิ่ม)` : ""} · ข้อมูลระดับองค์กรเท่านั้น</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>องค์กร</th><th>ประเภท</th><th>อำเภอ</th><th>สถานะ</th><th>สมัครเมื่อ</th></tr></thead>
      <tbody>${d.members.map((m) => `<tr><td>${esc(m.org_name)}${m.via_my_invite ? ' <span class="badge status-approved">ผ่านลิงก์ของท่าน</span>' : ""}</td><td>${esc(m.org_type_th)}</td>
        <td>${esc(districtName(m.district_code))}</td><td><span class="badge ${(KYB[m.kyb_status] || ["", "status-pending"])[1]}">${esc((KYB[m.kyb_status] || [m.kyb_status])[0])}</span></td><td>${day(m.created_at)}</td></tr>`).join("")
        || '<tr><td colspan="5" class="muted">ไม่พบองค์กรตามเงื่อนไข</td></tr>'}</tbody></table></div>`;
  const go = () => { memberFilter = { q: document.getElementById("mQ").value.trim(), type: document.getElementById("mType").value, kyb: document.getElementById("mKyb").value }; render(); };
  document.getElementById("mGo").addEventListener("click", go);
  document.getElementById("mQ").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}

// ---------------------------------------------------------------- สหกรณ์ที่ยังไม่เข้าระบบ
async function prospects() {
  const d = await AgroLinkAgentAPI.get(`/agent/coop-prospects?province=${province}`);
  content.innerHTML = `<div class="detail-line muted">สหกรณ์ในทะเบียนทางการที่ยังดำเนินกิจการและยังไม่มีบัญชี AgroLink — ใช้เป็นรายชื่อเป้าหมายชวนเข้าระบบ (ส่งลิงก์ชวนสมัครจากแท็บ "ลิงก์ชวนสมัคร")</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>สหกรณ์</th><th>ประเภท</th><th>อำเภอ</th><th style="text-align:right;">สมาชิก</th><th>ก่อตั้ง</th></tr></thead>
      <tbody>${d.prospects.map((r) => `<tr><td>${esc(r.coop_name)}</td><td>${esc(r.coop_type || "")}</td><td>${esc(r.district || "")}</td><td style="text-align:right;">${r.member_count ? num(r.member_count) : "–"}</td><td>${esc(r.established_year || "")}</td></tr>`).join("")
        || '<tr><td colspan="5" class="muted">ไม่มีรายชื่อ (เข้าระบบครบแล้ว หรือยังไม่ได้นำเข้าทะเบียนของจังหวัดนี้)</td></tr>'}</tbody></table></div>`;
}

// ---------------------------------------------------------------- ลิงก์ชวนสมัคร
async function invites() {
  const d = await AgroLinkAgentAPI.get(`/agent/invites?province=${province}`);
  content.innerHTML = `
    <div class="detail-line muted">ส่งลิงก์หรือ QR ให้เกษตรกรและองค์กรสมัคร — ระบบบันทึกว่าสมัครผ่านลิงก์ไหน ใช้วัดผลงานของทีม (ส่วนแบ่งรายได้คิดจากสมาชิกทุกรายในจังหวัด)</div>
    <div class="panel" style="margin-bottom:12px;"><div class="form-grid">
      <div class="field"><label>ชื่อลิงก์ใหม่ (เช่น ชื่องาน/ทีม/พนักงาน)</label><input id="invLabel" maxlength="100" placeholder="เช่น งานเกษตรแฟร์ ม.ขอนแก่น"></div>
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="invAdd">สร้างลิงก์</button></div></div></div>
    ${d.invites.map((i) => {
    const u = joinUrls(i.code);
    return `<div class="item-card" data-inv="${i.invite_id}">
      <div class="row"><span class="title">${esc(i.label)} · ${esc(i.code)}</span>
        <span class="badge ${i.active ? "status-approved" : "status-declined"}">${i.active ? "ใช้งาน" : "ปิดแล้ว"}</span></div>
      <div class="detail-line">สมัครแล้ว <strong>${num(i.signups)}</strong> · เกษตรกร ${num(i.farmers)} · องค์กร ${num(i.organizations)} · สร้างเมื่อ ${day(i.created_at)}</div>
      <div style="display:flex; gap:16px; flex-wrap:wrap; align-items:flex-start;">
        <div class="ag-qr" data-qr="${esc(u.farmer)}"></div>
        <div style="flex:1; min-width:240px;">
          <div class="detail-line">เกษตรกร: <span class="ag-link">${esc(u.farmer)}</span> <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(u.farmer)}">คัดลอก</button></div>
          <div class="detail-line">องค์กร/ร้านค้า: <span class="ag-link">${esc(u.org)}</span> <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(u.org)}">คัดลอก</button></div>
          ${i.is_default ? '<div class="detail-line muted">ลิงก์ของปุ่มสมัครบนหน้าเว็บจังหวัด</div>'
    : `<button type="button" class="btn btn-ghost btn-sm" data-toggle="${i.invite_id}" data-on="${i.active ? 0 : 1}">${i.active ? "ปิดลิงก์" : "เปิดลิงก์อีกครั้ง"}</button>`}
        </div></div></div>`;
  }).join("")}`;
  document.getElementById("invAdd").addEventListener("click", async () => {
    try {
      await AgroLinkAgentAPI.post("/agent/invites", { province, label: document.getElementById("invLabel").value.trim() });
      toast("สร้างลิงก์แล้ว"); render();
    } catch (err) { toast(errText(err), true); }
  });
  for (const box of content.querySelectorAll("[data-qr]")) {
    if (box.closest("[data-inv]").querySelector(".status-declined")) continue;
    AgroLinkAgentAPI.post("/agent/qr", { text: box.dataset.qr }).then((r) => { box.innerHTML = r.svg; }).catch(() => {});
  }
}

// ---------------------------------------------------------------- หน้าเว็บจังหวัด
async function page(t) {
  const d = await AgroLinkAgentAPI.get(`/agent/page?province=${province}`);
  const p = d.page;
  const v = p.draft || {};
  const st = PAGE_ST[p.status] || PAGE_ST.draft;
  const input = (k, area) => (area ? `<textarea data-pf="${k}" maxlength="${d.fields[k]}" rows="5">${esc(v[k] || "")}</textarea>` : `<input data-pf="${k}" maxlength="${d.fields[k]}" value="${esc(v[k] || "")}">`);
  content.innerHTML = `
    <div class="detail-line">สถานะ: <span class="badge ${st[1]}">${st[0]}</span>${p.published_at ? ` · เผยแพร่ล่าสุด ${day(p.published_at)}` : ""}
      · <a href="${provinceUrl(t.slug)}" target="_blank" rel="noopener">ดูหน้าเว็บจังหวัด</a></div>
    ${p.status === "rejected" && p.review_note ? `<div class="detail-line" style="color:#b42318;">ส่วนกลางตีกลับ: ${esc(p.review_note)}</div>` : ""}
    <div class="detail-line muted">แก้แล้วกด "บันทึกร่าง" แล้ว "ส่งตรวจ" — ส่วนกลางอนุมัติก่อนเผยแพร่ หน้าเว็บแสดงฉบับที่อนุมัติล่าสุดจนกว่าฉบับใหม่จะผ่าน</div>
    <div class="panel"><div class="form-grid">
      <div class="field full"><label>${FIELD_TH.headline}</label>${input("headline")}</div>
      <div class="field full"><label>${FIELD_TH.about}</label>${input("about", true)}</div>
      <div class="field full"><label>${FIELD_TH.office_address}</label>${input("office_address")}</div>
      <div class="field"><label>${FIELD_TH.phone}</label>${input("phone")}</div>
      <div class="field"><label>${FIELD_TH.email}</label>${input("email")}</div>
      <div class="field"><label>${FIELD_TH.line_id}</label>${input("line_id")}</div>
      <div class="field"><label>${FIELD_TH.facebook_url}</label>${input("facebook_url")}</div>
    </div>
    <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="pgSave">บันทึกร่าง</button>
      <button type="button" class="btn btn-primary btn-sm" id="pgSubmit" ${p.status === "pending" ? "disabled" : ""}>ส่งตรวจ</button></div></div>`;
  const read = () => Object.fromEntries([...content.querySelectorAll("[data-pf]")].map((i) => [i.dataset.pf, i.value.trim()]));
  document.getElementById("pgSave").addEventListener("click", async () => {
    try { await AgroLinkAgentAPI.put("/agent/page", { province, ...read() }); toast("บันทึกร่างแล้ว"); render(); } catch (err) { toast(errText(err), true); }
  });
  document.getElementById("pgSubmit").addEventListener("click", async () => {
    try {
      await AgroLinkAgentAPI.put("/agent/page", { province, ...read() });
      await AgroLinkAgentAPI.post("/agent/page/submit", { province });
      toast("ส่งตรวจแล้ว — ส่วนกลางจะอนุมัติก่อนเผยแพร่"); render();
    } catch (err) { toast(errText(err), true); }
  });
}

// ---------------------------------------------------------------- ส่วนแบ่งรายได้ (ระยะ 2)
const baht = (v) => `${Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท`;
const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const periodTh = (p) => { const [y, m] = String(p).split("-").map(Number); return `${TH_MONTHS[m - 1]} ${y + 543}`; };
const STMT_ST = { approved: ["อนุมัติแล้ว รอโอน", "status-active"], paid: ["โอนแล้ว", "status-approved"] };
function groupTable(groups) {
  if (!groups.length) return '<div class="detail-line muted">ยังไม่มีรายการ</div>';
  return `<table class="ag-tbl"><thead><tr><th>ประเภทรายได้</th><th class="ag-num">รายการ</th><th class="ag-num">ค่าธรรมเนียมที่ได้รับ (ฐาน)</th><th class="ag-num">ส่วนแบ่ง</th></tr></thead>
    <tbody>${groups.map((g) => `<tr><td>${esc(g.label)}${g.reversals ? ` <span class="muted" style="font-size:12px;">(หักคืน ${num(g.reversals)} รายการ)</span>` : ""}</td>
      <td class="ag-num">${g.revenue_type === "manual" ? "–" : num(g.count)}</td><td class="ag-num">${g.revenue_type === "manual" ? "–" : baht(g.base_amount)}</td>
      <td class="ag-num ${g.share_amount < 0 ? "ag-neg" : ""}">${baht(g.share_amount)}</td></tr>`).join("")}</tbody></table>`;
}
let revDetail = null;
async function revenue() {
  const d = await AgroLinkAgentAPI.get("/agent/revenue");
  const card = (label, value, sub) => `<div class="stat-card"><div class="label">${esc(label)}</div><div class="value" style="font-size:20px;">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  let detail = "";
  if (revDetail) {
    try {
      const s = await AgroLinkAgentAPI.get(`/agent/revenue/statements/${revDetail}`);
      const st = STMT_ST[s.statement.status] || ["", ""];
      detail = `<div class="panel" id="stmtDetail" style="margin-top:12px;">
        <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>ใบแจ้งยอด ${esc(s.statement.statement_no)} · ${esc(periodTh(s.statement.period))}</strong>
          <span class="badge ${st[1]}">${esc(st[0])}</span></div>
        ${groupTable(s.summary.groups)}
        ${s.manual.length ? `<div class="detail-line" style="margin-top:8px;">ปรับยอดโดยส่วนกลาง: ${s.manual.map((m) => `${esc(m.note)} (${baht(m.amount)})`).join(" · ")}</div>` : ""}
        ${s.provinces.length > 1 ? `<div class="detail-line muted">แยกจังหวัด: ${s.provinces.map((p) => `${esc(p.province_name_th)} ${baht(p.share_amount)}`).join(" · ")}</div>` : ""}
        <div class="detail-line" style="margin-top:8px;"><strong>รวมส่วนแบ่ง ${baht(s.statement.share_total)}</strong>
          ${s.statement.status === "paid" ? ` · โอนเมื่อ ${day(s.statement.paid_on)} · อ้างอิง ${esc(s.statement.bank_ref)}${s.statement.evidence_url ? ` · <a href="${esc(s.statement.evidence_url)}" target="_blank" rel="noopener">หลักฐาน</a>` : ""}` : ""}</div>
      </div>`;
    } catch (err) { revDetail = null; }
  }
  content.innerHTML = `
    <div class="summary-grid">
      ${card(`ประมาณการเดือนนี้ (${periodTh(d.preview.period)})`, baht(d.preview.share_total), "ยอดที่ยังไม่เข้าใบแจ้งยอด · อาจเปลี่ยนจนกว่าส่วนกลางจะอนุมัติ")}
      ${card("อนุมัติแล้ว รอโอน", baht(d.totals.approved_unpaid))}
      ${card("โอนแล้วทั้งหมด", baht(d.totals.paid))}
    </div>
    <div class="section-title" style="font-size:16px;">อัตราส่วนแบ่งปัจจุบัน</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>ประเภทรายได้ของ AgroLink</th><th class="ag-num">ส่วนแบ่งของท่าน</th></tr></thead>
      <tbody>${d.rates.map((r) => `<tr><td>${esc(r.label)}</td><td class="ag-num">${num(r.share_percent)}%</td></tr>`).join("")}</tbody></table>
      <div class="detail-line muted" style="margin-top:8px;">คิดจากค่าธรรมเนียมที่ AgroLink ได้รับเงินแล้ว ของสมาชิกทุกรายที่อยู่ในจังหวัดของท่าน ระหว่างที่ถือเขต ·
        ใช้อัตราที่มีผล ณ เดือนที่ได้รับเงิน · ค่าธรรมเนียมที่ถูกยกเลิกภายหลังจะหักคืนในรอบถัดไป · ค่าแพ็กเกจสหกรณ์ยังไม่นับ</div></div>
    <div class="section-title" style="font-size:16px;">ประมาณการเดือนนี้ แยกตามประเภท</div>
    <div class="panel">${groupTable(d.preview.groups)}</div>
    <div class="section-title" style="font-size:16px;">ใบแจ้งยอดรายเดือน</div>
    <div class="panel">${d.statements.length ? `<table class="ag-tbl"><thead><tr><th>เดือน</th><th>เลขที่</th><th>สถานะ</th><th class="ag-num">ฐาน</th><th class="ag-num">ส่วนแบ่ง</th><th></th></tr></thead>
      <tbody>${d.statements.map((s) => `<tr><td>${esc(periodTh(s.period))}</td><td>${esc(s.statement_no)}</td>
        <td><span class="badge ${STMT_ST[s.status][1]}">${esc(STMT_ST[s.status][0])}</span>${s.status === "paid" ? `<div class="muted" style="font-size:12px;">โอน ${day(s.paid_on)}</div>` : ""}</td>
        <td class="ag-num">${baht(s.base_total)}</td><td class="ag-num"><strong>${baht(s.share_total)}</strong></td>
        <td><button type="button" class="btn btn-ghost btn-sm" data-stmt="${s.statement_id}">ดูรายละเอียด</button></td></tr>`).join("")}</tbody></table>`
    : '<div class="detail-line muted">ยังไม่มีใบแจ้งยอดที่อนุมัติ — ส่วนกลางออกใบแจ้งยอดรายเดือนและอนุมัติก่อนโอน</div>'}</div>
    ${detail}`;
  if (detail) document.getElementById("stmtDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

content.addEventListener("click", async (e) => {
  const sb = e.target.closest("[data-stmt]");
  if (sb) { revDetail = sb.dataset.stmt; render(); return; }
  const c = e.target.closest("[data-copy]");
  if (c) {
    try { await navigator.clipboard.writeText(c.dataset.copy); toast("คัดลอกลิงก์แล้ว"); } catch (err) { window.prompt("คัดลอกลิงก์นี้", c.dataset.copy); } // eslint-disable-line no-alert
    return;
  }
  const tg = e.target.closest("[data-toggle]");
  if (tg) {
    try { await AgroLinkAgentAPI.post(`/agent/invites/${tg.dataset.toggle}/active`, { active: tg.dataset.on === "1" }); render(); } catch (err) { toast(errText(err), true); }
  }
});

init();
