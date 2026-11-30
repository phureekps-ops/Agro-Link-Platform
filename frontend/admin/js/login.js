/**
 * Platform Ops (Admin) login — บัญชีผู้ดูแลรายบุคคล (backend/src/routes/authn.js)
 *
 *   GET /auth/admin/status → เลือกขั้นที่แสดง
 *     - ยังไม่รัน grant_auth_login.sql          → รหัสกลาง ADMIN_PASSCODE แบบเดิม (POST /auth/admin-login)
 *     - ยังไม่มีผู้ดูแลสักคน (bootstrap_required) → สร้างผู้ดูแลคนแรกด้วยรหัสกลาง (ใช้ได้ครั้งเดียว) หรือเข้าแบบเดิมไปก่อน
 *     - มีผู้ดูแลแล้ว                            → อีเมล + รหัสผ่าน → รหัส 6 หลัก (TOTP) หรือสแกน QR ตั้งค่าครั้งแรก
 *   ได้ session แล้วถ้าเป็นรหัสผ่านชั่วคราว → บังคับเปลี่ยนรหัสผ่านก่อนเข้าแดชบอร์ด
 */
const errorBox = document.getElementById("errorBox");
const $ = (id) => document.getElementById(id);
const STEPS = ["stepLoading", "loginForm", "mfaForm", "enrollForm", "pwForm", "bootstrapForm", "passcodeForm"];
let pending = { mfaToken: null, enrollToken: null, password: null };

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.toggle("show", Boolean(message));
}
function step(id) {
  STEPS.forEach((s) => { $(s).style.display = s === id ? "" : "none"; });
  const first = $(id).querySelector("input");
  if (first) setTimeout(() => first.focus(), 0);
}

const MESSAGES = {
  invalid_passcode: "รหัสกลางผู้ดูแลระบบไม่ถูกต้อง",
  passcode_required: "กรุณากรอกรหัสผ่านผู้ดูแลระบบ",
  passcode_login_disabled: "รหัสกลางใช้ไม่ได้แล้ว — เข้าด้วยบัญชีผู้ดูแลรายบุคคล",
  invalid_credentials: "อีเมลหรือรหัสผ่านไม่ถูกต้อง",
  email_and_password_required: "กรุณากรอกอีเมลและรหัสผ่าน",
  account_locked: "บัญชีถูกล็อกชั่วคราวเพราะใส่รหัสผิดหลายครั้ง (อีก {min} นาที) หรือให้ผู้ดูแลคนอื่นปลดล็อก",
  admin_inactive: "บัญชีผู้ดูแลนี้ถูกปิดใช้งาน",
  invalid_mfa_code: "รหัส 6 หลักไม่ถูกต้องหรือถูกใช้ไปแล้ว รอรหัสใหม่จากแอปแล้วลองอีกครั้ง",
  mfa_token_expired: "หมดเวลา กรุณาเริ่มเข้าสู่ระบบใหม่",
  mfa_not_set_up: "บัญชียังไม่ได้ตั้งค่ายืนยันตัวตน 2 ขั้น กรุณาเข้าสู่ระบบใหม่",
  mfa_secret_unreadable: "อ่านค่ายืนยันตัวตน 2 ขั้นไม่ได้ (คีย์เข้ารหัสฝั่งเซิร์ฟเวอร์เปลี่ยน) — ให้ผู้ดูแลคนอื่นกด \"รีเซ็ต MFA\" ให้",
  password_too_short: "รหัสผ่านต้องยาวอย่างน้อย 12 ตัวอักษร",
  password_too_weak: "รหัสผ่านคาดเดาง่ายเกินไป",
  password_unchanged: "รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม",
  invalid_email: "อีเมลไม่ถูกต้อง",
  invalid_display_name: "กรุณากรอกชื่อผู้ดูแล",
  bootstrap_already_done: "มีผู้ดูแลคนแรกแล้ว — เข้าด้วยบัญชีรายบุคคล",
  auth_migration_not_applied: "ฐานข้อมูลยังไม่ได้รัน grant_auth_login.sql",
};
function message(err) {
  const body = err.body || {};
  const t = MESSAGES[err.message] || "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
  return t.replace("{min}", body.retry_after ? Math.ceil(body.retry_after / 60) : "15");
}
async function call(path, data, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { method: data === undefined ? "GET" : "POST", headers, body: data === undefined ? undefined : JSON.stringify(data) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(body.error || `http_${res.status}`); e.status = res.status; e.body = body; throw e; }
  return body;
}
async function guarded(btn, fn) {
  showError("");
  btn.disabled = true;
  try { await fn(); } catch (err) { showError(message(err)); } finally { btn.disabled = false; }
}

function finish(session) {
  AgroLinkAdminAPI.setSession(session);
  if (session.must_change_password) {
    $("pwCurrent").value = pending.password || "";
    step("pwForm");
    return;
  }
  window.location.href = "dashboard.html";
}
function afterPassword(r) {
  if (r.mfa_required) { pending.mfaToken = r.mfa_token; $("mfaInput").value = ""; step("mfaForm"); return; }
  if (r.mfa_enroll_required) {
    pending.enrollToken = r.enroll_token;
    $("enrollQr").innerHTML = r.qr_svg; // SVG ที่ backend สร้างจาก otpauth URI ของบัญชีนี้
    $("enrollSecret").textContent = r.secret.replace(/(.{4})/g, "$1 ").trim();
    $("enrollInput").value = "";
    step("enrollForm");
  }
}

$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  guarded($("loginBtn"), async () => {
    pending.password = $("passwordInput").value;
    afterPassword(await call("/auth/admin/login", { email: $("emailInput").value, password: $("passwordInput").value }));
  });
});
$("mfaForm").addEventListener("submit", (e) => {
  e.preventDefault();
  guarded($("mfaBtn"), async () => finish(await call("/auth/admin/mfa", { mfa_token: pending.mfaToken, code: $("mfaInput").value.trim() })));
});
$("enrollForm").addEventListener("submit", (e) => {
  e.preventDefault();
  guarded($("enrollBtn"), async () => finish(await call("/auth/admin/enroll", { enroll_token: pending.enrollToken, code: $("enrollInput").value.trim() })));
});
$("pwForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if ($("pwNew").value !== $("pwNew2").value) { showError("รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน"); return; }
  guarded($("pwBtn"), async () => {
    const s = AgroLinkAdminAPI.getSession();
    await call("/auth/admin/password", { current_password: $("pwCurrent").value, new_password: $("pwNew").value }, s && s.access_token);
    s.must_change_password = false;
    AgroLinkAdminAPI.setSession(s);
    window.location.href = "dashboard.html";
  });
});
$("bootstrapForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if ($("bsPw").value !== $("bsPw2").value) { showError("รหัสผ่านทั้งสองช่องไม่ตรงกัน"); return; }
  guarded($("bsBtn"), async () => {
    pending.password = $("bsPw").value;
    afterPassword(await call("/auth/admin/bootstrap", {
      passcode: $("bsPasscode").value, display_name: $("bsName").value, email: $("bsEmail").value, password: $("bsPw").value,
    }));
  });
});
$("bsLegacy").addEventListener("click", (e) => { e.preventDefault(); showError(""); step("passcodeForm"); });
$("passcodeForm").addEventListener("submit", (e) => {
  e.preventDefault();
  guarded($("passcodeBtn"), async () => {
    await AgroLinkAdminAPI.login($("passcodeInput").value);
    window.location.href = "dashboard.html";
  });
});

const params = new URLSearchParams(window.location.search);
if (params.get("reason") === "session_expired") {
  showError("เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง");
} else if (params.get("reason") === "not_an_admin") {
  showError("บัญชีนี้ไม่ใช่บัญชีผู้ดูแลระบบ กรุณาเข้าสู่ระบบด้วยบัญชีผู้ดูแลระบบ");
}

(async function start() {
  const s = AgroLinkAdminAPI.getSession();
  if (s && s.access_token && !s.must_change_password) { window.location.href = "dashboard.html"; return; }
  let st;
  try { st = await call("/auth/admin/status"); } catch (e) { st = { migrated: false }; }
  if (s && s.access_token && s.must_change_password) { step("pwForm"); return; }
  if (!st.migrated) step("passcodeForm");
  else if (st.bootstrap_required) step("bootstrapForm");
  else step("loginForm");
})();
