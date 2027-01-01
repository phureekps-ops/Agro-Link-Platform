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
    var platform = header.querySelector('#sh-mega-platform');
    var portalTitle = platform && platform.querySelector('[data-i18n="sh_mh_portal"]');
    var portals = portalTitle && portalTitle.parentElement.querySelector('ul');
    if (portals && !platform.querySelector('a[href="logistics-portal.html"]')) {
      var translations = window.AGROLINK_I18N || (window.AGROLINK_I18N = {});
      translations.sh_m_smart_logistics = { th: 'Logistics อัจฉริยะ', en: 'Smart Logistics' };
      var logisticsItem = document.createElement('li');
      logisticsItem.innerHTML = '<a href="logistics-portal.html"><span class="sh-mi"><i class="fa-solid fa-truck" aria-hidden="true"></i></span><span><b data-i18n="sh_m_smart_logistics"></b></span></a>';
      logisticsItem.querySelector('b').textContent = translations.sh_m_smart_logistics[document.documentElement.lang === 'en' ? 'en' : 'th'];
      portals.appendChild(logisticsItem);
    }
    if (portals && !platform.querySelector('a[href="seafood-fresh.html"]')) {
      var foodDict = window.AGROLINK_I18N || (window.AGROLINK_I18N = {});
      foodDict.sh_fresh_chain = { th: 'ธุรกิจอาหารทะเลและอาหารสดครบวงจร', en: 'Seafood & Fresh Food Supply Chain' };
      var foodItem = document.createElement('li');
      foodItem.innerHTML = '<a href="seafood-fresh.html"><span class="sh-mi"><i class="fa-solid fa-fish" aria-hidden="true"></i></span><span><b data-i18n="sh_fresh_chain"></b></span></a>';
      foodItem.querySelector('b').textContent = foodDict.sh_fresh_chain[document.documentElement.lang === 'en' ? 'en' : 'th'];
      var truck = portals.querySelector('a[href="logistics-portal.html"]');
      portals.insertBefore(foodItem, truck ? truck.closest('li').nextSibling : null);
    }
    if(portals && !portals.querySelector('[href="urgent-sale.html"]')){
      portals.insertAdjacentHTML('beforeend','<li><a href="urgent-sale.html"><span class="sh-mi"><i class="fa-solid fa-bullhorn"></i></span><span><b>ประกาศขายด่วนทั่วไทย</b></span></a></li>');
    }
    var serviceMenu=header.querySelector('#sh-mega-services .sh-col ul');
    if(serviceMenu&&!serviceMenu.querySelector('[href="inspection.html"]')){
      serviceMenu.insertAdjacentHTML('beforeend','<li><a href="inspection.html"><span class="sh-mi"><i class="fa-solid fa-clipboard-check" aria-hidden="true"></i></span><span><b>ตรวจคุณภาพสินค้าและรีวิวผู้ตรวจ</b></span></a></li>');
    }
    var provinceSection=document.querySelector('#provincial');
    if(provinceSection && !document.querySelector('[data-urgent-feed]')){
      provinceSection.insertAdjacentHTML('beforebegin','<div data-urgent-feed></div>');
      var feed=document.createElement('script');feed.src='/js/urgent-feed.js';document.head.appendChild(feed);
    }
    var partners = header.querySelector('#sh-mega-partners .sh-col ul');
    if (partners) {
      var layout = document.createElement('style');
      layout.textContent = '@media(max-width:767px){#sh-mega-partners .sh-mega-inner{grid-auto-flow:row}}';
      header.appendChild(layout);
    }
    if (partners) [
      ['home_millers_site','http://www.thairicemillers.org/','เว็บไซต์สมาคมโรงสีข้าวไทย','Thai Rice Millers Association website'],
      ['home_exporters_site','https://www.thairiceexporters.or.th/','เว็บไซต์สมาคมผู้ส่งออกข้าวไทย','Thai Rice Exporters Association website'],
      ['home_feed_site','https://www.thaifeedmill.org/','เว็บไซต์สมาคมผู้ผลิตอาหารสัตว์ไทย','Thai Feed Mill Association website']
    ].forEach(function (item) {
      var key = item[0], words = { th: item[2], en: item[3] };
      if (partners.querySelector('[data-i18n="' + key + '"]')) return;
      if (window.AGROLINK_I18N) window.AGROLINK_I18N[key] = words;
      var entry = document.createElement('li');
      entry.innerHTML = '<a href="' + item[1] + '" target="_blank" rel="noopener noreferrer"><span class="sh-mi" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4h7M4 4v16h16v-7M11 13l10-10M14 3h7v7"/></svg></span><span><b data-i18n="' + key + '"></b></span></a>';
      entry.querySelector('b').textContent = words[document.documentElement.lang] || words.th;
      partners.appendChild(entry);
    });
    var province = header.querySelector('.sh-list > li > a.provincial-link');
    if (province) {
      var parent = province.parentElement;
      var base = province.getAttribute('href').split('#')[0];
      var topics = [
        ['role','CEO จังหวัดทำอะไร','What a Provincial CEO does'],
        ['rice','บริการรวบรวมข้าวสาร','Milled rice aggregation'],
        ['parcel','บริการจุดรับส่งพัสดุ','Parcel pickup and drop-off'],
        ['fresh','บริการสั่งอาหารทะเลและอาหารสด','Seafood and fresh food orders'],
        ['fruit','บริการสั่งผลไม้ท้ายตู้','Fruit orders at container unloading'],
        ['machinery','บริการเรียกเครื่องจักรกล','Farm machinery booking'],
        ['satellite','ประโยชน์จากดาวเทียม','Benefits of satellite data'],
        ['income','ลดรายจ่าย/เพิ่มรายได้','Lower costs and increase income'],
        ['fertilizer','บริการประมูลปุ๋ย','Fertilizer auctions'],
        ['queue','สร้างธุรกิจคิวรถขนส่ง','Start a transport dispatch business'],
        ['aiBuyer','ผู้ช่วยจัดซื้อ AI','AI purchasing assistant'],
        ['urgentSale','ประกาศขายด่วน','Urgent sale announcements'],
        ['inspection','บริการตรวจสอบคุณภาพสินค้า','Quality inspection and reviews'],
        ['nextgenThailand','รู้จักเครือข่าย NextGen Thailand','Meet the NextGen Thailand network'],
        ['riceJourney','AgroLink ทำจบครบวงจร — ระบบรวบรวมข้าว','AgroLink rice procurement — from planting to export'],
        ['mahachaiQueue','สร้างตลาดใหม่ทั่วประเทศด้วยคิวรถอัจฉริยะ','Reach new markets nationwide with smart truck dispatch']
      ];
      function caption(el, key, th, en) {
        var dict = window.AGROLINK_I18N || (window.AGROLINK_I18N = {});
        dict[key] = {th:th,en:en};
        el.setAttribute('data-i18n',key);
        el.textContent = label(key,th);
      }
      parent.classList.add('sh-has-mega');
      var trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'sh-link sh-trigger';
      trigger.setAttribute('aria-expanded','false');
      trigger.setAttribute('aria-controls','sh-province');
      trigger.innerHTML = '<span></span><svg aria-hidden="true" class="sh-chev" width="10" height="7" viewBox="0 0 10 7"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
      parent.classList.add('pv-split');
      caption(province,'pv_menu_title','CEO จังหวัด','Provincial CEOs');
      caption(trigger.firstChild,'pv_menu_videos','เมนูวิดีโอ CEO จังหวัด','Provincial CEO videos');
      var panel = document.createElement('div');
      panel.id = 'sh-province';
      panel.className = 'sh-mega';
      panel.innerHTML = '<div class="pv-menu"><div class="pv-overview"></div><ol></ol></div>';
      topics.forEach(function(t,i) {
        var li = document.createElement('li'), link = document.createElement('a');
        link.href = t[0]==='inspection' ? 'inspection.html' : base + '#topic-' + t[0];
        link.innerHTML = '<span aria-hidden="true">'+String(i+1).padStart(2,'0')+'</span><b></b>';
        caption(link.lastChild,'pv_menu_'+t[0],t[1],t[2]);
        var videoPath = {
          role: 'assets/video/AgroLink_Provincial_Partner_TH_v2.mp4',
          rice: 'assets/video/AgroLink_Rice.mp4',
          parcel: 'assets/video/AgroLink_Community_Parcel.mp4',
          fresh: 'assets/video/AgroLink_Seafood_Fresh.mp4',
          fruit: 'assets/video/AgroLink_Fruit.mp4',
          machinery: 'assets/video/AgroLink_Machinery.mp4',
          satellite: 'assets/video/AgroLink_Satellite.mp4',
          income: 'assets/video/AgroLink_Farm_Income.mp4',
          fertilizer: 'assets/video/AgroLink_Fertilizer.mp4',
          queue: 'assets/video/AgroLink_Queue_Business_TH_v2.mp4',
          aiBuyer: 'assets/video/AgroLink_AI_Buyer_TH.mp4',
          urgentSale: 'assets/video/AgroLink_Urgent_Sale_TH.mp4',
          inspection: '/assets/video/AgroLink_Inspection_TH.mp4',
          nextgenThailand: '/assets/video/AgroLink_NextGen_Thailand_TH.mp4',
          riceJourney: '/assets/video/AgroLink_Rice_Procurement_TH.mp4?v=ai1',
          mahachaiQueue: '/assets/video/AgroLink_Smart_Queue_Mahachai_TH.mp4'
        }[t[0]];
        if (videoPath) {
          link.href = videoPath;
          link.lastChild.insertAdjacentHTML('afterend','<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="flex:none;color:#196243"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M10 7l7 5-7 5z" fill="white"/></svg>');
          var film = document.createElement('dialog');
          if (typeof film.showModal === 'function') {
            link.setAttribute('aria-haspopup','dialog');
            var titleId = 'pv-film-title-' + t[0];
            film.setAttribute('aria-labelledby',titleId);
            film.id = 'pv-film-' + t[0];
            film.className = 'pv-film';
            film.style.cssText = 'position:fixed;margin:auto;padding:0;border:none;border-radius:14px;width:min(94vw,960px);background:#102d23;color:white;overflow:auto;max-height:92vh';
            film.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px"><strong id="' + titleId + '"></strong><button type="button" style="background:#ffffff1c;color:white;border:1px solid #ffffff55;border-radius:9px;min-height:40px;padding:5px 14px;font:inherit;cursor:pointer"></button></div><video playsinline controls preload="none" style="display:block;width:100%;max-height:73vh;aspect-ratio:16/9;background:black"></video>';
            var player = film.querySelector('video');
            var isNextGen = t[0] === 'nextgenThailand';
            var isRiceJourney = t[0] === 'riceJourney';
            var isMahachai = t[0] === 'mahachaiQueue';
            if (t[0] === 'inspection' || isNextGen || isRiceJourney || isMahachai) {
              var subtitles = document.createElement('track');
              subtitles.kind = 'captions';
              subtitles.label = 'ไทย';
              subtitles.srclang = 'th';
              subtitles.src = videoPath.replace('.mp4', '.vtt');
              player.appendChild(subtitles);
              var requestLink = document.createElement('a');
              requestLink.href = isMahachai ? '/logistics-portal.html' : isRiceJourney ? '/ricetrade/index.html?product=milled' : isNextGen ? '/nextgen77/' : '/inspection.html';
              requestLink.style.cssText = 'display:block;padding:12px 16px;color:#d6f59e;text-align:center;font-weight:600';
              if (isMahachai) caption(requestLink,'pv_mahachai_link','ดูบริการขนส่งอัจฉริยะ →','Explore Smart Logistics →');
              else if (isRiceJourney) caption(requestLink,'pv_rice_journey_link','เปิดพอร์ทัลผู้ส่งออกข้าวและพืชไร่ →','Open the rice and field crop exporter portal →');
              else if (isNextGen) caption(requestLink,'pv_nextgen_link','ดูโครงการ NextGen Thailand →','Explore NextGen Thailand →');
              else caption(requestLink,'pv_inspect_link','ขอตรวจสินค้าและดูรีวิวผู้ตรวจ →','Request inspection and read reviews →');
              film.appendChild(requestLink);
            }
            var closeFilm = film.querySelector('button');
            caption(closeFilm,'pv_film_close','ปิด ×','Close ×');
            document.body.appendChild(film);
            link.addEventListener('click',function(event) {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              closeAll();
              film.querySelector('strong').textContent = link.querySelector('b').textContent;
              if (!player.hasAttribute('src')) player.src = link.href;
              film.showModal();
              var playing = player.play();
              if (playing) playing.catch(function(){ /* Native controls remain available. */ });
            });
            closeFilm.addEventListener('click',function(){film.close();});
            film.addEventListener('keydown',function(e){if(e.key==='Escape') e.stopPropagation();});
            film.addEventListener('close',function(){
              player.pause();
              (mobileMq.matches && toggle ? toggle : trigger).focus();
            });
          }
        }
        li.appendChild(link);
        panel.querySelector('ol').appendChild(li);
      });
      parent.appendChild(trigger);
      var overview = document.createElement('a');
      overview.className = 'pv-all';
      overview.href = base;
      caption(overview,'pv_overview','เข้าพอร์ทัล CEO จังหวัด →','Open Provincial CEO portal →');
      var nextGen = document.createElement('a');
      nextGen.className = 'pv-all';
      nextGen.href = '/nextgen77/';
      nextGen.textContent = 'AgroLink NextGen Thailand →';
      panel.querySelector('.pv-overview').appendChild(nextGen);
      panel.querySelector('.pv-overview').appendChild(overview);
      parent.appendChild(panel);
      var pvStyle = document.createElement('style');
      pvStyle.textContent = `
        .sh-list > .pv-split{display:flex;align-items:center;flex-wrap:nowrap}
        .pv-split > .provincial-link{padding-right:2px}
        .pv-split > button.sh-trigger{width:28px;padding:0;justify-content:center;flex:none}
        .pv-split > .sh-trigger > span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
        .pv-split > .sh-trigger:focus-visible{outline:2px solid var(--sh-green)}
        @media(max-width:1179px){
          .sh-list > .pv-split{flex-wrap:wrap}
          .pv-split > .provincial-link{flex:1;min-width:0}
          .pv-split > button.sh-trigger{width:48px;height:48px}
          .pv-split > #sh-province{flex:0 0 100%;min-width:0}
        }
        .pv-film::backdrop{background:rgba(3,18,13,.82)}
        #sh-province{max-height:calc(100vh - 88px);overflow:auto}
        #sh-province .pv-menu{max-width:840px;margin:auto;padding:20px 24px 16px}
        #sh-province ol{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 20px;list-style:none;padding:0;margin:0}
        #sh-province a{display:flex;align-items:center;gap:12px;border-radius:10px;padding:10px 12px;color:var(--sh-ink);font-size:15px;line-height:1.55}
        #sh-province a:hover,#sh-province a:focus-visible{background:var(--sh-leaf-soft);color:var(--sh-green)}
        #sh-province b{font-weight:600}
        #sh-province span{flex:none;text-align:center;width:32px;line-height:32px;border-radius:9px;background:#e7f4ea;color:#196243;font-size:13px;font-weight:700}
        #sh-province .pv-overview{display:flex;flex-wrap:wrap;gap:4px 20px;margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid var(--sh-border)}
        #sh-province .pv-all{width:fit-content;font-size:14px;color:var(--sh-green);font-weight:600}
        @media(max-width:1179px){#sh-province .pv-overview{flex-direction:column}#sh-province{max-height:none;overflow:visible}#sh-province .pv-menu{padding:0 0 12px}#sh-province ol{grid-template-columns:1fr}#sh-province a{padding:7px 4px;gap:9px;font-size:14px}}
      `;
      header.appendChild(pvStyle);
    }
    var nav = document.getElementById("shNav");
    var menu = nav && nav.querySelector('.sh-list');
    if (menu && !menu.querySelector('a[href="/training-room.html"]')) {
      var room = document.createElement('li');
      var roomLink = document.createElement('a');
      roomLink.className = 'sh-link';
      roomLink.href = '/training-room.html';
      roomLink.textContent = 'ห้องอบรม';
      room.appendChild(roomLink);
      menu.appendChild(room);
      var fit = document.createElement('style');
      fit.textContent = '@media(min-width:1180px) and (max-width:1500px){#shHeader .sh-list{gap:0}#shHeader .sh-list .sh-link{padding-inline:5px;font-size:14px}#shHeader .sh-row{gap:10px}}';
      header.appendChild(fit);
    }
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
