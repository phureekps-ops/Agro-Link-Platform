// งานขนส่งหลายจุดรับ-ส่ง (ระบบขนส่งรวม ช่วง 6 · backend/src/lib/multiStop.js)
//   AgroLinkMultiStop.summary(multi)                 รายการจุดและล็อต (ก่อนรับงาน/ในการ์ดงาน)
//   AgroLinkMultiStop.requester(j, trackPage)        การ์ดของผู้เรียกรถ: สถานะรายจุด ลิงก์ผู้รับรายจุด จุดที่ส่งไม่ได้
//   AgroLinkMultiStop.plan(pv)                       ผลตรวจแผน: ลำดับ เวลาถึง ยอดคงเหลือ เงื่อนไข ราคา
//   AgroLinkMultiStop.form(el, { api, options, toast, onDone })   แบบฟอร์มเรียกรถหลายจุด
//   AgroLinkMultiStop.quantities({ stop, title, onSave })          กล่องกรอกยอดจริงรายล็อต
window.AgroLinkMultiStop = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 2) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: d });
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
  const CARGO = { vegetable_fruit: "ผักและผลไม้", seafood: "อาหารทะเล", chicken: "ไก่สด/ชิ้นส่วนไก่", pork: "เนื้อหมู", frozen: "อาหารแช่แข็ง", rice_produce: "ข้าวสาร/สินค้าเกษตร", fertilizer_input: "ปุ๋ย/วัสดุการเกษตร", drinking_water: "น้ำดื่ม", ice: "น้ำแข็ง", building: "วัสดุก่อสร้าง", other: "อื่น ๆ" };
  const ST = { pending: ["รอถึง", "status-pending"], arrived: ["ถึงจุดแล้ว", "status-active"], loaded: ["รับสินค้าแล้ว", "status-approved"], delivered: ["ส่งแล้ว", "status-approved"], failed: ["ส่งไม่ได้", "status-declined"], returned: ["ตีกลับ", "status-declined"] };
  const ERR = { lot_balance: "ยอดล็อตไม่ตรงกับยอดที่ส่ง", stop_without_lot: "มีจุดที่ยังไม่ระบุสินค้า", unknown_lot: "ไม่พบล็อตนี้", duplicate_lot_no: "เลขล็อตซ้ำกัน", too_many_stops: "จำนวนจุดเกินที่กำหนด", hub_not_found: "ไม่พบศูนย์นี้", hub_not_active: "ศูนย์นี้ปิดรับสินค้าอยู่", plan_conflict: "ขนรวมคันเดียวไม่ได้",
    no_pricing_rule: "ยังไม่มีราคาของรถประเภทนี้ในระยะทางนี้", payer_must_be_requester: "งานหลายจุดส่ง ผู้เรียกรถต้องเป็นผู้จ่ายค่าขนส่ง", over_lot_quantity: "จำนวนเกินยอดของล็อต", lot_quantity_mismatch: "ยอดรวมยังไม่เท่ากับแผน — ใส่ส่วนที่เหลือเป็น เสียหาย ปฏิเสธรับ หรือขาด", over_on_board: "จำนวนมากกว่าสินค้าที่อยู่บนรถ", depart_first: "กดออกเดินทางก่อน", stops_remaining: "ยังมีจุดที่ยังไม่จบ", invalid_transition: "สถานะเปลี่ยนไปแล้ว — โหลดหน้าใหม่",
    delivery_proof_required: "ต้องมีรูปหรือลายเซ็นของจุดนี้ก่อน (คนขับบันทึกจากมือถือ)", job_taken: "มีงานที่ผู้ขนส่งรับไปแล้ว", already_multi_stop: "งานหลายจุดอยู่แล้ว รวมซ้ำไม่ได้", pickup_date_differs: "วันรับสินค้าไม่ตรงกัน", single_pickup_only: "เปรียบเทียบได้เฉพาะงานที่มีจุดรับจุดเดียว", not_merged: "งานนี้ไม่ได้มาจากการรวม", job_not_open: "มีผู้ขนส่งรับงานแล้ว", pickup_date_passed: "เลยวันรับสินค้าของงานเดิมแล้ว", note_required: "กรอกเหตุผลอย่างน้อย 3 ตัวอักษร", job_not_active: "งานยังไม่ออกเดินทางหรือจบแล้ว", nothing_loaded: "ต้องขึ้นสินค้าอย่างน้อย 1 รายการ" };
  const PART = { lat: "พิกัด", address: "ที่อยู่", province: "จังหวัด", contact_name: "ผู้ติดต่อ", contact_phone: "เบอร์โทร", product: "ชื่อสินค้า", quantity: "จำนวน", unit: "หน่วย", weight_tons: "น้ำหนัก", temp_min_c: "อุณหภูมิ", due_to: "เวลารับของ", lot_no: "เลขล็อต" };
  function errText(e) {
    const b = (e && e.body) || {}; const t = ERR[b.error];
    if (b.error === "lot_balance") return b.lots.map((l) => `${l.product}: มี ${num(l.quantity, 3)} ${l.unit} แต่ส่งรวม ${num(l.delivered, 3)}${l.over ? " — เกินล็อต" : ` ยังเหลือ ${num(l.quantity - l.delivered, 3)}`}`).join(" · ");
    if (b.error === "plan_conflict") return `${t}: ${b.checks.map((c) => c.detail).join(" · ")}`;
    const g = window.AgroLinkRig && window.AgroLinkRig.errText(e); const bd = window.AgroLinkBorder && window.AgroLinkBorder.errText(e); if (bd) return bd; const fn = !t && window.AgroLinkFinance && window.AgroLinkFinance.errText(e); if (fn) return fn; if (!t && g) return g;   // ข้ามแดน (ช่วง 8) · หัวลาก หาง ตู้ (ช่วง 7)
    if (b.error === "invalid_input" && b.field) { const m = /^(stops|lots)\[(\d+)\]\.?(.*)$/.exec(b.field); return m ? `${m[1] === "stops" ? "จุดที่" : "ล็อตที่"} ${Number(m[2]) + 1}: กรอก${PART[m[3]] || m[3]}ให้ถูกต้อง` : `ข้อมูลไม่ครบ: ${b.field}`; }
    if (["over_lot_quantity", "lot_quantity_mismatch", "over_on_board"].includes(b.error)) return `${b.product || b.lot_no}: ${t} (แผน ${num(b.planned, 3)} ${b.unit || ""}${b.got !== undefined ? ` กรอก ${num(b.got, 3)}` : ""}${b.on_board !== undefined ? ` บนรถ ${num(b.on_board, 3)}` : ""})`;
    return t || null;
  }
  const badge = (s) => `<span class="badge ${(ST[s] || ["", ""])[1]}">${esc((ST[s] || [s])[0])}</span>`;
  const lotText = (l) => `${esc(l.product)} ${num(l.quantity ?? l.planned, 3)} ${esc(l.unit)}`;
  const real = (l) => (l.good === null || l.good === undefined ? "" : l.good === l.planned ? "" : ` <span style="color:#b42318;">(ดี ${num(l.good, 3)}${l.damaged ? ` เสียหาย ${num(l.damaged, 3)}` : ""}${l.rejected ? ` ไม่รับ ${num(l.rejected, 3)}` : ""}${l.missing ? ` ขาด ${num(l.missing, 3)}` : ""})</span>`);

  function summary(m) {
    if (!m) return "";
    return `<details style="margin:6px 0;" open><summary style="cursor:pointer; font-weight:600;">🗺️ ${m.stops.filter((s) => s.kind === "delivery").length} จุดส่ง · ${m.lots.length} รายการสินค้า</summary>
      ${m.stops.map((s) => `<div class="detail-line">${s.seq}. ${s.kind === "pickup" ? "รับที่" : "ส่งที่"} <strong>${esc(s.province)}</strong>${s.hub ? " (ศูนย์)" : ""}${s.leg_km ? ` · ${num(s.leg_km, 0)} กม.` : ""}${s.due_to ? ` · ภายใน ${esc(dt(s.due_to))}` : ""} — ${s.lots.map(lotText).join(", ")}</div>`).join("")}</details>`;
  }
  /** การ์ดของผู้ขนส่ง (acts = ปุ่มรายจุด) หรือผู้เรียกรถ */
  function stops(m, acts) {
    return m.stops.map((s) => `<div style="border-top:1px solid var(--gray-200, #e5e7eb); padding:8px 0;"><div class="row"><span><strong>${s.seq}. ${s.kind === "pickup" ? "📦 รับ" : "🏁 ส่ง"} ${esc(s.name || s.province)}</strong> <span class="muted">${esc(s.province)}${s.hub_name ? " · ศูนย์รับส่งสินค้า" : ""}</span></span>${badge(s.status)}</div>
      <div class="detail-line">${s.lots.map((l) => lotText(l) + real(l)).join(" · ")}</div>
      <div class="detail-line muted">${s.done_at ? `${esc(dt(s.done_at))}${s.received_by ? ` · ผู้รับ ${esc(s.received_by)}` : ""}` : `ถึงประมาณ ${esc(dt(s.eta_at || s.planned_at))}`}${s.due_to ? ` · ต้องถึงภายใน ${esc(dt(s.due_to))}` : ""} · เหลือบนรถหลังจุดนี้ ${num(s.left_plan, 3)}${s.seal_open || s.seal_close ? ` · ซีลเดิม ${esc(s.seal_open || "–")} ซีลใหม่ ${esc(s.seal_close || "–")}` : ""}${s.confirmed_at ? " · ผู้รับยืนยันแล้ว" : ""}${s.note ? ` · ${esc(s.note)}` : ""}</div>${acts ? acts(s) : ""}</div>`).join("");
  }
  const onBoard = (m) => (m.moving ? `<div class="detail-line">🚛 อยู่บนรถ <strong>${num(m.on_board, 3)} ${esc(m.unit || "หน่วย")}</strong> (${num(m.on_board_tons, 3)} ตัน)${m.lots.length > 1 ? ` — ${m.lots.map((l) => `${esc(l.product)} ${num(l.on_board, 3)}`).join(" · ")}` : ""}</div>` : "");
  function requester(j, trackPage) {
    const m = j.multi; if (!m) return ""; const live = !["cancelled"].includes(j.status);
    return `<details style="margin:8px 0;"${["assigned", "picked_up", "in_transit"].includes(j.status) ? " open" : ""}><summary style="cursor:pointer; font-weight:600;">🗺️ ${m.stops.length} จุด · ${m.lots.length} ล็อต · จบแล้ว ${m.stops.filter((s) => ["loaded", "delivered", "returned"].includes(s.status)).length}</summary>${onBoard(m)}
      ${stops(m, (s) => (!live || s.kind === "pickup" ? "" : `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(new URL(`${trackPage}?t=${encodeURIComponent(s.track_token)}`, window.location.href).href)}">🔗 ลิงก์ของผู้รับจุดนี้</button>
        ${s.status === "failed" && j.status === "in_transit" ? `<button type="button" class="btn btn-approve btn-sm" data-settle="retry" data-j="${j.job_id}" data-s="${s.stop_id}">ให้ส่งใหม่</button><button type="button" class="btn btn-decline btn-sm" data-settle="return" data-j="${j.job_id}" data-s="${s.stop_id}">ตีกลับสินค้า</button>` : ""}</div>`))}</details>`;
  }

  function checks(list) { return list.map((c) => `<div class="detail-line">${c.ok ? "✅" : "❌"} ${esc(c.detail)}</div>`).join(""); }
  function plan(pv, foot = "") {
    const unit = new Set(pv.lots.map((l) => l.unit)).size === 1 ? pv.lots[0].unit : "";
    return `<div class="item-card" style="margin-top:10px;" data-plan>
      <div style="overflow-x:auto; width:0; min-width:100%;"><table style="width:100%; border-collapse:collapse; font-size:14px;"><thead><tr>${["จุด", "สินค้าที่รับ/ลง", "ถึงประมาณ", "เหลือบนรถ"].map((h, i) => `<th style="text-align:${i === 3 ? "right" : "left"}; padding:6px 8px; border-bottom:1px solid #e5e7eb;">${h}</th>`).join("")}</tr></thead>
        <tbody>${pv.stops.map((s) => `<tr><td style="padding:6px 8px;">${s.seq}. ${s.kind === "pickup" ? "รับ" : "ส่ง"} <strong>${esc(s.name || s.province)}</strong><div class="muted" style="font-size:12px;">${esc(s.province)}${s.leg_km ? ` · ${num(s.leg_km, 0)} กม.` : ""}</div></td><td style="padding:6px 8px;">${s.lots.map((x) => { const l = pv.lots.find((y) => y.lot_no === x.lot_no); return `${esc(l.product)} ${num(x.quantity, 3)}`; }).join("<br>")}</td><td style="padding:6px 8px; white-space:nowrap;">${esc(dt(s.planned_at))}</td><td style="padding:6px 8px; text-align:right; white-space:nowrap;"><strong>${num(s.left_total, 3)}</strong> ${esc(unit)}<div class="muted" style="font-size:12px;">${num(s.left_tons, 3)} ตัน</div></td></tr>`).join("")}</tbody></table></div>
      ${checks(pv.checks)}
      <div class="detail-line">ระยะรวม ${num(pv.distance_km)} กม. ${pv.source === "estimate" ? '<span class="badge status-pending">ระยะทางโดยประมาณ</span>' : ""} · ราคาตั้งต้น ${num(pv.quote.base_price)}${pv.quote.distance_charge ? ` + ระยะทาง ${num(pv.quote.distance_charge)}` : ""}${pv.quote.surcharges.map((s) => ` + ${esc(s.name_th)}${s.qty > 1 ? ` ×${num(s.qty)}` : ""} ${num(s.amount)}`).join("")}</div>
      <div class="detail-line" style="font-size:17px; font-weight:700; color:var(--green-900, #14532d);">ค่าขนส่ง ${num(pv.quote.freight_price)} บาท</div>${foot}</div>`;
  }

  // ---------------------------------------------------------------- แบบฟอร์มเรียกรถหลายจุด
  const tomorrow = () => new Date(Date.now() + 7 * 3600e3 + 864e5).toISOString().slice(0, 10);
  function form(el, { api, options, toast, onDone }) {
    const F = { lots: [{ no: "L1" }], stops: [{ kind: "pickup" }, { kind: "delivery" }], seq: 1 }; let hubs = []; let ready = null; const rig = window.AgroLinkRig ? window.AgroLinkRig.fields({ api, onChange: () => stale() }) : null;
    const border = window.AgroLinkBorder ? window.AgroLinkBorder.fields({ api, onChange: () => stale(), onFill: (k, p) => { const x = F.stops[k === "origin" ? 0 : F.stops.length - 1]; Object.assign(x, { hub_id: "", name: p.name, address: x.address || p.name, province: p.province, point: `${p.lat}, ${p.lng}` }); stale(); draw(); } }) : null; const deal = window.AgroLinkFinance ? window.AgroLinkFinance.contractField({ api, onChange: () => stale() }) : null; const say = (e) => toast(errText(e) || (e && e.message) || "ไม่สำเร็จ", true);
    const inp = (s, i, k, label, ph = "", extra = "") => `<div class="field"><label>${label}</label><input data-stop="${i}" data-k="${k}" value="${esc(s[k] || "")}" placeholder="${esc(ph)}" ${extra}></div>`;
    const cell = "padding:4px;"; const small = "min-width:0; width:100%; padding:9px 10px; box-sizing:border-box; border:1px solid #d1d5db; border-radius:8px; background:#fff; font:inherit; font-size:14px;";
    function lotRow(l, i) {
      const td = (k, w, ph, x = "") => `<td style="${cell}"><input style="${small} min-width:${w}px;" data-lot="${i}" data-k="${k}" value="${esc(l[k] || "")}" placeholder="${ph}" aria-label="${ph} ล็อต ${i + 1}" ${x}></td>`;
      return `<tr>${td("product", 130, "ชื่อสินค้า")}<td style="${cell}"><select style="${small} min-width:120px;" data-lot="${i}" data-k="cargo_type" aria-label="ประเภทสินค้า ล็อต ${i + 1}">${Object.entries(CARGO).map(([k, t]) => `<option value="${k}"${k === (l.cargo_type || "vegetable_fruit") ? " selected" : ""}>${t}</option>`).join("")}</select></td>
        ${td("quantity", 80, "จำนวน", 'type="number" min="0" step="any"')}${td("unit", 70, "หน่วย")}${td("weight_tons", 80, "ตัน", 'type="number" min="0" step="any"')}${td("owner_name", 110, "ผู้ซื้อ (ไม่บังคับ)")}${td("temp", 80, "°C เช่น 2-5")}
        <td style="${cell}">${F.lots.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-del-lot="${i}" aria-label="ลบล็อต ${i + 1}">✕</button>` : ""}</td></tr>`;
    }
    function stopCard(s, i) {
      const picks = F.stops.filter((x) => x.kind === "pickup").length; const all = s.kind === "pickup" && picks === 1;
      return `<div class="item-card" style="margin-bottom:10px;"><div class="row"><strong>${s.kind === "pickup" ? "📦 จุดรับ" : "🏁 จุดส่ง"} ${i + 1}</strong><span>${F.stops.length > 2 && i > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-del-stop="${i}">ลบจุดนี้</button>` : ""}</span></div>
        ${hubs.length ? `<div class="field" style="margin:6px 0;"><label>ใช้ศูนย์รับส่งสินค้า (ไม่บังคับ)</label><select data-stop="${i}" data-k="hub_id"><option value="">— ที่อยู่อื่น กรอกเอง —</option>${hubs.map((h) => `<option value="${h.hub_id}"${s.hub_id === h.hub_id ? " selected" : ""}>${esc(h.name)} (${esc(h.province)})${h.cold_storage ? " ❄️" : ""}</option>`).join("")}</select></div>` : ""}
        ${s.hub_id ? "" : `<div class="form-grid">${inp(s, i, "name", "ชื่อสถานที่", "เช่น ตลาดศรีเมืองทอง")}${inp(s, i, "province", "จังหวัด")}<div class="field full"><label>ที่อยู่</label><input data-stop="${i}" data-k="address" value="${esc(s.address || "")}" maxlength="500"></div>${inp(s, i, "point", "พิกัด (ละติจูด, ลองจิจูด)", "17.4138, 102.7870", 'inputmode="text"')}${inp(s, i, "contact_name", s.kind === "pickup" ? "ผู้ติดต่อ" : "ชื่อผู้รับ")}${inp(s, i, "contact_phone", "เบอร์โทร", "", 'inputmode="tel"')}</div>`}
        ${s.kind === "delivery" ? `<div class="field" style="margin-top:6px; max-width:260px;"><label>ต้องถึงภายใน (ไม่บังคับ)</label><input type="datetime-local" data-stop="${i}" data-k="due_to" value="${esc(s.due_to || "")}"></div>` : ""}
        ${all ? '<div class="detail-line muted">รับทุกล็อตที่จุดนี้</div>' : `<div class="form-grid" style="margin-top:6px;">${F.lots.map((l) => `<div class="field"><label data-lbl="${l.no}">${esc(l.product || l.no)} (${esc(l.unit || "หน่วย")})</label><input type="number" min="0" step="any" data-stop="${i}" data-q="${l.no}" value="${esc((s.q || {})[l.no] ?? "")}" placeholder="0"></div>`).join("")}</div>`}</div>`;
    }
    function balance() {
      const box = el.querySelector("[data-balance]"); if (!box) return; const n = (v) => Number(v || 0);
      box.innerHTML = F.lots.filter((l) => l.product).map((l) => { const sent = Math.round(F.stops.filter((s) => s.kind === "delivery").reduce((a, s) => a + n((s.q || {})[l.no]), 0) * 1000) / 1000; const left = Math.round((n(l.quantity) - sent) * 1000) / 1000; const c = left === 0 && sent ? "status-approved" : left < 0 ? "status-declined" : "status-pending"; return `<span class="badge ${c}" style="margin:0 6px 6px 0;">${esc(l.product)}: ส่ง ${num(sent, 3)} / ${num(l.quantity, 3)}${left < 0 ? ` เกิน ${num(-left, 3)}` : left > 0 ? ` เหลือ ${num(left, 3)}` : " ครบ"}</span>`; }).join("");
    }
    function draw() {
      const keep = {}; el.querySelectorAll("[data-m]").forEach((x) => { keep[x.dataset.m] = x.type === "checkbox" ? x.checked : x.value; }); const sur = [...el.querySelectorAll("[data-msur]:checked")].map((x) => x.dataset.msur);
      const priced = options.vehicle_classes.filter((v) => v.priced); const v = (k, d = "") => keep[k] ?? d; const sel = (k, map, d) => Object.entries(map).map(([a, t]) => `<option value="${a}"${a === v(k, d) ? " selected" : ""}>${t}</option>`).join("");
      el.innerHTML = `<div class="panel"><div class="section-title" style="font-size:16px; margin-top:0;">📦 รายการสินค้า (ล็อต)</div>
        <div style="overflow-x:auto; width:0; min-width:100%;"><table style="width:100%; border-collapse:collapse; font-size:14px;"><thead><tr>${["สินค้า", "ประเภท", "จำนวน", "หน่วย", "น้ำหนักรวม (ตัน)", "ผู้ซื้อ", "คุมอุณหภูมิ", ""].map((h) => `<th style="text-align:left; ${cell} font-weight:600;">${h}</th>`).join("")}</tr></thead><tbody>${F.lots.map(lotRow).join("")}</tbody></table></div>
        <button type="button" class="btn btn-ghost btn-sm" data-add-lot style="width:auto; margin-top:6px;">+ เพิ่มล็อต</button>
        <div class="section-title" style="font-size:16px;">📍 จุดรับและจุดส่ง</div>${F.stops.map(stopCard).join("")}
        <div data-balance aria-live="polite"></div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-add-stop="delivery">+ จุดส่ง</button><button type="button" class="btn btn-ghost btn-sm" data-add-stop="pickup">+ จุดรับ</button></div>
        <div class="section-title" style="font-size:16px;">🚚 รถ เวลา และการจ่าย</div>
        <div class="form-grid"><div class="field"><label>ประเภทรถ</label><select data-m="vehicle_class">${priced.map((x) => `<option value="${x.code}"${x.code === v("vehicle_class") ? " selected" : ""}>${esc(x.name_th)}</option>`).join("")}</select></div>
          <div class="field"><label>วันรับสินค้า</label><input type="date" data-m="pickup_date" value="${esc(v("pickup_date", tomorrow()))}"></div><div class="field"><label>ตั้งแต่เวลา</label><input type="time" data-m="pickup_time_from" value="${esc(v("pickup_time_from", "08:00"))}"></div>
          <div class="field"><label>วิธีจ่ายค่าขนส่ง (ผู้เรียกรถจ่าย)</label><select data-m="payment_method">${sel("payment_method", { transfer: "โอนให้ผู้ขนส่ง", cash: "เงินสดให้คนขับ" }, "transfer")}</select></div>
          <div class="field"><label>หาผู้ขนส่ง</label><select data-m="pricing_mode">${sel("pricing_mode", { fixed: "ราคาระบบ — ระบบหารถให้", bidding: "เปิดให้ผู้ขนส่งเสนอราคา" }, "fixed")}</select></div>
          <div class="field full"><label>ค่าบริการเพิ่มเติม</label><div>${options.surcharges.filter((s) => s.code !== "extra_stop").map((s) => `<label style="display:inline-flex; align-items:center; gap:6px; margin:0 14px 6px 0; font-weight:400;"><input type="checkbox" style="width:auto; margin:0;" data-msur="${esc(s.code)}"${sur.includes(s.code) ? " checked" : ""}> ${esc(s.name_th)} (${num(s.amount)})</label>`).join("")}<span class="muted" style="font-size:13px;">จุดที่เกิน 2 จุดคิดค่าจุดส่งเพิ่มให้อัตโนมัติ</span></div></div>
          <div class="field full"><label>ข้อกำหนดเพิ่มเติม (ไม่บังคับ)</label><input data-m="requirements" maxlength="500" value="${esc(v("requirements"))}"></div></div>
        <div data-rigslot></div><div data-borderslot></div><div data-dealslot></div>
        <label style="display:inline-flex; gap:8px; align-items:center; font-weight:400;"><input type="checkbox" style="width:auto; margin:0;" data-m="optimize"${v("optimize", true) ? " checked" : ""}> ให้ระบบเรียงจุดให้ระยะทางสั้นที่สุด</label>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-check>🧮 ตรวจแผนและราคา</button><button type="button" class="btn btn-ghost btn-sm" data-compare>⚖️ เปรียบเทียบวิธีส่ง</button></div>
        <div data-cmp></div><div data-out></div></div>`;
      balance(); rigSync(); if (rig) el.querySelector("[data-rigslot]").appendChild(rig.node); if (border) el.querySelector("[data-borderslot]").appendChild(border.node); if (deal) el.querySelector("[data-dealslot]").appendChild(deal.node);
    }
    function rigSync() { if (rig) rig.setClass(el.querySelector('[data-m="vehicle_class"]').value); }
    const stale = () => { if (ready) { ready = null; const o = el.querySelector("[data-out]"); if (o) o.innerHTML = '<div class="detail-line muted">แก้ข้อมูลแล้ว — กดตรวจแผนอีกครั้งก่อนเรียกรถ</div>'; } };
    function body() {
      const m = {}; el.querySelectorAll("[data-m]").forEach((x) => { m[x.dataset.m] = x.type === "checkbox" ? x.checked : x.value; }); const picks = F.stops.filter((s) => s.kind === "pickup").length;
      return { ...m, rig: rig ? rig.read() : undefined, border: border ? border.read() : undefined, contract_id: deal ? deal.read() : undefined, payer: "requester", surcharges: [...el.querySelectorAll("[data-msur]:checked")].map((x) => ({ code: x.dataset.msur })), ...(m.pricing_mode === "bidding" ? { bid_hours: 24 } : {}),
        lots: F.lots.map((l) => { const t = /^\s*(-?[\d.]+)\s*(?:-|–|ถึง|to)\s*(-?[\d.]+)\s*$/.exec(l.temp || ""); return { lot_no: l.no, product: l.product, cargo_type: l.cargo_type || "vegetable_fruit", quantity: Number(l.quantity), unit: l.unit, weight_tons: Number(l.weight_tons), owner_name: l.owner_name, ...(l.temp ? { temp_min_c: t ? Number(t[1]) : NaN, temp_max_c: t ? Number(t[2]) : null } : {}) }; }),
        stops: F.stops.map((s) => { const [lat, lng] = String(s.point || "").split(",").map((x) => Number(x.trim())); return { kind: s.kind, ...(s.hub_id ? { hub_id: s.hub_id } : { name: s.name, address: s.address, province: s.province, lat, lng, contact_name: s.contact_name, contact_phone: s.contact_phone }), due_to: s.due_to ? `${s.due_to}:00+07:00` : null, lots: s.kind === "pickup" && picks === 1 ? [] : F.lots.map((l) => ({ lot_no: l.no, quantity: Number((s.q || {})[l.no] || 0) })) }; }) };
    }
    const cmpHtml = () => `<div class="item-card" style="margin-top:10px;"><div class="form-grid"><div class="field"><label>ศูนย์ที่จะใช้ถ่ายสินค้า</label><select data-chub><option value="">— ไม่ใช้ศูนย์ —</option>${hubs.map((h) => `<option value="${h.hub_id}">${esc(h.name)} (${esc(h.province)})</option>`).join("")}</select></div></div><label style="display:inline-flex; gap:8px; align-items:center; font-weight:400;"><input type="checkbox" style="width:auto; margin:0;" data-cseal> ห้ามเปิดซีล/ตู้ระหว่างทาง</label> <button type="button" class="btn btn-primary btn-sm" data-cgo style="width:auto;">เปรียบเทียบ</button><div data-cout></div></div>`;
    el.addEventListener("input", (e) => {
      const d = e.target.dataset; const v = e.target.value;
      if (d.lot !== undefined) { F.lots[d.lot][d.k] = v; const l = F.lots[d.lot]; el.querySelectorAll(`[data-lbl="${l.no}"]`).forEach((x) => { x.textContent = `${l.product || l.no} (${l.unit || "หน่วย"})`; }); stale(); balance(); } else if (d.q) { const s = F.stops[d.stop]; s.q = { ...(s.q || {}), [d.q]: v }; stale(); balance(); } else if (d.stop !== undefined) { F.stops[d.stop][d.k] = v; stale(); } else if (d.m || d.msur) stale();
    });
    el.addEventListener("change", (e) => { const d = e.target.dataset; if (d.k === "hub_id") draw(); if (d.m === "vehicle_class") rigSync(); });
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
      if (d.addLot !== undefined) { F.seq += 1; F.lots.push({ no: `L${F.seq}`, unit: F.lots[F.lots.length - 1].unit, cargo_type: F.lots[F.lots.length - 1].cargo_type }); stale(); draw(); return; }
      if (d.delLot) { const [x] = F.lots.splice(Number(d.delLot), 1); F.stops.forEach((s) => { if (s.q) delete s.q[x.no]; }); stale(); draw(); return; }
      if (d.addStop) { const s = { kind: d.addStop }; if (d.addStop === "pickup") F.stops.splice(F.stops.filter((x) => x.kind === "pickup").length, 0, s); else F.stops.push(s); stale(); draw(); return; }
      if (d.delStop) { F.stops.splice(Number(d.delStop), 1); stale(); draw(); return; }
      if (d.compare !== undefined) { el.querySelector("[data-cmp]").innerHTML = cmpHtml(); return; }
      if (d.check === undefined && d.cgo === undefined && d.book === undefined) return;
      b.disabled = true;
      try {
        if (d.cgo !== undefined) {
          const r = await api.post("/transport-network/plan/compare", { ...body(), hub_id: el.querySelector("[data-chub]").value || null, no_open: el.querySelector("[data-cseal]").checked });
          el.querySelector("[data-cout]").innerHTML = r.options.map((o) => `<div class="detail-line" style="margin-top:8px;"><strong>${esc(o.title)}</strong> — ${o.ok ? `<strong>${num(o.price)} บาท</strong> · ${num(o.distance_km, 0)} กม. · ถึงจุดสุดท้ายราว ${num(o.minutes / 60, 1)} ชม. ${o.cheapest ? '<span class="badge status-approved">ถูกที่สุด</span>' : ""} ${o.fastest ? '<span class="badge status-active">เร็วที่สุด</span>' : ""}<div class="muted" style="font-size:13px;">${o.trucks.map((t) => `${esc(t.vehicle_name)} → ${esc(t.to)} ${num(t.tons, 3)} ตัน ${num(t.price)} บาท`).join(" · ")}</div>` : `<span style="color:#b42318;">ใช้ไม่ได้: ${esc(o.why)}</span>`}</div>`).join("");
        } else if (d.check !== undefined) {
          const pv = await api.post("/transport-network/plan", body()); ready = body(); el.querySelector("[data-out]").innerHTML = plan(pv, pv.ok ? '<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-book>✅ ยืนยันเรียกรถ</button></div>' : '<div class="detail-line" style="color:#b42318;">แก้ข้อที่ไม่ผ่านก่อนเรียกรถ</div>');
        } else { const r = await api.post("/transport-network/jobs/multi", ready); ready = null; toast(`เรียกรถแล้ว เลขงาน ${r.job_no} · ค่าขนส่ง ${num(r.freight_price)} บาท`); el.querySelector("[data-out]").innerHTML = ""; onDone(r); return; }
      } catch (err) { say(err); }
      b.disabled = false;
    });
    draw(); api.get("/transport-network/hubs").then((r) => { hubs = r.hubs; if (hubs.length) draw(); }).catch(() => {});
  }

  /** กล่องกรอกยอดจริงของจุด · onSave(body) → Promise */
  function quantities({ title, stop, kind, onSave }) {
    const dlg = document.createElement("dialog"); dlg.style.cssText = "border:0; border-radius:14px; padding:18px; width:min(620px, 94vw); max-height:88vh; overflow:auto;"; const f = (l, k, t, v) => `<div><label style="font-size:13px;">${t}</label><input type="number" min="0" step="any" data-l="${l.lot_id}" data-k="${k}" value="${v}" style="width:100%; padding:8px; box-sizing:border-box;"></div>`;
    dlg.innerHTML = `<form method="dialog"><div class="section-title" style="margin-top:0;">${esc(title)}</div>${stop.lots.map((l) => `<div style="border-top:1px solid #e5e7eb; padding:8px 0;"><strong>${esc(l.product)}</strong> <span class="muted">${esc(l.lot_no)} · แผน ${num(l.planned, 3)} ${esc(l.unit)}</span><div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(90px, 1fr)); gap:8px;">${f(l, "good", kind === "load" ? "ขึ้นรถจริง" : "รับดี", l.planned)}${kind === "load" ? "" : f(l, "damaged", "เสียหาย", 0) + f(l, "rejected", "ไม่รับ", 0) + f(l, "missing", "ขาด", 0)}</div></div>`).join("")}
      ${kind === "load" ? "" : '<div class="field"><label>ชื่อผู้รับ</label><input data-x="received_by" maxlength="120"></div><div class="form-grid"><div class="field"><label>เลขซีลเดิม (ถ้ามี)</label><input data-x="seal_open" maxlength="60"></div><div class="field"><label>เลขซีลใหม่ (ถ้าวิ่งต่อ)</label><input data-x="seal_close" maxlength="60"></div></div>'}<div class="field"><label>หมายเหตุ</label><input data-x="note" maxlength="300"></div>
      <div role="alert" data-err style="color:#b42318; min-height:1.3em;"></div><div class="action-row"><button type="submit" class="btn btn-primary btn-sm">บันทึก</button><button type="button" class="btn btn-ghost btn-sm" data-x-close>ยกเลิก</button></div></form>`;
    document.body.appendChild(dlg); dlg.addEventListener("close", () => dlg.remove()); dlg.querySelector("[data-x-close]").onclick = () => dlg.close();
    dlg.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault(); const b = e.submitter; if (b) b.disabled = true; const lots = stop.lots.map((l) => ({ lot_id: l.lot_id, ...Object.fromEntries([...dlg.querySelectorAll(`[data-l="${l.lot_id}"]`)].map((x) => [x.dataset.k, Number(x.value || 0)])) })); const x = Object.fromEntries([...dlg.querySelectorAll("[data-x]")].map((i) => [i.dataset.x, i.value.trim()]));
      try { await onSave({ lots, ...x }); dlg.close(); } catch (err) { dlg.querySelector("[data-err]").textContent = errText(err) || err.message || "ไม่สำเร็จ"; if (b) b.disabled = false; }
    });
    dlg.showModal();
  }
  return { esc, num, dt, CARGO, ST, badge, errText, summary, stops, onBoard, requester, checks, plan, form, quantities };
})();
