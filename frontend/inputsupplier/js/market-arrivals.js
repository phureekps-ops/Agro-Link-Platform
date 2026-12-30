// ประกาศของเข้าวันนี้: ใส่จำนวน ราคา รูป และคลิปหลายชนิดในหน้าเดียว ของถึงแผงแล้ว หรือกำลังมาในตู้ (backend /market-seller/arrivals · /tails publish) — โหลดก่อน js/market.js
window.AgroLinkMarketArrivals = function marketArrivals(x) {
  const { esc, num, baht, time } = window.AgroLinkMarketOrder; const { main, api, toast, opts, val, why } = x;
  const today = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10); const at = (d) => new Date(`${d}T12:00:00Z`);
  const role = () => (x.me().staff || {}).role_code; const canPrice = () => !role() || role() === "market.manager"; const rid = () => `ar-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const branches = () => x.me().branches.filter((b) => b.status !== "closed"); const $ = (id) => document.getElementById(id);
  let mode = "here"; let branch = ""; let data = null; let q = ""; let L = {}; let T = null; let key = rid(); let done = null; let msg = ""; let seq = 0; let busy = false;
  const FACT = ["size_no", "gross_kg", "net_kg", "grown_country", "grown_city", "grade", "cond_note"]; const COUNTRY = ["ไทย", "จีน", "เวียดนาม", "ออสเตรเลีย", "นิวซีแลนด์", "สหรัฐอเมริกา", "แอฟริกาใต้", "ชิลี", "เปรู", "ญี่ปุ่น", "เกาหลีใต้", "อินเดีย", "อียิปต์", "ตุรกี", "อิตาลี", "ฝรั่งเศส", "สเปน", "เมียนมา", "กัมพูชา", "ลาว", "มาเลเซีย"];
  const GR = { A: "สวยสมบูรณ์", B: "มีตำหนิเล็กน้อย", C: "มีตำหนิชัดเจน" }; const tells = (p) => data.media_open && p.group_code === "fresh"; const factsOf = (p) => (tells(p) ? Object.fromEntries(FACT.map((k) => [k, L[p.product_id][k]])) : {});
  const line = (p) => (L[p.product_id] = L[p.product_id] || { qty: "", price: p.price ? String(p.price.tiers[0].unit_price) : "", exp: p.shelf_days > 0 ? today(p.shelf_days) : "", ...Object.fromEntries(FACT.map((k) => [k, p[k] === null || p[k] === undefined ? "" : String(p[k])])) });
  const picked = () => data.products.filter((p) => Number((L[p.product_id] || {}).qty) > 0);
  const canTail = () => canPrice() && (Boolean(data && data.last_tail) || (data && data.products.some((p) => p.group_code === "fresh")));
  const SHORT = { product_draft: "ยังเป็นร่าง กดเปิดขายที่หน้าสินค้า", product_paused: "พักขายอยู่", no_price: "ยังไม่ตั้งราคา", docs_missing: "เอกสารของหมวดนี้ไม่ครบ", category_closed: "AgroLink ยังไม่เปิดหมวดนี้ในพื้นที่ของสาขา" };
  const reason = (w) => SHORT[w] || why[w] || w;

  const placeOf = (b) => ({ name: b.name, address: b.address, province: b.province, lat: b.lat, lng: b.lng, contact_name: b.contact_name, contact_phone: b.contact_phone });
  function blankTail() { const l = data.last_tail; const b = branches().find((z) => z.branch_id === branch); return { container_no: "", origin: "", nego: !l || l.nego !== false, day: today(3), hour: "06:00", open: "", openday: "0", title: "", seal_no: "", place: l ? l.place : placeOf(b), lo: l && l.temp_min_c !== null ? l.temp_min_c : "", hi: l && l.temp_max_c !== null ? l.temp_max_c : "", hours: l ? l.sell_hours : 48, ret: l ? l.return_needed : true, ret_place: (l && l.return_place) || "", ret_due: "", note: "", from: l ? "ใช้จุดเดิมจากครั้งก่อน" : "ใช้ที่อยู่ของสาขา" }; }

  // ---------------------------------------------------------------- โหลดและวาด
  async function page() {
    const all = branches(); if (!all.length) { main.innerHTML = '<div class="mk-note">เพิ่มสาขาก่อน จึงประกาศของเข้าได้ <button type="button" class="btn btn-primary btn-sm" data-tab="branches">เพิ่มสาขา</button></div>'; return; }
    if (!all.some((b) => b.branch_id === branch)) { branch = all[0].branch_id; L = {}; T = null; }
    const my = ++seq; const r = await api("GET", `/arrivals?branch_id=${branch}`); if (my !== seq || !x.active("arrive")) return; data = r; if (!canTail()) mode = "here"; if (!T) T = blankTail(); draw();
  }
  function tierNote(p) {
    const l = line(p); const t = p.price ? p.price.tiers : []; if (mode !== "here" || t.length < 2 || !(Number(l.price) > 0)) return ""; const diff = Number(l.price) - t[0].unit_price;
    return t.slice(1).map((z) => `ซื้อ ${num(z.min_qty)} ${esc(p.unit)}ขึ้นไป ${esc(p.unit)}ละ ${baht(z.unit_price + diff)} บาท`).join(" · ");
  }
  /** เกรดและสภาพ ขนาด น้ำหนัก และแหล่งปลูกของรอบนี้ · เกรดกับสภาพแจ้งใหม่ทุกรอบ ที่เหลือเติมจากครั้งก่อน */
  function more(p) {
    if (!tells(p)) return ""; const l = line(p); const u = esc(p.unit); const fruit = p.category_code === "fresh_fruit"; const I = (k, label, extra = "", tail = "") => `<label class="ar-in">${label}<span><input data-k="${k}" autocomplete="off" value="${esc(l[k])}" ${extra}>${tail ? `<i>${tail}</i>` : ""}</span></label>`;
    return `<div class="ar-more"${Number(l.qty) > 0 ? "" : " hidden"}><div class="ar-gr" role="group" aria-label="เกรดของ ${esc(p.name)}"><span>เกรด</span>${Object.entries(GR).map(([g, t]) => `<button type="button" data-argr="${g}" data-p="${p.product_id}" aria-pressed="${l.grade === g}"><b>${g}</b><small>${t}</small></button>`).join("")}</div>
      <label class="ar-in ar-w">สภาพสินค้า<span><input data-k="cond_note" maxlength="300" autocomplete="off" value="${esc(l.cond_note)}" placeholder="เช่น ผิวสวย เนื้อแน่น สุกพร้อมขาย"></span></label>
      <div class="ar-size">${I("size_no", "ขนาดหรือเบอร์", 'maxlength="60" placeholder="เช่น เบอร์ 80"')}</div>${I("grown_country", fruit ? "ปลูกที่ประเทศ" : "มาจากประเทศ", 'maxlength="60" list="arCountry"')}${I("grown_city", fruit ? "เมืองหรือจังหวัดที่ปลูก" : "เมืองหรือจังหวัด", 'maxlength="100" placeholder="เช่น คุนหมิง"')}
      ${/^(กก\.|กิโลกรัม|ตัน)$/.test(p.unit) ? "" : `${I("gross_kg", `น้ำหนักรวมกล่อง ต่อ${u}`, 'inputmode="decimal"', "กก.")}${I("net_kg", `${fruit ? "น้ำหนักเนื้อผลไม้" : "น้ำหนักสุทธิ"} ต่อ${u}`, 'inputmode="decimal"', "กก.")}`}<div class="ar-kg" data-kg>${kgNote(p)}</div></div>`;
  }
  const kgNote = (p) => { const l = line(p); const n = Number(l.net_kg); const g = Number(l.gross_kg); return n > 0 && g > 0 && n > g ? '<b style="color:var(--red-600);">น้ำหนักเนื้อต้องไม่มากกว่าน้ำหนักรวมกล่อง</b>' : n > 0 && Number(l.price) > 0 ? `ตกกิโลละ ${baht(Math.round((Number(l.price) / n) * 100) / 100)} บาท (คิดจากเนื้อ)` : ""; };
  function row(p) {
    const l = line(p); const on = Number(l.qty) > 0; const u = esc(p.unit);
    return `<div class="ar-row${on ? " on" : ""}" data-ar="${p.product_id}">${p.photo_url ? `<img class="mk-pic" src="${esc(p.photo_url)}" alt="">` : '<span class="mk-pic" aria-hidden="true">📦</span>'}
      <div class="ar-name"><b>${esc(p.name)}</b><span>มีอยู่ ${num(p.available)} ${u}${p.photos || p.clips ? ` · ${[p.photos ? `รูป ${p.photos}` : "", p.clips ? `คลิป ${p.clips}` : ""].filter(Boolean).join(" ")}` : ""}${p.status !== "active" ? ` · ${reason(`product_${p.status}`)}` : ""}</span></div>
      <label class="ar-in">จำนวนเข้า<span><input data-k="qty" inputmode="decimal" autocomplete="off" value="${esc(l.qty)}" placeholder="0"><i>${u}</i></span></label>
      ${canPrice() ? `<label class="ar-in">ราคาต่อ${u}<span><input data-k="price" inputmode="decimal" autocomplete="off" value="${esc(l.price)}" placeholder="ยังไม่ตั้ง"><i>บาท</i></span></label>` : ""}
      ${mode === "here" ? `<label class="ar-in ar-exp"${on ? "" : " hidden"}>หมดอายุ${p.track_expiry ? "" : " (ถ้ามี)"}<span><input data-k="exp" type="date" min="${today()}" value="${esc(l.exp)}"></span></label>` : ""}
      <div class="ar-note" data-note>${tierNote(p)}</div>${more(p)}${data.media_open ? `<div class="ar-cam"><button type="button" class="btn btn-ghost btn-sm" data-arcam="${p.product_id}">📷 ${data.clips_ok ? "ถ่ายรูปหรือคลิป" : "ถ่ายรูป"}</button><span data-camsay role="status"></span></div>` : ""}</div>`;
  }
  const shown = () => { const k = q.trim().toLowerCase(); return data.products.filter((p) => !k || `${p.name} ${p.sku}`.toLowerCase().includes(k)); };
  const rows = () => shown().map(row).join("") || `<div class="empty-state">${q ? "ไม่พบสินค้านี้" : "สาขานี้ยังไม่มีสินค้า"}</div>`;
  const chips = () => data.origins.concat(data.last_tail ? [data.last_tail.origin] : []).filter((o, i, a) => o && a.indexOf(o) === i).slice(0, 4).map((o) => `<button type="button" class="btn btn-ghost btn-sm" data-arfrom="${esc(o)}">${esc(o)}</button>`).join("");
  function tailBox() {
    const p = T.place; const days = [1, 2, 3, 4, 5, 6, 7].map(today); const F = (label, html, cls = "") => `<div class="field ${cls}"><label>${label}</label>${html}</div>`; const I = (id, v, more = "") => `<input id="${id}" value="${esc(v ?? "")}" ${more}>`;
    return `<div class="panel mk-p mk-form"><h3>ตู้มาถึงวันไหน</h3><div class="ar-days">${days.map((d, i) => `<button type="button" data-arday="${d}" aria-pressed="${T.day === d}"><small>${i ? at(d).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "short" }) : "พรุ่งนี้"}</small><b>${at(d).getUTCDate()}</b><small>${at(d).toLocaleDateString("th-TH", { timeZone: "UTC", month: "short" })}</small></button>`).join("")}</div>
      <div class="form-grid">${F("เวลาถึงประมาณ", I("arHour", T.hour, 'type="time"'))}${data.media_open ? F("เปิดตู้ขายเวลา", `<div class="ar-open"><select id="arOday" aria-label="วันที่เปิดตู้ขาย">${opts([0, 1, 2, 3].map((n) => { const d = new Date(+at(T.day) + n * 864e5); return [String(n), n ? d.toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }) : "วันที่ตู้ถึง"]; }), T.openday)}</select>${I("arOpen", T.open, 'type="time" aria-label="เวลาเปิดตู้ขาย"')}</div><div class="hint">เว้นเวลาว่าง = เปิดขายเมื่อตู้ถึง</div>`) : ""}${F("เลขตู้หรือทะเบียนรถ", I("arNo", T.container_no, 'maxlength="30" autocapitalize="characters" placeholder="เช่น TEMU1234567"'))}</div>
      ${data.media_open ? `<div class="mk-check" style="margin:0 0 12px;"><label><input type="checkbox" id="arNego"${T.nego ? " checked" : ""}>ราคาท้ายตู้ต่อรองได้ ลูกค้าเสนอราคาเข้ามา คุณเป็นคนตกลง</label></div>` : ""}<div class="ar-place"><div><b>จุดจอดตู้: ${esc(p.name)}</b><span>${esc(p.address)} ${esc(p.province)} · ${esc(p.contact_name)} ${esc(p.contact_phone)}</span><span>${esc(T.from)}</span></div></div>
      <details${T.more ? " open" : ""} id="arMore"><summary>เปลี่ยนจุดจอด อุณหภูมิ ซีล และการคืนตู้</summary><div class="form-grid" style="margin-top:12px;">
        ${F("ชื่อที่ผู้ซื้อเห็น", I("arTitle", T.title, `maxlength="120" placeholder="${esc(autoTitle())}"`), "full")}${F("ชื่อจุดจอด", I("arPn", p.name, 'maxlength="150"'))}${F("จังหวัด", `<select id="arPp">${opts(TH_PROVINCES.map((v) => [v[1], v[1]]), p.province, "เลือกจังหวัด")}</select>`)}${F("ที่อยู่", I("arPa", p.address, 'maxlength="500"'), "full")}${F("ผู้ดูแลหน้าตู้", I("arPc", p.contact_name, 'maxlength="120"'))}${F("เบอร์โทร", I("arPt", p.contact_phone, 'inputmode="tel" maxlength="15"'))}
        ${F("ตำแหน่งบนแผนที่", `${I("arPl", p.lat ? `${p.lat}, ${p.lng}` : "", 'placeholder="14.08000, 100.62000"')}<div class="mk-acts" style="margin-top:8px;"><button type="button" class="btn btn-ghost btn-sm" data-armap>ปักบนแผนที่</button></div><div id="arMap" style="display:none;height:240px;border-radius:10px;margin-top:8px;"></div>`, "full")}
        ${F("เลขซีล", I("arSeal", T.seal_no, 'maxlength="60"'))}${F("ขายหน้าตู้กี่ชั่วโมง", I("arHrs", T.hours, 'inputmode="numeric"'))}${F("อุณหภูมิต่ำสุด (°C)", I("arLo", T.lo, 'inputmode="decimal" placeholder="ตู้แห้งเว้นว่าง"'))}${F("อุณหภูมิสูงสุด (°C)", I("arHi", T.hi, 'inputmode="decimal" placeholder="ตู้แห้งเว้นว่าง"'))}
        <div class="field full mk-check"><label><input type="checkbox" id="arRet"${T.ret ? " checked" : ""}>ต้องคืนตู้หลังขายหมด</label></div>${F("คืนตู้ที่", I("arRp", T.ret_place, 'maxlength="200"'))}${F("คืนภายในวันที่", I("arRd", T.ret_due, 'type="date"'))}${F("บอกผู้ซื้อ", I("arNote", T.note, 'maxlength="500"'), "full")}</div></details></div>`;
  }
  const autoTitle = () => { const n = picked().map((p) => p.name); return `${n.length ? n.slice(0, 2).join(" ") : "ของเข้า"}${n.length > 2 ? ` และอีก ${n.length - 2} ชนิด` : ""}${val("arOrigin") || T.origin ? ` จาก${val("arOrigin") || T.origin}` : ""}`.slice(0, 120); };
  function readTail() {
    if (!T) return; const o = $("arOrigin"); if (o) T.origin = o.value.trim(); if (!$("arNo")) return; const [lat, lng] = val("arPl").split(",").map((v) => Number(v.trim())); const p = { name: val("arPn").trim(), address: val("arPa").trim(), province: val("arPp"), lat: val("arPl") ? lat : null, lng, contact_name: val("arPc").trim(), contact_phone: val("arPt").trim() };
    if (JSON.stringify(Object.values(p).map(String)) !== JSON.stringify(["name", "address", "province", "lat", "lng", "contact_name", "contact_phone"].map((k) => String(T.place[k])))) T.from = "แก้สำหรับตู้นี้ และจำไว้ใช้ครั้งหน้า";
    Object.assign(T, { hour: val("arHour"), nego: $("arNego") ? $("arNego").checked : T.nego, open: val("arOpen"), openday: val("arOday") || "0", container_no: val("arNo").trim(), title: val("arTitle").trim(), seal_no: val("arSeal").trim(), hours: val("arHrs"), lo: val("arLo"), hi: val("arHi"), ret: $("arRet").checked, ret_place: val("arRp").trim(), ret_due: val("arRd"), note: val("arNote").trim(), place: p, more: $("arMore").open });
  }
  function draw() {
    if (done) { drawDone(); return; } const all = branches(); const seg = (k, t) => `<button type="button" data-armode="${k}" aria-pressed="${mode === k}">${t}</button>`;
    main.innerHTML = `<div class="ar"><h2>ประกาศของเข้าวันนี้</h2>${canTail() ? `<div class="ar-seg" role="group" aria-label="ของอยู่ที่ไหน">${seg("here", "📦 ถึงแผงแล้ว")}${seg("tail", "🚢 กำลังมาในตู้")}</div>` : ""}<p class="ar-lead">${mode === "here" ? "ใส่จำนวนที่เข้ามา ผู้ซื้อสั่งได้ทันที ใส่เฉพาะที่กันไว้ขายผ่าน AgroLink" : "ผู้ซื้อจองได้ก่อนตู้ถึงโดยยังไม่จ่ายเงิน แล้วนับจริงเมื่อเปิดตู้"}</p>
      <div class="panel mk-p mk-form"><div class="form-grid" style="margin:0;">${all.length > 1 ? `<div class="field"><label>สาขา</label><select id="arBranch">${opts(all.map((b) => [b.branch_id, b.name]), branch)}</select></div>` : ""}<div class="field${all.length > 1 ? "" : " full"}"><label for="arOrigin">ของมาจากไหน${mode === "tail" ? "" : " (ไม่บังคับ)"}</label><input id="arOrigin" maxlength="200" placeholder="เช่น จีน (คุนหมิง) หรือสวนที่จันทบุรี" value="${esc(T.origin)}">${chips() ? `<div class="mk-acts" style="margin-top:8px;">${chips()}</div>` : ""}</div></div></div>
      ${mode === "tail" ? tailBox() : ""}
      <div class="ar-head"><h3>ใส่จำนวนของแต่ละชนิด</h3>${x.owner() || role() === "market.manager" ? '<button type="button" class="btn btn-ghost btn-sm" data-new>+ สินค้าใหม่</button>' : ""}</div>
      ${data.products.length > 8 ? `<input id="arQ" class="ar-q" type="search" placeholder="ค้นหาสินค้า" aria-label="ค้นหาสินค้า" value="${esc(q)}">` : ""}<datalist id="arCountry">${COUNTRY.map((c) => `<option>${c}</option>`).join("")}</datalist><div id="arRows">${rows()}</div>
      <div class="ar-bar"><div id="arSum"></div><button type="button" class="btn btn-primary" data-arsave></button><p id="arMsg" role="alert"></p></div>
      ${mode === "here" && data.today.length ? `<h3 class="ar-h3">ประกาศแล้ววันนี้</h3><div class="panel mk-p">${data.today.map((d) => `<button type="button" class="ar-today" data-open="${d.product_id}"><span><b>${esc(d.name)}</b><small>${time(d.created_at)}${d.lot_no !== "-" ? ` · ล็อต ${esc(d.lot_no)}` : ""}${d.origin ? ` · ${esc(d.origin)}` : ""}</small></span><strong>+${num(d.qty)} ${esc(d.unit)}</strong></button>`).join("")}</div>` : ""}</div>`;
    bar();
  }
  function bar() {
    const el = $("arSum"); if (!el) return; const p = picked(); const units = {}; p.forEach((z) => { units[z.unit] = (units[z.unit] || 0) + Number(L[z.product_id].qty); });
    el.innerHTML = p.length ? `<b>${num(p.length)} ชนิด</b> ${Object.entries(units).map(([u, n]) => `${num(n)} ${esc(u)}`).join(" · ")}` : "ยังไม่ได้ใส่จำนวน"; const b = main.querySelector("[data-arsave]"); b.disabled = busy || !p.length; b.textContent = busy ? "กำลังประกาศ…" : mode === "here" ? "ประกาศขาย" : "ประกาศให้จอง"; $("arMsg").textContent = msg;
  }
  function drawDone() {
    const ok = done.items.filter((i) => !i.blockers.length); const no = done.items.filter((i) => i.blockers.length); const li = (i, bad) => `<div class="ar-res"><span><b>${esc(i.name)}</b><small>${bad ? i.blockers.map((w) => (w === "out_of_stock" && i.held ? "รอตรวจคุณภาพก่อนขาย" : reason(w))).join(" · ") : `ขายได้รวม ${num(i.available)} ${esc(i.unit)}`}${i.lot_no ? ` · ล็อต ${esc(i.lot_no)}` : ""}${i.price === "proposed" ? " · ราคาใหม่รอเจ้าของร้านอนุมัติ" : i.price === "active" ? " · เปลี่ยนราคาแล้ว" : ""}</small></span>${bad ? `<button type="button" class="btn btn-ghost btn-sm" data-open="${i.product_id}">เปิดดู</button>` : `<strong>+${num(i.qty)} ${esc(i.unit)}</strong>`}</div>`;
    main.innerHTML = `<div class="ar"><h2>${ok.length ? "✅ ประกาศแล้ว" : "บันทึกของเข้าแล้ว"}</h2>${ok.length ? `<div class="panel mk-p"><h3>ผู้ซื้อสั่งได้แล้ว ${num(ok.length)} ชนิด</h3>${ok.map((i) => li(i)).join("")}</div>` : ""}${no.length ? `<div class="panel mk-p ar-warn"><h3>ยังไม่ขึ้นขาย ${num(no.length)} ชนิด</h3>${no.map((i) => li(i, true)).join("")}</div>` : ""}<div class="mk-acts"><button type="button" class="btn btn-primary" data-aragain>ประกาศเพิ่ม</button><button type="button" class="btn btn-ghost" data-tab="products">ดูสินค้าทั้งหมด</button></div></div>`;
  }

  // ---------------------------------------------------------------- ข้อผิดพลาด
  const LINE = { qty: "จำนวน", declared_qty: "จำนวน", unit_price: "ราคา", gross_kg: "น้ำหนักรวมกล่อง", net_kg: "น้ำหนักเนื้อ ต้องไม่มากกว่าน้ำหนักรวมกล่อง", grown_country: "ประเทศ", grown_city: "เมือง", size_no: "ขนาดหรือเบอร์", cond_note: "คำอธิบายสภาพ", expires_on: "วันหมดอายุ", lot_no: "เลขล็อต", min_qty: "จำนวนที่ใส่น้อยกว่าขั้นต่ำที่ผู้ซื้อต้องซื้อ", product_id: "สินค้า" }; const FIELD = { container_no: "กรอกเลขตู้หรือทะเบียนรถ", origin: "กรอกว่าของมาจากไหน", eta: "เลือกเวลาที่ตู้ถึงใหม่ ต้องยังไม่ผ่านไป", open_at: "เวลาเปิดตู้ขายต้องไม่ก่อนเวลาที่ตู้ถึง", title: "ชื่อที่ผู้ซื้อเห็นต้องยาวอย่างน้อย 3 ตัวอักษร", temp_max_c: "ใส่อุณหภูมิทั้งต่ำสุดและสูงสุด", return_due: "ตรวจวันที่ต้องคืนตู้", sell_hours: "ชั่วโมงขายต้องอยู่ระหว่าง 1–240" };
  function say(e, sent) {
    const b = e.body || {}; const m = /^lines\.(\d+)\.(\w+)$/.exec(b.field || ""); if (m) { const p = sent[Number(m[1]) - 1]; if (b.reason === "tiers") return `${p.name}: ราคานี้ทำให้ราคาขั้นซื้อเยอะติดลบ แก้ขั้นราคาที่หน้าสินค้าก่อน`; return m[2] === "min_qty" ? `${p.name}: ${LINE.min_qty}` : `${p.name}: ตรวจ${LINE[m[2]] || "ข้อมูล"}`; }
    if (b.error === "tail_blocked") return `ยังประกาศไม่ได้: ${b.problems.map((p) => `${p.name} ${p.why.map(reason).join(", ")}`).join(" · ")}`; if (b.error === "lot_exists") return "เลขตู้นี้เคยประกาศสินค้าชนิดนี้แล้ว ตรวจเลขตู้"; if (b.error === "tail_limit") return "มีตู้ที่ยังไม่ปิดครบ 50 ตู้แล้ว";
    if (/^place\./.test(b.field || "")) return "ข้อมูลจุดจอดตู้ไม่ครบ เปิดส่วนเปลี่ยนจุดจอดแล้วตรวจอีกครั้ง"; if (FIELD[b.field]) return FIELD[b.field]; if (b.error === "staff_permission_denied") return "บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้"; return "ประกาศไม่สำเร็จ ลองใหม่อีกครั้ง ข้อมูลที่กรอกยังอยู่";
  }
  const stop = (m, p, k) => { msg = m; bar(); const el = p && main.querySelector(`[data-ar="${p.product_id}"] [data-k="${k}"]`); if (el) { el.scrollIntoView({ block: "center" }); el.focus({ preventScroll: true }); } };
  async function save() {
    if (busy) return; readTail(); msg = ""; const list = picked(); if (!list.length) return; if (q && list.some((p) => !shown().includes(p))) { q = ""; draw(); }
    for (const p of list) { const l = L[p.product_id]; if (mode === "here" && p.track_expiry && !l.exp) { stop(`${p.name}: ใส่วันหมดอายุ`, p, "exp"); return; } if (mode === "tail" && !(Number(l.price) > 0)) { stop(`${p.name}: ใส่ราคา`, p, "price"); return; } if (l.price !== "" && !(Number(l.price) > 0)) { stop(`${p.name}: ตรวจราคา`, p, "price"); return; } }
    const jump = canPrice() ? list.filter((p) => p.price && Number(L[p.product_id].price) > 0 && Math.abs(Number(L[p.product_id].price) / p.price.tiers[0].unit_price - 1) > 0.3) : [];
    if (jump.length && !window.confirm(`ราคาต่างจากเดิมมาก ใช่หรือไม่\n${jump.map((p) => `${p.name} ${baht(p.price.tiers[0].unit_price)} → ${baht(L[p.product_id].price)} บาท`).join("\n")}`)) return; // eslint-disable-line no-alert
    if (mode === "tail" && !T.origin) { stop(FIELD.origin); $("arOrigin").focus(); return; } if (mode === "tail" && T.container_no.length < 2) { stop(FIELD.container_no); $("arNo").focus(); return; }
    busy = true; bar();
    try {
      if (mode === "here") {
        const r = await api("POST", "/arrivals", { branch_id: branch, origin: T.origin || undefined, request_id: key, lines: list.map((p) => { const l = L[p.product_id]; return { product_id: p.product_id, qty: l.qty, unit_price: canPrice() && l.price !== "" && (!p.price || Number(l.price) !== p.price.tiers[0].unit_price) ? l.price : undefined, expires_on: l.exp || undefined, ...factsOf(p) }; }) });
        done = r; L = {}; key = rid(); T.origin = ""; busy = false; drawDone(); window.scrollTo(0, 0); x.refresh().catch(() => {});
      } else {
        const r = await api("POST", "/tails", { publish: true, branch_id: branch, title: T.title || autoTitle(), container_no: T.container_no, seal_no: T.seal_no, origin: T.origin, eta: `${T.day}T${T.hour || "06:00"}`, open_at: T.open ? `${new Date(+at(T.day) + Number(T.openday) * 864e5).toISOString().slice(0, 10)}T${T.open}` : "", place: T.place, temp_min_c: T.lo, temp_max_c: T.hi, sell_hours: T.hours, note: T.note, return_needed: T.ret, return_place: T.ret_place, return_due: T.ret_due, lines: list.map((p) => ({ product_id: p.product_id, declared_qty: L[p.product_id].qty, unit_price: L[p.product_id].price, min_qty: Math.min(p.min_qty || 1, Number(L[p.product_id].qty)), ...factsOf(p) })), nego: T.nego });
        busy = false; L = {}; T = null; mode = "here"; toast("ประกาศแล้ว ผู้ซื้อจองได้ทันที"); window.location.hash = `#tail=${r.tail_id}`;
      }
    } catch (e) { busy = false; msg = say(e, list); bar(); }
  }

  // ---------------------------------------------------------------- การกด
  main.addEventListener("input", (e) => {
    if (!x.active("arrive")) return; if (msg) { msg = ""; bar(); } if (e.target.id === "arQ") { q = e.target.value; $("arRows").innerHTML = rows(); return; } const r = e.target.closest("[data-ar]"); if (!r || !e.target.dataset.k) return;
    const p = data.products.find((z) => z.product_id === r.dataset.ar); const l = line(p); const k = e.target.dataset.k; l[k] = ["exp", "size_no", "grown_country", "grown_city", "cond_note"].includes(k) ? e.target.value : e.target.value.replace(/[,\s]/g, ""); const on = Number(l.qty) > 0; r.classList.toggle("on", on); const ex = r.querySelector(".ar-exp"); if (ex) ex.hidden = !on; const mo = r.querySelector(".ar-more"); if (mo) { mo.hidden = !on; r.querySelector("[data-kg]").innerHTML = kgNote(p); } r.querySelector("[data-note]").innerHTML = tierNote(p); msg = ""; bar();
  });
  main.addEventListener("change", (e) => { if (x.active("arrive") && e.target.id === "arBranch") { branch = e.target.value; L = {}; T = null; q = ""; x.run(null, page); } });
  main.addEventListener("click", (e) => {
    if (!x.active("arrive")) return; const t = e.target.closest("button"); if (!t) return; const d = t.dataset;
    if (d.argr) { const l = L[d.p]; l.grade = l.grade === d.argr ? "" : d.argr; t.parentNode.querySelectorAll("[data-argr]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.argr === l.grade))); return; }
    if (d.armode) { readTail(); mode = d.armode; msg = ""; draw(); } else if (d.arday) { readTail(); T.day = d.arday; draw(); } else if (d.arfrom) { $("arOrigin").value = d.arfrom; T.origin = d.arfrom; }
    else if (d.arcam) { const p = data.products.find((z) => z.product_id === d.arcam); const say = (m, bad) => { const el = main.querySelector(`[data-ar="${d.arcam}"] [data-camsay]`); if (el) { el.textContent = m; el.className = bad ? "bad" : ""; } else if (m) toast(m, bad); }; window.AgroLinkMarketMedia.pick({ base: x.base, token: x.token, product: d.arcam, clips: data.clips_ok, say, added: (m) => { if (m.kind === "photo") { p.photos += 1; if (!p.photo_url) p.photo_url = m.url; } else p.clips += 1; const r = main.querySelector(`[data-ar="${d.arcam}"]`); if (r) { r.outerHTML = row(p); } } }); }
    else if (d.armap !== undefined) { const m = window.AgroLinkOrderDelivery.pinMap($("arMap"), $("arPl")); m.open(); t.disabled = true; } else if (d.arsave !== undefined) save(); else if (d.aragain !== undefined) { done = null; x.run(null, page); window.scrollTo(0, 0); }
  });
  return { page, reset: () => { done = null; msg = ""; if (T) readTail(); } };
};
