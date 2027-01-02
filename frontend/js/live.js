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
      cards.replaceChildren();
      hero.innerHTML = initial;
      if (!id) {
        msg.textContent = d.shows.length
          ? "เลือกชมและสั่งซื้อจากหน้ารายการ • เวลาแสดงตามกำหนดของร้าน"
          : "ยังไม่มีรายการ ลองกลับมาใหม่ภายหลัง";
        for (const s of d.shows) {
          const a = add(cards, "article", "");
          add(
            a,
            "strong",
            (s.started ? "อยู่ในช่วงขาย" : "เร็ว ๆ นี้") + " · " + s.channel,
          );
          add(a, "h2", s.title);
          add(a, "p", s.shop);
          add(a, "p", when(s));
          link(a, "เปิดรายการ", "?id=" + s.id);
        }
      } else {
        const s = d.show;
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
    } catch (e) {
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
