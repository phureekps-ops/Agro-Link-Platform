// ระบบขนส่งกลาง L2 (grant_logistics_l2.sql) — ติดตามรถรายเที่ยว · ลิงก์คนขับ · กล่อง GPS · จองคิวลงสินค้า · ตารางคิวของโรงงาน
// แผงติดตามเปิดได้จากตารางเที่ยวรถ (rice-transport.js) และตารางคิว · หน้า "🕒 คิวลงสินค้า" สำหรับเจ้าของจุดรับ (ผู้ซื้อ)
// โหลดหลัง rice-transport.js ก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js (API, ME, esc, num, money, dOnly, dt, toast, run, errText, table, badge) ตอนถูกเรียกเท่านั้น
/* global L */

const TRK_ERR = {
  dock_booking_required: "จุดรับนี้ต้องจองคิวลงสินค้าก่อนออกเดินทาง", trip_not_active: "เที่ยวนี้ไม่ได้อยู่ระหว่างงาน (ยังไม่กำหนดรถ หรือถึงปลายทางแล้ว)",
  invalid_positions_count: "ส่งตำแหน่งได้ครั้งละไม่เกิน 200 จุด", invalid_position: "พิกัดไม่ถูกต้อง", recorded_at_in_future: "เวลาของตำแหน่งอยู่ในอนาคต",
  device_not_found: "ไม่พบกล่อง GPS ของท่าน", device_in_use: "กล่องนี้ผูกกับเที่ยวอื่นที่ยังไม่จบอยู่", device_already_attached: "กล่องนี้ผูกกับเที่ยวนี้แล้ว",
  no_receiving_point: "ใบสั่งซื้อนี้ไม่มีจุดรับสินค้าในระบบ — จองคิวไม่ได้", invalid_date: "วันที่ไม่ถูกต้อง", invalid_slot: "เลือกช่วงเวลาจากตาราง",
  slot_too_soon: (e) => `ต้องจองล่วงหน้าอย่างน้อย ${e.lead_hours} ชั่วโมง`, slot_full: "ช่วงนี้เต็มแล้ว — เลือกช่วงอื่น",
  booking_locked: "คิวนี้รถเข้าแล้ว/ปิดแล้ว เปลี่ยนไม่ได้", booking_not_found: "ไม่พบคิว", booking_status_conflict: "สถานะคิวเปลี่ยนไปแล้ว — โหลดใหม่",
  slot_not_passed: "ยังไม่หมดช่วงเวลานัด", point_not_found: "ไม่พบจุดรับสินค้า", invalid_slot_minutes: "เลือกความยาวช่วงคิว",
  invalid_trucks_per_slot: "รับรถได้ 1–30 คันต่อช่วง", invalid_lead_hours: "จองล่วงหน้า 0–72 ชั่วโมง", invalid_geofence: "รัศมีถึงปลายทาง 100–5,000 เมตร",
  invalid_coordinates: "พิกัดไม่ถูกต้อง (กรอกทั้งละติจูดและลองจิจูด)",
};
const TRK_FLAG = {
  no_signal: (f) => `📡 ไม่มีตำแหน่งใหม่ ${num(f.minutes, 0)} นาที`, late_for_slot: (f) => `⏰ เลยเวลาคิว (${hhmm(f.slot_end)}) แล้วยังไม่ถึง`,
  eta_after_slot: (f) => `⏰ คาดว่าถึง ${hhmm(f.eta)} หลังหมดช่วงคิว ${hhmm(f.slot_end)}`, booking_required: () => "🕒 จุดรับนี้ต้องจองคิวก่อนออกเดินทาง",
  no_destination_coords: () => "📍 จุดรับยังไม่มีพิกัด — ไม่มี ETA/ถึงปลายทางอัตโนมัติ (ผู้ซื้อกรอกที่หน้า \"คิวลงสินค้า\")",
};
const ARRIVAL_SRC = { carrier: "ผู้ขนส่งกด", driver: "คนขับกด", geofence: "อัตโนมัติจาก GPS", dock: "บันทึกรถเข้าที่ประตู" };
const POS_SRC = { driver_link: "ลิงก์คนขับ", carrier_app: "แอปผู้ขนส่ง", device: "กล่อง GPS" };
const BK_STATUS = { booked: ["จองแล้ว", "status-active"], checked_in: ["รถเข้าแล้ว", "status-pending"], completed: ["ลงเสร็จ", "status-approved"],
  no_show: ["ไม่มาตามนัด", "status-declined"], cancelled: ["ยกเลิก", "status-declined"] };
const hhmm = (d) => (d ? new Date(d).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }) : "-");
const bkkDate = (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const trkToday = () => bkkDate(Date.now());
/** ข้อความคิว/ตำแหน่งล่าสุดในตารางเที่ยวรถ */
function tripL2Line(x) {
  const bits = [];
  if (x.booking) bits.push(`🕒 คิว ${dOnly(bkkDate(x.booking.slot_start))} ${hhmm(x.booking.slot_start)}–${hhmm(x.booking.slot_end)}${x.booking.status !== "booked" ? ` · ${BK_STATUS[x.booking.status][0]}` : ""}`);
  if (x.last_position_at) bits.push(`📡 ${hhmm(x.last_position_at)}`);
  if (x.arrival_source && x.status === "arrived") bits.push(`(${ARRIVAL_SRC[x.arrival_source] || x.arrival_source})`);
  return bits.length ? `<div class="muted" style="font-size:12px;">${bits.map(esc).join(" · ")}</div>` : "";
}

// ---------------------------------------------------------------- แผนที่ (Leaflet ถ้าโหลดได้ ไม่งั้นภาพร่างเส้นทาง)
let TRK_LEAFLET = null;
function trkLeaflet() {
  if (window.L) return Promise.resolve(true);
  if (!TRK_LEAFLET) {
    TRK_LEAFLET = new Promise((resolve) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css);
      const js = document.createElement("script"); js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
      js.onload = () => resolve(true); js.onerror = () => resolve(false); document.head.appendChild(js);
      setTimeout(() => resolve(!!window.L), 6000);
    });
  }
  return TRK_LEAFLET;
}
function trkSketch(track, dest) {
  const pts = track.map((p) => [p.lat, p.lng]).concat(dest && dest.lat != null ? [[dest.lat, dest.lng]] : []);
  if (!pts.length) return "";
  const lats = pts.map((p) => p[0]); const lngs = pts.map((p) => p[1]);
  const [a, b, c, d] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const span = Math.max(b - a, d - c, 0.01);
  const W = 520; const H = 260; const P = 30;
  const x = (lng) => P + ((lng - c) / span) * (W - 2 * P); const y = (lat) => H - P - ((lat - a) / span) * (H - 2 * P);
  const line = track.map((p, i) => `${i ? "L" : "M"}${x(p.lng).toFixed(1)},${y(p.lat).toFixed(1)}`).join("");
  const last = track[track.length - 1];
  // ป้าย "รถ" กับชื่อจุดรับใกล้กัน (ถึงแล้ว) → ป้ายรถขึ้นบน ป้ายจุดรับลงล่าง
  const close = last && dest && dest.lat != null && Math.abs(x(last.lng) - x(dest.lng)) < 120 && Math.abs(y(last.lat) - y(dest.lat)) < 16;
  const carDy = close ? -10 : 4; const destDy = close ? 18 : 4;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="ภาพร่างเส้นทางรถเทียบกับจุดรับสินค้า" style="width:100%; max-width:${W}px; height:auto; background:#f4f7f3; border-radius:10px; color:var(--gray-800,#1f2937);">
    ${line ? `<path d="${line}" fill="none" stroke="#257de0" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` : ""}
    ${last ? `<circle cx="${x(last.lng).toFixed(1)}" cy="${y(last.lat).toFixed(1)}" r="6" fill="#257de0" stroke="#fff" stroke-width="2"/><text x="${(x(last.lng) + 9).toFixed(1)}" y="${(y(last.lat) + carDy).toFixed(1)}" font-size="11.5" fill="currentColor">รถ ${hhmm(last.recorded_at)}</text>` : ""}
    ${dest && dest.lat != null ? `<rect x="${(x(dest.lng) - 6).toFixed(1)}" y="${(y(dest.lat) - 6).toFixed(1)}" width="12" height="12" rx="2" fill="#2e7d32" stroke="#fff" stroke-width="2"/><text x="${(x(dest.lng) + 10).toFixed(1)}" y="${(y(dest.lat) + destDy).toFixed(1)}" font-size="11.5" fill="currentColor">${esc(dest.name || "จุดรับ")}</text>` : ""}
  </svg><div class="muted" style="font-size:12px;">ภาพร่างเส้นทาง (ไม่มีแผนที่พื้นหลัง) — กดลิงก์ Google Maps เพื่อดูตำแหน่งจริง</div>`;
}
async function trkMap(el, data) {
  const ok = await trkLeaflet();
  if (!ok || !window.L) { el.innerHTML = trkSketch(data.track, data.destination); return; }
  el.innerHTML = ""; el.style.height = "320px"; el.style.borderRadius = "10px";
  const m = L.map(el, { scrollWheelZoom: false });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(m);
  const pts = data.track.map((p) => [p.lat, p.lng]);
  const all = [...pts];
  if (pts.length) {
    L.polyline(pts, { color: "#257de0", weight: 3 }).addTo(m);
    const last = data.track[data.track.length - 1];
    L.circleMarker([last.lat, last.lng], { radius: 7, color: "#fff", weight: 2, fillColor: "#257de0", fillOpacity: 1 }).addTo(m).bindTooltip(`รถ · ${hhmm(last.recorded_at)}`);
  }
  const d = data.destination;
  if (d && d.lat != null) {
    all.push([d.lat, d.lng]);
    L.circleMarker([d.lat, d.lng], { radius: 7, color: "#fff", weight: 2, fillColor: "#2e7d32", fillOpacity: 1 }).addTo(m).bindTooltip(d.name || "จุดรับ");
    if (data.dock) L.circle([d.lat, d.lng], { radius: data.dock.geofence_m, color: "#2e7d32", weight: 1, fillOpacity: 0.06 }).addTo(m);
  }
  if (all.length > 1) m.fitBounds(all, { padding: [24, 24] }); else if (all.length) m.setView(all[0], 12); else m.setView([13.75, 100.5], 6);
}

// ---------------------------------------------------------------- แผงติดตามรายเที่ยว
const TRK_OPEN = {}; // host → trip_id
async function openTracking(host, tripId) {
  const box = document.querySelector(`[data-trk-host="${CSS.escape(host)}"]`);
  if (!box) return;
  if (TRK_OPEN[host] === tripId && box.innerHTML) { TRK_OPEN[host] = null; box.innerHTML = ""; return; }
  TRK_OPEN[host] = tripId;
  box.innerHTML = '<div class="loading-line">กำลังโหลดการติดตาม…</div>';
  try {
    const d = await API.get(`/ricetrade/transport/trips/${tripId}/tracking`);
    const t = d.trip; const r = d.roles;
    const canBook = (r.carrier || r.shipper) && ["planned", "assigned", "in_transit"].includes(t.status) && d.destination.point_id;
    const k = esc(tripId);
    const gm = d.last ? `https://www.google.com/maps/search/?api=1&query=${d.last.lat},${d.last.lng}` : null;
    box.innerHTML = `
      <div class="rt-sub" style="margin-top:10px; border-color:#b7d3b9;">
        <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <strong>📍 ติดตาม ${esc(t.order_no)} เที่ยว #${t.trip_seq} · ${num(t.planned_tons)} ตัน${t.vehicle ? ` · ${esc(t.vehicle.plate)}` : ""}${t.driver ? ` · ${esc(t.driver.name)} ${esc(t.driver.phone || "")}` : ""}</strong>
          <span>${badge(TRIP_STATUS, t.status)}${t.arrival_source && t.status === "arrived" ? ` <span class="muted" style="font-size:12px;">${esc(ARRIVAL_SRC[t.arrival_source])}</span>` : ""}
            <button type="button" class="btn btn-ghost btn-sm" data-trk-close="${esc(host)}">ปิด</button></span>
        </div>
        <div class="detail-line">${esc(t.origin)} → <strong>${esc(d.destination.name || "")}</strong> ${esc(d.destination.address || "")}${d.destination.phone ? ` · โทร ${esc(d.destination.phone)}` : ""}</div>
        ${d.flags.length ? `<div style="margin:6px 0;">${d.flags.map((f) => `<div style="color:#b54708; font-size:13px;">${esc(TRK_FLAG[f.code] ? TRK_FLAG[f.code](f) : f.code)}</div>`).join("")}</div>` : ""}
        <div class="stat-grid" style="display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:8px; margin:8px 0;">
          ${trkKpi(d.last ? hhmm(d.last.recorded_at) : "-", `ตำแหน่งล่าสุด${d.last ? ` · ${POS_SRC[d.last.source] || ""}${d.last.speed_kmh != null ? ` · ${num(d.last.speed_kmh, 0)} กม./ชม.` : ""}` : ""}`)}
          ${trkKpi(d.to_destination_km != null ? `${num(d.to_destination_km, 0)} กม.` : "-", "ระยะถึงปลายทาง (ถนนโดยประมาณ)")}
          ${trkKpi(d.eta ? hhmm(d.eta) : (t.arrived_at ? `ถึง ${hhmm(t.arrived_at)}` : "-"), d.eta ? `ETA ${dOnly(bkkDate(d.eta))} (เฉลี่ย 50 กม./ชม.)` : "เวลาถึงโดยประมาณ")}
          ${trkKpi(d.booking ? `${hhmm(d.booking.slot_start)}–${hhmm(d.booking.slot_end)}` : "ยังไม่จอง", d.booking ? `คิว ${dOnly(bkkDate(d.booking.slot_start))} · ${BK_STATUS[d.booking.status][0]}` : "คิวลงสินค้า")}
          ${trkKpi(`${num(d.distance_km)} กม.`, `ระยะจาก GPS (${num(d.points, 0)} จุด)`)}
        </div>
        <div data-trk-map="${k}">${d.track.length ? "" : '<div class="muted" style="font-size:13px;">ยังไม่มีตำแหน่งรถ — ผู้ขนส่งส่งลิงก์ให้คนขับเปิดบนมือถือ หรือผูกกล่อง GPS ติดรถ</div>'}</div>
        ${gm ? `<div class="detail-line"><a href="${gm}" target="_blank" rel="noopener">เปิดตำแหน่งล่าสุดใน Google Maps ↗</a></div>` : ""}
        ${canBook ? `<div data-trk-dock="${k}" style="margin-top:8px;"><div class="detail-line"><strong>🕒 จองคิวลงสินค้า</strong> ${d.dock && d.dock.booking_required ? '<span class="badge status-pending">จุดนี้ต้องจองก่อนออกเดินทาง</span>' : ""}</div>
          <div class="action-row">วันที่ <input type="date" data-trk-date="${k}" value="${esc(d.booking ? bkkDate(d.booking.slot_start) : (t.planned_date || trkToday()))}" min="${trkToday()}" style="max-width:160px;">
          ${d.booking && d.booking.status === "booked" ? `<button type="button" class="btn btn-decline btn-sm" data-trk-unbook="${esc(d.booking.booking_id)}" data-t="${k}" data-h="${esc(host)}">ยกเลิกคิว</button>` : ""}</div>
          <div data-trk-slots="${k}"></div></div>` : ""}
        ${d.carrier ? carrierTools(d, k, host) : ""}
      </div>`;
    if (d.track.length) trkMap(box.querySelector(`[data-trk-map="${CSS.escape(tripId)}"]`), d);
    if (canBook) loadSlots(tripId, host);
  } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
const trkKpi = (v, l) => `<div class="stat-card" style="padding:8px 10px;"><div class="value" style="font-size:17px;">${esc(v)}</div><div class="sub">${esc(l)}</div></div>`;
function carrierTools(d, k, host) {
  const live = ["assigned", "in_transit"].includes(d.trip.status);
  if (!live && !d.carrier.attached.length) return "";
  return `<div style="margin-top:10px; border-top:1px dashed var(--gray-300); padding-top:8px;">
    <div class="detail-line"><strong>📱 ลิงก์คนขับ</strong> <span class="muted">คนขับเปิดบนมือถือ ไม่ต้องมีบัญชี: ดูคิว/นำทาง · กดออกเดินทาง/ถึงแล้ว · แชร์ตำแหน่งทุก 30 วินาที — ออกลิงก์ใหม่แล้วลิงก์เดิมใช้ไม่ได้ทันที</span></div>
    ${live ? `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-trk-link="${k}" data-h="${esc(host)}">${d.carrier.driver_link_active ? "ออกลิงก์ใหม่" : "ออกลิงก์คนขับ"}</button>
      ${d.carrier.driver_link_active ? `<span class="muted" style="font-size:12px;">ใช้งานอยู่ (ออกเมื่อ ${dt(d.carrier.driver_link_created_at)})</span> <button type="button" class="btn btn-ghost btn-sm" data-trk-revoke="${k}" data-h="${esc(host)}">ยกเลิกลิงก์</button>` : ""}</div>
      <div data-trk-linkbox="${k}"></div>` : ""}
    <div class="detail-line" style="margin-top:6px;"><strong>📡 กล่อง GPS ติดรถ</strong> <span class="muted">ใช้ทะเบียนอุปกรณ์เดิมในพอร์ทัลโลจิสติกส์ · กล่องส่งข้อมูลมาที่ระบบเดิมได้เลย</span></div>
    ${d.carrier.attached.map((x) => `<div class="detail-line">✅ ${esc(x.name)}${x.last_seen_at ? ` · ล่าสุด ${dt(x.last_seen_at)}` : ""} <button type="button" class="btn btn-ghost btn-sm" data-trk-detach="${esc(x.device_id)}" data-t="${k}" data-h="${esc(host)}">ถอด</button></div>`).join("")}
    ${live ? (d.carrier.available.length ? `<div class="action-row"><select data-trk-dev="${k}" style="max-width:260px;">${d.carrier.available.map((x) => `<option value="${esc(x.device_id)}">${esc(x.name)}</option>`).join("")}</select>
      <button type="button" class="btn btn-ghost btn-sm" data-trk-attach="${k}" data-h="${esc(host)}">ผูกกับเที่ยวนี้</button></div>` : '<div class="muted" style="font-size:12.5px;">ไม่มีกล่องว่าง — เพิ่มที่พอร์ทัลโลจิสติกส์ (อุปกรณ์ติดตาม)</div>') : ""}
  </div>`;
}
async function loadSlots(tripId, host) {
  const box = document.querySelector(`[data-trk-slots="${CSS.escape(tripId)}"]`);
  const date = document.querySelector(`[data-trk-date="${CSS.escape(tripId)}"]`);
  if (!box || !date) return;
  try {
    const s = await API.get(`/ricetrade/transport/trips/${tripId}/dock-slots?date=${encodeURIComponent(date.value)}`);
    box.innerHTML = s.slots.length ? `<div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:4px;">${s.slots.map((x) => `
        <button type="button" class="btn btn-sm ${x.mine ? "btn-primary" : "btn-ghost"}" ${x.available ? `data-trk-book="${esc(tripId)}" data-s="${esc(x.start)}" data-h="${esc(host)}"` : "disabled"} title="${x.booked}/${x.capacity} คัน">
          ${esc(x.label)}–${hhmm(x.end)}<br><span style="font-size:11px;">${x.mine ? "คิวของเที่ยวนี้" : (x.booked >= x.capacity ? "เต็ม" : `ว่าง ${x.capacity - x.booked}/${x.capacity}`)}</span></button>`).join("")}</div>
        <div class="muted" style="font-size:12px;">ช่วงละ ${s.config.slot_minutes} นาที · รับ ${s.config.trucks_per_slot} คัน/ช่วง · จองล่วงหน้าอย่างน้อย ${s.config.lead_hours} ชม. · เลือกช่วงใหม่ = เลื่อนคิว</div>`
      : '<div class="muted" style="font-size:13px;">วันนี้จุดรับไม่เปิดรับสินค้า — เลือกวันอื่น</div>';
  } catch (err) { box.innerHTML = `<div class="muted">${esc(errText(err))}</div>`; }
}
function driverUrl(token) {
  return `${location.origin}${location.pathname.replace(/[^/]*$/, "")}driver.html#t=${token}`;
}
async function trkClick(e) {
  const g = (sel) => e.target.closest(sel);
  let b;
  if ((b = g("[data-trk-open]"))) { openTracking(b.dataset.h, b.dataset.trkOpen); return; }
  if ((b = g("[data-trk-close]"))) { const h = b.dataset.trkClose; TRK_OPEN[h] = null; document.querySelector(`[data-trk-host="${CSS.escape(h)}"]`).innerHTML = ""; return; }
  const reopen = (h, t) => async () => { TRK_OPEN[h] = null; await openTracking(h, t); };
  if ((b = g("[data-trk-book]"))) {
    const t = b.dataset.trkBook; const h = b.dataset.h;
    await run(b, () => API.post(`/ricetrade/transport/trips/${t}/dock-booking`, { slot_start: b.dataset.s }),
      (r) => `${r.rescheduled ? "เลื่อนคิว" : "จองคิว"}แล้ว ${dOnly(bkkDate(r.slot_start))} ${hhmm(r.slot_start)}–${hhmm(r.slot_end)}`, reopen(h, t));
  } else if ((b = g("[data-trk-unbook]"))) {
    const reason = prompt("เหตุผลที่ยกเลิกคิว (โรงงานจะเห็น)");
    if (!reason || !reason.trim()) return;
    await run(b, () => API.post(`/ricetrade/dock/bookings/${b.dataset.trkUnbook}/cancel`, { reason }), "ยกเลิกคิวแล้ว", reopen(b.dataset.h, b.dataset.t));
  } else if ((b = g("[data-trk-link]"))) {
    const t = b.dataset.trkLink;
    const r = await run(b, () => API.post(`/ricetrade/transport/trips/${t}/driver-link`, {}), "ออกลิงก์คนขับแล้ว — ส่งให้คนขับทาง LINE/SMS");
    if (r && r.token) {
      const url = driverUrl(r.token);
      const lb = document.querySelector(`[data-trk-linkbox="${CSS.escape(t)}"]`);
      lb.innerHTML = `<div style="background:#fff8e1; border:1px dashed #c9a227; border-radius:8px; padding:8px; margin-top:6px; font-size:13px;">
        <div class="muted">แสดงครั้งเดียว — คัดลอกส่งให้คนขับ</div><input type="text" readonly value="${esc(url)}" data-trk-url="${esc(t)}" style="width:100%; font-family:monospace; font-size:12px;">
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-trk-copy="${esc(t)}">คัดลอก</button>
        <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://line.me/R/msg/text/?${encodeURIComponent(`ลิงก์งานขนส่ง (เปิดบนมือถือ): ${url}`)}">ส่งทาง LINE</a></div></div>`;
    }
  } else if ((b = g("[data-trk-copy]"))) {
    const inp = document.querySelector(`[data-trk-url="${CSS.escape(b.dataset.trkCopy)}"]`);
    try { await navigator.clipboard.writeText(inp.value); toast("คัดลอกลิงก์แล้ว"); } catch (err) { inp.select(); toast("กด Ctrl+C เพื่อคัดลอก"); }
  } else if ((b = g("[data-trk-revoke]"))) {
    await run(b, () => API.post(`/ricetrade/transport/trips/${b.dataset.trkRevoke}/driver-link/revoke`, {}), "ยกเลิกลิงก์คนขับแล้ว", reopen(b.dataset.h, b.dataset.trkRevoke));
  } else if ((b = g("[data-trk-attach]"))) {
    const t = b.dataset.trkAttach;
    const dev = document.querySelector(`[data-trk-dev="${CSS.escape(t)}"]`).value;
    await run(b, () => API.post(`/ricetrade/transport/trips/${t}/devices`, { device_id: dev }), "ผูกกล่อง GPS กับเที่ยวนี้แล้ว", reopen(b.dataset.h, t));
  } else if ((b = g("[data-trk-detach]"))) {
    await run(b, () => API.post(`/ricetrade/transport/trips/${b.dataset.t}/devices/${b.dataset.trkDetach}/detach`, {}), "ถอดกล่องแล้ว", reopen(b.dataset.h, b.dataset.t));
  }
}
function trkChange(e) {
  const d = e.target.closest("[data-trk-date]");
  if (d) loadSlots(d.dataset.trkDate, Object.keys(TRK_OPEN).find((h) => TRK_OPEN[h] === d.dataset.trkDate));
}

// ---------------------------------------------------------------- หน้า "คิวลงสินค้า" (เจ้าของจุดรับ)
let DOCK_POINTS = [];
async function initDock() {
  const sel = document.getElementById("dkPoint");
  if (!sel) return;
  try {
    DOCK_POINTS = await API.get("/ricetrade/dock/points");
    const keep = sel.value;
    sel.innerHTML = DOCK_POINTS.length ? DOCK_POINTS.map((p) => `<option value="${esc(p.point_id)}">${esc(p.name)} — จ.${esc(p.province)}</option>`).join("")
      : '<option value="">— เพิ่มโรงงาน/จุดรับสินค้าก่อน —</option>';
    if (keep && DOCK_POINTS.some((p) => p.point_id === keep)) sel.value = keep;
    const dd = document.getElementById("dkDate");
    if (!dd.value) dd.value = trkToday();
    dockConfigForm();
    await loadDockBoard();
  } catch (err) { document.getElementById("dkBoard").innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function dockConfigForm() {
  const p = DOCK_POINTS.find((x) => x.point_id === document.getElementById("dkPoint").value);
  const box = document.getElementById("dkConfig");
  if (!p) { box.innerHTML = ""; return; }
  box.innerHTML = `<div class="form-grid">
      <div class="field"><label>ความยาวช่วงคิว</label><select id="dkSlot">${[15, 30, 45, 60, 90, 120, 180, 240].map((m) => `<option value="${m}"${m === p.slot_minutes ? " selected" : ""}>${m} นาที</option>`).join("")}</select></div>
      <div class="field"><label>รับรถได้ต่อช่วง (คัน)</label><input type="number" id="dkTrucks" min="1" max="30" value="${p.trucks_per_slot}"></div>
      <div class="field"><label>ต้องจองล่วงหน้า (ชั่วโมง)</label><input type="number" id="dkLead" min="0" max="72" value="${p.lead_hours}"></div>
      <div class="field"><label>รัศมีถือว่าถึงโรงงาน (เมตร)</label><input type="number" id="dkGeo" min="100" max="5000" step="50" value="${p.geofence_m}"></div>
      <div class="field"><label>ละติจูดจุดรับ</label><input type="number" id="dkLat" step="0.000001" value="${p.lat ?? ""}"></div>
      <div class="field"><label>ลองจิจูดจุดรับ</label><input type="number" id="dkLng" step="0.000001" value="${p.lng ?? ""}"></div>
      <div class="field"><label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" id="dkReq" style="width:auto;"${p.booking_required ? " checked" : ""}> รถต้องจองคิวก่อนออกเดินทาง</label></div>
    </div>
    <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="dkHere">📍 ใช้ตำแหน่งปัจจุบันเป็นพิกัดจุดรับ</button><button type="button" class="btn btn-primary btn-sm" id="dkSave">บันทึกการตั้งค่าคิว</button></div>
    <div class="muted" style="font-size:12px;">เวลารับของ ${esc(p.open_time)}–${esc(p.close_time)} น. (ตามข้อมูลจุดรับ) · พิกัดใช้คำนวณ ETA และบันทึกถึงโรงงานอัตโนมัติเมื่อรถเข้าในรัศมี</div>`;
}
async function loadDockBoard() {
  const el = document.getElementById("dkBoard");
  const pid = document.getElementById("dkPoint").value;
  if (!pid) { el.innerHTML = '<div class="empty-state">ยังไม่มีโรงงาน / จุดรับสินค้า</div>'; return; }
  try {
    const b = await API.get(`/ricetrade/dock/board?point_id=${encodeURIComponent(pid)}&date=${encodeURIComponent(document.getElementById("dkDate").value)}`);
    const s = b.stats;
    const row = (x) => [
      `<strong>${esc(x.order_no)} #${x.trip_seq}</strong><br><span class="muted">${esc(x.po_number || "")} · ${esc(x.commodity_name || "")}</span>`,
      `${esc(x.carrier_name || "")}<br><span class="muted">ผู้ขาย ${esc(x.supplier_name || "")}</span>`,
      `${x.vehicle ? esc(x.vehicle.plate) : "-"}<br><span class="muted">${x.driver ? `${esc(x.driver.name)} ${esc(x.driver.phone || "")}` : ""}</span>`,
      `${num(x.planned_tons)} ตัน`,
      `${badge(TRIP_STATUS, x.trip_status)}${x.last_position_at ? `<br><span class="muted" style="font-size:12px;">📡 ${hhmm(x.last_position_at)}</span>` : ""}`,
    ];
    const acts = (x) => {
      const bt = [`<button type="button" class="btn btn-ghost btn-sm" data-trk-open="${esc(x.trip_id)}" data-h="dock">📍</button>`];
      // L4: ผู้รับสินค้าให้คะแนนเที่ยวที่ถึงแล้ว
      if (typeof openRating === "function" && x.trip_status === "arrived") bt.push(`<button type="button" class="btn btn-ghost btn-sm" data-rate-open="${esc(x.trip_id)}" data-h="dock" title="ให้คะแนนผู้ขนส่ง">⭐</button>`);
      if (x.status === "booked") {
        bt.push(`<button type="button" class="btn btn-primary btn-sm" data-dk-act="check-in" data-b="${esc(x.booking_id)}">รถเข้า</button>`);
        if (new Date(x.slot_end) < new Date()) bt.push(`<button type="button" class="btn btn-decline btn-sm" data-dk-act="no-show" data-b="${esc(x.booking_id)}">ไม่มา</button>`);
        bt.push(`<button type="button" class="btn btn-ghost btn-sm" data-dk-cancel="${esc(x.booking_id)}">ยกเลิก</button>`);
      } else if (x.status === "checked_in") bt.push(`<button type="button" class="btn btn-primary btn-sm" data-dk-act="complete" data-b="${esc(x.booking_id)}">ลงเสร็จ</button>`);
      return `${badge(BK_STATUS, x.status)}${x.checked_in_at ? `<br><span class="muted" style="font-size:12px;">เข้า ${hhmm(x.checked_in_at)}${x.completed_at ? ` · เสร็จ ${hhmm(x.completed_at)}` : ""}</span>` : ""}${x.gate_note ? `<br><span class="muted" style="font-size:12px;">${esc(x.gate_note)}</span>` : ""}
        <div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:4px;">${bt.join("")}</div>`;
    };
    const rows = [];
    b.slots.forEach((sl) => {
      const used = sl.bookings.length;
      if (!used) rows.push([`<strong>${esc(sl.label)}</strong><br><span class="muted">ว่าง ${sl.capacity} คัน</span>`, '<span class="muted">-</span>', "", "", "", "", ""]);
      sl.bookings.forEach((x, i) => rows.push([i ? "" : `<strong>${esc(sl.label)}–${hhmm(sl.end)}</strong><br><span class="muted">${used}/${sl.capacity} คัน</span>`, ...row(x), acts(x)]));
    });
    b.orphan.forEach((x) => rows.push([`<strong>${hhmm(x.slot_start)}</strong><br><span class="muted">นอกตารางปัจจุบัน</span>`, ...row(x), acts(x)]));
    el.innerHTML = `
      <div class="stat-grid" style="display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:8px; margin-bottom:10px;">
        ${trkKpi(`${num(s.booked, 0)} คัน`, `จองคิว · ${num(s.tons)} ตัน`)}${trkKpi(`${num(s.checked_in, 0)}`, `รถเข้าแล้ว · ตรงเวลา ${num(s.on_time, 0)}`)}
        ${trkKpi(`${num(s.completed, 0)}`, "ลงสินค้าเสร็จ")}${trkKpi(s.avg_turnaround_min != null ? `${num(s.avg_turnaround_min, 0)} นาที` : "-", "เวลาเฉลี่ยในโรงงาน (เข้า → เสร็จ)")}
        ${trkKpi(`${num(s.no_show, 0)}`, "ไม่มาตามนัด")}
      </div>
      ${b.slots.length || b.orphan.length ? table(["ช่วงเวลา", "คำสั่งขนส่ง", "ผู้ขนส่ง", "รถ / คนขับ", "ตัน", "สถานะรถ", "คิว"], rows) : '<div class="empty-state">วันนี้จุดรับไม่เปิดรับสินค้า</div>'}
      <div class="section-title" style="font-size:15px; margin-top:14px;">🚚 รถที่กำลังมาโดยไม่มีคิว (${b.unbooked.length})</div>
      ${b.unbooked.length ? table(["คำสั่งขนส่ง", "ผู้ขนส่ง", "รถ / คนขับ", "ตัน", "สถานะรถ", ""], b.unbooked.map((x) => [...row(x), `<button type="button" class="btn btn-ghost btn-sm" data-trk-open="${esc(x.trip_id)}" data-h="dock">📍 ติดตาม</button>`]))
        : '<div class="muted" style="font-size:13px;">ไม่มี</div>'}
      <div data-trk-host="dock"></div><div data-rate-host="dock"></div>`;
    TRK_OPEN.dock = null;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
async function dockClick(e) {
  const a = e.target.closest("[data-dk-act]");
  const c = e.target.closest("[data-dk-cancel]");
  if (e.target.closest("#dkSave")) {
    const v = (id) => document.getElementById(id).value.trim();
    const pid = v("dkPoint");
    await run(e.target.closest("#dkSave"), () => API.put(`/ricetrade/dock/points/${pid}/config`, {
      slot_minutes: Number(v("dkSlot")), trucks_per_slot: Number(v("dkTrucks")), lead_hours: Number(v("dkLead")), geofence_m: Number(v("dkGeo")),
      booking_required: document.getElementById("dkReq").checked, lat: v("dkLat") || null, lng: v("dkLng") || null,
    }), "บันทึกการตั้งค่าคิวแล้ว", initDock);
  } else if (e.target.closest("#dkHere")) {
    if (!navigator.geolocation) { toast("อุปกรณ์นี้ไม่รองรับตำแหน่ง", true); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      document.getElementById("dkLat").value = p.coords.latitude.toFixed(6); document.getElementById("dkLng").value = p.coords.longitude.toFixed(6);
      toast("ใส่พิกัดแล้ว — กดบันทึก");
    }, () => toast("ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง", true), { enableHighAccuracy: true, timeout: 20000 });
  } else if (a) {
    const act = a.dataset.dkAct;
    const note = act === "check-in" ? (prompt("หมายเหตุที่ประตู (เช่น ช่องลงสินค้า) — เว้นว่างได้") || "") : "";
    await run(a, () => API.post(`/ricetrade/dock/bookings/${a.dataset.b}/${act}`, { note }), { "check-in": "บันทึกรถเข้าแล้ว", complete: "บันทึกลงสินค้าเสร็จแล้ว", "no-show": "บันทึกไม่มาตามนัดแล้ว" }[act], loadDockBoard);
  } else if (c) {
    const reason = prompt("เหตุผลที่ยกเลิกคิว (ผู้ขนส่งจะเห็น)");
    if (!reason || !reason.trim()) return;
    await run(c, () => API.post(`/ricetrade/dock/bookings/${c.dataset.dkCancel}/cancel`, { reason }), "ยกเลิกคิวแล้ว", loadDockBoard);
  }
}

(function wireTracking() {
  document.addEventListener("click", trkClick);
  document.addEventListener("change", trkChange);
  const dk = document.getElementById("dockPage");
  if (dk) {
    dk.addEventListener("click", dockClick);
    document.getElementById("dkPoint").addEventListener("change", () => { dockConfigForm(); loadDockBoard(); });
    document.getElementById("dkDate").addEventListener("change", loadDockBoard);
  }
}());
