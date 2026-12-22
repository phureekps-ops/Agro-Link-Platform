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
  note.textContent = `สมัครผ่านลิงก์ของพันธมิตรจังหวัด AgroLink (รหัส ${REFERRAL_CODE})`;
  form.prepend(note);
})();

const errorBox = document.getElementById("errorBox");
const registerForm = document.getElementById("registerForm");
const fullNameInput = document.getElementById("fullNameInput");
const phoneInput = document.getElementById("phoneInput");
const nationalIdInput = document.getElementById("nationalIdInput");
const regionSelect = document.getElementById("regionSelect");
const districtSelect = document.getElementById("districtSelect");
const registerBtn = document.getElementById("registerBtn");
// สมาชิกภาพสหกรณ์/หน่วยงาน (ไม่บังคับ) — ค้นหาจากจังหวัดที่เลือกได้เลยถ้ายังไม่พิมพ์ชื่อ (js/membership-picker.js)
const membershipPicker = MembershipPicker.mount(document.getElementById("membershipPicker"), { getProvince: () => regionSelect.value });

// Same province list/lookup used by the venue-marketplace and org
// registration forms — see js/provinces.js.
regionSelect.innerHTML =
  `<option value="">-- เลือกจังหวัด --</option>` +
  TH_PROVINCES.map(([code, name]) => `<option value="${code}">${name}</option>`).join("");

// อำเภอ — cascades from the selected province, same pattern used by the
// province+district filters on marketplace.html/machinery-marketplace.html
// (frontend/js/marketplace.js's populateDistrictOptions) and the
// InputSupplier/Machinery "พื้นที่ให้บริการ" coverage pickers. TH_DISTRICTS
// (js/districts.js) rows are [district_code, name_th, province_code] — see
// that file's own doc comment for the district_code scheme and its
// provenance/verification notes. Disabled until a province is chosen, since
// there's nothing sensible to list before then.
function populateDistrictOptions(provinceCode) {
  if (!provinceCode) {
    districtSelect.innerHTML = `<option value="">-- เลือกจังหวัดก่อน --</option>`;
    districtSelect.disabled = true;
    return;
  }
  districtSelect.innerHTML =
    `<option value="">-- เลือกอำเภอ --</option>` +
    TH_DISTRICTS.filter(([, , provinceCodeOfRow]) => provinceCodeOfRow === provinceCode)
      .map(([code, name]) => `<option value="${code}">${name}</option>`)
      .join("");
  districtSelect.disabled = false;
}

// Changing province invalidates whatever district was picked for the old
// one, so always reset the district select alongside repopulating it.
// จังหวัดจากหน้าเว็บจังหวัด (?region=TH-44 · signup.html ส่งต่อมาเมื่อยังไม่เปิดสมัครด้วย OTP)
window.addEventListener("DOMContentLoaded", () => {
  const r = new URLSearchParams(window.location.search).get("region");
  if (r && !regionSelect.value) { regionSelect.value = r; populateDistrictOptions(regionSelect.value); }
});
regionSelect.addEventListener("change", () => {
  populateDistrictOptions(regionSelect.value);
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

  const fullName = fullNameInput.value.trim();
  const phone = phoneInput.value.trim();
  const nationalId = nationalIdInput.value.trim();
  const regionCode = regionSelect.value;
  const districtCode = districtSelect.value;

  if (!fullName || !phone || !nationalId || !regionCode || !districtCode) {
    showError("กรุณากรอกข้อมูลให้ครบถ้วน");
    return;
  }
  if (!/^\d{13}$/.test(nationalId)) {
    showError("เลขประจำตัวประชาชนต้องเป็นตัวเลข 13 หลัก");
    return;
  }

  registerBtn.disabled = true;
  try {
    // Backend auto-issues a session token on success (same shape as login)
    // and stores it via AgroLinkAPI.register() itself — see js/api.js.
    const body = await AgroLinkAPI.register({ fullName, phone, nationalId, regionCode, districtCode, memberships: membershipPicker.value(), referralCode: REFERRAL_CODE });
    // เปิด OTP แล้ว = ครั้งต่อไปเข้าด้วยเบอร์ที่สมัครได้เลย · มีแค่ LINE = พาไปผูก LINE ก่อน (ไม่งั้นเข้าครั้งหน้าไม่ได้)
    const m = (body && body.login_methods) || {};
    window.location.href = m.line && !m.phone_otp ? "account-security.html?k=agrolink_farmer_session" : "dashboard.html";
  } catch (err) {
    const messages = {
      missing_required_fields: "กรุณากรอกข้อมูลให้ครบถ้วน",
      phone_already_registered: "เบอร์โทรศัพท์นี้ถูกใช้สมัครสมาชิกไปแล้ว",
      national_id_already_registered: "เลขประจำตัวประชาชนนี้ถูกใช้สมัครสมาชิกไปแล้ว",
      subject_claim_collision: "เกิดข้อผิดพลาดในการสมัครสมาชิก กรุณาลองใหม่อีกครั้ง",
      invalid_organization: "หน่วยงานที่เลือกใช้ไม่ได้ กรุณาลบแล้วเลือกใหม่",
      duplicate_organization: "เลือกหน่วยงานซ้ำกัน",
      too_many_memberships: "เลือกหน่วยงานได้สูงสุด 5 แห่ง",
      field_too_long: "เลขสมาชิกยาวเกินไป (ไม่เกิน 40 ตัวอักษร)",
    };
    showError(messages[err.message] || "สมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
    registerBtn.disabled = false;
  }
});

// If already logged in, skip straight to the dashboard.
if (AgroLinkAPI.getSession()) {
  window.location.href = "dashboard.html";
}
