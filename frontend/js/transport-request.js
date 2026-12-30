// เรียกรถขนส่ง (Transport Network ระยะ 1 ส่วนที่ 2 · backend /transport-network/jobs · grant_transport_network_p2.sql)
// ใช้ร่วมกันทุกพอร์ทัล: AgroLinkTransportRequest.mount(el, { api: <AgroLinkAPI | AgroLinkCoopAPI | ...>, trackPage: "transport-track.html" })
// ปักหมุดต้นทาง/ปลายทาง (หรือพิมพ์พิกัด) → ระบบคำนวณราคาจากระยะทางถนน → ยืนยันเรียกรถ → ติดตามรถ คนขับ เวลาถึงโดยประมาณ
// ค่าขนส่งจ่ายตรงให้ผู้ขนส่ง (ผู้เรียกรถ หรือ ผู้รับสินค้าจ่าย · โอน หรือ เงินสดให้คนขับ) — AgroLink ไม่ถือเงิน
(function () {
  const HERE = (document.currentScript && document.currentScript.src) || "js/transport-request.js";
  const CARGO = { seafood: "อาหารทะเล", chicken: "ไก่สด/ชิ้นส่วนไก่", pork: "เนื้อหมู", vegetable_fruit: "ผักและผลไม้", frozen: "อาหารแช่แข็ง",
    rice_produce: "ข้าวสาร/สินค้าเกษตร", fertilizer_input: "ปุ๋ย/วัสดุการเกษตร", drinking_water: "น้ำดื่ม", ice: "น้ำแข็ง", building: "วัสดุก่อสร้าง", other: "อื่น ๆ" };
  const COLD = ["seafood", "chicken", "pork", "frozen"];
  const TEMP_AT = { picked_up: "รับสินค้า", in_transit: "ออกเดินทาง", delivered: "ส่งถึง" };
  const STATUS = { open: ["รอผู้ขนส่งรับงาน", "status-pending"], assigned: ["ได้ผู้ขนส่งแล้ว", "status-active"], picked_up: ["รับสินค้าแล้ว", "status-active"],
    in_transit: ["กำลังขนส่ง", "status-active"], delivered: ["ส่งถึงแล้ว — รอยืนยันรับ", "status-approved"], completed: ["เสร็จสิ้น", "status-approved"],
    cancelled: ["ยกเลิกแล้ว", "status-declined"] };
  const UNIT = { per_trip: "ต่อเที่ยว", per_hour: "ต่อชั่วโมง", per_ton: "ต่อตัน", per_stop: "ต่อจุดส่ง" };
  const ERR = {
    invalid_cover_request: "ตรวจมูลค่า บริษัทประกัน ความยินยอม และช่วงรับสินค้า ใช้ได้กับงานจุดเดียวที่ไม่มีสัญญาหรือหัวลาก",
    insured_no_merge: "งานประกันรายเที่ยวต้องแยกเที่ยว", offer_changed: "ข้อเสนอเปลี่ยนหรือหมดเวลา กรุณาตรวจรายการล่าสุด",
    cargo_not_covered: "ประกันสินค้าไม่ครอบคลุมเที่ยวนี้ กรุณาตรวจสอบกับบริษัทประกัน",
    urgent_no_merge: "งานจากประกาศขายด่วนต้องขนส่งแยกเที่ยว",
    urgent_not_party: "กรุณาตรวจสอบบัญชีและสถานะการขาย",
    urgent_already_booked: "มีการจองรถแล้ว กรุณากลับไปดูงานในประกาศของฉัน", invalid_input: "ข้อมูลไม่ครบหรือไม่ถูกต้อง", no_pricing_rule: "ยังไม่มีราคาของรถประเภทนี้ในระยะทางนี้ — เลือกรถประเภทอื่น หรือติดต่อทีมงาน",
    invalid_coordinates: "พิกัดไม่ถูกต้อง — ปักหมุดบนแผนที่ หรือพิมพ์ ละติจูด, ลองจิจูด", cannot_cancel: "ยกเลิกไม่ได้ — ผู้ขนส่งรับสินค้าแล้ว",
    job_not_open: "งานนี้ไม่เปิดรับแล้ว", bid_not_found: "ไม่พบข้อเสนอนี้", not_delivered: "ผู้ขนส่งยังไม่ได้แจ้งส่งถึง", carrier_not_eligible: "ผู้ขนส่งรายนี้ไม่ผ่านการตรวจสอบแล้ว" };
  const FIELD = { cargo_type: "ประเภทสินค้า", cargo_desc: "รายละเอียดสินค้า", weight_tons: "น้ำหนัก", volume_cbm: "ปริมาตรสินค้า (0.01–200 ลบ.ม.)", temp_min_c: "อุณหภูมิ", vehicle_class: "ประเภทรถ",
    "origin.address": "ที่อยู่ต้นทาง", "origin.province": "จังหวัดต้นทาง", "origin.lat": "พิกัดต้นทาง", "origin.contact_name": "ผู้ติดต่อต้นทาง",
    "origin.contact_phone": "เบอร์ผู้ติดต่อต้นทาง", "destination.address": "ที่อยู่ปลายทาง", "destination.province": "จังหวัดปลายทาง",
    "destination.lat": "พิกัดปลายทาง", "destination.receiver_name": "ชื่อผู้รับสินค้า", "destination.receiver_phone": "เบอร์ผู้รับสินค้า",
    pickup_date: "วันรับสินค้า", pickup_time_from: "ช่วงเวลารับสินค้า", payer: "ผู้จ่ายค่าขนส่ง", payment_method: "วิธีจ่าย", bid_hours: "เวลาปิดรับข้อเสนอ", reason: "เหตุผล" };
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (v) => (v === null || v === undefined ? "–" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: 2 }));
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "–");
  const M = () => window.AgroLinkMultiStop;
  const errText = (e) => { const b = (e && e.body) || {}; const x = M() && !(b.error === "invalid_input" && FIELD[b.field]) && M().errText(e); if (x) return x; const t = ERR[b.error] || ERR[e && e.message] || (e && e.message) || "ไม่สำเร็จ"; return b.field ? `${t}: ${FIELD[b.field] || b.field}` : t; };
  const tomorrow = () => new Date(Date.now() + 7 * 3600e3 + 864e5).toISOString().slice(0, 10);
  const opts = (map, sel) => Object.entries(map).map(([k, l]) => `<option value="${k}"${k === sel ? " selected" : ""}>${esc(l)}</option>`).join("");
  const chk = "display:inline-flex; align-items:center; gap:6px; margin:0 14px 6px 0; font-weight:400;";
  const box = "width:auto; margin:0;";

  function mount(el, cfg) {
    const api = cfg.api;
    const toast = cfg.toast || ((m, bad) => { (bad ? console.warn : console.log)(m); alert(m); }); // eslint-disable-line no-alert
    let o = null;
    let quote = null;
    let deal = null;   // ราคาตามสัญญา (ช่วง 9 · js/finance-ui.js)
    let border = null;   // งานข้ามแดน (ช่วง 8 · js/border-ui.js)
    let rig = null;   // เงื่อนไขหัวลาก หาง ตู้ (ช่วง 7 · js/rig-ui.js)
    let jobs = []; let fin = null;
    let mode = "single"; const picked = new Set();   // งานที่เลือกมารวมเที่ยว
    let map = null;
    let pinFor = "origin";
    const markers = {};

    async function loadLeaflet() {
      if (window.L) return window.L;
      await new Promise((resolve, reject) => {
        const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css);
        const js = document.createElement("script"); js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; js.onload = resolve; js.onerror = reject; document.head.appendChild(js);
      });
      return window.L;
    }
    const field = (name) => el.querySelector(`[data-t="${name}"]`);
    const val = (name) => { const i = field(name); return i ? i.value.trim() : ""; };
    const point = (name) => { const [lat, lng] = val(name).split(",").map((x) => Number(String(x).trim())); return { lat, lng }; };

    function setPin(kind, lat, lng) {
      field(`${kind}_pt`).value = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      if (map && window.L) {
        if (markers[kind]) markers[kind].setLatLng([lat, lng]);
        else markers[kind] = window.L.marker([lat, lng], { title: kind === "origin" ? "ต้นทาง" : "ปลายทาง" }).addTo(map).bindTooltip(kind === "origin" ? "ต้นทาง" : "ปลายทาง", { permanent: true });
      }
      quote = null; renderQuote();
    }

    function render() {
      const priced = o.vehicle_classes.filter((v) => v.priced);
      el.innerHTML = `${!cfg.sale && M() ? `<div class="action-row" role="tablist" style="margin-bottom:10px;"><button type="button" role="tab" class="btn btn-primary btn-sm" data-mode="single">จุดส่งเดียว</button><button type="button" role="tab" class="btn btn-ghost btn-sm" data-mode="multi">🗺️ หลายจุดรับ-ส่ง</button></div><div data-t="multi" style="display:none;"></div>` : ""}
        <div class="panel" data-t="form">
          <div class="section-title" style="font-size:16px; margin-top:0;">📦 สินค้าที่จะขนส่ง</div><button type="button" class="btn btn-ghost btn-sm" data-inspect-cargo>ตรวจสินค้าก่อนขึ้นรถ</button>
          <div class="form-grid">
            <div class="field"><label>ประเภทสินค้า</label><select data-t="cargo_type">${opts(CARGO, "seafood")}</select></div>
            <div class="field"><label>รายละเอียดสินค้า</label><input data-t="cargo_desc" maxlength="300" placeholder="เช่น กุ้งสดแช่น้ำแข็ง 40 ลังโฟม"></div>
            <div class="field"><label>จำนวน (ไม่บังคับ)</label><input type="number" min="0" step="0.01" data-t="quantity" placeholder="เช่น 40"></div>
            <div class="field"><label>หน่วย</label><input data-t="quantity_unit" maxlength="30" placeholder="เช่น ลัง, กล่องโฟม, กระสอบ"></div>
            <div class="field"><label>น้ำหนักรวม (ตัน)</label><input type="number" min="0.01" max="60" step="0.01" data-t="weight_tons" placeholder="เช่น 1.2"></div>
            <div class="field"><label>ปริมาตรรวม ลบ.ม. (ไม่บังคับ)</label><input type="number" min="0.01" max="200" step="0.01" data-t="volume_cbm" placeholder="กว้าง × ยาว × สูง เช่น 12"></div>
            <div class="field" data-t="temp_box"><label>อุณหภูมิที่ต้องรักษา (°C) ต่ำสุด–สูงสุด</label>
              <div style="display:flex; gap:8px;"><input type="number" step="0.5" data-t="temp_min_c" placeholder="0"><input type="number" step="0.5" data-t="temp_max_c" placeholder="4"></div></div>
          </div>
          <div class="section-title" style="font-size:16px;">📍 ต้นทาง และ ปลายทาง</div>
          <div class="detail-line" style="margin-bottom:6px;">กดปุ่ม "ปักหมุด" แล้วแตะบนแผนที่ หรือพิมพ์พิกัด (ละติจูด, ลองจิจูด) จาก Google Maps ได้</div>
          <div data-t="map" style="height:300px; border-radius:10px; border:1px solid #e5e7eb; margin-bottom:10px; display:flex; align-items:center; justify-content:center; color:#6b7280;">กำลังโหลดแผนที่…</div>
          <div class="form-grid">
            <div class="field full"><strong>ต้นทาง (จุดรับสินค้า)</strong> <button type="button" class="btn btn-ghost btn-sm" data-pin="origin">📌 ปักหมุดต้นทาง</button>
              <button type="button" class="btn btn-ghost btn-sm" data-here>📡 ใช้ตำแหน่งปัจจุบัน</button></div>
            <div class="field"><label>ชื่อสถานที่ (ไม่บังคับ)</label><input data-t="origin_name" maxlength="150" placeholder="เช่น แพปลามหาชัย"></div>
            <div class="field"><label>พิกัดต้นทาง</label><input data-t="origin_pt" placeholder="13.54760, 100.27470"></div>
            <div class="field full"><label>ที่อยู่ต้นทาง</label><input data-t="origin_address" maxlength="500"></div>
            <div class="field"><label>จังหวัด</label><input data-t="origin_province" maxlength="100"></div>
            <div class="field"><label>ผู้ติดต่อที่ต้นทาง</label><input data-t="origin_contact_name" maxlength="120"></div>
            <div class="field"><label>เบอร์โทรผู้ติดต่อ</label><input data-t="origin_contact_phone" maxlength="20" inputmode="tel"></div>
            <div class="field full"><strong>ปลายทาง (จุดส่งสินค้า)</strong> <button type="button" class="btn btn-ghost btn-sm" data-pin="dest">📌 ปักหมุดปลายทาง</button></div>
            <div class="field"><label>ชื่อสถานที่ (ไม่บังคับ)</label><input data-t="dest_name" maxlength="150" placeholder="เช่น ร้านอาหาร/ตลาด"></div>
            <div class="field"><label>พิกัดปลายทาง</label><input data-t="dest_pt" placeholder="13.75630, 100.50180"></div>
            <div class="field full"><label>ที่อยู่ปลายทาง</label><input data-t="dest_address" maxlength="500"></div>
            <div class="field"><label>จังหวัด</label><input data-t="dest_province" maxlength="100"></div>
            <div class="field"><label>ชื่อผู้รับสินค้า</label><input data-t="receiver_name" maxlength="120"></div>
            <div class="field"><label>เบอร์โทรผู้รับสินค้า</label><input data-t="receiver_phone" maxlength="20" inputmode="tel"></div>
          </div>
          <div class="section-title" style="font-size:16px;">🚚 รถและเวลา</div>
          <div class="form-grid">
            <div class="field"><label>ประเภทรถ</label><select data-t="vehicle_class">${priced.map((v) => `<option value="${v.code}">${esc(v.name_th)}</option>`).join("") || '<option value="">ยังไม่มีราคา — ติดต่อทีมงาน</option>'}</select></div>
            <div class="field"><label>วันรับสินค้า</label><input type="date" data-t="pickup_date" value="${tomorrow()}" min="${new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)}"></div>
            <div class="field"><label>ตั้งแต่เวลา</label><input type="time" data-t="pickup_time_from"></div>
            <div class="field"><label>ถึงเวลา</label><input type="time" data-t="pickup_time_to"></div>
            <div class="field full"><label>ค่าบริการเพิ่มเติม</label><div>${o.surcharges.map((s) => `<label style="${chk}"><input type="checkbox" style="${box}" data-sur="${esc(s.code)}"> ${esc(s.name_th)} (${money(s.amount)} ${UNIT[s.unit] || ""})</label>`).join("") || "–"}</div></div>
            <div class="field full"><label>ข้อกำหนดเพิ่มเติม (ไม่บังคับ)</label><input data-t="requirements" maxlength="500" placeholder="เช่น ทางเข้าแคบ รถใหญ่เข้าไม่ได้ · ต้องมีผ้าใบคลุม"></div>
          </div>
          <div data-t="rig"></div><div data-t="border"></div><div data-t="deal"></div>
          <div class="section-title" style="font-size:16px;">💳 การจ่ายค่าขนส่ง (จ่ายตรงให้ผู้ขนส่ง)</div>
          <div class="form-grid">
            <div class="field"><label>ใครจ่ายค่าขนส่ง</label><select data-t="payer"><option value="requester">ผู้เรียกรถจ่าย (เช่น รวมค่าส่งในราคาสินค้าแล้ว)</option><option value="receiver">ผู้รับสินค้าจ่ายเอง</option></select></div>
            <div class="field"><label>วิธีจ่าย</label><select data-t="payment_method"><option value="transfer">โอนให้ผู้ขนส่ง</option><option value="cash">เงินสดให้คนขับเมื่อส่งถึง</option></select></div>
            <div class="field"><label>หาผู้ขนส่ง</label><select data-t="pricing_mode"><option value="fixed">ราคาระบบ — ระบบหารถให้ (รถประจำเส้นทาง → คิวรถ → ทั่วประเทศ)</option><option value="bidding">เปิดให้ผู้ขนส่งเสนอราคา แล้วเลือกเอง</option><option value="insured_return">รถผ่านทางราคาประหยัด • ต้องมีประกันสินค้า</option></select></div>
            <div data-t="cover_box" style="display:none;grid-column:1/-1;padding:14px;border-radius:12px;background:#eff8f3">
              <strong>รถผ่านทาง • ประกันเสียหายและสูญหาย</strong>
              <p>ระบุเวลาเริ่มและสิ้นสุดรับสินค้า เลือกบริษัทที่ออกกรมธรรม์ให้ท่าน และแจ้งเลขงานแก่บริษัทเพื่อยืนยันความคุ้มครองรายเที่ยวก่อนเปิดรับราคา ระบบไม่ได้ขายประกันหรือเก็บเบี้ย</p>
              <div class="form-grid"><label class="field">มูลค่าสินค้าทั้งเที่ยว (บาท)<input type="number" min="0.01" step="0.01" data-t="cargo_value"></label>
              <label class="field">บริษัทประกันภัย<select data-t="cargo_insurer"></select></label></div>
              <label><input type="checkbox" style="width:auto" data-t="cover_consent"> ยินยอมให้บริษัทที่เลือกตรวจรายละเอียดสินค้า มูลค่า จังหวัดรับส่ง และกำหนดเวลาเพื่อยืนยันประกัน</label>
              <p>แสดงสูงสุด 3 ข้อเสนอราคาต่ำสุด ตรวจเงื่อนไขและข้อยกเว้นในกรมธรรม์ก่อนเลือกรถ</p>
            </div>
            <div class="field" data-t="bid_box" style="display:none;"><label>ปิดรับข้อเสนอภายใน (ชั่วโมง)</label><input type="number" min="1" max="168" step="1" data-t="bid_hours" value="24"></div>
          </div>
          <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-calc>🧮 คำนวณราคา</button>
            <button type="button" class="btn btn-primary btn-sm" data-submit disabled>✅ ยืนยันเรียกรถ</button></div>
          <div data-t="quote"></div>
        </div>
        <div class="section-title" style="margin-top:22px;">🧾 งานขนส่งของฉัน</div>
        <div data-t="merge" aria-live="polite"></div>
        <div data-t="jobs"><div class="loading-line">กำลังโหลด…</div></div><div data-t="returns"></div><div data-t="equipment"></div>${window.AgroLinkFinance ? '<div class="section-title" style="margin-top:26px;">💰 การเงินขนส่ง</div><div data-t="finance"></div>' : ""}`;
      if (window.AgroLinkFinance) { deal = window.AgroLinkFinance.contractField({ api, onChange: () => renderQuote() }); field("deal").appendChild(deal.node); fin = window.AgroLinkFinance.mount(field("finance"), { api, toast, side: "payer" }); }
      if (window.AgroLinkBorder) { border = window.AgroLinkBorder.fields({ api, onFill: (k, p) => { setPin(k, p.lat, p.lng); field(`${k}_name`).value = p.name; field(`${k}_province`).value = p.province; if (!val(`${k}_address`)) field(`${k}_address`).value = p.name; } }); field("border").appendChild(border.node); }
      const G = window.AgroLinkRig; if (G) { rig = G.fields({ api, onChange: () => { quote = null; renderQuote(); } }); field("rig").appendChild(rig.node); G.returns(field("returns"), { api, toast, hideEmpty: true, onChange: () => loadJobs() }); G.equipment(field("equipment"), { api, toast, hideEmpty: true }); }
      if(cfg.sale){
        const a=cfg.sale;
        field("form").hidden=!!a.shipment;
        const unit=a.unit.trim().toLowerCase();
        const tons=/^(ตัน|t|ton|tons)$/.test(unit)?Number(a.qty):/^(กก[.]?|กิโลกรัม|kg)$/.test(unit)?Number(a.qty)/1000:0;
        const values={cargo_desc:a.title,quantity:a.qty,quantity_unit:a.unit,origin_name:a.pickup,origin_province:a.province_name_th,cargo_type:"rice_produce"};
        if(tons>=0.01 && tons<=60)values.weight_tons=tons;
        for(const [key,value] of Object.entries(values))field(key).value=value;
      }else if(new URLSearchParams(location.search).get("from")==="urgent"){
        try{
          const info=JSON.parse(sessionStorage.getItem("urgentCargo"));
          if(info){
            for(const k of ["cargo_desc","origin_name","origin_province","quantity","quantity_unit"])field(k).value=info[k]||"";
            field("cargo_type").value="rice_produce";
            sessionStorage.removeItem("urgentCargo");
          }
        }catch{}
      }
      toggleBoxes();
      initMap();
    }
    function toggleBoxes() {
      const cold = COLD.includes(val("cargo_type")) || /_reefer$/.test(val("vehicle_class"));
      if (rig) rig.setClass(val("vehicle_class"));
      field("temp_box").style.display = cold || val("vehicle_class") === "trailer" ? "" : "none";
      field("bid_box").style.display = val("pricing_mode") !== "fixed" ? "" : "none";
      const smart=val("pricing_mode")==="insured_return";
      field("cover_box").style.display=smart?"":"none";
      const list=field("cargo_insurer");
      if(smart && !list.options.length){
        list.innerHTML='<option value="">กำลังค้นหาบริษัทประกัน…</option>';
        api.get("/transport-network/jobs/cargo-insurers").then(rows=>{
          list.innerHTML='<option value="">'+(rows.length?"เลือกบริษัทประกัน":"ยังไม่มีบริษัทประกันที่ผ่านการยืนยัน")+'</option>'+rows.map(r=>`<option value="${esc(r.org_id)}">${esc(r.org_name)}</option>`).join("");
        }).catch(()=>{list.innerHTML="";toast("โหลดบริษัทประกันไม่ได้ โปรดเลือกวิธีหารถใหม่อีกครั้ง",true);});
      }
    }
    async function initMap() {
      const holder = field("map");
      try {
        const L = await loadLeaflet();
        holder.textContent = "";
        map = L.map(holder).setView([13.75, 100.5], 7);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map);
        map.on("click", (e) => setPin(pinFor, e.latlng.lat, e.latlng.lng));
      } catch (e) { holder.textContent = "โหลดแผนที่ไม่ได้ — พิมพ์พิกัดในช่องด้านล่างแทน"; holder.style.height = "48px"; }
    }

    function body() {
      const surcharges = Array.from(el.querySelectorAll("[data-sur]:checked")).map((c) => ({ code: c.dataset.sur }));
      const cold = field("temp_box").style.display !== "none"; const g = rig ? rig.read() : undefined; const y = g && rig.yard();   // ปลดหัว: ปลายทาง = ลาน
      return {
        urgent_sale_id: cfg.sale?.id, rig: g, border: border ? border.read() : undefined, contract_id: deal ? deal.read() : undefined,
        cargo_type: val("cargo_type"), cargo_desc: val("cargo_desc"), quantity: val("quantity") || null, quantity_unit: val("quantity_unit") || null,
        weight_tons: Number(val("weight_tons")), volume_cbm: val("volume_cbm") || null, temp_min_c: cold && val("temp_min_c") !== "" ? Number(val("temp_min_c")) : null,
        temp_max_c: cold && val("temp_max_c") !== "" ? Number(val("temp_max_c")) : null, vehicle_class: val("vehicle_class"),
        origin: { name: val("origin_name"), address: val("origin_address"), province: val("origin_province"), ...point("origin_pt"),
          contact_name: val("origin_contact_name"), contact_phone: val("origin_contact_phone") },
        destination: y ? { name: y.name, address: y.address, province: y.province, lat: y.lat, lng: y.lng, receiver_name: y.contact_name, receiver_phone: y.contact_phone } : { name: val("dest_name"), address: val("dest_address"), province: val("dest_province"), ...point("dest_pt"),
          receiver_name: val("receiver_name"), receiver_phone: val("receiver_phone") },
        pickup_date: val("pickup_date"), pickup_time_from: val("pickup_time_from") || null, pickup_time_to: val("pickup_time_to") || null,
        requirements: val("requirements"), surcharges, payer: val("payer"), payment_method: val("payment_method"), pricing_mode: val("pricing_mode"),
        ...(val("pricing_mode")==="insured_return"?{cargo_value:Number(val("cargo_value")),insurer_id:val("cargo_insurer"),cover_consent:field("cover_consent").checked}:{}),
        bid_hours: val("pricing_mode") !== "fixed" ? Number(val("bid_hours")) : undefined,
      };
    }
    function renderQuote() {
      const q = field("quote");
      const btn = el.querySelector("[data-submit]");
      if (!q) return;
      btn.disabled = !quote;
      if (!quote) { q.innerHTML = ""; return; }
      q.innerHTML = `<div class="item-card" style="margin-top:10px;" data-t="quote_card">
        <div class="detail-line">ระยะทางถนน <strong>${money(quote.route.distance_km)} กม.</strong> · ใช้เวลาประมาณ ${money(quote.route.duration_min)} นาที
          ${quote.estimate ? '<span class="badge status-pending">ระยะทางโดยประมาณ</span>' : ""}</div>
        <div class="detail-line">ราคาตั้งต้น ${money(quote.base_price)}${quote.distance_charge ? ` + ระยะทางส่วนเกิน ${money(quote.distance_charge)}` : ""}
          ${quote.surcharges.map((s) => ` + ${esc(s.name_th)} ${money(s.amount)}`).join("")}</div>
        <div class="detail-line" style="font-size:17px; font-weight:700; color:var(--green-900, #14532d);">${(() => { const k = deal && deal.quote(val("weight_tons"), quote.surcharge_total || 0); return k ? `ค่าขนส่งตามสัญญา ${esc(k.contract_no)} ${money(k.total)} บาท <span style="font-weight:400; font-size:13px;">(ราคาระบบ ${money(quote.freight_price)})</span>` : `ค่าขนส่ง ${money(quote.freight_price)} บาท`; })()}
          ${val("pricing_mode") !== "fixed" ? '<span style="font-weight:400; font-size:13px;">(ราคาอ้างอิง — ผู้ขนส่งเสนอราคาเองได้)</span>' : ""}</div>
        <div class="detail-line muted">${val("payer") === "receiver" ? "ผู้รับสินค้า" : "ผู้เรียกรถ"}จ่ายตรงให้ผู้ขนส่ง ${val("payment_method") === "cash" ? "เป็นเงินสดเมื่อส่งถึง" : "โดยการโอน"} ·
          ไม่มีค่าธรรมเนียมเพิ่มสำหรับผู้เรียกรถ</div></div>`;
    }

    /** ส่งของในพื้นที่ด้วยรถเล็ก (js/local-delivery.js) — แท็บขึ้นเมื่อเปิดบริการ หรือมีงานค้างอยู่ */
    let localOn = false; let localUi = null;
    async function initLocal() {
      try {
        const x = await api.get("/local-delivery/options"); if (!x.open && !(await api.get("/local-delivery/jobs")).jobs.length) return;
        if (!window.AgroLinkLocalDelivery) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = new URL("local-delivery.js", HERE).href; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
        let bar = el.querySelector(':scope > [role="tablist"]'); if (!bar) { bar = document.createElement("div"); bar.className = "action-row"; bar.setAttribute("role", "tablist"); bar.style.marginBottom = "10px"; bar.innerHTML = '<button type="button" role="tab" class="btn btn-primary btn-sm" data-mode="single">รถขนส่งทั่วไป</button>'; el.prepend(bar); }
        bar.style.flexWrap = "wrap"; bar.insertAdjacentHTML("beforeend", '<button type="button" role="tab" aria-selected="false" class="btn btn-ghost btn-sm" data-mode="local">🛵 ส่งของในพื้นที่</button>'); bar.insertAdjacentHTML("afterend", '<div data-t="local" style="display:none;"></div>'); localOn = true;
      } catch (e) { /* บริการนี้ยังไม่พร้อม: หน้าเดิมใช้ได้ตามปกติ */ }
    }
    function showLocal(on) {
      if (!localOn) return; const box4 = field("local"); [...el.children].forEach((x) => { if (x === box4 || x.getAttribute("role") === "tablist") return; if (on) { if (x.dataset.was === undefined) x.dataset.was = x.style.display; x.style.display = "none"; } else if (x.dataset.was !== undefined) { x.style.display = x.dataset.was; delete x.dataset.was; } }); box4.style.display = on ? "" : "none";
      if (on) { if (localUi) localUi.shown(); else localUi = window.AgroLinkLocalDelivery.mount(box4, { api, toast, trackPage: cfg.trackPage }); }
    }
    const mergeable = (j) => !j.urgent && M() && j.status === "open" && !j.multi && !j.rig && !j.border && j.payer === "requester" && jobs.some((k) => k !== j && !k.urgent && k.status === "open" && !k.multi && !k.rig && !k.border && k.payer === "requester" && k.pickup_date === j.pickup_date);
    function mergeBar() {
      const b = field("merge"); if (!b) return; [...picked].forEach((id) => { if (!jobs.some((j) => j.job_id === id && mergeable(j))) picked.delete(id); });
      const classes = o.vehicle_classes.filter((v) => v.priced);
      b.innerHTML = picked.size < 2 ? (picked.size ? '<div class="detail-line muted">เลือกอีกอย่างน้อย 1 งานในวันเดียวกัน เพื่อรวมเป็นเที่ยวเดียว</div>' : "") : `<div class="panel" style="margin-bottom:12px;"><div class="row"><strong>รวม ${picked.size} งานเป็นเที่ยวเดียว</strong></div><div class="form-grid"><div class="field"><label>ใช้รถ</label><select data-t="merge_class"><option value="">คันที่ใหญ่ที่สุดของงานที่เลือก</option>${classes.map((v) => `<option value="${v.code}">${esc(v.name_th)}</option>`).join("")}</select></div></div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-mcheck>🧮 ตรวจว่ารวมได้ไหม</button><button type="button" class="btn btn-ghost btn-sm" data-mclear>ล้างที่เลือก</button></div><div data-t="merge_out"></div></div>`;
    }
    function coverCard(j) {
      const c=j.quote?.insuredReturn;
      if(!c)return "";
      const label={pending:"รอบริษัทประกันยืนยัน • ยังไม่มีการยืนยันความคุ้มครอง",declined:"ไม่ผ่านการตรวจประกัน",revoked:"บริษัทถอนการยืนยัน",verified:"บริษัทยืนยันความเสียหายและสูญหาย"}[c.status];
      return `<div style="background:#eff8f3;padding:12px;border-radius:10px;margin:10px 0">
        <strong>รถผ่านทาง · ${esc(label)}</strong><br>${esc(c.name)} · มูลค่าสินค้า ${money(c.value)} บาท
        ${c.reference?`<br>อ้างอิง ${esc(c.reference)} · วงเงิน ${money(c.limit)} บาท · ${dt(c.from)} – ${dt(c.until)} ${Date.parse(c.until)<=Date.now()?"(สิ้นสุดแล้ว)":""}`:""}
        ${c.status==="pending"?"<br>แจ้งเลขงานให้บริษัทประกันตรวจสอบก่อนปิดรับราคา":""}
        ${c.incident?"<br>บันทึกเหตุในพอร์ทัลประกันแล้ว กรุณาติดต่อบริษัทเพื่อยื่นเคลม":c.verified_at && ["picked_up","in_transit","delivered","completed"].includes(j.status)?
          ["damage","loss"].map(k=>`<button type="button" class="btn btn-ghost btn-sm" data-incident="${j.job_id}" data-kind="${k}">แจ้งสินค้า${k==="damage"?"เสียหาย":"สูญหาย"}</button>`).join(""):""}
        </div>`;
    }
    function jobCard(j) {
      const [label, cls] = STATUS[j.status] || [j.status, "status-pending"];
      const trackUrl = new URL(`${cfg.trackPage || "transport-track.html"}?t=${encodeURIComponent(j.track_token)}`, window.location.href).href;
      const bids = j.pricing_mode === "bidding" && j.status === "open" ? `<div class="detail-line" style="margin-top:6px;"><strong>${j.quote?.insuredReturn?"รถผ่านทาง • สูงสุด 3 ราคาต่ำสุด":"ข้อเสนอจากผู้ขนส่ง"}</strong>
          ${j.accepting ? "" : ' <span class="badge status-pending">ปิดรับข้อเสนอแล้ว — เลือกจากที่มี</span>'}</div>
        ${j.regular_until ? `<div class="detail-line">⏱ รถประจำของพื้นที่เสนอราคาก่อนถึง ${dt(j.regular_until)} จากนั้นเปิดให้รถทุกราย <button type="button" class="btn btn-ghost btn-sm" data-openall="${j.job_id}">เปิดให้ทุกรายเลย</button></div>` : ""}
        ${(j.bids || []).filter((b) => b.status === "active").map((b) => `<div class="detail-line">${esc(b.carrier_name)} · <strong>${money(b.price)} บาท</strong>${b.is_regular ? ' <span class="badge status-approved">รถประจำ</span>' : ""}${b.note ? ` · ${esc(b.note)}` : ""}
          ${b.passing?` · รับประมาณ ${dt(b.passing.start)} · อ้อม ${money(b.passing.extra)} กม. · เลือกก่อน ${dt(b.passing.expires)}`:""}
          <button type="button" class="btn btn-approve btn-sm" data-award="${j.job_id}" data-bid="${b.bid_id}" data-price="${b.price}" data-offer="${esc(b.passing?.key||"")}">เลือกรายนี้</button></div>`).join("") || '<div class="detail-line muted">ยังไม่มีข้อเสนอ</div>'}` : "";
      const dp = j.status === "open" && j.pricing_mode === "fixed" ? j.dispatch : null;
      const finding = j.status !== "open" || j.pricing_mode !== "fixed" ? "" : `<div class="detail-line" style="margin-top:6px;">🔎 ${dp && dp.status === "offering" ? `กำลังเสนองานให้<strong>${esc(dp.tier_th)}</strong>${dp.waiting ? ` ${dp.waiting} คัน · ตอบภายใน ${esc(new Date(dp.until).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" }))} น. ไม่ตอบระบบเสนอกลุ่มถัดไปเอง` : ""}` : "เปิดให้ผู้ขนส่งทั่วประเทศกดรับงานแล้ว"}
          ${dp && dp.status === "offering" ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-openbid="${j.job_id}">เปลี่ยนเป็นเปิดให้เสนอราคา</button>`}</div>`;
      const v = j.vehicle;
      const d = j.driver;
      return `<div class="item-card" data-job="${j.job_id}">
        <div class="row"><span class="title">${esc(j.job_no)} · ${esc(j.cargo_desc)}</span><span class="badge ${cls}">${esc(label)}</span></div>
        <div class="detail-line">${esc(j.origin.name || j.origin.province)} (${esc(j.origin.province)}) → ${esc(j.destination.name || j.destination.province)} (${esc(j.destination.province)})
          · ${money(j.distance_km)} กม. · ${money(j.weight_tons)} ตัน${j.volume_cbm ? ` ${money(j.volume_cbm)} ลบ.ม.` : ""} · ${esc(j.vehicle_name)}</div>
        <div class="detail-line">รับสินค้า ${esc(j.pickup_date)}${j.pickup_time_from ? ` ${esc(j.pickup_time_from)}${j.pickup_time_to ? `–${esc(j.pickup_time_to)}` : ""}` : ""} ·
          ค่าขนส่ง <strong>${money(j.agreed_price || j.system_price)} บาท</strong> · ${j.payer === "receiver" ? "ผู้รับสินค้าจ่าย" : "ผู้เรียกรถจ่าย"} (${j.payment_method === "cash" ? "เงินสด" : "โอน"})${j.gather && j.gather.amount ? `<br>${j.pricing_mode === "bidding" && j.status === "open" ? `บวกค่ารวบรวมสินค้า ${money(j.gather.amount)} บาท เมื่อเลือกผู้ขนส่ง` : `รวมค่ารวบรวมสินค้า ${money(j.gather.amount)} บาทแล้ว`}` : ""}</div>
        ${j.carrier_name ? `<div class="detail-line">ผู้ขนส่ง: <strong>${esc(j.carrier_name)}</strong>${v ? ` · รถ ${esc(v.license_plate)}${v.plate_province ? ` ${esc(v.plate_province)}` : ""} (${esc(v.type_name || "")}${v.refrigerated ? " ตู้เย็น" : ""})` : " · รอผู้ขนส่งกำหนดรถ"}
          ${d && ["assigned", "picked_up", "in_transit"].includes(j.status) ? ` · คนขับ ${esc(d.name)} <a href="tel:${esc(d.phone)}">${esc(d.phone)}</a>` : ""}</div>` : ""}
        ${j.eta_at && j.status === "in_transit" ? `<div class="detail-line">⏱ ถึงโดยประมาณ <strong>${dt(j.eta_at)}</strong></div>` : ""}
        ${j.location ? `<div class="detail-line">📍 ตำแหน่งรถ${j.location.stale ? " (ไม่มีสัญญาณ — ข้อมูลเก่า)" : "ล่าสุด"} ${dt(j.location.at)} · <a href="https://www.google.com/maps?q=${j.location.lat},${j.location.lng}" target="_blank" rel="noopener">ดูบนแผนที่</a></div>` : ""}
        ${(j.events || []).some((e) => e.temp_c !== null && e.temp_c !== undefined) ? `<div class="detail-line">🌡 อุณหภูมิที่คนขับบันทึก: ${(j.events || []).filter((e) => e.temp_c !== null && e.temp_c !== undefined).map((e) => `${esc(TEMP_AT[e.status] || e.status)} ${e.temp_c}°C`).join(" · ")}</div>` : ""}
        ${j.payment_received_at ? '<div class="detail-line muted">ผู้ขนส่งบันทึกว่าได้รับค่าขนส่งแล้ว</div>' : ""}
        ${j.cancel_reason ? `<div class="detail-line muted">เหตุผลที่ยกเลิก: ${esc(j.cancel_reason)}</div>` : ""}
        ${j.multi && M() ? M().requester(j, cfg.trackPage || "transport-track.html") : ""}
        ${window.AgroLinkFinance && j.status !== "cancelled" ? window.AgroLinkFinance.jobLine(j) : ""}
        ${j.border && window.AgroLinkBorder ? window.AgroLinkBorder.card(j.border, { requester: true, job: j }) : ""}
        ${j.rig && window.AgroLinkRig ? window.AgroLinkRig.card(j.rig, { requester: true, job: j }) : ""}
        ${finding}
        ${(j.incidents || []).map((i) => `<div class="detail-line" style="color:#b42318;">⚠️ <strong>${esc(i.code_th)}</strong>${i.detail ? ` — ${esc(i.detail)}` : ""}</div>`).join("")}
        ${j.backup ? `<div class="detail-line"><span class="badge status-pending">${j.backup.status === "pending" ? "รอท่านอนุมัติรถสำรองและราคา" : "กำลังหารถสำรอง — รถเดิมยังรับผิดชอบจนกว่ารถใหม่ยืนยัน"}</span></div>` : ""}
        ${coverCard(j)}${bids}
        <div class="action-row">
          ${j.status !== "cancelled" ? `<button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(trackUrl)}">${j.multi ? "🔗 ลิงก์ภาพรวมทุกจุด (สำหรับท่าน)" : "🔗 คัดลอกลิงก์ติดตามให้ผู้รับสินค้า"}</button>` : ""}
          ${mergeable(j) ? `<label style="display:inline-flex; gap:6px; align-items:center; font-weight:400;"><input type="checkbox" style="${box}" data-pick="${j.job_id}"${picked.has(j.job_id) ? " checked" : ""}> เลือกรวมเที่ยว</label>` : ""}
          ${j.status === "open" && j.multi && j.multi.lots.some((l) => l.source_job_id) ? `<button type="button" class="btn btn-ghost btn-sm" data-unmerge="${j.job_id}">แยกกลับเป็นงานเดิม</button>` : ""}
          ${j.carrier_name && j.status !== "cancelled" && window.AgroLinkWorkFile ? `<button type="button" class="btn ${j.backup && j.backup.status === "pending" ? "btn-primary" : "btn-ghost"} btn-sm" data-wfile="${j.job_id}">📁 แฟ้มงาน / แจ้งเหตุ / รถสำรอง${j.proofs ? ` · หลักฐาน ${j.proofs}` : ""}</button>` : ""}
          ${j.status === "delivered" ? `<button type="button" class="btn btn-approve btn-sm" data-confirm="${j.job_id}">ยืนยันได้รับสินค้า</button>` : ""}${window.AgroLinkFinance ? window.AgroLinkFinance.jobButtons(j, "requester") : ""}
          ${["open", "assigned"].includes(j.status) && !j.origin.handover ? `<button type="button" class="btn btn-decline btn-sm" data-cancel="${j.job_id}">ยกเลิกงาน</button>` : ""}
        </div></div>`;
    }
    let generation=0;
    async function loadJobs(auto=false) {
      const seq=++generation;
      const box2 = field("jobs");
      try {
        const response=await api.get("/transport-network/jobs/mine");
        if(seq!==generation)return;
        const state=items=>items.filter(j=>j.quote?.insuredReturn).map(j=>[j.job_id,j.status,j.quote.insuredReturn.status,j.bids?.map(b=>b.passing?.key)]);
        const prev=JSON.stringify(state(jobs));
        jobs = response.filter((j) => !j.merged_into_no && !(j.local && localOn) && (!cfg.sale || j.job_id===cfg.sale.shipment?.manage)); mergeBar();
        if(auto && prev!==JSON.stringify(state(jobs)))toast("สถานะประกันหรือข้อเสนอรถผ่านทางเปลี่ยนแล้ว");
        if(cfg.sale && jobs[0]?.status==="cancelled"){
          cfg.sale.shipment=null;
          field("form").hidden=false;
        }
        box2.innerHTML = jobs.length ? jobs.map(jobCard).join("") : '<div class="empty-state">ยังไม่มีงานขนส่ง — กรอกแบบฟอร์มด้านบนเพื่อเรียกรถ</div>';
      } catch (err) { if(auto||seq!==generation)return; box2.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(err))}</div>`; }
    }

    // ช่องที่มีผลต่อราคา — แก้แล้วต้องคำนวณใหม่ก่อนยืนยัน
    const PRICED = '[data-t="origin_pt"], [data-t="dest_pt"], [data-t="vehicle_class"], [data-t="weight_tons"], [data-sur]';
    el.addEventListener("change", (e) => {
      if (e.target.dataset.pick) { if (e.target.checked) picked.add(e.target.dataset.pick); else picked.delete(e.target.dataset.pick); mergeBar(); return; }
      if (e.target.closest('[data-t="multi"], [data-t="merge"], [data-t="returns"], [data-t="equipment"], [data-t="rig"], [data-t="border"], [data-t="deal"], [data-t="finance"], [data-t="local"]')) return;
      if (e.target.matches('[data-t="cargo_type"], [data-t="vehicle_class"], [data-t="pricing_mode"]')) toggleBoxes();
      if (e.target.matches(PRICED)) { quote = null; }
      renderQuote();
    });
    el.addEventListener("input", (e) => { if (e.target.matches(PRICED) && quote) { quote = null; renderQuote(); } });
    el.addEventListener("click", async (e) => {
      const t = e.target;
      const report=t.closest("[data-incident]");
      if(report){
        if(!window.confirm("บันทึกเหตุให้บริษัทประกันตรวจสอบ? กรุณาเก็บภาพและติดต่อบริษัทเพื่อยื่นเคลมตามกรมธรรม์ด้วย"))return;
        try{await api.post("/transport-network/jobs/"+report.dataset.incident+"/cargo-incident",{kind:report.dataset.kind});await loadJobs();}catch(err){toast(errText(err),true);}
        return;
      }
      if(t.closest('[data-inspect-cargo]')){
        const place=['origin_name','origin_address','origin_province'].map(val).filter(Boolean).join(' ');
        const quantity=val('quantity')?[val('quantity'),val('quantity_unit')].join(' '):val('weight_tons')?val('weight_tons')+' ตัน':'';
        const loading=[val('pickup_date'),val('pickup_time_from')].filter(Boolean).join(' ');
        agroInspectionDraft({account:cfg.account,role:cfg.sale&&!cfg.sale.selected?'seller':'buyer',origin:'จองรถขนส่ง',place,items:[{name:val('cargo_desc'),quantity,shop:val('origin_name')}],loading});return;
      }
      if (t.closest('[data-t="returns"], [data-t="equipment"], [data-t="rig"], [data-t="border"], [data-t="deal"], [data-t="finance"], [data-t="local"]')) return;
      if (window.AgroLinkFinance && window.AgroLinkFinance.click(t, { api, jobs, toast, reload: async () => { await loadJobs(); if (fin) await fin.load(); } })) return;
      if (window.AgroLinkBorder && window.AgroLinkBorder.click(t, { api, jobs, toast, reload: loadJobs })) return;
      if (window.AgroLinkRig && window.AgroLinkRig.requesterClick(t, { api, jobs, toast, reload: loadJobs })) return;
      const md = t.closest("[data-mode]");
      if (md) {
        mode = md.dataset.mode; el.querySelectorAll("[data-mode]").forEach((b) => { b.className = `btn ${b === md ? "btn-primary" : "btn-ghost"} btn-sm`; b.setAttribute("aria-selected", b === md); });
        showLocal(mode === "local"); if (mode === "local") return;
        field("form").style.display = mode === "single" ? "" : "none"; const box3 = field("multi"); box3.style.display = mode === "multi" ? "" : "none"; if (mode === "single" && map) map.invalidateSize();
        if (mode === "multi" && !box3.dataset.on) { box3.dataset.on = "1"; M().form(box3, { api, options: o, toast, onDone: loadJobs }); } return;
      }
      if (t.closest("[data-mclear]")) { picked.clear(); mergeBar(); loadJobs(); return; }
      const mg = t.closest("[data-mcheck], [data-mgo], [data-unmerge], [data-settle]");
      if (mg) {
        const d = mg.dataset; mg.disabled = true;
        try {
          const b = { job_ids: [...picked], vehicle_class: field("merge_class") ? val("merge_class") : "" };
          if (d.mcheck !== undefined) {
            const r = await api.post("/transport-network/jobs/merge/check", b);
            field("merge_out").innerHTML = M().plan(r, `<div class="detail-line">แยกส่ง ${money(r.separate_price)} บาท · ${r.saving >= 0 ? `ประหยัด <strong>${money(r.saving)} บาท</strong>` : `<strong style="color:#b42318;">แพงขึ้น ${money(-r.saving)} บาท</strong>`}</div>${r.ok ? '<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-mgo>✅ รวมเที่ยวและหารถ</button></div>' : '<div class="detail-line" style="color:#b42318;">รวมคันเดียวไม่ได้ — ดูข้อที่ไม่ผ่านด้านบน</div>'}`);
          } else if (d.mgo !== undefined) { const r = await api.post("/transport-network/jobs/merge", b); picked.clear(); toast(`รวมเป็นเที่ยว ${r.job_no} แล้ว`); await loadJobs(); } else if (d.unmerge) { if (window.confirm("แยกกลับเป็นงานเดิมทุกงาน แล้วหารถใหม่แยกกัน?")) { await api.post(`/transport-network/jobs/${d.unmerge}/unmerge`, {}); toast("แยกกลับเป็นงานเดิมแล้ว"); await loadJobs(); } } else { // eslint-disable-line no-alert
            if (d.settle === "return" && !window.confirm("ปิดจุดนี้เป็นสินค้าตีกลับ? ผู้ขนส่งต้องนำสินค้ากลับตามที่ตกลงกัน")) { mg.disabled = false; return; } // eslint-disable-line no-alert
            await api.post(`/transport-network/jobs/${d.j}/stops/${d.s}/settle`, { action: d.settle }); toast("บันทึกแล้ว"); await loadJobs();
          }
        } catch (err) { toast(errText(err), true); }
        mg.disabled = false; return;
      }
      if (t.closest('[data-t="multi"]')) return;
      const pin = t.closest("[data-pin]");
      if (pin) { pinFor = pin.dataset.pin === "dest" ? "dest" : "origin"; toast(`แตะบนแผนที่เพื่อปักหมุด${pinFor === "origin" ? "ต้นทาง" : "ปลายทาง"}`); return; }
      if (t.closest("[data-here]")) {
        if (!navigator.geolocation) { toast("อุปกรณ์นี้ไม่รองรับการหาตำแหน่ง", true); return; }
        navigator.geolocation.getCurrentPosition((p) => { setPin("origin", p.coords.latitude, p.coords.longitude); if (map) map.setView([p.coords.latitude, p.coords.longitude], 12); },
          () => toast("หาตำแหน่งไม่ได้ — ปักหมุดบนแผนที่แทน", true));
        return;
      }
      if (t.closest("[data-calc]")) {
        const b = body();
        try {
          const q = await api.post("/transport-network/freight/calculate", { origin: b.origin, destination: b.destination, vehicle_class: b.vehicle_class, surcharges: b.surcharges, tons: b.weight_tons || undefined });
          quote = q; renderQuote();
        } catch (err) { quote = null; renderQuote(); toast(errText(err), true); }
        return;
      }
      if (t.closest("[data-submit]")) {
        const btn = t.closest("[data-submit]");
        btn.disabled = true;
        try {
          const data=body();
          if(data.pricing_mode==="insured_return" && !(data.insurer_id && data.cargo_value>0 && data.cover_consent && data.pickup_time_from && data.pickup_time_to)) {
            btn.disabled=false;toast("ระบุช่วงรับสินค้า มูลค่า บริษัทประกัน และให้ความยินยอมก่อน",true);return;
          }
          const r = await api.post("/transport-network/jobs", data);
          if(cfg.sale){
            cfg.sale.shipment={manage:r.job_id};
            field("form").hidden=true;
            el.scrollIntoView({block:"start"});
          }
          toast(data.pricing_mode==="insured_return"?`งาน ${r.job_no} รอยืนยันประกันสินค้า`:`เรียกรถแล้ว เลขงาน ${r.job_no} · ค่าขนส่ง ${money(r.freight_price)} บาท`);
          quote = null; renderQuote();
          await loadJobs();
        } catch (err) { btn.disabled = false; toast(errText(err), true); }
        return;
      }
      const wf = t.closest("[data-wfile]");
      if (wf) { window.AgroLinkWorkFile.open({ api, kind: "transport_job", id: wf.dataset.wfile, toast, onChange: loadJobs }); return; }
      const copy = t.closest("[data-copy]");
      if (copy) {
        try { await navigator.clipboard.writeText(copy.dataset.copy); toast("คัดลอกลิงก์แล้ว — ส่งให้ผู้รับสินค้าทาง LINE/SMS ได้เลย"); } catch (err) { window.prompt("คัดลอกลิงก์นี้", copy.dataset.copy); } // eslint-disable-line no-alert
        return;
      }
      const act = t.closest("[data-award], [data-cancel], [data-confirm], [data-openbid], [data-openall]");
      if (!act) return;
      try {
        if (act.dataset.award) {
          if(act.dataset.offer && !window.confirm("ยืนยันเลือกรถผ่านทาง "+money(act.dataset.price)+" บาท หลังตรวจกรมธรรม์และเงื่อนไขแล้ว?")) return;
          await api.post(`/transport-network/jobs/${act.dataset.award}/award`, { bid_id: act.dataset.bid, price:Number(act.dataset.price),offer_key:act.dataset.offer });
        }
        else if (act.dataset.openbid) {
          if (!window.confirm("ให้ผู้ขนส่งเสนอราคาเอง แล้วท่านเลือกรายที่ต้องการ? (เปิดรับ 24 ชั่วโมง)")) return; // eslint-disable-line no-alert
          await api.post(`/transport-network/jobs/${act.dataset.openbid}/open-bidding`, { bid_hours: 24 });
        } else if (act.dataset.openall) await api.post(`/transport-network/jobs/${act.dataset.openall}/open-all`, {});
        else if (act.dataset.cancel) {
          const reason = window.prompt("เหตุผลที่ยกเลิก"); // eslint-disable-line no-alert
          if (!reason) return;
          await api.post(`/transport-network/jobs/${act.dataset.cancel}/cancel`, { reason });
        } else await api.post(`/transport-network/jobs/${act.dataset.confirm}/confirm-received`, {}); if (fin) fin.load();
        toast("บันทึกแล้ว");
        await loadJobs();
      } catch (err) { toast(errText(err), true); }
    });

    (async () => {
      try { o = await api.get("/transport-network/pricing-options"); } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(err))}</div>`; return; }
      render(); if(!cfg.sale)await initLocal();
      await loadJobs();
      const anchor=field("jobs");
      const refresh=setInterval(()=>{
        if(!anchor?.isConnected || field("jobs")!==anchor){clearInterval(refresh);return;}
        if(!document.hidden && jobs.some(j=>j.quote?.insuredReturn && ["open","assigned"].includes(j.status))) loadJobs(true);
      },30000);
    })();
  }

  window.AgroLinkTransportRequest = { mount };
}());

// Keep the source form open. Only pass editable product fields, never session tokens.
function agroInspectionDraft(draft){
 const tab=window.open('about:blank','_blank');
 if(tab)tab.opener=null;
 const dest=tab||window;
 dest.sessionStorage.setItem('agrolink_qc_draft',JSON.stringify({...draft,at:Date.now()}));
 dest.location.href='/inspection.html?from=order#'+(draft.items?.length>1?'bundle':'request');
}
