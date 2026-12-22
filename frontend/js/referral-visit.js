/**
 * นับผู้เข้าชมจากลิงก์แนะนำ (?ref=รหัส) — ส่งครั้งเดียวต่อเครื่องต่อวันต่อรหัส ไม่ส่งข้อมูลผู้เข้าชม
 * backend POST /membership/referral/:code/visit · grant_national_member_m5.sql · ใช้ใน signup.html และฟอร์มสมัครเดิม
 */
(function () {
  "use strict";
  var q = new URLSearchParams(window.location.search); var code = (q.get("ref") || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!/^(?:[A-Z0-9]{6,12}|[A-Z]{3}-[A-Z]{3,10}-\d{3,5})$/.test(code) || q.get("assist")) return; // เจ้าหน้าที่ช่วยสมัครไม่ใช่ผู้เข้าชม
  var key = "agrolink_ref_visit"; var day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
  try { var seen = JSON.parse(localStorage.getItem(key) || "{}"); if (seen.day !== day) seen = { day: day, codes: [] }; if (seen.codes.indexOf(code) >= 0) return; seen.codes.push(code); localStorage.setItem(key, JSON.stringify(seen)); } catch (e) { /* เก็บไม่ได้ก็นับตามปกติ */ }
  var api = ["localhost", "127.0.0.1"].indexOf(window.location.hostname) >= 0 ? "http://localhost:4000" : "https://agrolink-backend-vhv6.onrender.com";
  fetch(api + "/membership/referral/" + encodeURIComponent(code) + "/visit", { method: "POST", keepalive: true }).catch(function () { /* การนับไม่กระทบการสมัคร */ });
}());
