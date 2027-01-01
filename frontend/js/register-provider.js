/**
 * AgroLink — Service-Provider (Organization) Registration.
 *
 * Backs POST /auth/org-register. Unlike frontend/js/register.js (farmer
 * self-registration, which always lands the new farmer straight on their
 * own dashboard since a farmer's dashboard works regardless of KYC
 * status), a freshly-registered organization is NOT guaranteed anywhere
 * useful to go — every org_type self-registerable here (Lender / Buyer /
 * InputSupplier / VillageFund / Logistics / the machinery org_types) DOES
 * now have a dedicated portal (Logistics' own, frontend/logistics/, was
 * added 2026-08-23 — see backend/src/routes/logistics.js), but each
 * portal's own GET /.../dashboard requires kyb_status = 'Verified' (see
 * lender.js / buyer.js / machinery.js / inputsupplier.js / villagefund.js /
 * logistics.js) — a brand-new Pending org would just hit a
 * "kyb_not_verified" state there. We still store the session under that
 * portal's own localStorage key and redirect to its dashboard, which
 * renders a "your application is under review" screen rather than
 * erroring — see lender/js/dashboard.js / buyer/js/dashboard.js /
 * machinery/js/dashboard.js / inputsupplier/js/dashboard.js /
 * villagefund/js/dashboard.js / logistics/js/dashboard.js.
 * ('Cooperative' and 'Mill' were removed from the self-registration
 * dropdown entirely on 2026-07-24 — see ORG_SELF_REGISTER_TYPES in
 * backend/src/routes/auth.js. 'VillageFund' was ADDED to the dropdown on
 * 2026-08-17 for the Farmer 360° View feature — see
 * FARMER_360_ARCHITECTURE.md §6. 'Mill' came BACK and 'RiceBroker' was
 * added on 2026-12-04 for the export-rice market (หยงดิจิทัล) — both land on
 * frontend/ricetrade/, see backend/src/routes/ricetrade.js.)
 */
// รหัสลิงก์ชวนสมัครของพันธมิตรจังหวัด AgroLink (?ref=XXXX · grant_provincial_agent_p1.sql) — จำไว้ระหว่างเปิดหน้าในแท็บนี้
const REFERRAL_CODE = (() => {
  const q = (new URLSearchParams(window.location.search).get("ref") || "").trim().toUpperCase();
  try {
    if (/^(?:[A-Z0-9]{6,12}|[A-Z]{3}-[A-Z]{3,10}-\d{3,5})$/.test(q)) sessionStorage.setItem("agrolink_ref", q);
    return sessionStorage.getItem("agrolink_ref") || "";
  } catch (e) { return /^(?:[A-Z0-9]{6,12}|[A-Z]{3}-[A-Z]{3,10}-\d{3,5})$/.test(q) ? q : ""; }
})();
(() => {
  const form = document.getElementById("registerForm");
  if (!REFERRAL_CODE || !form) return;
  const note = document.createElement("div");
  note.className = "hint";
  note.style.margin = "0 0 12px";
  note.textContent = `สมัครผ่านลิงก์ของ CEO จังหวัด AgroLink (รหัส ${REFERRAL_CODE})`;
  form.prepend(note);
})();


const API_BASE = (["localhost", "127.0.0.1"].includes(window.location.hostname))
  ? "http://localhost:4000"
  : "https://agrolink-backend-vhv6.onrender.com";
// Local dev talks to the backend on localhost:4000. Any other hostname
// (i.e. once this file is served from a Render Static Site) talks to the
// deployed backend instead. Render appends a random suffix to every
// *.onrender.com URL regardless of service name (e.g. "-vhv6" here) --
// if the backend gets redeployed under a new URL, update it above to
// match exactly what's shown on the service's page in the Render
// Dashboard, not just the service name.

const errorBox = document.getElementById("errorBox");
const registerForm = document.getElementById("registerForm");
const successBox = document.getElementById("successBox");
const successDetail = document.getElementById("successDetail");
const loginDivider = document.getElementById("loginDivider");
const loginLenderLink = document.getElementById("loginLenderLink");
const loginCoopLink = document.getElementById("loginCoopLink");
const coopFields = document.getElementById("coopFields");
const loginBuyerLink = document.getElementById("loginBuyerLink");
const loginLogisticsLink = document.getElementById("loginLogisticsLink");
const loginMachineryLink = document.getElementById("loginMachineryLink");
const loginDryingYardLink = document.getElementById("loginDryingYardLink");
const loginFarmerAidFundLink = document.getElementById("loginFarmerAidFundLink");
const loginCommunityEnterpriseLink = document.getElementById("loginCommunityEnterpriseLink");
const registerBtn = document.getElementById("registerBtn");
const claimValueEl = document.getElementById("claimValue");
const copyClaimBtn = document.getElementById("copyClaimBtn");
const continueBtn = document.getElementById("continueBtn");
const backHomeLink = document.getElementById("backHomeLink");

const ORG_TYPE_LABEL = {
  Cooperative: "สหกรณ์การเกษตร",
  Lender: "ผู้ปล่อยกู้", Buyer: "ลานรับซื้อพืชผล", InputSupplier: "ผู้จำหน่ายสินค้า/ปัจจัยการผลิต",
  VillageFund: "กองทุนหมู่บ้าน",
  RiceBroker: "หยง/นายหน้าข้าวสาร (รวบรวมจากโรงสีส่งผู้ส่งออก)",
  Mill: "โรงสีข้าว",
  FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์",
  QualityInspector: "ผู้ตรวจคุณภาพภายนอก (บริษัทตรวจสอบ/ห้องปฏิบัติการ)",
  Logistics: "ผู้ให้บริการขนส่งทางบก",
  MachineryService: "ผู้ให้บริการเครื่องจักรกล (รถไถ/โดรน/รถเกี่ยว/รถบรรทุก)",
  DryingYardService: "บริการลานตากข้าว/โกดังและไซโล",
  FarmerAidFund: "กองทุนสงเคราะห์เกษตรกร",
  AgriCommunityEnterprise: "วิสาหกิจชุมชนด้านการเกษตร",
  SavingsCooperative: "สหกรณ์ออมทรัพย์",
  CreditUnion: "สหกรณ์เครดิตยูเนี่ยน",
  ProvincialAgent: "CEO จังหวัด AgroLink",
  SeafoodSupplier: "ผู้จำหน่ายอาหารทะเล/สัตว์น้ำ", MeatSupplier: "ผู้จำหน่ายเนื้อสัตว์ (ไก่/หมู)", ProduceSupplier: "ผู้จำหน่ายผักผลไม้",
  InsuranceCompany: "บริษัทประกันภัย", BookingProvider: "ผู้ให้บริการที่พัก",
};

// The role_types that share the machinery portal's rate card/routes —
// note DryingYardService got its OWN frontend portal on 2026-09-12 (see
// frontend/dryingyard/) even though it still shares this backend group —
// see src/routes/machinery.js's MACHINERY_ORG_TYPES for the backend side of
// this same list. 'MachineryService' (2026-08-17) is the only one offered
// on the dropdown below now — the four individual entries this used to
// list were consolidated into it (see that file's comment) but stay here
// too, harmlessly unreachable via this form since ORG_TYPE_SELECT no
// longer offers them, in case a future path ever resurrects one.
const MACHINERY_ORG_TYPES = ["MachineryService", "TractorService", "DroneService", "HarvesterService", "TruckService", "DryingYardService"];

// Added 2026-09-06, three explicit requests in sequence: first Buyer,
// MachineryService, Logistics, and InputSupplier had to declare their
// จังหวัด/อำเภอ (province/district) at registration; a follow-up message
// ("ส่วนผู้ปล่อยกู้/กองทุนหมู่บ้าน/บริการลานตากข้าวให้แจ้งจังหวัดและอำเภอ
// ด้วย") extended the same requirement to the 3 remaining self-
// registerable org_types (Lender, VillageFund, DryingYardService) — so
// this is now simply every org_type offered in orgTypeSelect below, with
// no exceptions. Derived from ORG_TYPE_LABEL's own keys (rather than
// hand-listing all 7 a second time) so this list can never silently drift
// out of sync with the dropdown's real options — see
// identity.organization's new region_code/district_code columns
// (grant_org_district.sql) and POST /auth/org-register's matching
// required-for-every-org_type check in backend/src/routes/auth.js. Same
// region_code/district_code scheme as frontend/js/register.js (farmer
// registration): plain text, no DB lookup table, validated only client-
// side against TH_PROVINCES/TH_DISTRICTS.
const ORG_TYPES_REQUIRING_LOCATION = Object.keys(ORG_TYPE_LABEL);

const providerLocationFields = document.getElementById("providerLocationFields");
const providerRegionSelect = document.getElementById("providerRegionSelect");
const providerDistrictSelect = document.getElementById("providerDistrictSelect");
const orgTypeSelect = document.getElementById("orgTypeSelect");
const consumerParams=new URLSearchParams(location.search);
const exporterFlow = consumerParams.get('factory') === 'exporter' && consumerParams.get('type') === 'Buyer' && !consumerParams.has('consumer') && !consumerParams.has('shop');
const feedMillFlow = consumerParams.get('factory') === 'feed_mill' && consumerParams.get('type') === 'Buyer' && !consumerParams.has('consumer') && !consumerParams.has('shop');
const starchMillFlow = consumerParams.get('factory') === 'starch_mill' && consumerParams.get('type') === 'Buyer' && !consumerParams.has('consumer') && !consumerParams.has('shop');
const palmMillFlow = consumerParams.get('factory') === 'palm_mill' && consumerParams.get('type') === 'Buyer' && !consumerParams.has('consumer') && !consumerParams.has('shop');
const producePlantFlow = consumerParams.get('factory') === 'produce_plant' && consumerParams.get('type') === 'Buyer' && !consumerParams.has('consumer') && !consumerParams.has('shop');
const consumerFlow=consumerParams.get("consumer")==="1" && consumerParams.get("type")==="Buyer" && consumerParams.get("shop")!=="1";
const shopFlow = new URLSearchParams(location.search).get("shop")==="1";
const shopGroup = document.getElementById("shopGroup");
const shopTrade = document.getElementById("shopTrade");
const shopOther = document.getElementById("shopOther");
function shopRole(){
  return ({"อาหารทะเล":"SeafoodSupplier","เนื้อสัตว์":"MeatSupplier","ผักและผลไม้":"ProduceSupplier"})[shopGroup.value] || "InputSupplier";
}

providerRegionSelect.innerHTML =
  `<option value="">-- เลือกจังหวัด --</option>` +
  TH_PROVINCES.map(([code, name]) => `<option value="${code}">${name}</option>`).join("");

// Cascades from the selected province — same pattern as js/register.js's
// own populateDistrictOptions (see that file for the full doc comment on
// TH_DISTRICTS's district_code scheme and provenance).
function populateProviderDistrictOptions(provinceCode) {
  if (!provinceCode) {
    providerDistrictSelect.innerHTML = `<option value="">-- เลือกจังหวัดก่อน --</option>`;
    providerDistrictSelect.disabled = true;
    return;
  }
  providerDistrictSelect.innerHTML =
    `<option value="">-- เลือกอำเภอ --</option>` +
    TH_DISTRICTS.filter(([, , provinceCodeOfRow]) => provinceCodeOfRow === provinceCode)
      .map(([code, name]) => `<option value="${code}">${name}</option>`)
      .join("");
  providerDistrictSelect.disabled = false;
}

providerRegionSelect.addEventListener("change", () => {
  populateProviderDistrictOptions(providerRegionSelect.value);
});
// จังหวัดจากหน้าเว็บจังหวัด (?region=TH-44 · signup.html ส่งต่อมาเมื่อยังไม่เปิดสมัครด้วย OTP) — ใส่ให้เมื่อช่องจังหวัดแสดง
orgTypeSelect.addEventListener("change", () => {
  const r = new URLSearchParams(window.location.search).get("region");
  if (r && !providerRegionSelect.value) { providerRegionSelect.value = r; populateProviderDistrictOptions(providerRegionSelect.value); }
});

// Shows/hides + toggles required on the จังหวัด/อำเภอ fields the instant
// the org_type selection changes, rather than only validating at submit —
// an org picking e.g. "ผู้ปล่อยกู้" should never even see fields that
// don't apply to that type.
function updateProviderLocationVisibility() {
  const needsLocation = ORG_TYPES_REQUIRING_LOCATION.includes(orgTypeSelect.value);
  providerLocationFields.style.display = needsLocation ? "" : "none";
  if (!needsLocation) {
    providerRegionSelect.value = "";
    populateProviderDistrictOptions("");
  }
}
orgTypeSelect.addEventListener("change", updateProviderLocationVisibility);
// ขนส่ง: มีใบสมัครแบบทีละขั้นสำหรับเจ้าของรถรายบุคคล (driver-join.html)
orgTypeSelect.addEventListener("change", () => {
  let n = document.getElementById("driverJoinNote"); if (orgTypeSelect.value !== "Logistics" || orgTypeSelect.selectedOptions[0].dataset.code) { if (n) n.remove(); return; } if (n) return;
  n = document.createElement("div"); n.id = "driverJoinNote"; n.className = "hint"; n.style.margin = "8px 0 0";
  n.innerHTML = `เจ้าของรถรายบุคคล ใช้ <a href="driver-join.html${window.location.search}">ใบสมัครแบบทีละขั้น</a> แนบเอกสารรถและใบขับขี่ได้ในคราวเดียว`;
  orgTypeSelect.insertAdjacentElement("afterend", n);
});
// ขนส่งอิสระ (M25): เปิดรับใบสมัครรถรายบุคคลแล้ว = ไปใบสมัครที่แนบเอกสารรถได้ในคราวเดียว · ยังไม่เปิด = สมัครบัญชีด้วยฟอร์มนี้ก่อน
let soloOpen = null;
orgTypeSelect.addEventListener("change", async () => {
  const solo = () => (orgTypeSelect.selectedOptions[0] || {}).dataset?.portal === "independent";
  const nameL = document.querySelector('[for="orgNameInput"]'); const taxL = document.querySelector('[for="taxIdInput"]');
  const draw = () => {
    const old = document.getElementById("soloNote"); if (old) old.remove();
    if (!consumerFlow) { nameL.textContent = solo() ? "ชื่อและนามสกุล" : "ชื่อองค์กร/ธุรกิจ"; taxL.textContent = solo() ? "เลขประจำตัวประชาชน 13 หลัก" : "เลขประจำตัวผู้เสียภาษี"; }
    const away = solo() && soloOpen === true; // กรอกในใบสมัครขนส่งอิสระแทน ฟอร์มนี้จึงเหลือแค่ปุ่มไปต่อ
    [registerBtn, ...["orgNameInput", "taxIdInput", "notifyEmailInput"].map((id) => document.getElementById(id).closest(".field"))].forEach((x) => { x.style.display = away ? "none" : ""; }); if (away) providerLocationFields.style.display = "none";
    document.getElementById("orgNameInput").placeholder = solo() ? "เช่น สมชาย ใจดี" : "เช่น สหกรณ์การเกษตรตัวอย่าง จำกัด";
    if (!solo()) return;
    const n = document.createElement("div"); n.id = "soloNote"; n.className = "hint"; n.style.margin = "10px 0 0";
    n.innerHTML = soloOpen ? `<p style="margin:0 0 10px;">กรอกข้อมูลผู้ขับ รถ และแนบเอกสารในใบสมัครเดียว</p><a class="btn btn-primary" style="display:block; text-align:center; text-decoration:none; color:#fff;" href="driver-join.html${window.location.search}">ไปใบสมัครขนส่งอิสระ</a>` : "สมัครบัญชีไว้ก่อน เมื่อส่วนกลางอนุมัติแล้ว เพิ่มข้อมูลรถและยื่นเอกสารได้ในพอร์ทัลขนส่งอิสระ";
    orgTypeSelect.insertAdjacentElement("afterend", n);
  };
  draw();
  if (solo() && soloOpen === null) { soloOpen = await fetch(`${API_BASE}/transport-join/options`).then((r) => (r.ok ? r.json() : {})).then((o) => o.join_open === true).catch(() => false); draw(); }
});
// สหกรณ์การเกษตร: เลขทะเบียนสหกรณ์ (บังคับ) + จำนวนสมาชิก
orgTypeSelect.addEventListener("change", () => {
  const isCoop = orgTypeSelect.value === "Cooperative";
  coopFields.style.display = isCoop ? "" : "none";
  document.getElementById("coopRegNoInput").required = isCoop;
});

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.add("show");
}
function hideError() {
  errorBox.classList.remove("show");
}

registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();

  if(shopFlow && (!shopGroup.value || !shopTrade.value || orgTypeSelect.value!==shopRole() ||
     (shopGroup.value==="อื่น ๆ" && shopOther.value.trim().length<2))){
    showError("กรุณาเลือกกลุ่มสินค้าและรูปแบบการขาย หากเลือกอื่น ๆ ให้ระบุสินค้าอย่างน้อย 2 ตัวอักษร"); return;
  }
  const orgName = document.getElementById("orgNameInput").value.trim();
  const taxId = document.getElementById("taxIdInput").value.trim();
  const orgType = document.getElementById("orgTypeSelect").value;
  // รถไฟ เรือ อากาศ: องค์กรประเภท Logistics ที่ทำงานในพอร์ทัลของตน
  const picked = orgTypeSelect.selectedOptions[0];
  const carrier = picked && picked.dataset.code ? { code: picked.dataset.code, portal: picked.dataset.portal, label: picked.textContent } : null;
  if (carrier && carrier.portal === "independent" && soloOpen) { location.assign("driver-join.html" + location.search); return; }
  if(consumerFlow && (orgType!=='Buyer'|| !/^[1-8][0-9]{12}$/.test(taxId) ||
    (11-[...taxId.slice(0,12)].reduce((n,d,i)=>n+Number(d)*(13-i),0)%11)%10!==Number(taxId[12]))){
    showError('กรุณาตรวจเลขประจำตัวประชาชน 13 หลัก');return;
  }
  const needsLocation = ORG_TYPES_REQUIRING_LOCATION.includes(orgType);
  const regionCode = needsLocation ? providerRegionSelect.value : "";
  const districtCode = needsLocation ? providerDistrictSelect.value : "";

  if (!orgName || !taxId || !orgType) {
    showError("กรุณากรอกข้อมูลให้ครบถ้วน");
    return;
  }
  if (!/^\d{13}$/.test(taxId)) {
    showError("เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก");
    return;
  }
  if (needsLocation && (!regionCode || !districtCode)) {
    showError("กรุณาเลือกจังหวัดและอำเภอที่ตั้งธุรกิจ");
    return;
  }
  const isCoop = orgType === "Cooperative";
  const coopRegNo = isCoop ? document.getElementById("coopRegNoInput").value.trim() : "";
  const coopMembers = isCoop ? document.getElementById("coopMemberCountInput").value.trim() : "";
  const notifyEmail = (document.getElementById("notifyEmailInput") || { value: "" }).value.trim();
  if (notifyEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(notifyEmail)) {
    showError("รูปแบบอีเมลไม่ถูกต้อง");
    return;
  }
  if (isCoop && coopRegNo.length < 2) {
    showError("กรุณากรอกเลขทะเบียนสหกรณ์");
    return;
  }

  registerBtn.disabled = true;
  try {
    const res = await fetch(`${API_BASE}/auth/org-register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        org_name: orgName,
        tax_id: taxId,
        org_type: orgType,
        business_code: carrier ? carrier.code : undefined,
        region_code: regionCode || undefined,
        district_code: districtCode || undefined,
        cooperative_registration_no: coopRegNo || undefined,
        member_count_reported: coopMembers === "" ? undefined : Number(coopMembers),
        notify_email: notifyEmail || undefined,
        referral_code: REFERRAL_CODE || undefined,
      }),
    });
    const body = await res.json().catch(() => ({}));

    if (!res.ok) {
      const messages = {
        missing_required_fields: "กรุณากรอกข้อมูลให้ครบถ้วน",
        invalid_org_type: "ประเภทธุรกิจที่เลือกไม่ถูกต้อง",
        tax_id_already_registered: "เลขประจำตัวผู้เสียภาษีนี้ถูกใช้สมัครไปแล้ว",
        coop_registration_no_taken: "เลขทะเบียนสหกรณ์นี้มีบัญชีในระบบแล้ว — หากเป็นสหกรณ์ของท่าน กรุณาติดต่อทีมงาน AgroLink",
        invalid_member_count: "จำนวนสมาชิกไม่ถูกต้อง",
        invalid_email: "รูปแบบอีเมลไม่ถูกต้อง",
        invalid_province_code: "กรุณาเลือกจังหวัดที่ตั้งสหกรณ์",
      };
      showError(messages[body.error] || "สมัครไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
      registerBtn.disabled = false;
      return;
    }

    // Added 2026-08-23: which portal (if any) this org_type redirects to,
    // and under which localStorage key its session is stored — same
    // mapping as before, just no longer an immediate redirect. We now
    // ALWAYS stop here and show the claim first (see successBox below);
    // the org only moves on to their dashboard once they click "ไปที่
    // แดชบอร์ดของฉัน", by which point they've had a chance to copy the
    // sub claim that is their only way back in later (see
    // src/routes/auth.js's org-register comment for why this matters).
    // 'Logistics' was added the same day, once frontend/logistics/ (see
    // backend/src/routes/logistics.js) closed the "one remaining
    // self-registerable org_type with no portal" gap.
    // ประเภทที่ใช้บทบาทร่วมกันแต่ทำงานคนละพอร์ทัล (ตัวเลือกที่มี data-portal · lib/memberCatalog.js)
    const at = (sessionKey, dashboardUrl) => ({ sessionKey, dashboardUrl });
    const PORTAL_OF = {
      rail: at("agrolink_carrier_session", "rail.html"), ocean: at("agrolink_carrier_session", "ocean.html"), air: at("agrolink_carrier_session", "air.html"),
      shipping: at("agrolink_shipping_session", "shipping.html"), independent: at("agrolink_logistics_session", "independent-driver.html"),
      merchant: at("agrolink_inputsupplier_session", "inputsupplier/merchant.html"), inputsupplier: at("agrolink_inputsupplier_session", "inputsupplier/dashboard.html"),
      feedmill: at("agrolink_ricetrade_session", "ricetrade/feed-mill.html"), starchmill: at("agrolink_ricetrade_session", "ricetrade/starch-mill.html"), palmmill: at("agrolink_ricetrade_session", "ricetrade/palm-mill.html"), produceplant: at("agrolink_ricetrade_session", "ricetrade/produce-plant.html"),
      booking: at("agrolink_booking_session", "booking/dashboard.html"), rental: at("agrolink_booking_session", "rental/dashboard.html"),
    };
    const PORTAL_BY_ORG_TYPE = {
      // พอร์ทัลสหกรณ์ (สมัครเองได้ตั้งแต่ 2026-12-09 — รอทีมงานอนุมัติ KYB)
      Cooperative: { sessionKey: "agrolink_coop_session", dashboardUrl: "coop/dashboard.html" },
      Lender: { sessionKey: "agrolink_lender_session", dashboardUrl: "lender/dashboard.html" },
      Buyer: exporterFlow ? { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/index.html?product=" + encodeURIComponent(consumerParams.get('product') || '') } : palmMillFlow ? { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/palm-mill.html" } : producePlantFlow ? { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/produce-plant.html" } : starchMillFlow ? { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/starch-mill.html" } : feedMillFlow ? { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/feed-mill.html" } : { sessionKey: "agrolink_buyer_session", dashboardUrl: consumerFlow?"consumer.html?as=buyer":"buyer/dashboard.html" },
      InputSupplier: { sessionKey: "agrolink_inputsupplier_session", dashboardUrl: "inputsupplier/dashboard.html" },
      VillageFund: { sessionKey: "agrolink_villagefund_session", dashboardUrl: "villagefund/dashboard.html" },
      Logistics: { sessionKey: "agrolink_logistics_session", dashboardUrl: "logistics/dashboard.html" },
      // ตลาดข้าวสารส่งออก (หยงดิจิทัล, backend/src/routes/ricetrade.js) — หยงและโรงสีใช้พอร์ทัลเดียวกัน
      RiceBroker: { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/dashboard.html" },
      Mill: { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/mill.html" },
      FeedSupplier: { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/dashboard.html" },
      QualityInspector: { sessionKey: "agrolink_ricetrade_session", dashboardUrl: "ricetrade/dashboard.html" },
      // Split out of the shared machinery portal into its own dedicated
      // frontend on 2026-09-12 (see frontend/dryingyard/) — listed
      // explicitly here (ahead of the MACHINERY_ORG_TYPES fallback below)
      // so a newly-registered DryingYardService org lands on ITS OWN
      // dashboard rather than the machinery one.
      DryingYardService: { sessionKey: "agrolink_dryingyard_session", dashboardUrl: "dryingyard/dashboard.html" },
      // 'Bundle' org_types (see MULTI_ROLE_ORGANIZATION_ARCHITECTURE.md +
      // grant_farmer_aid_fund_community_enterprise.sql) — each lands on its
      // own combined dashboard (frontend/farmeraidfund/,
      // frontend/communityenterprise/) which embeds the SAME real Lender/
      // MachineryService/InputSupplier/Buyer portals via iframe once KYB
      // bundle-grants all 4 underlying roles, plus its own Group Order tab.
      FarmerAidFund: { sessionKey: "agrolink_farmeraidfund_session", dashboardUrl: "farmeraidfund/dashboard.html" },
      AgriCommunityEnterprise: { sessionKey: "agrolink_communityenterprise_session", dashboardUrl: "communityenterprise/dashboard.html" },
      // สินเชื่อระหว่างสหกรณ์ (backend/src/routes/coopLending.js /savings/*)
      SavingsCooperative: { sessionKey: "agrolink_savingscoop_session", dashboardUrl: "savingscoop/dashboard.html" },
      CreditUnion: { sessionKey: "agrolink_savingscoop_session", dashboardUrl: "savingscoop/dashboard.html" },
      // พันธมิตรจังหวัด (grant_provincial_agent_p1.sql) — ทีมงานอนุมัติ KYB แล้วมอบเขตจังหวัด
      ProvincialAgent: { sessionKey: "agrolink_agent_session", dashboardUrl: "agent/dashboard.html" },
      // ผู้จำหน่ายอาหารสด — อนุมัติ KYB แล้วได้บทบาทผู้จำหน่ายสินค้า/ปัจจัยการผลิต ใช้พอร์ทัลผู้จำหน่ายปัจจัยการผลิต (grant_food_supplier_portal.sql)
      SeafoodSupplier: { sessionKey: "agrolink_inputsupplier_session", dashboardUrl: "inputsupplier/merchant.html" },
      MeatSupplier: { sessionKey: "agrolink_inputsupplier_session", dashboardUrl: "inputsupplier/merchant.html" },
      ProduceSupplier: { sessionKey: "agrolink_inputsupplier_session", dashboardUrl: "inputsupplier/merchant.html" },
      BookingProvider: { sessionKey: "agrolink_booking_session", dashboardUrl: "booking/dashboard.html" },
    };
    const portal = carrier ? PORTAL_OF[carrier.portal] : PORTAL_BY_ORG_TYPE[orgType] || (MACHINERY_ORG_TYPES.includes(orgType)
      ? { sessionKey: "agrolink_machinery_session", dashboardUrl: "machinery/dashboard.html" }
      : null);

    registerForm.style.display = "none";
    loginDivider.style.display = "none";
    loginLenderLink.style.display = "none";
    if (loginCoopLink) loginCoopLink.style.display = "none";
    loginBuyerLink.style.display = "none";
    loginLogisticsLink.style.display = "none";
    loginMachineryLink.style.display = "none";
    loginDryingYardLink.style.display = "none";
    loginFarmerAidFundLink.style.display = "none";
    loginCommunityEnterpriseLink.style.display = "none";

    successDetail.textContent = portal
      ? `"${orgName}" (${carrier ? carrier.label : ORG_TYPE_LABEL[orgType] || orgType}) อยู่ระหว่างการตรวจสอบ (KYB) — เมื่อเจ้าหน้าที่อนุมัติแล้ว ท่านจะเห็นข้อมูลเต็มรูปแบบในแดชบอร์ด`
      : `"${orgName}" (${carrier ? carrier.label : ORG_TYPE_LABEL[orgType] || orgType}) อยู่ระหว่างการตรวจสอบ (KYB) ` +
        "เจ้าหน้าที่ผู้ดูแลระบบจะตรวจสอบและติดต่อกลับเมื่ออนุมัติแล้ว";

    claimValueEl.textContent = body.external_subject_claim || "(ไม่พบรหัส — กรุณาติดต่อผู้ดูแลระบบ)";
    // เปิดการเข้าด้วยเบอร์มือถือ/LINE แล้ว (backend/src/routes/authn.js): รหัสข้างบนใช้ได้ครั้งเดียวเพื่อผูกเบอร์/LINE
    const lm = body.login_methods || {};
    const bindNote = document.getElementById("bindNote") || document.createElement("div");
    bindNote.id = "bindNote";
    bindNote.style.cssText = "font-size:13px; line-height:1.6; background:#e9f6ee; color:#1f5f3f; border-radius:8px; padding:10px 12px; margin:10px 0;";
    if (lm.binding_required) {
      bindNote.innerHTML = "🔐 ระบบเข้าสู่ระบบด้วย<b>เบอร์มือถือ" + (lm.line ? " หรือ LINE" : "") + "</b> — รหัสข้างบนใช้ได้<b>ครั้งเดียว</b>เพื่อผูกช่องทางเข้าสู่ระบบ" +
        (portal ? ' <a href="account-security.html?k=' + portal.sessionKey + '">ผูกเบอร์/LINE ตอนนี้เลย</a> (แนะนำ) แล้วครั้งต่อไปเข้าด้วยเบอร์/LINE ได้ทันที'
          : " หลังได้รับอนุมัติ ให้กรอกรหัสนี้ที่หน้าเข้าสู่ระบบแล้วผูกเบอร์/LINE");
      claimValueEl.parentNode.parentNode.appendChild(bindNote);
    } else if (bindNote.parentNode) {
      bindNote.remove();
    }

    if (portal) {
      localStorage.setItem(portal.sessionKey, JSON.stringify(body));
      if(shopFlow && body.subject_id){
        try {
          localStorage.setItem("shopDraft:"+body.subject_id,JSON.stringify({
            product_group:shopGroup.value==="อื่น ๆ"?shopOther.value.trim():shopGroup.value,
            trade_mode:shopTrade.value, province_code:regionCode, district_code:districtCode
          }));
        } catch { /* ร้านกรอกเองได้ในหน้าสาขา */ }
      }
      continueBtn.style.display = "";
      backHomeLink.style.display = "none";
      continueBtn.onclick = () => { window.location.href = portal.dashboardUrl; };
    } else {
      continueBtn.style.display = "none";
      backHomeLink.style.display = "";
    }

    successBox.style.display = "block";
  } catch (err) {
    showError("สมัครไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    registerBtn.disabled = false;
  }
});

copyClaimBtn.addEventListener("click", async () => {
  const value = claimValueEl.textContent;
  try {
    await navigator.clipboard.writeText(value);
    copyClaimBtn.textContent = "คัดลอกแล้ว!";
  } catch (err) {
    // Clipboard API can be blocked (older browser, insecure context, denied
    // permission) — the code is already visible and selectable in the box
    // above, so fall back to just telling the org to select it manually
    // rather than failing silently.
    copyClaimBtn.textContent = "คัดลอกไม่ได้ — เลือกคัดลอกเอง";
  }
  setTimeout(() => { copyClaimBtn.textContent = "คัดลอก"; }, 2500);
});

// ?type=Cooperative (ลิงก์จากหน้าเข้าสู่ระบบสหกรณ์) — เลือกประเภทให้ล่วงหน้า
(() => {
  let t = new URLSearchParams(window.location.search).get("type");
  if (t === "RiceCollector") t = "Buyer"; // ลิงก์เก่าของผู้รวบรวมข้าว = ลานรับซื้อพืชผล
  const mode = [...orgTypeSelect.options].find((o) => o.dataset.portal && o.dataset.portal === (feedMillFlow ? "feedmill" : starchMillFlow ? "starchmill" : palmMillFlow ? "palmmill" : producePlantFlow ? "produceplant" : t)); // feedmill | starchmill | produceplant | ?type=rail | ocean | air | shipping | independent | merchant | inputsupplier | booking | rental
  if (mode) { mode.selected = true; orgTypeSelect.dispatchEvent(new Event("change")); return; }
  if (t && [...orgTypeSelect.options].some((o) => o.value === t)) {
    orgTypeSelect.value = t;
    orgTypeSelect.dispatchEvent(new Event("change"));
  }
})();

// ผู้ส่งออกและโรงงานใช้บทบาท Buyer เดียวกับลานรับซื้อ — แสดงชื่อให้ตรงกับที่กำลังสมัคร
{
  const own = exporterFlow ? 'ผู้ส่งออกข้าวและพืชไร่' : '';
  if (own) { ORG_TYPE_LABEL.Buyer = own; const o = [...orgTypeSelect.options].find((x) => x.value === 'Buyer'); if (o) o.textContent = own; }
}
if (exporterFlow) {
  document.title = 'สมัครผู้ส่งออกข้าวและพืชไร่ | AgroLink';
  document.querySelector('h1').textContent = 'สมัครผู้ส่งออกข้าวและพืชไร่';
  document.querySelector('.login-sub').textContent = 'สมัครบัญชีองค์กรผู้ซื้อเพื่อเปิดรับซื้อข้าวและพืชไร่จากโรงสี สหกรณ์ และผู้รวบรวม';
  orgTypeSelect.disabled = true;
}
if (feedMillFlow) {
  document.title = 'สมัครโรงงานอาหารสัตว์ | AgroLink';
  document.querySelector('h1').textContent = 'สมัครโรงงานอาหารสัตว์';
  document.querySelector('.login-sub').textContent = 'สมัครในบทบาทผู้ซื้อ เมื่อได้รับอนุมัติแล้ว ให้เพิ่มจุดรับสินค้าและเลือกประเภทโรงงานอาหารสัตว์';
  orgTypeSelect.disabled = true;
}
if (starchMillFlow) {
  document.title = 'สมัครโรงงานแป้งมัน | AgroLink';
  document.querySelector('h1').textContent = 'สมัครโรงงานแป้งมัน';
  document.querySelector('.login-sub').textContent = 'สมัครในบทบาทผู้ซื้อ เมื่อได้รับอนุมัติแล้ว ให้เพิ่มจุดรับซื้อมันสำปะหลังสดและเลือกประเภทโรงงานแปรรูป';
  orgTypeSelect.disabled = true;
}
if (palmMillFlow) {
  document.title = 'สมัครโรงงานสกัดน้ำมันปาล์ม | AgroLink';
  document.querySelector('h1').textContent = 'สมัครโรงงานสกัดน้ำมันปาล์ม';
  document.querySelector('.login-sub').textContent = 'สมัครเป็นผู้ซื้อ เมื่อผ่านอนุมัติแล้วเพิ่มจุดรับปาล์มสดประเภทโรงงานแปรรูป และขอสิทธิ์ผู้ขายในบัญชีเดิม';
  orgTypeSelect.disabled = true;
}
if (producePlantFlow) {
  document.title = 'สมัครโรงงานแปรรูปผักผลไม้ | AgroLink';
  document.querySelector('h1').textContent = 'สมัครโรงงานแปรรูปผักผลไม้';
  document.querySelector('.login-sub').textContent = 'สมัครในบทบาทผู้ซื้อ เมื่อได้รับอนุมัติแล้ว ให้เพิ่มจุดรับซื้อผักผลไม้สดและเลือกประเภทโรงงานแปรรูป';
  orgTypeSelect.disabled = true;
}
if(consumerFlow){
  document.title='AgroLink — สมัครสมาชิกทั่วไป';
  document.querySelector('.login-brand h1').textContent='สมัครสมาชิกทั่วไป';
  document.querySelector('.login-sub').textContent='เมื่อผ่านการตรวจสอบแล้ว คุณสามารถซื้อสินค้าและเรียกรถรับ–ส่งของได้';
  orgTypeSelect.closest('.field').hidden=true;
  ORG_TYPE_LABEL.Buyer='สมาชิกทั่วไป';
  document.querySelector('[for="orgNameInput"]').textContent='ชื่อและนามสกุล';
  document.getElementById('orgNameInput').placeholder='ชื่อจริงและนามสกุล';
  document.querySelector('[for="taxIdInput"]').textContent='เลขประจำตัวประชาชน 13 หลัก';
}
if(shopFlow){
  document.querySelector('.login-sub').textContent='สมัครร้านค้าและแผงค้าส่ง/ค้าปลีก ใช้บัญชีร้านเดียวกันซื้อสินค้าเข้าร้านและขายสินค้าได้เมื่อผ่านการตรวจสอบ';
  document.getElementById('shopFields').hidden=false;
  orgTypeSelect.closest('.field').hidden=true;
  shopGroup.required=shopTrade.required=true;
  for(const g of ["อาหารทะเล","ผักและผลไม้","เนื้อสัตว์","ข้าวสาร","ของชำ","อาหารสดและแปรรูป","ไข่และผลิตภัณฑ์นม","น้ำดื่ม","น้ำแข็ง","ปุ๋ยและปัจจัยการผลิต","อุปกรณ์การเกษตร","อาหารสัตว์","วัสดุก่อสร้าง","เครื่องใช้ไฟฟ้า","เชื้อเพลิง","ของใช้ในครัวเรือน","อื่น ๆ"])shopGroup.add(new Option(g,g));
  const syncShop=()=>{
    shopOther.hidden=shopGroup.value!=="อื่น ๆ";
    shopOther.required=!shopOther.hidden;
    orgTypeSelect.value=shopRole();
    orgTypeSelect.dispatchEvent(new Event("change"));
  };
  shopGroup.onchange=syncShop;
  syncShop();
}
