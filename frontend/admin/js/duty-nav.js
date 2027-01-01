// ซ่อนเมนูที่ผู้ดูแลคนนี้ไม่มีหน้าที่ (backend lib/adminDuty.js เป็นผู้ตรวจจริง ตรงนี้แค่ไม่ให้เมนูรก) · โหลดหลัง js/nav-groups.js
(async function dutyNav() {
  const s = AgroLinkAdminAPI.getSession(); const badge = () => window.AgroLinkDataSecurityBadge && window.AgroLinkDataSecurityBadge();
  if (!s || !s.admin_id) { badge(); return; } // รหัสกลางเดิม = เห็นทุกเมนู
  let me; try { me = await AgroLinkAdminAPI.get("/auth/admin/me"); } catch (e) { return; }
  const has = (...d) => me.duties.includes("owner") || d.some((x) => me.duties.includes(x)); if (has("privacy")) badge();
  if (me.duties.includes("owner")) return;
  const V = "viewer"; const ALL = ["members", "market", "transport", "finance", "field", "privacy", V];
  const PAGE = { overview: ALL, traffic: ALL, support: ["members"], approvals: ["members"], awd: ["field", V], "market-approvals": ["market", V], "national-command": ALL, "national-members": ["members"], "member-dashboard": ALL, "member-queue": ["members"], trainings: ["members"], campaigns: ALL, farmers: ["members", "finance", "field"], orgs: ALL, cooperatives: ALL,
    "gov-officers": ["members"], "provincial-agents": ["members", "finance", V], "productive-alliance": ["members", V], "data-security": ["privacy", "members"], "farmer-plans": ["finance"], "field-survey": ["field"], satellite: ["field"] };
  const GROUP = { plans: ["finance", V], market: ["market", V], transport: ["transport", V], procurement: ["market", V], finance: ["finance", V], field: ["field", V] };
  const EXTRA = { multimodal: ["transport"], "ceo-recruit": ["members"], "ceo-rights": ["members", "finance"], "origin-seller": ["members"], "transport-finance": ["finance", V], "transport-pricing": ["transport", "finance", V], "truck-tiers": ["transport", "finance", V], "procurement-fees": ["finance", V], "market-orders": ["market"], "market-quality": ["market"], "market-tails": ["market"], "market-pilot": ["market"], "market-stalls": ["market"], "market-stores": ["market"], "market-proofs": ["market"], "market-tanks": ["market"], "market-rfqs": ["market"], "market-service": ["market"], "market-stays": ["market"], "market-fuel": ["market"], "market-ai": ["market"] };
  document.querySelectorAll(".admin-nav-item").forEach((b) => { const p = b.dataset.page; const g = b.closest(".admin-nav-group").dataset.group; if (!has(...(EXTRA[p] || PAGE[p] || GROUP[g] || []))) b.dataset.off = "1"; });
  document.querySelectorAll('.who a[href="accounts.html"]').forEach((a) => { if (!has("privacy", "members")) a.style.display = "none"; });
  document.querySelectorAll('.who a[href="coop-lending.html"]').forEach((a) => { if (!has("finance", V)) a.style.display = "none"; }); document.querySelectorAll('.who a[href="dairy-import-quota.html"]').forEach((a) => { if (!has("market", V)) a.style.display = "none"; });
  document.getElementById("adminNavSearch").dispatchEvent(new Event("input"));
}());
