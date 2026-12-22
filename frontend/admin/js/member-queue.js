// คิวติดตามสมาชิกใหม่ของส่วนกลาง (backend /admin/member-queue · grant_national_member_m3.sql) · รายการใช้ ../js/followup-queue.js
(function memberQueue() {
  let el = document.getElementById("memberQueue"); if (!el) return;
  const badge = document.getElementById("memberQueueCount");
  async function count() {
    try { const s = await AgroLinkAdminAPI.get("/admin/member-queue/summary"); const n = s.new + s.due; badge.textContent = n > 999 ? "999+" : n; badge.style.display = n ? "" : "none"; } catch (e) { badge.style.display = "none"; }
  }
  let queue = null; let invite = null; let filtered = false;
  document.querySelectorAll('[data-page="member-queue"]').forEach((x) => x.addEventListener("click", () => {
    if (invite || !queue || filtered) { const box = el.cloneNode(false); el.replaceWith(box); el = box; queue = AgroLinkFollowups.create({ el, api: AgroLinkAdminAPI, base: "/admin/member-queue", hq: true, toast, onCount: count, invite }); } // มาจากปุ่ม "ดูรายชื่อ" ของลิงก์แนะนำ
    filtered = Boolean(invite); invite = null; queue.load();
  }));
  count();
  // รอบอบรม (backend /admin/trainings · grant_national_member_m4.sql) · หน้าจอใช้ ../js/training-admin.js
  let training = null;
  document.querySelectorAll('[data-page="trainings"]').forEach((x) => x.addEventListener("click", () => {
    if (!training) training = AgroLinkTraining.create({ el: document.getElementById("memberTrainings"), api: AgroLinkAdminAPI, base: "/admin/trainings", hq: true, toast });
    training.load();
  }));
  // ผลของลิงก์แนะนำ (backend /admin/campaigns · grant_national_member_m5.sql) · หน้าจอใช้ ../js/campaigns.js
  let campaign = null;
  document.querySelectorAll('[data-page="campaigns"]').forEach((x) => x.addEventListener("click", () => {
    if (!campaign) campaign = AgroLinkCampaigns.admin({ el: document.getElementById("memberCampaigns"), api: AgroLinkAdminAPI, toast,
      people: (i) => { invite = { id: i.invite_id, label: `${i.label} (${i.code})` }; document.querySelector('.admin-nav-item[data-page="member-queue"]').click(); } });
    campaign.load();
  }));
  // หน้ารวมสมาชิกทั้งประเทศหรือรายจังหวัด (backend /admin/member-dashboard) · หน้าจอใช้ ../js/member-dashboard.js
  const region = document.getElementById("mdRegion"); let turn = 0;
  region.innerHTML = [["", "ทั้งประเทศ"], ...(typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : [])].map((p) => `<option value="${escapeHtml(p[0])}">${escapeHtml(p[1])}</option>`).join("");
  const dashboard = () => {
    turn += 1; const mine = turn; const old = document.getElementById("memberDashboard"); const box = old.cloneNode(false); old.replaceWith(box); // เปลี่ยนพื้นที่ระหว่างโหลด: ผลเก่าไม่ทับผลใหม่
    AgroLinkMemberDashboard.mount(box, () => AgroLinkAdminAPI.get(`/admin/member-dashboard${region.value ? `?region=${region.value}` : ""}`), { national: !region.value }).then(() => { if (mine !== turn) box.remove(); });
  };
  region.addEventListener("change", dashboard);
  document.querySelectorAll('[data-page="member-dashboard"]').forEach((x) => x.addEventListener("click", dashboard));
}());
