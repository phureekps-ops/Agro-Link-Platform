// Rice Procurement SDS R5 — หน้า "📊 รายงาน & KPI ระบบจัดซื้อ" ของทีมงาน (ใช้ ../js/procurement-reports-ui.js · backend/src/routes/riceReports.js)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, API_BASE, toast)
(function procurementReports() {
  const el = document.getElementById("procReports");
  if (!el || !window.AgroLinkProcReports) return;
  const getBlob = async (p) => {
    const s = AgroLinkAdminAPI.getSession();
    const res = await fetch(`${API_BASE}${p}`, { headers: { Authorization: `Bearer ${s.access_token}` } });
    if (!res.ok) { const err = new Error(`download_failed_${res.status}`); err.body = await res.json().catch(() => ({})); throw err; }
    return res.blob();
  };
  let ui = null;
  document.querySelectorAll('[data-page="procurement-reports"]').forEach((b) => b.addEventListener("click", () => {
    if (!ui) { ui = AgroLinkProcReports.mount(el, { base: "/admin/procurement-reports", get: (p) => AgroLinkAdminAPI.get(p), getBlob, toast, admin: true }); ui.init(); } else ui.refresh();
  }));
}());
