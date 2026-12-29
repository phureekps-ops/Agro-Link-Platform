// Shared public page and local-only preview. Never pass a draft to the public API.
window.ProvincialSite = (() => {
  const categories = { news: "ข่าวสาร", product: "สินค้าเด่น", urgent: "ประกาศขายด่วน", transport: "บริการขนส่ง", event: "กิจกรรมในจังหวัด" };
  const escape = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const today = () => new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  const date = s => new Date(s+"T00:00:00+07:00").toLocaleDateString("th-TH",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Bangkok"});
  function external(url, label) {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && !u.username && !u.password)
        return `<a href="${escape(u.href)}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>`;
    } catch { /* incomplete URL in editor */ }
    return "";
  }
  function mount(root, data, base="", preview=false) {
    const p=data.page || {}, slug=encodeURIComponent(data.province.slug), name=escape(data.province.name_th);
    const directory=Boolean(data.ceos?.length), code=data.site_code;
    const provinceUrl=base+"/province/"+slug;
    const imageUrl=()=>API_BASE+"/public/provinces/"+slug+"/cover?v="+encodeURIComponent(p.published_at||"")+(code?"&ceo="+encodeURIComponent(code):"");
    const logo=preview ? data.logo : p.has_logo ? imageUrl()+"&asset=logo" : "";
    const signup=base+"/signup.html?p="+slug+(data.invite_code && !data.ceos?.length ? "&ref="+encodeURIComponent(data.invite_code) : "");
    const ceos=data.ceos?.length ? data.ceos : data.agent ? [data.agent] : [];
    const contacts=[escape(p.office_address),p.phone && `<a href="tel:${escape(p.phone.replace(/[^+0-9]/g,''))}">${escape(p.phone)}</a>`,
      p.email && `<a href="mailto:${escape(p.email)}">${escape(p.email)}</a>`,p.line_id && "LINE "+escape(p.line_id),external(p.facebook_url,"Facebook")].filter(Boolean);
    const local=today();
    const posts=(p.news||[]).filter(n=>(!n.until||n.until>=local) && (n.kind!=="event" || (n.until||n.date)>=local) && (n.kind!=="urgent" || n.until));
    const cards=[
      ["marketplace.html","vc-rice.jpg","ตลาดซื้อขาย","เลือกดูสินค้าเกษตร"],
      ["logistics-portal.html#food-network","logistics-truck.jpg","ขนส่งอัจฉริยะ","ดูเครือข่ายและคิวรถ"],
      ["machinery-portal.html","booking.webp","เครื่องจักรกล","รถไถ โดรน และรถเกี่ยว"]
    ];
    root.innerHTML=`<div class="pc-site">
      <div class="pc-hero">
        <img class="pc-photo" alt="" src="${escape(preview && data.cover || (p.has_cover ? imageUrl() : '/assets/home/hero-network.jpg'))}">
        <div class="pc-copy"><strong>AgroLink &nbsp; / &nbsp; ภาค${escape(data.province.region_th || "")}</strong>
          ${logo ? `<img class="pc-logo" alt="โลโก้องค์กร" src="${escape(logo)}">` : ""}
          ${code ? `<div class="pc-owner">จังหวัด${name} · ${escape(code)}</div><h1 class="pc-company">${escape(data.agent.org_name)}</h1>${data.agent.scope ? `<p>${escape(data.agent.scope)}</p>` : ""}` : `<h1>${name}</h1>`}<p>${escape(p.headline || "ซื้อขายผลผลิต จัดหารถขนส่ง และติดตามข่าวสารจากเครือข่ายในจังหวัด")}</p>
          <div class="pc-actions">${directory ? '<a href="#ceo-sites">เลือกเว็บไซต์ CEO</a>' : code && !data.invite_code ? "" : `<a href="${escape(signup)}">สมัครสมาชิกจังหวัด</a>`}${code ? `<a href="${provinceUrl}">กลับหน้าจังหวัด${name}</a>` : `<a href="${base}/province.html#provinces">เลือกจังหวัดอื่น</a>`}</div>
        </div>
      </div>
      ${directory ? `<section id="ceo-sites"><h2>เว็บไซต์ CEO จังหวัด${name}</h2>
        <div class="pc-sites">${ceos.map(o=>`<a href="${provinceUrl}?ceo=${encodeURIComponent(o.code)}">
          <small>${escape(o.code)}</small><b>${escape(o.org_name)}</b>${o.scope?`<small>${escape(o.scope)}</small>`:""}
          <span>เข้าเว็บไซต์ →</span></a>`).join("")}</div></section>` : ""}
      <div class="pc-services">${cards.map(([url,pic,label,hint])=>`<a href="${base}/${url}"><img src="/assets/home/${pic}" alt=""><span><b>${label}</b><small>${hint}</small></span><span aria-hidden="true">›</span></a>`).join("")}</div>
      <div data-urgent-feed></div>
      <section class="pc-board"><h2>อัปเดตจาก${name}</h2>
        <div class="pc-filters" role="group" aria-label="หมวดประกาศ">${Object.entries(categories).map(([k,title])=>`<button type="button" data-kind="${k}">${title}</button>`).join("")}</div>
        <div class="pc-list" aria-live="polite"></div>
      </section>
      ${data.featured?.length ? `<section><h2>สมาชิกเด่น</h2><div class="pc-list">${data.featured.map(o=>`<article><small>${escape(o.org_type_th)}</small><h3>${escape(o.org_name)}</h3><p>${escape(o.tagline)}</p></article>`).join("")}</div></section>` : ""}
      <section class="pc-about"><div><h2>${directory?"เกี่ยวกับ":"CEO "}จังหวัด${name}</h2>${directory ? "" : ceos.map(o=>`<p><b>${escape(o.org_name)}</b>${o.scope ? " · "+escape(o.scope):""}</p>`).join("")}<p>${escape(p.about)}</p></div>
      <div><h2>ติดต่อเรา</h2>${contacts.map(c=>`<p>${c}</p>`).join("") || `<a href="${base}/contact.html">ติดต่อทีม AgroLink →</a>`}</div></section>
    </div>`;
    root.querySelector(".pc-photo").onerror=function(){this.onerror=null;this.src="/assets/home/hero-network.jpg";};
    const fallback={
      news:["ติดตามข่าวจากเครือข่าย AgroLink","/index.html","ไปหน้าหลัก"],
      product:["ค้นหาผลผลิตจากผู้ขายในเครือข่าย","/marketplace.html","เข้าตลาดซื้อขาย"],
      urgent:["ผลผลิตล้นตลาด อยากหาผู้ซื้อให้ทันเวลา?","/urgent-sale.html","ดูประกาศและลงขายด่วน"],
      transport:["รวมสินค้า จัดคิวรถ และติดตามการส่งมอบ","/logistics-portal.html#food-network","ดูบริการขนส่ง"],
      event:["สนใจจัดกิจกรรมในพื้นที่","/contact.html","ติดต่อทีม AgroLink"]
    };
    function show(kind) {
      root.querySelectorAll("[data-kind]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.kind===kind)));
      const list=posts.filter(n=>(n.kind||'news')===kind).sort((a,b)=>kind==="event"?a.date.localeCompare(b.date):b.date.localeCompare(a.date));
      const [hint,url,cta]=fallback[kind];
      root.querySelector(".pc-list").innerHTML=list.map(n=>`<article><small>${kind==="event"?"วันจัดกิจกรรม ":""}${escape(date(n.date))}${n.until?" · ถึง "+escape(date(n.until)):""}</small>
        <h3>${escape(n.title)}</h3><p>${escape(n.body)}</p>${external(n.url,"ดูรายละเอียด")}</article>`).join("") ||
        `<div class="pc-empty"><div><b>ยังไม่มีรายการในหมวด${categories[kind]}</b><p>${hint}</p></div><a href="${base}${url}">${cta} →</a></div>`;
    }
    root.querySelectorAll("[data-kind]").forEach(b=>b.onclick=()=>show(b.dataset.kind));
    show(posts.some(n=>n.kind==="urgent")?"urgent":Object.hasOwn(categories, posts[0]?.kind) ? posts[0].kind : "news");
    if(!preview) window.UrgentFeed?.(root.querySelector('[data-urgent-feed]'));
    if(preview) root.querySelectorAll('a').forEach(a=>a.onclick=e=>e.preventDefault());
  }
  return {mount,categories,today};
})();
