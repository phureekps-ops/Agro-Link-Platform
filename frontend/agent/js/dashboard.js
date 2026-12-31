// พอร์ทัลพันธมิตรจังหวัด AgroLink ระยะ 1 (backend /agent · grant_provincial_agent_p1.sql)
// ภาพรวมจังหวัด · องค์กรในจังหวัด (รายชื่อ + ยอดรวม) · สหกรณ์ที่ยังไม่เข้าระบบ · ลิงก์/QR ชวนสมัคร · หน้าเว็บจังหวัด (ส่วนกลางอนุมัติก่อนเผยแพร่)
// ระยะ 2: ส่วนแบ่งรายได้ (อัตรา · ใบแจ้งยอดที่อนุมัติแล้ว · ประมาณการเดือนนี้ — ยอดรวมตามประเภท ไม่มีรายชื่อผู้จ่าย)
// ระยะ 3: ทีม (เจ้าของ/ผู้จัดการ/ฝ่ายขาย/ดูอย่างเดียว — แท็บแสดงตามสิทธิ์) · Pipeline ผู้มุ่งหวัง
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
  advisor_not_ready: "ยังใช้ไม่ได้ ทีมงาน AgroLink กำลังเตรียมฐานข้อมูล", over_cap: "อัตราสูงกว่าเพดานที่ส่วนกลางกำหนด", advisor_limit: "จำนวนที่ปรึกษาครบตามที่กำหนด", advisor_not_found: "ไม่พบที่ปรึกษา", advisor_already_accepted: "ที่ปรึกษาตอบรับแล้ว",
  advisor_ended: "ที่ปรึกษาพ้นตำแหน่งแล้ว", advisor_honorary: "ที่ปรึกษากิตติมศักดิ์ไม่มีส่วนแบ่ง", advisor_status_conflict: "สถานะเปลี่ยนไปแล้ว โหลดหน้าใหม่", suspended_by_hq: "ส่วนกลางเป็นผู้ระงับ ติดต่อส่วนกลาง", not_renewable: "ยังต่ออายุไม่ได้ ต่อได้ในช่วง 60 วันก่อนหมดอายุ",
  identity_not_checked: "ตรวจเอกสารยืนยันตัวตนก่อนจ่าย", nothing_to_pay: "ไม่มียอดพร้อมจ่าย", amount_changed: "ยอดเปลี่ยนไปแล้ว โหลดหน้าใหม่แล้วตรวจอีกครั้ง", advisor_invite_fixed: "ลิงก์ของที่ปรึกษาเปิดหรือปิดตามสถานะที่ปรึกษา ไปที่เมนูที่ปรึกษาธุรกิจจังหวัด",
  playbook_not_ready: "ยังบันทึกไม่ได้ ทีมงาน AgroLink กำลังเตรียมฐานข้อมูล",
  province_not_assigned: "จังหวัดนี้ไม่อยู่ในเขตของท่าน", territory_suspended: "เขตนี้ถูกระงับชั่วคราว — ติดต่อทีมงาน AgroLink",
  page_incomplete: "กรอกหัวข้อหน้าเว็บก่อนส่งตรวจ", page_owner_changed: "ผู้ดูแลเว็บไซต์เปลี่ยนแล้ว กรุณาเปิดหน้าใหม่", page_already_pending: "ส่งตรวจแล้ว รอส่วนกลางอนุมัติ", page_not_changed: "ยังไม่มีการแก้ไขจากฉบับที่เผยแพร่",
  default_invite_fixed: "ลิงก์ของหน้าเว็บจังหวัดปิดไม่ได้", invite_limit: "สร้างลิงก์ได้ไม่เกิน 200 ลิงก์", invalid_input: "ข้อมูลไม่ถูกต้อง",
  agent_permission_denied: "บทบาทของท่านใช้ส่วนนี้ไม่ได้", role_not_allowed: "บทบาทของท่านกำหนดบทบาทนี้ไม่ได้", staff_exists: "มีพนักงานเลขบัตรนี้อยู่แล้ว",
  team_limit: "จำนวนพนักงานครบตามที่กำหนด", cannot_change_self: "แก้บัญชีของตัวเองไม่ได้", staff_inactive: "พนักงานคนนี้ออกจากทีมแล้ว",
  contact_refused: "ร้านนี้แจ้งว่าไม่ต้องติดต่อ", phone_locked: "แก้เบอร์ไม่ได้ ใช้กันการชวนซ้ำ เพิ่มเป็นร้านใหม่ที่เมนูชวนผู้ขายต้นทาง", lead_exists: "สหกรณ์นี้อยู่ใน Pipeline แล้ว", already_registered: "สหกรณ์นี้สมัครเข้าระบบแล้ว", lead_not_yours: "ผู้มุ่งหวังนี้ไม่ได้อยู่ในความรับผิดชอบของท่าน",
  cannot_assign: "มอบหมายได้เฉพาะ CEO จังหวัดและผู้จัดการสำนักงาน", same_stage: "อยู่ในขั้นนี้แล้ว", lead_activated: "เปิดใช้งานแล้ว เปลี่ยนขั้นไม่ได้",
  reopen_to_lead_first: "รายการที่ไม่สำเร็จต้องเปิดใหม่เป็น \"ผู้มุ่งหวัง\" ก่อน", org_already_linked: "องค์กรนี้ผูกกับผู้มุ่งหวังรายอื่นแล้ว", lead_not_found: "ไม่พบผู้มุ่งหวัง",
};
const FIELD_TH = { percent: "อัตรา %", reason: "เหตุผล", paid_on: "วันที่โอน", bank_ref: "เลขอ้างอิงการโอน", withheld: "ภาษีหัก ณ ที่จ่าย", started_on: "วันเริ่มแผน", headline: "หัวข้อหน้าเว็บ", about: "เกี่ยวกับ CEO จังหวัด/บริการในจังหวัด", office_address: "ที่อยู่สำนักงาน", phone: "โทรศัพท์",
  email: "อีเมล", line_id: "LINE ID", facebook_url: "Facebook (https://…)", label: "ชื่อลิงก์", goal: "เป้าผู้สมัคร (จำนวนเต็ม 1 ขึ้นไป)",
  full_name: "ชื่อ-นามสกุล", national_id: "เลขบัตรประชาชน 13 หลัก", role_code: "บทบาท", name: "ชื่อผู้มุ่งหวัง", phone_lead: "โทรศัพท์", lost_reason: "เหตุผลที่ไม่สำเร็จ",
  linked_org_id: "องค์กรที่สมัครแล้ว", note: "บันทึก", next_action_at: "วันนัดครั้งถัดไป", owner_member_id: "ผู้รับผิดชอบ", org_type: "ประเภท", kind: "ประเภทกิจกรรม", happened_at: "วันที่ทำ" };
const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD_TH[b.field] || b.field}` : ERR[b.error || e.message] || e.message || "ไม่สำเร็จ"; };
const PAGE_ST = { draft: ["ร่าง (ยังไม่ส่งตรวจ)", "status-pending"], pending: ["รอส่วนกลางอนุมัติ", "status-active"], published: ["เผยแพร่แล้ว", "status-approved"], rejected: ["ส่วนกลางตีกลับ", "status-declined"] };
const districtName = (code) => { const d = (typeof TH_DISTRICTS !== "undefined" ? TH_DISTRICTS : []).find((x) => x[0] === code); return d ? d[1] : ""; };
const SITE = new URL("../", window.location.href).href;
const provinceUrl = ({slug,shared,ceo_code}) => (["localhost", "127.0.0.1"].includes(window.location.hostname) ? `${SITE}province.html?p=${slug}` : `${SITE}province/${slug}`) + (shared && ceo_code ? (["localhost","127.0.0.1"].includes(location.hostname) ? "&" : "?")+"ceo="+encodeURIComponent(ceo_code) : "");
const joinUrls = (code) => ({ join: `${SITE}signup.html?ref=${code}`, farmer: `${SITE}register.html?ref=${code}`, org: `${SITE}register-provider.html?ref=${code}` });

let me = null;
const can = (perm) => Boolean(me && me.me && me.me.perms.includes(perm));
let province = "";
let tab = "overview";
const content = document.getElementById("content");
const current = () => me.territories.find((t) => t.province_code === province);

function showGate(title, body, icon = "⏳") {
  document.getElementById("mainContainer").innerHTML = `<div class="empty-state" style="padding:60px 24px;"><div style="font-size:40px; margin-bottom:14px;">${icon}</div>
    <div style="font-size:17px; font-weight:700; color:var(--green-900); margin-bottom:8px;">${esc(title)}</div><div style="font-size:14px;">${body}</div></div>`;
}

/** ยังไม่มีเขต: ผู้ผ่านการคัดเลือกเห็นทางไปหน้าสัญญา · ผู้อื่นเห็นเพียงว่ารอคัดเลือก */
let contracts = [];
async function loadContracts() { if (!can("contract")) return; try { contracts = (await AgroLinkAgentAPI.get("/agent/contracts")).contracts.filter((x) => !["declined", "cancelled"].includes(x.status)); } catch (err) { contracts = []; } if (contracts.length) document.getElementById("contractLink").style.display = ""; }
function waiting() {
  const k = contracts.find((x) => !x.territory_id);
  if (!k) return showGate("อยู่ระหว่างคัดเลือกตัวแทนจังหวัด", "เอกสารของท่านผ่านการตรวจแล้ว เมื่อได้รับคัดเลือก หน้าสัญญาแต่งตั้งจะเปิดที่นี่ให้อ่านและลงนาม<div style='margin-top:18px;'><a class='btn btn-primary' href='/nextgen77/apply/'>กรอกหรือติดตามใบสมัคร</a></div>");
  const btn = (t) => `<div style="margin-top:18px;"><a class="btn btn-primary" href="contract.html">${t}</a></div>`;
  if (k.status === "offered") return showGate(`ท่านผ่านการคัดเลือกเป็นตัวแทนจังหวัด${esc(k.province_name_th)}`, `อ่าน กรอก และลงนามสัญญาภายใน ${new Date(`${k.respond_by}T00:00:00Z`).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} เมื่อลงนามครบแล้วทีมงานจะเปิดเขตจังหวัดให้${btn("เปิดหน้าสัญญา")}`, "🎉");
  return showGate(k.status === "submitted" ? "ได้รับสัญญาฉบับเซ็นแล้ว" : "ลงนามสัญญาครบแล้ว", `${k.status === "submitted" ? "ทีมงาน AgroLink กำลังตรวจ" : "ทีมงาน AgroLink กำลังเปิดเขตจังหวัด"}${esc(k.province_name_th)}${btn("ดูสัญญา")}`);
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
    if (err.message === "role_not_verified") return showGate("บทบาท CEO จังหวัดยังไม่ได้รับอนุมัติ", "ทีมงาน AgroLink จะอนุมัติบทบาทและมอบเขตจังหวัดให้ท่าน");
    content.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${esc(err.message)}</div>`;
    return null;
  }
  document.getElementById("orgName").textContent = me.me && me.me.kind === "staff" ? `${me.me.name} · ${me.me.role_th} · ${me.org.org_name}` : me.org.org_name;
  if (!me.business || !me.territories.length) document.querySelector('[data-sg="biz"]').remove(); // ส่วนกลางเปิดเมนูบริหารธุรกิจทีละองค์กร
  // แท็บตามสิทธิ์ของบทบาท
  document.querySelectorAll(".ag-tab[data-perm]").forEach((b) => { b.style.display = b.dataset.perm.split(",").some((x) => can(x)) ? "" : "none"; });
  if (!me.origin) document.querySelector('[data-tab="origin"]').remove(); // ชวนผู้ขายต้นทาง ส่วนกลางเปิดใช้
  if (!me.rights) document.querySelector('[data-tab="rights"]').remove(); // ขอบเขตหลายจังหวัด ส่วนกลางเปิดใช้
  if (!can("view")) { tab = can("revenue") ? "revenue" : me.business ? "biz" : "landing"; bzTab(tab); } // ฝ่ายบัญชีและผู้ประสานงานตลาด
  await loadContracts();
  if (!me.territories.length) {
    // เขตสิ้นสุดแล้วแต่ยังมีใบแจ้งยอด = ดูส่วนแบ่งรายได้ได้อย่างเดียว
    let rev = null;
    try { rev = await AgroLinkAgentAPI.get("/agent/revenue"); } catch (err) { rev = null; }
    if (me.rights && can("view") && new URLSearchParams(window.location.search).get("tab") === "rights") { tab = "rights"; document.querySelectorAll(".ag-tab").forEach((x) => { x.style.display = x.dataset.tab === tab ? "" : "none"; x.classList.toggle("active", x.dataset.tab === tab); }); document.getElementById("tabs").style.display = ""; return render(); }
    if (!can("revenue") || !rev || !rev.statements.length) return waiting();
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
  sel.addEventListener("change", () => { province = sel.value; bzReset(); fqInvite = null; invKind = ""; plOpen = null; plNew = false; kpiPeriod = ""; render(); });
  document.getElementById("provinceBar").style.display = "";
  document.getElementById("tabs").style.display = "";
  document.getElementById("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    tab = b.dataset.tab; fqInvite = null; bzAsk = null; if (ldReturn) ldBack(); if (tab.startsWith("biz")) Object.assign(bzF, { date: "", status: "", state: "", queue: "", cursor: "" });
    document.querySelectorAll(".ag-tab").forEach((x) => x.classList.toggle("active", x === b));
    render();
  });
  if (new URLSearchParams(window.location.search).get("tab") === "page" && can("view")) {
    tab = "page";
    document.querySelectorAll(".ag-tab").forEach(x => x.classList.toggle("active", x.dataset.tab === tab));
  }
  if (new URLSearchParams(window.location.search).get("tab") === "followups") { tab = "followups"; document.querySelectorAll(".ag-tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === tab)); } // ลิงก์จากอีเมลแจ้งสมาชิกใหม่
  const requestedTab = new URLSearchParams(window.location.search).get("tab");
  if (((requestedTab === "rights" && me.rights) || (requestedTab === "origin" && me.origin)) && can("view")) { tab = requestedTab; document.querySelectorAll(".ag-tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === tab)); }
  if ((requestedTab === "stalls" && can("view")) || (requestedTab === "landing" && can("dock"))) bzTab(requestedTab);
  // ลิงก์จากการแจ้งเตือนเมนูบริหารธุรกิจ เช่น biz-orders, biz-queue: เปิดเฉพาะแท็บที่บทบาทนี้เห็น
  if (/^biz(-[a-z]+)?$/.test(requestedTab || "") && me.business && [...document.querySelectorAll(`.ag-tab[data-tab="${requestedTab}"]`)].some((x) => x.style.display !== "none")) bzTab(requestedTab);
  if (/^#landing=/.test(window.location.hash) && can("dock")) bzTab("landing"); // ลิงก์จากการแจ้งเตือน
  if (can("view")) followupBadge(); else document.getElementById("provinceBar").style.display = "none";
  return render();
}

async function render() {
  if (can("view")) document.getElementById("provinceBar").style.display = tab === "rights" || tab === "origin" || !me.territories.length ? "none" : ""; // ขอบเขตรวมทุกจังหวัดอยู่แล้ว
  if (tab.startsWith("biz") && !can("view")) { content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>'; return business(); }
  if (tab === "revenue" || tab === "team" || tab === "advisors" || tab === "landing" || tab === "rights" || tab === "origin") {
    content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try { await ({ team, revenue, advisors, landing, rights, origin }[tab])(); } catch (err) { content.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
    return;
  }
  const t = current();
  const badge = { pilot: "status-pending", active: "status-approved", suspended: "status-declined" }[t.status] || "status-pending";
  document.getElementById("territoryBadge").innerHTML = `<span class="badge ${badge}">${esc(t.status_th)}</span> <span class="detail-line muted" style="display:inline;">ตั้งแต่ ${day(t.starts_on)}${t.ends_on ? ` ถึง ${day(t.ends_on)}` : ""}${t.contract_no ? ` · สัญญา ${esc(t.contract_no)}` : ""}</span>`;
  if (t.status === "suspended") { content.innerHTML = `<div class="empty-state">${ERR.territory_suspended}</div>`; return; }
  content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  if (tab.startsWith("biz")) return business();
  try {
    await ({ stalls: wholesaleStalls, transport: transportReport, market: async () => { content.innerHTML = AgroLinkMarketBoard.html(await AgroLinkAgentAPI.get(`/agent/market-board?province=${province}`)); }, overview, playbook, followups, trainings, members, prospects, invites, page, pipeline, kpi }[tab])(t);
  } catch (err) { content.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

// ---------------------------------------------------------------- ภาพรวม
async function overview(t) {
  const d = await AgroLinkAgentAPI.get(`/agent/overview?province=${province}`);
  const s = d.stats;
  const card = (label, value, sub) => `<div class="stat-card"><div class="label">${esc(label)}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  const pg = d.page ? PAGE_ST[d.page.status] : PAGE_ST.draft;
  content.innerHTML = `
    <div class="section-title" style="font-size:16px; margin-top:0;">สมาชิกในจังหวัด</div><div id="mdBox"></div>
    <div class="section-title" style="font-size:16px;">องค์กร สหกรณ์ และตลาดในจังหวัด</div>
    <div class="summary-grid">
      ${card("องค์กรในจังหวัด", num(s.organizations.total), `ผ่าน KYB ${num(s.organizations.verified)} · ใหม่ 30 วัน ${num(s.organizations.new_30d)}`)}
      ${card("เกษตรกร", num(s.farmers.total), `ใหม่ 30 วัน ${num(s.farmers.new_30d)}`)}
      ${card("สหกรณ์เข้าระบบแล้ว", `${num(s.coops.joined)} / ${num(s.coops.official)}`, "จากทะเบียนสหกรณ์ทางการ (ยังดำเนินกิจการ)")}
      ${card("คำสั่งซื้อส่งมอบแล้ว (30 วัน)", num(s.marketplace.orders_30d), `มูลค่า ${money(s.marketplace.value_30d)} บาท · ทั้งหมด ${num(s.marketplace.orders)} รายการ`)}
      ${card("สมัครผ่านลิงก์ของท่าน", num(d.referrals.total), `เกษตรกร ${num(d.referrals.farmers)} · องค์กร ${num(d.referrals.organizations)} · 30 วัน ${num(d.referrals.new_30d)}`)}
      ${card("หน้าเว็บจังหวัด", `<span class="badge ${pg[1]}">${pg[0]}</span>`, `<a href="${provinceUrl(t)}" target="_blank" rel="noopener">เปิดหน้าเว็บ</a>${!t.shared && t.subdomain_url ? ` · <a href="${esc(t.subdomain_url)}" target="_blank" rel="noopener">${esc(t.subdomain_url.replace("https://", ""))}</a>` : ""}`)}
    </div>
    <div class="section-title" style="font-size:16px;">องค์กรแยกตามประเภท</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>ประเภท</th><th style="text-align:right;">ทั้งหมด</th><th style="text-align:right;">ผ่าน KYB</th><th style="text-align:right;">ใหม่ 30 วัน</th></tr></thead>
      <tbody>${s.organizations.by_type.map((r) => `<tr><td>${esc(r.label)}</td><td style="text-align:right;">${num(r.total)}</td><td style="text-align:right;">${num(r.verified)}</td><td style="text-align:right;">${num(r.new_30d)}</td></tr>`).join("")
        || '<tr><td colspan="4" class="muted">ยังไม่มีองค์กรในจังหวัด</td></tr>'}</tbody></table></div>`;
  // หน้ารวมสมาชิก: กรวย 6 ขั้น การเติบโต ธุรกรรม (ช่วง 6 ระบบสมาชิก · ../js/member-dashboard.js)
  const at = province; AgroLinkMemberDashboard.mount(document.getElementById("mdBox"), () => AgroLinkAgentAPI.get(`/agent/member-dashboard?province=${at}`));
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
      <tbody>${d.members.map((m) => `<tr><td>${esc(m.org_name)}${m.via_my_invite ? ` <span class="badge status-approved">ผ่านลิงก์${m.invited_by ? `ของ ${esc(m.invited_by)}` : "ของท่าน"}</span>` : ""}${m.listing_consent ? ' <span class="badge status-active" title="ยินยอมแสดงชื่อบนหน้าเว็บจังหวัด">แสดงชื่อได้</span>' : ""}</td><td>${esc(m.org_type_th)}</td>
        <td>${esc(districtName(m.district_code))}</td><td><span class="badge ${(KYB[m.kyb_status] || ["", "status-pending"])[1]}">${esc((KYB[m.kyb_status] || [m.kyb_status])[0])}</span></td><td>${day(m.created_at)}</td></tr>`).join("")
        || '<tr><td colspan="5" class="muted">ไม่พบองค์กรตามเงื่อนไข</td></tr>'}</tbody></table></div>`;
  const go = () => { memberFilter = { q: document.getElementById("mQ").value.trim(), type: document.getElementById("mType").value, kyb: document.getElementById("mKyb").value }; render(); };
  document.getElementById("mGo").addEventListener("click", go);
  document.getElementById("mQ").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}

// ---------------------------------------------------------------- สหกรณ์ที่ยังไม่เข้าระบบ
async function prospects() {
  const d = await AgroLinkAgentAPI.get(`/agent/coop-prospects?province=${province}`);
  const canLead = can("lead_own") || can("lead_all");
  content.innerHTML = `<div class="detail-line muted">สหกรณ์ในทะเบียนทางการที่ยังดำเนินกิจการและยังไม่มีบัญชี AgroLink — ใช้เป็นรายชื่อเป้าหมายชวนเข้าระบบ (ส่งลิงก์ชวนสมัครจากเมนู "ลิงก์แนะนำและแคมเปญ")${canLead ? ' · กด "เพิ่มเข้า Pipeline" เพื่อติดตามการชวน' : ""}</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>สหกรณ์</th><th>ประเภท</th><th>อำเภอ</th><th style="text-align:right;">สมาชิก</th><th>ก่อตั้ง</th><th></th></tr></thead>
      <tbody>${d.prospects.map((r) => `<tr><td>${esc(r.coop_name)}</td><td>${esc(r.coop_type || "")}</td><td>${esc(r.district || "")}</td><td style="text-align:right;">${r.member_count ? num(r.member_count) : "–"}</td><td>${esc(r.established_year || "")}</td>
        <td>${r.lead_id ? `<button type="button" class="btn btn-ghost btn-sm" data-open-lead="${r.lead_id}">อยู่ใน Pipeline</button>` : canLead ? `<button type="button" class="btn btn-ghost btn-sm" data-dir-lead="${r.directory_id}">เพิ่มเข้า Pipeline</button>` : ""}</td></tr>`).join("")
        || '<tr><td colspan="6" class="muted">ไม่มีรายชื่อ (เข้าระบบครบแล้ว หรือยังไม่ได้นำเข้าทะเบียนของจังหวัดนี้)</td></tr>'}</tbody></table></div>`;
}

// ---------------------------------------------------------------- ลิงก์ชวนสมัครและแคมเปญ (ช่วง 5 ระบบสมาชิก: รหัสอ่านออก ผลจนถึงธุรกรรม · ../js/campaigns.js)
let invKind = "";
async function invites() {
  const d = await AgroLinkAgentAPI.get(`/agent/invites?province=${province}`); const kindTh = new Map(d.kinds.map((k) => [k.code, k.th])); const used = d.kinds.filter((k) => d.invites.some((i) => i.kind === k.code));
  const shown = d.invites.filter((i) => !invKind || (invKind === "old" ? !i.kind : i.kind === invKind));
  content.innerHTML = `
    <div class="muted" style="font-size:13px; margin-bottom:10px;">แจกลิงก์หรือ QR แยกตามกลุ่มเป้าหมายหรือกิจกรรม แล้วดูว่าแต่ละลิงก์ได้สมาชิกและธุรกรรมเท่าไร ใช้วัดผลงาน ไม่มีผลกับส่วนแบ่งรายได้ ยกเว้นลิงก์ประจำตัวของที่ปรึกษาธุรกิจจังหวัด</div>
    <div class="panel" style="margin-bottom:12px;"><strong>รวมทุกลิงก์${can("invite_all") ? "" : "ของท่าน"}</strong><div id="invTotal">${d.kinds.length ? AgroLinkCampaigns.funnel(null) : '<div class="detail-line muted">ผลถึงขั้นธุรกรรมจะแสดงหลังรัน grant_national_member_m5.sql</div>'}</div></div>
    ${can("invite") ? `<details class="panel" style="margin-bottom:12px;" ${d.invites.length > 1 ? "" : "open"}><summary><strong>+ สร้างลิงก์ใหม่</strong></summary><div class="form-grid" style="margin-top:10px;">
      <div class="field"><label for="invLabel">ชื่อลิงก์</label><input id="invLabel" maxlength="100" placeholder="เช่น ประชุมใหญ่สหกรณ์ ม.ค. 2570"></div>
      ${d.kinds.length ? `<div class="field"><label for="invKindNew">กลุ่มเป้าหมาย</label><select id="invKindNew">${d.kinds.map((k) => `<option value="${k.code}">${esc(k.th)}</option>`).join("")}</select></div>
      <div class="field"><label for="invGoal">เป้าผู้สมัคร (ไม่บังคับ)</label><input id="invGoal" inputmode="numeric" maxlength="7"></div>` : ""}
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="invAdd">สร้างลิงก์</button></div></div>
      ${me.me.kind === "staff" ? '<div class="detail-line muted">ลิงก์ที่ท่านสร้างนับผลงานเป็นของท่าน</div>' : ""}</details>` : ""}
    ${used.length > 1 ? `<div class="field" style="max-width:260px;"><label for="invFilter">แสดงกลุ่ม</label><select id="invFilter"><option value="">ทุกกลุ่ม</option>${used.map((k) => `<option value="${k.code}" ${k.code === invKind ? "selected" : ""}>${esc(k.th)}</option>`).join("")}${d.invites.some((i) => !i.kind) ? `<option value="old" ${invKind === "old" ? "selected" : ""}>ลิงก์แบบเดิม</option>` : ""}</select></div>` : ""}
    <div style="display:grid; gap:10px;">${shown.map((i) => {
    const u = joinUrls(i.code);
    return `<div class="item-card" data-inv="${i.invite_id}">
      <div class="row"><span class="title">${esc(i.label)}</span><span class="badge ${i.active ? "status-approved" : "status-declined"}">${i.active ? "ใช้งาน" : "ปิดแล้ว"}</span></div>
      <div class="detail-line"><strong>${esc(i.code)}</strong>${i.kind ? ` · ${esc(i.kind === "ADVISOR" ? "ที่ปรึกษาธุรกิจจังหวัด" : kindTh.get(i.kind) || i.kind)}` : ""} <span class="muted">· สร้างเมื่อ ${day(i.created_at)}${i.member_name ? ` · ของ ${esc(i.member_name)}` : ""}${i.is_default ? " · ลิงก์หลักของจังหวัด" : ""}</span></div>
      <div data-inv-stats data-goal="${i.goal || ""}">${d.kinds.length ? AgroLinkCampaigns.funnel(null) : `<div class="detail-line">สมัครแล้ว <strong>${num(i.signups)}</strong>${i.waiting ? ` · ยังไม่เปิดบริการ ${num(i.waiting)}` : ""}</div>`}</div>
      <div class="action-row" style="flex-wrap:wrap;">${i.active ? `<button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(u.join)}">คัดลอกลิงก์</button><button type="button" class="btn btn-ghost btn-sm" data-show-qr="${esc(u.join)}" aria-expanded="false">QR</button>` : ""}
        ${d.kinds.length ? `<button type="button" class="btn btn-ghost btn-sm" data-inv-people="${i.invite_id}">ดูรายชื่อ</button>` : ""}
        ${i.active && can("invite") ? `<a class="btn btn-ghost btn-sm" href="${esc(u.join)}&amp;assist=1" target="_blank" rel="noopener">ช่วยสมัครสมาชิก</a>` : ""}
        ${i.is_default || i.kind === "ADVISOR" || !(d.can_manage_all || i.mine) || !can("invite") ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-toggle="${i.invite_id}" data-on="${i.active ? 0 : 1}">${i.active ? "ปิดลิงก์" : "เปิดลิงก์อีกครั้ง"}</button>`}</div>
      <div data-inv-qr></div></div>`;
  }).join("")}</div>`;
  if (document.getElementById("invFilter")) document.getElementById("invFilter").addEventListener("change", (e) => { invKind = e.target.value; render(); });
  if (document.getElementById("invAdd")) document.getElementById("invAdd").addEventListener("click", async () => {
    const v = (id) => (document.getElementById(id) ? document.getElementById(id).value.trim() : undefined);
    try {
      const r = await AgroLinkAgentAPI.post("/agent/invites", { province, label: v("invLabel"), kind: v("invKindNew"), goal: v("invGoal") });
      invKind = ""; toast(`สร้างลิงก์แล้ว รหัส ${r.invite.code}`); render();
    } catch (err) { toast(errText(err), true); }
  });
  content.querySelectorAll("[data-show-qr]").forEach((b) => b.addEventListener("click", async () => {
    const card = b.closest("[data-inv]"); const box = card.querySelector("[data-inv-qr]"); if (box.innerHTML) { box.innerHTML = ""; b.setAttribute("aria-expanded", "false"); return; }
    try {
      const r = await AgroLinkAgentAPI.post("/agent/qr", { text: b.dataset.showQr }); const i = d.invites.find((x) => x.invite_id === card.dataset.inv); b.setAttribute("aria-expanded", "true");
      box.innerHTML = `<div class="ag-qr" style="margin-top:10px;">${r.svg}</div><div class="ag-link">${esc(b.dataset.showQr)}</div><div class="action-row"><button type="button" class="btn btn-ghost btn-sm">ดาวน์โหลดรูป QR</button></div>`;
      box.querySelector("button").addEventListener("click", () => AgroLinkCampaigns.png(r.svg, i.code, i.label).catch(() => toast("สร้างรูปไม่สำเร็จ ลองบันทึกภาพหน้าจอแทน", true)));
    } catch (err) { toast(errText(err), true); }
  }));
  content.querySelectorAll("[data-inv-people]").forEach((b) => b.addEventListener("click", () => {
    const i = d.invites.find((x) => x.invite_id === b.dataset.invPeople); fqInvite = { id: i.invite_id, label: `${i.label} (${i.code})` }; tab = "followups"; document.querySelectorAll(".ag-tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === tab)); render();
  }));
  if (!d.kinds.length) return;
  const at = province;
  AgroLinkAgentAPI.get(`/agent/invites/stats?province=${province}`).then((s) => {
    if (tab !== "invites" || province !== at || !document.getElementById("invTotal")) return;
    document.getElementById("invTotal").innerHTML = AgroLinkCampaigns.funnel(s.total); content.querySelectorAll("[data-inv]").forEach((c) => { const x = c.querySelector("[data-inv-stats]"); x.innerHTML = AgroLinkCampaigns.funnel(s.by[c.dataset.inv], x.dataset.goal); });
  }).catch((e) => { if (document.getElementById("invTotal")) document.getElementById("invTotal").innerHTML = `<div class="detail-line muted">นับผลไม่สำเร็จ: ${esc(errText(e))}</div>`; });
}

// ---------------------------------------------------------------- หน้าเว็บจังหวัด
/** รูปที่ต้องส่ง token (ภาพปกร่าง) → blob URL */
async function authImg(path) {
  const sess = AgroLinkAgentAPI.getSession();
  const r = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${sess.access_token}` } });
  if (!r.ok) return null;
  return URL.createObjectURL(await r.blob());
}
const fileB64 = (file) => new Promise((ok, bad) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = bad; fr.readAsDataURL(file); });
async function page(t) {
  const d = await AgroLinkAgentAPI.get(`/agent/page?province=${province}`);
  const p = d.page;
  const v = p.draft || {};
  const st = PAGE_ST[p.status] || PAGE_ST.draft;
  const ed = can("page") && !d.editor;
  if (d.province && d.province.province_code !== t.province_code) return;
  const owner = {province:t.province_code || province, site_code:d.site_code};
  const join = d.invite_code ? SITE+"signup.html?p="+encodeURIComponent(t.slug)+"&ref="+encodeURIComponent(d.invite_code) : "";
  const input = (k, area) => (area ? `<textarea data-pf="${k}" maxlength="${d.fields[k]}" rows="5">${esc(v[k] || "")}</textarea>` : `<input data-pf="${k}" maxlength="${d.fields[k]}" value="${esc(v[k] || "")}">`);
  const newsRow = (n) => `<div class="form-grid" data-news style="border-top:1px solid #eef0ee; padding-top:8px;">
      <div class="field"><label>หมวดเนื้อหา</label><select aria-label="หมวดเนื้อหา" data-n="kind">${Object.entries(ProvincialSite.categories).map(([k,title])=>`<option value="${k}" ${k===n.kind?"selected":""}>${title}</option>`).join("")}</select></div>
      <div class="field"><label>แสดงถึงวันที่ (จำเป็นสำหรับขายด่วน)</label><input aria-label="แสดงถึงวันที่" type="date" data-n="until" value="${esc(n.until||"")}"></div>
      <div class="field"><label>วันที่ลงรายการ / วันจัดกิจกรรม</label><input type="date" data-n="date" value="${esc(n.date || new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10))}"></div>
      <div class="field"><label>หัวข้อ</label><input data-n="title" maxlength="120" value="${esc(n.title || "")}"></div>
      <div class="field full"><label>รายละเอียด เช่น ราคา จำนวน จุดรับ หรือเส้นทางและรอบรถ</label><textarea rows="3" data-n="body" maxlength="1000">${esc(n.body || "")}</textarea></div>
      <div class="field"><label>ลิงก์ (https://… ไม่บังคับ)</label><input data-n="url" maxlength="300" value="${esc(n.url || "")}"></div>
      ${ed ? '<div class="field" style="align-self:end;"><button type="button" class="btn btn-ghost btn-sm" data-news-del>ลบรายการนี้</button></div>' : ""}</div>`;
  content.innerHTML = `
    <div class="detail-line">สถานะ: <span class="badge ${st[1]}">${st[0]}</span>${p.published_at ? ` · เผยแพร่ล่าสุด ${day(p.published_at)}` : ""}
      · <a href="${provinceUrl(t)}" target="_blank" rel="noopener">ดูหน้าเว็บจังหวัด</a></div>
    ${p.status === "rejected" && p.review_note ? `<div class="detail-line" style="color:#b42318;">ส่วนกลางตีกลับ: ${esc(p.review_note)}</div>` : ""}
    ${d.site_code ? `<div class="panel"><b>${esc(me.org.org_name)} · ${esc(d.site_code)}</b>
      <div class="ag-link">${esc(provinceUrl(t))}</div>
      <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="copySite">คัดลอกลิงก์เว็บไซต์</button>
      ${join ? '<button type="button" class="btn btn-ghost btn-sm" id="showJoin">ลิงก์และ QR สมัครสมาชิก</button>' : ""}</div>
      <div id="siteJoin"></div></div>` : ""}
    <div class="panel"><strong>โลโก้องค์กร</strong>
      <div id="logoBox" class="muted">${v.logo_file_id?"กำลังโหลด…":"ยังไม่มีโลโก้"}</div>
      ${ed ? `<div class="action-row"><input type="file" id="logoFile" accept="image/jpeg,image/png,image/webp">
      <button type="button" class="btn btn-ghost btn-sm" id="logoUp">อัปโหลดโลโก้</button>
      ${v.logo_file_id?'<button type="button" class="btn btn-ghost btn-sm" id="logoDel">เอาโลโก้ออก</button>':""}</div>` : ""}</div>
    <div class="detail-line muted">แก้แล้วกด "บันทึกร่าง" แล้ว "ส่งตรวจ" — ส่วนกลางอนุมัติก่อนเผยแพร่ หน้าเว็บแสดงฉบับที่อนุมัติล่าสุดจนกว่าฉบับใหม่จะผ่าน</div>
    <div class="panel"><div class="section-title" style="font-size:15px; margin-top:0;">ภาพปก</div>
      <div id="coverBox" class="muted">${v.cover_file_id ? "กำลังโหลดภาพ…" : "ยังไม่มีภาพปก"}</div>
      ${ed ? `<div class="action-row"><input type="file" id="coverFile" accept="image/jpeg,image/png,image/webp"> <button type="button" class="btn btn-ghost btn-sm" id="coverUp">อัปโหลดภาพปก</button>
        ${v.cover_file_id ? '<button type="button" class="btn btn-ghost btn-sm" id="coverDel">เอาภาพปกออก</button>' : ""}</div>
        <div class="detail-line muted">JPG/PNG/WebP ไม่เกิน 3 MB · ภาพแนวนอนจะแสดงสวยที่สุด · ใช้ภาพที่ท่านมีสิทธิ์เผยแพร่</div>` : ""}</div>
    <div class="panel"><div class="form-grid">
      <div class="field full"><label>${FIELD_TH.headline}</label>${input("headline")}</div>
      <div class="field full"><label>${FIELD_TH.about}</label>${input("about", true)}</div>
      <div class="field full"><label>${FIELD_TH.office_address}</label>${input("office_address")}</div>
      <div class="field"><label>${FIELD_TH.phone}</label>${input("phone")}</div>
      <div class="field"><label>${FIELD_TH.email}</label>${input("email")}</div>
      <div class="field"><label>${FIELD_TH.line_id}</label>${input("line_id")}</div>
      <div class="field"><label>${FIELD_TH.facebook_url}</label>${input("facebook_url")}</div>
    </div></div>
    <div class="panel" id="featBox"><div class="section-title" style="font-size:15px; margin-top:0;">สมาชิกเด่น (เลือกได้ไม่เกิน ${d.featured_max || 12} ราย)</div>
      <div class="detail-line muted">เลือกได้เฉพาะองค์กรในจังหวัดที่ยินยอมแสดงชื่อเองและผ่าน KYB (${num((d.consenting || []).length)} ราย) — ชวนองค์กรให้ความยินยอมที่
        <span class="ag-link">${esc(`${SITE}account-province.html`)}</span> · ถ้าองค์กรถอนความยินยอม ชื่อจะหายจากหน้าเว็บทันที</div>
      <div style="columns:2 260px; margin-top:6px;">${(d.consenting || []).map((o) => `<label style="display:block; break-inside:avoid; padding:3px 0;"><input type="checkbox" data-feat="${o.org_id}" ${(v.featured || []).includes(o.org_id) ? "checked" : ""} style="width:auto;">
        ${esc(o.org_name)} <span class="muted" style="font-size:12px;">${esc(o.org_type_th)}${o.tagline ? ` · ${esc(o.tagline)}` : ""}</span></label>`).join("") || '<span class="muted">ยังไม่มีองค์กรที่ยินยอม</span>'}</div></div>
    <div class="panel"><div class="section-title" style="font-size:15px; margin-top:0;">เนื้อหาบนเว็บไซต์จังหวัด (รวมสูงสุด 10 รายการ)</div>
      <p class="muted">เพิ่มข่าวสาร สินค้าเด่น ประกาศขายด่วน บริการขนส่ง และกิจกรรม ระบุช่องทางติดต่อที่เผยแพร่ได้ รายการจะแสดงเมื่ออนุมัติและซ่อนหลังวันสิ้นสุดตามเวลาไทย กิจกรรมที่ไม่ระบุวันสิ้นสุดจะซ่อนหลังวันจัดงาน</p>
      <div id="newsList">${(v.news || []).map(newsRow).join("") || '<div class="muted" id="newsEmpty">ยังไม่มีรายการ</div>'}</div>
      ${ed ? '<button type="button" class="btn btn-ghost btn-sm" id="newsAdd" style="margin-top:8px;">+ เพิ่มรายการ</button>' : ""}</div>
    ${ed ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="pcPreview">ดูตัวอย่างร่าง</button><button type="button" class="btn btn-ghost btn-sm" id="pgSave">บันทึกร่าง</button>
      <button type="button" class="btn btn-primary btn-sm" id="pgSubmit" ${p.status === "pending" ? "disabled" : ""}>ส่งตรวจ</button></div>` : '<div class="detail-line muted">แก้หน้าเว็บได้เฉพาะเจ้าของบัญชีและผู้จัดการ</div>'}`;
  document.getElementById("copySite")?.addEventListener("click",async()=>{
    try { await navigator.clipboard.writeText(provinceUrl(t)); toast("คัดลอกแล้ว"); }
    catch { toast("เลือกและคัดลอกลิงก์ด้านบนได้เลย"); }
  });
  document.getElementById("showJoin")?.addEventListener("click",async()=>{
    const box=document.getElementById("siteJoin");
    box.innerHTML=`<a class="ag-link" href="${esc(join)}" target="_blank" rel="noopener">${esc(join)}</a>`;
    try {
      const r=await AgroLinkAgentAPI.post("/agent/qr",{text:join});
      box.insertAdjacentHTML("beforeend",`<div class="ag-qr">${r.svg}</div>`);
    } catch(err){toast(errText(err),true);}
  });
  for(const asset of ["logo","cover"]) {
    if(!v[asset+"_file_id"]) continue;
    const box=document.getElementById(asset+"Box");
    authImg(`/agent/page/cover?province=${owner.province}&asset=${asset}`).then(u=>{
      box.innerHTML=u?`<img src="${u}" alt="${asset==='logo'?'โลโก้':'ภาพปก'}" style="max-width:100%; max-height:260px; border-radius:10px;">`:"โหลดภาพไม่สำเร็จ";
    });
  }
  if (!ed) { content.querySelectorAll("[data-pf], [data-n], [data-feat]").forEach((i) => { i.disabled = true; }); return; }
  const read = () => ({
    ...Object.fromEntries([...content.querySelectorAll("[data-pf]")].map((i) => [i.dataset.pf, i.value.trim()])),
    news: [...content.querySelectorAll("[data-news]")].map((r) => Object.fromEntries([...r.querySelectorAll("[data-n]")].map((i) => [i.dataset.n, i.value.trim()])))
      .filter((n) => n.title || n.body || n.url),
    featured: [...content.querySelectorAll("[data-feat]:checked")].map((i) => i.dataset.feat),
  });
  content.querySelectorAll("[data-feat]").forEach((i) => i.addEventListener("change", () => {
    if (content.querySelectorAll("[data-feat]:checked").length > (d.featured_max || 12)) { i.checked = false; toast(`เลือกได้ไม่เกิน ${d.featured_max || 12} ราย`, true); }
  }));
  const newsErr = (err) => { const b = (err && err.body) || {}; if (b.field === "featured") return "มีองค์กรที่ถอนความยินยอมแล้ว — โหลดหน้าใหม่แล้วเลือกอีกครั้ง"; return b.field === "news" ? `ตรวจรายการที่ ${(b.index || 0) + 1} (${{ kind: "หมวดเนื้อหา", until: "ระบุวันสิ้นสุดไม่ก่อนวันที่ลงรายการ", date: "วันที่", title: "หัวข้อ 2–120 ตัวอักษร", body: "รายละเอียด", url: "ลิงก์ต้องขึ้นต้นด้วย https://" }[b.part] || "สูงสุด 10 รายการ"})` : errText(err); };
  document.getElementById("newsAdd").addEventListener("click", () => {
    if (content.querySelectorAll("[data-news]").length >= 10) { toast("เพิ่มได้รวมสูงสุด 10 รายการ", true); return; }
    const e = document.getElementById("newsEmpty"); if (e) e.remove();
    document.getElementById("newsList").insertAdjacentHTML("afterbegin", newsRow({}));
  });
  document.getElementById("newsList").addEventListener("click", (e) => { const b = e.target.closest("[data-news-del]"); if (b) b.closest("[data-news]").remove(); });
  for (const asset of ["cover","logo"]) {
  document.getElementById(asset+"Up").addEventListener("click", async () => {
    const f = document.getElementById(asset+"File").files[0];
    if (!f) { toast("เลือกไฟล์ภาพก่อน", true); return; }
    if (f.size > 3 * 1024 * 1024) { toast("ภาพใหญ่เกิน 3 MB", true); return; }
    try {
      await AgroLinkAgentAPI.put("/agent/page", { ...owner, ...read() });
      await AgroLinkAgentAPI.post("/agent/page/cover", { ...owner, asset, content_type: f.type, filename: f.name, file_base64: await fileB64(f) });
      toast("อัปโหลดภาพแล้ว (ร่าง)"); render();
    } catch (err) { toast(newsErr(err), true); }
  });
  if (document.getElementById(asset+"Del")) document.getElementById(asset+"Del").addEventListener("click", async () => {
    try { await AgroLinkAgentAPI.put("/agent/page", { ...owner, ...read(), ["remove_"+asset]: true }); toast("เอาภาพออกจากร่างแล้ว"); render(); } catch (err) { toast(newsErr(err), true); }
  });
  }
  document.getElementById("pcPreview").onclick = () => {
    const draft = read();
    const dialog = document.createElement("dialog");
    dialog.className = "pc-preview";
    dialog.innerHTML = '<button class="btn btn-primary" type="button">ปิดตัวอย่างร่าง</button><div></div>';
    dialog.querySelector("button").onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    ProvincialSite.mount(dialog.querySelector("div"), {
      province:{slug:t.slug,name_th:t.province_name_th,region_th:t.region_th},
      site_code:d.site_code, invite_code:d.invite_code,
      agent:{org_name:me.org.org_name,scope:t.scope_label},
      logo:document.querySelector("#logoBox img")?.src,
      page:draft, cover:document.querySelector("#coverBox img")?.src,
      featured:(d.consenting||[]).filter(o=>draft.featured.includes(o.org_id))
    }, "", true);
    document.body.appendChild(dialog);
    dialog.showModal();
  };
  document.getElementById("pgSave").addEventListener("click", async () => {
    try { await AgroLinkAgentAPI.put("/agent/page", { ...owner, ...read() }); toast("บันทึกร่างแล้ว"); render(); } catch (err) { toast(newsErr(err), true); }
  });
  document.getElementById("pgSubmit").addEventListener("click", async () => {
    try {
      await AgroLinkAgentAPI.put("/agent/page", { ...owner, ...read() });
      await AgroLinkAgentAPI.post("/agent/page/submit", owner);
      toast("ส่งตรวจแล้ว — ส่วนกลางจะอนุมัติก่อนเผยแพร่"); render();
    } catch (err) { toast(newsErr(err), true); }
  });
}

// ---------------------------------------------------------------- เป้าหมายและ KPI (ระยะ 3 ส่วนที่ 2)
let kpiPeriod = "";
const fmtMetric = (m, v) => (v === null || v === undefined ? "–" : m.unit === "บาท" ? `${Number(v).toLocaleString("th-TH", { maximumFractionDigits: 0 })} บาท` : `${num(v)} ${m.unit}`);
async function kpi() {
  const d = await AgroLinkAgentAPI.get(`/agent/kpi?province=${province}${kpiPeriod ? `&period=${kpiPeriod}` : ""}`);
  kpiPeriod = d.period;
  const TH_M = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  const pTh = (p) => `${TH_M[Number(p.slice(5, 7)) - 1]} ${Number(p.slice(0, 4)) + 543}`;
  const bar = (pct) => `<div style="background:#eef0ee; border-radius:6px; height:8px; margin-top:6px;"><div style="width:${Math.min(100, pct)}%; height:8px; border-radius:6px; background:${pct >= 100 ? "#15803d" : pct >= 70 ? "#ca8a04" : "#b42318"};"></div></div>`;
  content.innerHTML = `
    <div class="filter-bar"><div class="field"><label>เดือน</label><select id="kpiPeriod">${d.periods.map((p) => `<option value="${p}" ${p === d.period ? "selected" : ""}>${pTh(p)}</option>`).join("")}</select></div>
      <div class="field" style="align-self:end;"><span class="detail-line muted">เป้ารายเดือนตั้งโดยส่วนกลาง · ผลจริงคำนวณจากข้อมูลในระบบ (นับรวม ไม่มีข้อมูลรายบุคคล)</span></div></div>
    <div class="summary-grid" id="kpiCards">${d.metrics.map((m) => {
    const a = d.actual[m.key]; const tg = d.target[m.key]; const pct = d.achievement[m.key];
    return `<div class="stat-card" data-kpi="${m.key}" title="${esc(m.def)}"><div class="label">${esc(m.th)}</div><div class="value" style="font-size:20px;">${fmtMetric(m, a)}</div>
      <div class="sub">${tg !== undefined ? `เป้า ${fmtMetric(m, tg)} · <strong>${pct === null ? "–" : `${pct}%`}</strong>` : m.target ? "ยังไม่ได้ตั้งเป้า" : "ไม่มีเป้า"}</div>${pct !== null && pct !== undefined ? bar(pct) : ""}</div>`;
  }).join("")}</div>
    <div class="section-title" style="font-size:16px;">แนวโน้ม 6 เดือน</div>
    <div class="panel" style="overflow-x:auto;"><table class="ag-tbl" id="kpiTrend"><thead><tr><th>ตัวชี้วัด</th>${d.trend.map((x) => `<th class="ag-num">${pTh(x.period)}</th>`).join("")}</tr></thead>
      <tbody>${d.metrics.map((m) => `<tr><td>${esc(m.th)}</td>${d.trend.map((x) => `<td class="ag-num">${m.unit === "บาท" ? Number(x[m.key] || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 }) : num(x[m.key])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <div class="detail-line muted">${d.metrics.map((m) => `<strong>${esc(m.th)}</strong>: ${esc(m.def)}`).join(" · ")}</div>`;
  document.getElementById("kpiPeriod").addEventListener("change", (e) => { kpiPeriod = e.target.value; render(); });
}

// ---------------------------------------------------------------- Pipeline ผู้มุ่งหวัง (ระยะ 3)
const PL_OPEN = ["lead", "meeting", "proposal", "agreement", "activation"];
const ORG_TYPES = { Cooperative: "สหกรณ์การเกษตร", AgriCommunityEnterprise: "วิสาหกิจชุมชนด้านการเกษตร", InputSupplier: "ร้านปัจจัยการผลิตและปุ๋ย", Mill: "โรงสี",
  RiceCollector: "ลานรับซื้อพืชผล", RiceBroker: "หยง/นายหน้าข้าวสาร", Buyer: "ผู้รับซื้อ โรงงาน ร้านอาหาร", MarketVenue: "ตลาดค้าส่ง/ตลาดสด",
  MachineryService: "เครื่องจักรกลการเกษตร", Logistics: "ขนส่งและรถห้องเย็น", Bank: "ธนาคาร", Lender: "ผู้ปล่อยกู้", DryingYardService: "ลานตาก/โกดัง/ไซโล", FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์",
  SeafoodSupplier: "ผู้จำหน่ายอาหารทะเล/สัตว์น้ำ", MeatSupplier: "ผู้จำหน่ายเนื้อสัตว์ (ไก่/หมู)", ProduceSupplier: "ผู้จำหน่ายผักผลไม้", InsuranceCompany: "บริษัทประกันภัย", BookingProvider: "ผู้ให้บริการที่พักและรถเช่า" };
const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "");
const localInput = (v) => (v ? new Date(new Date(v).getTime() + 7 * 3600e3).toISOString().slice(0, 16) : "");
const fromLocal = (v) => (v ? new Date(`${v}:00+07:00`).toISOString() : null);
let plFilter = { owner: "", q: "" };
let plOpen = null;
let plNew = false;
async function pipeline() {
  const qs = new URLSearchParams({ province, ...plFilter });
  [...qs.keys()].forEach((k) => { if (!qs.get(k)) qs.delete(k); });
  const d = await AgroLinkAgentAPI.get(`/agent/leads?${qs}`);
  const nowMs = Date.now();
  const card = (l) => `<div class="pl-card ${plOpen === l.lead_id ? "sel" : ""}" data-open-lead="${l.lead_id}">
      <div class="t">${esc(l.name)}</div><div class="muted">${esc(l.org_type_th || "")}${l.owner_name ? ` · ${esc(l.owner_name)}` : ' · <em>ยังไม่มอบหมาย</em>'}</div>
      ${l.stage === "activation" ? `<div>✅ ${esc(l.linked_org_name || "")}</div>` : l.next_action || l.next_action_at
    ? `<div class="${l.next_action_at && new Date(l.next_action_at).getTime() < nowMs ? "pl-due" : ""}">⏰ ${esc(l.next_action || "นัดถัดไป")} ${dt(l.next_action_at)}</div>` : ""}</div>`;
  const owners = d.staff.map((s) => `<option value="${s.member_id}" ${plFilter.owner === s.member_id ? "selected" : ""}>${esc(s.full_name)}</option>`).join("");
  content.innerHTML = `
    <div class="summary-grid">
      ${PL_OPEN.map((s) => `<div class="stat-card"><div class="label">${esc(d.stages.find((x) => x.stage === s).stage_th)}</div><div class="value">${num(d.counts[s])}</div></div>`).join("")}
      <div class="stat-card"><div class="label">นัดถึงกำหนดวันนี้</div><div class="value ${d.due_today ? "pl-due" : ""}">${num(d.due_today)}</div><div class="sub">ไม่สำเร็จ ${num(d.counts.lost)} ราย</div></div>
    </div>
    <div class="filter-bar">
      ${d.staff.length ? `<div class="field"><label>ผู้รับผิดชอบ</label><select id="plOwner"><option value="">ทุกคน</option><option value="none" ${plFilter.owner === "none" ? "selected" : ""}>ยังไม่มอบหมาย</option>${owners}</select></div>` : ""}
      <div class="field"><label>ค้นหา</label><input id="plQ" value="${esc(plFilter.q)}" placeholder="ชื่อ/ผู้ติดต่อ"></div>
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-ghost btn-sm" id="plGo">ค้นหา</button>
        ${d.can_create ? '<button type="button" class="btn btn-primary btn-sm" id="plNewBtn">+ เพิ่มผู้มุ่งหวัง</button>' : ""}</div>
    </div>
    ${plNew ? `<div class="panel" id="plNewForm" style="margin-bottom:12px;"><div class="section-title" style="font-size:15px; margin-top:0;">ผู้มุ่งหวังใหม่</div><div class="form-grid">
      <div class="field"><label>ชื่อองค์กร/ร้าน</label><input data-nl="name" maxlength="200"></div>
      <div class="field"><label>ประเภท</label><select data-nl="org_type"><option value="">— ไม่ระบุ —</option>${Object.entries(ORG_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></div>
      <div class="field"><label>ผู้ติดต่อ</label><input data-nl="contact_name" maxlength="120"></div>
      <div class="field"><label>โทรศัพท์</label><input data-nl="phone" maxlength="20"></div>
      <div class="field"><label>นัดครั้งถัดไป</label><input data-nl="next_action" maxlength="200" placeholder="เช่น โทรนัดเข้าพบ"></div>
      <div class="field"><label>วันเวลา</label><input type="datetime-local" data-nl="next_action_at"></div>
      ${d.can_assign ? `<div class="field"><label>ผู้รับผิดชอบ</label><select data-nl="owner_member_id"><option value="">— ยังไม่มอบหมาย —</option>${d.staff.map((s) => `<option value="${s.member_id}" ${me.me.member_id === s.member_id ? "selected" : ""}>${esc(s.full_name)}</option>`).join("")}</select></div>` : ""}
      <div class="field full"><label>บันทึก</label><textarea data-nl="note" rows="2" maxlength="1000"></textarea></div></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="plCreate">บันทึก</button><button type="button" class="btn btn-ghost btn-sm" id="plCancel">ยกเลิก</button></div></div>` : ""}
    <div class="pl-board">${PL_OPEN.map((s) => `<div class="pl-col"><h4><span>${esc(d.stages.find((x) => x.stage === s).stage_th)}</span><span class="muted">${num(d.leads.filter((l) => l.stage === s).length)}</span></h4>
      ${d.leads.filter((l) => l.stage === s).map(card).join("") || '<div class="muted" style="font-size:12.5px; padding:4px;">–</div>'}</div>`).join("")}</div>
    ${d.counts.lost ? `<details style="margin-top:8px;"><summary class="muted">ไม่สำเร็จ (${num(d.counts.lost)})</summary>${d.leads.filter((l) => l.stage === "lost").map((l) => `<div class="pl-card" data-open-lead="${l.lead_id}"><span class="t">${esc(l.name)}</span> <span class="muted">· ${esc(l.lost_reason || "")}</span></div>`).join("")}</details>` : ""}
    <div id="plDetail"></div>`;
  const go = () => { plFilter = { owner: document.getElementById("plOwner") ? document.getElementById("plOwner").value : "", q: document.getElementById("plQ").value.trim() }; render(); };
  document.getElementById("plGo").addEventListener("click", go);
  document.getElementById("plQ").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  if (document.getElementById("plOwner")) document.getElementById("plOwner").addEventListener("change", go);
  if (document.getElementById("plNewBtn")) document.getElementById("plNewBtn").addEventListener("click", () => { plNew = true; render(); });
  if (plNew) {
    document.getElementById("plCancel").addEventListener("click", () => { plNew = false; render(); });
    document.getElementById("plCreate").addEventListener("click", async () => {
      const v = Object.fromEntries([...content.querySelectorAll("[data-nl]")].map((i) => [i.dataset.nl, i.value.trim()]));
      v.next_action_at = fromLocal(v.next_action_at);
      if ("owner_member_id" in v) v.owner_member_id = v.owner_member_id || null;
      try { const r = await AgroLinkAgentAPI.post("/agent/leads", { province, ...v }); plNew = false; plOpen = r.lead_id; toast("เพิ่มผู้มุ่งหวังแล้ว"); render(); } catch (err) { toast(errText(err), true); }
    });
  }
  if (plOpen) await leadDetail(plOpen, d);
}

async function leadDetail(id, list) {
  const box = document.getElementById("plDetail");
  let d;
  try { d = await AgroLinkAgentAPI.get(`/agent/leads/${id}`); } catch (err) { plOpen = null; return; }
  const l = d.lead;
  const ed = l.can_edit;
  const nextStages = l.stage === "lost" ? ["lead"] : l.stage === "activation" ? [] : ["lead", "meeting", "proposal", "agreement"].filter((s) => s !== l.stage);
  const st = (s) => (list.stages.find((x) => x.stage === s) || {}).stage_th || s;
  box.innerHTML = `<div class="panel" style="margin-top:14px;" id="plBox">
    <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong style="font-size:16px;">${esc(l.name)}</strong>
      <span class="badge ${l.stage === "activation" ? "status-approved" : l.stage === "lost" ? "status-declined" : "status-active"}">${esc(l.stage_th)}</span></div>
    <div class="detail-line muted">${esc(l.org_type_th || "ไม่ระบุประเภท")} · ${esc(l.province_name_th)}${l.directory_id ? " · จากทะเบียนสหกรณ์" : ""} · ผู้รับผิดชอบ: ${esc(l.owner_name || "ยังไม่มอบหมาย")}
      ${l.stage === "activation" ? ` · เปิดใช้งานเมื่อ ${day(l.activated_at)} → <strong>${esc(l.linked_org_name)}</strong>` : ""}${l.stage === "lost" ? ` · เหตุผล: ${esc(l.lost_reason)}` : ""}</div>
    <div class="form-grid">
      <div class="field"><label>ชื่อ</label><input data-le="name" value="${esc(l.name)}" maxlength="200"></div>
      <div class="field"><label>ผู้ติดต่อ</label><input data-le="contact_name" value="${esc(l.contact_name || "")}" maxlength="120"></div>
      <div class="field"><label>โทรศัพท์</label><input data-le="phone" value="${esc(l.phone || "")}" maxlength="20"></div>
      <div class="field"><label>นัดครั้งถัดไป</label><input data-le="next_action" value="${esc(l.next_action || "")}" maxlength="200"></div>
      <div class="field"><label>วันเวลา</label><input type="datetime-local" data-le="next_action_at" value="${localInput(l.next_action_at)}"></div>
      ${list.can_assign ? `<div class="field"><label>ผู้รับผิดชอบ</label><select data-le="owner_member_id"><option value="">— ยังไม่มอบหมาย —</option>${list.staff.map((s) => `<option value="${s.member_id}" ${l.owner_member_id === s.member_id ? "selected" : ""}>${esc(s.full_name)}</option>`).join("")}</select></div>` : ""}
      <div class="field full"><label>บันทึก</label><textarea data-le="note" rows="2" maxlength="1000">${esc(l.note || "")}</textarea></div>
    </div>
    ${ed ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="leSave">บันทึกข้อมูล</button></div>
    ${nextStages.length ? `<div class="section-title" style="font-size:14.5px;">เปลี่ยนขั้น</div><div class="action-row">${nextStages.map((s) => `<button type="button" class="btn btn-ghost btn-sm" data-stage="${s}">→ ${esc(st(s))}</button>`).join("")}</div>` : ""}
    ${l.stage !== "activation" && l.stage !== "lost" ? `<div class="form-grid">
      <div class="field"><label>เปิดใช้งาน: ค้นหาองค์กรที่สมัครแล้วในจังหวัด</label><input id="actQ" placeholder="ชื่อองค์กร"></div>
      <div class="field"><label>องค์กร</label><select id="actOrg"><option value="">— ค้นหาก่อน —</option></select></div>
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-ghost btn-sm" id="actFind">ค้นหา</button> <button type="button" class="btn btn-approve btn-sm" id="actGo">✅ เปิดใช้งาน</button></div>
      <div class="field"><label>ไม่สำเร็จ: เหตุผล</label><input id="lostWhy" maxlength="300"></div>
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-decline btn-sm" id="lostGo">ไม่สำเร็จ</button></div></div>` : ""}
    <div class="section-title" style="font-size:14.5px;">บันทึกกิจกรรม</div>
    <div class="form-grid">
      <div class="field"><label>ประเภท</label><select id="acKind"><option value="call">โทร</option><option value="visit">เยี่ยม</option><option value="meeting">ประชุม</option><option value="note">บันทึก</option></select></div>
      <div class="field full"><label>รายละเอียด</label><input id="acNote" maxlength="1000" placeholder="เช่น โทรคุยกับผู้จัดการ สนใจเปิดร้านในตลาดกลาง"></div>
    </div><div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="acAdd">บันทึกกิจกรรม</button></div>`
    : '<div class="detail-line muted">ดูอย่างเดียว</div>'}
    <div class="section-title" style="font-size:14.5px;">ประวัติ</div>
    <div class="pl-tl">${d.activities.map((a) => `<div><strong>${esc(a.kind_th)}</strong>${a.kind === "stage" && a.to_stage ? ` ${a.from_stage ? `${esc(st(a.from_stage))} → ` : ""}${esc(st(a.to_stage))}` : ""}
      ${a.note ? ` — ${esc(a.note)}` : ""}<div class="muted">${dt(a.happened_at)}${a.by ? ` · ${esc(a.by)}` : ""}</div></div>`).join("") || '<div class="muted">–</div>'}</div>
  </div>`;
  if (!ed) { box.querySelectorAll("[data-le]").forEach((i) => { i.disabled = true; }); return; }
  const act = async (fn, msg) => { try { await fn(); toast(msg); render(); } catch (err) { toast(errText(err), true); } };
  document.getElementById("leSave").addEventListener("click", () => {
    const v = Object.fromEntries([...box.querySelectorAll("[data-le]")].map((i) => [i.dataset.le, i.value.trim()]));
    v.next_action_at = fromLocal(v.next_action_at);
    if ("owner_member_id" in v) v.owner_member_id = v.owner_member_id || null;
    act(() => AgroLinkAgentAPI.put(`/agent/leads/${id}`, v), "บันทึกแล้ว");
  });
  box.querySelectorAll("[data-stage]").forEach((b) => b.addEventListener("click", () => act(() => AgroLinkAgentAPI.post(`/agent/leads/${id}/stage`, { stage: b.dataset.stage }), `ย้ายไปขั้น ${st(b.dataset.stage)} แล้ว`)));
  if (document.getElementById("actFind")) {
    const find = async () => {
      const q = document.getElementById("actQ").value.trim();
      const r = await AgroLinkAgentAPI.get(`/agent/members?province=${l.province_code}&q=${encodeURIComponent(q)}`);
      document.getElementById("actOrg").innerHTML = r.members.length ? r.members.map((m) => `<option value="${m.org_id}">${esc(m.org_name)} (${esc(m.org_type_th)})</option>`).join("") : '<option value="">ไม่พบองค์กร</option>';
    };
    document.getElementById("actFind").addEventListener("click", () => find().catch((err) => toast(errText(err), true)));
    document.getElementById("actQ").value = l.name;
    document.getElementById("actGo").addEventListener("click", () => act(() => AgroLinkAgentAPI.post(`/agent/leads/${id}/stage`, { stage: "activation", linked_org_id: document.getElementById("actOrg").value }), "เปิดใช้งานแล้ว"));
    document.getElementById("lostGo").addEventListener("click", () => act(() => AgroLinkAgentAPI.post(`/agent/leads/${id}/stage`, { stage: "lost", lost_reason: document.getElementById("lostWhy").value.trim() }), "บันทึกว่าไม่สำเร็จแล้ว"));
  }
  document.getElementById("acAdd").addEventListener("click", () => act(() => AgroLinkAgentAPI.post(`/agent/leads/${id}/activities`, {
    kind: document.getElementById("acKind").value, note: document.getElementById("acNote").value.trim(),
    next_action: box.querySelector('[data-le="next_action"]').value.trim(), next_action_at: fromLocal(box.querySelector('[data-le="next_action_at"]').value),
  }), "บันทึกกิจกรรมแล้ว"));
}

// ---------------------------------------------------------------- ทีม (ระยะ 3)
let newLogin = null;
async function team() {
  const d = await AgroLinkAgentAPI.get("/agent/team");
  let academy = null; try { academy = new Map((await AgroLinkAgentAPI.get("/agent/trainings/academy")).academy.map((x) => [x.subject_id, x])); } catch (e) { academy = null; } // ยังไม่รัน grant_national_member_m4.sql = ไม่แสดงคอลัมน์
  const lesson = (id) => { const x = academy.get(id); return x ? (x.passed ? "สอบผ่านแล้ว" : `เรียน ${num(x.done)}/12 บท`) : "ยังไม่เริ่ม"; };
  const loginUrl = new URL("index.html", window.location.href).href;
  content.innerHTML = `
    ${newLogin ? `<div class="panel" style="margin-bottom:12px; border:1px solid var(--green-700, #15803d);" id="newLogin">
      <strong>เพิ่ม ${esc(newLogin.name)} แล้ว — ส่งรหัสเข้าสู่ระบบนี้ให้พนักงาน (แสดงครั้งเดียว)</strong>
      <div class="code-box" style="margin:8px 0;">${esc(newLogin.code)}</div>
      <div class="detail-line">พนักงานเปิด <span class="ag-link">${esc(loginUrl)}</span> แล้ววางรหัสนี้ · ครั้งแรกระบบให้ผูกเบอร์มือถือ/LINE หลังจากนั้นเข้าด้วยเบอร์หรือ LINE ได้เลย</div>
      <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(newLogin.code)}">คัดลอกรหัส</button> <button type="button" class="btn btn-ghost btn-sm" id="nlDone">ปิด</button></div>` : ""}
    <div class="detail-line muted">ผู้จัดการสำนักงาน = เห็นทุกส่วน จัดการทีมและ Pipeline ของทุกคน บันทึกการจ่ายที่ปรึกษา · ฝ่ายขายและดูแลสมาชิก = ดูข้อมูลจังหวัด ดูแลผู้มุ่งหวังของตน สร้างลิงก์ชวนของตน · ฝ่ายบัญชี = เฉพาะส่วนแบ่งรายได้ ใบแจ้งยอด และการจ่ายที่ปรึกษา · ดูอย่างเดียว = ภาพรวม สมาชิก Pipeline (อ่าน)
      · แต่งตั้งที่ปรึกษาและกำหนดอัตราได้เฉพาะ CEO จังหวัด</div>
    <div class="panel" style="overflow-x:auto;"><table class="ag-tbl" id="teamTbl"><thead><tr><th>ชื่อ</th><th>บทบาท</th><th class="ag-num">ผู้สมัครผ่านลิงก์</th><th class="ag-num">ผู้มุ่งหวังที่เปิดอยู่</th>
      <th class="ag-num">เปิดใช้งานแล้ว</th><th class="ag-num">กิจกรรม 30 วัน</th>${academy ? '<th><a href="/nextgen77/academy/" target="_blank" rel="noopener">Academy</a></th>' : ""}<th>สถานะ</th><th></th></tr></thead>
      <tbody>${d.team.map((m) => {
    const editable = m.status === "Active" && d.roles.some((r) => r.role_code === m.role_code) && m.member_id !== me.me.member_id;
    return `<tr data-member="${m.member_id}"><td>${esc(m.full_name)}<div class="muted" style="font-size:12px;">เพิ่มเมื่อ ${day(m.created_at)}</div></td>
        <td>${editable ? `<select data-role="${m.member_id}">${d.roles.map((r) => `<option value="${r.role_code}" ${r.role_code === m.role_code ? "selected" : ""}>${esc(r.role_th)}</option>`).join("")}</select>` : esc(m.role_th)}</td>
        <td class="ag-num">${num(m.signups)}</td><td class="ag-num">${num(m.leads_open)}</td><td class="ag-num">${num(m.activations)}</td><td class="ag-num">${num(m.activities_30d)}</td>${academy ? `<td>${lesson(m.member_id)}</td>` : ""}
        <td><span class="badge ${m.status === "Active" ? "status-approved" : "status-declined"}">${m.status === "Active" ? "ใช้งาน" : "ออกแล้ว"}</span></td>
        <td>${editable ? `<button type="button" class="btn btn-decline btn-sm" data-off="${m.member_id}">นำออกจากทีม</button>` : ""}</td></tr>`;
  }).join("") || '<tr><td colspan="9" class="muted">ยังไม่มีพนักงาน</td></tr>'}</tbody></table></div>
    <div class="section-title" style="font-size:16px;">เพิ่มพนักงาน</div>
    <div class="panel"><div class="form-grid">
      <div class="field"><label>ชื่อ-นามสกุล</label><input id="tmName" maxlength="120"></div>
      <div class="field"><label>เลขบัตรประชาชน 13 หลัก</label><input id="tmNid" maxlength="17" inputmode="numeric"></div>
      <div class="field"><label>บทบาท</label><select id="tmRole">${d.roles.map((r) => `<option value="${r.role_code}" ${r.role_code === "agent.sales" ? "selected" : ""}>${esc(r.role_th)}</option>`).join("")}</select></div>
      <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" id="tmAdd">เพิ่มพนักงาน</button></div></div>
      <div class="detail-line muted">เก็บเฉพาะค่าแฮชของเลขบัตร (ไม่เก็บเลขจริง) ใช้กันเพิ่มคนซ้ำ · นำออกจากทีม = เข้าระบบไม่ได้ทันที ลิงก์ชวนของคนนั้นปิด ผู้มุ่งหวังที่เปิดอยู่กลับเป็น "ยังไม่มอบหมาย"</div></div>`;
  if (newLogin) document.getElementById("nlDone").addEventListener("click", () => { newLogin = null; render(); });
  document.getElementById("tmAdd").addEventListener("click", async () => {
    const name = document.getElementById("tmName").value.trim();
    try {
      const r = await AgroLinkAgentAPI.post("/agent/team", { full_name: name, national_id: document.getElementById("tmNid").value, role_code: document.getElementById("tmRole").value });
      newLogin = { name, code: r.login_code }; render();
    } catch (err) { toast(errText(err), true); }
  });
  content.querySelectorAll("[data-role]").forEach((s) => s.addEventListener("change", async () => {
    try { await AgroLinkAgentAPI.post(`/agent/team/${s.dataset.role}/role`, { role_code: s.value }); toast("เปลี่ยนบทบาทแล้ว"); render(); } catch (err) { toast(errText(err), true); render(); }
  }));
  content.querySelectorAll("[data-off]").forEach((b) => b.addEventListener("click", async () => {
    if (!window.confirm("นำพนักงานคนนี้ออกจากทีม? เข้าระบบไม่ได้ทันที")) return; // eslint-disable-line no-alert
    try { const r = await AgroLinkAgentAPI.post(`/agent/team/${b.dataset.off}/deactivate`, {}); toast(`นำออกแล้ว · ผู้มุ่งหวังกลับเป็นยังไม่มอบหมาย ${r.leads_unassigned} ราย`); render(); } catch (err) { toast(errText(err), true); }
  }));
}

// ---------------------------------------------------------------- ส่วนแบ่งรายได้ (ระยะ 2)
const baht = (v) => `${Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท`;
const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const periodTh = (p) => { const [y, m] = String(p).split("-").map(Number); return `${TH_MONTHS[m - 1]} ${y + 543}`; };
const STMT_ST = { approved: ["อนุมัติแล้ว รอโอน", "status-active"], paid: ["โอนแล้ว", "status-approved"] };
function groupTable(groups) {
  if (!groups.length) return '<div class="detail-line muted">ยังไม่มีรายการ</div>';
  return `<table class="ag-tbl"><thead><tr><th>ประเภทรายได้</th><th class="ag-num">รายการ</th><th class="ag-num">ค่าธรรมเนียมที่ได้รับ (ฐาน)</th><th class="ag-num">ส่วนแบ่ง</th></tr></thead>
    <tbody>${groups.map((g) => `<tr><td>${esc(g.label)}${g.reversals ? ` <span class="muted" style="font-size:12px;">(หักคืน ${num(g.reversals)} รายการ)</span>` : ""}
        ${g.sides && Object.keys(g.sides).length ? `<div class="muted" style="font-size:12px;">${["buyer", "seller"].filter((k) => g.sides[k] !== undefined).map((k) => `${k === "buyer" ? "ฝั่งผู้ซื้อ" : "ฝั่งผู้ขาย"} ${baht(g.sides[k])}`).join(" · ")}${g.capped ? ` · ติดเพดานรวม ${num(g.capped)} รายการ` : ""}</div>` : ""}</td>
      <td class="ag-num">${g.revenue_type === "manual" ? "–" : num(g.count)}</td><td class="ag-num">${g.revenue_type === "manual" ? "–" : baht(g.base_amount)}</td>
      <td class="ag-num ${g.share_amount < 0 ? "ag-neg" : ""}">${baht(g.share_amount)}</td></tr>`).join("")}</tbody></table>`;
}
let revDetail = null;
async function revenue() {
  const d = await AgroLinkAgentAPI.get("/agent/revenue");
  const urgent=await AgroLinkAgentAPI.get("/agent/urgent-sales").catch(()=>null);
  const card = (label, value, sub) => `<div class="stat-card"><div class="label">${esc(label)}</div><div class="value" style="font-size:20px;">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  let detail = "";
  if (revDetail) {
    try {
      const s = await AgroLinkAgentAPI.get(`/agent/revenue/statements/${revDetail}`);
      const st = STMT_ST[s.statement.status] || ["", ""];
      detail = `<div class="panel" id="stmtDetail" style="margin-top:12px; overflow-x:auto;">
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
      ${urgent?card("ขายด่วน · ส่วนแบ่งสะสมแยกจากใบแจ้งยอด",baht(urgent.seller+urgent.buyer),`ผู้ขาย ${baht(urgent.seller)} · ผู้ซื้อ ${baht(urgent.buyer)}`):""}
      ${card(`ประมาณการเดือนนี้ (${periodTh(d.preview.period)})`, baht(d.preview.share_total), "ยอดที่ยังไม่เข้าใบแจ้งยอด · อาจเปลี่ยนจนกว่าส่วนกลางจะอนุมัติ")}
      ${card("อนุมัติแล้ว รอโอน", baht(d.totals.approved_unpaid))}
      ${card("โอนแล้วทั้งหมด", baht(d.totals.paid))}
    </div>
    <div class="section-title" style="font-size:16px;">อัตราส่วนแบ่งปัจจุบัน</div>
    <div class="panel"><table class="ag-tbl"><thead><tr><th>ประเภทรายได้ของ AgroLink</th><th class="ag-num">ส่วนแบ่งของท่าน</th></tr></thead>
      <tbody>${d.rates.map((r) => `<tr><td>${esc(r.label)}${r.mode === "two_sided" ? `<div class="muted" style="font-size:12px;">แบ่งสองฝั่ง: ผู้ซื้อในจังหวัดของท่านคิดจาก ${num(r.buyer_portion)}% ของค่าธรรมเนียม ผู้ขายคิดจาก ${num(100 - r.buyer_portion)}%</div>` : r.mode === "legs" ? `<div class="muted" style="font-size:12px;">ดูแลผู้ซื้อ ${num(r.buyer_percent)}% ดูแลผู้ขาย ${num(r.seller_percent)}% ดูแลทั้งสองฝั่ง ${num(r.share_percent)}% ของค่าธรรมเนียม</div>` : ""}</td><td class="ag-num">${r.mode === "legs" ? `${num(r.buyer_percent)}% / ${num(r.seller_percent)}%` : `${num(r.share_percent)}%`}</td></tr>`).join("")}</tbody></table>
      <div class="detail-line muted" style="margin-top:8px;">คิดจากค่าธรรมเนียมที่ AgroLink ได้รับเงินแล้ว ของสมาชิกที่ท่านดูแลอยู่ ณ วันที่ยืนยันคำสั่งซื้อ (ช่วงที่เขตถูกระงับไม่นับ) ·
        ใช้อัตราที่มีผล ณ เดือนที่ได้รับเงิน · ค่าธรรมเนียมที่ถูกยกเลิกภายหลังจะหักคืนในรอบถัดไป · ค่าแพ็กเกจสหกรณ์ยังไม่นับ</div></div>
    <div class="section-title" style="font-size:16px;">ประมาณการเดือนนี้ แยกตามประเภท</div>
    <div class="panel" style="overflow-x:auto;">${groupTable(d.preview.groups)}</div>
    <div class="section-title" style="font-size:16px;">ใบแจ้งยอดรายเดือน</div>
    <div class="panel" style="overflow-x:auto;">${d.statements.length ? `<table class="ag-tbl"><thead><tr><th>เดือน</th><th>เลขที่</th><th>สถานะ</th><th class="ag-num">ฐาน</th><th class="ag-num">ส่วนแบ่ง</th><th></th></tr></thead>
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
  const ol = e.target.closest("[data-open-lead]");
  if (ol && (tab === "pipeline" || tab === "prospects")) {
    plOpen = plOpen === ol.dataset.openLead && tab === "pipeline" ? null : ol.dataset.openLead;
    if (tab !== "pipeline") { tab = "pipeline"; document.querySelectorAll(".ag-tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === "pipeline")); }
    await render();
    if (plOpen && document.getElementById("plBox")) document.getElementById("plBox").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const dl = e.target.closest("[data-dir-lead]");
  if (dl) {
    try { const r = await AgroLinkAgentAPI.post("/agent/leads", { province, directory_id: dl.dataset.dirLead }); toast("เพิ่มเข้า Pipeline แล้ว"); dl.outerHTML = `<button type="button" class="btn btn-ghost btn-sm" data-open-lead="${r.lead_id}">อยู่ใน Pipeline</button>`; } catch (err) { toast(errText(err), true); }
    return;
  }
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
