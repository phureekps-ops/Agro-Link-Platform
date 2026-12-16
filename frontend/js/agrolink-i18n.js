/**
 * AgroLink — สลับภาษาไทย / English ของพอร์ทัล (Rice Procurement SDS R6)
 *   <script src="../js/agrolink-i18n.js" data-dict="js/i18n-en.js"></script>   ← ใส่ใน <head> ก่อนสคริปต์อื่น
 *
 * หลักการ: หน้าเขียนเป็นภาษาไทยตามเดิม · เมื่อเลือก English สคริปต์นี้แปลข้อความบนหน้า (ข้อความ · placeholder · title ·
 * กล่อง confirm/prompt/alert) จากพจนานุกรม และแปลส่วนที่สร้างใหม่ภายหลังด้วย MutationObserver
 *   - แปลเฉพาะวลีที่อยู่ในพจนานุกรมและไม่ติดกับอักษรไทยอื่น (ชื่อองค์กร/ข้อความที่ผู้ใช้กรอกไม่ถูกตัดคำ)
 *   - ค่าในช่องกรอก (value) ไม่ถูกแปล — ข้อมูลที่ส่งเข้าระบบเหมือนเดิมทุกภาษา
 *   - วันที่/ตัวเลขที่จัดรูปแบบด้วย th-TH จะใช้ en-GB (ปี ค.ศ.) แทน
 *   - ข้อความที่ผู้ใช้กรอกเอง (ชื่อสินค้า หมายเหตุ ฯลฯ) แสดงตามที่กรอก
 * เลือกภาษา: ปุ่ม EN/ไทย (มุมบนขวา หรือในแถบหัวของพอร์ทัล) · ?lang=en|th · จำไว้ใน localStorage "agrolink_lang"
 * ใช้คีย์ localStorage เดียวกับ js/i18n.js (หน้าเว็บสาธารณะ) — ภาษาที่เลือกจึงติดไปทั้งสองฝั่ง · ตัวแปรกลาง: window.AgroLinkPortalI18n { lang, t(), set() }
 */
(function () {
  "use strict";
  var KEY = "agrolink_lang";
  var script = document.currentScript;
  var dictUrl = script && script.dataset.dict ? new URL(script.dataset.dict, location.href).toString() : null;
  var lang = "th";
  try {
    var q = new URLSearchParams(location.search).get("lang");
    if (q === "en" || q === "th") localStorage.setItem(KEY, q);
    lang = localStorage.getItem(KEY) === "en" ? "en" : "th";
  } catch (e) { /* storage ปิด = ไทย */ }

  var api = { lang: lang, t: function (s) { return s; }, set: setLang };
  window.AgroLinkPortalI18n = api;

  function setLang(l) {
    try { localStorage.setItem(KEY, l === "en" ? "en" : "th"); } catch (e) { /* ignore */ }
    var u = new URL(location.href);
    u.searchParams.delete("lang");
    location.replace(u.toString());
  }

  // ---------------------------------------------------------------- ปุ่มสลับภาษา
  function button() {
    if (document.getElementById("alLangBtn")) return;
    var b = document.createElement("button");
    b.type = "button";
    b.id = "alLangBtn";
    b.setAttribute("data-no-i18n", "1");
    b.textContent = lang === "en" ? "ไทย" : "EN";
    b.title = lang === "en" ? "เปลี่ยนเป็นภาษาไทย" : "Switch to English";
    b.setAttribute("aria-label", b.title);
    b.addEventListener("click", function () { setLang(lang === "en" ? "th" : "en"); });
    var host = document.querySelector(".app-header .who");
    if (host) {
      b.className = "logout-btn";
      host.insertBefore(b, host.firstChild);
    } else {
      b.style.cssText = "position:fixed;top:10px;right:12px;z-index:9999;font:600 13px system-ui,sans-serif;padding:6px 12px;border-radius:999px;border:1px solid #c9d3cb;background:#fff;color:#1f6b38;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.12);";
      document.body.appendChild(b);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", button); else button();
  if (lang !== "en") return;

  // ---------------------------------------------------------------- English: วันที่/ตัวเลข
  document.documentElement.lang = "en";
  var fixLocale = function (l) { return l === "th-TH" || l === "th" ? "en-GB" : l; };
  [[Date.prototype, "toLocaleString"], [Date.prototype, "toLocaleDateString"], [Date.prototype, "toLocaleTimeString"], [Number.prototype, "toLocaleString"]].forEach(function (p) {
    var orig = p[0][p[1]];
    p[0][p[1]] = function (l, o) { return orig.call(this, fixLocale(l), o); };
  });

  // ---------------------------------------------------------------- พจนานุกรม + ตัวแปล
  var DICT = null;
  var RE = null;
  var TH = /[ก-๛]/;
  var DAYS = { "จ.": "Mon", "อ.": "Tue", "พ.": "Wed", "พฤ.": "Thu", "ศ.": "Fri", "ส.": "Sat", "อา.": "Sun" };
  var DAY_RUN = /รับของ((?:\s+(?:จ|อ|พฤ|พ|ศ|ส|อา)\.)+)/g;
  var esc = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); };

  function tr(s) {
    if (!RE || !s || !TH.test(s)) return s;
    var out = s.replace(DAY_RUN, function (_, days) {
      return "Receiving " + days.trim().split(/\s+/).map(function (d) { return DAYS[d] || d; }).join(" ");
    });
    return out.replace(RE, function (m) { return DICT[m] !== undefined ? DICT[m] : m; });
  }
  api.t = function (s) { return tr(String(s == null ? "" : s)); };

  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 1 };
  var ATTRS = ["placeholder", "title", "aria-label", "alt"];
  function skip(el) {
    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
      if (SKIP[e.tagName] || e.isContentEditable || e.hasAttribute("data-no-i18n")) return true;
    }
    return false;
  }
  function text(n) {
    var v = n.nodeValue;
    if (!v || !TH.test(v) || skip(n.parentElement)) return;
    var t = tr(v);
    if (t !== v) n.nodeValue = t;
  }
  function attrs(el) {
    if (skip(el)) return;
    for (var i = 0; i < ATTRS.length; i += 1) {
      var a = el.getAttribute(ATTRS[i]);
      if (a && TH.test(a)) { var t = tr(a); if (t !== a) el.setAttribute(ATTRS[i], t); }
    }
    if (el.tagName === "INPUT" && (el.type === "button" || el.type === "submit") && TH.test(el.value)) el.value = tr(el.value);
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { text(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (skip(root)) return; attrs(root); }
    var w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    var n;
    while ((n = w.nextNode())) { if (n.nodeType === 3) text(n); else attrs(n); }
  }

  // กล่องข้อความของเบราว์เซอร์
  ["alert", "confirm"].forEach(function (f) {
    var o = window[f];
    window[f] = function (m) { return o.call(window, tr(String(m == null ? "" : m))); };
  });
  var oPrompt = window.prompt;
  window.prompt = function (m, d) { return oPrompt.call(window, tr(String(m == null ? "" : m)), d); };

  function start() {
    if (!DICT) return;
    var keys = Object.keys(DICT).filter(function (k) { return TH.test(k); }).sort(function (a, b) { return b.length - a.length; });
    // ต้องไม่ติดกับอักษรไทยตัวอื่นทั้งหน้าและหลัง (กันแปลกลางชื่อองค์กร/ข้อความที่ผู้ใช้กรอก)
    RE = new RegExp("(?<![\\u0E01-\\u0E4E])(?:" + keys.map(esc).join("|") + ")(?![\\u0E01-\\u0E4E])", "g");
    document.title = tr(document.title);
    walk(document.body);
    new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i += 1) {
        var m = list[i];
        if (m.type === "characterData") text(m.target);
        else if (m.type === "attributes") attrs(m.target);
        else for (var j = 0; j < m.addedNodes.length; j += 1) walk(m.addedNodes[j]);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  function load() {
    if (window.AGROLINK_I18N_EN) { DICT = window.AGROLINK_I18N_EN; start(); return; }
    if (!dictUrl) return;
    var s = document.createElement("script");
    s.src = dictUrl;
    s.onload = function () { DICT = window.AGROLINK_I18N_EN || {}; start(); };
    document.head.appendChild(s);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load); else load();
}());
