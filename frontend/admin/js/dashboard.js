// ============================================================
// การนำทางแบบแถบข้าง (Sidebar) — UI-only, ไม่แตะตรรกะโหลดข้อมูลเดิมเลย
// เหมือนกับ coop/js/dashboard.js ทุกประการ: ทุก section เดิม (รวมทั้งที่
// เพิ่งรวมมาจาก cooperatives.html/government-officers.html/
// satellite-observations.html/featured-listings.html/group-buys.html/
// capital-topup.html) ยังคงถูกโหลดข้อมูลตามปกติตอนเปิดหน้าเหมือนเดิมทั้งหมด
// ปุ่มด้านข้างแค่ show/hide ว่าจะให้ page ไหนแสดงอยู่บนจอเท่านั้น
// ============================================================
const ADMIN_PAGE_BREADCRUMB_TH = {
  overview: "ภาพรวม &amp; สุขภาพระบบ",
  traffic: "ผู้เข้าชมเว็บไซต์",
  approvals: "KYC / KYB / บทบาทธุรกิจ",
  awd: "คาร์บอนเครดิต (AWD)",
  farmers: "เกษตรกรทั้งหมด",
  orgs: "องค์กรทั้งหมด",
  "credit-model": "โมเดลคะแนนเครดิต",
  cooperatives: "จัดการสหกรณ์",
  "gov-officers": "เจ้าหน้าที่ภาครัฐ",
  "productive-alliance": "พันธมิตรเพื่อการผลิต",
  "field-survey": "แบบสำรวจภาคสนาม (RAP-T)",
  satellite: "ข้อมูลดาวเทียม",
  "plot-ai": "AI วิเคราะห์แปลง",
  "dairy-directory": "ทะเบียนตลาดน้ำนม",
  "ldd-soil": "ข้อมูลดิน กพด. (ปุ๋ยสั่งตัด)",
  agrimap: "น้ำ/ความเสี่ยงภูมิอากาศ (Agri-Map)",
  "featured-listings": "รายการแนะนำ",
  "market-approvals": "อนุมัติเปิดตลาดประมูล",
  "market-setup": "หมวดสินค้าและเปิดตลาด",
  "market-orders": "คำสั่งซื้อตลาดหลายหมวด",
  "market-fees": "ค่าธรรมเนียมตลาดหลายหมวด",
  "market-quality": "คุณภาพและเรียกคืนสินค้า",
  "market-tails": "เปิดท้ายตู้",
  "market-stalls": "หน้าร้านและ QR ของแผง",
  "market-proofs": "ตรารับรองและตลาดสุขภาพ",
  "market-stores": "ร้านสมาชิกและห้องเย็น",
  "market-pilot": "นำร่องรายการซื้อ",
  family: "ครัวเรือนและดูแลคนที่บ้าน",
  "ceo-recruit": "คัดเลือก CEO จังหวัด",
  "ceo-rights": "ขอบเขต CEO ตามหมวดและฝั่ง",
  "origin-seller": "เป้าและการชวนผู้ขายต้นทาง",
  "market-tanks": "ส่งประจำและถัง",
  "market-rfqs": "ขอราคาและรวมซื้อ",
  "market-service": "เคลมและเลขเครื่อง",
  "market-stays": "ที่พัก รถเช่า และการจอง",
  "market-fuel": "เอกสารและชนิดเชื้อเพลิง",
  "market-ai": "ผู้ช่วย AI ของผู้ขาย",
  "group-buys": "รวมออเดอร์ประมูลร่วม",
  "product-specs": "คลังสเปกกลาง",
  "rice-trade": "ระบบรวบรวมข้าว (หยง / ล็อต)",
  "rice-control": "Control Tower (ข้าว · อาหารสัตว์ · ปุ๋ย)",
  commodities: "สินค้า · ความต้องการ · เอกสาร · ราคา",
  "seller-fees": "ค่าธรรมเนียมการขาย",
  "transport-overview": "งานขนส่งทุกระบบ & ตรวจรถ",
  "truck-queues": "คิวรถ",
  "queue-program": "ผลโครงการมหาชัย",
  hubs: "ศูนย์รับส่งสินค้าและรวมเที่ยว",
  "transport-finance": "การเงินขนส่ง & รายงาน",
  "partner-api": "คู่ค้าเชื่อมระบบ (API)",
  borders: "ด่านและงานข้ามแดน",
  "equipment-returns": "คืนตู้และหาง",
  multimodal: "ขนส่งหลายรูปแบบ",
  "transport-routes": "เส้นทางประจำ",
  "dispatch-center": "ศูนย์ควบคุมการจ่ายงานขนส่ง",
  "truck-tiers": "รถประจำ &amp; รถทั่วไป",
  "on-demand": "รถรายบุคคล &amp; งานในพื้นที่",
  "transport-pricing": "ราคาค่าขนส่ง & ค่าธรรมเนียมขนส่ง",
  "national-members": "สมาชิกทั้งประเทศ",
  "national-command": "ศูนย์บัญชาการสมาชิก", "data-security": "ความปลอดภัยข้อมูลสมาชิก",
  "member-dashboard": "สมาชิกและธุรกรรม",
  "member-queue": "ติดตามสมาชิกใหม่",
  trainings: "อบรมสมาชิก",
  campaigns: "ลิงก์แนะนำและแคมเปญ",
  "provincial-agents": "CEO จังหวัด",
  insurance: "บริษัทประกันภัย",
  "quality-disputes": "ข้อพิพาท & เคลม",
  "capital-topup": "เติมทุนหมุนเวียนสหกรณ์",
  "coop-plans": "แพ็กเกจสหกรณ์",
  "farmer-plans": "แพ็กเกจเกษตรกร",
  "supplier-plans": "แพ็กเกจผู้จำหน่ายสินค้า",
  "procurement-fees": "ค่าธรรมเนียมระบบจัดซื้อ",
  "procurement-desk": "เจ้าหน้าที่จัดซื้อ",
  "procurement-reports": "รายงานระบบจัดซื้อ",
  "procurement-demo": "ธุรกรรมตัวอย่าง (DEMO)",
  support: "ข้อความสนับสนุน",
};

function showAdminPage(pageKey) {
  document.querySelectorAll("[data-page-content]").forEach((el) => {
    el.style.display = el.dataset.pageContent === pageKey ? "" : "none";
  });
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.page === pageKey);
  });
  const crumb = document.getElementById("adminBreadcrumbCurrent");
  if (crumb) crumb.innerHTML = ADMIN_PAGE_BREADCRUMB_TH[pageKey] || pageKey;
  const mainEl = document.querySelector(".admin-main");
  if (mainEl) mainEl.scrollTop = 0;
  window.scrollTo(0, 0);
}

document.querySelectorAll("[data-page]").forEach((btn) => {
  btn.addEventListener("click", () => showAdminPage(btn.dataset.page));
});

// ============================================================
// ยูทิลิตีที่ใช้ร่วมกันทุกหน้า (เดิมแต่ละไฟล์ประกาศซ้ำกันเองตอนยังแยกเป็น
// คนละหน้า — ตอนนี้รวมเป็นไฟล์เดียวจึงเหลือไว้ชุดเดียว)
// ============================================================
const session = AgroLinkAdminAPI.requireSessionOrRedirect();
// ผู้ดูแลรายบุคคล (grant_auth_login.sql): แสดงชื่อคนที่เข้าอยู่ · session รหัสกลางแบบเดิมไม่มีชื่อ
if (session && session.display_name && document.getElementById("adminWho")) {
  document.getElementById("adminWho").textContent = session.display_name;
}

const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3200);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function thaiDate(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  return d.toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" });
}

// เดิมอยู่ใน featured-listings.js/group-buys.js (รูปแบบเดียวกันทุกไฟล์) —
// เก็บไว้ชุดเดียวเช่นกัน capital-topup.js เดิมมี thaiDate ของตัวเองที่จริงๆ
// format เหมือน thaiDateTime นี้ทุกประการ (มีชั่วโมง:นาทีด้วย) จึงรวมมาใช้
// ตัวนี้แทนแล้วไม่ประกาศซ้ำ
function thaiDateTime(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("th-TH", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// เดิมอยู่ใน capital-topup.js เท่านั้น ไม่ชนกับไฟล์อื่น
function thb(n) {
  return Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2 });
}

// ใช้โดยแบบสำรวจภาคสนาม (P0, RAP-T) สำหรับแนบรูปถ่ายผ่าน POST /storage/upload
// — รูปแบบเดียวกับ coop/js/dashboard.js (อัปโหลดเอกสารจดทะเบียนสหกรณ์)
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result); // data: URL — ตรงกับ lib/storage.js's decodeBase64Payload
    reader.onerror = () => reject(reader.error || new Error("read_failed"));
    reader.readAsDataURL(file);
  });
}

const FARMER_STATUS_LABEL = {
  pending_kyc: "รอตรวจสอบ KYC", active: "ใช้งานได้", suspended: "ถูกระงับ", closed: "ปิดบัญชี/ถูกปฏิเสธ",
};
const KYB_STATUS_LABEL = { Pending: "รอตรวจสอบ", Verified: "ผ่านการตรวจสอบแล้ว", Rejected: "ถูกปฏิเสธ" };
// Kept covering the four legacy machine-type values (TractorService/
// DroneService/HarvesterService/TruckService) even though 2026-08-17
// onward every new request/self-registration uses 'MachineryService'
// instead (see organization.js's ORG_REQUESTABLE_ROLE_TYPES comment) — this
// map labels whatever org_type/role_type Platform Ops is looking at in the
// KYB/role queues below, including pre-consolidation rows that were never
// migrated.
const ORG_TYPE_LABEL = {
  Cooperative: "สหกรณ์", Mill: "โรงสี", Bank: "ธนาคาร", InputSupplier: "ผู้จำหน่ายสินค้า/ปัจจัยการผลิต",
  RiceBroker: "หยง/นายหน้าข้าวสาร", RiceCollector: "ลานรับซื้อพืชผล (สิทธิ์ขาย)", FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์", QualityInspector: "ผู้ตรวจคุณภาพภายนอก",
  SeafoodSupplier: "ผู้จำหน่ายอาหารทะเล/สัตว์น้ำ", MeatSupplier: "ผู้จำหน่ายเนื้อสัตว์ (ไก่/หมู)", ProduceSupplier: "ผู้จำหน่ายผักผลไม้", InsuranceCompany: "บริษัทประกันภัย", BookingProvider: "ผู้ให้บริการที่พักและรถเช่า", Lender: "ผู้ปล่อยกู้", Logistics: "โลจิสติกส์", Buyer: "ลานรับซื้อพืชผล / ผู้ซื้อ / ผู้ส่งออก", VillageFund: "กองทุนหมู่บ้าน",
  MachineryService: "ผู้ให้บริการเครื่องจักรกล (รถไถ/โดรน/รถเกี่ยว/รถบรรทุก)",
  TractorService: "บริการรถไถ", DroneService: "บริการโดรน/ฉีดพ่นสารเคมี", HarvesterService: "บริการรถเกี่ยวข้าว",
  TruckService: "บริการรถบรรทุก", DryingYardService: "บริการลานตากข้าว/โกดังและไซโล",
  MarketVenue: "ตลาดค้าส่ง/ผู้ให้บริการพื้นที่ขายสินค้าเกษตร", FertilizerMixingService: "ผู้ให้บริการผสมปุ๋ยสั่งตัด",
  BiomassProducer: "ผู้ผลิตสินค้าจากชีวมวล",
  FarmerAidFund: "กองทุนสงเคราะห์เกษตรกร", AgriCommunityEnterprise: "วิสาหกิจชุมชนด้านการเกษตร",
  SavingsCooperative: "สหกรณ์ออมทรัพย์",
  CreditUnion: "สหกรณ์เครดิตยูเนี่ยน",
  ProvincialAgent: "CEO จังหวัด AgroLink",
};

// Farmer statuses reuse the same generic badge palette as everywhere else:
// active -> green, pending_kyc/suspended -> gold (needs attention),
// closed -> red. KYB statuses map the same way (Verified/Pending/Rejected).
function farmerStatusBadge(status) {
  const cssClass = { pending_kyc: "status-pending", active: "status-active", suspended: "status-pending", closed: "status-declined" }[status] || `status-${status}`;
  return `<span class="badge ${cssClass}">${escapeHtml(FARMER_STATUS_LABEL[status] || status)}</span>`;
}
function kybStatusBadge(status) {
  const cssClass = { Pending: "status-pending", Verified: "status-active", Rejected: "status-declined" }[status] || `status-${status}`;
  return `<span class="badge ${cssClass}">${escapeHtml(KYB_STATUS_LABEL[status] || status)}</span>`;
}

// ---------- ภาพรวม + สุขภาพระบบ ----------
async function loadSummaryAndHealth() {
  const summaryEl = document.getElementById("summarySection");
  const healthEl = document.getElementById("healthSection");
  try {
    const d = await AgroLinkAdminAPI.get("/admin/dashboard");
    summaryEl.innerHTML = `
      <div class="stat-card"><div class="label">เกษตรกรรอ KYC</div><div class="value">${d.pending_kyc_count}</div></div>
      <div class="stat-card"><div class="label">องค์กรรอ KYB</div><div class="value">${d.pending_kyb_count}</div></div>
      <div class="stat-card"><div class="label">เกษตรกรใช้งานได้</div><div class="value">${d.farmers_by_status.active}</div></div>
      <div class="stat-card"><div class="label">เกษตรกรถูกระงับ/ปิดบัญชี</div><div class="value">${d.farmers_by_status.suspended + d.farmers_by_status.closed}</div></div>
      <div class="stat-card"><div class="label">องค์กรผ่านการตรวจสอบแล้ว</div><div class="value">${d.organizations_by_kyb_status.Verified}</div></div>
    `;

    const h = d.system_health;
    const balancedBadge = h.ledger_balanced
      ? `<span class="badge status-active">สมดุล</span>` : `<span class="badge status-declined">ไม่สมดุล!</span>`;
    const readyBadge = h.go_live_ready
      ? `<span class="badge status-active">พร้อม</span>` : `<span class="badge status-pending">ยังไม่พร้อม</span>`;
    healthEl.innerHTML = `
      <div class="stat-card"><div class="label">งบบัญชีคงเหลือ (Ledger)</div><div class="value" style="font-size:16px;">${balancedBadge}</div><div class="sub">เดบิตรวม ${Number(h.integrity.total_debit).toLocaleString("th-TH", {minimumFractionDigits:2})} = เครดิตรวม ${Number(h.integrity.total_credit).toLocaleString("th-TH", {minimumFractionDigits:2})}</div></div>
      <div class="stat-card"><div class="label">ความพร้อม Go-Live</div><div class="value" style="font-size:16px;">${readyBadge}</div><div class="sub">${h.go_live_readiness.passed_items}/${h.go_live_readiness.total_items} รายการผ่าน</div></div>
      <div class="stat-card"><div class="label">การแจ้งเตือนที่ยังทำงานอยู่</div><div class="value">${h.active_alerts_count}</div></div>
      <div class="stat-card"><div class="label">เกษตรกร / องค์กรในระบบ</div><div class="value" style="font-size:16px;">${h.integrity.farmer_count} / ${h.integrity.organization_count}</div></div>
    `;

    await loadAlertsIfAny(h.active_alerts_count);
  } catch (err) {
    summaryEl.innerHTML = `<div class="empty-state">โหลดข้อมูลภาพรวมไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    healthEl.innerHTML = "";
  }
}

async function loadAlertsIfAny(count) {
  const el = document.getElementById("alertsSection");
  if (!count) {
    el.innerHTML = "";
    return;
  }
  try {
    const health = await AgroLinkAdminAPI.get("/admin/system-health");
    el.innerHTML = health.active_alerts.map((a) => `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(a.metric_name || a.source || "แจ้งเตือน")}</span><span class="badge sev-${a.severity}">${escapeHtml(a.severity)}</span></div>
        <div class="detail-line">${escapeHtml(a.message || "-")}</div>
        <div class="detail-line muted">เกิดเมื่อ ${thaiDate(a.fired_at)}${a.observed_value !== null && a.observed_value !== undefined ? " · ค่าที่พบ: " + a.observed_value : ""}</div>
      </div>
    `).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายการแจ้งเตือนไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- ผู้เข้าชมเว็บไซต์ (GET /admin/traffic-summary) ----------
// ตัวเลขมาจาก traffic.page_view (ดู backend/db/grant_web_traffic.sql และ
// frontend/js/track.js) -- นับเฉพาะหน้าเว็บไซต์สาธารณะที่ฝัง track.js ไว้
// (รวมพอร์ทัลแอดมินหน้านี้เองด้วย) ไม่ใช่พอร์ทัลที่ต้องเข้าสู่ระบบอื่น ๆ
function trafficStatCard(label, stats) {
  return `
    <div class="stat-card">
      <div class="label">${escapeHtml(label)}</div>
      <div class="value">${Number(stats.pageviews).toLocaleString("th-TH")}</div>
      <div class="sub">ผู้เข้าชมไม่ซ้ำโดยประมาณ ${Number(stats.unique_visitors).toLocaleString("th-TH")} คน</div>
    </div>`;
}

async function loadTraffic() {
  const summaryEl = document.getElementById("trafficSummarySection");
  const topPagesEl = document.getElementById("trafficTopPagesSection");
  const dailyEl = document.getElementById("trafficDailySection");
  try {
    const d = await AgroLinkAdminAPI.get("/admin/traffic-summary");
    summaryEl.innerHTML = [
      trafficStatCard("วันนี้", d.totals.today),
      trafficStatCard("7 วันล่าสุด", d.totals.last_7_days),
      trafficStatCard("30 วันล่าสุด", d.totals.last_30_days),
      trafficStatCard("ทั้งหมด (ตั้งแต่เริ่มเก็บข้อมูล)", d.totals.all_time),
    ].join("");

    topPagesEl.innerHTML = d.top_pages_30d.length
      ? d.top_pages_30d.map((p, i) => `
        <div class="item-card">
          <div class="row"><span class="title">${i + 1}. ${escapeHtml(p.path)}</span></div>
          <div class="detail-line">เข้าชม ${Number(p.pageviews).toLocaleString("th-TH")} ครั้ง (30 วันล่าสุด)</div>
        </div>
      `).join("")
      : `<div class="empty-state">ยังไม่มีข้อมูลการเข้าชมในช่วง 30 วันล่าสุด</div>`;

    dailyEl.innerHTML = d.daily_30d.length
      ? d.daily_30d.map((r) => `
        <div class="item-card">
          <div class="row"><span class="title">${thaiDate(r.view_date)}</span></div>
          <div class="detail-line">เข้าชม ${Number(r.pageviews).toLocaleString("th-TH")} ครั้ง · ผู้เข้าชมไม่ซ้ำโดยประมาณ ${Number(r.unique_visitors).toLocaleString("th-TH")} คน</div>
        </div>
      `).join("")
      : `<div class="empty-state">ยังไม่มีข้อมูลรายวัน</div>`;
  } catch (err) {
    summaryEl.innerHTML = `<div class="empty-state">โหลดข้อมูลผู้เข้าชมเว็บไซต์ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    topPagesEl.innerHTML = "";
    dailyEl.innerHTML = "";
  }
}

// ---------- แปลงรหัสจังหวัด/อำเภอของเกษตรกรเป็นชื่อเต็ม ----------
// identity.farmer.region_code/district_code are plain ISO 3166-2:TH-style
// codes with no lookup table in the database (see grant_farmer_district.sql
// — validated only client-side, same convention everywhere else in this
// codebase). TH_PROVINCES/TH_DISTRICTS (frontend/js/provinces.js,
// districts.js) are the only place the human-readable names live, so
// resolve through them here for display instead of showing the raw code.
// Falls back to the raw code if it isn't found in either list, and to "-"
// when nothing is on file at all.
function farmerAreaLabel(f) {
  if (!f.region_code) return "-";
  const province = TH_PROVINCES.find(([code]) => code === f.region_code);
  const provinceName = province ? province[1] : f.region_code;
  if (!f.district_code) return provinceName;
  const district = TH_DISTRICTS.find(([code]) => code === f.district_code);
  const districtName = district ? district[1] : f.district_code;
  return `${districtName}, ${provinceName}`;
}

// ---------- คิว KYC เกษตรกร ----------
function kycCard(f) {
  return `
    <div class="item-card" data-farmer-id="${f.farmer_id}">
      <div class="row"><span class="title">${escapeHtml(f.full_name)}</span>${farmerStatusBadge(f.status)}</div>
      <div class="detail-line">โทร ${escapeHtml(f.phone || "-")} · พื้นที่ ${escapeHtml(farmerAreaLabel(f))}</div>
      <div class="detail-line muted">คะแนนความน่าเชื่อถือ: ${f.trust_score !== null && f.trust_score !== undefined ? f.trust_score : "-"} · สมัครเมื่อ ${thaiDate(f.created_at)}</div>
      <div class="action-row">
        <input type="text" class="reason-input" placeholder="เหตุผล (ถ้าปฏิเสธ)" />
      </div>
      <div class="action-row">
        <button type="button" class="btn btn-approve btn-sm approve-kyc-btn">อนุมัติ KYC</button>
        <button type="button" class="btn btn-decline btn-sm reject-kyc-btn">ปฏิเสธ</button>
      </div>
    </div>
  `;
}

async function loadKycQueue() {
  const el = document.getElementById("kycQueueSection");
  try {
    const farmers = await AgroLinkAdminAPI.get("/admin/farmers?status=pending_kyc");
    if (farmers.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีคำขอ KYC ที่รออนุมัติในขณะนี้</div>`;
      return;
    }
    el.innerHTML = farmers.map(kycCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำขอ KYC ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("kycQueueSection").addEventListener("click", async (e) => {
  const card = e.target.closest(".item-card");
  if (!card) return;
  const farmerId = card.dataset.farmerId;
  const reason = card.querySelector(".reason-input") ? card.querySelector(".reason-input").value.trim() : "";

  if (e.target.classList.contains("approve-kyc-btn") || e.target.classList.contains("reject-kyc-btn")) {
    const approve = e.target.classList.contains("approve-kyc-btn");
    e.target.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/farmers/${farmerId}/status`, {
        status: approve ? "active" : "closed",
        reason: reason || undefined,
      });
      toast(approve ? "อนุมัติ KYC เรียบร้อยแล้ว" : "ปฏิเสธ KYC เรียบร้อยแล้ว");
      await refreshAll();
    } catch (err) {
      toast("ดำเนินการไม่สำเร็จ: " + (err.body && err.body.detail ? err.body.detail : err.message), true);
      e.target.disabled = false;
    }
  }
});

// ---------- คิว KYB องค์กร ----------
// สหกรณ์การเกษตรที่สมัครเอง: เลขทะเบียน/จังหวัด/สมาชิกที่แจ้ง + ผลจับคู่กับทะเบียนสหกรณ์ล่วงหน้า
function coopKybLines(c) {
  const m = c.directory_match;
  const DIR_STATUS = { active: "ดำเนินการอยู่", dissolving: "อยู่ระหว่างชำระบัญชี", dissolved: "เลิกแล้ว" };
  const match = !c.cooperative_registration_no ? '<span style="color:#b42318;">ไม่ได้แจ้งเลขทะเบียน</span>'
    : !m ? '<span style="color:#b54708;">⚠️ ไม่พบเลขทะเบียนนี้ในทะเบียนสหกรณ์ล่วงหน้า — ตรวจเอกสารก่อนอนุมัติ</span>'
      : m.linked_org_id ? `<span style="color:#b42318;">⚠️ ตรงกับ "${escapeHtml(m.coop_name)}" ซึ่งผูกกับบัญชีอื่นแล้ว — ระวังสมัครซ้ำ/สวมรอย</span>`
        : `<span style="color:${m.status === "active" ? "#1f7a3a" : "#b42318"};">✓ ตรงกับทะเบียน: ${escapeHtml(m.coop_name)} (${escapeHtml(DIR_STATUS[m.status] || m.status)})</span>`;
  return `<div class="detail-line">เลขทะเบียนสหกรณ์: <strong>${escapeHtml(c.cooperative_registration_no || "-")}</strong> · จ.${escapeHtml(c.province_name_th || "-")}${c.member_count_reported != null ? ` · สมาชิก ${Number(c.member_count_reported).toLocaleString("th-TH")} คน` : ""}</div>
      <div class="detail-line">${match}</div>`;
}
function kybCard(o) {
  return `
    <div class="item-card" data-org-id="${o.org_id}">
      <div class="row"><span class="title">${escapeHtml(o.org_name)}</span>${kybStatusBadge(o.kyb_status)}</div>
      <div class="detail-line">ประเภท: ${escapeHtml(ORG_TYPE_LABEL[o.org_type] || o.org_type)}</div>
      ${o.coop ? coopKybLines(o.coop) : ""}
      <div class="detail-line muted">สมัครเมื่อ ${thaiDate(o.created_at)}</div>
      <div class="action-row">
        <input type="text" class="reason-input" placeholder="เหตุผล (ถ้าปฏิเสธ)" />
      </div>
      <div class="action-row">
        <button type="button" class="btn btn-approve btn-sm approve-kyb-btn">อนุมัติ KYB</button>
        <button type="button" class="btn btn-decline btn-sm reject-kyb-btn">ปฏิเสธ</button>
      </div>
    </div>
  `;
}

async function loadKybQueue() {
  const el = document.getElementById("kybQueueSection");
  try {
    const orgs = await AgroLinkAdminAPI.get("/admin/organizations?kyb_status=Pending");
    if (orgs.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีคำขอ KYB ที่รออนุมัติในขณะนี้</div>`;
      return;
    }
    el.innerHTML = orgs.map(kybCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำขอ KYB ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("kybQueueSection").addEventListener("click", async (e) => {
  const card = e.target.closest(".item-card");
  if (!card) return;
  const orgId = card.dataset.orgId;
  const reason = card.querySelector(".reason-input") ? card.querySelector(".reason-input").value.trim() : "";

  if (e.target.classList.contains("approve-kyb-btn") || e.target.classList.contains("reject-kyb-btn")) {
    const approve = e.target.classList.contains("approve-kyb-btn");
    e.target.disabled = true;
    try {
      const result = await AgroLinkAdminAPI.post(`/admin/organizations/${orgId}/kyb-status`, {
        kyb_status: approve ? "Verified" : "Rejected",
        reason: reason || undefined,
      });
      toast(approve
        ? "อนุมัติ KYB เรียบร้อยแล้ว" + (result.vendor_activated ? " (เปิดใช้งานบัญชีธุรกิจแล้ว)" : "")
        : "ปฏิเสธ KYB เรียบร้อยแล้ว");
      await refreshAll();
    } catch (err) {
      toast("ดำเนินการไม่สำเร็จ: " + (err.body && err.body.detail ? err.body.detail : err.message), true);
      e.target.disabled = false;
    }
  }
});

// ---------- คิวคำขอเพิ่มบทบาทธุรกิจ ----------
/**
 * GET /admin/role-requests?status=Pending returns EVERY organization_role
 * row with that status — including a brand-new org's PRIMARY role, which
 * is already covered by the KYB queue above (kept in sync automatically,
 * see admin.js). Filtering those out here (role_type === primary_org_type)
 * keeps this queue showing only genuinely separate, later-requested roles
 * — see the doc comment on GET /admin/role-requests in src/routes/admin.js.
 */
function roleRequestCard(r) {
  return `
    <div class="item-card" data-org-id="${r.org_id}" data-role-type="${escapeHtml(r.role_type)}">
      <div class="row"><span class="title">${escapeHtml(r.org_name)} — ${escapeHtml(ORG_TYPE_LABEL[r.role_type] || r.role_type)}</span>${kybStatusBadge(r.status)}</div>
      <div class="detail-line">บทบาทหลักเดิม: ${escapeHtml(ORG_TYPE_LABEL[r.primary_org_type] || r.primary_org_type)}</div>
      <div class="detail-line muted">ขอเพิ่มเมื่อ ${thaiDate(r.requested_at)}</div>
      <div class="action-row">
        <input type="text" class="reason-input" placeholder="เหตุผล (ถ้าปฏิเสธ)" />
      </div>
      <div class="action-row">
        <button type="button" class="btn btn-approve btn-sm approve-role-btn">อนุมัติบทบาท</button>
        <button type="button" class="btn btn-decline btn-sm reject-role-btn">ปฏิเสธ</button>
      </div>
    </div>
  `;
}

async function loadRoleRequestQueue() {
  const el = document.getElementById("roleRequestQueueSection");
  try {
    const requests = await AgroLinkAdminAPI.get("/admin/role-requests?status=Pending");
    const secondaryOnly = requests.filter((r) => r.role_type !== r.primary_org_type);
    if (secondaryOnly.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีคำขอเพิ่มบทบาทธุรกิจที่รออนุมัติในขณะนี้</div>`;
      return;
    }
    el.innerHTML = secondaryOnly.map(roleRequestCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำขอเพิ่มบทบาทธุรกิจไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("roleRequestQueueSection").addEventListener("click", async (e) => {
  const card = e.target.closest(".item-card");
  if (!card) return;
  const orgId = card.dataset.orgId;
  const roleType = card.dataset.roleType;
  const reason = card.querySelector(".reason-input") ? card.querySelector(".reason-input").value.trim() : "";

  if (e.target.classList.contains("approve-role-btn") || e.target.classList.contains("reject-role-btn")) {
    const approve = e.target.classList.contains("approve-role-btn");
    e.target.disabled = true;
    try {
      const result = await AgroLinkAdminAPI.post(`/admin/organizations/${orgId}/roles/${roleType}/status`, {
        status: approve ? "Verified" : "Rejected",
        reason: reason || undefined,
      });
      toast(approve
        ? "อนุมัติบทบาทเรียบร้อยแล้ว" + (result.vendor_activated ? " (เปิดใช้งานบัญชีธุรกิจแล้ว)" : "")
        : "ปฏิเสธคำขอบทบาทเรียบร้อยแล้ว");
      await refreshAll();
    } catch (err) {
      toast("ดำเนินการไม่สำเร็จ: " + (err.body && err.body.detail ? err.body.detail : err.message), true);
      e.target.disabled = false;
    }
  }
});

// ---------- คิวตรวจสอบคาร์บอนเครดิต AWD ----------
function awdCard(a) {
  return `
    <div class="item-card" data-assessment-id="${a.assessment_id}">
      <div class="row"><span class="title">${escapeHtml(a.farmer_name)} — ${escapeHtml(a.commodity_name_th)}</span>
        <span class="badge ${a.is_eligible ? "status-active" : "status-pending"}">${a.is_eligible ? "เข้าเกณฑ์" : "ยังไม่เข้าเกณฑ์"}</span></span>
      </div>
      <div class="detail-line">พื้นที่ ${escapeHtml(a.area_rai)} ไร่ · รอบแห้งที่ผ่านเกณฑ์ ${a.qualifying_dry_events}/${a.min_dry_events_required} รอบ (รวม ${a.total_dry_days} วัน)</div>
      <div class="detail-line muted">ประเมินเครดิต: ${a.estimated_credit_tco2e} tCO2e · ส่งตรวจเมื่อ ${thaiDate(a.submitted_at)} · อ้างอิง ${escapeHtml(a.methodology_ref)}</div>
      <div class="action-row">
        <input type="text" class="reason-input" placeholder="เหตุผล (บังคับกรอกถ้าปฏิเสธ)" />
      </div>
      <div class="action-row">
        <a class="btn btn-ghost btn-sm" href="carbon-assessment-detail.html?id=${a.assessment_id}" target="_blank" rel="noopener">ดูข้อมูลระดับน้ำ/ดาวเทียม</a>
        <button type="button" class="btn btn-approve btn-sm approve-awd-btn">รับรอง</button>
        <button type="button" class="btn btn-decline btn-sm reject-awd-btn">ปฏิเสธ</button>
      </div>
    </div>
  `;
}

async function loadAwdQueue() {
  const el = document.getElementById("awdQueueSection");
  try {
    const assessments = await AgroLinkAdminAPI.get("/admin/carbon/assessments?status=pending_review");
    if (assessments.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีข้อมูล AWD ที่รอตรวจสอบในขณะนี้</div>`;
      return;
    }
    el.innerHTML = assessments.map(awdCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคิวตรวจสอบ AWD ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("awdQueueSection").addEventListener("click", async (e) => {
  const card = e.target.closest(".item-card");
  if (!card) return;
  const assessmentId = card.dataset.assessmentId;
  const reason = card.querySelector(".reason-input") ? card.querySelector(".reason-input").value.trim() : "";

  if (e.target.classList.contains("approve-awd-btn")) {
    e.target.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/carbon/assessments/${assessmentId}/verify`, { review_note: reason || undefined });
      toast("รับรองข้อมูล AWD เรียบร้อยแล้ว");
      await loadAwdQueue();
    } catch (err) {
      toast("ดำเนินการไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
      e.target.disabled = false;
    }
  } else if (e.target.classList.contains("reject-awd-btn")) {
    if (!reason) {
      toast("กรุณากรอกเหตุผลก่อนปฏิเสธ", true);
      return;
    }
    e.target.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/carbon/assessments/${assessmentId}/reject`, { review_note: reason });
      toast("ปฏิเสธข้อมูล AWD เรียบร้อยแล้ว");
      await loadAwdQueue();
    } catch (err) {
      toast("ดำเนินการไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
      e.target.disabled = false;
    }
  }
});

// ---------- เกณฑ์การประเมิน AWD ----------
async function loadAwdConfig() {
  const el = document.getElementById("awdConfigCurrent");
  try {
    const versions = await AgroLinkAdminAPI.get("/admin/carbon/config");
    const active = versions.find((v) => v.is_active) || versions[0];
    if (!active) {
      el.textContent = "ยังไม่มีเกณฑ์การประเมิน";
      return;
    }
    el.innerHTML = `ปัจจุบันใช้: <strong>${active.emission_factor_tco2e_per_rai}</strong> tCO2e/ไร่ · ขั้นต่ำ <strong>${active.min_dry_events_required}</strong> รอบ ·
      รอบละอย่างน้อย <strong>${active.min_dry_period_days}</strong> วัน · ลึกอย่างน้อย <strong>${active.min_water_level_drop_cm}</strong> ซม.
      (${escapeHtml(active.methodology_ref)}, ใช้ตั้งแต่ ${thaiDate(active.effective_from)}) · มีทั้งหมด ${versions.length} เวอร์ชันในประวัติ`;
    document.getElementById("awdEmissionFactor").value = active.emission_factor_tco2e_per_rai;
    document.getElementById("awdMinDryEvents").value = active.min_dry_events_required;
    document.getElementById("awdMinDryDays").value = active.min_dry_period_days;
    document.getElementById("awdMinDropCm").value = active.min_water_level_drop_cm;
  } catch (err) {
    el.innerHTML = `<span style="color:var(--red-600,#c62828)">โหลดเกณฑ์การประเมินไม่สำเร็จ: ${escapeHtml(err.message)}</span>`;
  }
}

document.getElementById("awdConfigSaveBtn").addEventListener("click", async () => {
  const btn = document.getElementById("awdConfigSaveBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post("/admin/carbon/config", {
      emission_factor_tco2e_per_rai: Number(document.getElementById("awdEmissionFactor").value),
      min_dry_events_required: Number(document.getElementById("awdMinDryEvents").value),
      min_dry_period_days: Number(document.getElementById("awdMinDryDays").value),
      min_water_level_drop_cm: Number(document.getElementById("awdMinDropCm").value),
      note: document.getElementById("awdConfigNote").value.trim() || undefined,
    });
    toast("บันทึกเกณฑ์การประเมินใหม่แล้ว — มีผลกับการคำนวณครั้งถัดไปเท่านั้น ไม่กระทบข้อมูลเก่า");
    document.getElementById("awdConfigNote").value = "";
    await loadAwdConfig();
  } catch (err) {
    toast("บันทึกไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- ตลาดคาร์บอนเครดิต — จับคู่ผู้ซื้อ/ผู้ขาย (Phase 3, see
// backend/db/grant_carbon_module_marketplace.sql) ----------
let carbonMarketplaceListings = [];
let carbonMarketplaceOrders = [];
let carbonSelectedListingId = null;
let carbonSelectedOrderId = null;

function carbonListingCard(l) {
  const isSelected = l.listing_id === carbonSelectedListingId;
  return `
    <div class="item-card" data-listing-id="${escapeHtml(l.listing_id)}" style="${isSelected ? "box-shadow:0 0 0 2px var(--green-700,#2e7d32) inset;" : ""}">
      <div class="row"><span class="title">${escapeHtml(l.project_name)} — ${escapeHtml(l.org_name)} (${escapeHtml(ORG_TYPE_LABEL[l.org_type] || l.org_type)})</span></div>
      <div class="detail-line">${l.listed_credit_tco2e} tCO2e @ ${l.asking_price_per_tco2e} บาท/tCO2e</div>
      <div class="detail-line muted">${l.note ? escapeHtml(l.note) + " · " : ""}ลงเมื่อ ${thaiDate(l.created_at)} · Listing ID: ${escapeHtml(l.listing_id)}</div>
      <button type="button" class="btn btn-sm btn-approve select-listing-btn" data-listing-id="${escapeHtml(l.listing_id)}">${isSelected ? "✓ เลือกแล้ว" : "เลือกรายการนี้"}</button>
    </div>
  `;
}

function carbonOrderCard(o) {
  const isSelected = o.order_id === carbonSelectedOrderId;
  return `
    <div class="item-card" data-order-id="${escapeHtml(o.order_id)}" style="${isSelected ? "box-shadow:0 0 0 2px var(--green-700,#2e7d32) inset;" : ""}">
      <div class="row"><span class="title">${escapeHtml(o.buyer_org_name)}</span></div>
      <div class="detail-line">ต้องการซื้อ ${o.requested_credit_tco2e} tCO2e @ ${o.offered_price_per_tco2e} บาท/tCO2e</div>
      <div class="detail-line muted">${o.note ? escapeHtml(o.note) + " · " : ""}สร้างเมื่อ ${thaiDate(o.created_at)} · Order ID: ${escapeHtml(o.order_id)}</div>
      <button type="button" class="btn btn-sm btn-approve select-order-btn" data-order-id="${escapeHtml(o.order_id)}">${isSelected ? "✓ เลือกแล้ว" : "เลือกรายการนี้"}</button>
    </div>
  `;
}

async function loadCarbonMarketplaceListings() {
  const el = document.getElementById("carbonMarketplaceListingsSection");
  try {
    const data = await AgroLinkAdminAPI.get("/admin/carbon/marketplace/listings");
    carbonMarketplaceListings = data.listings || [];
    if (carbonMarketplaceListings.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีประกาศขายที่เปิดอยู่ในขณะนี้</div>`;
      return;
    }
    el.innerHTML = carbonMarketplaceListings.map(carbonListingCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดประกาศขายไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadCarbonMarketplaceOrders() {
  const el = document.getElementById("carbonMarketplaceOrdersSection");
  try {
    const data = await AgroLinkAdminAPI.get("/admin/carbon/marketplace/orders");
    carbonMarketplaceOrders = data.orders || [];
    if (carbonMarketplaceOrders.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีคำสั่งซื้อที่รอจับคู่ในขณะนี้</div>`;
      return;
    }
    el.innerHTML = carbonMarketplaceOrders.map(carbonOrderCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำสั่งซื้อไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function updateCarbonMatchSelectionSummary() {
  const listing = carbonMarketplaceListings.find((l) => l.listing_id === carbonSelectedListingId);
  const order = carbonMarketplaceOrders.find((o) => o.order_id === carbonSelectedOrderId);
  document.getElementById("carbonMarketplaceSelectedListing").textContent = listing
    ? `${listing.project_name} (${listing.org_name}) — ${listing.listed_credit_tco2e} tCO2e @ ${listing.asking_price_per_tco2e} บาท`
    : "ยังไม่ได้เลือก";
  document.getElementById("carbonMarketplaceSelectedOrder").textContent = order
    ? `${order.buyer_org_name} — ต้องการ ${order.requested_credit_tco2e} tCO2e @ ${order.offered_price_per_tco2e} บาท`
    : "ยังไม่ได้เลือก";
  if (listing && !document.getElementById("carbonMatchedCredit").value) {
    document.getElementById("carbonMatchedCredit").value = listing.listed_credit_tco2e;
  }
  if (order && !document.getElementById("carbonMatchedPrice").value) {
    document.getElementById("carbonMatchedPrice").value = order.offered_price_per_tco2e;
  }
}

function renderCarbonMarketplaceListings() {
  const el = document.getElementById("carbonMarketplaceListingsSection");
  el.innerHTML = carbonMarketplaceListings.length === 0
    ? `<div class="empty-state">ไม่มีประกาศขายที่เปิดอยู่ในขณะนี้</div>`
    : carbonMarketplaceListings.map(carbonListingCard).join("");
}

function renderCarbonMarketplaceOrders() {
  const el = document.getElementById("carbonMarketplaceOrdersSection");
  el.innerHTML = carbonMarketplaceOrders.length === 0
    ? `<div class="empty-state">ไม่มีคำสั่งซื้อที่รอจับคู่ในขณะนี้</div>`
    : carbonMarketplaceOrders.map(carbonOrderCard).join("");
}

document.getElementById("carbonMarketplaceListingsSection").addEventListener("click", (e) => {
  const btn = e.target.closest(".select-listing-btn");
  if (!btn) return;
  carbonSelectedListingId = btn.dataset.listingId;
  renderCarbonMarketplaceListings();
  updateCarbonMatchSelectionSummary();
});

document.getElementById("carbonMarketplaceOrdersSection").addEventListener("click", (e) => {
  const btn = e.target.closest(".select-order-btn");
  if (!btn) return;
  carbonSelectedOrderId = btn.dataset.orderId;
  renderCarbonMarketplaceOrders();
  updateCarbonMatchSelectionSummary();
});

document.getElementById("carbonMarketplaceMatchBtn").addEventListener("click", async () => {
  const resultEl = document.getElementById("carbonMarketplaceMatchResult");
  if (!carbonSelectedListingId || !carbonSelectedOrderId) {
    toast("กรุณาเลือกประกาศขายและคำสั่งซื้อก่อน", true);
    return;
  }
  const matchedCreditTco2e = Number(document.getElementById("carbonMatchedCredit").value);
  const matchedPricePerTco2e = Number(document.getElementById("carbonMatchedPrice").value);
  const projectCostBaht = Number(document.getElementById("carbonProjectCost").value || 0);
  if (!(matchedCreditTco2e > 0) || !(matchedPricePerTco2e > 0)) {
    toast("กรุณาระบุปริมาณและราคาที่จับคู่ให้ถูกต้อง", true);
    return;
  }
  const btn = document.getElementById("carbonMarketplaceMatchBtn");
  btn.disabled = true;
  try {
    const result = await AgroLinkAdminAPI.post("/admin/carbon/marketplace/match", {
      order_id: carbonSelectedOrderId,
      listing_id: carbonSelectedListingId,
      matched_credit_tco2e: matchedCreditTco2e,
      matched_price_per_tco2e: matchedPricePerTco2e,
      project_cost_baht: projectCostBaht,
    });
    resultEl.innerHTML = `
      จับคู่สำเร็จ — รายได้รวม ${result.gross_revenue} บาท · ค่าธรรมเนียม AgroLink ${result.platform_fee} บาท${result.platform_fee_pct != null ? ` (${result.platform_fee_pct}%)` : ""} ·
      รายได้สุทธิ ${result.net_revenue} บาท · เข้ากองเกษตรกร ${result.farmer_pool_amount} บาท · เข้าองค์กร ${result.org_amount} บาท
      (บันทึกยอดจัดสรรแล้ว ${result.distributions.length} รายการ)
    `;
    toast("จับคู่และคำนวณส่วนแบ่งรายได้เรียบร้อยแล้ว");
    carbonSelectedListingId = null;
    carbonSelectedOrderId = null;
    document.getElementById("carbonMatchedCredit").value = "";
    document.getElementById("carbonMatchedPrice").value = "";
    document.getElementById("carbonProjectCost").value = "0";
    await Promise.all([loadCarbonMarketplaceListings(), loadCarbonMarketplaceOrders()]);
    updateCarbonMatchSelectionSummary();
  } catch (err) {
    const code = err.body && err.body.error ? err.body.error : err.message;
    toast("จับคู่ไม่สำเร็จ: " + (code === "coop_plan_not_max" ? "สหกรณ์ผู้ขายไม่ได้อยู่แพ็กเกจ Max (คาร์บอนเครดิตใช้ได้เฉพาะ Max) — ต่ออายุ/อัปเกรดที่หน้าแพ็กเกจสหกรณ์ก่อน" : code), true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("carbonCompleteOrderBtn").addEventListener("click", async () => {
  const resultEl = document.getElementById("carbonCompleteOrderResult");
  const orderId = document.getElementById("carbonCompleteOrderId").value.trim();
  if (!orderId) {
    toast("กรุณาระบุ Order ID", true);
    return;
  }
  const btn = document.getElementById("carbonCompleteOrderBtn");
  btn.disabled = true;
  try {
    const result = await AgroLinkAdminAPI.post(`/admin/carbon/marketplace/orders/${orderId}/complete`, {});
    resultEl.textContent = `ปิดคำสั่งซื้อ ${result.order.order_id} เรียบร้อยแล้ว (สถานะ: ${result.order.status})`;
    toast("ปิดคำสั่งซื้อเรียบร้อยแล้ว");
    document.getElementById("carbonCompleteOrderId").value = "";
  } catch (err) {
    resultEl.textContent = "";
    toast("ปิดคำสั่งซื้อไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- จังหวัด/อำเภอ (ตัวกรองรายชื่อเกษตรกร) ----------
// Same pattern as marketplace.js's provinceFilter/districtFilter (see that
// file's own doc comment) — added 2026-09-27 after the admin asked whether
// the approved-farmer list could already be browsed by จังหวัด/อำเภอ; it
// couldn't, this closes that gap end-to-end with the province_code/
// district_code support added to GET /admin/farmers (see admin.js's route
// doc comment). Reset the district dropdown to "ทั้งหมด" whenever the
// province filter changes, since a district from the old province no
// longer applies.
const farmerProvinceFilterEl = document.getElementById("farmerProvinceFilter");
TH_PROVINCES.forEach(([code, name]) => {
  const opt = document.createElement("option");
  opt.value = code;
  opt.textContent = name;
  farmerProvinceFilterEl.appendChild(opt);
});

const farmerDistrictFilterEl = document.getElementById("farmerDistrictFilter");
function populateFarmerDistrictOptions(provinceCode) {
  farmerDistrictFilterEl.innerHTML = `<option value="">ทั้งหมด</option>`;
  if (!provinceCode) return;
  TH_DISTRICTS.filter(([, , pCode]) => pCode === provinceCode).forEach(([code, name]) => {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = name;
    farmerDistrictFilterEl.appendChild(opt);
  });
}

// ---------- เกษตรกรทั้งหมด (อ่านอย่างเดียว) ----------
async function loadAllFarmers() {
  const el = document.getElementById("allFarmersSection");
  const status = document.getElementById("farmerStatusFilter").value;
  const provinceCode = farmerProvinceFilterEl.value;
  const districtCode = farmerDistrictFilterEl.value;
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (provinceCode) params.set("province_code", provinceCode);
  if (districtCode) params.set("district_code", districtCode);
  const query = params.toString() ? `?${params.toString()}` : "";
  try {
    const farmers = await AgroLinkAdminAPI.get(`/admin/farmers${query}`);
    if (farmers.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีเกษตรกรตามเงื่อนไขที่เลือก</div>`;
      return;
    }
    el.innerHTML = farmers.map((f) => `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(f.full_name)}</span>${farmerStatusBadge(f.status)}</div>
        <div class="detail-line">โทร ${escapeHtml(f.phone || "-")} · พื้นที่ ${escapeHtml(farmerAreaLabel(f))}</div>
        <div class="detail-line muted">คะแนนความน่าเชื่อถือ: ${f.trust_score !== null && f.trust_score !== undefined ? f.trust_score : "-"} · สมัครเมื่อ ${thaiDate(f.created_at)}</div>
      </div>
    `).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายชื่อเกษตรกรไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}
document.getElementById("farmerStatusFilter").addEventListener("change", () => loadAllFarmers());
farmerProvinceFilterEl.addEventListener("change", () => {
  populateFarmerDistrictOptions(farmerProvinceFilterEl.value);
  loadAllFarmers();
});
farmerDistrictFilterEl.addEventListener("change", () => loadAllFarmers());

// ---------- จังหวัด/อำเภอ (ตัวกรองรายชื่อองค์กร) ----------
// Same pattern as the farmer list's own province/district filter above —
// added together, same request ("หน้าแสดงองค์กรให้แสดงแยกจังหวัด อำเภอด้วย").
const orgProvinceFilterEl = document.getElementById("orgProvinceFilter");
TH_PROVINCES.forEach(([code, name]) => {
  const opt = document.createElement("option");
  opt.value = code;
  opt.textContent = name;
  orgProvinceFilterEl.appendChild(opt);
});

const orgDistrictFilterEl = document.getElementById("orgDistrictFilter");
function populateOrgDistrictOptions(provinceCode) {
  orgDistrictFilterEl.innerHTML = `<option value="">ทั้งหมด</option>`;
  if (!provinceCode) return;
  TH_DISTRICTS.filter(([, , pCode]) => pCode === provinceCode).forEach(([code, name]) => {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = name;
    orgDistrictFilterEl.appendChild(opt);
  });
}

// Same resolution as farmerAreaLabel() above, applied to
// identity.organization.region_code/district_code (grant_org_district.sql)
// instead of identity.farmer's — not every org has a value on file (see
// this endpoint's own doc comment in admin.js), hence the "-" fallback.
function orgAreaLabel(o) {
  if (!o.region_code) return "-";
  const province = TH_PROVINCES.find(([code]) => code === o.region_code);
  const provinceName = province ? province[1] : o.region_code;
  if (!o.district_code) return provinceName;
  const district = TH_DISTRICTS.find(([code]) => code === o.district_code);
  const districtName = district ? district[1] : o.district_code;
  return `${districtName}, ${provinceName}`;
}

// ---------- องค์กรทั้งหมด (อ่านอย่างเดียว) ----------
async function loadAllOrgs() {
  const el = document.getElementById("allOrgsSection");
  const kybStatus = document.getElementById("orgKybFilter").value;
  const provinceCode = orgProvinceFilterEl.value;
  const districtCode = orgDistrictFilterEl.value;
  const params = new URLSearchParams();
  if (kybStatus) params.set("kyb_status", kybStatus);
  if (provinceCode) params.set("province_code", provinceCode);
  if (districtCode) params.set("district_code", districtCode);
  const query = params.toString() ? `?${params.toString()}` : "";
  try {
    const orgs = await AgroLinkAdminAPI.get(`/admin/organizations${query}`);
    if (orgs.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีองค์กรตามเงื่อนไขที่เลือก</div>`;
      return;
    }
    el.innerHTML = orgs.map((o) => `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(o.org_name)}</span>${kybStatusBadge(o.kyb_status)}</div>
        <div class="detail-line">ประเภท: ${escapeHtml(ORG_TYPE_LABEL[o.org_type] || o.org_type)}${o.verified_badge ? " · ✅ ยืนยันแล้ว" : ""} · พื้นที่: ${escapeHtml(orgAreaLabel(o))}</div>
        <div class="detail-line muted">
          สถานะธุรกิจ: ${escapeHtml(o.commercial_status || "ยังไม่เปิดใช้งาน")}${o.activated_at ? " · เปิดใช้งานเมื่อ " + thaiDate(o.activated_at) : ""}
        </div>
      </div>
    `).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายชื่อองค์กรไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}
document.getElementById("orgKybFilter").addEventListener("change", () => loadAllOrgs());
orgProvinceFilterEl.addEventListener("change", () => {
  populateOrgDistrictOptions(orgProvinceFilterEl.value);
  loadAllOrgs();
});
orgDistrictFilterEl.addEventListener("change", () => loadAllOrgs());

// ---------- โมเดลคะแนนเครดิต (Machine Learning) ----------
// Backs GET /admin/credit-model and POST /admin/credit-model/retrain
// (src/routes/admin.js) — see grant_credit_model.sql's doc comment for the
// full design: logistic regression trained on the same 4 factor ratios
// risk.compute_credit_score() already computes (production/contract/
// repayment/delivery), gated behind a minimum sample size so an early-
// stage pilot never activates an unreliable model — below that threshold
// every farmer keeps being scored by the original fixed-weight formula.

function creditModelStatusCard(active) {
  if (!active) {
    return `<div class="empty-state">ยังไม่มีโมเดลที่ฝึกสำเร็จ — เกษตรกรทุกคนยังคงใช้สูตรคำนวณคะแนนแบบเดิม (ถ่วงน้ำหนักคงที่ 30/25/25/20%)</div>`;
  }
  const accuracyText = active.training_accuracy !== null && active.training_accuracy !== undefined
    ? (Number(active.training_accuracy) * 100).toFixed(1) + "%"
    : "-";
  return `
    <div class="item-card">
      <div class="row"><span class="title">โมเดลที่ใช้งานอยู่ขณะนี้</span><span class="badge status-active">ใช้งานอยู่</span></div>
      <div class="detail-line">ฝึกเมื่อ ${thaiDate(active.trained_at)}</div>
      <div class="detail-line">จำนวนข้อมูลที่ใช้ฝึก: ${active.sample_size} ราย (กลุ่มดี ${active.positive_count} · กลุ่มเสี่ยง ${active.negative_count})</div>
      <div class="detail-line" style="font-weight:700; color:var(--green-900);">ความแม่นยำระหว่างฝึก: ${accuracyText}</div>
    </div>
  `;
}

function creditModelHistoryCard(m) {
  const badge = m.is_active
    ? `<span class="badge status-active">ใช้งานอยู่</span>`
    : `<span class="badge status-pending">ไม่ได้ใช้งาน</span>`;
  const accuracyText = m.training_accuracy !== null && m.training_accuracy !== undefined
    ? (Number(m.training_accuracy) * 100).toFixed(1) + "%"
    : "-";
  return `
    <div class="item-card">
      <div class="row"><span class="title">ฝึกเมื่อ ${thaiDate(m.trained_at)}</span>${badge}</div>
      <div class="detail-line">ข้อมูล ${m.sample_size} ราย (ดี ${m.positive_count} / เสี่ยง ${m.negative_count})</div>
      <div class="detail-line muted">ความแม่นยำ: ${accuracyText}${m.notes ? " · " + escapeHtml(m.notes) : ""}</div>
    </div>
  `;
}

async function loadCreditModelStatus() {
  const statusEl = document.getElementById("creditModelStatusSection");
  const historyEl = document.getElementById("creditModelHistorySection");
  try {
    const result = await AgroLinkAdminAPI.get("/admin/credit-model");
    statusEl.innerHTML = creditModelStatusCard(result.active);
    historyEl.innerHTML = result.history.length === 0
      ? `<div class="empty-state">ยังไม่เคยมีการฝึกโมเดล</div>`
      : result.history.map(creditModelHistoryCard).join("");
  } catch (err) {
    statusEl.innerHTML = `<div class="empty-state">โหลดสถานะโมเดลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    historyEl.innerHTML = "";
  }
}

document.getElementById("retrainCreditModelBtn").addEventListener("click", async () => {
  const btn = document.getElementById("retrainCreditModelBtn");
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "กำลังฝึกโมเดล…";
  try {
    const result = await AgroLinkAdminAPI.post("/admin/credit-model/retrain", {});
    if (result.activated) {
      toast(`ฝึกโมเดลสำเร็จและเปิดใช้งานแล้ว (ข้อมูล ${result.sample_size} ราย)`);
    } else {
      toast(
        `ยังฝึกโมเดลไม่ได้: ข้อมูลไม่พอ (มี ${result.sample_size} ราย ต้องการอย่างน้อย ${result.min_training_samples} ราย `
        + `และอย่างน้อย ${result.min_per_class} รายต่อกลุ่ม) — ยังคงใช้สูตรเดิมต่อไป`,
        true,
      );
    }
    await loadCreditModelStatus();
  } catch (err) {
    toast("ฝึกโมเดลไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

async function refreshAll() {
  await Promise.all([
    loadSummaryAndHealth(), loadKycQueue(), loadKybQueue(), loadRoleRequestQueue(),
    loadAwdQueue(), loadAwdConfig(), loadAllFarmers(), loadAllOrgs(),
    loadCarbonMarketplaceListings(), loadCarbonMarketplaceOrders(),
  ]);
}

// ============================================================
// จัดการสหกรณ์ (เดิมอยู่ที่ cooperatives.html/js/cooperatives.js แยกหน้า —
// รวมเข้ามาที่นี่ทั้งหมดตอนย้ายมาใช้ sidebar SPA เหมือนพอร์ทัลสหกรณ์)
// ============================================================
let coopProvinceCache = [];

// ---------- จังหวัด (สำหรับฟอร์มจัดตั้งสหกรณ์) ----------
async function loadCoopProvinces() {
  const select = document.getElementById("provinceSelect");
  try {
    coopProvinceCache = await AgroLinkAdminAPI.get("/admin/provinces");
    if (coopProvinceCache.length === 0) {
      select.innerHTML = `<option value="">ไม่มีจังหวัดในระบบ</option>`;
      return;
    }
    select.innerHTML = coopProvinceCache
      .map((p) => `<option value="${p.province_code}">${escapeHtml(p.province_name_th)} (${escapeHtml(p.region_th)})</option>`)
      .join("");
  } catch (err) {
    select.innerHTML = `<option value="">โหลดจังหวัดไม่สำเร็จ</option>`;
    toast("โหลดรายชื่อจังหวัดไม่สำเร็จ: " + err.message, true);
  }
}

// ---------- จัดตั้งสหกรณ์ใหม่ ----------
document.getElementById("createCoopBtn").addEventListener("click", async () => {
  const orgName = document.getElementById("orgName").value.trim();
  const taxId = document.getElementById("taxId").value.trim();
  const provinceCode = document.getElementById("provinceSelect").value;
  const coopRegNo = document.getElementById("coopRegNo").value.trim();
  const establishedYear = document.getElementById("establishedYear").value;
  const memberCountReported = document.getElementById("memberCountReported").value;
  const notes = document.getElementById("notes").value.trim();

  if (!orgName || !taxId || !provinceCode) {
    toast("กรุณากรอกชื่อสหกรณ์ เลขทะเบียนนิติบุคคล และเลือกจังหวัด", true);
    return;
  }

  const payload = {
    org_name: orgName,
    tax_id: taxId,
    province_code: provinceCode,
    cooperative_registration_no: coopRegNo || undefined,
    established_year: establishedYear ? Number(establishedYear) : undefined,
    member_count_reported: memberCountReported ? Number(memberCountReported) : undefined,
    notes: notes || undefined,
  };

  const btn = document.getElementById("createCoopBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post("/admin/cooperatives", payload);
    toast("จัดตั้งสหกรณ์เรียบร้อยแล้ว");
    document.getElementById("createCoopForm").reset();
    await loadCoopProvinces();
    await loadCooperatives();
  } catch (err) {
    const reason = (err.body && err.body.error) || err.message;
    toast("จัดตั้งสหกรณ์ไม่สำเร็จ: " + reason, true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- รายชื่อสหกรณ์ ----------
function cooperativeCard(c) {
  return `
    <div class="item-card" data-coop-id="${c.org_id}">
      <div class="row">
        <span class="title">${escapeHtml(c.org_name)}</span>
        ${kybStatusBadge(c.kyb_status)}
      </div>
      <div class="detail-line">จังหวัด: ${escapeHtml(c.province_name_th)} (ภาค${escapeHtml(c.region_th)})</div>
      <div class="detail-line muted">
        เลขทะเบียนสหกรณ์: ${escapeHtml(c.cooperative_registration_no || "-")}
        ${c.established_year ? " · จัดตั้งปี " + escapeHtml(c.established_year) : ""}
        ${c.member_count_reported !== null && c.member_count_reported !== undefined ? " · สมาชิกที่แจ้ง " + Number(c.member_count_reported).toLocaleString("th-TH") + " คน" : ""}
      </div>
      <div class="detail-line muted">จัดตั้งเมื่อ ${thaiDate(c.created_at)}</div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-view-coop="${c.org_id}">ดูรายละเอียด &amp; สิทธิ์การเข้าถึง</button>
      </div>
    </div>
  `;
}

async function loadCooperatives() {
  const el = document.getElementById("cooperativesSection");
  try {
    const coops = await AgroLinkAdminAPI.get("/admin/cooperatives");
    if (coops.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีสหกรณ์ในระบบ — ใช้ฟอร์มด้านบนเพื่อจัดตั้งสหกรณ์แรก</div>`;
      return;
    }
    el.innerHTML = coops.map(cooperativeCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายชื่อสหกรณ์ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("cooperativesSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-view-coop]");
  if (!btn) return;
  await loadCooperativeDetail(btn.dataset.viewCoop);
});

// Platform Ops viewing a cooperative's registration document — same
// authenticated-blob-fetch pattern as coop/js/dashboard.js's own viewer
// (GET /storage/:id requires a Bearer token, so a plain <a href> can't be
// used). Allowed because storage.js's ownership check treats a 'platform'
// subject as always authorized, regardless of who originally uploaded it.
document.getElementById("cooperativeDetailSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("#viewRegistrationDocumentBtn");
  if (!btn) return;
  const fileId = btn.dataset.fileId;
  btn.disabled = true;
  try {
    const session = AgroLinkAdminAPI.getSession();
    const res = await fetch(`${API_BASE}/storage/${fileId}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
    if (!res.ok) throw new Error(`download_failed_${res.status}`);
    const blob = await res.blob();
    window.open(URL.createObjectURL(blob), "_blank");
  } catch (err) {
    toast("เปิดเอกสารไม่สำเร็จ: " + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- รายละเอียดสหกรณ์ + สิทธิ์การเข้าถึง ----------
async function loadCooperativeDetail(orgId) {
  const titleEl = document.getElementById("coopDetailSectionTitle");
  const el = document.getElementById("cooperativeDetailSection");
  titleEl.style.display = "block";
  el.style.display = "block";
  el.innerHTML = `<div class="loading-line">กำลังโหลดรายละเอียด…</div>`;
  el.scrollIntoView({ behavior: "smooth", block: "start" });

  try {
    const data = await AgroLinkAdminAPI.get(`/admin/cooperatives/${orgId}`);
    const c = data.cooperative;
    const rolesHtml = data.roles
      .map((r) => `<div class="detail-line">• <strong>${escapeHtml(r.role_code)}</strong> — ${escapeHtml(r.description)} <span class="muted">(มอบสิทธิ์เมื่อ ${thaiDate(r.granted_at)})</span></div>`)
      .join("");

    el.innerHTML = `
      <div class="panel">
        <div style="font-weight:700; font-size:16px; margin-bottom:10px;">${escapeHtml(c.org_name)} ${kybStatusBadge(c.kyb_status)}</div>
        <div class="detail-line">จังหวัด: ${escapeHtml(c.province_name_th)} (ภาค${escapeHtml(c.region_th)})</div>
        <div class="detail-line">เลขทะเบียนนิติบุคคล: ${escapeHtml(c.tax_id)}</div>
        <div class="detail-line">เลขทะเบียนสหกรณ์: ${escapeHtml(c.cooperative_registration_no || "-")}</div>
        <div class="detail-line">ปีที่จัดตั้ง: ${escapeHtml(c.established_year || "-")}</div>
        <div class="detail-line">จำนวนสมาชิกที่แจ้ง: ${c.member_count_reported !== null && c.member_count_reported !== undefined ? Number(c.member_count_reported).toLocaleString("th-TH") + " คน" : "-"}</div>
        ${c.notes ? `<div class="detail-line muted">หมายเหตุ: ${escapeHtml(c.notes)}</div>` : ""}
        <div class="detail-line muted">Auth Subject (สำหรับเข้าสู่ระบบ): ${escapeHtml(c.auth_subject_id)}</div>
        <div class="detail-line muted">จัดตั้งเมื่อ ${thaiDate(c.created_at)}</div>
        <div class="detail-line">
          เอกสารจดทะเบียน:
          ${c.registration_document_file_id
            ? `<button type="button" class="btn btn-ghost btn-sm" id="viewRegistrationDocumentBtn" data-file-id="${c.registration_document_file_id}" style="margin-left:6px;">${escapeHtml(c.registration_document_filename)} — เปิดดู</button>`
            : `<span class="muted">ยังไม่มีเอกสารแนบ (สหกรณ์ยังไม่ได้อัปโหลด)</span>`}
        </div>
        <div class="detail-line" style="margin-top:6px;">
          <a href="../coop/index.html" target="_blank" rel="noopener">เปิดพอร์ทัลสหกรณ์ (จุดรับซื้อผลผลิต) &rarr;</a>
          — ใช้ Auth Subject ด้านบนเพื่อเข้าสู่ระบบในนามสหกรณ์นี้
        </div>
        <div style="font-weight:700; margin-top:16px; margin-bottom:8px;">สิทธิ์การเข้าถึงที่มอบให้ (ระดับองค์กร)</div>
        ${rolesHtml || `<div class="detail-line muted">ยังไม่มีสิทธิ์ที่มอบให้</div>`}
      </div>

      <div class="panel" style="margin-top:14px;">
        <div style="font-weight:700; margin-bottom:8px;">🌱 ผลประเมินธรรมาภิบาล (AgroLink Cooperative Credit Score)</div>
        <p style="font-size:12px; color:var(--gray-500); margin:0 0 10px;">
          ใช้เป็นหนึ่งใน 5 ปัจจัยของคะแนนความน่าเชื่อถือสหกรณ์ — ประเมินด้วยมือโดยเจ้าหน้าที่ AgroLink เท่านั้น
          (ยังไม่เชื่อมข้อมูลจริงจากกรมส่งเสริมสหกรณ์ รอข้อตกลงเชื่อมข้อมูลอย่างเป็นทางการ)
        </p>
        <div id="governanceAssessmentPanel"><div class="loading-line">กำลังโหลด…</div></div>
        <div class="form-grid" style="margin-top:12px;">
          <div class="field">
            <label for="governanceFindingsSelect-${c.org_id}">ผลการประเมิน</label>
            <select id="governanceFindingsSelect-${c.org_id}">
              <option value="true">ไม่พบข้อบกพร่องสำคัญ</option>
              <option value="false">พบข้อบกพร่องที่ต้องติดตาม</option>
            </select>
          </div>
          <div class="field full">
            <label for="governanceNotesInput-${c.org_id}">หมายเหตุประกอบการประเมิน</label>
            <textarea id="governanceNotesInput-${c.org_id}" rows="2"></textarea>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-save-governance="${c.org_id}" style="max-width:260px;">บันทึกผลประเมิน</button>
      </div>
    `;
    await loadGovernanceAssessment(orgId);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายละเอียดไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- ผลประเมินธรรมาภิบาล (ใช้ในคะแนนความน่าเชื่อถือสหกรณ์) ----------
async function loadGovernanceAssessment(orgId) {
  const el = document.getElementById("governanceAssessmentPanel");
  if (!el) return;
  try {
    const g = await AgroLinkAdminAPI.get(`/admin/cooperatives/${orgId}/governance-assessment`);
    if (!g) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีการประเมิน — ใช้ฟอร์มด้านล่างเพื่อบันทึกผลประเมินแรก</div>`;
      return;
    }
    el.innerHTML = `
      <div class="row" style="display:flex; align-items:center; gap:10px;">
        <span class="badge ${g.no_material_findings ? "status-active" : "status-declined"}">${g.no_material_findings ? "ไม่พบข้อบกพร่องสำคัญ" : "พบข้อบกพร่องที่ต้องติดตาม"}</span>
      </div>
      ${g.notes ? `<div class="detail-line" style="margin-top:6px;">${escapeHtml(g.notes)}</div>` : ""}
      <div class="detail-line muted" style="margin-top:4px;">ประเมินเมื่อ ${thaiDate(g.assessed_at)}</div>
    `;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดผลประเมินไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("cooperativeDetailSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-save-governance]");
  if (!btn) return;
  const orgId = btn.dataset.saveGovernance;
  const noMaterialFindings = document.getElementById(`governanceFindingsSelect-${orgId}`).value === "true";
  const notes = document.getElementById(`governanceNotesInput-${orgId}`).value.trim();
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post(`/admin/cooperatives/${orgId}/governance-assessment`, {
      no_material_findings: noMaterialFindings,
      notes: notes || undefined,
    });
    toast("บันทึกผลประเมินธรรมาภิบาลเรียบร้อยแล้ว");
    await loadGovernanceAssessment(orgId);
  } catch (err) {
    toast("บันทึกผลประเมินไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
  } finally {
    btn.disabled = false;
  }
});

async function initCooperatives() {
  await loadCoopProvinces();
  await loadCooperatives();
}

// ============================================================
// จัดการเจ้าหน้าที่ภาครัฐ (เดิมอยู่ที่ government-officers.html/
// js/government-officers.js แยกหน้า — รวมเข้ามาที่นี่)
// ============================================================
const OFFICER_STATUS_LABEL = { Active: "ใช้งานอยู่", Inactive: "ปิดใช้งานแล้ว" };
function officerStatusBadge(status) {
  const cssClass = status === "Active" ? "status-active" : "status-declined";
  return `<span class="badge ${cssClass}">${escapeHtml(OFFICER_STATUS_LABEL[status] || status)}</span>`;
}

const SCOPE_LABEL = { National: "ระดับประเทศ (National)", Province: "ระดับจังหวัด (Province)" };

let officerProvinceCache = [];
let officerDepartmentCache = [];

// ---------- หน่วยงานต้นสังกัด (จาก registry.department ผ่าน GET /admin/departments ใหม่) ----------
async function loadOfficerDepartments() {
  const select = document.getElementById("officerDepartmentSelect");
  try {
    officerDepartmentCache = await AgroLinkAdminAPI.get("/admin/departments");
    select.innerHTML = officerDepartmentCache.length === 0
      ? `<option value="">ไม่มีหน่วยงานในระบบ</option>`
      : `<option value="">-- เลือกหน่วยงาน --</option>` +
        officerDepartmentCache.map((d) => `<option value="${d.department_code}">${escapeHtml(d.department_name_th)}</option>`).join("");
  } catch (err) {
    select.innerHTML = `<option value="">โหลดหน่วยงานไม่สำเร็จ</option>`;
  }
}

// ---------- จังหวัด (สำหรับฟอร์มสร้างเจ้าหน้าที่ระดับจังหวัด) — reuses the SAME
// GET /admin/provinces endpoint the cooperatives form above uses. ----------
async function loadOfficerProvinces() {
  const select = document.getElementById("officerProvinceSelect");
  try {
    officerProvinceCache = await AgroLinkAdminAPI.get("/admin/provinces");
    select.innerHTML = officerProvinceCache.length === 0
      ? `<option value="">ไม่มีจังหวัดในระบบ</option>`
      : `<option value="">-- เลือกจังหวัด --</option>` +
        officerProvinceCache.map((p) => `<option value="${p.province_code}">${escapeHtml(p.province_name_th)} (${escapeHtml(p.region_th)})</option>`).join("");
  } catch (err) {
    select.innerHTML = `<option value="">โหลดจังหวัดไม่สำเร็จ</option>`;
  }
}

// ---------- บทบาท gov.* (จาก GET /admin/roles ตัวเดิมที่มีอยู่แล้ว กรองเฉพาะ gov.* ฝั่ง frontend) ----------
async function loadGovRoles() {
  const select = document.getElementById("officerRoleSelect");
  try {
    const roles = await AgroLinkAdminAPI.get("/admin/roles");
    const govRoles = roles.filter((r) => r.role_code.startsWith("gov."));
    select.innerHTML = `<option value="">-- เลือกบทบาท --</option>` +
      govRoles.map((r) => `<option value="${escapeHtml(r.role_code)}">${escapeHtml(r.description || r.role_code)}</option>`).join("");
  } catch (err) {
    select.innerHTML = `<option value="">โหลดบทบาทไม่สำเร็จ</option>`;
  }
}

document.getElementById("officerScopeSelect").addEventListener("change", (e) => {
  document.getElementById("officerProvinceField").style.display = e.target.value === "Province" ? "flex" : "none";
});

// ---------- สร้างเจ้าหน้าที่ใหม่ ----------
document.getElementById("createOfficerBtn").addEventListener("click", async () => {
  const fullName = document.getElementById("officerFullName").value.trim();
  const nationalId = document.getElementById("officerNationalId").value.trim();
  const departmentCode = document.getElementById("officerDepartmentSelect").value;
  const scopeType = document.getElementById("officerScopeSelect").value;
  const provinceCode = document.getElementById("officerProvinceSelect").value;
  const roleCode = document.getElementById("officerRoleSelect").value;
  const createdBy = document.getElementById("officerCreatedBy").value.trim();

  if (!fullName || !nationalId || !departmentCode || !scopeType || !roleCode || !createdBy) {
    toast("กรุณากรอกข้อมูลให้ครบทุกช่อง", true);
    return;
  }
  if (scopeType === "Province" && !provinceCode) {
    toast("กรุณาเลือกจังหวัดที่รับผิดชอบสำหรับเจ้าหน้าที่ระดับจังหวัด", true);
    return;
  }

  const payload = {
    full_name: fullName,
    national_id: nationalId,
    department_code: departmentCode,
    scope_type: scopeType,
    province_code: scopeType === "Province" ? provinceCode : undefined,
    role_code: roleCode,
    created_by: createdBy,
  };

  const btn = document.getElementById("createOfficerBtn");
  btn.disabled = true;
  try {
    const result = await AgroLinkAdminAPI.post("/admin/government-officers", payload);
    toast(`สร้างบัญชีเรียบร้อยแล้ว — รหัสเข้าสู่ระบบ: ${result.auth_subject_id} (กรุณาคัดลอกไว้แจ้งเจ้าหน้าที่)`);
    document.getElementById("createOfficerForm").reset();
    document.getElementById("officerProvinceField").style.display = "none";
    await loadOfficers();
  } catch (err) {
    const reason = (err.body && err.body.error) || err.message;
    toast("สร้างบัญชีไม่สำเร็จ: " + reason, true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- รายชื่อเจ้าหน้าที่ ----------
function officerCard(o) {
  const scopeLine = o.scope_type === "Province"
    ? `ระดับจังหวัด: ${escapeHtml(o.province_name_th || o.province_code || "-")}`
    : "ระดับประเทศ (เห็นทุกจังหวัด)";
  return `
    <div class="item-card" data-officer-id="${o.officer_id}">
      <div class="row">
        <span class="title">${escapeHtml(o.full_name)}</span>
        ${officerStatusBadge(o.status)}
      </div>
      <div class="detail-line">${escapeHtml(o.department_name_th || o.department_code || "-")} — ${scopeLine}</div>
      <div class="detail-line muted">บทบาท: ${escapeHtml(o.role_description || o.role_code || "-")}</div>
      <div class="detail-line muted">สร้างเมื่อ ${thaiDate(o.created_at)} โดย ${escapeHtml(o.created_by)}</div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-view-officer="${o.officer_id}">ดูรายละเอียด</button>
      </div>
    </div>
  `;
}

async function loadOfficers() {
  const el = document.getElementById("officersSection");
  try {
    const officers = await AgroLinkAdminAPI.get("/admin/government-officers");
    el.innerHTML = officers.length === 0
      ? `<div class="empty-state">ยังไม่มีเจ้าหน้าที่ภาครัฐในระบบ — ใช้ฟอร์มด้านบนเพื่อสร้างรายการแรก</div>`
      : officers.map(officerCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายชื่อเจ้าหน้าที่ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("officersSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-view-officer]");
  if (!btn) return;
  await loadOfficerDetail(btn.dataset.viewOfficer);
});

// ---------- รายละเอียดเจ้าหน้าที่ ----------
async function loadOfficerDetail(officerId) {
  const titleEl = document.getElementById("officerDetailSectionTitle");
  const el = document.getElementById("officerDetailSection");
  titleEl.style.display = "block";
  el.style.display = "block";
  el.innerHTML = `<div class="loading-line">กำลังโหลดรายละเอียด…</div>`;
  el.scrollIntoView({ behavior: "smooth", block: "start" });

  try {
    const data = await AgroLinkAdminAPI.get(`/admin/government-officers/${officerId}`);
    const o = data.officer;
    const scopeLine = o.scope_type === "Province"
      ? `ระดับจังหวัด: ${escapeHtml(o.province_name_th || o.province_code || "-")}`
      : "ระดับประเทศ (เห็นทุกจังหวัด)";
    const rolesHtml = data.roles
      .map((r) => `<div class="detail-line">• <strong>${escapeHtml(r.role_code)}</strong> — ${escapeHtml(r.description)} <span class="muted">(มอบสิทธิ์เมื่อ ${thaiDate(r.granted_at)})</span></div>`)
      .join("");

    const deactivateBtn = o.status === "Active"
      ? `<button type="button" class="btn btn-decline btn-sm" data-deactivate-officer="${o.officer_id}" style="margin-top:10px;">ปิดใช้งานบัญชี</button>`
      : "";

    // OAE officers log into their own portal (frontend/oae/), every other
    // department still uses the original CPD-flavored gov portal
    // (frontend/gov/) — see grant_oae_data_portal.sql's header note on why
    // department_code and the portal a given officer logs into are linked
    // by convention here, not a DB constraint.
    const portalHref = o.department_code === "OAE" ? "../oae/index.html" : "../gov/index.html";
    const portalLabel = o.department_code === "OAE" ? "เปิดพอร์ทัลเจ้าหน้าที่ สศก." : "เปิดพอร์ทัลเจ้าหน้าที่ภาครัฐ";

    el.innerHTML = `
      <div class="panel">
        <div style="font-weight:700; font-size:16px; margin-bottom:10px;">${escapeHtml(o.full_name)} ${officerStatusBadge(o.status)}</div>
        <div class="detail-line">หน่วยงาน: ${escapeHtml(o.department_name_th || o.department_code || "-")}</div>
        <div class="detail-line">${scopeLine}</div>
        <div class="detail-line muted">Auth Subject (สำหรับเข้าสู่ระบบ): ${escapeHtml(o.auth_subject_id)}</div>
        <div class="detail-line muted">สร้างเมื่อ ${thaiDate(o.created_at)} โดย ${escapeHtml(o.created_by)}</div>
        <div class="detail-line" style="margin-top:6px;">
          <a href="${portalHref}" target="_blank" rel="noopener">${portalLabel} &rarr;</a>
          — ใช้ Auth Subject ด้านบนเพื่อเข้าสู่ระบบในนามเจ้าหน้าที่ท่านนี้
        </div>
        <div style="font-weight:700; margin-top:16px; margin-bottom:8px;">สิทธิ์การเข้าถึงที่มอบให้</div>
        ${rolesHtml || `<div class="detail-line muted">ยังไม่มีสิทธิ์ที่มอบให้</div>`}
        ${deactivateBtn}
      </div>
    `;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายละเอียดไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("officerDetailSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-deactivate-officer]");
  if (!btn) return;
  const officerId = btn.dataset.deactivateOfficer;
  if (!confirm("ยืนยันปิดใช้งานบัญชีเจ้าหน้าที่ท่านนี้?")) return;
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post(`/admin/government-officers/${officerId}/deactivate`, {});
    toast("ปิดใช้งานบัญชีเรียบร้อยแล้ว");
    await loadOfficerDetail(officerId);
    await loadOfficers();
  } catch (err) {
    toast("ปิดใช้งานไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
    btn.disabled = false;
  }
});

async function initGovernmentOfficers() {
  await Promise.all([loadOfficerDepartments(), loadOfficerProvinces(), loadGovRoles()]);
  await loadOfficers();
}

// ============================================================
// แบบสำรวจภาคสนาม (P0, แผนความพร้อมรองรับ RAP-T — ดู grant_field_survey.sql
// สำหรับ schema และเหตุผลที่ตารางนี้แยกจาก registry.production_unit)
// ============================================================
const FS_TARGET_CHAIN_LABEL = {
  durian: "ทุเรียน", feed_corn: "ข้าวโพดเลี้ยงสัตว์", coffee: "กาแฟ",
  aromatic_coconut: "มะพร้าวน้ำหอม", caged_fish: "ปลากระชัง (นิล/ทับทิม/กะพง/เก๋า)", other: "อื่นๆ",
};

let fsProvinceCache = [];

async function loadFieldSurveyProvinces() {
  const select = document.getElementById("fsProvinceSelect");
  try {
    fsProvinceCache = await AgroLinkAdminAPI.get("/admin/provinces");
    select.innerHTML = fsProvinceCache.length === 0
      ? `<option value="">ไม่มีจังหวัดในระบบ</option>`
      : `<option value="">-- เลือกจังหวัด --</option>` +
        fsProvinceCache.map((p) => `<option value="${escapeHtml(p.province_name_th)}">${escapeHtml(p.province_name_th)}</option>`).join("");
  } catch (err) {
    select.innerHTML = `<option value="">โหลดจังหวัดไม่สำเร็จ</option>`;
    toast("โหลดรายชื่อจังหวัดไม่สำเร็จ: " + err.message, true);
  }
}

async function loadFieldSurveySummary() {
  const el = document.getElementById("fieldSurveySummarySection");
  try {
    const summary = await AgroLinkAdminAPI.get("/admin/field-survey/summary");
    el.innerHTML = Object.keys(FS_TARGET_CHAIN_LABEL).map((chain) => `
      <div class="stat-card"><div class="label">${escapeHtml(FS_TARGET_CHAIN_LABEL[chain])}</div><div class="value">${summary.by_chain[chain] || 0}</div></div>
    `).join("") + `<div class="stat-card"><div class="label">รวมทั้งหมด</div><div class="value">${summary.total}</div></div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดสรุปจำนวนไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function fieldSurveyRecordCard(r) {
  const location = [r.sub_district, r.district, r.province].filter(Boolean).map(escapeHtml).join(" / ");
  const gps = (r.gps_lat !== null && r.gps_lat !== undefined) ? `พิกัด: ${Number(r.gps_lat).toFixed(6)}, ${Number(r.gps_lng).toFixed(6)}` : "";
  return `
    <div class="item-card" data-record-id="${r.record_id}">
      <div class="row">
        <span class="title">${escapeHtml(r.farmer_name)} — ${escapeHtml(r.commodity_label)}</span>
        <span class="badge status-active">${escapeHtml(FS_TARGET_CHAIN_LABEL[r.target_chain] || r.target_chain)}</span>
      </div>
      <div class="detail-line">${location || "-"}${r.estimated_area_rai ? ` · ${Number(r.estimated_area_rai).toLocaleString("th-TH")} ไร่` : ""}</div>
      <div class="detail-line muted">วันที่ลงพื้นที่ ${thaiDate(r.visit_date)} · บันทึกโดย ${escapeHtml(r.recorded_by)}</div>
      ${gps ? `<div class="detail-line muted">${gps}</div>` : ""}
      ${r.interested_in_agrolink ? `<div class="detail-line">✅ สนใจเข้าร่วม AgroLink</div>` : ""}
      ${r.note ? `<div class="detail-line muted">หมายเหตุ: ${escapeHtml(r.note)}</div>` : ""}
      ${r.photo_file_id ? `<div class="detail-line"><a href="${API_BASE}/storage/${r.photo_file_id}" target="_blank" rel="noopener">ดูรูปถ่าย</a></div>` : ""}
    </div>
  `;
}

async function loadFieldSurveyRecords(targetChain) {
  const el = document.getElementById("fieldSurveyRecordsSection");
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const qs = targetChain ? `?target_chain=${encodeURIComponent(targetChain)}` : "";
    const rows = await AgroLinkAdminAPI.get(`/admin/field-survey${qs}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ยังไม่มีข้อมูลการลงพื้นที่ — ใช้ฟอร์มด้านบนเพื่อบันทึกรายการแรก</div>`
      : rows.map(fieldSurveyRecordCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("fsFilterChainSelect").addEventListener("change", (e) => {
  loadFieldSurveyRecords(e.target.value);
});

document.getElementById("fsUseCurrentLocationBtn").addEventListener("click", () => {
  if (!navigator.geolocation) {
    toast("อุปกรณ์นี้ไม่รองรับการระบุพิกัด GPS", true);
    return;
  }
  const btn = document.getElementById("fsUseCurrentLocationBtn");
  btn.disabled = true;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      document.getElementById("fsGpsLatInput").value = pos.coords.latitude.toFixed(6);
      document.getElementById("fsGpsLngInput").value = pos.coords.longitude.toFixed(6);
      btn.disabled = false;
    },
    (err) => {
      toast("ดึงพิกัดปัจจุบันไม่สำเร็จ: " + err.message, true);
      btn.disabled = false;
    },
  );
});

document.getElementById("fsSubmitBtn").addEventListener("click", async () => {
  const targetChain = document.getElementById("fsTargetChainSelect").value;
  const commodityLabel = document.getElementById("fsCommodityLabelInput").value.trim();
  const visitDate = document.getElementById("fsVisitDateInput").value;
  const farmerName = document.getElementById("fsFarmerNameInput").value.trim();
  const phone = document.getElementById("fsPhoneInput").value.trim();
  const province = document.getElementById("fsProvinceSelect").value;
  const district = document.getElementById("fsDistrictInput").value.trim();
  const subDistrict = document.getElementById("fsSubDistrictInput").value.trim();
  const gpsLat = document.getElementById("fsGpsLatInput").value;
  const gpsLng = document.getElementById("fsGpsLngInput").value;
  const area = document.getElementById("fsAreaInput").value;
  const financeAccess = document.getElementById("fsFinanceAccessInput").value.trim();
  const insuranceAccess = document.getElementById("fsInsuranceAccessInput").value.trim();
  const marketChannel = document.getElementById("fsMarketChannelInput").value.trim();
  const currentPractices = document.getElementById("fsCurrentPracticesInput").value.trim();
  const climateRisks = document.getElementById("fsClimateRisksInput").value.trim();
  const interested = document.getElementById("fsInterestedCheckbox").checked;
  const recordedBy = document.getElementById("fsRecordedByInput").value.trim();
  const note = document.getElementById("fsNoteInput").value.trim();
  const photoInput = document.getElementById("fsPhotoInput");

  if (!targetChain || !commodityLabel || !visitDate || !farmerName || !province || !recordedBy) {
    toast("กรุณากรอกห่วงโซ่คุณค่า ชนิดสินค้า วันที่ลงพื้นที่ ชื่อเกษตรกร จังหวัด และชื่อผู้สำรวจ", true);
    return;
  }

  const btn = document.getElementById("fsSubmitBtn");
  btn.disabled = true;
  try {
    let photoFileId;
    const photoFile = photoInput.files[0];
    if (photoFile) {
      const dataUrl = await fileToBase64(photoFile);
      const uploadResult = await AgroLinkAdminAPI.post("/storage/upload", {
        purpose: "field_survey_photo",
        filename: photoFile.name,
        content_type: photoFile.type,
        file_base64: dataUrl,
        uploaded_by: recordedBy,
      });
      photoFileId = uploadResult.file_id;
    }

    await AgroLinkAdminAPI.post("/admin/field-survey", {
      target_chain: targetChain,
      commodity_label: commodityLabel,
      visit_date: visitDate,
      farmer_name: farmerName,
      phone: phone || undefined,
      province,
      district: district || undefined,
      sub_district: subDistrict || undefined,
      gps_lat: gpsLat ? Number(gpsLat) : undefined,
      gps_lng: gpsLng ? Number(gpsLng) : undefined,
      estimated_area_rai: area ? Number(area) : undefined,
      finance_access: financeAccess || undefined,
      insurance_access: insuranceAccess || undefined,
      market_channel: marketChannel || undefined,
      current_practices: currentPractices || undefined,
      climate_risks: climateRisks || undefined,
      interested_in_agrolink: interested,
      photo_file_id: photoFileId,
      recorded_by: recordedBy,
      note: note || undefined,
    });

    toast("บันทึกข้อมูลการลงพื้นที่เรียบร้อยแล้ว");
    document.getElementById("fieldSurveyForm").reset();
    await Promise.all([loadFieldSurveySummary(), loadFieldSurveyRecords(document.getElementById("fsFilterChainSelect").value)]);
  } catch (err) {
    const reason = (err.body && err.body.error) || err.message;
    toast("บันทึกไม่สำเร็จ: " + reason, true);
  } finally {
    btn.disabled = false;
  }
});

async function initFieldSurvey() {
  await Promise.all([loadFieldSurveyProvinces(), loadFieldSurveySummary(), loadFieldSurveyRecords("")]);
}

// ============================================================
// ข้อมูลดาวเทียม/Remote Sensing (เดิมอยู่ที่ satellite-observations.html/
// js/satellite-observations.js แยกหน้า — รวมเข้ามาที่นี่)
// ============================================================
const OBSERVATION_TYPE_LABEL = {
  ndvi: "ค่าดัชนีพืชพรรณ (NDVI)", crop_health: "สุขภาพพืช", land_cover: "การใช้ที่ดิน",
  flood_extent: "พื้นที่น้ำท่วม", other: "อื่นๆ",
};
const SOURCE_PROVIDER_LABEL = {
  manual: "ป้อนด้วยมือ", sentinel1_sar: "Sentinel-1 SAR", sentinel2_optical: "Sentinel-2 Optical",
  landsat: "Landsat", gistda: "GISTDA", other: "อื่นๆ",
};

let unitCache = [];

async function loadUnits() {
  const select = document.getElementById("unitSelect");
  try {
    unitCache = await AgroLinkAdminAPI.get("/admin/production-units");
    select.innerHTML = unitCache.length === 0
      ? `<option value="">ไม่มีแปลงในระบบ</option>`
      : `<option value="">-- เลือกแปลง --</option>` +
        unitCache.map((u) => `<option value="${u.unit_id}">${escapeHtml(u.farmer_name)} — ${escapeHtml(u.commodity_name_th || u.commodity_code)} (${Number(u.area_rai).toLocaleString("th-TH")} ไร่)</option>`).join("");
  } catch (err) {
    select.innerHTML = `<option value="">โหลดรายชื่อแปลงไม่สำเร็จ</option>`;
    toast("โหลดรายชื่อแปลงไม่สำเร็จ: " + err.message, true);
  }
}

document.getElementById("unitSelect").addEventListener("change", (e) => {
  loadObservations(e.target.value);
});

function observationCard(o) {
  const valueLine = o.value_numeric !== null && o.value_numeric !== undefined
    ? `ค่า: <strong>${Number(o.value_numeric).toLocaleString("th-TH", { maximumFractionDigits: 4 })}</strong>`
    : `ค่า: <strong>${escapeHtml(o.value_label)}</strong>`;
  return `
    <div class="item-card" data-observation-id="${o.observation_id}">
      <div class="row">
        <span class="title">${escapeHtml(OBSERVATION_TYPE_LABEL[o.observation_type] || o.observation_type)}</span>
        <span class="badge status-active">${escapeHtml(SOURCE_PROVIDER_LABEL[o.source_provider] || o.source_provider)}</span>
      </div>
      <div class="detail-line">${valueLine}</div>
      <div class="detail-line muted">วันที่ ${thaiDate(o.observation_date)} · บันทึกโดย ${escapeHtml(o.recorded_by)}</div>
      ${o.note ? `<div class="detail-line muted">หมายเหตุ: ${escapeHtml(o.note)}</div>` : ""}
      ${o.image_ref ? `<div class="detail-line"><a href="${escapeHtml(o.image_ref)}" target="_blank" rel="noopener">ดูรูปภาพ/ไฟล์อ้างอิง</a></div>` : ""}
    </div>
  `;
}

function mountSatViewer(unitId) {
  const host = document.getElementById("satViewer");
  if (!unitId) {
    host.innerHTML = `<div class="loading-line">เลือกแปลงด้านบนเพื่อดูกราฟ NDVI และภาพดาวเทียม</div>`;
    return;
  }
  AgroLinkSatViewer.mount(host, {
    get: AgroLinkAdminAPI.get, base: "/admin", unitId,
    emptyHint: "กดปุ่ม \"ดึง NDVI ย้อนหลัง 12 เดือน (ทุกแปลง)\" ด้านบนก่อน",
  });
}

async function loadObservations(unitId) {
  mountSatViewer(unitId);
  const el = document.getElementById("observationsSection");
  if (!unitId) {
    el.innerHTML = `<div class="loading-line">เลือกแปลงด้านบนเพื่อดูประวัติข้อมูล</div>`;
    return;
  }
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const rows = await AgroLinkAdminAPI.get(`/admin/satellite-observations?unit_id=${unitId}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ยังไม่มีข้อมูลของแปลงนี้ — ใช้ฟอร์มด้านบนเพื่อบันทึกรายการแรก</div>`
      : rows.map(observationCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("observationSubmitBtn").addEventListener("click", async () => {
  const unitId = document.getElementById("unitSelect").value;
  const observationDate = document.getElementById("observationDateInput").value;
  const observationType = document.getElementById("observationTypeSelect").value;
  const sourceProvider = document.getElementById("sourceProviderSelect").value;
  const valueNumeric = document.getElementById("valueNumericInput").value;
  const valueLabel = document.getElementById("valueLabelInput").value.trim();
  const imageRef = document.getElementById("imageRefInput").value.trim();
  const recordedBy = document.getElementById("recordedByInput").value.trim();
  const note = document.getElementById("noteInput").value.trim();

  if (!unitId || !observationDate || !observationType || !recordedBy) {
    toast("กรุณาเลือกแปลง วันที่ ประเภทข้อมูล และกรอกชื่อผู้บันทึก", true);
    return;
  }
  if (!valueNumeric && !valueLabel) {
    toast("กรุณากรอกค่าตัวเลขหรือค่าป้ายกำกับอย่างน้อยหนึ่งอย่าง", true);
    return;
  }

  const payload = {
    unit_id: unitId,
    observation_date: observationDate,
    observation_type: observationType,
    source_provider: sourceProvider,
    value_numeric: valueNumeric ? Number(valueNumeric) : undefined,
    value_label: valueLabel || undefined,
    image_ref: imageRef || undefined,
    note: note || undefined,
    recorded_by: recordedBy,
  };

  const btn = document.getElementById("observationSubmitBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post("/admin/satellite-observations", payload);
    toast("บันทึกข้อมูลเรียบร้อยแล้ว");
    document.getElementById("valueNumericInput").value = "";
    document.getElementById("valueLabelInput").value = "";
    document.getElementById("imageRefInput").value = "";
    document.getElementById("noteInput").value = "";
    await loadObservations(unitId);
  } catch (err) {
    const reason = (err.body && err.body.error) || err.message;
    toast("บันทึกไม่สำเร็จ: " + reason, true);
  } finally {
    btn.disabled = false;
  }
});

// P7 ของ RAP-T readiness roadmap — ดู backend/src/lib/sentinelHub.js และ
// POST /admin/satellite-observations/sync-sentinel ใน admin.js สำหรับที่มา/
// ข้อจำกัด (ยังไม่เคยทดสอบกับบัญชี Sentinel Hub จริง เพราะตอนเขียนยังไม่มี
// บัญชี — ข้อความ error ด้านล่างจึงครอบคลุมเผื่อกรณีที่ยังไม่เคยเจอจริงด้วย)
const SENTINEL_SYNC_ERROR_TH = {
  sentinelhub_not_configured: "ยังไม่ได้ตั้งค่า SENTINELHUB_CLIENT_ID/SECRET บน Render — ดูขั้นตอนใน DEPLOY.md",
  production_unit_not_found: "ไม่พบแปลงนี้ในระบบ",
  no_cloud_free_imagery_found: "ไม่พบภาพถ่ายดาวเทียมที่แปลงปลอดเมฆอย่างน้อย 60% ในช่วง 60 วันที่ผ่านมา (ไม่ใช่ข้อผิดพลาดของระบบ ลองใหม่ภายหลังได้)",
  sentinelhub_request_failed: "เชื่อมต่อ Sentinel Hub ไม่สำเร็จ (อาจเป็นปัญหาชั่วคราวของผู้ให้บริการ หรือ Client ID/Secret ไม่ถูกต้อง)",
};

document.getElementById("sentinelSyncBtn").addEventListener("click", async () => {
  const unitId = document.getElementById("unitSelect").value;
  const resultEl = document.getElementById("sentinelSyncResult");
  if (!unitId) {
    toast("กรุณาเลือกแปลงด้านบนก่อน", true);
    return;
  }
  const btn = document.getElementById("sentinelSyncBtn");
  btn.disabled = true;
  resultEl.textContent = "กำลังดึงข้อมูลจาก Sentinel Hub…";
  try {
    const observation = await AgroLinkAdminAPI.post("/admin/satellite-observations/sync-sentinel", { unit_id: unitId });
    resultEl.textContent = `ดึงสำเร็จ — NDVI เฉลี่ย ${Number(observation.value_numeric).toFixed(4)} (วันที่ ${thaiDate(observation.observation_date)})`;
    toast("ดึงค่า NDVI จาก Sentinel Hub สำเร็จ");
    await loadObservations(unitId);
  } catch (err) {
    const code = err.body && err.body.error;
    const reason = SENTINEL_SYNC_ERROR_TH[code] || (err.body && err.body.error) || err.message;
    resultEl.textContent = "";
    toast("ดึงข้อมูลไม่สำเร็จ: " + reason, true);
  } finally {
    btn.disabled = false;
  }
});

// T69-10-239: ดึง NDVI ย้อนหลัง 12 เดือนของทุกแปลง ทีละแปลง (เรียก
// POST /admin/satellite-observations/sync-sentinel-series ทีละครั้ง เพื่อไม่ให้
// คำขอเดียวยาวเกินเวลาของ Render) แล้วสรุปผลให้ดู
document.getElementById("sentinelSeriesBtn").addEventListener("click", async () => {
  const btn = document.getElementById("sentinelSeriesBtn");
  const resultEl = document.getElementById("sentinelSyncResult");
  if (!unitCache.length) { toast("ยังไม่มีแปลงในระบบ", true); return; }
  if (!confirm(`ดึง NDVI ย้อนหลัง 12 เดือนของแปลงทั้งหมด ${unitCache.length} แปลง? ใช้เวลาประมาณ ${Math.ceil(unitCache.length * 20 / 60)} นาที`)) return;
  btn.disabled = true;
  let ok = 0, points = 0, failed = 0;
  const failures = [];
  for (let i = 0; i < unitCache.length; i += 1) {
    const u = unitCache[i];
    resultEl.textContent = `กำลังดึงแปลงที่ ${i + 1}/${unitCache.length} … (สำเร็จ ${ok} แปลง ได้ ${points} วันที่ภาพ)`;
    try {
      const r = await AgroLinkAdminAPI.post("/admin/satellite-observations/sync-sentinel-series", { unit_id: u.unit_id, months: 12 });
      ok += 1; points += r.saved;
    } catch (err) {
      failed += 1;
      const code = err.body && err.body.error;
      failures.push(`${u.farmer_name || u.unit_id}: ${SENTINEL_SYNC_ERROR_TH[code] || code || err.message}`);
    }
  }
  resultEl.textContent = `เสร็จแล้ว — สำเร็จ ${ok}/${unitCache.length} แปลง ได้ข้อมูล NDVI ปลอดเมฆรวม ${points} วันที่ภาพ` + (failed ? ` · ไม่สำเร็จ ${failed} แปลง: ${failures.slice(0, 3).join(" | ")}` : "");
  toast("ดึง NDVI ย้อนหลังเสร็จแล้ว");
  btn.disabled = false;
  const sel = document.getElementById("unitSelect").value;
  if (sel) await loadObservations(sel);
});

async function initSatelliteObservations() {
  await loadUnits();
}

// ============================================================
// น้ำ/ความเสี่ยงภูมิอากาศ (Agri-Map) — P3 ของ RAP-T readiness roadmap, ดู
// backend/db/grant_agrimap_water_climate_adapter.sql สำหรับที่มา/ข้อจำกัด
// (ป้อนด้วยมือโดย Platform Ops จนกว่าจะมี API จริงจาก LDD/กรมชลประทาน).
// province_code/district_code ใช้ชุดรหัส TH_PROVINCES/TH_DISTRICTS เดียวกับ
// identity.farmer (ไม่ใช่ registry.province) — จึงเติม dropdown จาก
// TH_PROVINCES/TH_DISTRICTS ที่โหลดอยู่แล้วบนหน้านี้ เหมือนกับตัวกรอง
// จังหวัด/อำเภอของรายชื่อเกษตรกรด้านบน แทนการเรียก /admin/provinces
// ============================================================
const AGRIMAP_RISK_TYPE_LABEL = {
  water_level: "ระดับน้ำ", flood_risk: "เสี่ยงน้ำท่วม", drought_risk: "เสี่ยงภัยแล้ง",
  rainfall_forecast: "พยากรณ์ฝน", irrigation_schedule: "แผนส่งน้ำชลประทาน",
  soil_water_suitability: "ความเหมาะสมดิน-น้ำ (Agri-Map)", other: "อื่นๆ",
};
const AGRIMAP_SEVERITY_LABEL = {
  info: "ทราบไว้", low: "ต่ำ", medium: "กลาง", high: "สูง", critical: "วิกฤต",
};
const AGRIMAP_SOURCE_LABEL = {
  manual: "ป้อนด้วยมือ", agri_map_ldd: "Agri-Map (กรมพัฒนาที่ดิน)",
  rid_water_data: "กรมชลประทาน", other: "อื่นๆ",
};
const AGRIMAP_SEVERITY_BADGE_CLASS = {
  critical: "status-rejected", high: "status-rejected",
  medium: "status-pending", low: "status-active", info: "status-active",
};

const agrimapProvinceSelectEl = document.getElementById("agrimapProvinceSelect");
TH_PROVINCES.forEach(([code, name]) => {
  const opt = document.createElement("option");
  opt.value = code;
  opt.textContent = name;
  agrimapProvinceSelectEl.appendChild(opt);
});

const agrimapDistrictSelectEl = document.getElementById("agrimapDistrictSelect");
function populateAgrimapDistrictOptions(provinceCode) {
  agrimapDistrictSelectEl.innerHTML = `<option value="">ทั้งจังหวัด</option>`;
  if (!provinceCode) return;
  TH_DISTRICTS.filter(([, , pCode]) => pCode === provinceCode).forEach(([code, name]) => {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = name;
    agrimapDistrictSelectEl.appendChild(opt);
  });
}
agrimapProvinceSelectEl.addEventListener("change", () => {
  populateAgrimapDistrictOptions(agrimapProvinceSelectEl.value);
});

function agrimapAreaLabel(o) {
  const province = TH_PROVINCES.find(([code]) => code === o.province_code);
  const provinceName = province ? province[1] : o.province_code;
  if (!o.district_code) return provinceName;
  const district = TH_DISTRICTS.find(([code]) => code === o.district_code);
  const districtName = district ? district[1] : o.district_code;
  return `${districtName}, ${provinceName}`;
}

function agrimapObservationCard(o) {
  const badgeClass = AGRIMAP_SEVERITY_BADGE_CLASS[o.severity_level] || "status-active";
  const severityLabel = o.severity_level ? (AGRIMAP_SEVERITY_LABEL[o.severity_level] || o.severity_level) : null;
  const valueLine = o.value_numeric !== null && o.value_numeric !== undefined
    ? `ค่า: <strong>${Number(o.value_numeric).toLocaleString("th-TH", { maximumFractionDigits: 2 })}</strong>`
    : (o.value_label ? `ค่า: <strong>${escapeHtml(o.value_label)}</strong>` : "");
  const isActive = !o.valid_until || new Date(o.valid_until) >= new Date(new Date().toDateString());
  return `
    <div class="item-card" data-observation-id="${o.observation_id}">
      <div class="row">
        <span class="title">${escapeHtml(o.headline_th)}</span>
        ${severityLabel ? `<span class="badge ${badgeClass}">${escapeHtml(severityLabel)}</span>` : ""}
      </div>
      <div class="detail-line">${escapeHtml(AGRIMAP_RISK_TYPE_LABEL[o.risk_type] || o.risk_type)} · ${escapeHtml(agrimapAreaLabel(o))}</div>
      ${valueLine ? `<div class="detail-line">${valueLine}</div>` : ""}
      ${o.detail_th ? `<div class="detail-line muted">${escapeHtml(o.detail_th)}</div>` : ""}
      <div class="detail-line muted">
        มีผลตั้งแต่ ${thaiDate(o.valid_from)}${o.valid_until ? ` ถึง ${thaiDate(o.valid_until)}` : " (ต่อเนื่อง)"} ·
        แหล่งข้อมูล ${escapeHtml(AGRIMAP_SOURCE_LABEL[o.source_provider] || o.source_provider)} · บันทึกโดย ${escapeHtml(o.recorded_by)}
      </div>
      ${isActive ? `<button type="button" class="btn btn-ghost agrimap-close-btn" data-observation-id="${o.observation_id}" style="margin-top:6px;">ปิดคำเตือนนี้</button>` : ""}
    </div>
  `;
}

async function loadAgrimapObservations() {
  const el = document.getElementById("agrimapObservationsSection");
  const activeOnly = document.getElementById("agrimapShowActiveOnlyCheckbox").checked;
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const params = new URLSearchParams();
    if (activeOnly) params.set("active_only", "true");
    const rows = await AgroLinkAdminAPI.get(`/admin/agrimap-observations?${params.toString()}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ไม่มีคำเตือนตามเงื่อนไขที่เลือก</div>`
      : rows.map(agrimapObservationCard).join("");
    el.querySelectorAll(".agrimap-close-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await AgroLinkAdminAPI.patch(`/admin/agrimap-observations/${btn.dataset.observationId}/close`, {});
          toast("ปิดคำเตือนเรียบร้อยแล้ว");
          await loadAgrimapObservations();
        } catch (err) {
          const reason = (err.body && err.body.error) || err.message;
          toast("ปิดคำเตือนไม่สำเร็จ: " + reason, true);
          btn.disabled = false;
        }
      });
    });
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}
document.getElementById("agrimapShowActiveOnlyCheckbox").addEventListener("change", () => loadAgrimapObservations());

document.getElementById("agrimapSubmitBtn").addEventListener("click", async () => {
  const provinceCode = agrimapProvinceSelectEl.value;
  const districtCode = agrimapDistrictSelectEl.value;
  const riskType = document.getElementById("agrimapRiskTypeSelect").value;
  const severityLevel = document.getElementById("agrimapSeveritySelect").value;
  const headline = document.getElementById("agrimapHeadlineInput").value.trim();
  const detail = document.getElementById("agrimapDetailInput").value.trim();
  const valueNumeric = document.getElementById("agrimapValueNumericInput").value;
  const valueLabel = document.getElementById("agrimapValueLabelInput").value.trim();
  const validFrom = document.getElementById("agrimapValidFromInput").value;
  const validUntil = document.getElementById("agrimapValidUntilInput").value;
  const sourceProvider = document.getElementById("agrimapSourceSelect").value;
  const recordedBy = document.getElementById("agrimapRecordedByInput").value.trim();

  if (!provinceCode || !riskType || !headline || !recordedBy) {
    toast("กรุณาเลือกจังหวัด ประเภทข้อมูล และกรอกข้อความแจ้งเตือนกับชื่อผู้บันทึก", true);
    return;
  }

  const payload = {
    province_code: provinceCode,
    district_code: districtCode || undefined,
    risk_type: riskType,
    severity_level: severityLevel || undefined,
    headline_th: headline,
    detail_th: detail || undefined,
    value_numeric: valueNumeric ? Number(valueNumeric) : undefined,
    value_label: valueLabel || undefined,
    valid_from: validFrom || undefined,
    valid_until: validUntil || undefined,
    source_provider: sourceProvider || undefined,
    recorded_by: recordedBy,
  };

  const btn = document.getElementById("agrimapSubmitBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post("/admin/agrimap-observations", payload);
    toast("บันทึกคำเตือนเรียบร้อยแล้ว");
    document.getElementById("agrimapHeadlineInput").value = "";
    document.getElementById("agrimapDetailInput").value = "";
    document.getElementById("agrimapValueNumericInput").value = "";
    document.getElementById("agrimapValueLabelInput").value = "";
    document.getElementById("agrimapValidFromInput").value = "";
    document.getElementById("agrimapValidUntilInput").value = "";
    await loadAgrimapObservations();
  } catch (err) {
    const reason = (err.body && err.body.error) || err.message;
    toast("บันทึกไม่สำเร็จ: " + reason, true);
  } finally {
    btn.disabled = false;
  }
});

async function initAgrimap() {
  await loadAgrimapObservations();
}

// ============================================================
// รายการสินค้า/บริการแนะนำ (เดิมอยู่ที่ featured-listings.html/
// js/featured-listings.js แยกหน้า — รวมเข้ามาที่นี่)
// ============================================================
const PRODUCT_CATEGORY_LABEL = {
  fertilizer_hormone: "ปุ๋ย",
  hormone: "ฮอร์โมน",
  chemical_pesticide: "สารเคมี",
  equipment: "อุปกรณ์",
  seafood: "อาหารทะเล",
  chicken: "ไก่",
  pork: "หมู",
  vegetable_fruit: "ผัก/ผลไม้",
  egg: "ไข่ไก่",
  packaging: "บรรจุภัณฑ์",
  produce: "ผลผลิตทางการเกษตร (สหกรณ์)",
  processed_good: "สินค้าแปรรูป (สหกรณ์)",
  other: "อื่นๆ",
};
const SERVICE_TYPE_LABEL = {
  land_preparation: "เตรียมดิน", harvesting: "เก็บเกี่ยว", pest_control: "พ่นยา/กำจัดศัตรูพืช",
  transport: "ขนส่ง", drying_storage: "ลานตาก/จัดเก็บ", fertilizer_mixing: "ผสมปุ๋ยสั่งตัด",
  straw_processing: "อัดเม็ด/อัดก้อนฟางข้าว", other: "อื่นๆ",
};

// A listing is "currently featured" only if is_featured AND (no expiry OR
// expiry still in the future) — same live-expiry logic as the backend's
// GET /farmer/products / GET /farmer/machinery-providers, so this admin
// view never shows a stale "แนะนำ" badge for something that already
// silently stopped being featured.
function isCurrentlyFeatured(row) {
  if (!row.is_featured) return false;
  if (!row.featured_until) return true;
  return new Date(row.featured_until).getTime() > Date.now();
}

function featuredActionsHtml(kind, row) {
  const featured = isCurrentlyFeatured(row);
  if (featured) {
    return `
      <div class="detail-line muted">แนะนำถึง: ${row.featured_until ? thaiDateTime(row.featured_until) : "ไม่มีกำหนด"}</div>
      <button type="button" class="btn btn-decline btn-sm" data-unfeature="${kind}" data-id="${row.listing_id}">ยกเลิกแนะนำ</button>
    `;
  }
  return `
    <div class="detail-line" style="display:flex; gap:8px; align-items:center;">
      <label for="days-${kind}-${row.listing_id}" style="font-size:12px; color:var(--gray-500);">จำนวนวัน</label>
      <input type="number" id="days-${kind}-${row.listing_id}" value="30" min="1" step="1" style="width:80px; padding:6px 8px;" />
      <button type="button" class="btn btn-approve btn-sm" data-feature="${kind}" data-id="${row.listing_id}">ตั้งเป็นแนะนำ</button>
    </div>
  `;
}

function productCard(row) {
  const featured = isCurrentlyFeatured(row);
  return `
    <div class="item-card" data-listing-id="${row.listing_id}">
      <div class="row">
        <span class="title">${escapeHtml(row.product_name)}${row.brand ? " — " + escapeHtml(row.brand) : ""}</span>
        <span class="badge ${featured ? "status-active" : "status-pending"}">${featured ? "⭐ แนะนำอยู่" : "ยังไม่แนะนำ"}</span>
      </div>
      <div class="detail-line muted">${escapeHtml(row.org_name)} (${escapeHtml(row.org_type)}) · ${escapeHtml(PRODUCT_CATEGORY_LABEL[row.category] || row.category)}</div>
      <div class="detail-line">ราคา ${Number(row.unit_price).toLocaleString("th-TH")} ${escapeHtml(row.price_unit)} · ${row.is_active ? "ยังขายอยู่" : "ปิดการขายแล้ว"}</div>
      ${featuredActionsHtml("product", row)}
    </div>
  `;
}

function serviceCard(row) {
  const featured = isCurrentlyFeatured(row);
  return `
    <div class="item-card" data-listing-id="${row.listing_id}">
      <div class="row">
        <span class="title">${escapeHtml(row.description || row.service_key || row.service_type)}</span>
        <span class="badge ${featured ? "status-active" : "status-pending"}">${featured ? "⭐ แนะนำอยู่" : "ยังไม่แนะนำ"}</span>
      </div>
      <div class="detail-line muted">${escapeHtml(row.org_name)} (${escapeHtml(row.org_type)}) · ${escapeHtml(SERVICE_TYPE_LABEL[row.service_type] || row.service_type)}</div>
      <div class="detail-line">ราคา ${Number(row.unit_price).toLocaleString("th-TH")} ${escapeHtml(row.price_unit)} · ${row.is_active ? "ให้บริการอยู่" : "ปิดให้บริการแล้ว"}</div>
      ${featuredActionsHtml("service", row)}
    </div>
  `;
}

async function loadProductListings() {
  const el = document.getElementById("productListingsSection");
  const category = document.getElementById("productCategoryFilter").value;
  const featured = document.getElementById("productFeaturedFilter").value;
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (featured) params.set("featured", featured);
    const qs = params.toString();
    const rows = await AgroLinkAdminAPI.get(`/admin/product-listings${qs ? "?" + qs : ""}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ไม่พบสินค้าตามเงื่อนไขที่เลือก</div>`
      : rows.map(productCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadServiceListings() {
  const el = document.getElementById("serviceListingsSection");
  const serviceType = document.getElementById("serviceTypeFilter").value;
  const featured = document.getElementById("serviceFeaturedFilter").value;
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const params = new URLSearchParams();
    if (serviceType) params.set("service_type", serviceType);
    if (featured) params.set("featured", featured);
    const qs = params.toString();
    const rows = await AgroLinkAdminAPI.get(`/admin/service-listings${qs ? "?" + qs : ""}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ไม่พบบริการตามเงื่อนไขที่เลือก</div>`
      : rows.map(serviceCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("productCategoryFilter").addEventListener("change", loadProductListings);
document.getElementById("productFeaturedFilter").addEventListener("change", loadProductListings);
document.getElementById("serviceTypeFilter").addEventListener("change", loadServiceListings);
document.getElementById("serviceFeaturedFilter").addEventListener("change", loadServiceListings);

document.getElementById("productListingsSection").addEventListener("click", async (e) => {
  const featureBtn = e.target.closest("[data-feature]");
  const unfeatureBtn = e.target.closest("[data-unfeature]");
  if (featureBtn) {
    const id = featureBtn.dataset.id;
    const daysInput = document.getElementById(`days-product-${id}`);
    const days = Number(daysInput.value) || 30;
    featureBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/product-listings/${id}/feature`, { days });
      toast("ตั้งเป็นสินค้าแนะนำเรียบร้อยแล้ว");
      await loadProductListings();
    } catch (err) {
      toast("ทำรายการไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      featureBtn.disabled = false;
    }
  } else if (unfeatureBtn) {
    const id = unfeatureBtn.dataset.id;
    unfeatureBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/product-listings/${id}/unfeature`, {});
      toast("ยกเลิกการแนะนำแล้ว");
      await loadProductListings();
    } catch (err) {
      toast("ทำรายการไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      unfeatureBtn.disabled = false;
    }
  }
});

document.getElementById("serviceListingsSection").addEventListener("click", async (e) => {
  const featureBtn = e.target.closest("[data-feature]");
  const unfeatureBtn = e.target.closest("[data-unfeature]");
  if (featureBtn) {
    const id = featureBtn.dataset.id;
    const daysInput = document.getElementById(`days-service-${id}`);
    const days = Number(daysInput.value) || 30;
    featureBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/service-listings/${id}/feature`, { days });
      toast("ตั้งเป็นบริการแนะนำเรียบร้อยแล้ว");
      await loadServiceListings();
    } catch (err) {
      toast("ทำรายการไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      featureBtn.disabled = false;
    }
  } else if (unfeatureBtn) {
    const id = unfeatureBtn.dataset.id;
    unfeatureBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/service-listings/${id}/unfeature`, {});
      toast("ยกเลิกการแนะนำแล้ว");
      await loadServiceListings();
    } catch (err) {
      toast("ทำรายการไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      unfeatureBtn.disabled = false;
    }
  }
});

async function initFeaturedListings() {
  await Promise.all([loadProductListings(), loadServiceListings()]);
}

// ============================================================
// รวมออเดอร์ประมูลร่วมของสหกรณ์ (เดิมอยู่ที่ group-buys.html/
// js/group-buys.js แยกหน้า — รวมเข้ามาที่นี่)
// ============================================================
const GROUP_BUY_CATEGORY_LABEL_TH = {
  input_product: "ปัจจัยการผลิต",
  produce: "ผลผลิตทางการเกษตร",
  processed_good: "สินค้าแปรรูป",
  machinery_service: "บริการเครื่องจักรกล",
  feed_material: "วัตถุดิบอาหารสัตว์",
  other: "อื่นๆ",
};
const GROUP_BUY_STATUS_LABEL_TH = {
  collecting: "กำลังรวบรวมความต้องการ",
  converted: "แปลงเป็นประมูลแล้ว",
  cancelled: "ยกเลิกแล้ว",
};
const GROUP_BUY_STATUS_BADGE_CLASS = {
  collecting: "status-active",
  converted: "status-approved",
  cancelled: "status-declined",
};

function groupBuyProgressLine(gb) {
  const total = Number(gb.total_requested_qty || 0).toLocaleString("th-TH");
  const unit = escapeHtml(gb.target_unit || "หน่วย");
  if (gb.min_total_qty) {
    const min = Number(gb.min_total_qty).toLocaleString("th-TH");
    return `ยอดรวมตอนนี้ ${total} / ขั้นต่ำที่ตั้งไว้ ${min} ${unit}`;
  }
  return `ยอดรวมตอนนี้ ${total} ${unit}`;
}

function groupBuyCard(gb) {
  const badgeClass = GROUP_BUY_STATUS_BADGE_CLASS[gb.status] || "status-pending";
  const readyToConvert = gb.status === "collecting"
    && (new Date(gb.closes_at).getTime() <= Date.now() || (gb.min_total_qty && Number(gb.total_requested_qty) >= Number(gb.min_total_qty)));

  return `
    <div class="item-card" data-group-buy-id="${gb.group_buy_id}">
      <div class="row">
        <span class="title">${escapeHtml(gb.product_description)}</span>
        <span class="badge ${badgeClass}">${escapeHtml(GROUP_BUY_STATUS_LABEL_TH[gb.status] || gb.status)}</span>
      </div>
      <div class="detail-line muted">${escapeHtml(GROUP_BUY_CATEGORY_LABEL_TH[gb.category] || gb.category)} · เปิดโดย ${escapeHtml(gb.initiator_org_name || "-")} · ${gb.participant_count || 0} สหกรณ์เข้าร่วม</div>
      <div class="detail-line" style="font-weight:700;">${groupBuyProgressLine(gb)}</div>
      ${gb.spec_code ? `<div class="detail-line">📐 สเปก ${escapeHtml(gb.spec_code)} v${gb.spec_version} — ${escapeHtml(gb.spec_name || "")}</div>` : ""}
      <div class="detail-line muted">ปิดรับสมัครภายใน ${thaiDateTime(gb.closes_at)}${readyToConvert ? " — พร้อมแปลงเป็นประมูลแล้ว" : ""}</div>
      ${gb.status === "converted" ? `<div class="detail-line muted">สหกรณ์หัวขบวน: ${escapeHtml(gb.lead_org_name || "-")}${gb.pricing_mode ? ` · ${gb.pricing_mode === "split" ? "ราคากลาง + ค่าขนส่งแยก (Mode A)" : "ราคาส่งถึงรายปลายทาง (Mode B)"}` : ""}${gb.award_strategy === "multi" ? " · ผู้ขายหลายราย" : ""}${gb.seller_fee_percent != null ? ` · ค่าธรรมเนียมการขาย ${Number(gb.seller_fee_percent)}% (ล็อกแล้ว · ${escapeHtml({ round: "รายรอบ", category: "รายหมวด", default: "ค่าเริ่มต้น" }[gb.seller_fee_source] || "")})` : ""}</div>` : ""}
      ${gb.status === "collecting" ? `
        <div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-toggle-convert-form="${gb.group_buy_id}">แปลงเป็นประมูล (เลือกสหกรณ์หัวขบวน)</button>
        </div>
        <div data-convert-form-container="${gb.group_buy_id}" style="display:none; margin-top:10px;"></div>
      ` : ""}
    </div>
  `;
}

async function loadGroupBuys() {
  const el = document.getElementById("groupBuyListSection");
  const status = document.getElementById("groupBuyStatusFilter").value;
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const qs = status ? `?status=${status}` : "";
    const rows = await AgroLinkAdminAPI.get(`/admin/group-buys${qs}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ไม่พบรอบตามเงื่อนไขที่เลือก</div>`
      : rows.map(groupBuyCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function convertFormHtml(groupBuyId, participants, detail) {
  const joined = participants.filter((p) => p.status === "joined");
  const currentSpecId = detail && detail.groupBuy ? detail.groupBuy.spec_id : null;
  const recv = (r) => (r && window.AgroLinkGroupBuyUI ? `<br><span style="color:#667085;">⏰ ${escapeHtml(AgroLinkGroupBuyUI.receivingText(r))}</span>` : "");
  const specOptions = activeSpecsCache.map((sp) => `<option value="${sp.spec_id}"${sp.spec_id === currentSpecId ? " selected" : ""}>${escapeHtml(sp.spec_code)} v${sp.version} — ${escapeHtml(sp.name)}</option>`).join("");
  const keepRetired = detail && detail.spec && detail.spec.status !== "active"
    ? `<option value="${detail.spec.spec_id}" selected>${escapeHtml(detail.spec.spec_code)} v${detail.spec.version} — ${escapeHtml(detail.spec.name)} (เลิกใช้แล้ว — ใช้ต่อได้)</option>` : "";
  const missing = joined.filter((p) => !p.delivery_address || !p.delivery_province);
  // ผู้ซื้อทุกรายพร้อมที่อยู่จัดส่ง — จะแสดงในประกาศให้ผู้ขาย/ผู้ขนส่งเห็น
  const buyersTable = `
    <div style="overflow-x:auto; margin-bottom:10px;"><table style="width:100%; border-collapse:collapse; font-size:13px;">
      <thead><tr><th style="text-align:left; padding:6px;">ผู้ซื้อ</th><th style="text-align:left; padding:6px;">ที่อยู่จัดส่ง</th><th style="text-align:left; padding:6px;">ผู้ติดต่อ</th><th style="text-align:right; padding:6px;">ปริมาณ</th></tr></thead>
      <tbody>${joined.map((p) => `<tr>
        <td style="padding:6px; border-top:1px solid #eee;">${escapeHtml(p.org_name)}</td>
        <td style="padding:6px; border-top:1px solid #eee;">${p.delivery_address ? `${escapeHtml(p.delivery_address)} จ.${escapeHtml(p.delivery_province || "")}${recv(p.receiving_snapshot)}` : '<strong style="color:#b42318;">ยังไม่แจ้ง</strong>'}</td>
        <td style="padding:6px; border-top:1px solid #eee;">${escapeHtml(p.contact_name || "-")} ${escapeHtml(p.contact_phone || "")}</td>
        <td style="padding:6px; border-top:1px solid #eee; text-align:right;">${Number(p.requested_qty).toLocaleString("th-TH")}</td></tr>`).join("")}</tbody>
    </table></div>
    ${missing.length ? `<div class="empty-state" style="margin-bottom:10px;">ยังแปลงไม่ได้: ${missing.length} สหกรณ์ยังไม่แจ้งที่อยู่จัดส่ง (ราคาประมูลเป็นราคาส่งถึงผู้ซื้อแต่ละราย) — แจ้งให้สหกรณ์กรอกที่ "รอบของฉัน"</div>` : ""}`;
  const options = joined
    .map((p) => `<option value="${p.org_id}">${escapeHtml(p.org_name)} (${Number(p.requested_qty).toLocaleString("th-TH")})</option>`)
    .join("");
  return `
    <div class="panel">
      ${buyersTable}
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="field full">
          <label for="leadOrgSelect-${groupBuyId}">สหกรณ์หัวขบวน (ผู้ประสานงาน/ยืนยันแผนกลุ่มหลังประมูล — ตลาดปิดอัตโนมัติตามเวลาที่ตั้ง หัวขบวนปิดก่อนไม่ได้ · ทุกสหกรณ์ได้ใบสั่งซื้อ ใบส่งสินค้า และใบแจ้งหนี้ของตนเอง)</label>
          <select id="leadOrgSelect-${groupBuyId}">${options}</select>
        </div>
        <div class="field full">
          <label for="convertSpec-${groupBuyId}">สเปกกลางที่ใช้ประมูล (ผู้ขายเสนอราคาตามสเปกนี้ · พิมพ์ลงใบส่งสินค้าเพื่อตรวจรับ)</label>
          <select id="convertSpec-${groupBuyId}">${keepRetired}<option value=""${currentSpecId ? "" : " selected"}>— ไม่ผูกสเปก —</option>${specOptions}</select>
        </div>
        <div class="field">
          <label for="convertStartsAt-${groupBuyId}">วัน-เวลาเริ่มรับราคา (ประกาศล่วงหน้าได้ — เว้นว่าง = เริ่มทันที)</label>
          <input type="datetime-local" id="convertStartsAt-${groupBuyId}" />
        </div>
        <div class="field">
          <label for="convertDuration-${groupBuyId}">เปิดให้เสนอราคานานเท่าไรจึงปิดตลาด</label>
          <select id="convertDuration-${groupBuyId}" data-convert-duration="${groupBuyId}">
            <option value="15">15 นาที</option>
            <option value="30">30 นาที</option>
            <option value="60" selected>1 ชั่วโมง</option>
            <option value="120">2 ชั่วโมง</option>
            <option value="240">4 ชั่วโมง</option>
            <option value="1440">1 วัน</option>
            <option value="4320">3 วัน</option>
            <option value="10080">7 วัน</option>
            <option value="custom-minutes">กำหนดเอง (นาที)</option>
            <option value="custom-datetime">กำหนดวัน-เวลาปิดเอง</option>
          </select>
        </div>
        <div class="field" id="convertCustomMinutesWrap-${groupBuyId}" style="display:none;">
          <label for="convertCustomMinutes-${groupBuyId}">จำนวนนาที (5 นาที ถึง 30 วัน)</label>
          <input type="number" min="5" max="43200" step="1" id="convertCustomMinutes-${groupBuyId}" data-convert-duration="${groupBuyId}" placeholder="เช่น 45" />
        </div>
        <div class="field" id="convertClosesAtWrap-${groupBuyId}" style="display:none;">
          <label for="convertClosesAt-${groupBuyId}">วัน-เวลาปิดรับราคา</label>
          <input type="datetime-local" id="convertClosesAt-${groupBuyId}" data-convert-duration="${groupBuyId}" />
        </div>
        <div class="field full">
          <div class="detail-line muted" id="convertClosePreview-${groupBuyId}">ปิดตลาดอัตโนมัติ 1 ชั่วโมงหลังเริ่มรับราคา</div>
        </div>
        <div class="field">
          <label for="convertApprovalHours-${groupBuyId}">เวลาให้ผู้ซื้ออนุมัติต้นทุนหลังปิดตลาด</label>
          <select id="convertApprovalHours-${groupBuyId}">
            <option value="24">24 ชั่วโมง</option>
            <option value="48" selected>48 ชั่วโมง</option>
            <option value="72">72 ชั่วโมง</option>
            <option value="168">7 วัน</option>
          </select>
        </div>
        <div class="field">
          <label for="convertAwardStrategy-${groupBuyId}">การจัดสรรผู้ขาย</label>
          <select id="convertAwardStrategy-${groupBuyId}">
            <option value="single" selected>ผู้ชนะรายเดียว (ต้นทุนรวมต่ำสุด รับทุกปลายทาง)</option>
            <option value="multi">ผู้ขายหลายราย หลายคลัง — ระบบคำนวณแผนต้นทุนรวมต่ำสุด (ต้องประมูลแบบปิด)</option>
          </select>
        </div>
        <div class="field">
          <label for="convertPricingMode-${groupBuyId}">รูปแบบราคา</label>
          <select id="convertPricingMode-${groupBuyId}">
            <option value="delivered" selected>Mode B — ราคาส่งถึงรายปลายทาง (รวมค่าขนส่ง)</option>
            <option value="split">Mode A — ราคาสินค้ากลาง + ค่าขนส่งแยกรายปลายทาง</option>
          </select>
        </div>
        <div class="field">
          <label for="convertSellerFee-${groupBuyId}">ค่าธรรมเนียมการขายรอบนี้ (%) — ผู้ขายจ่าย ผู้ซื้อไม่เห็น</label>
          <input type="number" min="0" max="20" step="0.01" id="convertSellerFee-${groupBuyId}" placeholder="เว้นว่าง = ${escapeHtml(sellerFeeDefaultText(detail && detail.groupBuy ? detail.groupBuy.category : null))}" />
        </div>
        <div class="field">
          <label for="convertBidVisibility-${groupBuyId}">รูปแบบการประมูล</label>
          <select id="convertBidVisibility-${groupBuyId}">
            <option value="sealed">ปิดราคาทั้งหมดจนกว่าจะปิดประมูล (แนะนำ)</option>
            <option value="live">เห็นราคาต่ำสุดปัจจุบันแบบเรียลไทม์</option>
          </select>
        </div>
      </div>
      <p style="font-size:12px; color:var(--gray-500); margin:0 0 8px;">ระหว่างรอเริ่ม ผู้ขายและผู้ให้บริการขนส่งที่เป็นสมาชิกเห็นประกาศ รายชื่อ ที่อยู่ และปริมาณของผู้ซื้อทุกราย · ผู้ขนส่งเสนอค่าขนส่งต่อปลายทางให้ผู้ขายเลือกไว้ล่วงหน้า</p>
      <button type="button" class="btn btn-primary btn-sm" data-submit-convert="${groupBuyId}" ${missing.length ? "disabled" : ""}>ยืนยันแปลงเป็นประกาศประมูล</button>
    </div>
  `;
}

// ระยะเวลาเปิดรับราคา: เลือกเป็นนาที (ปิดตลาด = เวลาเริ่ม + นาที) หรือกำหนดวัน-เวลาปิดเอง
function readConvertTiming(groupBuyId) {
  const choice = document.getElementById(`convertDuration-${groupBuyId}`).value;
  if (choice === "custom-datetime") {
    const v = document.getElementById(`convertClosesAt-${groupBuyId}`).value;
    const d = v ? new Date(v) : null;
    if (!d || Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return { error: "กรุณาเลือกวัน-เวลาปิดรับราคาในอนาคต" };
    return { closesAt: d };
  }
  const minutes = Number(choice === "custom-minutes" ? document.getElementById(`convertCustomMinutes-${groupBuyId}`).value : choice);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 43200) return { error: "ระยะเวลาเปิดรับราคาต้องอยู่ระหว่าง 5 นาที ถึง 30 วัน" };
  return { minutes };
}
function durationLabelTh(minutes) {
  if (minutes % 1440 === 0) return `${minutes / 1440} วัน`;
  if (minutes % 60 === 0) return `${minutes / 60} ชั่วโมง`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} ชั่วโมง ${minutes % 60} นาที`;
  return `${minutes} นาที`;
}
function refreshConvertPreview(groupBuyId) {
  const choice = document.getElementById(`convertDuration-${groupBuyId}`).value;
  document.getElementById(`convertCustomMinutesWrap-${groupBuyId}`).style.display = choice === "custom-minutes" ? "" : "none";
  document.getElementById(`convertClosesAtWrap-${groupBuyId}`).style.display = choice === "custom-datetime" ? "" : "none";
  const el = document.getElementById(`convertClosePreview-${groupBuyId}`);
  const t = readConvertTiming(groupBuyId);
  if (t.error) { el.textContent = t.error; return; }
  const startsV = document.getElementById(`convertStartsAt-${groupBuyId}`).value;
  const start = startsV ? new Date(startsV) : new Date();
  const close = t.closesAt || new Date(start.getTime() + t.minutes * 60e3);
  const fmt = (d) => d.toLocaleString("th-TH", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  el.textContent = t.minutes
    ? `เปิดรับราคา ${durationLabelTh(t.minutes)} · เริ่ม ${startsV ? fmt(start) : "ทันทีที่ยืนยัน"} · ปิดตลาดอัตโนมัติ ${startsV ? fmt(close) : `${durationLabelTh(t.minutes)}หลังยืนยัน`}`
    : `ปิดตลาดอัตโนมัติ ${fmt(close)}`;
}
document.getElementById("groupBuyListSection").addEventListener("input", (e) => {
  const el = e.target.closest("[data-convert-duration], [id^='convertStartsAt-']");
  if (!el) return;
  const id = el.dataset.convertDuration || el.id.replace("convertStartsAt-", "");
  refreshConvertPreview(id);
});
document.getElementById("groupBuyListSection").addEventListener("change", (e) => {
  const el = e.target.closest("[data-convert-duration]");
  if (el) refreshConvertPreview(el.dataset.convertDuration);
});

document.getElementById("groupBuyStatusFilter").addEventListener("change", loadGroupBuys);

document.getElementById("groupBuyListSection").addEventListener("click", async (e) => {
  const toggleBtn = e.target.closest("[data-toggle-convert-form]");
  const submitBtn = e.target.closest("[data-submit-convert]");

  if (toggleBtn) {
    const groupBuyId = toggleBtn.dataset.toggleConvertForm;
    const container = document.querySelector(`[data-convert-form-container="${groupBuyId}"]`);
    if (!container) return;
    const isHidden = container.style.display === "none";
    if (!isHidden) {
      container.style.display = "none";
      toggleBtn.textContent = "แปลงเป็นประมูล (เลือกสหกรณ์หัวขบวน)";
      const cardClose = toggleBtn.closest(".item-card");
      if (cardClose) cardClose.style.gridColumn = "";
      return;
    }
    container.style.display = "block";
    toggleBtn.textContent = "ยกเลิก";
    const card = toggleBtn.closest(".item-card");
    if (card) card.style.gridColumn = "1 / -1"; // ตารางผู้ซื้อ + ที่อยู่ต้องการพื้นที่เต็มแถว
    container.innerHTML = `<div class="loading-line">กำลังโหลดรายชื่อผู้เข้าร่วม…</div>`;
    try {
      const detail = await AgroLinkAdminAPI.get(`/admin/group-buys/${groupBuyId}`);
      if (!detail.participants.some((p) => p.status === "joined")) {
        container.innerHTML = `<div class="empty-state">ยังไม่มีสหกรณ์เข้าร่วมรอบนี้ — ยังแปลงเป็นประมูลไม่ได้</div>`;
        return;
      }
      await loadActiveSpecs();
      container.innerHTML = convertFormHtml(groupBuyId, detail.participants, detail);
      // ประมูลรวมออเดอร์ต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql)
      const sb = container.querySelector(`[data-submit-convert="${groupBuyId}"]`);
      if (sb && window.AgroLinkMarketTerms) {
        sb.insertAdjacentHTML("beforebegin", `<div style="margin:8px 0;"><div style="font-weight:700; margin-bottom:4px;">📏 มาตรฐานสินค้า (บังคับ — ผู้ขายเห็นพร้อมประกาศประมูล)</div><div data-convert-standards="${groupBuyId}"></div></div>`);
        const g = detail.groupBuy || {};
        AgroLinkMarketTerms.standardsPicker(container.querySelector(`[data-convert-standards="${groupBuyId}"]`),
          `category=${encodeURIComponent(g.category || "")}&text=${encodeURIComponent(g.product_description || "")}`);
      }
    } catch (err) {
      container.innerHTML = `<div class="empty-state">โหลดรายชื่อผู้เข้าร่วมไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    }
    return;
  }

  if (submitBtn) {
    const groupBuyId = submitBtn.dataset.submitConvert;
    const leadOrgId = document.getElementById(`leadOrgSelect-${groupBuyId}`).value;
    const startsAtValue = document.getElementById(`convertStartsAt-${groupBuyId}`).value;
    const startsAtDate = startsAtValue ? new Date(startsAtValue) : null;
    const timing = readConvertTiming(groupBuyId);
    if (timing.error) {
      toast(timing.error, true);
      return;
    }
    const bidVisibility = document.getElementById(`convertBidVisibility-${groupBuyId}`).value;
    if (!leadOrgId) {
      toast("กรุณาเลือกสหกรณ์หัวขบวน", true);
      return;
    }
    if (startsAtDate && Number.isNaN(startsAtDate.getTime())) {
      toast("วัน-เวลาเริ่มรับราคาไม่ถูกต้อง", true);
      return;
    }
    if (timing.closesAt && timing.closesAt.getTime() <= (startsAtDate || new Date()).getTime()) {
      toast("วัน-เวลาปิดรับราคาต้องหลังเวลาเริ่ม", true);
      return;
    }
    let std = {};
    const stdEl = document.querySelector(`[data-convert-standards="${groupBuyId}"]`);
    if (stdEl && window.AgroLinkMarketTerms) {
      try { std = await AgroLinkMarketTerms.readPicker(stdEl); } catch (e2) {
        toast(e2.message === "file_too_large" ? "ไฟล์มาตรฐานต้องไม่เกิน 5 MB" : AgroLinkMarketTerms.ERR_STANDARD, true);
        return;
      }
    }
    const previewText = document.getElementById(`convertClosePreview-${groupBuyId}`).textContent;
    if (!confirm(`ยืนยันแปลงรอบนี้เป็นประกาศประมูลซื้อ?\n${previewText}\nหลังจากนี้จะไม่มีสหกรณ์เข้าร่วมเพิ่มได้อีก`)) return;
    submitBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/group-buys/${groupBuyId}/convert`, {
        lead_org_id: leadOrgId,
        duration_minutes: timing.minutes || undefined,
        approval_hours: Number(document.getElementById(`convertApprovalHours-${groupBuyId}`).value),
        closes_at: timing.closesAt ? timing.closesAt.toISOString() : undefined,
        starts_at: startsAtDate ? startsAtDate.toISOString() : undefined,
        bid_visibility: bidVisibility,
        spec_id: document.getElementById(`convertSpec-${groupBuyId}`).value || null,
        seller_fee_percent: document.getElementById(`convertSellerFee-${groupBuyId}`).value.trim() || null,
        pricing_mode: document.getElementById(`convertPricingMode-${groupBuyId}`).value,
        award_strategy: document.getElementById(`convertAwardStrategy-${groupBuyId}`).value,
        ...std,
      });
      toast("แปลงเป็นประมูลเรียบร้อยแล้ว");
      await loadGroupBuys();
    } catch (err) {
      const code = (err.body && err.body.error) || err.message;
      const CONVERT_ERR_TH = {
        participants_missing_delivery_address: `สหกรณ์ยังไม่แจ้งที่อยู่จัดส่ง: ${((err.body && err.body.org_names) || []).join(", ")}`,
        invalid_starts_at: "วันเริ่มต้องไม่ใช่อดีต และไม่เกิน 90 วันข้างหน้า",
        closes_at_must_be_after_starts_at: "วันปิดต้องหลังวันเริ่ม",
        invalid_duration_minutes: "ระยะเวลาเปิดรับราคาต้องอยู่ระหว่าง 5 นาที ถึง 30 วัน",
        spec_not_active: "สเปกที่เลือกยังไม่เปิดใช้",
        invalid_seller_fee_percent: "ค่าธรรมเนียมการขายต้องอยู่ระหว่าง 0–20%",
        multi_seller_requires_sealed: "ผู้ขายหลายรายต้องเลือกรูปแบบประมูลแบบปิด",
        market_standard_required: "ต้องแนบมาตรฐานสินค้า (เลือกจากรายการ หรือแนบไฟล์)",
        invalid_standard_ids: "มาตรฐานที่เลือกไม่มีในคลังแล้ว — เปิดฟอร์มใหม่",
      };
      toast("แปลงเป็นประมูลไม่สำเร็จ: " + (CONVERT_ERR_TH[code] || code), true);
      submitBtn.disabled = false;
    }
  }
});

async function initGroupBuys() {
  await loadGroupBuys();
}

// ============================================================
// 📐 คลังสเปกกลาง (backend/src/routes/admin.js /admin/product-specs)
// ============================================================
let activeSpecsCache = [];
let specsCache = [];
async function loadActiveSpecs() {
  try {
    activeSpecsCache = (await AgroLinkAdminAPI.get("/admin/product-specs")).filter((sp) => sp.status === "active");
  } catch (err) {
    activeSpecsCache = [];
  }
}
const SPEC_STATUS = { draft: ["ฉบับร่าง", "status-pending"], active: ["เปิดใช้", "status-approved"], retired: ["เลิกใช้", "status-declined"] };
const SPEC_ERR_TH = {
  invalid_spec_code: "รหัสสเปกใช้ได้เฉพาะ A–Z 0–9 และ - (2–40 ตัว)",
  invalid_spec_name: "กรอกชื่อสเปก",
  invalid_unit: "กรอกหน่วยซื้อขาย",
  invalid_parameter_key: "รหัสคุณสมบัติต้องเป็น A–Z a–z 0–9 _ และไม่ซ้ำกัน",
  invalid_parameter: "กรอกชื่อคุณสมบัติให้ครบ",
  invalid_parameter_range: "ค่าต่ำสุดต้องไม่มากกว่าค่าสูงสุด",
  spec_code_exists: "มีรหัสสเปกนี้แล้ว — ใช้ \"ออกเวอร์ชันใหม่\" จากสเปกเดิม",
  spec_version_immutable: "เวอร์ชันที่เปิดใช้แล้วแก้ไม่ได้ — ออกเวอร์ชันใหม่",
  spec_draft_exists: "มีฉบับร่างของรหัสนี้อยู่แล้ว — แก้ฉบับร่างนั้นแทน",
  spec_parameters_required: "ต้องมีคุณสมบัติอย่างน้อย 1 รายการก่อนเปิดใช้",
  invalid_parameter_target: "ค่าเป้าหมายต้องอยู่ระหว่างค่าต่ำสุดและสูงสุด", invalid_parameter_method: "วิธีทดสอบยาวเกิน 100 ตัวอักษร",
  invalid_deduct_percent: "หัก %/หน่วย ต้องอยู่ระหว่าง 0–100", invalid_reject_deviation: "ค่าปฏิเสธต้องมากกว่า 0",
  invalid_price_adjustment: "สูตรปรับราคาไม่ถูกต้อง (เกณฑ์ B ต้องไม่เกิน C · น้ำหนัก 0–20% · เวลาตอบ 1–336 ชม.)",
  spec_not_draft: "เปิดใช้ได้เฉพาะฉบับร่าง",
  spec_not_active: "เลิกใช้ได้เฉพาะสเปกที่เปิดใช้อยู่",
};
const specErr = (err) => { const code = (err.body && err.body.error) || err.message; return SPEC_ERR_TH[code] || code; };

function specParamRow(p) {
  const v = p || {};
  const cell = "display:flex; flex-direction:column; gap:2px; font-size:12px;";
  return `
    <div data-spec-param style="display:grid; grid-template-columns:80px minmax(140px,2fr) 60px 80px 80px 80px minmax(110px,1fr) 80px 80px auto; gap:8px; align-items:end; padding:6px 0; border-bottom:1px dashed #ddd;">
      <label style="${cell}">รหัส<input type="text" data-sp="key" maxlength="20" value="${escapeHtml(v.key || "")}" placeholder="เช่น N" /></label>
      <label style="${cell}">ชื่อคุณสมบัติ<input type="text" data-sp="name" maxlength="100" value="${escapeHtml(v.name || "")}" /></label>
      <label style="${cell}">หน่วย<input type="text" data-sp="unit" maxlength="20" value="${escapeHtml(v.unit || "")}" placeholder="%" /></label>
      <label style="${cell}">ค่าต่ำสุด<input type="number" step="any" data-sp="min" value="${v.min == null ? "" : v.min}" /></label>
      <label style="${cell}">ค่าสูงสุด<input type="number" step="any" data-sp="max" value="${v.max == null ? "" : v.max}" /></label>
      <label style="${cell}">ค่าเป้าหมาย<input type="number" step="any" data-sp="target" value="${v.target == null ? "" : v.target}" placeholder="-" /></label>
      <label style="${cell}">วิธีทดสอบ<input type="text" maxlength="100" data-sp="method" value="${escapeHtml(v.method || "")}" placeholder="เช่น AOAC" /></label>
      <label style="${cell}">หัก %/หน่วย<input type="number" step="any" min="0" max="100" data-sp="deduct_percent" value="${v.deduct_percent == null ? "" : v.deduct_percent}" placeholder="-" /></label>
      <label style="${cell}">ปฏิเสธเมื่อเกิน<input type="number" step="any" min="0" data-sp="reject_deviation" value="${v.reject_deviation == null ? "" : v.reject_deviation}" placeholder="-" /></label>
      <div style="display:flex; gap:8px; align-items:center; padding-bottom:6px;">
        <label style="display:inline-flex; align-items:center; gap:4px; font-size:12px; white-space:nowrap;"><input type="checkbox" data-sp="required" style="width:auto; margin:0;" ${v.required === false ? "" : "checked"} /> บังคับ</label>
        <button type="button" class="btn btn-ghost btn-sm" data-spec-param-remove>ลบ</button>
      </div>
    </div>`;
}

function specCard(sp) {
  const [label, cls] = SPEC_STATUS[sp.status] || [sp.status, "status-pending"];
  const params = window.AgroLinkGroupBuyUI ? AgroLinkGroupBuyUI.specHtml(sp) : "";
  return `
    <div class="item-card" style="grid-column:1/-1;">
      <div class="row"><span class="title">${escapeHtml(sp.spec_code)} v${sp.version} — ${escapeHtml(sp.name)}</span><span class="badge ${cls}">${label}</span></div>
      <div class="detail-line muted">หน่วย ${escapeHtml(sp.unit)}${sp.pack_size ? ` · ${escapeHtml(sp.pack_size)}` : ""} · ใช้ใน ${sp.group_buy_count || 0} รอบ${sp.activated_at ? ` · เปิดใช้ ${thaiDateTime(sp.activated_at)}` : ""}${sp.retired_at ? ` · เลิกใช้ ${thaiDateTime(sp.retired_at)}` : ""}</div>
      ${sp.description ? `<div class="detail-line muted">${escapeHtml(sp.description)}</div>` : ""}
      ${params}
      <div class="action-row">
        ${sp.status === "draft" ? `<button type="button" class="btn btn-ghost btn-sm" data-spec-edit="${sp.spec_id}">แก้ไขฉบับร่าง</button>
          <button type="button" class="btn btn-approve btn-sm" data-spec-activate="${sp.spec_id}">เปิดใช้</button>` : ""}
        ${sp.status !== "draft" ? `<button type="button" class="btn btn-ghost btn-sm" data-spec-new-version="${sp.spec_id}">ออกเวอร์ชันใหม่</button>` : ""}
        ${sp.status === "active" ? `<button type="button" class="btn btn-decline btn-sm" data-spec-retire="${sp.spec_id}">เลิกใช้</button>` : ""}
      </div>
    </div>`;
}

async function loadProductSpecs() {
  const el = document.getElementById("specListSection");
  try {
    specsCache = await AgroLinkAdminAPI.get("/admin/product-specs");
    activeSpecsCache = specsCache.filter((sp) => sp.status === "active");
    el.innerHTML = specsCache.length ? specsCache.map(specCard).join("") : `<div class="empty-state">ยังไม่มีสเปก</div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคลังสเปกไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function openSpecForm(sp) {
  const v = sp || {};
  const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
  set("specFormId", v.spec_id || "");
  set("specCode", v.spec_code); set("specName", v.name); set("specCategory", v.category || "input_product");
  set("specUnit", v.unit || "ตัน"); set("specPack", v.pack_size); set("specStd", v.standard_reference); set("specDesc", v.description);
  document.getElementById("specCode").disabled = !!v.spec_id;
  document.getElementById("specParams").innerHTML = (v.parameters && v.parameters.length ? v.parameters : [null]).map(specParamRow).join("");
  const pa = v.price_adjustment || {};
  set("specClassB", pa.class_b_max_percent); set("specClassC", pa.class_c_max_percent);
  set("specWeightTol", pa.weight_tolerance_percent); set("specRespHours", pa.seller_response_hours);
  document.getElementById("specSubmitBtn").textContent = v.spec_id ? `บันทึกฉบับร่าง v${v.version}` : "สร้างฉบับร่าง";
  const form = document.getElementById("specForm");
  form.hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

document.getElementById("specNewBtn").addEventListener("click", () => openSpecForm(null));
document.getElementById("specCancelBtn").addEventListener("click", () => { document.getElementById("specForm").hidden = true; });
document.getElementById("specAddParam").addEventListener("click", () => {
  document.getElementById("specParams").insertAdjacentHTML("beforeend", specParamRow(null));
});
document.getElementById("specParams").addEventListener("click", (e) => {
  const rm = e.target.closest("[data-spec-param-remove]");
  if (rm) rm.closest("[data-spec-param]").remove();
});
document.getElementById("specForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const val = (id) => document.getElementById(id).value.trim();
  const parameters = Array.from(document.querySelectorAll("#specParams [data-spec-param]")).map((row) => {
    const f = (k) => row.querySelector(`[data-sp="${k}"]`);
    const n = (k) => (f(k).value.trim() === "" ? null : Number(f(k).value));
    return {
      key: f("key").value.trim(), name: f("name").value.trim(), unit: f("unit").value.trim(), min: n("min"), max: n("max"), required: f("required").checked,
      deduct_percent: n("deduct_percent"), reject_deviation: n("reject_deviation"), target: n("target"), method: f("method").value.trim(),
    };
  }).filter((p) => p.key || p.name);
  const body = {
    spec_code: val("specCode"), name: val("specName"), category: val("specCategory"), unit: val("specUnit"),
    pack_size: val("specPack") || null, standard_reference: val("specStd") || null, description: val("specDesc") || null, parameters,
    price_adjustment: {
      class_b_max_percent: val("specClassB") || null, class_c_max_percent: val("specClassC") || null,
      weight_tolerance_percent: val("specWeightTol") || null, seller_response_hours: val("specRespHours") || null,
    },
  };
  const id = val("specFormId");
  const btn = document.getElementById("specSubmitBtn");
  btn.disabled = true;
  try {
    if (id) await AgroLinkAdminAPI.put(`/admin/product-specs/${id}`, body);
    else await AgroLinkAdminAPI.post("/admin/product-specs", body);
    toast("บันทึกฉบับร่างแล้ว");
    document.getElementById("specForm").hidden = true;
    await loadProductSpecs();
  } catch (err) {
    toast("บันทึกไม่สำเร็จ: " + specErr(err), true);
  } finally {
    btn.disabled = false;
  }
});
document.getElementById("specListSection").addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-spec-edit]");
  const act = e.target.closest("[data-spec-activate]");
  const nv = e.target.closest("[data-spec-new-version]");
  const ret = e.target.closest("[data-spec-retire]");
  if (edit) { openSpecForm(specsCache.find((sp) => sp.spec_id === edit.dataset.specEdit)); return; }
  const run = async (btn, path, question, ok) => {
    if (question && !confirm(question)) return null;
    btn.disabled = true;
    try {
      const r = await AgroLinkAdminAPI.post(path, {});
      toast(ok);
      await loadProductSpecs();
      return r;
    } catch (err) {
      toast("ไม่สำเร็จ: " + specErr(err), true);
      btn.disabled = false;
      return null;
    }
  };
  if (act) {
    const sp = specsCache.find((x) => x.spec_id === act.dataset.specActivate);
    await run(act, `/admin/product-specs/${act.dataset.specActivate}/activate`,
      `เปิดใช้ ${sp ? `${sp.spec_code} v${sp.version}` : "สเปกนี้"}?\nตรวจเกณฑ์กับมาตรฐานทางการแล้ว · เปิดใช้แล้วแก้ไม่ได้ · เวอร์ชันที่เปิดใช้อยู่ของรหัสเดียวกันจะถูกเลิกใช้`,
      "เปิดใช้สเปกแล้ว");
  } else if (nv) {
    const r = await run(nv, `/admin/product-specs/${nv.dataset.specNewVersion}/new-version`, null, "สร้างฉบับร่างเวอร์ชันใหม่แล้ว");
    if (r) openSpecForm(r);
  } else if (ret) {
    await run(ret, `/admin/product-specs/${ret.dataset.specRetire}/retire`,
      "เลิกใช้สเปกนี้? รอบที่อ้างอิงอยู่ยังใช้ต่อได้ แต่เปิดรอบใหม่ด้วยสเปกนี้ไม่ได้", "เลิกใช้สเปกแล้ว");
  }
});

// ============================================================
// ⚖️ ข้อพิพาทการตรวจรับ + เคลม + คะแนนความเป็นธรรม (backend/src/routes/admin.js /admin/quality-*, /admin/fairness)
// ============================================================
const QD_STATUS_TH = { open: "กำลังเจรจา", lab_pending: "รอผลแล็บอิสระ", escalated: "รอทีมงานชี้ขาด", resolved: "ยุติแล้ว" };
const QD_SIDE_TH = { buyer: "ผู้ซื้อ", seller: "ผู้ขาย", admin: "ทีมงาน", system: "ระบบ" };
const QC_STATUS_TH = {
  open: "รอผู้ขายตอบ", accepted: "ผู้ขายยอมรับ", partially_accepted: "ยอมรับบางส่วน", rejected: "ผู้ขายปฏิเสธ",
  escalated: "รอทีมงานชี้ขาด", decided: "ชี้ขาดแล้ว", closed: "ปิดแล้ว",
};
const qMoney = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function loadQualityDisputes() {
  const el = document.getElementById("qdList");
  if (!el) return;
  const st = document.getElementById("qdFilter").value;
  try {
    const rows = await AgroLinkAdminAPI.get(`/admin/quality-disputes${st ? `?status=${st}` : ""}`);
    el.innerHTML = rows.length ? rows.map((d) => {
      const k = escapeHtml(d.dispute_id);
      const ev = (d.events || []).map((e) => `<div class="detail-line muted">${thaiDateTime(e.created_at)} · <strong>${escapeHtml(QD_SIDE_TH[e.side] || e.side)}</strong>
        ${escapeHtml(e.kind)}${e.unit_price != null ? ` · ${Number(e.quantity)} × ${qMoney(e.unit_price)}` : ""}${e.return_quantity ? ` · คืน ${Number(e.return_quantity)}` : ""}${e.lab_name ? ` · แล็บ ${escapeHtml(e.lab_name)}` : ""}${e.message ? ` — ${escapeHtml(e.message)}` : ""}${e.proposal_status ? ` [${escapeHtml(e.proposal_status)}]` : ""}</div>`).join("");
      return `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(d.delivery_note_no)} — ${escapeHtml(d.product_description)}</span><span class="badge ${d.status === "escalated" ? "status-pending" : (d.status === "resolved" ? "status-approved" : "status-active")}">${escapeHtml(QD_STATUS_TH[d.status] || d.status)}</span></div>
        <div class="detail-line">ผู้ขาย ${escapeHtml(d.seller_name)} → ผู้ซื้อ ${escapeHtml(d.buyer_name)} · Class ${escapeHtml(d.quality_class || "-")} · ใบสั่งซื้อ ${Number(d.ordered_quantity)} ${escapeHtml(d.quantity_unit || "")} × ${qMoney(d.unit_price)} · ข้อเสนอปัจจุบัน ${Number(d.payable_quantity)} × ${qMoney(d.adjusted_unit_price)} = ${qMoney(d.adjusted_amount)}</div>
        <div class="detail-line muted">เปิดโดย ${escapeHtml(QD_SIDE_TH[d.opened_by_side] || d.opened_by_side)} · กำหนดยุติ ${thaiDateTime(d.due_at)}${d.escalated_at ? ` · ส่งชี้ขาด ${thaiDateTime(d.escalated_at)} (${escapeHtml(QD_SIDE_TH[d.escalated_by] || "")})` : ""}${d.resolution ? ` · ยุติ: ${escapeHtml(d.resolution)}` : ""}</div>
        <details style="margin-top:6px;"><summary style="cursor:pointer; font-size:13px;">ไทม์ไลน์ (${(d.events || []).length})</summary>${ev}</details>
        ${d.status !== "resolved" ? `
        <div class="form-grid" style="margin-top:6px; grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field"><label>ราคาต่อหน่วยที่ชี้ขาด (≤ ${qMoney(d.unit_price)})</label><input type="number" min="0" step="0.01" data-qd="price" data-d="${k}" value="${escapeHtml(d.adjusted_unit_price || "")}"></div>
          <div class="field"><label>ปริมาณที่จ่าย</label><input type="number" min="0" step="0.001" data-qd="qty" data-d="${k}" value="${escapeHtml(d.payable_quantity || "")}"></div>
          <div class="field"><label>ปริมาณที่คืน</label><input type="number" min="0" step="0.001" data-qd="ret" data-d="${k}" value="0"></div>
          <div class="field" style="grid-column:1/-1;"><label>เหตุผลการชี้ขาด (ทั้งสองฝ่ายเห็น)</label><input type="text" maxlength="1000" data-qd="note" data-d="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-qd-decide="${k}">ชี้ขาด — ผลการตรวจรับสิ้นสุด</button></div>` : ""}
      </div>`;
    }).join("") : '<div class="empty-state">ไม่มีรายการ</div>';
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}

async function loadQualityClaims() {
  const el = document.getElementById("qcList");
  if (!el) return;
  const st = document.getElementById("qcFilter").value;
  try {
    const rows = await AgroLinkAdminAPI.get(`/admin/quality-claims${st ? `?status=${st}` : ""}`);
    el.innerHTML = rows.length ? rows.map((c) => {
      const k = escapeHtml(c.claim_id);
      return `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(c.claim_no)} — ${escapeHtml(c.delivery_note_no)}</span><span class="badge ${c.status === "escalated" ? "status-pending" : "status-active"}">${escapeHtml(QC_STATUS_TH[c.status] || c.status)}</span></div>
        <div class="detail-line">ผู้ซื้อ ${escapeHtml(c.buyer_name)} เคลมผู้ขาย ${escapeHtml(c.seller_name)} · ขอ <strong>${qMoney(c.amount_requested)}</strong> จากยอดตรวจรับ ${qMoney(c.settled_amount)}${c.amount_agreed != null ? ` · ตกลง/ชี้ขาด ${qMoney(c.amount_agreed)}` : ""}</div>
        <div class="detail-line muted">${escapeHtml(c.reason)}${c.evidence_url ? ` · <a href="${escapeHtml(c.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a>` : ""}${c.seller_note ? ` · ผู้ขาย: ${escapeHtml(c.seller_note)}` : ""}${c.admin_note ? ` · ${escapeHtml(c.admin_note)}` : ""}</div>
        ${["open", "escalated", "rejected", "partially_accepted"].includes(c.status) ? `
        <div class="form-grid" style="margin-top:6px; grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field"><label>จำนวนที่ชี้ขาด (บาท · 0 = ไม่มีมูล)</label><input type="number" min="0" step="0.01" data-qc="amount" data-c="${k}"></div>
          <div class="field" style="grid-column:span 2;"><label>เหตุผล</label><input type="text" maxlength="1000" data-qc="note" data-c="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-qc-decide="${k}">ชี้ขาดเคลม</button></div>` : ""}
      </div>`;
    }).join("") : '<div class="empty-state">ไม่มีรายการ</div>';
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}

async function loadFairness() {
  const el = document.getElementById("fairList");
  if (!el) return;
  try {
    const rows = await AgroLinkAdminAPI.get("/admin/fairness");
    const cell = (f) => (!f || !f.n ? "-" : `<strong>${f.score}</strong> <span style="color:var(--gray-500);">(${f.n})</span>`);
    el.innerHTML = rows.length ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;">
      <thead><tr>${["องค์กร", "ในฐานะผู้ขาย", "ตามสเปก/ข้อพิพาท/เคลม/ไม่ตอบ", "ในฐานะผู้ซื้อ", "เคลมไม่มีมูล/จ่ายตรงเวลา"].map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300);">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((o) => `<tr>${[escapeHtml(o.org_name), cell(o.seller),
        o.seller && o.seller.n ? `${o.seller.ok}/${o.seller.n} · ${o.seller.disputes} · ${o.seller.claims_upheld} · ${o.seller.deemed}` : "-",
        cell(o.buyer), o.buyer && o.buyer.n ? `${o.buyer.unfounded_claims} · ${o.buyer.paid_on_time}/${o.buyer.invoiced}` : "-",
      ].map((c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200);">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : '<div class="empty-state">ยังไม่มีการตรวจรับที่ยุติแล้ว</div>';
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}
document.getElementById("qdFilter")?.addEventListener("change", loadQualityDisputes);
document.getElementById("qcFilter")?.addEventListener("change", loadQualityClaims);
document.getElementById("qdList")?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-qd-decide]");
  if (!b) return;
  const id = b.dataset.qdDecide;
  const f = (k) => document.querySelector(`[data-qd="${k}"][data-d="${CSS.escape(id)}"]`).value.trim();
  if (f("note").length < 5) { toast("กรอกเหตุผลการชี้ขาด (อย่างน้อย 5 ตัวอักษร)", true); return; }
  if (!confirm(`ชี้ขาด ${f("qty")} × ${f("price")} บาท (คืน ${f("ret") || 0})? ผลการตรวจรับสิ้นสุดและแก้ไม่ได้`)) return;
  b.disabled = true;
  try {
    await AgroLinkAdminAPI.post(`/admin/quality-disputes/${id}/decide`, {
      unit_price: Number(f("price")), quantity: Number(f("qty")), return_quantity: Number(f("ret") || 0), note: f("note"),
    });
    toast("ชี้ขาดแล้ว");
    await Promise.all([loadQualityDisputes(), loadFairness()]);
  } catch (err) {
    const c = err.body && err.body.error;
    toast(`ไม่สำเร็จ: ${{ invalid_unit_price: "ราคาเกินราคาในใบสั่งซื้อ", invalid_quantity: "ปริมาณ + ที่คืน เกินที่สั่ง", dispute_resolved: "ยุติไปแล้ว" }[c] || c || err.message}`, true);
    b.disabled = false;
  }
});
document.getElementById("qcList")?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-qc-decide]");
  if (!b) return;
  const id = b.dataset.qcDecide;
  const f = (k) => document.querySelector(`[data-qc="${k}"][data-c="${CSS.escape(id)}"]`).value.trim();
  if (f("amount") === "" || f("note").length < 5) { toast("กรอกจำนวนเงินและเหตุผล", true); return; }
  b.disabled = true;
  try {
    await AgroLinkAdminAPI.post(`/admin/quality-claims/${id}/decide`, { amount: Number(f("amount")), note: f("note") });
    toast("ชี้ขาดเคลมแล้ว");
    await Promise.all([loadQualityClaims(), loadFairness()]);
  } catch (err) {
    toast(`ไม่สำเร็จ: ${(err.body && err.body.error) || err.message}`, true);
    b.disabled = false;
  }
});

// ============================================================
// 💳 ค่าธรรมเนียมการขายจากผู้ขาย (backend/src/routes/admin.js /admin/seller-fees/*, ข้อตัดสินใจที่ 7)
// ============================================================
const FEE_CATEGORY_TH = {
  input_product: "ปัจจัยการผลิต (ปุ๋ย/เมล็ดพันธุ์/ยา)", produce: "ผลผลิตการเกษตร", processed_good: "สินค้าแปรรูป",
  machinery_service: "บริการเครื่องจักรกล", other: "อื่นๆ",
};
const FEE_STATUS_TH = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอตรวจ", "status-pending"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
let sellerFeeSettings = null;
function sellerFeeDefaultText(category) {
  if (!sellerFeeSettings) return "อัตรารายหมวด/ค่าเริ่มต้น";
  const cat = sellerFeeSettings.rates.find((r) => r.scope === `category:${category}`);
  const def = sellerFeeSettings.rates.find((r) => r.scope === "default");
  return cat ? `อัตรารายหมวด ${Number(cat.fee_percent)}%` : `ค่าเริ่มต้น ${def ? Number(def.fee_percent) : 0}%`;
}
async function loadSellerFeeSettings() {
  const el = document.getElementById("sellerFeeRates");
  if (!el) return;
  try {
    sellerFeeSettings = await AgroLinkAdminAPI.get("/admin/seller-fees/settings");
    const rate = (scope) => sellerFeeSettings.rates.find((r) => r.scope === scope);
    const row = (key, label, r, isDefault) => `
      <div class="form-grid" style="grid-template-columns:minmax(200px,1.4fr) 120px minmax(160px,2fr) auto; align-items:end; margin-bottom:6px;">
        <div class="field"><label>${escapeHtml(label)}</label><div class="detail-line muted">${r ? `ใช้อยู่ ${Number(r.fee_percent)}% · แก้ล่าสุด ${thaiDate(r.updated_at)}` : (isDefault ? "" : "ไม่กำหนด (ใช้ค่าเริ่มต้น)")}</div></div>
        <div class="field"><label>อัตรา (%)</label><input type="number" min="0" max="20" step="0.01" data-fee-rate="${key}" value="${r ? Number(r.fee_percent) : ""}" placeholder="${isDefault ? "0" : "ค่าเริ่มต้น"}"></div>
        <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-fee-note="${key}" value="${escapeHtml((r && r.note) || "")}"></div>
        <div class="action-row" style="margin:0 0 4px;"><button type="button" class="btn btn-primary btn-sm" data-fee-save="${key}">บันทึก</button>${!isDefault && r ? ` <button type="button" class="btn btn-ghost btn-sm" data-fee-clear="${key}">ใช้ค่าเริ่มต้น</button>` : ""}</div>
      </div>`;
    const cfg = sellerFeeSettings.config || {};
    el.innerHTML = `
      ${row("default", "ค่าเริ่มต้น (ทุกหมวด)", rate("default"), true)}
      ${sellerFeeSettings.categories.map((c) => row(c, `หมวด: ${FEE_CATEGORY_TH[c] || c}`, rate(`category:${c}`), false)).join("")}
      <div class="form-grid" style="margin-top:12px; grid-template-columns:minmax(260px,3fr) 160px auto; align-items:end;">
        <div class="field"><label>วิธีชำระที่แสดงให้ผู้ขาย (เช่น ชื่อบัญชี/ธนาคาร)</label><textarea id="sellerFeeInstructions" maxlength="1000" rows="2">${escapeHtml(cfg.payment_instructions || "")}</textarea></div>
        <div class="field"><label>ชำระภายใน (วัน) หลังได้รับเงิน</label><input type="number" min="1" max="90" id="sellerFeeDueDays" value="${Number(cfg.due_days || 15)}"></div>
        <div class="action-row" style="margin:0 0 4px;"><button type="button" class="btn btn-primary btn-sm" id="sellerFeeConfigSave">บันทึกวิธีชำระ</button></div>
      </div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}
// kind: seller = ค่าธรรมเนียมการขาย (ผู้ขาย) · transport = ค่าธรรมเนียมขนส่ง (ผู้ขนส่ง) — grant_platform_fee_auto.sql
const FEE_KINDS = {
  seller: { el: "sellerFeeCharges", filter: "sellerFeeFilter", api: "seller-fees", who: "ผู้ขาย" },
  transport: { el: "transportFeeCharges", filter: "transportFeeFilter", api: "transport-fees", who: "ผู้ขนส่ง" },
};
async function loadTransportFeeCharges() { return loadSellerFeeCharges("transport"); }
async function loadSellerFeeCharges(kind = "seller") {
  const K = FEE_KINDS[kind];
  const el = document.getElementById(K.el);
  if (!el) return;
  if (kind === "seller") { loadTransportFeeCharges(); loadCarrierMembershipAdmin(); }
  const status = document.getElementById(K.filter).value;
  try {
    const rows = await AgroLinkAdminAPI.get(`/admin/${K.api}/charges${status ? `?status=${status}` : ""}`);
    const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    el.innerHTML = rows.length ? rows.map((c) => {
      const [label, cls] = FEE_STATUS_TH[c.status] || [c.status, "status-pending"];
      const k = escapeHtml(c.charge_id);
      return `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(c.charge_no)} — ${escapeHtml(kind === "transport" ? c.carrier_name : c.seller_name)}</span><span class="badge ${cls}">${label}</span></div>
        <div class="detail-line"><strong>${money(c.fee_amount)} บาท</strong> = ${money(c.base_amount)} × ${Number(c.fee_percent)}% · ${kind === "transport" ? `ค่าขนส่งจาก ${escapeHtml(c.seller_name)}${c.booking_payment_method ? ` (${c.booking_payment_method === "ledger" ? "จ่ายผ่านบัญชี AgroLink" : "ผู้ขายบันทึกว่าโอนนอกระบบ"})` : ""}` : `ใบแจ้งหนี้ ${escapeHtml(c.invoice_no)}`} · ${escapeHtml(c.product_description)}</div>
        ${c.settled_via === "ledger_auto" ? '<div class="detail-line" style="color:var(--green-800);">✅ หักอัตโนมัติจากบัญชี AgroLink</div>' : ""}
        <div class="detail-line muted">ครบกำหนด ${escapeHtml(c.due_date)}${c.status === "due" && c.due_date < bkkToday() ? ' <span style="color:#b42318;">(เลยกำหนด)</span>' : ""}${c.reported_at ? ` · แจ้งโอน ${escapeHtml(c.paid_on || "")} อ้างอิง ${escapeHtml(c.bank_ref || "")}` : ""}${c.evidence_url ? ` · <a href="${escapeHtml(c.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a>` : ""}</div>
        ${c.report_note ? `<div class="detail-line muted">${K.who}: ${escapeHtml(c.report_note)}</div>` : ""}
        ${c.decision_note ? `<div class="detail-line muted">ทีมงาน: ${escapeHtml(c.decision_note)}</div>` : ""}
        ${["due", "reported"].includes(c.status) ? `<div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-fee-act="confirm" data-fee-kind="${kind}" data-charge="${k}">ยืนยันรับเงิน</button>
          ${c.status === "reported" ? `<button type="button" class="btn btn-decline btn-sm" data-fee-act="reject" data-fee-kind="${kind}" data-charge="${k}">ไม่พบยอดโอน</button>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" data-fee-act="waive" data-fee-kind="${kind}" data-charge="${k}">ยกเว้น</button></div>` : ""}
      </div>`;
    }).join("") : '<div class="empty-state">ไม่มีรายการ</div>';
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}
document.getElementById("sellerFeeFilter")?.addEventListener("change", () => loadSellerFeeCharges("seller"));
document.getElementById("transportFeeFilter")?.addEventListener("change", loadTransportFeeCharges);
document.getElementById("sellerFeeRates")?.addEventListener("click", async (e) => {
  const save = e.target.closest("[data-fee-save]");
  const clear = e.target.closest("[data-fee-clear]");
  const cfgBtn = e.target.closest("#sellerFeeConfigSave");
  const errTh = (err) => ({
    invalid_seller_fee_percent: "อัตราต้องอยู่ระหว่าง 0–20%", default_rate_required: "ค่าเริ่มต้นต้องมีอัตรา (ใส่ 0 ถ้ายังไม่เก็บ)",
    invalid_due_days: "จำนวนวัน 1–90",
  }[err.body && err.body.error] || err.message);
  try {
    if (save) {
      const key = save.dataset.feeSave;
      const v = document.querySelector(`[data-fee-rate="${key}"]`).value.trim();
      if (!v && key !== "default") { toast('ใส่อัตรา หรือกด "ใช้ค่าเริ่มต้น"', true); return; }
      if (!confirm(`ตั้งอัตรา ${key === "default" ? "ค่าเริ่มต้น" : FEE_CATEGORY_TH[key]} = ${v || 0}%?\nมีผลกับรอบที่แปลงเป็นประมูลหลังจากนี้เท่านั้น`)) return;
      await AgroLinkAdminAPI.put(`/admin/seller-fees/rates/${key}`, { fee_percent: Number(v || 0), note: document.querySelector(`[data-fee-note="${key}"]`).value.trim() || null });
      toast("บันทึกอัตราแล้ว");
      await loadSellerFeeSettings();
    } else if (clear) {
      await AgroLinkAdminAPI.put(`/admin/seller-fees/rates/${clear.dataset.feeClear}`, { fee_percent: null });
      toast("หมวดนี้ใช้ค่าเริ่มต้นแล้ว");
      await loadSellerFeeSettings();
    } else if (cfgBtn) {
      await AgroLinkAdminAPI.put("/admin/seller-fees/config", {
        payment_instructions: document.getElementById("sellerFeeInstructions").value.trim() || null,
        due_days: Number(document.getElementById("sellerFeeDueDays").value),
      });
      toast("บันทึกวิธีชำระแล้ว");
    }
  } catch (err) {
    toast(`บันทึกไม่สำเร็จ: ${errTh(err)}`, true);
  }
});
async function onFeeChargeClick(e) {
  const b = e.target.closest("[data-fee-act]");
  if (!b) return;
  const kind = b.dataset.feeKind || "seller";
  const act = b.dataset.feeAct;
  let note = null;
  if (act === "confirm") {
    if (!confirm("ยืนยันว่าได้รับค่าธรรมเนียมรายการนี้แล้ว?")) return;
  } else {
    note = prompt(act === "reject" ? `เหตุผล (${FEE_KINDS[kind].who}จะเห็น เช่น ยังไม่พบยอดเข้าบัญชี)` : "เหตุผลที่ยกเว้น");
    if (!note || !note.trim()) return;
  }
  b.disabled = true;
  try {
    await AgroLinkAdminAPI.post(`/admin/${FEE_KINDS[kind].api}/charges/${b.dataset.charge}/${act}`, { note });
    toast({ confirm: "ยืนยันรับเงินแล้ว", reject: `ส่งกลับให้${FEE_KINDS[kind].who}แจ้งใหม่แล้ว`, waive: "ยกเว้นแล้ว" }[act]);
    await loadSellerFeeCharges(kind);
  } catch (err) {
    toast(`ไม่สำเร็จ: ${err.message || ""}`, true);
    b.disabled = false;
  }
}
document.getElementById("sellerFeeCharges")?.addEventListener("click", onFeeChargeClick);

// ---------------------------------------------------------------- ค่าสมาชิกผู้ขนส่ง รายคัน (grant_carrier_membership.sql)
const CM_WHEEL_TH = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "ปิกอัพ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "รถพ่วง" };
const CM_PAY_TH = { reported: ["รอตรวจ", "status-pending"], confirmed: ["ยืนยันแล้ว", "status-approved"], rejected: ["ไม่พบยอด", "status-declined"] };
async function loadCarrierMembershipAdmin() {
  const el = document.getElementById("carrierMembershipAdmin");
  if (!el) return;
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  try {
    const d = await AgroLinkAdminAPI.get("/admin/carrier-membership");
    const cfg = d.config || {};
    const pending = d.payments.filter((p) => p.status === "reported");
    el.innerHTML = `
      <div class="panel">
        <div class="detail-line"><strong>อัตราต่อคัน</strong> (รถประจำ | รถทั่วไป) <button type="button" class="btn btn-ghost btn-sm" id="cmRates">กำหนดอัตรา</button></div>
        ${d.rates.map((r) => { const f = (m, y) => (Number(m) > 0 || Number(y) > 0 ? [Number(m) > 0 ? `${money(m)}/เดือน` : "", Number(y) > 0 ? `${money(y)}/ปี` : ""].filter(Boolean).join(" · ") : "ฟรี"); const e = (x) => (Number(x) > 0 ? `แรกเข้า ${money(x)} · ` : ""); return `<div class="detail-line muted">${escapeHtml(CM_WHEEL_TH[r.wheel_class])}: ${e(r.regular_entry_fee ?? r.entry_fee)}${f(r.regular_monthly_fee ?? r.monthly_fee, r.regular_yearly_fee ?? r.yearly_fee)} | ${e(r.entry_fee)}${f(r.monthly_fee, r.yearly_fee)}</div>`; }).join("")}
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));">
          <div class="field"><label>ผ่อนผันหลังหมดอายุ (วัน)</label><input type="number" min="0" max="60" id="cmGrace" value="${Number(cfg.grace_days ?? 7)}"></div>
          <div class="field"><label>วิธีชำระที่แสดงให้ผู้ขนส่ง</label><input type="text" maxlength="1000" id="cmInstructions" value="${escapeHtml(cfg.payment_instructions || "")}" placeholder="เว้นว่าง = ใช้วิธีชำระของค่าธรรมเนียม"></div>
        </div>
        <label style="display:flex; gap:8px; align-items:center; margin:8px 0;"><input type="checkbox" id="cmRequired" ${cfg.required ? "checked" : ""}> <strong>เก็บค่าสมาชิกรายเดือน/รายปี</strong> (ปิด = ฟรี)</label>
        <label style="display:flex; gap:8px; align-items:center; margin:8px 0;"><input type="checkbox" id="cmEntry" ${cfg.entry_required ? "checked" : ""}> <strong>เก็บค่าแรกเข้า</strong> (ครั้งเดียวต่อคัน · ปิด = ไม่เก็บ)</label>
        <div class="field" style="max-width:260px;"><label for="cmEntryFrom">เก็บเฉพาะรถที่เพิ่มเข้าระบบตั้งแต่วันที่</label><input type="date" id="cmEntryFrom" value="${escapeHtml(cfg.entry_from || new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10))}"></div>
        <div class="detail-line muted">รถที่อยู่ในระบบก่อนวันนี้ไม่ต้องจ่ายค่าแรกเข้า</div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="cmSave">บันทึกการตั้งค่า</button></div>
      </div>
      <div class="detail-line" style="font-weight:700; margin-top:12px;">แจ้งโอนรอตรวจ (${pending.length})</div>
      ${d.payments.slice(0, 30).map((p) => {
        const [label, cls] = CM_PAY_TH[p.status] || [p.status, ""];
        return `
        <div class="item-card">
          <div class="row"><span class="title">${escapeHtml(p.payment_no)} — ${escapeHtml(p.org_name)}</span><span class="badge ${cls}">${label}</span></div>
          <div class="detail-line"><strong>${money(p.amount)} บาท</strong> · ${p.plan === "entry" ? "ค่าแรกเข้า" : `${p.plan === "yearly" ? "รายปี" : "รายเดือน"} × ${p.periods}`} · โอน ${escapeHtml(p.paid_on)} อ้างอิง ${escapeHtml(p.bank_ref)}${p.evidence_url ? ` · <a href="${escapeHtml(p.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a>` : ""}</div>
          <div class="detail-line muted">${p.vehicles.map((v) => `${escapeHtml(v.license_plate)} (${escapeHtml(CM_WHEEL_TH[v.wheel_class] || v.wheel_class)}${v.truck_tier ? (v.truck_tier === "regular" ? " รถประจำ" : " รถทั่วไป") : ""}) ${money(v.amount)}${Number(v.entry_amount) > 0 && p.plan !== "entry" ? ` (รวมแรกเข้า ${money(v.entry_amount)})` : ""}${v.period_to ? ` → ถึง ${escapeHtml(v.period_to)}` : ""}`).join(" · ")}</div>
          ${p.decision_note ? `<div class="detail-line muted">ทีมงาน: ${escapeHtml(p.decision_note)}</div>` : ""}
          ${p.status === "reported" ? `<div class="action-row">
            <button type="button" class="btn btn-approve btn-sm" data-cm-pay="confirm" data-id="${escapeHtml(p.payment_id)}">ยืนยันรับเงิน</button>
            <button type="button" class="btn btn-decline btn-sm" data-cm-pay="reject" data-id="${escapeHtml(p.payment_id)}">ไม่พบยอดโอน</button></div>` : ""}
        </div>`;
      }).join("") || '<div class="empty-state">ยังไม่มีการแจ้งโอน</div>'}
      <div class="detail-line" style="font-weight:700; margin-top:12px;">ผู้ให้บริการขนส่ง (${d.carriers.length})</div>
      ${d.carriers.map((c) => `
        <div class="item-card">
          <div class="row"><span class="title">${escapeHtml(c.org_name)}</span>
            <span class="badge ${c.member_status === "member" ? "status-approved" : "status-declined"}">${c.member_status === "member" ? "สมาชิก" : "ยังไม่ใช่สมาชิก"}</span></div>
          <div class="detail-line muted">${c.status === "suspended" ? `ถูกระงับ: ${escapeHtml(c.note || "")} · ` : ""}${c.waived ? `ยกเว้นค่าสมาชิก${c.note ? `: ${escapeHtml(c.note)}` : ""} · ` : ""}รถ ${c.vehicles.length} คัน · ใช้รับงานได้ ${c.vehicles.filter((v) => v.covered).length} คัน</div>
          ${c.vehicles.length ? `<div class="detail-line">${c.vehicles.map((v) => `${escapeHtml(v.license_plate)} (${escapeHtml(CM_WHEEL_TH[v.wheel_class] || "ไม่ระบุประเภท")}${v.truck_tier === "regular" ? " รถประจำ" : ""}) ${v.paid_until ? `ถึง ${escapeHtml(v.paid_until)}` : ""} ${v.covered ? "✅" : "⛔"}
            <button type="button" class="btn btn-ghost btn-sm" data-cm-vehicle="${escapeHtml(v.carrier_vehicle_id)}" data-current="${escapeHtml(v.paid_until || "")}">ตั้งวันหมดอายุ</button>${Number(v.entry_due) > 0 ? ` <span class="muted">ค้างค่าแรกเข้า ${money(v.entry_due)}</span> <button type="button" class="btn btn-ghost btn-sm" data-cm-entry="${escapeHtml(v.carrier_vehicle_id)}" data-to="1">ยกเว้นค่าแรกเข้า</button>` : ""}`).join("<br>")}</div>` : ""}
          <div class="action-row">
            ${c.status === "suspended"
              ? `<button type="button" class="btn btn-approve btn-sm" data-cm-org="${escapeHtml(c.org_id)}" data-act="activate">เปิดใช้คืน</button>`
              : `<button type="button" class="btn btn-decline btn-sm" data-cm-org="${escapeHtml(c.org_id)}" data-act="suspend">ระงับ</button>`}
            <button type="button" class="btn btn-ghost btn-sm" data-cm-org="${escapeHtml(c.org_id)}" data-act="${c.waived ? "unwaive" : "waive"}">${c.waived ? "ยกเลิกการยกเว้น" : "ยกเว้นค่าสมาชิก"}</button>
          </div>
        </div>`).join("") || '<div class="empty-state">ยังไม่มีผู้ให้บริการขนส่งที่ยืนยันแล้ว</div>'}`;
  } catch (err) {
    el.innerHTML = err.message === "not_found" ? "" : `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}
document.getElementById("carrierMembershipAdmin")?.addEventListener("click", async (e) => {
  const errTh = (err) => ({
    membership_fee_required: "เปิดเก็บค่าสมาชิกต้องตั้งอัตราอย่างน้อย 1 ประเภทรถ", entry_fee_required: "เปิดเก็บค่าแรกเข้าต้องตั้งอัตราอย่างน้อย 1 ประเภทรถ กดกำหนดอัตรา", invalid_entry_from: "เลือกวันที่เริ่มเก็บค่าแรกเข้า", invalid_fee: "อัตราไม่ถูกต้อง", invalid_grace_days: "วันผ่อนผัน 0–60",
    note_required: "ต้องระบุเหตุผล", invalid_paid_until: "วันที่ไม่ถูกต้อง (YYYY-MM-DD)", payment_status_conflict: "รายการนี้ตรวจไปแล้ว",
  }[err.body && err.body.error] || err.message);
  if (e.target.closest("#cmRates")) { document.querySelector('.admin-nav-item[data-page="truck-tiers"]').click(); return; }
  const b = e.target.closest("#cmSave, [data-cm-pay], [data-cm-org], [data-cm-vehicle], [data-cm-entry]");
  if (!b) return;
  try {
    if (b.id === "cmSave") {
      const required = document.getElementById("cmRequired").checked;
      if (required && !confirm("เปิดบังคับเก็บค่าสมาชิก? ผู้ขนส่งที่ยังไม่มีรถที่ชำระแล้วจะเห็นประกาศ/เสนอค่าขนส่งงานใหม่ไม่ได้ (งานที่ได้รับแล้วทำต่อได้)")) return;
      await AgroLinkAdminAPI.put("/admin/carrier-membership/config", {
        required, entry_required: document.getElementById("cmEntry").checked, entry_from: document.getElementById("cmEntryFrom").value || null, grace_days: Number(document.getElementById("cmGrace").value),
        payment_instructions: document.getElementById("cmInstructions").value.trim() || null,
      });
      toast("บันทึกค่าสมาชิกแล้ว");
    } else if (b.dataset.cmPay) {
      let note = null;
      if (b.dataset.cmPay === "reject") { note = prompt("เหตุผล (ผู้ขนส่งจะเห็น)"); if (!note || !note.trim()) return; }
      else if (!confirm("ยืนยันรับเงินของรายการนี้?")) return;
      await AgroLinkAdminAPI.post(`/admin/carrier-membership/payments/${b.dataset.id}/${b.dataset.cmPay}`, { note });
      toast(b.dataset.cmPay === "confirm" ? "ยืนยันรับเงินแล้ว" : "ส่งกลับให้ผู้ขนส่งแจ้งใหม่แล้ว");
    } else if (b.dataset.cmOrg) {
      const act = b.dataset.act;
      let body;
      if (act === "suspend" || act === "waive") {
        const note = prompt(act === "suspend" ? "เหตุผลที่ระงับ (ผู้ขนส่งจะเห็น)" : "เหตุผลที่ยกเว้นค่าสมาชิก");
        if (!note || !note.trim()) return;
        body = act === "suspend" ? { status: "suspended", note: note.trim() } : { waived: true, note: note.trim() };
      } else body = act === "activate" ? { status: "active" } : { waived: false };
      await AgroLinkAdminAPI.put(`/admin/carrier-membership/orgs/${b.dataset.cmOrg}`, body);
      toast("บันทึกแล้ว");
    } else if (b.dataset.cmEntry) {
      if (!confirm("ยกเว้นค่าแรกเข้าให้รถคันนี้?")) return;
      await AgroLinkAdminAPI.put(`/admin/carrier-membership/vehicles/${b.dataset.cmEntry}`, { entry_paid: true });
      toast("ยกเว้นค่าแรกเข้าแล้ว");
    } else if (b.dataset.cmVehicle) {
      const v = prompt("ชำระถึงวันที่ (YYYY-MM-DD) — เว้นว่าง = ล้างวันหมดอายุ", b.dataset.current || "");
      if (v === null) return;
      await AgroLinkAdminAPI.put(`/admin/carrier-membership/vehicles/${b.dataset.cmVehicle}`, { paid_until: v.trim() || null });
      toast("ตั้งวันหมดอายุแล้ว");
    }
    await loadCarrierMembershipAdmin();
  } catch (err) {
    toast(`ไม่สำเร็จ: ${errTh(err)}`, true);
  }
});
document.getElementById("transportFeeCharges")?.addEventListener("click", onFeeChargeClick);

// ============================================================
// 🌾 ตลาดข้าวสารส่งออก (หยงดิจิทัล) — backend/src/routes/admin.js /admin/rice-*
// ============================================================
const RICE_ROUND_STATUS_TH = {
  pending_exporter: "รอผู้ซื้อตอบรับ", open: "เปิดรับข้อเสนอ", allocating: "รอผู้ซื้อยืนยันผลจัดสรร",
  awaiting_mills: "รอผู้ขายยืนยัน", completed: "ออกเอกสารแล้ว", cancelled: "ยกเลิก",
};
const RICE_TYPE_TH = { hom_mali: "ข้าวหอมมะลิ", pathum_thani: "ข้าวหอมปทุมธานี", white: "ข้าวขาว", glutinous: "ข้าวเหนียว", parboiled: "ข้าวนึ่ง", brown: "ข้าวกล้อง", colored: "ข้าวสี", other: "ข้าวอื่น ๆ" };
function bkkToday() {
  return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
}
async function loadRiceTrade() {
  const bl = document.getElementById("riceBrokerList");
  const rl = document.getElementById("riceRoundList");
  if (!bl) return;
  try {
    const brokers = await AgroLinkAdminAPI.get("/admin/rice-brokers");
    const today = bkkToday();
    bl.innerHTML = brokers.length ? brokers.map((b) => {
      const active = b.membership_status === "active" && b.paid_until && b.paid_until >= today;
      const k = escapeHtml(b.org_id);
      return `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(b.org_name)}</span>${active ? '<span class="badge status-approved">สมาชิกใช้งานได้</span>' : '<span class="badge status-pending">ยังไม่ใช้งาน/หมดอายุ</span>'}</div>
        <div class="detail-line muted">KYB ${escapeHtml(b.kyb_status)} · บทบาทหยง ${escapeHtml(b.role_status)} · เปิดรอบแล้ว ${b.round_count} รอบ${b.paid_until ? ` · ชำระถึง ${escapeHtml(b.paid_until)}` : ""}</div>
        ${b.note ? `<div class="detail-line muted">หมายเหตุ: ${escapeHtml(b.note)}</div>` : ""}
        <div class="form-grid" style="margin-top:6px; grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
          <div class="field"><label>ค่าสมาชิก (บาท/เดือน)</label><input type="number" min="0" step="1" data-rb="fee" data-org="${k}" value="${b.monthly_fee == null ? "" : Number(b.monthly_fee)}"></div>
          <div class="field"><label>ชำระถึงวันที่</label><input type="date" data-rb="until" data-org="${k}" value="${escapeHtml(b.paid_until || "")}"></div>
          <div class="field"><label>สถานะ</label><select data-rb="status" data-org="${k}"><option value="active"${b.membership_status === "suspended" ? "" : " selected"}>ใช้งาน</option><option value="suspended"${b.membership_status === "suspended" ? " selected" : ""}>ระงับ</option></select></div>
          <div class="field"><label>หมายเหตุ (เช่น เลขที่หลักฐานโอน)</label><input type="text" maxlength="500" data-rb="note" data-org="${k}" value="${escapeHtml(b.note || "")}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-rb-save="${k}">บันทึกสมาชิกภาพ</button></div>
      </div>`;
    }).join("") : '<div class="empty-state">ยังไม่มีองค์กรที่มีบทบาทหยง</div>';
  } catch (err) {
    bl.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
  try {
    const rounds = await AgroLinkAdminAPI.get("/admin/rice-rounds");
    rl.innerHTML = rounds.length ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;">
      <thead><tr>${["รอบ", "สินค้า", "หยง", "ผู้ซื้อ", "ปริมาณ", "ข้อเสนอ", "ผู้ขายยืนยัน", "ส่งมอบแล้ว", "สถานะ", "เปิดเมื่อ"].map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300);">${h}</th>`).join("")}</tr></thead>
      <tbody>${rounds.map((r) => `<tr>${[escapeHtml(r.round_no) + (r.parent_round_no ? `<br><span style="color:var(--gray-500);">↪ รอบเพิ่มของ ${escapeHtml(r.parent_round_no)}</span>` : ""), escapeHtml(r.product_description) + `<br><span style="color:var(--gray-500);">${r.buyer_type === "domestic" ? "ในประเทศ" : "ส่งออก"}${r.rice_type ? ` · ${escapeHtml(RICE_TYPE_TH[r.rice_type] || r.rice_type)}` : ""}</span>`, r.broker_name ? escapeHtml(r.broker_name) : '<span style="color:var(--gray-500);">ผู้ซื้อเปิดเอง</span>', escapeHtml(r.exporter_name),
        `${Number(r.quantity).toLocaleString("th-TH")} ${escapeHtml(r.quantity_unit)}`, r.offer_count, `${Number(r.accepted_qty).toLocaleString("th-TH")}`, `${Number(r.delivered_qty || 0).toLocaleString("th-TH")}`,
        escapeHtml(RICE_ROUND_STATUS_TH[r.status] || r.status), thaiDate(r.created_at)].map((c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200);">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : '<div class="empty-state">ยังไม่มีรอบจัดหา</div>';
  } catch (err) {
    rl.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
  await Promise.all([loadRiceLots(), loadRiceWeights()]);
}
const RICE_QP = {
  paddy: [["moisture", "ความชื้น"], ["foreign_matter", "สิ่งเจือปน"], ["shrunken", "เมล็ดลีบ"], ["damaged", "เมล็ดเสีย"], ["red_kernel", "ข้าวแดง"], ["purity", "ความบริสุทธิ์"]],
  milled: [["moisture", "ความชื้น"], ["broken", "ข้าวหัก"], ["whole", "ต้นข้าว"], ["yellow", "เมล็ดเหลือง"], ["foreign_matter", "สิ่งเจือปน"], ["chalky", "ท้องไข่"], ["damaged", "เมล็ดเสีย"], ["purity", "ความบริสุทธิ์"]],
};
let RICE_LOTS = [];
function renderRiceQtParams() {
  const sel = document.getElementById("rqtLot");
  const box = document.getElementById("rqtParams");
  if (!sel || !box) return;
  const l = RICE_LOTS.find((x) => x.lot_id === sel.value);
  box.innerHTML = l ? RICE_QP[l.product_form].map(([k, t]) => `<div class="field"><label>${t} %</label><input type="number" min="0" max="100" step="0.01" data-rqt="${k}"></div>`).join("") : "";
}
document.getElementById("rqtLot")?.addEventListener("change", renderRiceQtParams);
document.getElementById("rqtSave")?.addEventListener("click", async (e) => {
  const b = e.currentTarget;
  const id = document.getElementById("rqtLot").value;
  if (!id) { toast("เลือกล็อต", true); return; }
  const l = RICE_LOTS.find((x) => x.lot_id === id);
  const parameters = {};
  document.querySelectorAll("[data-rqt]").forEach((i) => { if (i.value.trim() !== "") parameters[i.dataset.rqt] = Number(i.value); });
  const v = (x) => document.getElementById(x).value.trim();
  if (!Object.keys(parameters).length) { toast("กรอกค่าที่ตรวจอย่างน้อย 1 รายการ", true); return; }
  if (v("rqtName").length < 2) { toast("กรอกชื่อผู้ตรวจ", true); return; }
  b.disabled = true;
  try {
    const r = await AgroLinkAdminAPI.post(`/admin/rice-lots/${id}/quality-tests`, {
      level: l.product_form, parameters, result: v("rqtResult"), inspector_name: v("rqtName"), instrument: v("rqtInst"), lab_name: v("rqtLab"), note: v("rqtNote"),
    });
    toast(`บันทึกผลตรวจ ${l.lot_no} แล้ว — ${r.quality_status === "passed" ? "ผ่าน" : "ไม่ผ่าน"}`);
    document.querySelectorAll("[data-rqt]").forEach((i) => { i.value = ""; });
    document.getElementById("rqtNote").value = "";
    await loadRiceLots();
  } catch (err) {
    toast(`บันทึกไม่สำเร็จ: ${err.message || ""}`, true);
  }
  b.disabled = false;
});
async function loadRiceWeights() {
  const el = document.getElementById("riceWeightList");
  if (!el) return;
  try {
    const rows = await AgroLinkAdminAPI.get("/admin/rice-deliveries?flag=weight");
    const kg = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 });
    const SRC = { manual: "กรอกเอง", excel: "ไฟล์ Excel", serial: "เครื่องชั่งต่อตรง", api: "ระบบเครื่องชั่ง" };
    el.innerHTML = rows.length ? rows.map((d) => {
      const t = (side) => (d.tickets || []).find((x) => x.side === side);
      const o = t("origin"); const x = t("destination");
      const k = escapeHtml(d.delivery_id);
      return `
      <div class="item-card">
        <div class="row"><span class="title">${escapeHtml(d.round_no)} · ${escapeHtml(d.supplier_name)} → ${escapeHtml(d.buyer_name)}</span><span class="badge status-declined">ต่าง ${Number(d.weight_diff_percent).toLocaleString("th-TH", { maximumFractionDigits: 3 })}% (เกณฑ์ ${Number(d.weight_tolerance_percent)}%)</span></div>
        <div class="detail-line">ส่ง ${escapeHtml(d.delivered_on)} · ${Number(d.quantity).toLocaleString("th-TH")} ตัน</div>
        <div class="detail-line">ต้นทาง ${o ? `ใบ ${escapeHtml(o.ticket_no)} สุทธิ <strong>${kg(o.net_kg)} กก.</strong> (${escapeHtml(SRC[o.data_source] || o.data_source)})` : "-"} · ปลายทาง ${x ? `ใบ ${escapeHtml(x.ticket_no)} สุทธิ <strong>${kg(x.net_kg)} กก.</strong> (${escapeHtml(SRC[x.data_source] || x.data_source)})` : "-"}${o && x ? ` · ต่าง ${kg(Number(o.net_kg) - Number(x.net_kg))} กก.` : ""}</div>
        <div class="action-row"><input type="text" maxlength="500" placeholder="ผลการตรวจ เช่น ตรวจภาพใบชั่งแล้ว ความชื้นลดระหว่างขนส่ง" data-rw-note="${k}" style="flex:1; min-width:240px;">
          <button type="button" class="btn btn-primary btn-sm" data-rw-save="${k}">บันทึกผลตรวจน้ำหนัก</button></div>
      </div>`;
    }).join("") : '<div class="empty-state">ไม่มีรายการน้ำหนักต่างเกินเกณฑ์ที่รอตรวจ</div>';
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}
document.getElementById("riceWeightList")?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-rw-save]");
  if (!b) return;
  const id = b.dataset.rwSave;
  const note = document.querySelector(`[data-rw-note="${CSS.escape(id)}"]`).value.trim();
  if (note.length < 2) { toast("ใส่ผลการตรวจก่อน", true); return; }
  b.disabled = true;
  try {
    await AgroLinkAdminAPI.put(`/admin/rice-deliveries/${id}/weight-review`, { note });
    toast("บันทึกผลตรวจน้ำหนักแล้ว — ผู้ซื้อยืนยันรับหรือโต้แย้งต่อได้");
    await loadRiceWeights();
  } catch (err) {
    toast(`บันทึกไม่สำเร็จ: ${err.message || ""}`, true);
    b.disabled = false;
  }
});
async function loadRiceLots() {
  const el = document.getElementById("riceLotList");
  if (!el) return;
  try {
    const lots = await AgroLinkAdminAPI.get("/admin/rice-lots?status=active");
    RICE_LOTS = lots;
    const qs = document.getElementById("rqtLot");
    if (qs) {
      const cur = qs.value;
      qs.innerHTML = '<option value="">— เลือกล็อต —</option>' + lots.map((l) => `<option value="${escapeHtml(l.lot_id)}">${escapeHtml(l.lot_no)} · ${escapeHtml(l.supplier_name)} · ${l.product_form === "paddy" ? "ข้าวเปลือก" : "ข้าวสาร"} ${escapeHtml(RICE_TYPE_TH[l.rice_type] || l.rice_type)}</option>`).join("");
      qs.value = lots.some((l) => l.lot_id === cur) ? cur : "";
      renderRiceQtParams();
    }
    const n = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
    el.innerHTML = lots.length ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;">
      <thead><tr>${["ล็อต", "ผู้ขาย", "ข้าว", "คลัง", "คงเหลือ / ขายได้", "ความชื้น", "สถานะตรวจ", "ตรวจ / ผลตรวจ"].map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300);">${h}</th>`).join("")}</tr></thead>
      <tbody>${lots.map((l) => { const k = escapeHtml(l.lot_id); return `<tr>${[
        escapeHtml(l.lot_no), escapeHtml(l.supplier_name),
        `${l.product_form === "paddy" ? "ข้าวเปลือก" : "ข้าวสาร"} ${escapeHtml(RICE_TYPE_TH[l.rice_type] || l.rice_type)}${l.variety ? `<br><span style="color:var(--gray-500);">${escapeHtml(l.variety)}</span>` : ""}`,
        `${escapeHtml(l.warehouse_name)}<br><span style="color:var(--gray-500);">จ.${escapeHtml(l.province)}</span>`,
        `${n(l.on_hand)} / <strong>${n(l.free_stock)}</strong>`, l.moisture_percent == null ? "-" : `${n(l.moisture_percent)}%`,
        `${l.verification === "verified" ? "ตรวจแล้ว" : "แจ้งเอง"} · ${{ pending: "รอผล", passed: "ผ่าน", failed: "ไม่ผ่าน" }[l.quality_status] || l.quality_status}${l.verified_note ? `<br><span style="color:var(--gray-500);">${escapeHtml(l.verified_note)}</span>` : ""}`,
        `<input type="text" maxlength="500" placeholder="ผลตรวจ / หลักฐาน" data-rl-note="${k}" style="max-width:180px;">
         <button type="button" class="btn btn-approve btn-sm" data-rl-set="${k}" data-v="verified" data-q="passed">ตรวจแล้ว ผ่าน</button>
         <button type="button" class="btn btn-decline btn-sm" data-rl-set="${k}" data-v="verified" data-q="failed">ไม่ผ่าน</button>
         ${l.verification === "verified" ? `<button type="button" class="btn btn-ghost btn-sm" data-rl-set="${k}" data-v="self_declared" data-q="pending">ยกเลิกการตรวจ</button>` : ""}`,
      ].map((c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${c}</td>`).join("")}</tr>`; }).join("")}</tbody></table></div>`
      : '<div class="empty-state">ยังไม่มีล็อตที่ผู้ขายแจ้ง</div>';
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`;
  }
}
document.getElementById("riceLotList")?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-rl-set]");
  if (!b) return;
  const id = b.dataset.rlSet;
  const note = document.querySelector(`[data-rl-note="${CSS.escape(id)}"]`).value.trim();
  if (b.dataset.v === "verified" && !note) { toast("ใส่ผลตรวจ/หลักฐานก่อน", true); return; }
  b.disabled = true;
  try {
    await AgroLinkAdminAPI.put(`/admin/rice-lots/${id}/verification`, { verification: b.dataset.v, quality_status: b.dataset.q, note: note || null });
    toast("บันทึกผลตรวจล็อตแล้ว");
    await loadRiceLots();
  } catch (err) {
    toast(`บันทึกไม่สำเร็จ: ${err.message || ""}`, true);
    b.disabled = false;
  }
});
document.getElementById("riceBrokerList")?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-rb-save]");
  if (!b) return;
  const org = b.dataset.rbSave;
  const f = (k) => document.querySelector(`[data-rb="${k}"][data-org="${CSS.escape(org)}"]`).value.trim();
  b.disabled = true;
  try {
    await AgroLinkAdminAPI.put(`/admin/rice-brokers/${org}/membership`, {
      monthly_fee: Number(f("fee") || 0), paid_until: f("until") || null, status: f("status"), note: f("note") || null,
    });
    toast("บันทึกสมาชิกภาพหยงแล้ว");
    await loadRiceTrade();
  } catch (err) {
    toast(`บันทึกไม่สำเร็จ: ${err.message || ""}`, true);
    b.disabled = false;
  }
});

// ============================================================
// ระบบเติมทุนหมุนเวียนสหกรณ์ (เดิมอยู่ที่ capital-topup.html/
// js/capital-topup.js แยกหน้า — รวมเข้ามาที่นี่)
// หมายเหตุ: ไฟล์เดิมมี thaiDate() ของตัวเองที่จริงๆ format เหมือนกับ
// thaiDateTime() ด้านบนทุกประการ (มีชั่วโมง:นาทีด้วย) — จึงใช้ thaiDateTime
// ที่ประกาศไว้ครั้งเดียวแทน ไม่ประกาศซ้ำ และเปลี่ยนจุดเรียกใช้ทุกจุดตามนั้น
// (thb() ก็ประกาศไว้ครั้งเดียวแล้วด้านบนเช่นกัน — ใช้ตัวเดิม)
// ============================================================

const CAPITAL_TOPUP_PURPOSE_LABEL_TH = {
  member_onlending: "ปล่อยกู้ต่อสมาชิก",
  procurement_working_capital: "ทุนหมุนเวียนรับซื้อผลผลิต",
};
const CAPITAL_TOPUP_STATUS_LABEL_TH = {
  Submitted: "ยื่นคำขอแล้ว",
  UnderReview: "อยู่ระหว่างพิจารณา",
  Approved: "อนุมัติแล้ว",
  Rejected: "ถูกปฏิเสธ",
  Withdrawn: "ถอนคำขอแล้ว",
};
const CAPITAL_TOPUP_STATUS_BADGE_CLASS = {
  Submitted: "status-pending",
  UnderReview: "status-manual_review",
  Approved: "status-approved",
  Rejected: "status-declined",
  Withdrawn: "status-declined",
};
const FUNDING_SOURCE_TYPE_LABEL_TH = {
  BAAC: "ธ.ก.ส.",
  CommercialBank: "ธนาคารพาณิชย์",
  SavingsCoop: "สหกรณ์ออมทรัพย์",
  CreditUnion: "สหกรณ์เครดิตยูเนี่ยน",
  Fintech: "Fintech",
  ImpactFund: "กองทุนเพื่อสังคม",
  Other: "อื่นๆ",
};

// ============================================================
// คิวคำขอวงเงินจากสหกรณ์
// ============================================================
function decideFormHtml(a) {
  return `
    <div class="panel" style="margin-top:10px;">
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="field">
          <label for="approvedAmount-${a.application_id}">วงเงินที่อนุมัติ (บาท)</label>
          <input type="number" id="approvedAmount-${a.application_id}" min="0.01" step="0.01" value="${a.amount_requested}" />
        </div>
        <div class="field">
          <label for="approvedRate-${a.application_id}">ดอกเบี้ย (bps/วัน)</label>
          <input type="number" id="approvedRate-${a.application_id}" min="0" step="1" value="0" />
        </div>
        <div class="field">
          <label for="approvedTenor-${a.application_id}">ระยะเวลา (เดือน)</label>
          <input type="number" id="approvedTenor-${a.application_id}" min="1" step="1" value="${a.term_months}" />
        </div>
        <div class="field full">
          <label for="decisionNote-${a.application_id}">หมายเหตุการพิจารณา (เช่น เงื่อนไขจากแหล่งทุน)</label>
          <textarea id="decisionNote-${a.application_id}" rows="2"></textarea>
        </div>
      </div>
      <div class="action-row">
        <button type="button" class="btn btn-approve btn-sm" data-decide="${a.application_id}" data-decision="Approved">อนุมัติ</button>
        <button type="button" class="btn btn-decline btn-sm" data-decide="${a.application_id}" data-decision="Rejected">ปฏิเสธ</button>
      </div>
    </div>
  `;
}

function applicationCard(a) {
  const badgeClass = CAPITAL_TOPUP_STATUS_BADGE_CLASS[a.status] || "status-pending";
  const decidable = ["Submitted", "UnderReview"].includes(a.status);
  return `
    <div class="item-card" data-application-id="${a.application_id}" data-amount-requested="${a.amount_requested}" data-term-months="${a.term_months}">
      <div class="row">
        <span class="title">${escapeHtml(a.org_name)} — ${escapeHtml(CAPITAL_TOPUP_PURPOSE_LABEL_TH[a.purpose] || a.purpose)}</span>
        <span class="badge ${badgeClass}">${escapeHtml(CAPITAL_TOPUP_STATUS_LABEL_TH[a.status] || a.status)}</span>
      </div>
      <div class="detail-line">ยื่นไปยัง ${escapeHtml(a.source_name)} (${escapeHtml(FUNDING_SOURCE_TYPE_LABEL_TH[a.source_type] || a.source_type)})</div>
      <div class="detail-line" style="font-weight:700;">ขอวงเงิน ${thb(a.amount_requested)} บาท · ${a.term_months} เดือน</div>
      ${a.score_at_submission !== null && a.score_at_submission !== undefined
        ? `<div class="detail-line">คะแนน ณ วันที่ยื่น: <strong>${a.score_at_submission}/100 (เกรด ${escapeHtml(a.grade_at_submission)})</strong></div>`
        : `<div class="detail-line muted">ไม่มีคะแนน ณ วันที่ยื่น</div>`}
      ${a.score_reasons && a.score_reasons.length > 0 ? `
        <ul style="margin:4px 0 0; padding-left:18px; font-size:12px; color:var(--gray-500);">
          ${a.score_reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
        </ul>
      ` : ""}
      ${a.purpose_note ? `<div class="detail-line muted">หมายเหตุจากสหกรณ์: ${escapeHtml(a.purpose_note)}</div>` : ""}
      ${a.status === "Approved" ? `<div class="detail-line" style="color:var(--green-900);">อนุมัติ ${thb(a.approved_amount)} บาท · ${a.approved_tenor_months || "-"} เดือน · ดอกเบี้ย ${a.approved_interest_rate_daily_bps || 0} bps/วัน</div>` : ""}
      ${a.decision_note ? `<div class="detail-line muted">หมายเหตุการพิจารณา: ${escapeHtml(a.decision_note)}</div>` : ""}
      <div class="detail-line muted">ยื่นเมื่อ ${thaiDateTime(a.submitted_at)}${a.decided_at ? ` · ตัดสินใจเมื่อ ${thaiDateTime(a.decided_at)}` : ""}</div>
      ${decidable ? `
        <div class="action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-decide="${a.application_id}">พิจารณาคำขอ</button>
        </div>
        <div data-decide-form-container="${a.application_id}" style="display:none;"></div>
      ` : ""}
    </div>
  `;
}

async function loadApplications() {
  const el = document.getElementById("applicationQueueSection");
  const status = document.getElementById("applicationStatusFilter").value;
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const qs = status ? `?status=${status}` : "";
    const rows = await AgroLinkAdminAPI.get(`/admin/capital-topup/applications${qs}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ไม่พบคำขอวงเงินตามเงื่อนไขที่เลือก</div>`
      : rows.map(applicationCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำขอวงเงินไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("applicationStatusFilter").addEventListener("change", loadApplications);

document.getElementById("applicationQueueSection").addEventListener("click", async (e) => {
  const toggleBtn = e.target.closest("[data-toggle-decide]");
  const decideBtn = e.target.closest("[data-decide]");

  if (toggleBtn) {
    const applicationId = toggleBtn.dataset.toggleDecide;
    const container = document.querySelector(`[data-decide-form-container="${applicationId}"]`);
    if (!container) return;
    const isHidden = container.style.display === "none";
    if (!isHidden) {
      container.style.display = "none";
      toggleBtn.textContent = "พิจารณาคำขอ";
      return;
    }
    const card = toggleBtn.closest("[data-application-id]");
    container.innerHTML = decideFormHtml({
      application_id: applicationId,
      amount_requested: card.dataset.amountRequested || "",
      term_months: card.dataset.termMonths || "",
    });
    container.style.display = "block";
    toggleBtn.textContent = "ยกเลิก";
    return;
  }

  if (decideBtn) {
    const applicationId = decideBtn.dataset.decide;
    const decision = decideBtn.dataset.decision;
    const approvedAmount = document.getElementById(`approvedAmount-${applicationId}`).value;
    const approvedRate = document.getElementById(`approvedRate-${applicationId}`).value;
    const approvedTenor = document.getElementById(`approvedTenor-${applicationId}`).value;
    const decisionNote = document.getElementById(`decisionNote-${applicationId}`).value.trim();

    if (decision === "Approved" && !(Number(approvedAmount) > 0)) {
      toast("กรุณากรอกวงเงินที่อนุมัติให้ถูกต้อง", true);
      return;
    }
    if (decision === "Rejected" && !confirm("ยืนยันปฏิเสธคำขอนี้?")) return;
    if (decision === "Approved" && !confirm("ยืนยันอนุมัติคำขอนี้? ระบบจะสร้างวงเงินใช้งานจริงให้ทันที")) return;

    const btnGroup = decideBtn.closest(".action-row");
    Array.from(btnGroup.querySelectorAll("button")).forEach((b) => { b.disabled = true; });
    try {
      await AgroLinkAdminAPI.post(`/admin/capital-topup/applications/${applicationId}/decide`, {
        decision,
        approved_amount: decision === "Approved" ? Number(approvedAmount) : undefined,
        interest_rate_daily_bps: approvedRate ? Number(approvedRate) : 0,
        approved_tenor_months: approvedTenor ? Number(approvedTenor) : undefined,
        decision_note: decisionNote || undefined,
      });
      toast(decision === "Approved" ? "อนุมัติคำขอเรียบร้อยแล้ว" : "ปฏิเสธคำขอเรียบร้อยแล้ว");
      await loadApplications();
    } catch (err) {
      toast("บันทึกผลการพิจารณาไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      Array.from(btnGroup.querySelectorAll("button")).forEach((b) => { b.disabled = false; });
    }
  }
});

// ============================================================
// ไดเรกทอรีแหล่งทุนภายนอก
// ============================================================
function fundingSourceCard(s) {
  return `
    <div class="item-card" data-funding-source-id="${s.funding_source_id}">
      <div class="row">
        <span class="title">${escapeHtml(s.source_name)}</span>
        <span class="badge ${s.is_active ? "status-active" : "status-declined"}">${s.is_active ? "ใช้งานอยู่" : "ปิดใช้งานแล้ว"}</span>
      </div>
      <div class="detail-line">${escapeHtml(FUNDING_SOURCE_TYPE_LABEL_TH[s.source_type] || s.source_type)}</div>
      ${s.contact_note ? `<div class="detail-line muted">${escapeHtml(s.contact_note)}</div>` : ""}
      <div class="detail-line muted">เพิ่มเมื่อ ${thaiDateTime(s.created_at)}</div>
    </div>
  `;
}

async function loadFundingSources() {
  const el = document.getElementById("fundingSourceListSection");
  try {
    const rows = await AgroLinkAdminAPI.get("/admin/capital-topup/funding-sources");
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ยังไม่มีแหล่งทุนในระบบ — ใช้ฟอร์มด้านบนเพื่อเพิ่มรายแรก</div>`
      : rows.map(fundingSourceCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดแหล่งทุนไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("createFundingSourceBtn").addEventListener("click", async () => {
  const sourceName = document.getElementById("fsNameInput").value.trim();
  const sourceType = document.getElementById("fsTypeSelect").value;
  const contactNote = document.getElementById("fsContactNoteInput").value.trim();

  if (!sourceName) {
    toast("กรุณากรอกชื่อแหล่งทุน", true);
    return;
  }

  const btn = document.getElementById("createFundingSourceBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post("/admin/capital-topup/funding-sources", {
      source_name: sourceName,
      source_type: sourceType,
      contact_note: contactNote || undefined,
    });
    toast("เพิ่มแหล่งทุนเรียบร้อยแล้ว");
    document.getElementById("createFundingSourceForm").reset();
    await loadFundingSources();
  } catch (err) {
    toast("เพิ่มแหล่งทุนไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
  } finally {
    btn.disabled = false;
  }
});

async function initCapitalTopup() {
  await loadApplications();
  await loadFundingSources();
}

// ============================================================
// ข้อความสนับสนุน (Support Chat) — ฝั่งแอดมิน. See grant_support_chat.sql
// and backend/src/routes/support.js (widget side) / admin.js (this side,
// /admin/support/*). One continuous conversation per subject (farmer/org/
// staff/officer), not a ticket-per-issue system — see that migration's
// header note for why. supportConversationsCache lets re-rendering the
// list after selecting a thread (to show which card is active) avoid an
// extra network round trip.
// ============================================================
const SUPPORT_SUBJECT_TYPE_LABEL_TH = {
  farmer: "เกษตรกร",
  organization: "องค์กร/ผู้ให้บริการ",
  organization_member: "เจ้าหน้าที่สหกรณ์",
  government_officer: "เจ้าหน้าที่ภาครัฐ",
};

let supportSelectedConversationId = null;
let supportConversationsCache = [];

function supportConversationCard(c) {
  const isActive = c.conversation_id === supportSelectedConversationId;
  const label = c.subject_label || "(ไม่ทราบชื่อ)";
  const subLabel = SUPPORT_SUBJECT_TYPE_LABEL_TH[c.subject_type] || c.subject_type;
  const orgSuffix = c.member_org_name ? ` · ${escapeHtml(c.member_org_name)}` : "";
  return `
    <div class="item-card" data-conversation-id="${c.conversation_id}"
         style="cursor:pointer; margin-bottom:8px; ${isActive ? "border-color:#2e7d32; background:#f3fbf3;" : ""}">
      <div class="row">
        <span class="title">${escapeHtml(label)}</span>
        ${c.unread_by_admin ? '<span class="badge status-pending">ใหม่</span>' : ""}
      </div>
      <div class="detail-line muted">${escapeHtml(subLabel)}${orgSuffix} · ${thaiDate(c.last_message_at)}</div>
    </div>
  `;
}

function renderSupportConversationList() {
  const el = document.getElementById("supportConversationsSection");
  if (supportConversationsCache.length === 0) {
    el.innerHTML = `<div class="empty-state">ยังไม่มีข้อความจากผู้ใช้งาน</div>`;
    return;
  }
  el.innerHTML = supportConversationsCache.map(supportConversationCard).join("");
}

async function loadSupportConversations() {
  try {
    supportConversationsCache = await AgroLinkAdminAPI.get("/admin/support/conversations");
    renderSupportConversationList();
  } catch (err) {
    document.getElementById("supportConversationsSection").innerHTML =
      `<div class="empty-state">โหลดรายการสนทนาไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function supportMessageBubble(m) {
  const isAdmin = m.sender_role === "admin";
  return `
    <div style="display:flex; ${isAdmin ? "justify-content:flex-end;" : "justify-content:flex-start;"} margin-bottom:8px;">
      <div style="max-width:72%; padding:8px 12px; border-radius:10px; font-size:13px; ${isAdmin ? "background:#2e7d32; color:#fff;" : "background:#e6e6e6; color:#222;"}">
        <div style="white-space:pre-wrap; word-wrap:break-word;">${escapeHtml(m.body)}</div>
        <div style="font-size:11px; opacity:0.7; margin-top:4px;">${thaiDate(m.created_at)}</div>
      </div>
    </div>
  `;
}

/**
 * Loads and renders one conversation's thread, sets it as the currently
 * selected conversation, and re-renders the list from cache (no extra
 * fetch) so the "ใหม่" badge clears and the active card highlights.
 * GET /admin/support/conversations/:id/messages marks the conversation
 * read by admin server-side, which is exactly why the cache is patched
 * here to match rather than waiting for the next full list poll.
 */
async function loadSupportThread(conversationId) {
  supportSelectedConversationId = conversationId;
  const el = document.getElementById("supportMessagesSection");
  el.innerHTML = `<div class="loading-line">กำลังโหลดข้อความ…</div>`;
  try {
    const messages = await AgroLinkAdminAPI.get(`/admin/support/conversations/${conversationId}/messages`);
    el.innerHTML = messages.length === 0
      ? `<div class="empty-state">ยังไม่มีข้อความ</div>`
      : messages.map(supportMessageBubble).join("");
    el.scrollTop = el.scrollHeight;
    document.getElementById("supportReplyForm").style.display = "flex";
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อความไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
  const cached = supportConversationsCache.find((c) => c.conversation_id === conversationId);
  if (cached) cached.unread_by_admin = false;
  renderSupportConversationList();
}

document.getElementById("supportConversationsSection").addEventListener("click", (e) => {
  const card = e.target.closest("[data-conversation-id]");
  if (!card) return;
  loadSupportThread(card.dataset.conversationId);
});

document.getElementById("supportReplySendBtn").addEventListener("click", async () => {
  if (!supportSelectedConversationId) return;
  const input = document.getElementById("supportReplyInput");
  const body = input.value.trim();
  if (!body) return;
  const btn = document.getElementById("supportReplySendBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post(`/admin/support/conversations/${supportSelectedConversationId}/reply`, { message: body });
    input.value = "";
    await loadSupportThread(supportSelectedConversationId);
  } catch (err) {
    toast("ส่งข้อความไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
  } finally {
    btn.disabled = false;
  }
});

async function initSupport() {
  await loadSupportConversations();
}

// Poll every 10s for new/updated conversations, and every 8s for new
// messages in whichever thread is currently open — an admin actively
// working this inbox should see a farmer's follow-up message appear
// without having to click away and back.
setInterval(loadSupportConversations, 10000);
setInterval(() => {
  if (supportSelectedConversationId) loadSupportThread(supportSelectedConversationId);
}, 8000);

// ============================================================
// เริ่มต้น — ปุ่มออกจากระบบตัวเดียว (เดิมแต่ละหน้ามีของตัวเอง ตอนนี้เหลือ
// ปุ่มเดียวใน header จึงลงทะเบียน listener ครั้งเดียว) และเรียกโหลดข้อมูล
// ของทุก section พร้อมกันตอนเปิดหน้า — เหมือนกับที่ coop/js/dashboard.js
// ทำ (ดูคอมเมนต์บนสุดของไฟล์นี้): sidebar แค่ show/hide สิ่งที่อยู่บนจอ
// ไม่ได้ทำให้การโหลดข้อมูลกลายเป็นแบบ lazy-per-tab
// ============================================================
// ============================================================
// P2 (RAP-T readiness roadmap) — "พันธมิตรเพื่อการผลิต" (Productive
// Alliance). See grant_productive_alliance.sql's header comment for the
// full schema/design rationale. Same card-list + expandable-detail pattern
// as รวมออเดอร์ประมูลร่วม (initGroupBuys) above, just with 2 nested lists
// (contributions + commitments) inside each agreement's detail panel
// instead of 1.
// ============================================================
const ALLIANCE_STATUS_LABEL_TH = {
  draft: "กำลังร่างข้อตกลง",
  active: "ดำเนินการอยู่",
  completed: "ปิดโครงการสำเร็จ",
  terminated: "ยกเลิกแล้ว",
};
const ALLIANCE_STATUS_BADGE_CLASS = {
  draft: "status-pending",
  active: "status-active",
  completed: "status-approved",
  terminated: "status-declined",
};
const ALLIANCE_PARTY_ROLE_LABEL_TH = {
  government: "ภาครัฐ",
  buyer: "ผู้รับซื้อภาคเอกชน",
  farmer_institution: "สถาบันเกษตรกร",
};
const ALLIANCE_CONTRIBUTION_TYPE_LABEL_TH = {
  cash: "เงินสด",
  in_kind: "สิ่งของ/ปัจจัยการผลิต",
  guarantee: "การค้ำประกัน",
  technical_support: "ความรู้/คำปรึกษาด้านเทคนิค",
  subsidy: "เงินอุดหนุน",
  other: "อื่นๆ",
};
const ALLIANCE_CONTRIBUTION_STATUS_LABEL_TH = { pledged: "รับปากแล้ว", disbursed: "เบิกจ่ายแล้ว", cancelled: "ยกเลิกแล้ว" };
const ALLIANCE_COMMITMENT_STATUS_LABEL_TH = { pending: "รอดำเนินการ", done: "ทำสำเร็จแล้ว", cancelled: "ยกเลิกแล้ว" };

let allianceBuyerOrgCache = [];
let allianceFarmerInstitutionOrgCache = [];
let allianceGovOfficerCache = [];

async function loadAllianceFormOptions() {
  const buyerSelect = document.getElementById("allianceBuyerSelect");
  const farmerInstitutionSelect = document.getElementById("allianceFarmerInstitutionSelect");
  const govOfficerSelect = document.getElementById("allianceGovOfficerSelect");

  try {
    allianceBuyerOrgCache = await AgroLinkAdminAPI.get("/admin/organizations?org_type=Buyer&kyb_status=Verified");
    buyerSelect.innerHTML = allianceBuyerOrgCache.length === 0
      ? `<option value="">ไม่มีผู้รับซื้อที่ผ่าน KYB ในระบบ</option>`
      : `<option value="">-- เลือกผู้รับซื้อ --</option>` +
        allianceBuyerOrgCache.map((o) => `<option value="${o.org_id}">${escapeHtml(o.org_name)}</option>`).join("");
  } catch (err) {
    buyerSelect.innerHTML = `<option value="">โหลดรายชื่อผู้รับซื้อไม่สำเร็จ</option>`;
  }

  try {
    allianceFarmerInstitutionOrgCache = await AgroLinkAdminAPI.get("/admin/cooperatives");
    farmerInstitutionSelect.innerHTML = allianceFarmerInstitutionOrgCache.length === 0
      ? `<option value="">ไม่มีสหกรณ์ในระบบ</option>`
      : `<option value="">-- เลือกสหกรณ์ --</option>` +
        allianceFarmerInstitutionOrgCache.map((o) => `<option value="${o.org_id}">${escapeHtml(o.org_name)}</option>`).join("");
  } catch (err) {
    farmerInstitutionSelect.innerHTML = `<option value="">โหลดรายชื่อสหกรณ์ไม่สำเร็จ</option>`;
  }

  try {
    allianceGovOfficerCache = (await AgroLinkAdminAPI.get("/admin/government-officers")).filter((o) => o.status === "Active");
    govOfficerSelect.innerHTML = allianceGovOfficerCache.length === 0
      ? `<option value="">ไม่มีเจ้าหน้าที่ภาครัฐที่ใช้งานอยู่ในระบบ</option>`
      : `<option value="">-- เลือกเจ้าหน้าที่ --</option>` +
        allianceGovOfficerCache.map((o) => `<option value="${o.officer_id}">${escapeHtml(o.full_name)} (${escapeHtml(o.department_name_th || o.department_code)}${o.province_name_th ? " · " + escapeHtml(o.province_name_th) : ""})</option>`).join("");
  } catch (err) {
    govOfficerSelect.innerHTML = `<option value="">โหลดรายชื่อเจ้าหน้าที่ไม่สำเร็จ</option>`;
  }
}

function allianceProgressLine(a) {
  const pledged = Number(a.pledged_amount || 0).toLocaleString("th-TH");
  const disbursed = Number(a.disbursed_amount || 0).toLocaleString("th-TH");
  const commitLine = a.commitments_total > 0
    ? `พันธสัญญา ${a.commitments_done}/${a.commitments_total} สำเร็จแล้ว`
    : `ยังไม่มีพันธสัญญาบันทึกไว้`;
  return `เงินสนับสนุนที่รับปาก ${pledged} บาท · เบิกจ่ายแล้ว ${disbursed} บาท · ${commitLine}`;
}

function allianceCard(a) {
  const badgeClass = ALLIANCE_STATUS_BADGE_CLASS[a.status] || "status-pending";
  return `
    <div class="item-card" data-alliance-id="${a.agreement_id}">
      <div class="row">
        <span class="title">${escapeHtml(a.title)}</span>
        <span class="badge ${badgeClass}">${escapeHtml(ALLIANCE_STATUS_LABEL_TH[a.status] || a.status)}</span>
      </div>
      <div class="detail-line muted">
        ผู้รับซื้อ: ${escapeHtml(a.buyer_org_name)} · สถาบันเกษตรกร: ${escapeHtml(a.farmer_institution_org_name)} ·
        ภาครัฐ: ${escapeHtml(a.government_officer_name)} (${escapeHtml(a.department_name_th || a.department_code || "-")})
      </div>
      ${a.commodity_code ? `<div class="detail-line muted">สินค้า: ${escapeHtml(a.commodity_code)}</div>` : ""}
      ${a.total_project_value ? `<div class="detail-line">มูลค่าโครงการรวม ${Number(a.total_project_value).toLocaleString("th-TH")} บาท</div>` : ""}
      <div class="detail-line">${allianceProgressLine(a)}</div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-toggle-alliance-detail="${a.agreement_id}">ดูรายละเอียด / บันทึกการสนับสนุน-พันธสัญญา</button>
      </div>
      <div data-alliance-detail-container="${a.agreement_id}" style="display:none; margin-top:10px;"></div>
    </div>
  `;
}

async function loadAlliances() {
  const el = document.getElementById("allianceListSection");
  const status = document.getElementById("allianceStatusFilter").value;
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const qs = status ? `?status=${status}` : "";
    const rows = await AgroLinkAdminAPI.get(`/admin/productive-alliances${qs}`);
    el.innerHTML = rows.length === 0
      ? `<div class="empty-state">ไม่พบข้อตกลงตามเงื่อนไขที่เลือก</div>`
      : rows.map(allianceCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function allianceContributionRow(agreementId, c) {
  return `
    <div class="detail-line" style="border-bottom:1px solid #eee; padding:6px 0;">
      <strong>${ALLIANCE_PARTY_ROLE_LABEL_TH[c.party_role] || c.party_role}</strong> ·
      ${escapeHtml(ALLIANCE_CONTRIBUTION_TYPE_LABEL_TH[c.contribution_type] || c.contribution_type)} ·
      ${escapeHtml(c.description)}${c.amount !== null ? " · " + Number(c.amount).toLocaleString("th-TH") + " บาท" : ""}
      <span class="badge ${c.status === "disbursed" ? "status-approved" : c.status === "cancelled" ? "status-declined" : "status-pending"}">${ALLIANCE_CONTRIBUTION_STATUS_LABEL_TH[c.status] || c.status}</span>
      ${c.status === "pledged" ? `<button type="button" class="btn btn-ghost btn-sm" data-disburse-contribution="${c.contribution_id}" data-agreement="${agreementId}" style="margin-left:6px;">บันทึกว่าเบิกจ่ายแล้ว</button>` : ""}
    </div>
  `;
}

function allianceCommitmentRow(agreementId, m) {
  const isOverdue = m.status === "pending" && m.due_date && new Date(m.due_date).getTime() < Date.now();
  return `
    <div class="detail-line" style="border-bottom:1px solid #eee; padding:6px 0;">
      <strong>${ALLIANCE_PARTY_ROLE_LABEL_TH[m.party_role] || m.party_role}</strong> ·
      ${escapeHtml(m.description)}${m.due_date ? " · กำหนด " + thaiDate(m.due_date) : ""}
      <span class="badge ${m.status === "done" ? "status-approved" : m.status === "cancelled" ? "status-declined" : isOverdue ? "status-declined" : "status-pending"}">${isOverdue ? "เลยกำหนดแล้ว" : (ALLIANCE_COMMITMENT_STATUS_LABEL_TH[m.status] || m.status)}</span>
      ${m.status === "pending" ? `<button type="button" class="btn btn-ghost btn-sm" data-complete-commitment="${m.commitment_id}" data-agreement="${agreementId}" style="margin-left:6px;">บันทึกว่าทำสำเร็จแล้ว</button>` : ""}
    </div>
  `;
}

function allianceDetailHtml(agreementId, detail) {
  const a = detail.agreement;
  const roleOptions = Object.entries(ALLIANCE_PARTY_ROLE_LABEL_TH)
    .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join("");
  const typeOptions = Object.entries(ALLIANCE_CONTRIBUTION_TYPE_LABEL_TH)
    .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join("");
  const statusOptions = Object.entries(ALLIANCE_STATUS_LABEL_TH)
    .map(([value, label]) => `<option value="${value}" ${value === a.status ? "selected" : ""}>${escapeHtml(label)}</option>`).join("");

  return `
    <div class="panel">
      ${a.business_plan_summary ? `<div class="detail-line" style="margin-bottom:10px;"><strong>แผนธุรกิจร่วม:</strong> ${escapeHtml(a.business_plan_summary)}</div>` : ""}
      ${a.government_support_note ? `<div class="detail-line" style="margin-bottom:10px;"><strong>การสนับสนุนจากภาครัฐ:</strong> ${escapeHtml(a.government_support_note)}</div>` : ""}
      ${a.underlying_contract_id ? `<div class="detail-line muted" style="margin-bottom:10px;">ผูกกับสัญญาซื้อขาย: ${escapeHtml(a.underlying_contract_id)}</div>` : ""}

      <div class="form-grid" style="margin-bottom:14px;">
        <div class="field">
          <label>เปลี่ยนสถานะข้อตกลง</label>
          <select data-alliance-status-select="${agreementId}">${statusOptions}</select>
        </div>
        <div class="field" style="align-self:flex-end;">
          <button type="button" class="btn btn-primary btn-sm" data-save-alliance-status="${agreementId}">บันทึกสถานะ</button>
        </div>
      </div>

      <div class="section-title" style="font-size:14px;">💰 การลงทุน/สนับสนุนร่วม</div>
      <div data-alliance-contributions="${agreementId}">
        ${detail.contributions.length === 0 ? `<div class="empty-state">ยังไม่มีรายการที่บันทึกไว้</div>` : detail.contributions.map((c) => allianceContributionRow(agreementId, c)).join("")}
      </div>
      <div class="form-grid" style="margin:12px 0;">
        <div class="field">
          <label>ฝ่าย</label>
          <select data-contribution-party="${agreementId}">${roleOptions}</select>
        </div>
        <div class="field">
          <label>ประเภท</label>
          <select data-contribution-type="${agreementId}">${typeOptions}</select>
        </div>
        <div class="field full">
          <label>รายละเอียด</label>
          <input type="text" data-contribution-description="${agreementId}" placeholder="เช่น ผู้ซื้อวางมัดจำล่วงหน้า 30%" />
        </div>
        <div class="field">
          <label>จำนวนเงิน (บาท, ถ้ามี)</label>
          <input type="number" min="0" step="0.01" data-contribution-amount="${agreementId}" />
        </div>
        <div class="field" style="align-self:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" data-add-contribution="${agreementId}">เพิ่มรายการ</button>
        </div>
      </div>

      <div class="section-title" style="font-size:14px;">📋 พันธสัญญาตามแผนธุรกิจร่วม</div>
      <div data-alliance-commitments="${agreementId}">
        ${detail.commitments.length === 0 ? `<div class="empty-state">ยังไม่มีพันธสัญญาที่บันทึกไว้</div>` : detail.commitments.map((m) => allianceCommitmentRow(agreementId, m)).join("")}
      </div>
      <div class="form-grid" style="margin:12px 0 0;">
        <div class="field">
          <label>ฝ่าย</label>
          <select data-commitment-party="${agreementId}">${roleOptions}</select>
        </div>
        <div class="field full">
          <label>รายละเอียด</label>
          <input type="text" data-commitment-description="${agreementId}" placeholder="เช่น สหกรณ์ส่งมอบพื้นที่เพาะปลูกตามแผน" />
        </div>
        <div class="field">
          <label>กำหนดวันที่ (ถ้ามี)</label>
          <input type="date" data-commitment-due-date="${agreementId}" />
        </div>
        <div class="field" style="align-self:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" data-add-commitment="${agreementId}">เพิ่มพันธสัญญา</button>
        </div>
      </div>
    </div>
  `;
}

async function refreshAllianceDetail(agreementId) {
  const container = document.querySelector(`[data-alliance-detail-container="${agreementId}"]`);
  if (!container) return;
  container.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const detail = await AgroLinkAdminAPI.get(`/admin/productive-alliances/${agreementId}`);
    container.innerHTML = allianceDetailHtml(agreementId, detail);
  } catch (err) {
    container.innerHTML = `<div class="empty-state">โหลดรายละเอียดไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("allianceStatusFilter").addEventListener("change", loadAlliances);

document.getElementById("allianceListSection").addEventListener("click", async (e) => {
  const toggleBtn = e.target.closest("[data-toggle-alliance-detail]");
  if (toggleBtn) {
    const agreementId = toggleBtn.dataset.toggleAllianceDetail;
    const container = document.querySelector(`[data-alliance-detail-container="${agreementId}"]`);
    if (!container) return;
    const isHidden = container.style.display === "none";
    if (!isHidden) {
      container.style.display = "none";
      return;
    }
    container.style.display = "block";
    await refreshAllianceDetail(agreementId);
    return;
  }

  const saveStatusBtn = e.target.closest("[data-save-alliance-status]");
  if (saveStatusBtn) {
    const agreementId = saveStatusBtn.dataset.saveAllianceStatus;
    const status = document.querySelector(`[data-alliance-status-select="${agreementId}"]`).value;
    saveStatusBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.patch(`/admin/productive-alliances/${agreementId}/status`, { status });
      toast("บันทึกสถานะเรียบร้อยแล้ว");
      await loadAlliances();
    } catch (err) {
      toast("บันทึกสถานะไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      saveStatusBtn.disabled = false;
    }
    return;
  }

  const addContributionBtn = e.target.closest("[data-add-contribution]");
  if (addContributionBtn) {
    const agreementId = addContributionBtn.dataset.addContribution;
    const partyRole = document.querySelector(`[data-contribution-party="${agreementId}"]`).value;
    const contributionType = document.querySelector(`[data-contribution-type="${agreementId}"]`).value;
    const descriptionInput = document.querySelector(`[data-contribution-description="${agreementId}"]`);
    const amountInput = document.querySelector(`[data-contribution-amount="${agreementId}"]`);
    const description = descriptionInput.value.trim();
    if (!description) {
      toast("กรุณากรอกรายละเอียดการสนับสนุน", true);
      return;
    }
    addContributionBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/productive-alliances/${agreementId}/contributions`, {
        party_role: partyRole,
        contribution_type: contributionType,
        description,
        amount: amountInput.value ? Number(amountInput.value) : null,
      });
      toast("เพิ่มรายการสนับสนุนเรียบร้อยแล้ว");
      await refreshAllianceDetail(agreementId);
      await loadAlliances();
    } catch (err) {
      toast("เพิ่มรายการไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
    }
    addContributionBtn.disabled = false;
    return;
  }

  const disburseBtn = e.target.closest("[data-disburse-contribution]");
  if (disburseBtn) {
    const contributionId = disburseBtn.dataset.disburseContribution;
    const agreementId = disburseBtn.dataset.agreement;
    disburseBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.patch(`/admin/productive-alliances/${agreementId}/contributions/${contributionId}`, { status: "disbursed" });
      toast("บันทึกการเบิกจ่ายเรียบร้อยแล้ว");
      await refreshAllianceDetail(agreementId);
      await loadAlliances();
    } catch (err) {
      toast("บันทึกไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      disburseBtn.disabled = false;
    }
    return;
  }

  const addCommitmentBtn = e.target.closest("[data-add-commitment]");
  if (addCommitmentBtn) {
    const agreementId = addCommitmentBtn.dataset.addCommitment;
    const partyRole = document.querySelector(`[data-commitment-party="${agreementId}"]`).value;
    const descriptionInput = document.querySelector(`[data-commitment-description="${agreementId}"]`);
    const dueDateInput = document.querySelector(`[data-commitment-due-date="${agreementId}"]`);
    const description = descriptionInput.value.trim();
    if (!description) {
      toast("กรุณากรอกรายละเอียดพันธสัญญา", true);
      return;
    }
    addCommitmentBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.post(`/admin/productive-alliances/${agreementId}/commitments`, {
        party_role: partyRole,
        description,
        due_date: dueDateInput.value || null,
      });
      toast("เพิ่มพันธสัญญาเรียบร้อยแล้ว");
      await refreshAllianceDetail(agreementId);
      await loadAlliances();
    } catch (err) {
      toast("เพิ่มพันธสัญญาไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
    }
    addCommitmentBtn.disabled = false;
    return;
  }

  const completeBtn = e.target.closest("[data-complete-commitment]");
  if (completeBtn) {
    const commitmentId = completeBtn.dataset.completeCommitment;
    const agreementId = completeBtn.dataset.agreement;
    completeBtn.disabled = true;
    try {
      await AgroLinkAdminAPI.patch(`/admin/productive-alliances/${agreementId}/commitments/${commitmentId}`, { status: "done" });
      toast("บันทึกความสำเร็จของพันธสัญญาเรียบร้อยแล้ว");
      await refreshAllianceDetail(agreementId);
      await loadAlliances();
    } catch (err) {
      toast("บันทึกไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      completeBtn.disabled = false;
    }
    return;
  }
});

document.getElementById("createAllianceBtn").addEventListener("click", async () => {
  const title = document.getElementById("allianceTitleInput").value.trim();
  const buyerOrgId = document.getElementById("allianceBuyerSelect").value;
  const farmerInstitutionOrgId = document.getElementById("allianceFarmerInstitutionSelect").value;
  const governmentOfficerId = document.getElementById("allianceGovOfficerSelect").value;
  const commodityCode = document.getElementById("allianceCommodityInput").value.trim();
  const governmentSupportNote = document.getElementById("allianceGovSupportNoteInput").value.trim();
  const businessPlanSummary = document.getElementById("allianceBusinessPlanInput").value.trim();
  const totalProjectValue = document.getElementById("allianceTotalValueInput").value;
  const targetQuantity = document.getElementById("allianceTargetQtyInput").value;
  const quantityUnit = document.getElementById("allianceQtyUnitInput").value.trim();
  const startDate = document.getElementById("allianceStartDateInput").value;
  const endDate = document.getElementById("allianceEndDateInput").value;
  const underlyingContractId = document.getElementById("allianceContractIdInput").value.trim();

  if (!title) {
    toast("กรุณากรอกชื่อโครงการ/ข้อตกลง", true);
    return;
  }
  if (!buyerOrgId || !farmerInstitutionOrgId || !governmentOfficerId) {
    toast("กรุณาเลือกทั้ง 3 ฝ่ายให้ครบ (ผู้รับซื้อ, สหกรณ์, เจ้าหน้าที่ภาครัฐ)", true);
    return;
  }
  if (buyerOrgId === farmerInstitutionOrgId) {
    toast("ฝ่ายผู้รับซื้อและฝ่ายสถาบันเกษตรกรต้องเป็นองค์กรที่ต่างกัน", true);
    return;
  }

  const btn = document.getElementById("createAllianceBtn");
  btn.disabled = true;
  try {
    await AgroLinkAdminAPI.post("/admin/productive-alliances", {
      title,
      buyer_org_id: buyerOrgId,
      farmer_institution_org_id: farmerInstitutionOrgId,
      government_officer_id: governmentOfficerId,
      commodity_code: commodityCode || null,
      government_support_note: governmentSupportNote || null,
      underlying_contract_id: underlyingContractId || null,
      business_plan_summary: businessPlanSummary || null,
      total_project_value: totalProjectValue ? Number(totalProjectValue) : null,
      target_quantity: targetQuantity ? Number(targetQuantity) : null,
      quantity_unit: quantityUnit || null,
      start_date: startDate || null,
      end_date: endDate || null,
    });
    toast("สร้างข้อตกลงพันธมิตรเพื่อการผลิตเรียบร้อยแล้ว");
    document.getElementById("createAllianceForm").reset();
    await loadAlliances();
  } catch (err) {
    toast("สร้างข้อตกลงไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
  }
  btn.disabled = false;
});

async function initProductiveAlliance() {
  await loadAllianceFormOptions();
  await loadAlliances();
}

document.getElementById("logoutBtn").addEventListener("click", () => AgroLinkAdminAPI.logout());

// เดิมของ dashboard.js (ภาพรวม/คิวอนุมัติ/AWD/เกษตรกร/องค์กร) — independent
// panels, one broken panel doesn't take down the rest of the page.
loadSummaryAndHealth();
loadTraffic();
loadKycQueue();
loadKybQueue();
loadRoleRequestQueue();
loadAwdQueue();
loadAwdConfig();
loadCarbonMarketplaceListings();
loadCarbonMarketplaceOrders();
loadAllFarmers();
loadAllOrgs();
loadCreditModelStatus();

// รวมมาจาก 6 หน้าเดิม
initCooperatives();
initGovernmentOfficers();
initFieldSurvey();
initSatelliteObservations();
initAgrimap();
initFeaturedListings();
initGroupBuys();
loadProductSpecs();
loadRiceTrade();
loadSellerFeeSettings();
loadSellerFeeCharges();
loadQualityDisputes();
loadQualityClaims();
loadFairness();
initCapitalTopup();
initSupport();
initProductiveAlliance();

// ============================================================
// 🤖 AI วิเคราะห์แปลง — AgroLink SatAI กลุ่มที่ 1 (../js/plot-ai-panel.js,
// backend/src/routes/plotai.js) — โหลดครั้งแรกเมื่อเปิดหน้านี้
// ============================================================
let plotAiMounted = false;
document.querySelectorAll('[data-page="plot-ai"]').forEach((btn) => btn.addEventListener("click", () => {
  if (plotAiMounted) return;
  plotAiMounted = true;
  AgroLinkPlotAI.mount(document.getElementById("plotAiHost"), {
    api: AgroLinkAdminAPI, base: "/admin/plot-ai", admin: true,
    onOpenPlot: (unitId) => {
      const v = document.getElementById("plotAiViewer");
      v.style.display = "block";
      AgroLinkSatViewer.mount(v, {
        get: AgroLinkAdminAPI.get, base: "/admin", unitId,
        emptyHint: "กดปุ่ม \"ดึง NDVI ย้อนหลัง 12 เดือน (ทุกแปลง)\" ในหน้า 🛰️ ข้อมูลดาวเทียมก่อน",
      });
      v.scrollIntoView({ behavior: "smooth", block: "start" });
    },
  });
}));

// ============================================================
// 🥛 ทะเบียนตลาดน้ำนม — AgroLink National Dairy โมดูล 04 (js/dairy-directory.js,
// backend/src/routes/dairydirectory.js) — โหลดครั้งแรกเมื่อเปิดหน้านี้
// ============================================================
let dairyDirectoryMounted = false;
document.querySelectorAll('[data-page="dairy-directory"]').forEach((btn) => btn.addEventListener("click", () => {
  if (dairyDirectoryMounted) return;
  dairyDirectoryMounted = true;
  AgroLinkDairyDirectory.mount(document.getElementById("dairyDirectoryHost"), { api: AgroLinkAdminAPI });
}));

// ============================================================
// 🧪 ข้อมูลดิน กพด. (js/ldd-soil.js, backend/src/routes/ldd.js) — โหลดครั้งแรกเมื่อเปิดหน้านี้
// ============================================================
let lddSoilMounted = false;
document.querySelectorAll('[data-page="ldd-soil"]').forEach((btn) => btn.addEventListener("click", () => {
  if (lddSoilMounted) return;
  lddSoilMounted = true;
  AgroLinkLddSoil.mount(document.getElementById("lddSoilHost"), { api: AgroLinkAdminAPI });
}));
