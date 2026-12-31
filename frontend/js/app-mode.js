// โหมดแอปมือถือ (mobile/ · Capacitor): ทำงานเฉพาะเมื่อหน้าเว็บเปิดในแอป AgroLink ที่ดูจาก "AgroLinkApp/" ใน user agent · เปิดในเบราว์เซอร์ปกติไฟล์นี้ไม่ทำอะไรเลย
//   แถบล่าง กลับ หน้าแรก สแกน บัญชี · เปิดไฟล์และป้ายพิมพ์ผ่านหน้าต่างแชร์ของเครื่อง · ลิงก์ในแอปไม่เปิดหน้าต่างใหม่
//   ซ่อนการขายแพ็กเกจและปุ่ม LINE/Google ตามกติกาของ App Store (3.1.1 และ 4.8) · ต้องโหลดใน <head> ก่อนสคริปต์อื่น
(function () {
  "use strict";
  var m = /AgroLinkApp\/([\d.]+)/.exec(navigator.userAgent); if (!m) return;
  var ROOT = new URL("..", document.currentScript.src).href; var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent); var framed = false; try { framed = window.self !== window.top; } catch (e) { framed = true; }
  var OUT = /*OUT*/["about","about-video","advisor","agri-insurance-ecosystem","agrolink-platform-article","ai-satellite-guide","auction-intro","auction-place","biomass-economy","biomass-portal","business-model","buyer-portal","carbon-credit-article","carbon-module-guide","coop-portal","custom-fertilizer","demo-preview","finance-partners","finance-portal","for-farmers","for-farmers-aquaculture","for-farmers-crop","for-farmers-livestock","gov-portal","guide-coop-fertilizer-auction","guide-machinery-booking","input-supplier-portal","insurance-marketplace","insurance-portal","integrated-cassava-business","integrated-coconut-business","integrated-corn-business","integrated-dairy-business","integrated-durian-business","integrated-longan-business","integrated-palmoil-business","integrated-rice-business","integrated-seabass-business","integrated-shrimp-business","integrated-sugarcane-business","logistics-api","logistics-portal","machinery-portal","market-tech","marketplace-partners","processing-portal","production-cycle-template","province","rap-t-coffee","rap-t-project","rap-t-shrimp","rap-t-tilapia","straw-mushroom-cooperative","technology-partners","traceability-article"]/*END*/; // หน้าเว็บทั่วไปที่ไม่มีไฟล์นี้ เปิดในเบราว์เซอร์แทน เพราะไม่มีแถบกลับ (tools/app-pages.js เขียนรายการนี้)
  var plug = function (name, method, opt) { var c = window.Capacitor; return c && c.nativePromise ? c.nativePromise(name, method, opt || {}) : Promise.reject(new Error("no_native")); };
  document.documentElement.classList.add("in-app"); if (framed) document.documentElement.classList.add("in-app-frame");

  // ---------------------------------------------------------------- ข้อความสั้น
  function say(text, ms) { var t = document.getElementById("apSay"); if (!t) { t = document.createElement("div"); t.id = "apSay"; t.setAttribute("role", "status"); document.body.appendChild(t); } t.textContent = text; t.hidden = false; clearTimeout(say.t); say.t = setTimeout(function () { t.hidden = true; }, ms || 3500); }

  // ---------------------------------------------------------------- ไฟล์: บันทึกชั่วคราวแล้วเปิดหน้าต่างแชร์ของเครื่อง (บันทึก ส่ง LINE หรือพิมพ์)
  function clean(n) { return String(n || "agrolink").replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 80); }
  function shareBlob(blob, name) {
    return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(String(r.result).split(",")[1] || ""); }; r.onerror = no; r.readAsDataURL(blob); })
      .then(function (data) { return plug("Filesystem", "writeFile", { path: clean(name), data: data, directory: "CACHE" }); })
      .then(function (f) { return plug("Share", "share", { title: name, files: [f.uri], dialogTitle: "บันทึกหรือส่งไฟล์" }); })
      .catch(function (e) { if (!/cancel/i.test(String(e && e.message))) say("เปิดไฟล์ไม่ได้ ลองใหม่ หรือเปิดจากเว็บ agrolinkthai.com"); });
  }
  var EXT = { "application/pdf": ".pdf", "text/csv": ".csv", "text/html": ".html", "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx" };
  function openFile(url, name) { return fetch(url).then(function (r) { return r.blob(); }).then(function (b) { return shareBlob(b, name || "agrolink-" + Date.now() + (EXT[b.type.split(";")[0]] || "")); }, function () { say("เปิดไฟล์ไม่ได้ ลองใหม่"); }); }

  // ---------------------------------------------------------------- ลิงก์
  function go(url) {
    if (!url) return; if (/^(blob|data):/.test(url)) { openFile(url); return; } var u; try { u = new URL(url, location.href); } catch (e) { return; }
    if (u.origin === location.origin) {
      var p = u.pathname.replace(/^\/+/, "").replace(/\.html$/, ""); if (p === "" || p === "index" || p === "member-portals") { location.href = ROOT + "app.html"; return; }
      if (/^(admin|workos|nextgen77|knowledge|nextgen-thailand)(\/|$)/.test(p) || OUT.indexOf(p) >= 0) { plug("Browser", "open", { url: u.href }).catch(function () { location.href = u.href; }); return; }
      location.href = u.href; return;
    }
    if (/^https?:$/.test(u.protocol) && !/(^|\.)(line\.me|google\.com|goo\.gl|facebook\.com|m\.me)$/.test(u.hostname)) { plug("Browser", "open", { url: u.href }).catch(function () { location.href = u.href; }); return; }
    location.href = u.href; // line.me แผนที่ tel: และ mailto: แอปส่งต่อให้แอปของเครื่อง
  }
  /** หน้าต่างใหม่ในแอปไม่มีจริง: หน้าเดิมเขียนเอกสารลงกรอบซ่อน แล้วสั่งพิมพ์ = เปิดหน้าต่างแชร์ */
  function popup() {
    var f = document.createElement("iframe"); f.setAttribute("aria-hidden", "true"); f.style.cssText = "position:fixed;left:-9999px;width:800px;height:1000px;border:0"; document.body.appendChild(f); var done = false;
    var loc = { assign: function (u) { this.href = u; }, replace: function (u) { this.href = u; } }; Object.defineProperty(loc, "href", { get: function () { return "about:blank"; }, set: function (u) { w.close(); go(u); } });
    var print = function () { if (done) return; done = true; setTimeout(function () { var d = f.contentDocument; var html = "<!doctype html>" + d.documentElement.outerHTML; var name = (d.title || "เอกสาร-agrolink") + ".html"; shareBlob(new Blob([html], { type: "text/html" }), name).then(function () { done = false; }); say("เลือกเปิดในเบราว์เซอร์เพื่อพิมพ์ หรือส่งไฟล์ไปเครื่องที่มีเครื่องพิมพ์", 6000); }, 400); };
    var w = { closed: false, opener: null, print: print, focus: function () {}, blur: function () {}, close: function () { w.closed = true; setTimeout(function () { f.remove(); }, 8000); }, addEventListener: function (t, fn) { if (t === "load") setTimeout(fn, 300); }, setTimeout: window.setTimeout.bind(window) };
    Object.defineProperty(w, "document", { get: function () { var x = f.contentWindow; if (x && x.print !== print) x.print = print; return f.contentDocument; } }); Object.defineProperty(w, "location", { get: function () { return loc; }, set: function (u) { loc.href = u; } }); Object.defineProperty(w, "onload", { set: function (fn) { setTimeout(fn, 300); } });
    return w;
  }
  window.open = function (url) { var u = String(url || ""); if (!u || u === "about:blank") return popup(); go(u); return { closed: false, focus: function () {}, close: function () {}, location: {} }; };
  window.print = function () { say("แอปยังพิมพ์หน้านี้ไม่ได้ เปิดหน้านี้ที่เว็บ agrolinkthai.com เพื่อพิมพ์", 6000); };
  if (!navigator.share) navigator.share = function (d) { return plug("Share", "share", { title: d.title, text: d.text, url: d.url }); };
  var click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute("download") && /^(blob|data):/.test(this.href)) { openFile(this.href, this.getAttribute("download")); return; } click.call(this); };
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]"); if (!a || e.defaultPrevented) return; var h = a.getAttribute("href"); if (/^(#|javascript:|tel:|mailto:|sms:)/.test(h)) return;
    if (/^(blob|data):/.test(a.href)) { e.preventDefault(); openFile(a.href, a.getAttribute("download")); return; } e.preventDefault(); go(a.href);
  });

  // ---------------------------------------------------------------- สแกน QR
  function found(text) {
    var t = String(text || "").trim(); if (!t) return; var u = null; try { u = new URL(t); } catch (e) { u = null; }
    if (u && /^https?:$/.test(u.protocol)) {
      if (/(^|\.)agrolinkthai\.com$/.test(u.hostname) || u.origin === location.origin) { location.href = location.origin + u.pathname + u.search + u.hash; if (u.pathname === location.pathname && u.search === location.search) location.reload(); return; }
      if (window.confirm("ลิงก์นี้ไม่ใช่ของ AgroLink\n" + u.hostname + "\nเปิดต่อหรือไม่")) go(u.href); return;
    }
    var box = document.querySelector("form[data-scan] input[name=code], #qbCode input"); if (box && box.offsetParent) { box.value = t; box.dispatchEvent(new Event("input", { bubbles: true })); if (box.form) { if (box.form.requestSubmit) box.form.requestSubmit(); else box.form.submit(); } return; }
    say("รหัส " + t.slice(0, 60) + " เปิดหน้าที่ใช้รหัสนี้ก่อน แล้วสแกนอีกครั้ง", 6000);
  }
  function scan() { return plug("CapacitorBarcodeScanner", "scanBarcode", { hint: 17, scanInstructions: "วาง QR ให้อยู่ในกรอบ", scanButton: false, scanText: " ", cameraDirection: 1, scanOrientation: 3, vibrateOnScan: true, cancelButtonAccessibilityLabel: "ปิด", android: { scanningLibrary: "zxing" } }).then(function (r) { found(r && r.ScanResult); }).catch(function (e) { var s = String((e && (e.code || "")) + " " + (e && e.message)); if (/cancel/i.test(s)) return; say(/permission|denied|access/i.test(s) ? "แอปยังไม่ได้รับอนุญาตให้ใช้กล้อง เปิดได้ที่การตั้งค่าของเครื่อง" : "เปิดกล้องไม่ได้ ลองใหม่"); }); }

  // ---------------------------------------------------------------- หน้าตาในแอป
  var BAR = "calc(58px + env(safe-area-inset-bottom))";
  var CSS = "html.in-app{-webkit-text-size-adjust:100%}html.in-app body{-webkit-touch-callout:none}html.in-app:not(.in-app-frame):not(.ap-typing) body{padding-bottom:" + BAR + "!important}"
    + "#apBar{position:fixed;left:0;right:0;bottom:0;z-index:9000;display:grid;grid-template-columns:repeat(4,1fr);background:#fff;border-top:1px solid #d5ded7;padding-bottom:env(safe-area-inset-bottom);font-family:'Noto Sans Thai',sans-serif}#apBar button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:57px;margin:0;padding:0;border:0;border-radius:0;background:none;color:#33463b;font:600 12.5px/1.2 inherit;font-family:inherit;cursor:pointer}#apBar button[aria-current]{color:#1c7a34}#apBar button:active{background:#eef4ef}#apBar svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}"
    + ".ap-typing #apBar{display:none}#apSay{position:fixed;left:14px;right:14px;bottom:calc(74px + env(safe-area-inset-bottom));z-index:9999;max-width:560px;margin:0 auto;padding:13px 16px;border-radius:12px;background:#17251d;color:#fff;font:15px/1.5 'Noto Sans Thai',sans-serif;text-align:center}#apSay[hidden]{display:none}"
    // ของเดิมที่ติดขอบล่าง ยกขึ้นพ้นแถบ
    + "html.in-app #agrolinkSupportToggle{bottom:calc(72px + env(safe-area-inset-bottom))}html.in-app #agrolinkSupportPanel{bottom:calc(136px + env(safe-area-inset-bottom));max-height:calc(100vh - 200px)}html.in-app:not(.ap-typing) .ar-bar,html.in-app:not(.ap-typing) .gt-total,html.in-app .mm-tabs,html.in-app #bar{bottom:" + BAR + "}html.in-app .toast,html.in-app .cl-toast,html.in-app .mh-toast,html.in-app #toast{bottom:calc(78px + env(safe-area-inset-bottom))}"
    // หน้านโยบายและติดต่อเรา ใช้เมนูของแอปแทนเมนูเว็บ
    + "html.in-app .sh-header,html.in-app .sf-footer,html.in-app .cta-final{display:none}"
    // ไม่ขายแพ็กเกจในแอป และไม่มีทางเข้าหน้าผู้ดูแลระบบ
    + "html.in-app [data-page=plan],html.in-app [data-go=plan],html.in-app [data-plan-open],html.in-app #coopPlanBadge,html.in-app .coop-plan-locked,html.in-app .coop-plan-quota,html.in-app .coop-plan-banner,html.in-app .fp-locked,html.in-app .fp-tag,html.in-app .fp-lock,html.in-app .farmer-nav-group-title[class*=fp-],html.in-app .sl-item.locked,html.in-app .sp-tag,html.in-app [data-sg^=tier_] .sl-title,html.in-app a[href^='admin/'],html.in-app a[href*='/admin/']{display:none!important}";
  var st = document.createElement("style"); st.textContent = CSS; (document.head || document.documentElement).appendChild(st);
  var IC = { back: "M15 5l-7 7 7 7", home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", scan: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16", me: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1-4 4-6 8-6s7 2 8 6" };
  function bar() {
    if (framed || document.getElementById("apBar")) return; var here = location.pathname.replace(/\.html$/, ""); var home = /\/app$/.test(here); var tab = home ? (location.hash === "#me" ? "me" : "home") : ""; var b = document.createElement("div"); b.id = "apBar"; b.setAttribute("role", "navigation"); b.setAttribute("aria-label", "เมนูแอป");
    b.innerHTML = [["back", "กลับ"], ["home", "หน้าแรก"], ["scan", "สแกน"], ["me", "บัญชี"]].map(function (x) { return '<button type="button" data-ap="' + x[0] + '"' + (x[0] === tab ? ' aria-current="page"' : "") + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + IC[x[0]] + '"/></svg>' + x[1] + "</button>"; }).join("");
    b.addEventListener("click", function (e) { var k = e.target.closest("button"); if (!k) return; k = k.dataset.ap; if (k === "back") { if (home && location.hash === "#me") location.hash = ""; else if (!home && history.length > 1) history.back(); else if (!home) location.href = ROOT + "app.html"; } else if (k === "scan") scan(); else if (home) { location.hash = k === "me" ? "#me" : ""; window.scrollTo(0, 0); } else location.href = ROOT + "app.html" + (k === "me" ? "#me" : ""); });
    document.body.appendChild(b); window.addEventListener("hashchange", function () { if (!home) return; b.querySelectorAll("button").forEach(function (x) { x.removeAttribute("aria-current"); }); b.querySelector('[data-ap="' + (location.hash === "#me" ? "me" : "home") + '"]').setAttribute("aria-current", "page"); });
  }
  var typing = function (e) { var t = e.target; return t && /^(INPUT|TEXTAREA)$/.test(t.tagName) && !/^(checkbox|radio|button|submit|file|range|date|time|datetime-local|month)$/.test(t.type); };
  document.addEventListener("focusin", function (e) { if (typing(e)) document.documentElement.classList.add("ap-typing"); }); document.addEventListener("focusout", function () { document.documentElement.classList.remove("ap-typing"); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bar); else bar();
  window.AgroLinkInApp = { version: m[1], ios: IOS, scan: scan, found: found, open: go, say: say, native: plug, shareBlob: shareBlob };
}());
