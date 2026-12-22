// คิวติดตามสมาชิกใหม่ของส่วนกลาง (backend /admin/member-queue · grant_national_member_m3.sql) · รายการใช้ ../js/followup-queue.js
(function memberQueue() {
  const el = document.getElementById("memberQueue"); if (!el) return;
  const badge = document.getElementById("memberQueueCount");
  async function count() {
    try { const s = await AgroLinkAdminAPI.get("/admin/member-queue/summary"); const n = s.new + s.due; badge.textContent = n > 999 ? "999+" : n; badge.style.display = n ? "" : "none"; } catch (e) { badge.style.display = "none"; }
  }
  let queue = null;
  document.querySelectorAll('[data-page="member-queue"]').forEach((x) => x.addEventListener("click", () => {
    if (!queue) queue = AgroLinkFollowups.create({ el, api: AgroLinkAdminAPI, base: "/admin/member-queue", hq: true, toast, onCount: count });
    queue.load();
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
    if (!campaign) campaign = AgroLinkCampaigns.admin({ el: document.getElementById("memberCampaigns"), api: AgroLinkAdminAPI });
    campaign.load();
  }));
}());
