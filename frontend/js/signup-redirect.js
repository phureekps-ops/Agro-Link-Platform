/**
 * ฟอร์มสมัครเดิม → หน้าสมัครเดียว (signup.html) เมื่อเปิดสมัครด้วย OTP แล้ว (backend GET /membership/signup-options)
 * ยังไม่ตั้ง SMS / ระบุประเภทมาในลิงก์ (?type=…) / ?classic=1 / เริ่มกรอกแล้ว = ใช้ฟอร์มเดิมต่อ
 */
(function () {
  "use strict";
  var q = new URLSearchParams(window.location.search); if (q.get("classic") || q.get("type")) return;
  var typed = false; document.addEventListener("input", function () { typed = true; }, { once: true });
  var api = ["localhost", "127.0.0.1"].indexOf(window.location.hostname) >= 0 ? "http://localhost:4000" : "https://agrolink-backend-vhv6.onrender.com";
  fetch(api + "/membership/signup-options").then(function (r) { return r.ok ? r.json() : {}; }).then(function (o) {
    if (o.open && !typed) window.location.replace("signup.html" + window.location.search);
  }).catch(function () { /* ใช้ฟอร์มเดิม */ });
}());
