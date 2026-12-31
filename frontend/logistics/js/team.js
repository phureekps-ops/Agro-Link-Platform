// ระบบขนส่งรวม ช่วง 2 — ทีมพนักงานของบริษัทขนส่ง (backend/src/routes/logisticsTeam.js) + เมนูตามบทบาทของพนักงานที่เข้าระบบ
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkLogisticsAPI, toast, showLogisticsPage) และ ../js/truck-queue-ui.js · สิทธิ์จริงตรวจที่เซิร์ฟเวอร์ (lib/logisticsStaff.js)
(function logisticsTeam() {
  const API = AgroLinkLogisticsAPI; const { esc } = window.AgroLinkTruckQueue; const el = document.getElementById("teamList"); const form = document.getElementById("teamForm");
  const PAGES = { "logistics.dispatcher": ["overview", "performance", "job-offers", "freight-asks", "shipments", "fleet-calendar", "fleet", "equipment", "truck-queues", "transport-routes", "gb-transport", "transport-jobs", "backhaul", "empty-legs"], "logistics.fleet": ["overview", "performance", "job-offers", "shipments", "fleet-calendar", "fleet", "equipment", "truck-queues", "transport-routes", "gb-transport", "transport-jobs", "backhaul", "empty-legs"], "logistics.viewer": ["overview", "performance", "job-offers", "shipments", "fleet-calendar", "fleet", "equipment", "truck-queues", "queue-today", "queue-bills", "queue-parcels", "queue-owner", "freight-asks", "transport-routes", "route-owner", "transport-jobs", "hub"], "logistics.queue": ["overview", "queue-today", "queue-bills", "queue-parcels", "queue-owner", "freight-asks", "route-owner"], "logistics.hub": ["overview", "hub"], "logistics.finance": ["overview", "finance", "transport-jobs"] };
  const DO = { "logistics.dispatcher": "เสนอราคาตามคำขอของผู้ซื้อ ตอบรับงานที่เสนอมาและงานราคาระบบแทนบริษัท จัดรถ/คนขับ และอัปเดตสถานะงาน — ราคาตั้งต้นของคิว การเสนอราคาในประกาศงาน และการเงินทำที่บัญชีองค์กร", "logistics.fleet": "จัดรถ/คนขับ อัปเดตสถานะงาน เปิด/ปิดรับงานในคิว และตอบรับรอบเส้นทางประจำ — เห็นงานที่เสนอมาแต่ตอบรับแทนบริษัทไม่ได้ · การเงินทำที่บัญชีองค์กร", "logistics.finance": "ดูยอดและรายงาน ยืนยันรับเงิน ขอค่าใช้จ่ายเพิ่ม และแจ้งโอนค่าธรรมเนียม — ยอมรับเคลมและสัญญาราคาทำที่บัญชีองค์กร", "logistics.viewer": "ดูข้อมูลได้ แก้ไขไม่ได้", "logistics.queue": "อนุมัติรถเข้าคิวและเส้นทางประจำ จัดลำดับ จัดตารางรอบ พัก/เปิดคิว และเสนอราคาตามคำขอของผู้ซื้อแทนบริษัท — ราคาตั้งต้นของคิวตั้งที่บัญชีองค์กร", "logistics.hub": "รับสินค้าเข้าศูนย์ ตรวจนับ พิมพ์ป้าย QR จัดเก็บ และเรียกรถออก — เปิด/ปิดศูนย์ถาวรทำที่บัญชีองค์กร" };
  const ERR = { invalid_full_name: "ชื่อ-นามสกุล 3–120 ตัวอักษร", invalid_national_id: "เลขบัตรประชาชนต้องมี 13 หลัก", invalid_role_code: "เลือกบทบาท", staff_exists: "มีพนักงานเลขบัตรนี้ในองค์กรแล้ว", staff_not_found: "ไม่พบพนักงาน", staff_inactive: "ปิดบัญชีไปแล้ว", team_limit: "ทีมมีได้สูงสุด 30 คน" };
  const errText = (e) => ERR[(e.body && e.body.error) || e.message] || AgroLinkTruckQueue.errText(e);
  API.get("/logistics/whoami").then((w) => {
    if (!w.staff) return;
    window.LOGISTICS_STAFF_ROLE = w.staff.role_code;
    document.body.classList.add("is-staff");
    if (w.staff.role_code === "logistics.dispatcher") document.body.classList.add("can-accept");
    document.dispatchEvent(new Event("logistics-staff"));
    const ok = PAGES[w.staff.role_code] || ["overview"];
    document.querySelectorAll(".logistics-nav-item[data-page]").forEach((b) => { if (!ok.includes(b.dataset.page)) b.style.display = "none"; });
    document.querySelectorAll(".logistics-nav-group").forEach((g) => { if (![...g.querySelectorAll("[data-page]")].some((b) => b.style.display !== "none")) g.style.display = "none"; });
    document.querySelectorAll("[data-owner-only]").forEach((x) => { x.style.display = "none"; });
    const n = document.createElement("div"); n.className = "panel"; n.style.cssText = "margin-bottom:14px; padding:10px 14px;";
    n.innerHTML = `👤 <strong>${esc(w.staff.name)}</strong> · ${esc(w.staff.role_th)} — ${esc(DO[w.staff.role_code] || "")}`;
    document.getElementById("mainContainer").prepend(n);
    document.getElementById("orgName").textContent = w.org_name;
    if (w.staff.role_code === "logistics.hub") document.querySelector('.logistics-nav-item[data-page="hub"]').click();
    if (w.staff.role_code === "logistics.queue" && new URLSearchParams(window.location.search).get("page") !== "freight-asks") document.querySelector('.logistics-nav-item[data-page="queue-owner"]').click();
  }).catch(() => {});

  async function load() {
    try {
      const x = await API.get("/logistics/team");
      form.elements.role.innerHTML = x.roles.map((r) => `<option value="${esc(r.role_code)}">${esc(r.role_th)} — ${esc(DO[r.role_code])}</option>`).join("");
      const on = x.team.filter((m) => m.status === "Active");
      el.innerHTML = `<div class="detail-line muted">ใช้งานอยู่ ${on.length} / ${x.max} คน</div>${x.team.length ? x.team.map((m) => `<div class="item-card"><div class="row"><span class="title">${esc(m.full_name)}</span><span class="badge ${m.status === "Active" ? "status-approved" : "status-declined"}">${m.status === "Active" ? "ใช้งาน" : "ปิดบัญชีแล้ว"}</span></div>
        ${m.status === "Active" ? `<div class="action-row" style="flex-wrap:wrap;"><select data-tm-role="${m.member_id}" aria-label="บทบาทของ ${esc(m.full_name)}" style="width:auto;">${x.roles.map((r) => `<option value="${esc(r.role_code)}"${r.role_code === m.role_code ? " selected" : ""}>${esc(r.role_th)}</option>`).join("")}</select>
          <button type="button" class="btn btn-decline btn-sm" data-tm-off="${m.member_id}" data-name="${esc(m.full_name)}">ปิดบัญชี</button></div>` : `<div class="detail-line muted">${esc(m.role_th)}</div>`}</div>`).join("") : '<div class="empty-state">ยังไม่มีพนักงาน — เพิ่มด้านบน</div>'}`;
    } catch (e) { el.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>`; }
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); const f = new FormData(form); const name = f.get("full_name").trim(); const b = e.submitter; if (b) b.disabled = true;
    try {
      const r = await API.post("/logistics/team", { full_name: name, national_id: f.get("national_id"), role_code: f.get("role") });
      form.reset(); toast("เพิ่มพนักงานแล้ว");
      document.getElementById("teamCode").innerHTML = `<div class="panel" style="border:1px solid #f2c94c; background:#fffbea; margin-bottom:12px;"><div class="detail-line"><strong>รหัสเข้าระบบของ ${esc(name)}</strong> — แสดงครั้งเดียว ส่งให้พนักงานทางช่องทางที่ปลอดภัย</div>
        <div class="detail-line"><code style="font-size:14px; user-select:all; overflow-wrap:anywhere;">${esc(r.login_code)}</code></div><div class="detail-line muted">เข้าที่หน้าเข้าสู่ระบบของพอร์ทัลนี้ (ถ้าเปิด OTP/LINE ไว้ ใช้รหัสนี้ครั้งแรกเพื่อผูกเบอร์มือถือหรือ LINE ของตนเอง)</div></div>`;
      await load();
    } catch (err) { toast(errText(err), true); }
    if (b) b.disabled = false;
  });
  const act = async (fn, ok) => { try { await fn(); toast(ok); } catch (e) { toast(errText(e), true); } load(); };
  el.addEventListener("change", (e) => { const id = e.target.dataset.tmRole; if (id) act(() => API.post(`/logistics/team/${id}/role`, { role_code: e.target.value }), "เปลี่ยนบทบาทแล้ว"); });
  el.addEventListener("click", (e) => { const b = e.target.closest("[data-tm-off]"); if (b && window.confirm(`ปิดบัญชีของ ${b.dataset.name}? จะเข้าระบบไม่ได้ทันที`)) act(() => API.post(`/logistics/team/${b.dataset.tmOff}/deactivate`, {}), "ปิดบัญชีแล้ว"); });
  document.querySelectorAll('[data-page="team"]').forEach((b) => b.addEventListener("click", load));
}());
