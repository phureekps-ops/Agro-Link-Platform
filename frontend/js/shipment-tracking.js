/**
 * หน้าติดตามเที่ยวขนส่ง (GPS + อุณหภูมิ) — ใช้ร่วมกันระหว่างพอร์ทัลสหกรณ์ (coop/shipment-track.html)
 * และพอร์ทัลผู้ขนส่ง (logistics/track.html) · backend: routes/logisticsTracking.js
 *
 *   AgroLinkTracking.mount(el, { api, base, shipmentId, canSetRange })
 *     api  = { get(path), post(path, body) } ของพอร์ทัลนั้น
 *     base = '/coop/logistics' หรือ '/logistics'
 */
/* global L */
(function () {
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 1) => (v == null ? "-" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: d }));
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
  const hm = (v) => new Date(v).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" });
  const STATUS = { Pending: "รอออกเดินทาง", InTransit: "กำลังเดินทาง", Delivered: "ส่งมอบแล้ว", Cancelled: "ยกเลิก" };
  const KIND = { gps: "GPS", temperature: "อุณหภูมิ", gps_temperature: "GPS + อุณหภูมิ" };
  const SRC = { device: "อุปกรณ์", manual: "กรอกเอง", file: "ไฟล์ logger", driver_app: "มือถือคนขับ" };
  const VERDICT = {
    ok: ['<span class="trk-pill ok">อยู่ในเกณฑ์</span>', ""],
    excursion: ['<span class="trk-pill bad">นอกเกณฑ์</span>', ""],
    no_range: ['<span class="trk-pill unk">ยังไม่ตั้งเกณฑ์</span>', ""],
    no_data: ['<span class="trk-pill unk">ยังไม่มีข้อมูล</span>', ""],
  };
  const ERR = {
    shipment_not_in_transit: "เที่ยวนี้ยังไม่ออกเดินทางหรือส่งมอบแล้ว",
    shipment_not_dispatched: "เที่ยวนี้ยังไม่ออกเดินทาง",
    recorded_at_outside_shipment: "เวลาที่ระบุอยู่นอกช่วงของเที่ยวนี้",
    duplicate_file: "ไฟล์นี้อัปโหลดเข้าเที่ยวนี้แล้ว",
    csv_columns_not_found: "ไม่พบคอลัมน์เวลาและอุณหภูมิในไฟล์",
    no_readings_in_shipment_window: "ไม่มีค่าที่วัดอยู่ในช่วงเวลาของเที่ยวนี้",
    invalid_temperature_range: "ช่วงอุณหภูมิไม่ถูกต้อง (ต่ำสุดต้องน้อยกว่าสูงสุด)",
    cold_chain_locked: "แก้เกณฑ์ไม่ได้หลังส่งมอบแล้ว",
    device_in_use: "อุปกรณ์นี้ผูกกับเที่ยวอื่นที่ยังไม่ปิดอยู่",
    device_already_attached: "อุปกรณ์นี้ผูกกับเที่ยวนี้แล้ว",
    shipment_closed: "เที่ยวนี้ปิดแล้ว",
    missing_required_fields: "กรอกข้อมูลไม่ครบ",
    invalid_temperature: "ค่าอุณหภูมิไม่ถูกต้อง",
    file_too_large: "ไฟล์ใหญ่เกิน 2 MB",
  };
  const errText = (e) => ERR[e && e.message] || (e && e.body && e.body.detail) || (e && e.message) || "เกิดข้อผิดพลาด";

  const STYLE = `
  .trk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:10px 0}
  .trk-kpi{background:#f6faf6;border-radius:12px;padding:10px 12px}.trk-kpi b{display:block;font-size:18px;color:#1b3a1f}.trk-kpi span{font-size:12px;color:#6b7a70}
  .trk-card{background:#fff;border-radius:14px;box-shadow:0 2px 10px rgba(27,58,31,.08);padding:16px;margin-bottom:14px}
  .trk-card h3{margin:0 0 8px;font-size:15.5px;color:#1b3a1f}
  .trk-note{font-size:12.5px;color:#6b7a70;margin:4px 0 8px}
  .trk-map{height:340px;border-radius:12px;background:#eef1ee}
  .trk-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0}
  .trk-row input,.trk-row select{padding:8px 10px;border:1px solid #cfd8d1;border-radius:9px;font:inherit;min-width:0}
  .trk-btn{background:#2e7d32;color:#fff;border:0;border-radius:9px;padding:8px 14px;font:inherit;font-weight:600;cursor:pointer}
  .trk-btn.ghost{background:#eef1ee;color:#1b3a1f}.trk-btn.warn{background:#a1261d}
  .trk-pill{display:inline-block;font-size:12px;font-weight:600;padding:2px 9px;border-radius:99px}
  .trk-pill.ok{background:#ddf3e4;color:#1f6b38}.trk-pill.bad{background:#fde8e6;color:#a1261d}.trk-pill.unk{background:#eef1ee;color:#6b7a70}
  .trk-table{width:100%;border-collapse:collapse;font-size:13px}.trk-table th{text-align:left;font-size:12px;color:#6b7a70;font-weight:600;padding:6px;border-bottom:1px solid #dfe5e0}.trk-table td{padding:6px;border-bottom:1px solid #f0f3f0}
  .trk-key{font-family:ui-monospace,Menlo,Consolas,monospace;background:#fff8e1;border:1px dashed #c9a227;border-radius:8px;padding:8px;word-break:break-all;margin-top:6px}
  .trk-msg{font-size:13px;margin-top:6px}.trk-msg.err{color:#a1261d}.trk-msg.ok{color:#1f6b38}
  .trk-share{border:2px solid #2e7d32;border-radius:12px;padding:12px;background:#f4fbf4}
  .trk-chart text{font-size:11px;fill:#6b7a70}
  `;

  function tempChart(series, range, width) {
    if (!series.length) return '<p class="trk-note">ยังไม่มีค่าอุณหภูมิ</p>';
    const W = Math.max(300, Math.min(720, Math.round(width || 720))); const H = W < 500 ? 200 : 220; const P = { l: 40, r: 12, t: 12, b: 26 };
    const xs = series.map((s) => new Date(s[0]).getTime()); const vs = series.map((s) => s[1]);
    let lo = Math.min(...vs); let hi = Math.max(...vs);
    if (range) { if (range.min != null) lo = Math.min(lo, range.min); if (range.max != null) hi = Math.max(hi, range.max); }
    lo = Math.floor(lo - 1); hi = Math.ceil(hi + 1);
    const x0 = Math.min(...xs); const x1 = Math.max(...xs) || x0 + 1;
    const X = (t) => P.l + ((t - x0) / Math.max(1, x1 - x0)) * (W - P.l - P.r);
    const Y = (v) => P.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - P.t - P.b);
    const out = (v) => range && ((range.min != null && v < range.min) || (range.max != null && v > range.max));
    const band = range && (range.min != null || range.max != null)
      ? `<rect x="${P.l}" y="${Y(range.max != null ? range.max : hi)}" width="${W - P.l - P.r}" height="${Math.max(0, Y(range.min != null ? range.min : lo) - Y(range.max != null ? range.max : hi))}" fill="#2e7d32" fill-opacity="0.08"/>`
        + (range.max != null ? `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(range.max)}" y2="${Y(range.max)}" stroke="#a1261d" stroke-dasharray="4 4"/>` : "")
        + (range.min != null ? `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(range.min)}" y2="${Y(range.min)}" stroke="#1565c0" stroke-dasharray="4 4"/>` : "")
      : "";
    const ticks = []; const step = Math.max(1, Math.round((hi - lo) / 5));
    for (let v = lo; v <= hi; v += step) ticks.push(`<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#eef1ee"/><text x="${P.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}°</text>`);
    const xt = (W < 500 ? [0, 1] : [0, 0.5, 1]).map((f) => { const t = x0 + f * (x1 - x0); return `<text x="${X(t)}" y="${H - 6}" text-anchor="${f === 0 ? "start" : f === 1 ? "end" : "middle"}">${dt(t)}</text>`; });
    // เส้น = ค่าจากอุปกรณ์/ไฟล์ logger (ต่อเนื่อง) · ค่าที่กรอกเองแสดงเป็นจุด ไม่ต่อเส้น
    const cont = series.filter((s) => s[2] !== "manual");
    const path = cont.map((s, i) => `${i ? "L" : "M"}${X(new Date(s[0]).getTime()).toFixed(1)} ${Y(s[1]).toFixed(1)}`).join("");
    const dots = series.filter((s) => out(s[1]) || s[2] === "manual").map((s) => `<circle cx="${X(new Date(s[0]).getTime())}" cy="${Y(s[1])}" r="${out(s[1]) ? 3.5 : 2.5}" fill="${out(s[1]) ? "#a1261d" : (s[2] === "manual" ? "#c9a227" : "#2e7d32")}"><title>${dt(s[0])} · ${s[1]}°C · ${SRC[s[2]] || s[2]}</title></circle>`);
    return `<svg class="trk-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟอุณหภูมิระหว่างขนส่ง" style="width:100%;height:auto">${ticks.join("")}${band}<path d="${path}" fill="none" stroke="#2e7d32" stroke-width="1.6"/>${dots.join("")}${xt.join("")}</svg>
      <p class="trk-note">เส้นประแดง = สูงสุดที่ยอมรับ · เส้นประน้ำเงิน = ต่ำสุด · จุดแดง = นอกเกณฑ์ · จุดเหลือง = กรอกเอง</p>`;
  }

  let leafletReady = null;
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletReady) return leafletReady;
    leafletReady = new Promise((resolve, reject) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css);
      const js = document.createElement("script"); js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; js.onload = resolve; js.onerror = reject; document.head.appendChild(js);
    });
    return leafletReady;
  }

  function mount(el, opts) {
    const { api, base, shipmentId, canSetRange } = opts; // opts.driverFirst: การ์ดแชร์ตำแหน่งอยู่บนสุด (พอร์ทัลผู้ขนส่ง)
    const S = `${base}/shipments/${encodeURIComponent(shipmentId)}`;
    if (!document.getElementById("trk-style")) { const st = document.createElement("style"); st.id = "trk-style"; st.textContent = STYLE; document.head.appendChild(st); }
    let data = null; let map = null; let share = null;
    const msg = (id, text, ok) => { const m = el.querySelector(`#${id}`); if (m) { m.className = `trk-msg ${ok ? "ok" : "err"}`; m.textContent = text; } };

    async function load() {
      try { data = await api.get(`${S}/tracking`); } catch (e) { el.innerHTML = `<div class="trk-card">โหลดข้อมูลไม่ได้: ${esc(errText(e))}</div>`; return; }
      render();
    }

    function render() {
      const s = data.shipment; const g = data.summary.gps; const tc = data.summary.temperature;
      const range = s.temp_min_c != null || s.temp_max_c != null ? { min: s.temp_min_c != null ? Number(s.temp_min_c) : null, max: s.temp_max_c != null ? Number(s.temp_max_c) : null } : null;
      const rangeTxt = range ? (range.min != null && range.max != null ? `${range.min}–${range.max}°C` : (range.min != null ? `≥ ${range.min}°C` : `≤ ${range.max}°C`)) : "ไม่ได้ตั้ง";
      const live = s.status === "InTransit";
      const free = data.my_devices.filter((d) => !d.in_use);
      const shareCard = live ? `<div class="trk-card trk-share"><h3>📱 แชร์ตำแหน่งจากมือถือคนขับ</h3>
          <p class="trk-note">เปิดหน้านี้บนมือถือของคนขับ กดเริ่ม แล้ววางหน้าจอไว้ระหว่างขับ ระบบส่งตำแหน่งทุก 30 วินาที (ถ้าสัญญาณหลุดจะเก็บไว้ส่งรอบถัดไป)</p>
          <div class="trk-row"><input id="trkDriver" placeholder="ชื่อคนขับ" value="${esc(localStorage.getItem("agrolink_driver_name") || "")}"><button class="trk-btn" id="trkShare">${share ? "หยุดแชร์ตำแหน่ง" : "เริ่มแชร์ตำแหน่ง"}</button></div>
          <div class="trk-msg" id="trkShareMsg">${share ? esc(share.status) : ""}</div></div>` : "";
      el.innerHTML = `
        ${opts.driverFirst ? shareCard : ""}
        <div class="trk-card">
          <h3>สรุปเที่ยวนี้ <span class="trk-pill unk">${esc(STATUS[s.status] || s.status)}</span> ${VERDICT[tc.verdict][0]}</h3>
          <div class="trk-grid">
            <div class="trk-kpi"><b>${num(g.distance_km)} กม.</b><span>ระยะทางจาก GPS (${g.points} จุด)</span></div>
            <div class="trk-kpi"><b>${g.last ? dt(g.last.at) : "-"}</b><span>ตำแหน่งล่าสุด${g.last && g.last.speed_kmh != null ? ` · ${num(g.last.speed_kmh, 0)} กม./ชม.` : ""}</span></div>
            <div class="trk-kpi"><b>${tc.readings ? `${num(tc.min)} – ${num(tc.max)}°C` : "-"}</b><span>อุณหภูมิต่ำสุด–สูงสุด (เฉลี่ย ${num(tc.avg)}°C · ${tc.readings} ค่า)</span></div>
            <div class="trk-kpi"><b>${esc(rangeTxt)}</b><span>เกณฑ์ที่ต้องรักษา</span></div>
            <div class="trk-kpi"><b>${tc.minutes_out_of_range} นาที</b><span>เวลาที่อยู่นอกเกณฑ์</span></div>
            <div class="trk-kpi"><b>${tc.data_gaps}</b><span>ช่วงที่ไม่มีข้อมูลเกิน 30 นาที</span></div>
          </div>
          ${tc.excursions.length ? `<p class="trk-note"><b>ช่วงนอกเกณฑ์:</b> ${tc.excursions.map((x) => `${dt(x.from)}–${hm(x.to)} ${x.kind === "high" ? "สูงสุด" : "ต่ำสุด"} ${x.peak}°C (${x.minutes} นาที)`).join(" · ")}</p>` : ""}
          <p class="trk-note">นับเฉพาะช่วงตั้งแต่ออกเดินทางถึงส่งมอบ · ค่านอกเกณฑ์ครั้งแรกจะเปิดรายการข้อยกเว้น "อุณหภูมิ" ให้อัตโนมัติ</p>
        </div>
        ${opts.driverFirst ? "" : shareCard}
        <div class="trk-card"><h3>🗺️ เส้นทาง</h3>${data.track.length ? '<div class="trk-map" id="trkMap"></div>' : '<p class="trk-note">ยังไม่มีตำแหน่ง — ผูกกล่อง GPS หรือแชร์ตำแหน่งจากมือถือคนขับระหว่างเดินทาง</p>'}</div>
        <div class="trk-card"><h3>🌡️ อุณหภูมิระหว่างขนส่ง</h3>${tempChart(data.temperatures, range, el.clientWidth - 34)}
          ${canSetRange && ["Pending", "InTransit"].includes(s.status) ? `<div class="trk-row"><b style="font-size:13px">ตั้งเกณฑ์:</b><input id="trkMin" type="number" step="0.1" placeholder="ต่ำสุด °C" value="${s.temp_min_c ?? ""}" style="width:110px"><input id="trkMax" type="number" step="0.1" placeholder="สูงสุด °C" value="${s.temp_max_c ?? ""}" style="width:110px"><input id="trkSetBy" placeholder="ผู้ตั้ง"><button class="trk-btn" id="trkRange">บันทึกเกณฑ์</button></div><div class="trk-msg" id="trkRangeMsg"></div>
            <p class="trk-note">ตัวอย่าง: ผักผลไม้สด 2–8°C · เนื้อสัตว์แช่เย็น 0–4°C · แช่แข็ง ≤ -18°C (ปล่อยช่องต่ำสุดว่าง)</p>` : ""}
          ${["InTransit", "Delivered"].includes(s.status) ? `
          <div class="trk-row"><b style="font-size:13px">กรอกค่าที่อ่านได้:</b><input id="trkT" type="number" step="0.1" placeholder="°C" style="width:90px"><input id="trkTBy" placeholder="ผู้บันทึก" value="${esc(localStorage.getItem("agrolink_driver_name") || "")}"><input id="trkTNote" placeholder="หมายเหตุ (ไม่บังคับ)"><button class="trk-btn" id="trkTemp">บันทึก</button></div><div class="trk-msg" id="trkTempMsg"></div>
          <div class="trk-row"><b style="font-size:13px">ไฟล์ data logger (.csv):</b><input id="trkFile" type="file" accept=".csv,.txt"><input id="trkUpBy" placeholder="ผู้อัปโหลด"><button class="trk-btn ghost" id="trkUp">อัปโหลด</button></div><div class="trk-msg" id="trkUpMsg"></div>
          <p class="trk-note">ไฟล์ต้องมีคอลัมน์เวลา (เช่น 29/11/2569 08:30 หรือ 2026-11-29 08:30) และคอลัมน์อุณหภูมิ °C · เวลาที่ไม่ระบุเขตเวลาถือเป็นเวลาไทย</p>` : ""}
          ${data.uploads.length ? `<table class="trk-table"><tr><th>ไฟล์</th><th>ค่าที่รับ</th><th>ข้าม</th><th>โดย</th><th>เมื่อ</th></tr>${data.uploads.map((u) => `<tr><td>${esc(u.file_name || "-")}</td><td>${u.accepted_count}</td><td>${u.skipped_count}</td><td>${esc(u.uploaded_by)}</td><td>${dt(u.uploaded_at)}</td></tr>`).join("")}</table>` : ""}
          ${data.manual_temperatures.length ? `<table class="trk-table" style="margin-top:8px"><tr><th>เวลา</th><th>°C</th><th>ผู้บันทึก</th><th>หมายเหตุ</th></tr>${data.manual_temperatures.map((m) => `<tr><td>${dt(m.recorded_at)}</td><td>${m.temp_c}</td><td>${esc(m.recorded_by || "-")}</td><td>${esc(m.note || "")}</td></tr>`).join("")}</table>` : ""}
        </div>
        <div class="trk-card"><h3>📡 อุปกรณ์ที่ผูกกับเที่ยวนี้</h3>
          ${data.devices.length ? `<table class="trk-table"><tr><th>ชื่อ</th><th>ชนิด</th><th>ส่งข้อมูลล่าสุด</th><th>ผูกเมื่อ</th><th></th></tr>${data.devices.map((d) => `<tr><td>${esc(d.name)}</td><td>${KIND[d.device_kind]}</td><td>${dt(d.last_seen_at)}</td><td>${dt(d.attached_at)}${d.detached_at ? ` · ถอด ${dt(d.detached_at)}` : ""}</td><td>${!d.detached_at && data.my_devices.some((m) => m.device_id === d.device_id) ? `<button class="trk-btn ghost" data-detach="${d.device_id}">ถอด</button>` : ""}</td></tr>`).join("")}</table>` : '<p class="trk-note">ยังไม่มีอุปกรณ์</p>'}
          ${["Pending", "InTransit"].includes(s.status) ? `
          <div class="trk-row">${free.length ? `<select id="trkDev">${free.map((d) => `<option value="${d.device_id}">${esc(d.name)} (${KIND[d.device_kind]})</option>`).join("")}</select><input id="trkAttBy" placeholder="ผู้ผูก"><button class="trk-btn" id="trkAttach">ผูกกับเที่ยวนี้</button>` : '<span class="trk-note">ยังไม่มีอุปกรณ์ขององค์กรที่ว่าง — ลงทะเบียนอุปกรณ์ใหม่ด้านล่าง</span>'}</div><div class="trk-msg" id="trkAttMsg"></div>
          <details style="margin-top:8px"><summary style="cursor:pointer;font-size:13.5px">+ ลงทะเบียนอุปกรณ์ใหม่</summary>
            <div class="trk-row"><input id="trkNewName" placeholder="ชื่อ เช่น กล่องรถ 70-1234"><select id="trkNewKind"><option value="gps_temperature">GPS + อุณหภูมิ</option><option value="gps">GPS อย่างเดียว</option><option value="temperature">อุณหภูมิอย่างเดียว</option></select><input id="trkNewSn" placeholder="เลขเครื่อง (ไม่บังคับ)"><input id="trkNewBy" placeholder="ผู้ลงทะเบียน"><button class="trk-btn" id="trkNew">ลงทะเบียน</button></div>
            <div id="trkNewOut"></div>
            <p class="trk-note">อุปกรณ์ส่งข้อมูลด้วย HTTP POST ไปที่ <code>/logistics-iot/readings</code> พร้อม header <code>X-Device-Key</code> · เนื้อหา JSON เช่น <code>{"lat":14.88,"lng":103.49,"speed_kmh":62,"temp_c":4.2,"recorded_at":"2026-11-29T08:30:00+07:00"}</code> หรือส่งเป็นชุด <code>{"readings":[...]}</code> ได้ครั้งละ 500 ค่า · อุปกรณ์จะถูกถอดอัตโนมัติเมื่อเที่ยวส่งมอบแล้ว</p>
          </details>` : ""}
        </div>`;
      wire();
      if (data.track.length) drawMap();
    }

    async function drawMap() {
      try { await loadLeaflet(); } catch (e) { const m = el.querySelector("#trkMap"); if (m) m.textContent = "โหลดแผนที่ไม่ได้"; return; }
      const box = el.querySelector("#trkMap"); if (!box) return;
      if (map) { map.remove(); map = null; }
      map = L.map(box, { scrollWheelZoom: false });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map);
      const pts = data.track.map((p) => [p[0], p[1]]);
      const line = L.polyline(pts, { color: "#2e7d32", weight: 4 }).addTo(map);
      L.circleMarker(pts[0], { radius: 6, color: "#1565c0" }).addTo(map).bindTooltip(`เริ่ม ${dt(data.track[0][2])}`);
      const last = data.track[data.track.length - 1];
      L.circleMarker([last[0], last[1]], { radius: 8, color: "#a1261d", fillOpacity: 0.8 }).addTo(map).bindTooltip(`ล่าสุด ${dt(last[2])}`);
      map.fitBounds(line.getBounds(), { padding: [20, 20], maxZoom: 15 });
    }

    function wire() {
      const on = (id, fn) => { const b = el.querySelector(`#${id}`); if (b) b.onclick = fn; };
      const val = (id) => { const i = el.querySelector(`#${id}`); return i ? i.value.trim() : ""; };
      on("trkRange", async () => {
        try { await api.post(`${S}/cold-chain`, { temp_min_c: val("trkMin") === "" ? null : Number(val("trkMin")), temp_max_c: val("trkMax") === "" ? null : Number(val("trkMax")), set_by: val("trkSetBy") }); await load(); } catch (e) { msg("trkRangeMsg", errText(e)); }
      });
      on("trkTemp", async () => {
        try {
          const r = await api.post(`${S}/temperatures`, { temp_c: val("trkT") === "" ? null : Number(val("trkT")), recorded_by: val("trkTBy"), note: val("trkTNote") || undefined });
          await load(); msg("trkTempMsg", r.exception_id ? "บันทึกแล้ว — ค่านี้นอกเกณฑ์ ระบบเปิดรายการข้อยกเว้นอุณหภูมิให้แล้ว" : "บันทึกแล้ว", !r.exception_id);
        } catch (e) { msg("trkTempMsg", errText(e)); }
      });
      on("trkUp", async () => {
        const f = el.querySelector("#trkFile").files[0];
        if (!f) { msg("trkUpMsg", "เลือกไฟล์ก่อน"); return; }
        try {
          const csv = await f.text();
          const r = await api.post(`${S}/temperatures/upload`, { file_name: f.name, csv, uploaded_by: val("trkUpBy") });
          await load(); msg("trkUpMsg", `รับ ${r.accepted} ค่า จาก ${r.total_rows} แถว${r.outside_window ? ` (นอกช่วงเที่ยว ${r.outside_window})` : ""}${r.exception_id ? " · พบค่านอกเกณฑ์ เปิดข้อยกเว้นแล้ว" : ""}`, true);
        } catch (e) { msg("trkUpMsg", errText(e)); }
      });
      on("trkAttach", async () => {
        try { await api.post(`${S}/devices`, { device_id: val("trkDev"), attached_by: val("trkAttBy") }); await load(); } catch (e) { msg("trkAttMsg", errText(e)); }
      });
      el.querySelectorAll("[data-detach]").forEach((b) => { b.onclick = async () => { try { await api.post(`${S}/devices/${b.dataset.detach}/detach`, {}); await load(); } catch (e) { alert(errText(e)); } }; });
      on("trkNew", async () => {
        try {
          const d = await api.post(`${base}/tracking-devices`, { name: val("trkNewName"), device_kind: val("trkNewKind"), serial_no: val("trkNewSn") || undefined, created_by: val("trkNewBy") });
          const out = el.querySelector("#trkNewOut");
          await load();
          const o2 = el.querySelector("#trkNewOut") || out;
          const det = o2.closest("details"); if (det) det.open = true;
          o2.innerHTML = `<div class="trk-msg ok">ลงทะเบียน "${esc(d.name)}" แล้ว — คัดลอกรหัสนี้ไปตั้งในอุปกรณ์ <b>แสดงครั้งเดียว</b></div><div class="trk-key">${esc(d.api_key)}</div>`;
        } catch (e) { const o = el.querySelector("#trkNewOut"); o.innerHTML = `<div class="trk-msg err">${esc(errText(e))}</div>`; }
      });
      on("trkShare", () => (share ? stopShare() : startShare()));
    }

    // ------------------------------------------------ แชร์ตำแหน่งจากมือถือ
    function startShare() {
      const name = el.querySelector("#trkDriver").value.trim();
      if (!name) { msg("trkShareMsg", "ใส่ชื่อคนขับก่อน"); return; }
      if (!navigator.geolocation) { msg("trkShareMsg", "อุปกรณ์นี้ไม่รองรับ GPS"); return; }
      try { localStorage.setItem("agrolink_driver_name", name); } catch (e) { /* ignore */ }
      share = { name, queue: [], lastSent: 0, status: "กำลังขอสิทธิ์ใช้ตำแหน่ง…", wake: null };
      share.watch = navigator.geolocation.watchPosition((p) => {
        share.queue.push({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy), speed_kmh: p.coords.speed != null ? Math.round(p.coords.speed * 3.6) : undefined, recorded_at: new Date(p.timestamp).toISOString() });
        if (share.queue.length > 200) share.queue.splice(0, share.queue.length - 200);
        if (Date.now() - share.lastSent > 30000) flush();
      }, (err) => { share.status = err.code === 1 ? "ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง — เปิดสิทธิ์ตำแหน่งให้เบราว์เซอร์" : "หาตำแหน่งไม่ได้ชั่วคราว"; paint(); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 60000 });
      share.timer = setInterval(flush, 30000);
      if (navigator.wakeLock) navigator.wakeLock.request("screen").then((w) => { if (share) share.wake = w; }).catch(() => {});
      paint();
    }
    async function flush() {
      if (!share || !share.queue.length || share.busy) return;
      share.busy = true; const batch = share.queue.splice(0, 200);
      try {
        const r = await api.post(`${S}/positions`, { positions: batch, recorded_by: share.name });
        share.lastSent = Date.now(); share.status = `ส่งตำแหน่งล่าสุด ${hm(share.lastSent)} น. (${r.accepted} จุด)`;
      } catch (e) {
        if (e && e.message === "shipment_not_in_transit") { share.status = "เที่ยวนี้ส่งมอบแล้ว หยุดแชร์ตำแหน่ง"; stopShare(true); return; }
        share.queue.unshift(...batch); share.status = `ส่งไม่สำเร็จ จะลองใหม่ (ค้าง ${share.queue.length} จุด)`;
      } finally { if (share) share.busy = false; paint(); }
    }
    function stopShare(keepMsg) {
      if (!share) return;
      navigator.geolocation.clearWatch(share.watch); clearInterval(share.timer);
      if (share.wake) share.wake.release().catch(() => {});
      const last = share.status; share = null;
      load().then(() => { if (keepMsg) msg("trkShareMsg", last); });
    }
    function paint() {
      const b = el.querySelector("#trkShare"); if (b) b.textContent = share ? "หยุดแชร์ตำแหน่ง" : "เริ่มแชร์ตำแหน่ง";
      const m = el.querySelector("#trkShareMsg"); if (m && share) { m.className = "trk-msg ok"; m.textContent = share.status; }
    }
    window.addEventListener("beforeunload", (e) => { if (share && share.queue.length) { e.preventDefault(); e.returnValue = ""; } });

    load();
    return { reload: load };
  }

  window.AgroLinkTracking = { mount };
}());
