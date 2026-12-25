// ตัวเลือกการจัดส่งของคำสั่งซื้อในตลาดสินค้า (Transport Network ระยะ 1 ส่วนที่ 5 · backend /order-delivery · grant_transport_network_p5.sql)
// ใช้ร่วมกัน: ตลาดสินค้าของเกษตรกร (marketplace.html) · แค็ตตาล็อกสหกรณ์ของผู้ซื้อ · คำสั่งซื้อของผู้จำหน่ายปัจจัยการผลิต · คำสั่งซื้อของสหกรณ์
//   AgroLinkOrderDelivery.checkout(el, { api })            แผงเลือกการจัดส่ง → .value() ได้ { mode, ที่อยู่… }
//   AgroLinkOrderDelivery.confirmOrder(api, listingId, d)   ประเมินค่าส่งแล้วถามยืนยันก่อนสั่งซื้อ
//   AgroLinkOrderDelivery.block(order, "buyer" | "seller")  ส่วนการจัดส่ง/งานเรียกรถในการ์ดคำสั่งซื้อ
//   AgroLinkOrderDelivery.bind(container, { api, toast, reload, role })
//   AgroLinkOrderDelivery.pickupPoint(el, { api, toast })   ผู้ขาย: จุดรับสินค้า
//   AgroLinkOrderDelivery.errText(err)
(function orderDelivery() {
  const SCRIPT = document.currentScript ? document.currentScript.src : window.location.href;
  const TRACK = new URL("../transport-track.html", SCRIPT).href;
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (v) => Number(v).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const has = (v) => v !== null && v !== undefined && v !== "";
  const MODE = { pickup: "รับเองที่ผู้ขาย", seller_delivers: "ผู้ขายจัดส่ง (ค่าส่งรวมในยอดที่จ่ายผู้ขาย)", buyer_arranges: "ผู้ซื้อเรียกรถเอง (จ่ายค่าส่งให้ผู้ขนส่งตรง)" };
  const JOB = { open: "รอผู้ขนส่งรับงาน", assigned: "ได้ผู้ขนส่งแล้ว", picked_up: "รับสินค้าแล้ว", in_transit: "กำลังขนส่ง", delivered: "ส่งถึงแล้ว",
    completed: "ผู้รับยืนยันแล้ว", cancelled: "ยกเลิกแล้ว" };
  const ERR = {
    pickup_point_required: "ตั้ง \"จุดรับสินค้า\" ของร้าน/สหกรณ์ก่อน — ใช้เป็นต้นทางของรถขนส่ง", shipping_fee_required: "ระบุค่าส่งก่อนยืนยันคำสั่งซื้อ (ผู้ซื้อเลือกให้ผู้ขายจัดส่ง)",
    transport_job_exists: "คำสั่งซื้อนี้เรียกรถแล้ว", order_not_confirmed: "ผู้ขายต้องยืนยันคำสั่งซื้อก่อน", delivery_not_requested: "คำสั่งซื้อนี้ผู้ซื้อรับเอง",
    seller_arranges_delivery: "ผู้ขายเป็นผู้เรียกรถสำหรับคำสั่งซื้อนี้", buyer_arranges_delivery: "ผู้ซื้อเป็นผู้เรียกรถสำหรับคำสั่งซื้อนี้",
    no_pricing_rule: "ยังไม่มีตารางราคาสำหรับประเภทรถนี้ — เลือกประเภทรถอื่น", order_closed: "คำสั่งซื้อปิดแล้ว", not_seller_delivery: "คำสั่งซื้อนี้ไม่ได้ให้ผู้ขายจัดส่ง",
  };
  const FIELD = { address: "ที่อยู่", province: "จังหวัด", lat: "ตำแหน่งบนแผนที่ (ปักหมุด)", contact_name: "ชื่อผู้รับ/ผู้ติดต่อ", contact_phone: "เบอร์โทร (9–12 หลัก)",
    shipping_fee: "ค่าส่ง", weight_tons: "น้ำหนัก (ตัน)", volume_cbm: "ปริมาตร (0.01–200 ลบ.ม.)", pickup_date: "วันรับสินค้า (วันนี้หรือหลังจากนี้)", vehicle_class: "ประเภทรถ", temp_min_c: "ช่วงอุณหภูมิ",
    pickup_time_from: "ช่วงเวลารับสินค้า", note: "หมายเหตุ (ไม่เกิน 300 ตัวอักษร)", mode: "วิธีจัดส่ง" };
  function errText(err) {
    const b = (err && err.body) || {};
    if (b.field && FIELD[b.field]) return `ตรวจ${FIELD[b.field]}`;
    return ERR[b.error || (err && err.message)] || (err && err.message) || "ไม่สำเร็จ";
  }

  // ---------------------------------------------------------------- แผนที่ปักหมุด (Leaflet · โหลดไม่ได้ = พิมพ์พิกัดเอง)
  async function loadLeaflet() {
    if (window.L) return window.L;
    await new Promise((resolve, reject) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css);
      const js = document.createElement("script"); js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; js.onload = resolve; js.onerror = reject; document.head.appendChild(js);
    });
    return window.L;
  }
  function pinMap(box, ptInput) {
    let map = null;
    let marker = null;
    const parse = () => { const [a, b] = ptInput.value.split(",").map((x) => Number(String(x).trim())); return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null; };
    const set = (lat, lng) => {
      ptInput.value = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      if (map) { if (marker) marker.setLatLng([lat, lng]); else marker = window.L.marker([lat, lng]).addTo(map); }
      ptInput.dispatchEvent(new Event("change", { bubbles: true }));
    };
    async function open() {
      if (map) { map.invalidateSize(); return; }
      try {
        const L = await loadLeaflet();
        box.style.display = "";
        const start = parse() || [13.75, 100.5];
        map = L.map(box).setView(start, parse() ? 14 : 6);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map);
        if (parse()) marker = L.marker(start).addTo(map);
        map.on("click", (e) => set(e.latlng.lat, e.latlng.lng));
      } catch (e) { box.style.display = "none"; }
    }
    return { open, set, parse };
  }
  function placeFields(prefix, v = {}) {
    const pt = has(v.lat) ? `${Number(v.lat).toFixed(5)}, ${Number(v.lng).toFixed(5)}` : "";
    return `<div class="form-grid">
      <div class="field"><label>ชื่อสถานที่ (ไม่บังคับ)</label><input data-od="${prefix}name" maxlength="150" value="${esc(v.name || "")}"></div>
      <div class="field"><label>จังหวัด</label><input data-od="${prefix}province" maxlength="100" value="${esc(v.province || "")}"></div>
      <div class="field full"><label>ที่อยู่</label><input data-od="${prefix}address" maxlength="500" value="${esc(v.address || "")}"></div>
      <div class="field"><label>${prefix === "pp_" ? "ผู้ติดต่อ" : "ผู้รับสินค้า"}</label><input data-od="${prefix}contact_name" maxlength="120" value="${esc(v.contact_name || "")}"></div>
      <div class="field"><label>เบอร์โทร</label><input data-od="${prefix}contact_phone" maxlength="20" inputmode="tel" value="${esc(v.contact_phone || "")}"></div>
      <div class="field full"><label>ตำแหน่ง (ละติจูด, ลองจิจูด) — แตะแผนที่เพื่อปักหมุด</label>
        <div style="display:flex; gap:6px; flex-wrap:wrap;"><input data-od="${prefix}pt" placeholder="เช่น 14.07960, 100.62050" value="${pt}" style="flex:1; min-width:200px;">
          <button type="button" class="btn btn-ghost btn-sm" data-od-here="${prefix}">📍 ใช้ตำแหน่งปัจจุบัน</button>
          <button type="button" class="btn btn-ghost btn-sm" data-od-map="${prefix}">🗺 เปิดแผนที่</button></div>
        <div data-od-mapbox="${prefix}" style="height:240px; border-radius:10px; margin-top:6px; display:none;"></div></div>
    </div>`;
  }
  function readPlace(el, prefix) {
    const q = (k) => { const i = el.querySelector(`[data-od="${prefix}${k}"]`); return i ? i.value.trim() : ""; };
    const [lat, lng] = q("pt").split(",").map((x) => Number(String(x).trim()));
    return { name: q("name") || undefined, address: q("address"), province: q("province"), lat, lng, contact_name: q("contact_name"), contact_phone: q("contact_phone").replace(/[\s-]/g, "") };
  }
  function wirePlace(el, prefix) {
    const ptInput = el.querySelector(`[data-od="${prefix}pt"]`);
    const m = pinMap(el.querySelector(`[data-od-mapbox="${prefix}"]`), ptInput);
    el.querySelector(`[data-od-map="${prefix}"]`).addEventListener("click", () => m.open());
    el.querySelector(`[data-od-here="${prefix}"]`).addEventListener("click", () => {
      if (!navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition((p) => { m.set(p.coords.latitude, p.coords.longitude); m.open(); }, () => {}, { enableHighAccuracy: true, timeout: 15000 });
    });
  }

  // ---------------------------------------------------------------- ผู้ซื้อ: แผงเลือกการจัดส่ง
  function checkout(el) {
    el.innerHTML = `<div class="panel" style="margin-bottom:16px;">
      <div class="detail-line" style="font-weight:700;">🚚 การจัดส่งสำหรับคำสั่งซื้อ</div>
      <div style="display:flex; gap:14px; flex-wrap:wrap; margin:6px 0;">
        ${Object.keys(MODE).map((k) => `<label style="display:inline-flex; gap:6px; align-items:center; font-weight:400;"><input type="radio" name="odMode" value="${k}" ${k === "pickup" ? "checked" : ""} style="width:auto; margin:0;"> ${esc(MODE[k])}</label>`).join("")}
      </div>
      <div data-od-addr style="display:none;">
        <div class="detail-line muted">ที่อยู่จัดส่ง — ระบบประเมินค่าขนส่งจากจุดรับสินค้าของผู้ขายก่อนยืนยันสั่งซื้อ</div>
        ${placeFields("")}
        <div class="form-grid"><div class="field full"><label>หมายเหตุถึงผู้ขาย/คนขับ (ไม่บังคับ)</label><input data-od="note" maxlength="300" placeholder="เช่น โทรก่อนเข้าซอย"></div></div>
      </div></div>`;
    wirePlace(el, "");
    const addr = el.querySelector("[data-od-addr]");
    el.addEventListener("change", (e) => { if (e.target.name === "odMode") addr.style.display = e.target.value === "pickup" ? "none" : ""; });
    return {
      value() {
        const mode = (el.querySelector('input[name="odMode"]:checked') || {}).value || "pickup";
        if (mode === "pickup") return { mode };
        const p = readPlace(el, "");
        if (p.address.length < 2) throw new Error("กรอกที่อยู่จัดส่ง");
        if (p.province.length < 2) throw new Error("กรอกจังหวัดของที่อยู่จัดส่ง");
        if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) throw new Error("ปักหมุดตำแหน่งจัดส่งบนแผนที่ หรือกด \"ใช้ตำแหน่งปัจจุบัน\"");
        if (p.contact_name.length < 2) throw new Error("กรอกชื่อผู้รับสินค้า");
        if (!/^\+?[0-9]{9,12}$/.test(p.contact_phone)) throw new Error("กรอกเบอร์โทรผู้รับ 9–12 หลัก");
        const note = (el.querySelector('[data-od="note"]') || {}).value || "";
        return { mode, ...p, note: note.trim() || undefined };
      },
    };
  }
  async function confirmOrder(api, listingId, d) {
    if (!d || d.mode === "pickup") return true;
    let msg;
    try {
      const q = await api.post("/order-delivery/quote", { listing_id: listingId, lat: d.lat, lng: d.lng });
      msg = q.available
        ? `ค่าขนส่งโดยประมาณ ${money(q.freight_price)} บาท (${q.vehicle_name} · ${money(q.distance_km)} กม. จาก จ.${q.seller_province}${q.estimate ? " · ระยะทางโดยประมาณ" : ""})`
        : "ผู้ขายยังไม่ได้ตั้งจุดรับสินค้า — ยังประเมินค่าส่งไม่ได้";
    } catch (e) { msg = "ประเมินค่าส่งไม่ได้ในขณะนี้"; }
    const how = d.mode === "seller_delivers" ? "ผู้ขายจะแจ้งค่าส่งจริงก่อนยืนยันคำสั่งซื้อ (จ่ายรวมกับค่าสินค้าให้ผู้ขาย)" : "ท่านเรียกรถเองหลังผู้ขายยืนยัน และจ่ายค่าขนส่งให้ผู้ขนส่งตรง";
    return window.confirm(`${MODE[d.mode]}\n${msg}\n${how}\n\nยืนยันสั่งซื้อ?`); // eslint-disable-line no-alert
  }

  // ---------------------------------------------------------------- การ์ดคำสั่งซื้อ
  function place(o, p) {
    return `${esc(o[`${p}name`] || "")} ${esc(o[`${p}address`])} จ.${esc(o[`${p}province`])} · ${esc(o[`${p}contact_name`])} <a href="tel:${esc(o[`${p}contact_phone`])}">${esc(o[`${p}contact_phone`])}</a>
      · <a href="https://www.google.com/maps?q=${o[`${p}lat`]},${o[`${p}lng`]}" target="_blank" rel="noopener">แผนที่</a>`;
  }
  function block(o, role) {
    const mode = o.delivery_mode || "pickup";
    const rows = [];
    const hasPP = has(o.pickup_address);
    if (mode === "pickup") {
      if (role === "buyer" && hasPP && ["confirmed", "fulfilled"].includes(o.status)) rows.push(`🏪 รับสินค้าที่: ${place(o, "pickup_")}`);
      else rows.push(`🏪 ${MODE.pickup}`);
      return `<div class="detail-line">${rows.join("")}</div>`;
    }
    rows.push(`<div class="detail-line">🚚 <strong>${esc(MODE[mode])}</strong></div>`);
    rows.push(`<div class="detail-line">ส่งถึง: ${place(o, "delivery_")}</div>`);
    if (o.delivery_note) rows.push(`<div class="detail-line muted">หมายเหตุผู้ซื้อ: ${esc(o.delivery_note)}</div>`);
    if (mode === "buyer_arranges" && hasPP) rows.push(`<div class="detail-line">ต้นทาง (จุดรับสินค้าของผู้ขาย): ${place(o, "pickup_")}</div>`);
    if (has(o.est_freight)) rows.push(`<div class="detail-line muted">ค่าขนส่งโดยประมาณจากระบบ ${money(o.est_freight)} บาท${has(o.est_distance_km) ? ` · ${money(o.est_distance_km)} กม.` : ""}</div>`);
    const job = has(o.transport_job_id) && o.transport_job_status !== "cancelled";
    if (mode === "seller_delivers") {
      rows.push(has(o.shipping_fee)
        ? `<div class="detail-line" style="font-weight:700;">ค่าส่ง ${money(o.shipping_fee)} บาท · รวมที่ผู้ซื้อจ่ายผู้ขาย ${money(Number(o.total_price) + Number(o.shipping_fee))} บาท</div>`
        : `<div class="detail-line" style="color:#9a5b00;">รอผู้ขายระบุค่าส่ง</div>`);
      if (role === "seller" && ["requested", "confirmed"].includes(o.status) && !job) {
        rows.push(`<div class="action-row"><input type="number" min="0" step="1" data-od-fee="${o.order_id}" value="${has(o.shipping_fee) ? Number(o.shipping_fee) : has(o.est_freight) ? Math.round(Number(o.est_freight)) : ""}" placeholder="ค่าส่ง (บาท)" style="max-width:150px;">
          <button type="button" class="btn btn-ghost btn-sm" data-od-fee-save="${o.order_id}">${has(o.shipping_fee) ? "แก้ค่าส่ง" : "บันทึกค่าส่ง"}</button>
          <span class="detail-line muted" style="margin:0;">ใส่ 0 = ส่งฟรี</span></div>`);
      }
    }
    if (role === "seller" && !hasPP && o.status === "requested") rows.push(`<div class="detail-line" style="color:#9a5b00;">⚠️ ${ERR.pickup_point_required}</div>`);
    if (has(o.transport_job_id)) {
      rows.push(`<div class="detail-line">📦 งานเรียกรถ ${esc(o.transport_job_no)} · <span class="badge ${o.transport_job_status === "cancelled" ? "status-declined" : "status-active"}">${esc(JOB[o.transport_job_status] || o.transport_job_status)}</span>
        ${o.transport_carrier_name ? ` · ${esc(o.transport_carrier_name)}` : ""}${has(o.transport_price) ? ` · ค่าขนส่ง ${money(o.transport_price)} บาท` : ""}
        ${o.transport_job_status !== "cancelled" ? ` · <a href="${TRACK}?t=${encodeURIComponent(o.transport_track_token)}" target="_blank" rel="noopener">ติดตามรถ</a>` : ""}</div>`);
    }
    const mine = (mode === "seller_delivers" && role === "seller") || (mode === "buyer_arranges" && role === "buyer");
    if (mine && o.status === "confirmed" && !job) {
      const info = { order_id: o.order_id, category: o.category, pickup_lat: o.pickup_lat, pickup_lng: o.pickup_lng, pickup_province: o.pickup_province,
        delivery_lat: o.delivery_lat, delivery_lng: o.delivery_lng, delivery_province: o.delivery_province };
      rows.push(`<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-od-call="${o.order_id}" data-od-info="${esc(JSON.stringify(info))}">🚚 เรียกรถจากคำสั่งซื้อนี้</button></div>
        <div data-od-form="${o.order_id}" style="display:none;"></div>`);
    } else if (!mine && o.status === "confirmed" && !job) {
      rows.push(`<div class="detail-line muted">${mode === "seller_delivers" ? "รอผู้ขายเรียกรถ" : "รอผู้ซื้อเรียกรถ"}</div>`);
    }
    return `<div style="border-top:1px dashed #d1d5db; margin-top:6px; padding-top:6px;">${rows.join("")}</div>`;
  }

  // ---------------------------------------------------------------- ฟอร์มเรียกรถจากคำสั่งซื้อ
  let options = null;
  async function vehicleOptions(api) {
    if (!options) options = await api.get("/transport-network/pricing-options").catch(() => ({ vehicle_classes: [] }));
    return options.vehicle_classes.filter((v) => v.priced);
  }
  const tomorrow = () => new Date(Date.now() + 7 * 3600e3 + 864e5).toISOString().slice(0, 10);
  async function openForm(box, o, api, role) {
    const vcs = await vehicleOptions(api);
    const reefer = (o.category === "produce");
    box.style.display = "";
    box.innerHTML = `<div class="panel" style="margin-top:6px;">
      <div class="detail-line"><strong>เรียกรถ</strong> — ต้นทาง: ${esc(o.pickup_province)} → ปลายทาง: ${esc(o.delivery_province)} · ${role === "seller" ? "ท่าน (ผู้ขาย)" : "ท่าน (ผู้ซื้อ)"}จ่ายค่าขนส่งให้ผู้ขนส่งตรง</div>
      <div class="form-grid">
        <div class="field"><label>ประเภทรถ</label><select data-odf="vehicle_class">${vcs.map((v) => `<option value="${v.code}" ${(reefer ? v.code === "pickup_reefer" : v.code === "pickup") ? "selected" : ""}>${esc(v.name_th)}</option>`).join("") || '<option value="">ยังไม่มีตารางราคา</option>'}</select></div>
        <div class="field"><label>น้ำหนักรวม (ตัน)</label><input type="number" step="0.01" min="0.01" data-odf="weight_tons" placeholder="เช่น 0.5"></div>
        <div class="field"><label>ปริมาตรรวม ลบ.ม. (ไม่บังคับ)</label><input type="number" step="0.01" min="0.01" max="200" data-odf="volume_cbm" placeholder="เช่น 3"></div>
        <div class="field"><label>วันรับสินค้า</label><input type="date" data-odf="pickup_date" value="${tomorrow()}" min="${new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)}"></div>
        <div class="field"><label>ช่วงเวลารับ (ไม่บังคับ)</label><div style="display:flex; gap:4px;"><input type="time" data-odf="pickup_time_from"><input type="time" data-odf="pickup_time_to"></div></div>
        <div class="field"><label>หาผู้ขนส่ง</label><select data-odf="pricing_mode"><option value="fixed">ราคาระบบ (รายแรกที่กดรับ)</option><option value="bidding">เปิดให้เสนอราคา</option></select></div>
        <div class="field"><label>วิธีจ่ายค่าขนส่ง</label><select data-odf="payment_method"><option value="transfer">โอน</option><option value="cash">เงินสดให้คนขับ</option></select></div>
        <div class="field" data-odf-temp style="${reefer ? "" : "display:none;"}"><label>ช่วงอุณหภูมิ (°C) — รถตู้เย็น</label><div style="display:flex; gap:4px;"><input type="number" step="0.5" data-odf="temp_min_c" value="${reefer ? 2 : ""}"><input type="number" step="0.5" data-odf="temp_max_c" value="${reefer ? 8 : ""}"></div></div>
        <div class="field full"><label>ข้อกำหนดเพิ่มเติม (ไม่บังคับ)</label><input data-odf="requirements" maxlength="300"></div>
      </div>
      <div data-odf-quote class="detail-line"></div>
      <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-od-quote="${o.order_id}">คำนวณค่าขนส่ง</button>
        <button type="button" class="btn btn-approve btn-sm" data-od-submit="${o.order_id}">ยืนยันเรียกรถ</button></div></div>`;
    box.querySelector('[data-odf="vehicle_class"]').addEventListener("change", (e) => {
      box.querySelector("[data-odf-temp]").style.display = /_reefer$/.test(e.target.value) ? "" : "none";
      box.querySelector("[data-odf-quote]").textContent = "";
    });
  }
  function readForm(box) {
    const q = (k) => { const i = box.querySelector(`[data-odf="${k}"]`); return i ? i.value.trim() : ""; };
    const vc = q("vehicle_class");
    const body = { vehicle_class: vc, weight_tons: Number(q("weight_tons")), pickup_date: q("pickup_date"), pricing_mode: q("pricing_mode"), payment_method: q("payment_method") };
    if (q("pickup_time_from")) body.pickup_time_from = q("pickup_time_from");
    if (q("pickup_time_to")) body.pickup_time_to = q("pickup_time_to");
    if (/_reefer$/.test(vc) && q("temp_min_c") !== "" && q("temp_max_c") !== "") { body.temp_min_c = Number(q("temp_min_c")); body.temp_max_c = Number(q("temp_max_c")); }
    if (q("volume_cbm")) body.volume_cbm = Number(q("volume_cbm"));
    if (q("requirements")) body.requirements = q("requirements");
    return body;
  }
  function bind(container, cfg) {
    if (!container || container.dataset.odBound) return;
    container.dataset.odBound = "1";
    const { api } = cfg;
    const toast = cfg.toast || ((m) => window.alert(m)); // eslint-disable-line no-alert
    const reload = cfg.reload || (() => {});
    const find = (id) => { const b = container.querySelector(`[data-od-call="${id}"]`); try { return b ? JSON.parse(b.dataset.odInfo) : null; } catch (e) { return null; } };
    container.addEventListener("click", async (e) => {
      const t = e.target;
      const fee = t.closest("[data-od-fee-save]");
      const call = t.closest("[data-od-call]");
      const quote = t.closest("[data-od-quote]");
      const submit = t.closest("[data-od-submit]");
      if (!fee && !call && !quote && !submit) return;
      try {
        if (fee) {
          const id = fee.dataset.odFeeSave;
          const v = container.querySelector(`[data-od-fee="${id}"]`).value;
          if (v === "") { toast("กรอกค่าส่ง (ใส่ 0 = ส่งฟรี)", true); return; }
          await api.put(`/order-delivery/orders/${id}/shipping-fee`, { shipping_fee: Number(v) });
          toast("บันทึกค่าส่งแล้ว — ยืนยันคำสั่งซื้อได้");
          await reload();
        } else if (call) {
          const id = call.dataset.odCall;
          const o = find(id);
          const box = container.querySelector(`[data-od-form="${id}"]`);
          if (!o || !box) return;
          if (box.style.display !== "none" && box.innerHTML) { box.style.display = "none"; return; }
          await openForm(box, o, api, cfg.role);
        } else if (quote) {
          const id = quote.dataset.odQuote;
          const o = find(id);
          const box = container.querySelector(`[data-od-form="${id}"]`);
          const b = readForm(box);
          const q = await api.post("/transport-network/freight/calculate", { origin: { lat: Number(o.pickup_lat), lng: Number(o.pickup_lng) },
            destination: { lat: Number(o.delivery_lat), lng: Number(o.delivery_lng) }, vehicle_class: b.vehicle_class, tons: b.weight_tons || undefined });
          box.querySelector("[data-odf-quote]").innerHTML = `ค่าขนส่ง <strong>${money(q.freight_price)} บาท</strong> · ${money(q.route.distance_km)} กม.${q.estimate ? " (ระยะทางโดยประมาณ)" : ""}`;
        } else if (submit) {
          const id = submit.dataset.odSubmit;
          const box = container.querySelector(`[data-od-form="${id}"]`);
          const b = readForm(box);
          if (!(b.weight_tons > 0)) { toast("กรอกน้ำหนักรวม (ตัน)", true); return; }
          submit.disabled = true;
          const r = await api.post(`/order-delivery/orders/${id}/transport-job`, b);
          toast(`เรียกรถแล้ว ${r.job_no} · ค่าขนส่ง ${money(r.freight_price)} บาท — รอผู้ขนส่งรับงาน`);
          await reload();
        }
      } catch (err) {
        if (submit) submit.disabled = false;
        toast(errText(err), true);
      }
    });
  }

  // ---------------------------------------------------------------- ผู้ขาย: จุดรับสินค้า
  async function pickupPoint(el, cfg) {
    const { api } = cfg;
    const toast = cfg.toast || ((m) => window.alert(m)); // eslint-disable-line no-alert
    let pp = null;
    try { pp = (await api.get("/order-delivery/pickup-point")).pickup_point; } catch (e) { el.innerHTML = ""; return; }
    const render = (editing) => {
      el.innerHTML = `<div class="panel" style="margin-bottom:14px;">
        <div class="detail-line" style="font-weight:700;">📍 จุดรับสินค้า (ต้นทางของรถขนส่ง)</div>
        <div class="detail-line muted">ผู้ซื้อเลือกให้จัดส่งหรือเรียกรถเองได้ — ระบบใช้จุดนี้ประเมินค่าขนส่งและเป็นต้นทางของงานเรียกรถ</div>
        ${pp && !editing ? `<div class="detail-line">${esc(pp.name || "")} ${esc(pp.address)} จ.${esc(pp.province)} · ${esc(pp.contact_name)} ${esc(pp.contact_phone)}
            · <a href="https://www.google.com/maps?q=${pp.lat},${pp.lng}" target="_blank" rel="noopener">แผนที่</a></div>
          <button type="button" class="btn btn-ghost btn-sm" data-pp-edit>แก้ไขจุดรับสินค้า</button>`
    : `${pp ? "" : '<div class="detail-line" style="color:#9a5b00;">ยังไม่ได้ตั้งจุดรับสินค้า — คำสั่งซื้อที่ให้จัดส่ง/เรียกรถ ยืนยันไม่ได้จนกว่าจะตั้ง</div>'}
          ${placeFields("pp_", pp || {})}<button type="button" class="btn btn-primary btn-sm" data-pp-save>บันทึกจุดรับสินค้า</button>`}</div>`;
      if (!pp || editing) wirePlace(el, "pp_");
    };
    render(false);
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-pp-edit]")) { render(true); return; }
      if (!e.target.closest("[data-pp-save]")) return;
      try {
        pp = (await api.put("/order-delivery/pickup-point", readPlace(el, "pp_"))).pickup_point;
        toast("บันทึกจุดรับสินค้าแล้ว");
        render(false);
        if (cfg.onSaved) cfg.onSaved(pp);
      } catch (err) { toast(errText(err), true); }
    });
  }

  window.AgroLinkOrderDelivery = { checkout, confirmOrder, block, bind, pickupPoint, pinMap, errText, MODE };
}());
