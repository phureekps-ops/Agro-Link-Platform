// ส่งเข้าคิวรถ (backend lib/queueShip.js): เลือกคิวในตะกร้า ใบราคา และหน้าคำสั่งซื้อของผู้ซื้อกับร้าน — ใช้ที่ market.html, inputsupplier/market.html และ admin
window.AgroLinkQueueShip = (function queueShip() {
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); const num = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 1 }); const baht = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const map = (q) => (q.lat ? ` <a href="https://www.google.com/maps?q=${q.lat},${q.lng}" target="_blank" rel="noopener">แผนที่</a>` : ""); const tel = (p) => (p ? `<a href="tel:${esc(p)}">${esc(p)}</a>` : "");
  const KIND = { foam: "กล่องโฟม", carton: "กล่องกระดาษ", crate: "ลัง", bag: "ถุงหรือกระสอบ" }; const boxText = (b) => (b.n ? `${num(b.n)} กล่อง รวม ${num(b.kg)} กก.` : "");
  const arrive = (q) => `ถึงภายใน ${num(q.hours)} ชั่วโมงหลังเวลาปิดรับ`; const how = (q) => (q.deliver === "point" ? `ผู้รับไปรับที่ ${esc(q.point_note)}` : "ส่งถึงที่อยู่ผู้รับ");
  /** ข้อความผิดพลาดที่ใช้ร่วมกัน · ไม่รู้จัก = null */
  function errText(b) {
    return { queue_ship: "คำสั่งซื้อนี้ส่งเข้าคิวรถ ใช้ปุ่มส่งเข้าคิวที่หน้าคำสั่งซื้อ", queue_off: "ร้านนี้ไม่รับวิธีส่งนี้แล้ว เลือกวิธีรับของใหม่", queue_pay_closed: b.pay === "buyer" ? "ร้านนี้ให้รวมค่าส่งในบิลเท่านั้น" : "ร้านนี้ให้คุณจ่ายค่าส่งกับคิวเองเท่านั้น", queue_not_available: `คิวนี้ไม่รับส่ง${b.province || "จังหวัดนี้"}แล้ว เลือกคิวอื่น`, queue_closed: `${b.queue || "คิวนี้"}หยุดรับฝากของแล้ว ให้ฝ่ายที่จ่ายค่าส่งเลือกคิวใหม่`, queue_locked: "ตอนนี้เปลี่ยนคิวไม่ได้ ของออกจากร้านแล้วหรือคำสั่งซื้อปิดแล้ว", queue_shop_only: "ส่งเข้าคิวรถใช้ได้กับสินค้าหน้าร้าน ยังใช้กับตู้คอนเทนเนอร์และรอบส่งประจำไม่ได้", queue_ship_not_ready: "ยังไม่เปิดใช้การส่งเข้าคิวรถ",
      pack_missing: `ร้านยังไม่บอกจำนวนต่อกล่องของ ${(b.names || []).join(", ")}` }[b.error] || (b.error === "invalid_input" ? { queue_phone: "ตรวจเบอร์โทรของคิวรถ", queue_name: "ใส่ชื่อคิวรถอย่างน้อย 3 ตัวอักษร", queue_id: "เลือกคิวรถก่อน", boxes: "ตรวจจำนวนกล่อง", units_per_box: "ตรวจจำนวนต่อกล่อง", box_kg: "ตรวจน้ำหนักต่อกล่อง", cold_hours: "ตรวจจำนวนชั่วโมงที่เก็บความเย็นได้", free_boxes: "ตรวจจำนวนกล่องที่ส่งฟรี", radius_km: "ตรวจระยะทางถึงคิว", pay: "เลือกอย่างน้อยหนึ่งแบบว่าใครจ่ายค่าส่ง" }[b.field] || null : null);
  }
  const key = (q) => `${q.queue_id}|${q.deliver}`;
  /** รายการคิวให้เลือก · d = คำตอบจาก queue-options · sel = { q, other } */
  function list(d, sel, name, freeText) {
    const fee = (q) => (d.free ? `ร้านออกให้<small>ปกติ ${baht(q.freight)} บาท</small>` : `${baht(q.freight)} บาท`);
    return `${d.queues.map((q) => `<label class="qs-opt"><input type="radio" name="${name}" value="${key(q)}"${sel.q === key(q) ? " checked" : ""}><span><b>${esc(q.name)}</b>${q.cold ? " ❄️ รถเย็น" : ""}${d.prefer === q.queue_id ? ' <span class="qs-mine">คิวประจำของคุณ</span>' : ""}<small>${how(q)} · ${arrive(q)}<br>ร้านต้องนำของไปถึงคิวก่อน ${esc(q.cutoff)} น.${q.min_used ? ` · ค่าส่งขั้นต่ำ ${baht(q.freight)} บาท` : ""}</small>${q.warn_cold ? '<span class="qs-warn">รถไม่เย็น และกล่องเก็บความเย็นได้สั้นกว่าเวลาเดินทาง</span>' : ""}</span><span class="fee">${fee(q)}</span></label>${name.startsWith("qs_") && d.can_prefer && sel.q === key(q) && d.prefer !== q.queue_id ? `<button type="button" class="btn btn-ghost btn-sm qs-keep" data-qkeep="${q.queue_id}">ใช้คิวนี้เป็นคิวประจำ</button>` : ""}`).join("")}
      ${d.other_queue ? `<label class="qs-opt"><input type="radio" name="${name}" value="other"${sel.q === "other" ? " checked" : ""}><span><b>คิวอื่นที่ฉันใช้ประจำ</b><small>${freeText || "บอกชื่อและเบอร์ ร้านจะนำของไปส่งให้"}</small></span><span class="fee"></span></label>${sel.q === "other" ? `<div class="form-grid" style="margin:4px 0 8px;"><div class="field"><label>ชื่อคิวรถ<input data-qo="name" maxlength="120" value="${esc((sel.other || {}).name || "")}" placeholder="เช่น คิวมหาชัย สายอีสาน"></label></div><div class="field"><label>เบอร์โทรของคิว<input data-qo="phone" inputmode="tel" maxlength="15" value="${esc((sel.other || {}).phone || "")}"></label></div><div class="field full"><label>จุดจอดหรือที่อยู่ (ไม่บังคับ)<input data-qo="address" maxlength="200" value="${esc((sel.other || {}).address || "")}"></label></div></div>` : ""}` : ""}`;
  }
  const chosen = (sel) => { if (!sel || !sel.q) return null; if (sel.q === "other") return { other: sel.other || {} }; const [queue_id, deliver] = sel.q.split("|"); return { queue_id, deliver }; };
  const none = (d) => (d.queues.length ? "" : `<div class="mk-sub" style="margin-bottom:8px;">${d.missing.length ? `ร้านยังไม่บอกจำนวนต่อกล่องของ ${d.missing.map(esc).join(", ")} จึงคิดค่าส่งไม่ได้` : `ยังไม่มีคิวในระบบที่รับของชุดนี้ไป${esc(d.province || "")}`}${d.other_queue ? " ระบุคิวที่คุณใช้ประจำแทนได้" : ""}</div>`);

  // ---------------------------------------------------------------- ตะกร้าของผู้ซื้อ
  /** opt = { api, redraw } */
  function cart(opt) {
    const sel = {}; const data = {}; const asked = {}; const of = (b) => { sel[b] = sel[b] || { q: "", pay: "" }; return sel[b]; };
    /** ขอราคาคิวเมื่อของหรือจังหวัดเปลี่ยน */
    async function load(b, lines, province) {
      const k = JSON.stringify([lines, province]); if (asked[b] === k) return; asked[b] = k; try { const d = await opt.api("POST", "/queue-options", { branch_id: b, province, lines }); if (asked[b] !== k) return; data[b] = d; const s = of(b); if (s.q !== "other" && !d.queues.some((q) => key(q) === s.q)) s.q = (d.queues.length === 1 || d.prefer === (d.queues[0] || {}).queue_id) && d.queues[0] && !d.queues[0].warn_cold ? key(d.queues[0]) : ""; if (!(s.pay === "buyer" ? d.buyer_pays : s.pay === "shop" && d.in_bill)) s.pay = d.buyer_pays ? "buyer" : "shop"; } catch (e) { if (asked[b] !== k) return; data[b] = { failed: true }; } opt.redraw();
    }
    function html(b, province) {
      const d = data[b]; const s = of(b); if (!province) return '<div class="qs"><h4>เลือกคิวรถ</h4><div class="mk-sub">เลือกจังหวัดปลายทางด้านล่างก่อน แล้วค่าส่งของแต่ละคิวจะแสดงที่นี่</div></div>'; if (!d || (d.province && d.province !== province)) return '<div class="qs"><div class="loading-line">กำลังดูค่าส่งของแต่ละคิว…</div></div>'; if (d.failed) return '<div class="qs">ดูค่าส่งไม่สำเร็จ ลองเลือกจังหวัดอีกครั้ง</div>';
      const free = d.free && s.q !== "other"; return `<div class="qs" data-qs="${b}"><h4>คิวรถที่ส่งไป${esc(province)}</h4>${d.n ? `<div class="mk-sub" style="margin-bottom:8px;">${boxText(d)}${d.boxes.some((x) => x.ice) ? " แพ็กน้ำแข็ง" : ""}${d.free_boxes && !d.free ? ` · ครบ ${num(d.free_boxes)} กล่อง ร้านออกค่าส่งให้` : ""}</div>` : ""}${none(d)}${list(d, s, `qs_${b}`)}
        ${free ? `<div><b>ครบ ${num(d.free_boxes)} กล่อง ร้านออกค่าส่งให้</b></div>` : s.q ? `<h4 style="margin-top:12px;">ใครจ่ายค่าส่ง</h4><div class="mk-check" role="radiogroup" aria-label="ใครจ่ายค่าส่ง">${[["buyer", "ฉันจ่ายให้คิวรถเอง", d.buyer_pays], ["shop", "รวมในบิลร้าน", d.in_bill]].filter((x) => x[2]).map(([k, t]) => `<label><input type="radio" name="qp_${b}" value="${k}"${s.pay === k ? " checked" : ""}>${t}</label>`).join("")}</div><div class="mk-sub" style="margin-top:4px;">${s.pay === "buyer" ? "บิลร้านมีแต่ค่าสินค้า จ่ายค่าส่งให้คิวโดยตรง" : s.q === "other" ? "ร้านแจ้งค่าส่งหลังสั่ง คุณยืนยันก่อนจึงเริ่มส่ง" : "จ่ายร้านครั้งเดียว ร้านจ่ายค่าส่งให้คิว"}</div>` : ""}</div>`;
    }
    /** เลือกคิวประจำ: ครั้งต่อไปคิวนี้ขึ้นก่อน คิวอื่นยังเลือกได้ */
    document.addEventListener("click", async (e) => { const b = e.target.closest("[data-qs] [data-qkeep]"); if (!b) return; const id = b.dataset.qkeep; b.disabled = true; try { await opt.api("PUT", "/preferred-queue", { queue_id: id }); Object.values(data).forEach((d) => { d.prefer = id; }); opt.redraw(); } catch (_) { b.disabled = false; b.textContent = "บันทึกไม่สำเร็จ ลองใหม่"; } });
    /** true = จัดการเหตุการณ์นี้แล้ว */
    function change(t) { const box = t.closest("[data-qs]"); if (!box) return false; const s = of(box.dataset.qs); if (t.name === `qs_${box.dataset.qs}`) { s.q = t.value; opt.redraw(); } else if (t.name === `qp_${box.dataset.qs}`) { s.pay = t.value; opt.redraw(); } else if (t.dataset.qo) { s.other = { ...(s.other || {}), [t.dataset.qo]: t.value }; } return true; }
    const input = (t) => { const box = t.closest("[data-qs]"); if (!box || !t.dataset.qo) return; const s = of(box.dataset.qs); s.other = { ...(s.other || {}), [t.dataset.qo]: t.value }; };
    const body = (b) => { const s = of(b); const c = chosen(s); return c ? { ...c, pay: s.pay || "buyer" } : null; };
    /** เลือกคิวไว้ให้จากหน้าอื่น (ช่วยหาของ) */
    const set = (b, q, pay) => { const s = of(b); s.q = key(q); s.pay = pay === "shop" ? "shop" : "buyer"; };
    return { load, html, change, input, body, set };
  }
  /** ค่าส่งในใบราคา */
  const quote = (g) => { const x = g.ship; return `<div><span>ค่าส่ง ${esc(x.name)}${x.n ? ` ${boxText(x)}` : ""} <span class="mk-sub">${x.pay === "buyer" ? "คุณจ่ายให้คิวเอง" : x.pay === "free" ? "ร้านออกให้" : x.freight === null ? "ร้านแจ้งหลังสั่ง" : "รวมในบิลร้าน"}</span></span><span style="white-space:nowrap;">${x.freight === null ? "ถามคิว" : x.pay === "free" ? "ฟรี" : `${baht(x.freight)}${x.pay === "buyer" ? " *" : ""}`}</span></div>${x.total ? `<div class="t"><span>รวมที่จ่ายร้าน</span><span>${baht(g.goods + x.total)} บาท</span></div>` : ""}<div class="mk-sub" style="display:block;">${x.queue_id ? `${how(x)} · ${arrive(x)}${x.pay === "buyer" ? `<br>* จ่ายให้คิวโดยตรง ไม่รวมในยอดที่จ่ายร้าน${x.pay_how ? ` · ${esc(x.pay_how)}` : ""}` : ""}` : `ร้านนำไปส่งที่${esc(x.name)} ${esc(x.phone)}`}</div>`; };

  // ---------------------------------------------------------------- หน้าคำสั่งซื้อ
  const STEP = [["sent", "ร้านไปส่งที่คิว"], ["received", "คิวรับของแล้ว"], ["loaded", "ขึ้นรถแล้ว"], ["arrived", "ถึงผู้รับ"]];
  /** x = { side, may, opt, btn, fld, val, post, order, form, draw } จาก js/market-order.js */
  function attach(x) {
    const { side, btn, fld, val } = x; const q = () => (x.order().queue_ship || {}).ship || null; const sel = { q: "", other: {} };
    const pays = (s) => (s.pay === "buyer" ? "ผู้ซื้อจ่ายให้คิว" : s.pay === "free" ? "ร้านออกค่าส่งให้" : "รวมในบิลร้าน ร้านจ่ายให้คิว");
    function drop(d) {
      const at = STEP.findIndex(([k]) => k === d.status); const bad = ["refused", "returned"].includes(d.status); const got = d.boxes_got && d.boxes_got !== d.boxes;
      return `<div class="mo-item"><b>${num(d.boxes)} กล่อง</b> ไปที่ ${esc(d.queue_name)}${bad ? `<div class="qs-warn">${d.status === "refused" ? "คิวไม่รับ" : "คิวส่งไม่ได้"} — ${esc(d.reason)}</div>` : d.queue_id ? `<div class="qs-steps">${STEP.map(([, t], i) => `<span${i <= at ? ' class="on"' : ""}>${t}</span>`).join("")}</div>` : ""}${got ? `<div class="qs-warn">คิวนับได้ ${num(d.boxes_got)} กล่อง</div>` : ""}${d.plate ? `<div>รถ ${esc(d.plate)} ${tel(d.driver_phone)}</div>` : ""}${d.freight !== null && !bad ? `<div class="mk-sub">ค่าส่ง ${baht(d.freight)} บาท ${d.payer === "buyer" ? "ผู้ซื้อจ่ายให้คิว" : "ร้านจ่ายให้คิว"}${d.freight_got_at ? ` · คิวได้รับแล้ว ${baht(d.freight_got)} บาท` : ""}</div>` : ""}</div>`;
    }
    /** การ์ดส่งเข้าคิวรถ */
    function panel() {
      const o = x.order(); const z = o.queue_ship; if (!z || ["rejected", "expired", "cancelled"].includes(o.status)) return ""; const s = z.ship; const change = z.can_change && x.may("confirm") ? `<div class="mk-acts" style="margin-top:10px;">${btn("open:queue", s ? "เปลี่ยนคิวรถ" : "ให้ร้านไปส่งที่คิวรถ")}</div>` : "";
      if (!s) return side === "buyer" ? `<div class="panel mk-p"><h3>ให้ร้านไปส่งที่คิวรถได้</h3><div class="mk-sub">เลือกคิวที่ส่งถึง${esc(o.deliver_to.province)} แล้วจ่ายค่าส่งให้คิวโดยตรง</div>${change}</div>` : ""; const wait = z.next && ["placed", "priced", "confirmed"].includes(o.status);
      return `<div class="panel mk-p"><h3>ส่งเข้าคิวรถ</h3><b style="font-size:17px;">${esc(s.name)}</b>${s.cold ? " ❄️ รถเย็น" : ""}<div>${esc(s.address || s.hub_name || "")}${map(s)}</div><div>${tel(s.phone)}${s.cutoff ? ` · รับของ${s.drop_from ? ` ${esc(s.drop_from)}–` : "ถึง "}${esc(s.cutoff)} น.` : ""}</div>${s.open === false && wait ? '<div class="qs-warn">คิวนี้หยุดรับฝากของแล้ว ต้องเลือกคิวใหม่</div>' : ""}
        <div style="margin-top:8px;">${s.queue_id ? `${how(s)} · ${arrive(s)}` : "คิวที่ผู้ซื้อระบุเอง"}</div>${s.warn_cold ? '<div class="qs-warn">รถไม่เย็น และกล่องเก็บความเย็นได้สั้นกว่าเวลาเดินทาง</div>' : ""}<div class="mo-sum" style="margin-top:8px;"><div><span>${boxText(s) || "จำนวนกล่องตามที่ร้านแพ็ก"}</span><span>${s.freight === null ? "ถามค่าส่งกับคิว" : `${baht(s.freight)} บาท`}</span></div><div><span>${pays(s)}</span><span></span></div></div>${s.pay === "buyer" && s.pay_how && side === "buyer" ? `<div class="mk-sub">วิธีจ่าย: ${esc(s.pay_how)}</div>` : ""}
        ${side === "seller" && o.status === "confirmed" && z.next ? `<div class="qs-label">เขียนบนทุกกล่อง<strong>${esc(o.sale_no)}</strong>ถึง ${esc(o.deliver_to.contact_name)} ${esc(o.deliver_to.contact_phone)}<br>${esc(s.province)}${s.deliver === "point" ? ` รับที่ ${esc(s.point_note)}` : ""}${z.next.n ? `<br>กล่องที่ __ จาก ${num(z.next.n)}` : ""}</div>` : ""}${z.drops.map(drop).join("")}${change}</div>`;
    }
    const FORMS = {
      send: () => { const s = q(); const n = x.order().queue_ship.next; return x.wrap(`<p style="margin:0 0 8px;font-weight:400;">นำของทั้งหมดที่เหลือไปส่งที่ <b>${esc(s.name)}</b>${s.cutoff ? ` ก่อน ${esc(s.cutoff)} น.` : ""}${s.pay !== "buyer" && s.freight !== null ? ` และจ่ายค่าส่ง ${baht(s.freight)} บาทให้คิว` : ""}</p><div class="form-grid">${fld("จำนวนกล่อง", `<input id="moBox" inputmode="numeric" value="${(n && n.n) || ""}">`, "นับกล่องจริงที่นำไปส่ง คิวจะนับซ้ำ")}${fld("หมายเหตุถึงผู้ซื้อ (ไม่บังคับ)", '<input id="moNote" maxlength="300">')}${fld("รูปกล่องก่อนส่ง (ไม่บังคับ)", '<input type="file" id="moFile" accept="image/*,application/pdf">')}</div>`, "qsend!", "ส่งเข้าคิวแล้ว"); },
      queue: () => { const d = x.form().queues; if (!d) return '<div class="mo-form"><div class="loading-line">กำลังดูค่าส่งของแต่ละคิว…</div></div>'; const s = q(); return x.wrap(`<div data-qform>${boxText(d) ? `<div class="mk-sub" style="margin-bottom:8px;">${boxText(d)} ไป${esc(d.province)}</div>` : ""}${none(d)}${list(d, sel, "moQ")}<div class="mk-sub">${side === "buyer" ? "คุณจ่ายค่าส่งให้คิวโดยตรง" : `ร้านจ่ายค่าส่งให้คิว ยอดที่ผู้ซื้อจ่ายไม่เปลี่ยน${s ? "" : ""}`}</div></div>`, "queue!", "ใช้คิวนี้"); },
    };
    async function opened(k) { if (k !== "queue") return; sel.q = ""; sel.other = {}; const f = x.form(); try { const d = await x.opt.api("GET", `/${x.order().sale_id}/queue-options`); if (x.form() !== f) return; f.queues = d; x.draw(); } catch (e) { x.opt.toast(errText((e && e.body) || {}) || "โหลดคิวรถไม่สำเร็จ", true); x.close(); } }
    /** true = จัดการปุ่มนี้แล้ว */
    function click(a, req) {
      if (a === "qsend!") { x.post("/send", { boxes: val("moBox") || undefined, note: val("moNote"), request_id: req, file_ids: x.picked }, "บันทึกแล้ว ผู้ซื้อและคิวรถเห็นแล้ว"); return true; }
      if (a === "queue!") { const c = chosen(sel); if (!c) { x.opt.toast("เลือกคิวรถก่อน", true); return true; } x.post("/queue", c, "เปลี่ยนคิวแล้ว"); return true; } return false;
    }
    x.box.addEventListener("change", (e) => { const t = e.target; if (!t.closest("[data-qform]")) return; if (t.name === "moQ") { sel.q = t.value; x.draw(); } else if (t.dataset.qo) sel.other = { ...sel.other, [t.dataset.qo]: t.value }; });
    x.box.addEventListener("input", (e) => { const t = e.target; if (t.dataset && t.dataset.qo && t.closest("[data-qform]")) sel.other = { ...sel.other, [t.dataset.qo]: t.value }; });
    return { on: () => Boolean(q()), panel, FORMS, opened, click, ship: q };
  }
  /** ค่าส่งที่ผู้ซื้อจ่ายคิวเองของทั้งใบราคา */
  const aside = (groups) => { const l = groups.filter((g) => g.ship && g.ship.via === "queue" && g.ship.pay === "buyer"); const n = l.reduce((a, g) => a + Number(g.ship.freight || 0), 0); return !l.length ? "" : `<div class="mk-sub" style="margin-top:8px;">${n ? `จ่ายค่าส่งให้คิวรถแยกอีก ${baht(n)} บาท` : ""}${l.some((g) => g.ship.freight === null) ? `${n ? " และ" : ""}ถามค่าส่งกับคิวรถที่คุณระบุ` : ""}</div>`; };
  return { cart, quote, aside, attach, errText, KIND, boxText };
}());
