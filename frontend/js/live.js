(() => {
  const base = ["localhost", "127.0.0.1"].includes(location.hostname)
    ? "http://localhost:4000"
    : "https://agrolink-backend-vhv6.onrender.com";
  const id = new URLSearchParams(location.search).get("id");
  const $ = (s) => document.getElementById(s),
    hero = $("hero"),
    cards = $("cards"),
    msg = $("msg");
  const initial = hero.innerHTML;
  const add = (el, tag, t) => {
    const n = document.createElement(tag);
    n.textContent = t;
    el.append(n);
    return n;
  };
  function link(el, t, u) {
    const a = add(el, "a", t);
    a.href = u;
    a.className = "go";
    a.rel = "noopener noreferrer";
    a.target = "_blank";
  }
  const when = (s) =>
    new Date(s.starts).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }) +
    " – " +
    new Date(s.ends).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }) +
    " น. เวลาไทย";
  let busy = false,
    expiry;
  const localDay = (t) =>
    new Date(Date.parse(t) + 25200000).toISOString().slice(0, 10);
  function choices(el, label, entries) {
    const v = el.value;
    el.replaceChildren();
    add(el, "option", label).value = "";
    for (const [k, t] of entries) add(el, "option", t).value = k;
    if (entries.some(([k]) => k === v)) el.value = v;
  }
  function render(d) {
    const queues = d.queues || [],
      categories = d.categories || {};
    const provinces = [...new Set(queues.flatMap((q) => q.destinations))]
      .sort((a, b) => a.localeCompare(b, "th"))
      .map((x) => [x, x]);
    choices($("dest"), "ทุกจังหวัด", provinces);
    choices($("area"), "ทุกปลายทาง", provinces);
    choices($("group"), "ทุกกลุ่มสินค้า", Object.entries(categories));
    const routes = () => {
      const box = $("routes");
      box.replaceChildren();
      for (const q of queues) {
        if (
          ($("cold").checked && !q.cold) ||
          ($("dest").value && !q.destinations.includes($("dest").value))
        )
          continue;
        const a = add(box, "article", "");
        add(
          a,
          "strong",
          "ออก " + q.depart + " น. • " + (q.cold ? "รถเย็น" : "รถทั่วไป"),
        );
        add(a, "h3", q.name);
        if (q.hub_name) add(a, "p", q.hub_name);
        add(
          a,
          "p",
          q.open_days
            .map((i) => "อา. จ. อ. พ. พฤ. ศ. ส.".split(" ")[i])
            .join(" ") +
            " • " +
            (q.drop_from ? "เริ่ม " + q.drop_from + " น. · " : "") +
            "ปิดรับ " +
            q.cutoff +
            " น.",
        );
        add(a, "p", "ปลายทาง " + q.destinations.join(" · "));
      }
      if (!box.children.length) add(box, "p", "ยังไม่มีรอบรถที่ประกาศตามเงื่อนไขนี้");
    };
    $("cold").onchange = $("dest").onchange = routes;
    routes();
    const info = (el, s) => {
      const q = queues.find((x) => x.queue_id === s.queue_id);
      if (q)
        add(
          el,
          "p",
          "ร้านแนะนำ " +
            q.name +
            " • ปิดรับ " +
            q.cutoff +
            " น. • รถออก " +
            q.depart +
            " น." +
            (q.cold ? " • รถเย็น" : "") +
            " • เผื่อเวลาแพ็กและนำส่ง " +
            s.prep_minutes +
            " นาที",
        );
      if (s.schedule_changed)
        add(el, "p", "รอบรถเปลี่ยนแปลง กรุณาตรวจสอบกับร้านอีกครั้ง");
      if (id && q)
        add(el, "p", "ยังไม่ได้จองรถ เลือกคิวที่รองรับปลายทางและน้ำหนักของคุณตอนสั่งซื้อ");
    };
    cards.replaceChildren();
    hero.innerHTML = initial;
    if (!id) {
      $("filters").hidden = false;
      const filter = () => {
        cards.replaceChildren();
        const today = localDay(new Date().toISOString()),
          period = $("period").value,
          group = $("group").value,
          area = $("area").value;
        const shows = d.shows.filter(
          (s) =>
            (!group || s.category === group) &&
            (!area ||
              queues.some(
                (q) =>
                  s.queue_id === q.queue_id && q.destinations.includes(area),
              )) &&
            (period === "now"
              ? s.started
              : period === "today"
                ? localDay(s.starts) <= today && localDay(s.ends) >= today
                : true),
        );
        msg.textContent = shows.length
          ? "เลือกชมและสั่งซื้อจากหน้ารายการ • เวลาแสดงตามกำหนดของร้าน"
          : "ยังไม่มีรายการ ลองกลับมาใหม่ภายหลัง";
        for (const s of shows) {
          const a = add(cards, "article", "");
          add(
            a,
            "strong",
            (s.started ? "อยู่ในช่วงขาย" : "เร็ว ๆ นี้") + " · " + s.channel,
          );
          add(a, "h2", s.title);
          add(a, "p", s.shop + " • " + (categories[s.category] || "อื่น ๆ"));
          info(a, s);
          add(a, "p", when(s));
          link(a, "เปิดรายการ", "?id=" + s.id);
        }
      };
      $("group").onchange = $("period").onchange = filter;
      $("area").onchange = () => {
        $("dest").value = $("area").value;
        routes();
        filter();
      };
      filter();
    } else {
      const s = d.show;
      info(hero, s);
      hero.querySelector("h1").textContent = s.title;
      add(hero, "p", s.shop + " • " + when(s));
      link(hero, "ชมทาง " + s.channel, s.url);
      msg.textContent = !s.started
        ? "เริ่มสั่งเมื่อถึงเวลาขาย"
        : d.goods.length
          ? "ราคาสำหรับจำนวนขั้นต่ำ ตรวจราคาสุดท้ายและค่าส่งก่อนยืนยันที่ร้าน"
          : "ไม่มีสินค้าสาธารณะในรายการนี้";
      const ttl = Date.parse(s.ends) - Date.now();
      if (ttl > 0 && ttl < 2147483647)
        expiry = setTimeout(() => {
          cards.replaceChildren();
          hero.innerHTML = initial;
          load();
        }, ttl + 100);
      for (const p of d.goods) {
        const a = add(cards, "article", "");
        add(a, "strong", p.code);
        add(a, "h2", p.name);
        add(
          a,
          "p",
          Number(p.price).toLocaleString("th-TH", {
            maximumFractionDigits: 4,
          }) +
            " บาท / " +
            p.unit,
        );
        add(
          a,
          "p",
          "ขั้นต่ำ " + p.min_qty + " · คงเหลือ " + p.available + " " + p.unit,
        );
        if (+p.available < +p.min_qty) add(a, "strong", "สินค้าไม่พอขาย");
        else if (s.started)
          link(
            a,
            "เลือกจำนวนที่ร้าน",
            "/store.html?" +
              new URLSearchParams({
                s: s.slug,
                p: p.product_id + "/" + p.branch_id,
              }),
          );
      }
    }
  }
  async function load() {
    if (busy) return;
    busy = true;
    try {
      const r = await fetch(
        base + "/store/live/shows" + (id ? "/" + encodeURIComponent(id) : ""),
        { cache: "no-store", signal: AbortSignal.timeout(15000) },
      );
      if (!r.ok) throw Error(String(r.status));
      const d = await r.json();
      clearTimeout(expiry);
      render(d);
    } catch (e) {
      $("routes").textContent = "โหลดตารางรถไม่ได้";
      $("filters").hidden = true;
      cards.replaceChildren();
      hero.innerHTML = initial;
      msg.textContent =
        e.message === "404"
          ? "ไม่มีรายการที่เปิดอยู่ หรือบริการยังไม่เปิด"
          : "เชื่อมต่อไม่ได้ กรุณาอัปเดตข้อมูลอีกครั้ง";
    } finally {
      busy = false;
    }
  }
  $("reload").onclick = load;
  load();
  setInterval(() => {
    if (!document.hidden) load();
  }, 60000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load();
  });
})();
