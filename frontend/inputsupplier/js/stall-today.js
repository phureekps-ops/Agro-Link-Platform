// แผงวันนี้: ออเดอร์ที่ต้องทำ ของที่ต้องเตรียม และของบนแผง ของร้านอาหารสด (backend /market-seller/today) — ใช้ที่ merchant.html และ market.html
window.AgroLinkStallToday = (function stallToday() {
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 3) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: d });
  const date = (v, o) => new Date(`${String(v).slice(0, 10)}T12:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", ...o }); const short = (v) => date(v, { day: "numeric", month: "short" });
  const clock = (v) => new Date(v).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" });
  /** ลิงก์ใช้ได้ทั้งสองหน้า: merchant.html เปิดหน้าใหม่ · market.html สลับเมนูด้วย data-tab */
  const to = (tab, text, cls = "") => `<a class="st-btn ${cls}" href="market.html#${tab === "branches" ? "stalls" : tab}" data-tab="${tab}">${text}</a>`;
  const RANK = { expired: 0, soon: 1, out: 2, low: 3, ok: 4, paused: 5 };
  function chip(s) {
    const u = esc(s.unit); const r = [];
    if (s.expired > 0) r.push(["bad", `หมดอายุแล้ว ${num(s.expired)} ${u}`]); if (s.soon > 0) r.push(["warn", `รีบขาย ${num(s.soon)} ${u} หมดอายุ ${short(s.expires_on)}`]);
    if (s.status === "paused") r.push(["off", "พักขาย"]); else if (s.available <= 0) r.push(["warn", "ของหมด"]); else if (s.low_at !== null && s.available <= s.low_at) r.push(["warn", "ใกล้หมด"]); if (s.held > 0) r.push(["off", `กักไว้ ${num(s.held)} ${u}`]);
    return r.map(([c, t]) => `<span class="st-chip ${c}">${t}</span>`).join("");
  }
  const what = (o) => o.items.filter((i) => o.step === "confirm" || i.qty > 0).map((i) => `${esc(i.name)} ${num(i.qty)} ${esc(i.unit)}`).join(" · ");
  const when = (o) => (o.slot_from ? `${o.mode === "pickup" ? "มารับ" : "ส่ง"} ${clock(o.slot_from)}${o.slot_to ? `–${clock(o.slot_to)}` : ""}` : o.mode === "pickup" ? "ลูกค้ามารับ" : o.ship ? `ส่งเข้า ${esc(o.ship.queue)}${o.ship.n ? ` ${num(o.ship.n)} กล่อง` : ""}` : "ส่งให้ลูกค้า");
  const order = (o, many) => `<a class="st-order" href="market.html#sale=${o.sale_id}"><span><b>${esc(o.buyer_name)}</b><small>${when(o)} · ${esc(o.sale_no)}${many ? ` · ${esc(o.branch_name)}` : ""}</small><small>${what(o)}</small></span><i aria-hidden="true">›</i></a>`;
  /** สายส่ง: คิวรถเรียงตามเวลาปิดรับ แล้วร้านส่งเอง ลูกค้าหารถเอง มารับเอง */
  const LINE = { queue: (g) => `🚚 ${esc(g.name)}`, shop: (g) => `ร้านส่งเอง ${esc(g.name)}`, truck: (g) => `ลูกค้าหารถเอง ${esc(g.name)}`, pickup: () => "ลูกค้ามารับที่แผง" };
  const line = (g) => `<details class="st-way"><summary><span><b>${LINE[g.kind](g)}</b><small>${[g.cutoff ? `ส่งของถึงคิวก่อน ${esc(g.cutoff)} น.` : "", g.provinces.map(esc).join(" ")].filter(Boolean).join(" · ")}</small></span><strong>${g.boxes ? `${num(g.boxes)} กล่อง` : `${num(g.orders)} ออเดอร์`}<small>${g.boxes ? `${num(g.orders)} ออเดอร์ · ` : ""}${g.kg ? `${num(g.kg, 0)} กก.` : ""}</small></strong></summary>${g.items.map((i) => `<div class="st-item"><span>${esc(i.name)}</span><b>${num(i.qty)} ${esc(i.unit)}</b></div>`).join("")}${g.sales.map((s) => `<a class="st-order" href="market.html#sale=${s.sale_id}"><span><b>${esc(s.buyer_name)}</b><small>${esc(s.sale_no)}${s.province ? ` · ${esc(s.province)}` : ""}${s.boxes ? ` · ${num(s.boxes)} กล่อง` : ""}</small></span><i aria-hidden="true">›</i></a>`).join("")}</details>`;
  const lines = (d) => { const l = d.lines || []; return l.some((g) => g.kind === "queue") || l.length > 1 ? `<section class="st-box"><h3>แยกตามสายส่ง</h3>${l.map(line).join("")}</section>` : ""; };
  function html(d) {
    const c = d.counts; const many = d.branches > 1; const fresh = d.orders.filter((o) => o.step === "confirm"); const prep = d.orders.filter((o) => o.step === "prepare"); const dead = d.stock.filter((s) => s.expired > 0);
    const jobs = [c.slip && [`ตรวจเงินที่ลูกค้าแจ้งโอน ${num(c.slip)} รายการ`, to("orders", "ตรวจสลิป")], c.offers && [`ลูกค้าเสนอราคาเข้ามา ${num(c.offers)} รายการ`, to("deals", "ดูข้อเสนอ")], dead.length && [`ของหมดอายุค้างในสต๊อก ${num(dead.length)} ชนิด เอาออกจากแผง`, to("stock", "เปิดสต๊อก")]].filter(Boolean);
    const stock = d.stock.slice().sort((a, b) => RANK[a.state] - RANK[b.state]);
    return `<div class="st"><div class="st-head"><div><h2>แผงวันนี้</h2><p>${esc(d.name)} · ${date(d.day, { weekday: "long", day: "numeric", month: "long" })}</p></div>${to("arrive", "📣 ประกาศของเข้าวันนี้", "main")}</div>
      <div class="st-nums"><div${c.confirm ? ' class="hot"' : ""}><b>${num(c.confirm)}</b><span>ออเดอร์ใหม่รอตอบ</span></div><div><b>${num(c.prepare)}</b><span>ต้องเตรียมวันนี้</span></div><div><b>${num(c.moving)}</b><span>ส่งแล้วรอลูกค้ารับ</span></div><div><b>${num(d.sold.amount, 0)}</b><span>ยอดสั่งวันนี้ (บาท)</span><span class="st-line">${num(d.sold.orders)} ออเดอร์</span></div></div>
      <div class="st-cols"><div>
        ${fresh.length || jobs.length ? `<section class="st-box todo"><h3>ต้องทำตอนนี้</h3>${fresh.map((o) => order(o, many)).join("")}${c.confirm > fresh.length ? `<div class="st-job"><span>ยังมีออเดอร์ใหม่อีก ${num(c.confirm - fresh.length)} รายการ</span>${to("orders", "ดูทั้งหมด")}</div>` : ""}${jobs.map(([t, b]) => `<div class="st-job"><span>${t}</span>${b}</div>`).join("")}</section>` : ""}
        <section class="st-box"><h3>ของที่ต้องเตรียมวันนี้</h3>${d.items.length ? `${d.items.map((i) => `<div class="st-item"><span>${esc(i.name)}<small>${num(i.orders)} ออเดอร์</small></span><b>${num(i.qty)} ${esc(i.unit)}</b></div>`).join("")}<details><summary>แยกตามออเดอร์</summary>${prep.map((o) => order(o, many)).join("")}${c.prepare > prep.length ? `<div class="st-job"><span>อีก ${num(c.prepare - prep.length)} ออเดอร์</span>${to("orders", "ดูทั้งหมด")}</div>` : ""}</details>` : '<p class="st-none">ยังไม่มีออเดอร์ที่ต้องเตรียม</p>'}${c.pay || c.later ? `<p class="st-none">${[c.pay ? `รอลูกค้าตอบหรือโอนเงิน ${num(c.pay)} ออเดอร์` : "", c.later ? `นัดส่งวันหลัง ${num(c.later)} ออเดอร์` : ""].filter(Boolean).join(" · ")}</p>` : ""}</section>
        ${lines(d)}
      </div><section class="st-box"><h3>ของบนแผง</h3>${stock.length ? stock.map((s) => `<a class="st-stock" href="market.html#stock" data-tab="stock">${s.photo_url ? `<img src="${esc(s.photo_url)}" alt="">` : ""}<span><b>${esc(s.name)}</b><small>${[many ? esc(s.branch_name) : "", s.came > 0 ? `เข้าวันนี้ ${num(s.came)}` : "วันนี้ยังไม่ประกาศ", s.ordered > 0 ? `สั่งแล้ว ${num(s.ordered)}` : ""].filter(Boolean).join(" · ")}</small>${chip(s)}</span><strong>${num(s.available)}<small>${esc(s.unit)}</small></strong></a>`).join("") : `<p class="st-none">ยังไม่มีสินค้าที่เปิดขาย เพิ่มสาขา แล้วเพิ่มสินค้าก่อนประกาศของ</p><div class="st-acts">${to("branches", "เพิ่มสาขา")}${to("products", "เพิ่มสินค้า")}</div>`}</section></div></div>`;
  }
  return { html };
}());
