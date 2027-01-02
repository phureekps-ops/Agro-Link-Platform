/*
 * AgroLink shared site header behaviour (all public pages).
 * Mega menus (click / hover / keyboard / Escape), mobile accordion menu, current-page highlight, site search,
 * scroll shadow and skip-link target. Markup + styles: css/site-header.css.
 */
(function () {
  "use strict";

  // ---- คลิปแนะนำบริการ 20 เรื่อง: ที่เดียวใช้ทั้งเมนูห้องอบรม/ไลฟ์สดและหน้า training-room.html (window.AgroLinkClips) · ภาพปก assets/video/posters/<id>.webp · เพิ่มหรือแก้คลิปแล้วรัน node tools/clip-pages.js (หน้าแชร์ clip/<id>.html) ----
  var CLIPS = [
    { id: 'role', th: 'CEO จังหวัดทำอะไร', en: 'What a Provincial CEO does', file: 'AgroLink_Provincial_Partner_TH_v2', sec: 232 },
    { id: 'rice', th: 'บริการรวบรวมข้าวสาร', en: 'Milled rice aggregation', file: 'AgroLink_Rice', sec: 163 },
    { id: 'parcel', th: 'บริการจุดรับส่งพัสดุ', en: 'Parcel pickup and drop-off', file: 'AgroLink_Community_Parcel', sec: 123 },
    { id: 'fresh', th: 'บริการสั่งอาหารทะเลและอาหารสด', en: 'Seafood and fresh food orders', file: 'AgroLink_Seafood_Fresh', sec: 115 },
    { id: 'fruit', th: 'บริการสั่งผลไม้ท้ายตู้', en: 'Fruit orders at container unloading', file: 'AgroLink_Fruit', sec: 157 },
    { id: 'machinery', th: 'บริการเรียกเครื่องจักรกล', en: 'Farm machinery booking', file: 'AgroLink_Machinery', sec: 91 },
    { id: 'satellite', th: 'ประโยชน์จากดาวเทียม', en: 'Benefits of satellite data', file: 'AgroLink_Satellite', sec: 150 },
    { id: 'income', th: 'ลดรายจ่าย/เพิ่มรายได้', en: 'Lower costs and increase income', file: 'AgroLink_Farm_Income', sec: 157 },
    { id: 'fertilizer', th: 'บริการประมูลปุ๋ย', en: 'Fertilizer auctions', file: 'AgroLink_Fertilizer', sec: 126 },
    { id: 'queue', th: 'สร้างธุรกิจคิวรถขนส่ง', en: 'Start a transport dispatch business', file: 'AgroLink_Queue_Business_TH_v3', sec: 94 },
    { id: 'aiBuyer', th: 'ผู้ช่วยจัดซื้อ AI', en: 'AI purchasing assistant', file: 'AgroLink_AI_Buyer_TH', sec: 70 },
    { id: 'urgentSale', th: 'ประกาศขายด่วน', en: 'Urgent sale announcements', file: 'AgroLink_Urgent_Sale_TH', sec: 93 },
    { id: 'inspection', th: 'บริการตรวจสอบคุณภาพสินค้า', en: 'Quality inspection and reviews', file: 'AgroLink_Inspection_TH', sec: 123, cc: true, more: ['/inspection.html','pv_inspect_link','ขอตรวจสินค้าและดูรีวิวผู้ตรวจ →','Request inspection and read reviews →'] },
    { id: 'nextgenThailand', th: 'รู้จักเครือข่าย NextGen Thailand', en: 'Meet the NextGen Thailand network', file: 'AgroLink_NextGen_Thailand_TH', sec: 132, cc: true, more: ['/nextgen77/','pv_nextgen_link','ดูโครงการ NextGen Thailand →','Explore NextGen Thailand →'] },
    { id: 'riceJourney', th: 'AgroLink ทำจบครบวงจร — ระบบรวบรวมข้าว', en: 'AgroLink rice procurement — from planting to export', file: 'AgroLink_Rice_Procurement_TH', sec: 126, v: 'ai1', cc: true, more: ['/ricetrade/index.html?product=milled','pv_rice_journey_link','เปิดพอร์ทัลผู้ส่งออกข้าวและพืชไร่ →','Open the rice and field crop exporter portal →'] },
    { id: 'mahachaiQueue', th: 'สร้างตลาดใหม่ทั่วประเทศด้วยคิวรถอัจฉริยะ', en: 'Reach new markets nationwide with smart truck dispatch', file: 'AgroLink_Smart_Queue_Mahachai_TH', sec: 162, cc: true, more: ['/logistics-portal.html','pv_mahachai_link','ดูบริการขนส่งอัจฉริยะ →','Explore Smart Logistics →'] },
    { id: 'localDelivery', th: 'บริการรับส่งอิสระในอำเภอ', en: 'Independent local rides and deliveries', file: 'AgroLink_Local_Delivery_TH', sec: 57, cc: true },
    { id: 'districtMarket', th: 'ตลาดสดออนไลน์ประจำอำเภอ', en: 'District online fresh market', file: 'AgroLink-District-Market', sec: 80, cc: true },
    { id: 'awdCarbon', th: 'นาเปียกสลับแห้ง เพิ่มรายได้จากคาร์บอนเครดิต', en: 'Alternate wetting and drying and carbon credit income', file: 'AgroLink-AWD-v3', sec: 92, cc: true },
    { id: 'ceoProvince', th: 'จะเป็น CEO จังหวัดได้อย่างไร?', en: 'How to become a provincial CEO', file: 'AgroLink-CEO-Province', sec: 107, cc: true, more: ['/register-provider.html?type=ProvincialAgent','pv_ceo_apply_link','สมัครเป็น CEO จังหวัด →','Apply to become a provincial CEO →'] }
  ];
  var SHARE = /*SHARE*/["role","rice","parcel","fresh","fruit","machinery","satellite","income","fertilizer","queue","aiBuyer","urgentSale","inspection","nextgenThailand","riceJourney","mahachaiQueue","localDelivery","districtMarket","awdCarbon","ceoProvince"]/*END*/; // คลิปที่มีหน้าแชร์พร้อมภาพตัวอย่างแล้ว (tools/clip-pages.js เขียนรายการนี้) · คลิปที่ยังไม่มี ใช้ลิงก์ห้องอบรมแทน
  var canPlay = typeof document.createElement('dialog').showModal === 'function';
  function say(th, en) { return document.documentElement.lang === 'en' ? en : th; }
  /** แถวปุ่มแชร์คลิป: ส่งลิงก์หน้าเว็บ ไม่ส่งไฟล์วิดีโอ · TikTok Instagram Messenger ไม่มีลิงก์แชร์จากเว็บ ใช้ "แอปอื่น" ของเครื่อง */
  function shareRow(c, player) {
    var site = 'https://www.agrolinkthai.com/', url = site + (SHARE.indexOf(c.id) >= 0 ? 'clip/' + c.id + '.html' : 'training-room.html#clip-' + c.id);
    var text = say(c.th,c.en) + ' | AgroLink', u = encodeURIComponent(url), t = encodeURIComponent(text);
    var row = document.createElement('div'), head = document.createElement('span'), look = 'display:inline-flex;align-items:center;justify-content:center;min-height:40px;margin:0;padding:5px 14px;border:1px solid #ffffff40;border-radius:20px;color:white;font:inherit;font-size:14px;font-weight:600;line-height:1.3;text-decoration:none;white-space:nowrap;cursor:pointer;background:';
    row.className = 'pv-share'; row.setAttribute('role','group'); row.setAttribute('aria-label',say('แชร์คลิปนี้','Share this clip'));
    row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:10px 12px';
    head.textContent = say('แชร์คลิปนี้','Share this clip'); head.style.cssText = 'font-size:14px;font-weight:600;margin-right:4px'; row.appendChild(head);
    [['Facebook','#1560c4','https://www.facebook.com/sharer/sharer.php?u=' + u],
     ['LINE','#067a3c','https://social-plugins.line.me/lineit/share?url=' + u + '&text=' + t],
     ['X','#000','https://x.com/intent/post?text=' + t + '&url=' + u],
     ['WhatsApp','#0c6b5d','https://wa.me/?text=' + encodeURIComponent(text + '\n' + url)]].forEach(function (s) {
      var a = document.createElement('a'); a.href = s[2]; a.target = '_blank'; a.rel = 'noopener'; a.textContent = s[0]; a.style.cssText = look + s[1];
      a.addEventListener('click',function () { player.pause(); }); row.appendChild(a);
    });
    function button(label, run) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.style.cssText = look + '#ffffff1c'; b.addEventListener('click',function () { run(b); }); row.appendChild(b); return b; }
    var label = say('คัดลอกลิงก์','Copy link'), wait, copy = button(label,function (b) {
      function done(ok) { b.textContent = ok ? say('คัดลอกแล้ว ✓','Copied ✓') : label; if (!ok) window.prompt(say('คัดลอกลิงก์นี้','Copy this link'),url); clearTimeout(wait); wait = setTimeout(function () { b.textContent = label; },2500); }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(function () { done(true); },function () { done(false); }); else done(false);
    });
    copy.setAttribute('aria-live','polite');
    if (navigator.share) button(say('แอปอื่น…','More apps…'),function () { player.pause(); Promise.resolve(navigator.share({ title: text, text: text, url: url })).catch(function () { /* ผู้ใช้ปิดหน้าต่างแชร์ */ }); });
    return row;
  }
  /** เปิดคลิปในหน้าต่างซ้อน · back = ปุ่มที่รับโฟกัสคืนเมื่อปิด · ปิดแล้วหยุดเล่นและเอาออกจากหน้า */
  function playClip(id, back, onClose) {
    var c = CLIPS.filter(function (x) { return x.id === id; })[0];
    if (!c) return false;
    var src = '/assets/video/' + c.file + '.mp4' + (c.v ? '?v=' + c.v : '');
    if (!canPlay) { location.href = src; return true; }
    var film = document.createElement('dialog');
    film.className = 'pv-film';
    film.setAttribute('aria-labelledby','pv-film-title');
    film.style.cssText = 'position:fixed;margin:auto;padding:0;border:none;border-radius:14px;width:min(94vw,960px);background:#102d23;color:white;overflow:auto;max-height:92vh';
    film.innerHTML = '<style>.pv-film::backdrop{background:rgba(3,18,13,.82)}</style><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px"><strong id="pv-film-title" style="display:block;min-width:0;margin:0;font-family:inherit;font-size:17px;font-weight:600;line-height:1.5;letter-spacing:0;color:white"></strong><button type="button" style="flex:none;background:#ffffff1c;color:white;border:1px solid #ffffff55;border-radius:9px;min-height:40px;padding:5px 14px;font:inherit;cursor:pointer"></button></div><video playsinline controls style="display:block;width:100%;max-height:max(44vh,calc(92vh - ' + (c.more ? 176 : 128) + 'px));aspect-ratio:16/9;background:black"></video>';
    film.querySelector('strong').textContent = say(c.th,c.en);
    var player = film.querySelector('video'), close = film.querySelector('button');
    close.textContent = say('ปิด ×','Close ×');
    if (c.cc) {
      var track = document.createElement('track');
      track.kind = 'captions'; track.label = 'ไทย'; track.srclang = 'th'; track.src = '/assets/video/' + c.file + '.vtt';
      player.appendChild(track);
    }
    player.poster = '/assets/video/posters/' + c.id + '.webp';
    film.appendChild(shareRow(c,player));
    if (c.more) {
      var more = document.createElement('a');
      more.href = c.more[0];
      more.textContent = say(c.more[2],c.more[3]);
      more.style.cssText = 'display:block;padding:4px 16px 14px;border:0;background:none;color:#d6f59e;text-align:center;font-weight:600';
      film.appendChild(more);
    }
    player.src = src;
    document.body.appendChild(film);
    close.addEventListener('click',function () { film.close(); });
    film.addEventListener('keydown',function (e) { if (e.key === 'Escape') e.stopPropagation(); });
    film.addEventListener('close',function () {
      player.pause(); player.removeAttribute('src'); player.load(); film.remove();
      if (back && back.isConnected) back.focus();
      if (onClose) onClose();
    });
    film.showModal();
    var playing = player.play();
    if (playing) playing.catch(function () { /* ปุ่มเล่นของเบราว์เซอร์ยังใช้ได้ */ });
    return true;
  }
  window.AgroLinkClips = { list: CLIPS, play: playClip };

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
    var nav = document.getElementById("shNav");
    var menu = nav && nav.querySelector('.sh-list');
    var toggle = document.getElementById("shToggle");
    var mobileMq = window.matchMedia("(max-width: 1179px)");
    function caption(el, key, th, en) {
      var dict = window.AGROLINK_I18N || (window.AGROLINK_I18N = {});
      dict[key] = {th:th,en:en};
      el.setAttribute('data-i18n',key);
      el.textContent = label(key,th);
    }
    /** เมนูหลักที่กดชื่อแล้วไปหน้าเต็ม กดลูกศรแล้วเปิดเมนูย่อย → { trigger, panel } */
    function split(parent, link, id, key, th, en) {
      var trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'sh-link sh-trigger';
      trigger.setAttribute('aria-expanded','false');
      trigger.setAttribute('aria-controls',id);
      trigger.innerHTML = '<span></span><svg aria-hidden="true" class="sh-chev" width="10" height="7" viewBox="0 0 10 7"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
      caption(trigger.firstChild,key,th,en);
      link.classList.add('pv-title');
      parent.classList.add('sh-has-mega','pv-split');
      var panel = document.createElement('div');
      panel.id = id;
      panel.className = 'sh-mega pv-panel';
      panel.innerHTML = '<div class="pv-menu"></div>';
      parent.appendChild(trigger);
      parent.appendChild(panel);
      return { trigger: trigger, box: panel.firstChild };
    }
    function sub(href, key, th, en) {
      var a = document.createElement('a');
      a.className = 'pv-all';
      a.href = href;
      caption(a,key,th,en);
      return a;
    }
    var province = header.querySelector('.sh-list > li > a.provincial-link');
    if (province) {
      var ceo = split(province.parentElement, province, 'sh-province', 'pv_menu_more', 'เมนูย่อย CEO จังหวัด', 'Provincial CEO submenu');
      caption(province,'pv_menu_title','CEO จังหวัด','Provincial CEOs');
      var overview = document.createElement('div');
      overview.className = 'pv-overview';
      overview.appendChild(sub(province.getAttribute('href').split('#')[0],'pv_overview','เข้าพอร์ทัล CEO จังหวัด →','Open Provincial CEO portal →'));
      overview.appendChild(sub('/nextgen77/','pv_nextgen_menu','AgroLink NextGen Thailand →','AgroLink NextGen Thailand →'));
      ceo.box.appendChild(overview);
      // คลิปในเมนู CEO จังหวัด (ชุดเดียวกับรายการ CLIPS ด้านบน)
      var ceoClip = CLIPS.filter(function (c) { return c.id === 'ceoProvince'; })[0];
      if (ceoClip) {
        var film = document.createElement('a');
        film.className = 'pv-clip';
        film.href = '/training-room.html#clip-' + ceoClip.id;
        film.innerHTML = '<span aria-hidden="true"><img alt="" loading="lazy" width="480" height="270" src="/assets/video/posters/' + ceoClip.id + '.webp"><svg viewBox="0 0 54 54"><circle cx="27" cy="27" r="25" fill="#0b6b49e6" stroke="white" stroke-width="2"/><path d="M22 17l17 10-17 10z" fill="white"/></svg></span><span><b></b><small></small></span>';
        caption(film.querySelector('b'),'pv_menu_'+ceoClip.id,ceoClip.th,ceoClip.en);
        caption(film.querySelector('small'),'pv_ceo_clip','ชมคลิป '+Math.floor(ceoClip.sec/60)+':'+String(ceoClip.sec%60).padStart(2,'0')+' นาที','Watch the '+Math.floor(ceoClip.sec/60)+':'+String(ceoClip.sec%60).padStart(2,'0')+' video');
        if (canPlay) {
          film.setAttribute('aria-haspopup','dialog');
          film.addEventListener('click',function (event) {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            closeAll();
            playClip(ceoClip.id, mobileMq.matches && toggle ? toggle : ceo.trigger);
          });
        }
        ceo.box.appendChild(film);
      }
    }
    if (menu && !menu.querySelector('a[href="/training-room.html"]')) {
      var room = document.createElement('li');
      var roomLink = document.createElement('a');
      roomLink.className = 'sh-link';
      roomLink.href = '/training-room.html';
      room.appendChild(roomLink);
      menu.appendChild(room);
      caption(roomLink,'tr_menu_title','ห้องอบรม/ไลฟ์สด','Training / Live');
      var training = split(room, roomLink, 'sh-training', 'tr_menu_more', 'เมนูย่อยห้องอบรม/ไลฟ์สด', 'Training / Live submenu');
      // ปุ่มบนสุด: ตารางอบรมออนไลน์ และ AgroLink Live
      var top = document.createElement('div');
      top.className = 'pv-top';
      [sub('/handbook.html','tr_menu_handbook','e-Book คู่มือสมาชิก','Member handbook'),
       sub('/training-room.html#schedule','tr_menu_schedule','ตารางอบรมออนไลน์','Online training schedule'),
       sub('/training-room.html#live','tr_menu_live','AgroLink ไลฟ์สด','AgroLink Live')].forEach(function (a) { a.classList.add('pv-sub'); top.appendChild(a); });
      training.box.appendChild(top);
      // ถัดลงมา: คลิปแนะนำบริการ (จอใหญ่กางไว้ มือถือกดเปิด)
      var clips = document.createElement('details');
      clips.className = 'pv-clips';
      clips.open = !mobileMq.matches;
      clips.innerHTML = '<summary><b></b></summary><ol></ol>';
      caption(clips.querySelector('b'),'tr_menu_clips','คลิปแนะนำบริการ','Service introduction clips');
      CLIPS.forEach(function(c,i) {
        var li = document.createElement('li'), link = document.createElement('a');
        link.href = '/training-room.html#clip-' + c.id;
        link.innerHTML = '<span aria-hidden="true">'+String(i+1).padStart(2,'0')+'</span><b></b>';
        caption(link.querySelector('b'),'pv_menu_'+c.id,c.th,c.en);
        if (canPlay) {
          link.setAttribute('aria-haspopup','dialog');
          link.addEventListener('click',function(event) {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            closeAll();
            playClip(c.id, mobileMq.matches && toggle ? toggle : training.trigger);
          });
        }
        li.appendChild(link);
        clips.querySelector('ol').appendChild(li);
      });
      training.box.appendChild(clips);
    }
    if (header.querySelector('.pv-split')) {
      var pvStyle = document.createElement('style');
      pvStyle.textContent = `
        .sh-list > .pv-split{display:flex;align-items:center;flex-wrap:nowrap}
        .pv-split > .pv-title{padding-right:2px}
        .pv-split > button.sh-trigger{width:28px;padding:0;justify-content:center;flex:none}
        .pv-split > .sh-trigger > span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
        .pv-split > .sh-trigger:focus-visible{outline:2px solid var(--sh-green)}
        @media(max-width:1179px){
          .sh-list > .pv-split{flex-wrap:wrap}
          .pv-split > .pv-title{flex:1;min-width:0}
          .pv-split > button.sh-trigger{width:48px;height:48px}
          .pv-split > .pv-panel{flex:0 0 100%;min-width:0}
        }
        .pv-panel{max-height:calc(100vh - 88px);overflow:auto}
        .pv-panel .pv-menu{max-width:1160px;margin:auto;padding:10px 24px}
        .pv-panel ol{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0 12px;list-style:none;padding:0;margin:0}
        .pv-panel a{display:flex;align-items:center;gap:12px;border-radius:10px;padding:10px 12px;color:var(--sh-ink);font-size:15px;line-height:1.55}
        .pv-panel a:hover,.pv-panel a:focus-visible{background:var(--sh-leaf-soft);color:var(--sh-green)}
        .pv-panel b{font-weight:600}
        .pv-panel ol a{gap:8px;min-height:38px;padding:4px 12px;font-size:14px;line-height:1.35}
        .pv-panel ol span{flex:none;text-align:center;width:24px;line-height:22px;border-radius:6px;background:#e7f4ea;color:#196243;font-size:11px;font-weight:700}
        .pv-panel .pv-overview{display:flex;flex-wrap:wrap;gap:4px 20px}
        .pv-panel .pv-all{width:fit-content;color:var(--sh-green);font-weight:600}
        .pv-panel .pv-clip{width:fit-content;max-width:100%;margin:8px 12px 6px;padding:8px 18px 8px 8px;gap:14px;border:1px solid #b9d8c4;border-radius:14px}
        .pv-panel .pv-clip>span:first-child{position:relative;flex:none;width:150px;border-radius:9px;overflow:hidden;background:#0e493b}
        .pv-panel .pv-clip img{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover}
        .pv-panel .pv-clip svg{position:absolute;inset:0;margin:auto;width:36px;height:36px}
        .pv-panel .pv-clip b,.pv-panel .pv-clip small{display:block}.pv-panel .pv-clip b{font-size:16px}.pv-panel .pv-clip small{font-size:14px;color:#4c6358}
        .pv-panel summary,.pv-panel .pv-sub{display:flex;align-items:center;gap:10px;width:auto;min-height:42px;padding:4px 12px;border-radius:10px;color:var(--sh-green);font-size:16px;font-weight:700;cursor:pointer;list-style:none}
        .pv-panel summary b{font-weight:700}
        .pv-panel summary::-webkit-details-marker{display:none}
        .pv-panel summary::after{content:"";width:9px;height:9px;margin:-5px 3px 0 auto;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg)}
        .pv-panel details[open] summary::after{margin-top:5px;transform:rotate(225deg)}
        .pv-panel summary:hover,.pv-panel summary:focus-visible{background:var(--sh-leaf-soft)}
        .pv-panel .pv-top{display:flex;flex-wrap:wrap;gap:10px;padding:4px 12px 10px}
        .pv-panel .pv-top .pv-sub{justify-content:center;min-height:44px;padding:6px 20px;border:1px solid #b9d8c4;background:var(--sh-leaf-soft);text-align:center}
        .pv-panel .pv-top .pv-sub:hover,.pv-panel .pv-top .pv-sub:focus-visible{background:var(--sh-green);border-color:var(--sh-green);color:#fff}
        @media(max-width:1179px){.pv-panel{max-height:none;overflow:visible}.pv-panel .pv-menu{padding:0 0 12px}.pv-panel .pv-overview{flex-direction:column}.pv-panel ol{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 8px}.pv-panel a{padding:7px 4px;gap:9px;font-size:14px}.pv-panel ol a{min-height:44px;padding:3px 4px;gap:6px;font-size:13px}.pv-panel summary,.pv-panel .pv-sub{min-height:48px;padding:8px 4px;font-size:16px}.pv-panel .pv-clip{width:auto;padding:8px;margin:8px 4px}.pv-panel .pv-clip>span:first-child{width:112px}.pv-panel .pv-clip b{font-size:15px}.pv-panel .pv-top{gap:8px;padding:8px 4px}.pv-panel .pv-top .pv-sub{flex:1 1 130px;padding:6px 10px;font-size:15px}}
      `;
      header.appendChild(pvStyle);
    }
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
