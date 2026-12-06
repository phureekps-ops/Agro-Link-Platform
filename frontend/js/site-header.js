/*
 * AgroLink shared site header behaviour (all public pages).
 * Mega menus (click / hover / keyboard / Escape), mobile accordion menu, current-page highlight, site search,
 * scroll shadow and skip-link target. Markup + styles: css/site-header.css.
 */
(function () {
  "use strict";

  function init() {
    var header = document.getElementById("shHeader");
    if (!header) return;
    var nav = document.getElementById("shNav");
    var toggle = document.getElementById("shToggle");
    var mobileMq = window.matchMedia("(max-width: 1179px)");
    var megaItems = Array.prototype.slice.call(header.querySelectorAll(".sh-has-mega"));

    // ---- current page ----
    var file = (location.pathname.split("/").pop() || "index.html").toLowerCase();
    var isHome = file === "index.html" || file === "";
    if (isHome) {
      var home = header.querySelector("[data-sh-home]");
      if (home) { home.classList.add("sh-current"); home.setAttribute("aria-current", "page"); home.setAttribute("href", "#top"); }
      header.querySelectorAll('a[href^="index.html#"]').forEach(function (a) { a.setAttribute("href", a.getAttribute("href").slice(10)); });
    } else {
      var marked = false;
      header.querySelectorAll(".sh-mega a[href]").forEach(function (a) {
        var target = a.getAttribute("href").split("#")[0].toLowerCase();
        if (target && target === file) {
          a.setAttribute("aria-current", "page");
          var li = a.closest(".sh-has-mega");
          if (li && !marked) { li.classList.add("sh-current"); marked = true; }
        }
      });
    }

    // ---- skip link target ----
    var skip = document.querySelector(".sh-skip");
    if (skip) {
      var main = document.querySelector("main") || header.nextElementSibling;
      if (main) {
        if (!main.id) main.id = "sh-content";
        skip.setAttribute("href", "#" + main.id);
        if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
      }
    }

    // ---- scroll shadow ----
    function onScroll() { header.classList.toggle("sh-scrolled", window.scrollY > 8); }
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    // ---- mega menus ----
    function closeAll(except) {
      megaItems.forEach(function (li) {
        if (li === except) return;
        li.classList.remove("sh-open");
        li.querySelector(".sh-trigger").setAttribute("aria-expanded", "false");
      });
    }
    megaItems.forEach(function (li) {
      var btn = li.querySelector(".sh-trigger");
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var open = !li.classList.contains("sh-open");
        closeAll(li);
        li.classList.toggle("sh-open", open);
        btn.setAttribute("aria-expanded", String(open));
      });
      if (window.matchMedia("(hover: hover)").matches) {
        li.addEventListener("mouseleave", function () {
          if (!mobileMq.matches && li.classList.contains("sh-open")) { li.classList.remove("sh-open"); btn.setAttribute("aria-expanded", "false"); }
        });
      }
    });
    document.addEventListener("click", function (e) {
      if (!mobileMq.matches && !e.target.closest(".sh-has-mega")) closeAll();
    });

    // ---- mobile menu ----
    function label(key, fallback) {
      var d = window.AGROLINK_I18N || {}, lang = window.AgroLinkI18n ? window.AgroLinkI18n.getLang() : "th";
      return d[key] ? (d[key][lang] || d[key].th) : fallback;
    }
    function setNav(open) {
      nav.classList.toggle("sh-open", open);
      document.body.classList.toggle("sh-nav-open", open);
      toggle.setAttribute("aria-expanded", String(open));
      var key = open ? "sh_menu_close_aria" : "sh_menu_aria";
      toggle.setAttribute("data-i18n", key);
      toggle.setAttribute("aria-label", label(key, open ? "ปิดเมนู" : "เปิดเมนู"));
      toggle.innerHTML = open ? '<i class="fa-solid fa-xmark" aria-hidden="true"></i>' : '<i class="fa-solid fa-bars" aria-hidden="true"></i>';
      if (!open) closeAll();
    }
    if (toggle && nav) {
      toggle.addEventListener("click", function () { setNav(!nav.classList.contains("sh-open")); });
      nav.querySelectorAll("a").forEach(function (a) { a.addEventListener("click", function () { if (mobileMq.matches) setNav(false); }); });
      var onMq = function (e) { if (!e.matches) setNav(false); };
      if (mobileMq.addEventListener) mobileMq.addEventListener("change", onMq); else mobileMq.addListener(onMq);
    }

    // ---- site search: indexes the header's own links (no server needed) ----
    var sBtn = document.getElementById("shSearchBtn");
    var sPanel = document.getElementById("shSearch");
    var sInput = document.getElementById("shSearchInput");
    var sList = document.getElementById("shSearchResults");
    var sNone = document.getElementById("shSearchNone");
    function norm(t) { return (t || "").toLowerCase().replace(/\s+/g, " ").trim(); }
    function buildIndex() {
      var seen = {}, out = [];
      header.querySelectorAll(".sh-mega a[href], .sh-list > li > a[href]").forEach(function (a) {
        var href = a.getAttribute("href");
        var title = a.querySelector("b") ? a.querySelector("b").textContent : a.textContent;
        var desc = a.querySelector(".sh-d") ? a.querySelector(".sh-d").textContent : "";
        var col = a.closest(".sh-col"), group = col && col.querySelector("h3") ? col.querySelector("h3").textContent : "";
        title = title.trim();
        if (!title || seen[href + "|" + title]) return;
        seen[href + "|" + title] = 1;
        out.push({ href: href, title: title, desc: desc.trim() || group.trim(), ext: a.target === "_blank", key: norm(title + " " + desc + " " + group + " " + href) });
      });
      return out;
    }
    function render() {
      var q = norm(sInput.value), idx = buildIndex(), shown = 0;
      sList.innerHTML = "";
      idx.forEach(function (it) {
        if (q && it.key.indexOf(q) === -1) return;
        if (!q && shown >= 12) return;
        var li = document.createElement("li"), a = document.createElement("a"), b = document.createElement("b"), sm = document.createElement("small");
        a.href = it.href; if (it.ext) { a.target = "_blank"; a.rel = "noopener"; }
        b.textContent = it.title; sm.textContent = it.desc;
        a.appendChild(b); if (it.desc) a.appendChild(sm); li.appendChild(a); sList.appendChild(li); shown++;
      });
      sNone.hidden = shown > 0;
    }
    function setSearch(open) {
      if (!sPanel) return;
      sPanel.hidden = !open;
      sBtn.setAttribute("aria-expanded", String(open));
      if (open) { closeAll(); if (nav && nav.classList.contains("sh-open")) setNav(false); render(); sInput.focus(); }
    }
    if (sBtn && sPanel && sInput) {
      sBtn.addEventListener("click", function (e) { e.stopPropagation(); setSearch(sPanel.hidden); });
      sInput.addEventListener("input", render);
      sInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { var first = sList.querySelector("a"); if (first) { e.preventDefault(); first.click(); } }
      });
      sPanel.addEventListener("click", function (e) { e.stopPropagation(); if (e.target.closest("a")) setSearch(false); });
      document.addEventListener("click", function () { if (!sPanel.hidden) setSearch(false); });
    }

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (sPanel && !sPanel.hidden) { setSearch(false); sBtn.focus(); return; }
      var openLi = header.querySelector(".sh-has-mega.sh-open");
      if (openLi) { closeAll(); openLi.querySelector(".sh-trigger").focus(); return; }
      if (nav && nav.classList.contains("sh-open")) { setNav(false); toggle.focus(); }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
