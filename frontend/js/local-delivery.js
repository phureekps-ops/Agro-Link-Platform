// เรียกรถในพื้นที่ (backend /local-delivery · grant_transport_local_ut2.sql) — ใช้ในหน้าเรียกรถขนส่งของทุกพอร์ทัล และหน้า local-delivery.html
// AgroLinkLocalDelivery.mount(el, { api, toast, trackPage }) → จุดรับ-ส่ง ของ เวลา → ราคารายประเภทรถ → ยืนยัน → ดูสถานะ
// ค่าขนส่งจ่ายตรงให้คนขับ/ผู้ขนส่ง AgroLink ไม่ถือเงิน
window.AgroLinkLocalDelivery = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const T = { timeZone: "Asia/Bangkok" }; const hm = (v) => new Date(v).toLocaleTimeString("th-TH", { ...T, hour: "2-digit", minute: "2-digit" }); const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { ...T, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
  const local = (ms) => new Date(ms + 7 * 3600e3).toISOString().slice(0, 16);
  const promiseText=(o,accepted=false)=>{
    const w=o?.delivery_window;
    if(w)return (accepted?"รับงานแล้ว · จะจัดส่งให้ในช่วง ":"ส่งแบบไม่เร่ง · ช่วงส่งถึง ")+dt(w.from)+" – "+dt(w.to)+" น. (เวลาไทย)";
    return o?.delivery_mode==="urgent"?"ส่งด่วน · ไม่ร่วมรถกับงานอื่น · ค่าเดินทางเพิ่ม 20%":"";
  };
  const WHY = { too_heavy: "น้ำหนักเกินที่รถประเภทนี้รับ", too_long: "ของยาวเกิน", too_big: "ของใหญ่เกิน", no_help: "ไม่มีบริการช่วยยก", no_multi: "ไม่รับหลายจุดส่ง" };
  const FIELD = { "origin.district_code": "เลือกอำเภอหรือเขตที่รับของ", "origin.lat": "ปักหมุดจุดรับของ", "destination.lat": "ปักหมุดจุดส่งของ", "origin.province": "เลือกจังหวัดจุดรับ", "destination.province": "เลือกจังหวัดจุดส่ง", cargo_kind: "เลือกประเภทของ", weight_kg: "ใส่น้ำหนักเป็นกิโลกรัม", pieces: "จำนวนชิ้นไม่ถูกต้อง", longest_cm: "ความยาวไม่ถูกต้อง", temp_min_c: "ใส่อุณหภูมิต่ำสุดและสูงสุดให้ถูกต้อง", pickup_at: "เลือกเวลารับล่วงหน้าอย่างน้อย 30 นาที",
    cargo_desc: "บอกว่าส่งอะไร", "origin.address": "ใส่ที่อยู่จุดรับ", "origin.contact_name": "ใส่ชื่อผู้ส่งของ", "origin.contact_phone": "เบอร์ผู้ส่งของไม่ถูกต้อง", "destination.address": "ใส่ที่อยู่จุดส่ง", "destination.receiver_name": "ใส่ชื่อผู้รับ", "destination.receiver_phone": "เบอร์ผู้รับไม่ถูกต้อง", reason: "ใส่เหตุผลที่ยกเลิก" };
  const ERR = { invalid_delivery_window:"เลือกเวลาเริ่มส่งถึงหลังเวลารับของ และเผื่อเวลาเดินทางให้ทันก่อนสิ้นสุดช่วงส่ง", sharing_unavailable:"ยังรวมเที่ยวไม่ได้ กรุณาตรวจพื้นที่ ประเภทสินค้า และจำนวนจุดส่ง", booking_closed: "ตอนนี้ยังไม่เปิดให้เรียกรถในพื้นที่", province_closed: "จังหวัดของจุดรับยังไม่เปิดบริการ", road_distance_unavailable: "ตอนนี้วัดระยะทางถนนไม่ได้ จึงยังบอกราคาไม่ได้ ลองใหม่อีกครั้ง", same_place: "จุดรับกับจุดส่งเป็นที่เดียวกัน", quote_expired: "ราคานี้หมดเวลาแล้ว กดดูราคาใหม่", terms_required: "ติ๊กยอมรับเงื่อนไขก่อน", too_many_open: "มีงานที่กำลังหารถอยู่ครบ 10 งานแล้ว", still_searching: "ระบบกำลังหารถอยู่", cannot_cancel: "ยกเลิกไม่ได้แล้ว คนขับรับของไปแล้ว", job_not_open: "งานนี้มีผู้รับแล้ว", file_too_large: "รูปใหญ่เกินไป", requester_account_required: "บัญชีนี้เรียกรถไม่ได้ ใช้บัญชีสมาชิกหรือองค์กร", not_delivered: "คนขับยังไม่ได้แจ้งส่งถึง" };
  const say = (e) => { const b = (e && e.body) || {}; if (b.error === "too_many_drops") return `ส่งได้ไม่เกิน ${b.max} จุดต่อครั้ง`; const m = /^destinations\.(\d+)\.(.+)$/.exec(b.field || ""); if (m) return `จุดส่งที่ ${Number(m[1]) + 1}: ${{ lat: "ปักหมุดหรือวางพิกัด", province: "เลือกจังหวัด", weight_kg: "ใส่น้ำหนัก", pieces: "จำนวนชิ้นไม่ถูกต้อง" }[m[2]] || FIELD[`destination.${m[2]}`] || "ตรวจข้อมูล"}`; if (b.field) return FIELD[b.field] || `ตรวจช่อง ${b.field}`; return ERR[b.error] || (b.error ? "ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง" : "เชื่อมต่อไม่ได้ ลองใหม่เมื่อมีสัญญาณ"); };
  const CSS = `.ld{font-size:15px;line-height:1.55}.ld h3{font-size:16px;margin:20px 0 10px;color:var(--green-900,#14532d)}.ld h3:first-child{margin-top:0}
.ld-box{background:#fff;border-radius:14px;padding:16px;margin-bottom:14px;box-shadow:0 1px 3px rgba(0,0,0,.07)}
.ld label.t{display:block;font-size:14px;font-weight:600;margin:12px 0 5px}.ld input:not([type=checkbox]):not([type=radio]):not([type=file]),.ld select,.ld textarea{width:100%;padding:11px;font-size:16px;border:1px solid #cfd6d1;border-radius:10px;background:#fff;font-family:inherit;box-sizing:border-box}
.ld-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px 14px}.ld-two label.t{margin-top:4px}.ld-pick{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:8px}.ld-cars{grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.ld-pick label,.ld-ck{display:flex;gap:9px;align-items:flex-start;padding:11px;border:1px solid #cfd6d1;border-radius:10px;cursor:pointer;margin:0;font-weight:500;background:#fff}.ld-ck{margin-top:10px}.ld-pick label:has(:checked),.ld-ck:has(:checked){border-color:#1f7a3a;background:#eef7f0}.ld-pick label:has(:disabled){background:#f5f6f5;color:#6b7280;cursor:not-allowed}
.ld input[type=checkbox],.ld input[type=radio]{width:18px;height:18px;margin:2px 0 0;padding:0;flex:none;accent-color:#1f7a3a}.ld small{display:block;font-size:13px;color:#5b6470;font-weight:400}
.ld-pt{border:1px solid #dfe5e1;border-radius:12px;padding:12px;margin-bottom:10px}.ld-pt.set{border-color:#1f7a3a}.ld-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.ld button.b{width:auto;padding:9px 14px;border-radius:10px;border:1px solid #cfe5d6;background:#eef6f0;color:#14532d;font:inherit;font-weight:600;cursor:pointer}.ld button.b.on{background:#14532d;color:#fff}.ld button.b.r{background:#fff;border-color:#e3b7b2;color:#b42318}
.ld button.go{display:block;width:100%;padding:14px;margin-top:16px;border:0;border-radius:12px;background:#1f7a3a;color:#fff;font:inherit;font-size:17px;font-weight:700;cursor:pointer}.ld button:disabled{opacity:.55;cursor:default}
.ld-err{color:#b42318;font-weight:600;margin-top:12px}.ld-h{font-size:14px;color:#5b6470}.ld-map{height:280px;border-radius:12px;border:1px solid #dfe5e1;margin:10px 0;display:flex;align-items:center;justify-content:center;color:#5b6470;font-size:14px;isolation:isolate}
.ld-price{font-size:19px;font-weight:700;color:#14532d}.ld-pin{display:inline-block;font-size:26px;font-weight:700;letter-spacing:6px;padding:6px 8px 6px 14px;background:#fff7e6;color:#7a4d00;border-radius:10px;font-variant-numeric:tabular-nums}.ld-top{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}.ld-top strong{overflow-wrap:anywhere}
.ld-st{flex:none;font-size:13px;font-weight:600;padding:3px 10px;border-radius:99px;background:#fff4de;color:#7a4d00}.ld-st.g{background:#e6f4ea;color:#1b5e20}.ld-st.x{background:#eef1ee;color:#4a524a}.ld :focus-visible{outline:3px solid #7cc492;outline-offset:2px}`;
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try { const i = await new Promise((ok, no) => { const x = new Image(); x.onload = () => ok(x); x.onerror = no; x.src = url; }); const k = Math.min(1, 1280 / Math.max(i.naturalWidth, i.naturalHeight)); const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k)); c.getContext("2d").drawImage(i, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.72); } finally { URL.revokeObjectURL(url); }
  }
  async function leaflet() {
    if (window.L) return window.L;
    await new Promise((ok, no) => { const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css); const js = document.createElement("script"); js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; js.onload = ok; js.onerror = no; document.head.appendChild(js); }); return window.L;
  }

  function mount(el, cfg) {
    const { api } = cfg; const toast = cfg.toast || (() => {});
    if (!document.getElementById("ldCss")) { const s = document.createElement("style"); s.id = "ldCss"; s.textContent = CSS; document.head.appendChild(s); }
    let O = null; let Q = null; let car = ""; let jobs = []; let map = null; let pin = "origin"; const mk = {}; let pics = []; let timer = null; let open = ""; let extras = {}; const pt = { origin: null, destination: null }; let more = []; let seq = 0;   // more = จุดส่งที่เพิ่ม ["m1", "m2", …]
    const drops = () => ["destination", ...more];
    el.classList.add("ld"); el.innerHTML = '<div data-l="form"></div><div data-l="quote" aria-live="polite"></div><h3 data-l="head" style="display:none;">งานของฉัน</h3><div data-l="jobs"></div>';
    const f = (n) => el.querySelector(`[data-l="${n}"]`); const v = (n) => { const i = el.querySelector(`[name="ld_${n}"]`); return i ? i.value.trim() : ""; }; const ck = (n) => { const i = el.querySelector(`[name="ld_${n}"]:checked`); return i ? i.value : ""; };
    const inp = (n, l, a = "") => `<div><label class="t" for="ld_${n}">${l}</label><input id="ld_${n}" name="ld_${n}" ${a}></div>`; const opt = (list, sel) => list.map((x) => `<option${x === sel ? " selected" : ""}>${esc(x)}</option>`).join("");
    const errBox = (id, m) => { const b = f(id); if (b) { b.textContent = m; b.style.visibility = ""; if (m) b.scrollIntoView({ block: "center", behavior: "smooth" }); } };

    let place = null; const kgs = (k) => `${inp(`${k}_kg`, "น้ำหนักที่จุดนี้ (กก.)", 'type="number" min="0.01" step="0.01" inputmode="decimal"')}${inp(`${k}_pcs`, "กี่ชิ้น (ไม่บังคับ)", 'type="number" min="1" inputmode="numeric"')}`;
    function addDrop() {
      if (more.length + 1 >= O.max_drops) return; seq += 1; const k = `m${seq}`; more.push(k); pt[k] = null; const d = document.createElement("div"); d.dataset.drop = k;
      d.innerHTML = place(k, `จุดส่งที่ <span data-l="${k}_no"></span>`, opt(O.all, v("destination_prov")), `<div class="ld-two">${kgs(k)}</div><div class="ld-row"><button type="button" class="b r" data-del="${k}">เอาจุดนี้ออก</button></div>`); f("more").appendChild(d); syncDrops(); aim(k); clearQuote();
    }
    function delDrop(k) { more = more.filter((x) => x !== k); delete pt[k]; if (mk[k]) { mk[k].remove(); delete mk[k]; } el.querySelector(`[data-drop="${k}"]`).remove(); syncDrops(); aim("destination"); clearQuote(); }
    function syncDrops() { more.forEach((k, i) => { f(`${k}_no`).textContent = i + 2; }); const m = more.length > 0; f("first_kg").style.display = m ? "" : "none"; f("one_kg").style.display = m ? "none" : ""; if (m && !v("destination_kg")) el.querySelector('[name="ld_destination_kg"]').value = v("weight"); const b = el.querySelector("[data-add]"); if (b) b.disabled = more.length + 1 >= O.max_drops; }
    function districtList(){
      const entries=O.pickup_districts?.[v('origin_prov')]||{};
      const input=el.querySelector('[name="ld_district"]');
      input.replaceChildren(new Option('เลือกอำเภอ/เขตที่รับของ',''));
      for(const [code,name] of Object.entries(entries))input.add(new Option(name,code));
    }
    function form() {
      if(cfg.vehicle){
        const intro=document.createElement('p');
        intro.textContent="รถที่เลือก • "+(cfg.vehicle==="car"?"รถยนต์ (รถเก๋ง)":"มอเตอร์ไซค์")+" รับ–ส่งของ";
        el.prepend(intro);
      }
      if (!O.open) { f("form").innerHTML = '<div class="ld-box">ยังไม่เปิดให้เรียกรถในพื้นที่</div>'; return; }
      place = (k, t, provs, tail = "") => `<div class="ld-pt" data-l="${k}_box"><strong>${t}</strong><div class="ld-h" data-l="${k}_txt">ยังไม่ได้ปักหมุด</div><div class="ld-row"><button type="button" class="b" data-here="${k}">ใช้ตำแหน่งตอนนี้</button><button type="button" class="b" data-pin="${k}">ปักบนแผนที่</button></div><div class="ld-two"><div><label class="t" for="ld_${k}_prov">จังหวัด</label><select id="ld_${k}_prov" name="ld_${k}_prov">${provs}</select>${k==="origin"?'<label class="t" for="ld_district">อำเภอ/เขตที่รับของ</label><select id="ld_district" name="ld_district" required></select><div class="ld-h">เลือกให้ตรงกับหมุด ระบบใช้พื้นที่นี้ค้นหารถ</div>':""}</div>${inp(`${k}_pt`, "หรือวางพิกัดจาก Google Maps", 'inputmode="text" placeholder="7.55940, 99.61140" autocomplete="off"')}</div>${tail || (k === "destination" ? `<div class="ld-two" data-l="first_kg" style="display:none;">${kgs(k)}</div>` : "")}</div>`;
      f("form").innerHTML = `<div class="ld-box"><h3>รับและส่งที่ไหน</h3>${place("origin", "จุดรับของ", opt(O.provinces))}${place("destination", "จุดส่งของ", opt(O.all, O.provinces[0]))}<div data-l="more"></div>${O.max_drops > 1 ? `<div class="ld-row" style="margin:0 0 10px;"><button type="button" class="b" data-add>เพิ่มจุดส่ง</button><span class="ld-h" style="align-self:center;">สูงสุด ${O.max_drops} จุด ระบบเรียงลำดับให้สั้นที่สุด</span></div>` : ""}<div class="ld-map" data-l="map" role="application" aria-label="แผนที่ แตะเพื่อปักหมุด">กำลังโหลดแผนที่…</div><div class="ld-h" data-l="maphint">แตะแผนที่เพื่อปักจุดรับของ</div>
        <h3>ส่งอะไร</h3><div class="ld-pick" role="radiogroup" aria-label="ประเภทของ">${Object.entries(O.kinds).map(([k, t], i) => `<label><input type="radio" name="ld_kind" value="${k}"${(cfg.cargo ? k === cfg.cargo : i === 1) ? " checked" : ""}> ${esc(t)}</label>`).join("")}</div>
        <div class="ld-two" data-l="one_kg">${inp("weight", "น้ำหนักรวม (กก.)", 'type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="เช่น 5"')}${inp("pieces", "กี่ชิ้น (ไม่บังคับ)", 'type="number" min="1" inputmode="numeric"')}</div><div class="ld-two">${inp("long", "ด้านยาวสุดของชิ้นที่ยาวที่สุด ซม. (ไม่บังคับ)", 'type="number" min="1" inputmode="numeric"')}</div>
        <label class="ld-ck"><input type="checkbox" name="ld_cold"><span>ต้องคุมความเย็น</span></label><div class="ld-two" data-l="cold" style="display:none;">${inp("tmin", "ต่ำสุด (°C)", 'type="number" step="0.5" placeholder="0"')}${inp("tmax", "สูงสุด (°C)", 'type="number" step="0.5" placeholder="4"')}</div>
        <label class="ld-ck"><input type="checkbox" name="ld_help"><span>ให้คนขับช่วยยก<small>คิดเพิ่มตามอัตราของรถ แสดงในราคาก่อนยืนยัน</small></span></label>
        ${O.urgent_percent===20?`<h3>เลือกรูปแบบการจัดส่ง</h3>
          <label class="ld-ck"><input type="radio" name="ld_mode" value="standard" checked><span>ส่งปกติ<small>ราคาเดิม ไม่กำหนดช่วงส่งถึง อาจร่วมเที่ยวกับงานอื่น</small></span></label>
          <label class="ld-ck"><input type="radio" name="ld_mode" value="shared" ${O.along?"":"disabled"}><span>ไม่เร่ง · ส่งรวมเที่ยวตามเวลาที่ตกลง<small>${O.along?"ราคาเดิม · ยินยอมให้รับงานรายอื่นร่วมทางได้ ส่งทีละหนึ่งปลายทางต่อใบงาน ไม่รวมของควบคุมอุณหภูมิ":"ระบบยังไม่เปิดรับงานรวมเที่ยว"}</small></span></label>
          <div data-l="window" hidden><strong>ต้องการรับของที่ปลายทางช่วงไหน (เวลาไทย)</strong>
            <div class="ld-two">${inp("start","ส่งถึงตั้งแต่",'type="datetime-local"')}${inp("end","ส่งถึงไม่เกิน",'type="datetime-local"')}</div>
            <div class="ld-h">คนขับต้องยอมรับช่วงเวลานี้ก่อน ระบบจึงจะแจ้งยืนยันในงานของฉัน</div></div>
          <label class="ld-ck"><input type="radio" name="ld_mode" value="urgent"><span>ส่งด่วน · ไม่ร่วมรถกับงานอื่น<small>เพิ่ม 20% เฉพาะค่าเดินทาง ไม่รวมบริการเสริม</small></span></label>`:""}
        <h3>ให้รถไปรับของที่ต้นทางเมื่อไร</h3><div class="ld-pick" role="radiogroup" aria-label="เวลารับ"><label><input type="radio" name="ld_when" value="now" checked> เดี๋ยวนี้</label><label><input type="radio" name="ld_when" value="scheduled"> จองเวลา</label></div>
        <div data-l="when" style="display:none;">${inp("at", "วันและเวลารับ", `type="datetime-local" min="${local(Date.now() + 35 * 60e3)}" max="${local(Date.now() + O.schedule_max_days * 864e5)}" value="${local(Math.ceil((Date.now() + 3 * 3600e3) / 1800e3) * 1800e3)}"`)}</div>
        <div class="ld-err" role="alert" data-l="err1"></div><button type="button" class="go" data-quote>ดูราคา</button></div>`;
      districtList();initMap();fill();
    }
    /** เปิดจากหน้าคำสั่งซื้อของตลาด (js/stall-order.js): ใส่จุดรับ จุดส่ง น้ำหนัก และส่งด่วนให้ ผู้เรียกตรวจและแก้ได้ */
    let pre = null;
    function fill() {
      try { pre = JSON.parse(sessionStorage.getItem("agrolink_ld_fill") || "null"); sessionStorage.removeItem("agrolink_ld_fill"); } catch (e) { pre = null; } if (!pre || Date.now() - pre.at > 10 * 60e3) { pre = null; return; }
      const put = (n, x) => { const i = el.querySelector(`[name="ld_${n}"]`); if (i && x !== undefined && x !== null && x !== "") i.value = x; };
      put("origin_prov", pre.origin.province); districtList(); put("destination_prov", pre.destination.province); put("weight", pre.kg); for (const k of ["origin", "destination"]) if (pre[k].lat && pre[k].lng) set(k, Number(pre[k].lat), Number(pre[k].lng));
      const m = el.querySelector(`[name="ld_mode"][value="${pre.mode}"]`); if (m) m.checked = true; const g = el.querySelector('[name="ld_kind"][value="food"]'); if (g) g.checked = true; const s = document.createElement("div"); s.className = "ld-box"; s.innerHTML = `<strong>เรียกรถให้คำสั่งซื้อ</strong><div>${esc(pre.what)}</div><div class="ld-h">ใส่จุดรับ จุดส่ง และน้ำหนักให้แล้ว เลือกอำเภอที่รับของ แล้วกดดูราคา</div>`; f("form").prepend(s);
    }
    function fillBook() { if (!pre) return; const put = (n, x) => { const i = el.querySelector(`[name="ld_${n}"]`); if (i && x) i.value = x; }; put("desc", pre.what); put("o_addr", pre.origin.address); put("o_name", pre.origin.name); put("o_phone", pre.origin.phone); put("d_addr", pre.destination.address); put("d_name", pre.destination.name); put("d_phone", pre.destination.phone); put("note", pre.note); }
    async function initMap() {
      const h = f("map"); try {
        const L = await leaflet(); if (!h.isConnected) return; h.textContent = ""; h.style.display = "block"; map = L.map(h).setView([13.2, 100.9], 6); L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map); map.on("click", (e) => { set(pin, e.latlng.lat, e.latlng.lng); if (pin === "origin" && !pt.destination) aim("destination"); });
      } catch (e) { h.textContent = "โหลดแผนที่ไม่ได้ ใช้ตำแหน่งตอนนี้หรือวางพิกัดแทน"; h.style.height = "60px"; f("maphint").textContent = ""; }
    }
    function aim(k) { pin = k; el.querySelectorAll("[data-pin]").forEach((b) => b.classList.toggle("on", b.dataset.pin === k)); f("maphint").textContent = map ? `แตะแผนที่เพื่อปัก${k === "origin" ? "จุดรับของ" : more.length ? `จุดส่งที่ ${drops().indexOf(k) + 1}` : "จุดส่งของ"}` : ""; }
    function set(k, lat, lng, typed) {
      pt[k] = { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 }; f(`${k}_box`).classList.add("set"); f(`${k}_txt`).textContent = `ปักแล้ว ${pt[k].lat}, ${pt[k].lng}`; if (!typed) el.querySelector(`[name="ld_${k}_pt"]`).value = `${pt[k].lat}, ${pt[k].lng}`;
      if (map && window.L) { if (mk[k]) mk[k].setLatLng([lat, lng]); else mk[k] = window.L.marker([lat, lng]).addTo(map).bindTooltip(k === "origin" ? "รับ" : `ส่ง${more.length ? ` ${drops().indexOf(k) + 1}` : ""}`, { permanent: true }); if (pt.origin && pt.destination) map.fitBounds(["origin", ...drops()].filter((x) => pt[x]).map((x) => [pt[x].lat, pt[x].lng]), { padding: [40, 40], maxZoom: 15 }); else map.setView([lat, lng], Math.max(map.getZoom(), 14)); } clearQuote();
    }
    function clearQuote() { if (Q) { Q = null; f("quote").innerHTML = ""; } }
    async function getQuote(b) {
      if(!v("district")){errBox("err1", FIELD["origin.district_code"]);return;}
      const mode=ck("mode")||"standard";
      const windowData=mode==="shared"?{from:v("start")+":00+07:00",to:v("end")+":00+07:00"}:null;
      if(windowData){
        if(more.length||ck("cold"))return errBox("err1",ERR.sharing_unavailable);
        if(!v("start")||!v("end")||!(Date.parse(windowData.from)<Date.parse(windowData.to)))return errBox("err1",ERR.invalid_delivery_window);
      }
      const now = ck("when") !== "scheduled"; const cold = Boolean(ck("cold")); errBox("err1", ""); if (cold && (!v("tmin") || !v("tmax"))) { errBox("err1", FIELD.temp_min_c); return; } b.disabled = true; b.textContent = "กำลังคิดราคา…";
      try {
        Q = await api.post("/local-delivery/quote", { origin: { ...(pt.origin || {}), province: v("origin_prov"), district_code:v("district") }, ...(more.length ? { destinations: drops().map((k) => ({ ...(pt[k] || {}), province: v(`${k}_prov`), weight_kg: v(`${k}_kg`), pieces: v(`${k}_pcs`) })) } : { destination: { ...(pt.destination || {}), province: v("destination_prov") } }), share_ok: mode!=="urgent" && !!O.along, delivery_mode:mode, delivery_window:windowData, cargo_kind: ck("kind"), weight_kg: v("weight"), pieces: v("pieces"), longest_cm: v("long"), temp_min_c: cold ? v("tmin") : "", temp_max_c: cold ? v("tmax") : "", help_load: Boolean(ck("help")), kind: now ? "now" : "scheduled", pickup_at: now ? null : new Date(`${v("at")}:00+07:00`) });
        if((ck("mode")||"standard")!==mode || (windowData&&(windowData.from!==v("start")+":00+07:00"||windowData.to!==v("end")+":00+07:00"))){
          clearQuote();throw Error("changed");
        }
        car = cfg.vehicle && Q.quote_id ? (Q.classes.some(k=>k.code===cfg.vehicle && !k.why)?cfg.vehicle:"") : Q.recommended || ""; pics = []; drawQuote(); f("quote").scrollIntoView({ block: "start", behavior: "smooth" });
      } catch (e) { errBox("err1", say(e)); }
      b.disabled = false; b.textContent = "ดูราคา";
    }
    const detail = (k) => `${num(k.base_price)} บาท รวม ${num(k.included_km)} กม.แรก${k.distance_charge ? ` + ระยะทาง ${num(k.distance_charge)}` : ""}${k.surcharges.map((s) => ` + ${esc(s.name_th)} ${num(s.amount)}`).join("")}${k.wait_per_15 ? ` · รอฟรี ${k.wait_free_min} นาที เกินแล้ว ${num(k.wait_per_15)} บาทต่อ 15 นาที เมื่อท่านอนุมัติ` : ""}${k.local_goods?" · ค่าทางด่วนและที่จอดรถตามจริงเมื่ออนุมัติ":""}${k.rounding ? " · ปัดค่าบริการปกติเป็นบาท" : ""}`;
    function drawQuote() {
      const many = Q.drops && Q.drops.length > 1;
      if (!Q.quote_id) { f("quote").innerHTML = `<div class="ld-box"><strong>ยังไม่มีรถที่ส่งของนี้ได้</strong><div class="ld-h">${Q.classes.length ? Q.classes.map((k) => `${esc(k.name)}: ${esc(WHY[k.why] || "")}`).join("<br>") : "ยังไม่มีราคาของงานแบบนี้ในจังหวัดนี้"}</div></div>`; return; }
      f("quote").innerHTML = `<div class="ld-box"><strong>${esc(promiseText(Q))}</strong><div class="ld-h">ระยะทาง ${num(Q.route.distance_km)} กม. ใช้เวลาประมาณ ${num(Math.round(Q.route.duration_min))} นาที${Q.route.source === "estimate" ? " (ระยะโดยประมาณ)" : ""} · ราคานี้ใช้ได้ถึง ${hm(Q.expires_at)} น.</div>
        <h3 style="margin-top:12px;">เลือกรถ</h3><div class="ld-pick ld-cars" role="radiogroup" aria-label="ประเภทรถ">${Q.classes.map((k) => `<label><input type="radio" name="ld_car" value="${k.code}"${k.why ? " disabled" : ""}${k.code === car ? " checked" : ""}><span><strong>${esc(k.name)}</strong>${k.why ? `<small>${esc(WHY[k.why])} (รับได้ ${num(k.max_kg)} กก.)</small>` : ` <span class="ld-price">${num(k.freight_price)} บาท</span><small>${detail(k)}</small>${Q.kind === "now" ? `<small>${k.nearby ? `มีรถว่างใกล้จุดรับ ${k.nearby} คัน ใกล้สุดประมาณ ${k.eta_min} นาที` : "ยังไม่เห็นรถว่างใกล้จุดรับ ระบบจะหาให้"}</small>` : ""}`}</span></label>`).join("")}</div>
        <h3>รายละเอียดการรับส่ง</h3><div><label class="t" for="ld_desc">ส่งอะไร</label><input id="ld_desc" name="ld_desc" maxlength="300" placeholder="เช่น ผักสด 2 ตะกร้า"></div>
        <div class="ld-two">${inp("o_addr", "ที่อยู่จุดรับ", 'maxlength="500" placeholder="บ้านเลขที่ ซอย จุดสังเกต"')}${inp("o_name", "ชื่อผู้ส่งของ", 'maxlength="120" autocomplete="name"')}${inp("o_phone", "เบอร์ผู้ส่งของ", 'maxlength="20" inputmode="tel" autocomplete="tel"')}</div>
        ${many ? Q.drops.map((at, i) => `<div class="ld-pt" style="margin-top:12px;"><strong>แวะส่งที่ ${i + 1}</strong> <span class="ld-h">${at ? `จุดส่งที่ ${at + 1} ที่กรอก` : "จุดส่งแรกที่กรอก"} · ${num(v(`${drops()[at]}_kg`))} กก.</span><div class="ld-two">${inp(`d${at}_what`, "ของที่ส่งจุดนี้", 'maxlength="200"')}${inp(`d${at}_addr`, "ที่อยู่", 'maxlength="500"')}${inp(`d${at}_name`, "ชื่อผู้รับ", 'maxlength="120"')}${inp(`d${at}_phone`, "เบอร์ผู้รับ", 'maxlength="20" inputmode="tel"')}</div></div>`).join("") : `<div class="ld-two">${inp("d_addr", "ที่อยู่จุดส่ง", 'maxlength="500" placeholder="บ้านเลขที่ ซอย จุดสังเกต"')}${inp("d_name", "ชื่อผู้รับ", 'maxlength="120"')}${inp("d_phone", "เบอร์ผู้รับ", 'maxlength="20" inputmode="tel"')}</div>`}
        <div class="ld-two"><div><label class="t" for="ld_payer">ใครจ่ายค่าขนส่ง</label><select id="ld_payer" name="ld_payer"><option value="requester">ฉันจ่าย</option><option value="receiver">ผู้รับจ่าย</option></select></div><div><label class="t" for="ld_pay">จ่ายอย่างไร</label><select id="ld_pay" name="ld_pay"><option value="cash">เงินสดให้คนขับ</option><option value="transfer">โอนให้ผู้ขนส่ง</option></select></div>${inp("note", "บอกคนขับเพิ่ม (ไม่บังคับ)", 'maxlength="500"')}</div>
        <label class="t" for="ld_pic">รูปของ (ไม่บังคับ ไม่เกิน 3 รูป)</label><input id="ld_pic" type="file" accept="image/*" multiple><div data-l="pics" class="ld-row"></div>
        <label class="ld-ck"><input type="checkbox" name="ld_ok"><span>ของที่ส่งไม่ผิดกฎหมาย ไม่ใช่วัตถุอันตราย และน้ำหนักตรงตามที่แจ้ง<small>ยกเลิกได้โดยไม่มีค่าใช้จ่ายก่อนคนขับรับของ ค่าขนส่งจ่ายตรงให้ผู้ขนส่ง AgroLink ไม่เก็บเงินแทน</small></span></label>
        <div class="ld-err" role="alert" data-l="err2"></div><button type="button" class="go" data-book></button></div>`;
      drawGo(); fillBook();
    }
    function drawGo() { const k = Q.classes.find((x) => x.code === car); const btn=el.querySelector("[data-book]");
      btn.disabled=!k;
      if(!k){btn.textContent="รถที่ระบุไม่พร้อม โปรดเลือกรถที่ใช้ได้";return;}
      btn.textContent = `${Q.delivery_window?"ยืนยันช่วงส่งและ":""}เรียก${k.name} ${Q.delivery_mode==="urgent"?Number(k.freight_price).toFixed(2):num(k.freight_price)} บาท`; }
    async function book(b) {
      errBox("err2", ""); b.disabled = true;
      try {
        const r = await api.post("/local-delivery/jobs", { quote_id: Q.quote_id, wheel_class: car, cargo_desc: v("desc"), origin: { address: v("o_addr"), contact_name: v("o_name"), contact_phone: v("o_phone") }, ...(Q.drops.length > 1 ? { destinations: drops().map((_, i) => ({ cargo_desc: v(`d${i}_what`), address: v(`d${i}_addr`), receiver_name: v(`d${i}_name`), receiver_phone: v(`d${i}_phone`) })) } : { destination: { address: v("d_addr"), receiver_name: v("d_name"), receiver_phone: v("d_phone") } }), payer: v("payer"), payment_method: v("pay"), requirements: v("note"), files: pics.map((data) => ({ kind: "photo", data })), accept_terms: Boolean(ck("ok")) });
        toast(`เรียกรถแล้ว ${r.job_no}`); Q = null; f("quote").innerHTML = ""; open = r.job_id; await load(); f("head").scrollIntoView({ block: "start", behavior: "smooth" });
      } catch (e) { errBox("err2", say(e)); b.disabled = false; }
    }

    // ---------------------------------------------------------------- งานของฉัน
    const LIVE = ["open", "assigned", "picked_up", "in_transit"];
    function badge(j) {
      if (j.status === "open") return { waiting: ["จองไว้", ""], searching: ["กำลังหารถ", ""], no_driver: ["ยังไม่มีรถ", ""], found: ["ได้รถแล้ว", "g"] }[j.trip.state]; return { assigned: ["รถกำลังไปรับ", "g"], picked_up: ["รับของแล้ว", "g"], in_transit: ["กำลังไปส่ง", "g"], delivered: ["ส่งถึงแล้ว", "g"], completed: ["เสร็จแล้ว", "x"], cancelled: ["ยกเลิก", "x"] }[j.status];
    }
    function news(j) {
      const t = j.trip; if (j.status === "open") return t.state === "waiting" ? `รับของ ${dt(t.pickup_at)} น. ระบบเริ่มหารถให้ ${dt(t.search_at)} น. คนขับในพื้นที่อาจรับงานก่อนนั้นได้` : t.state === "searching" ? `หาในระยะ ${t.radius_km} กม. จากจุดรับ${j.asking ? ` กำลังถาม ${j.asking} คัน` : " รอรถที่เปิดรับงาน"} หาถึง ${hm(t.search_until)} น.` : "ยังไม่มีรถว่างใกล้จุดรับ หาใหม่ เปลี่ยนเวลา หรือยกเลิกได้ ราคาเดิม";
      if (j.status === "assigned") return t.kind === "now" && t.pickup_eta_at ? `ถึงจุดรับประมาณ ${hm(t.pickup_eta_at)} น.` : `นัดรับ ${dt(t.pickup_at)} น.`; if (j.status === "in_transit" && j.eta_at) return `ถึงผู้รับประมาณ ${hm(j.eta_at)} น.`; if (j.status === "delivered") return `ส่งถึง ${dt(j.delivered_at)} น.${t.pod === "pin" ? " ผู้รับบอกรหัสถูกต้อง" : " มีรูปหรือลายเซ็น"}`; return j.status === "cancelled" ? j.cancel_reason || "" : "";
    }
    const where = (j) => { const l = j.location; if (!l) return ""; return `<div class="ld-h">${l.stale ? "ตำแหน่งล่าสุดที่ได้รับ" : "ตำแหน่งรถ"} ${hm(l.at)} น. <a href="https://www.google.com/maps?q=${l.lat},${l.lng}" target="_blank" rel="noopener">ดูแผนที่</a>${l.stale ? " (ยังไม่มีตำแหน่งใหม่)" : ""}</div>`; };
    function card(j) {
      const [t, c] = badge(j); const live = LIVE.includes(j.status); const on = open === j.job_id; const s = j.trip; const sch = `<div class="ld-two" style="align-items:end;">${inp(`re_${j.job_id}`, "เวลาใหม่", `type="datetime-local" min="${local(Date.now() + 35 * 60e3)}" value="${local(Math.ceil((Date.now() + 3 * 3600e3) / 1800e3) * 1800e3)}"`)}<div><button type="button" class="b" data-re="scheduled" data-id="${j.job_id}">จองเวลานี้</button></div></div>`;
      return `<div class="ld-box" data-job="${j.job_id}"><div class="ld-top"><strong>${esc(j.cargo_desc)}</strong><span class="ld-st ${c}">${t}</span></div><div class="ld-h">${esc(j.job_no)} · ${esc(j.vehicle_name)} · ${num(s.weight_kg)} กก. · ${num(j.distance_km)} กม. · ${num(j.agreed_price || j.system_price)} บาท ${j.payer === "receiver" ? "ผู้รับจ่าย" : ""}${j.payment_method === "cash" ? "เงินสด" : "โอน"}</div>${promiseText(s)?`<div style="margin-top:9px;background:#edf6ee;color:#165337;padding:10px;border-radius:10px"><b>${esc(promiseText(s,["assigned","picked_up","in_transit"].includes(j.status)&&!!j.driver))}</b>${s.shared?" · มีงานร่วมเที่ยว":""}</div>`:""}<div style="margin-top:6px;">${esc(news(j))}</div>
        ${j.vehicle && live ? `<div style="margin-top:8px;"><strong>${esc(j.vehicle.license_plate)} ${esc(j.vehicle.plate_province || "")}</strong>${j.driver ? ` · ${esc(j.driver.name.split(/\s+/)[0])} <a href="tel:${esc(j.driver.phone)}">${esc(j.driver.phone)}</a>` : ""}</div>${where(j)}` : ""}
        ${j.stops ? j.stops.map((x) => `<div class="ld-pt" style="margin:10px 0 0;"><div class="ld-top"><strong>${x.n}. ${esc(x.product)}</strong><span class="ld-st ${x.status === "delivered" ? "g" : x.status === "failed" || x.status === "returned" ? "" : "x"}">${{ pending: "รอส่ง", arrived: "ถึงแล้ว", delivered: "ส่งแล้ว", failed: "ส่งไม่ได้", returned: "ตีกลับ" }[x.status] || ""}</span></div><div class="ld-h">${esc(x.receiver_name)} ${esc(x.receiver_phone)} · ${esc(x.address)}${x.eta_at && j.status === "in_transit" && x.status === "pending" ? ` · ถึงประมาณ ${hm(x.eta_at)} น.` : ""}${x.note ? ` · ${esc(x.note)}` : ""}</div>${x.pin ? `<div class="ld-row" style="align-items:center;"><span class="ld-pin" style="font-size:20px;">${esc(x.pin)}</span><button type="button" class="b" data-link="${esc(x.track_token)}">คัดลอกลิงก์ให้ผู้รับ</button></div>` : ""}</div>`).join("") + (j.stops.some((x) => x.pin) ? '<div class="ld-h" style="margin-top:6px;">แต่ละจุดมีรหัสของตัวเอง ให้ผู้รับบอกคนขับเมื่อได้ของครบ</div>' : "") : ""}
        ${s.shared && live ? '<div class="ld-h">คนขับมีของรายอื่นที่ไปทางเดียวกันอยู่บนรถด้วย</div>' : ""}
        ${s.pin ? `<div style="margin-top:10px;"><span class="ld-pin">${esc(s.pin)}</span><div class="ld-h">รหัสรับของ ให้ผู้รับบอกคนขับเมื่อได้ของครบ อย่าบอกก่อน</div></div>` : ""}
        ${j.extra_waiting ? `<div class="ld-pt" style="margin-top:10px;" data-extra="${j.job_id}">${(extras[j.job_id] || []).map((x) => `<div><strong>${esc(x.code_th)} ${num(x.amount)} บาท</strong> ${esc(x.detail || "")} ${(x.files || []).map((p, i) => `<a href="${esc(API_BASE + p.url)}" target="_blank" rel="noopener">รูป ${i + 1}</a>`).join(" ")}<div class="ld-row"><button type="button" class="b" data-ex="1" data-x="${x.extra_id}">อนุมัติ</button><button type="button" class="b r" data-ex="0" data-x="${x.extra_id}">ไม่อนุมัติ</button></div></div>`).join("") || "มีคำขอค่าใช้จ่ายเพิ่ม"}</div>` : ""}
        <div class="ld-row">${j.status === "open" && s.state === "no_driver" ? `<button type="button" class="b" data-re="now" data-id="${j.job_id}">หารถใหม่</button>` : ""}${j.status === "delivered" ? `<button type="button" class="b" data-got="${j.job_id}">ได้รับของครบแล้ว</button>` : ""}${["assigned", "picked_up", "in_transit"].includes(j.status) && !j.stops ? `<button type="button" class="b" data-link="${esc(j.track_token)}">คัดลอกลิงก์ให้ผู้รับ</button>` : ""}<button type="button" class="b" data-more="${j.job_id}" aria-expanded="${on}">${on ? "ย่อ" : "รายละเอียด"}</button></div>
        ${on ? `<div style="margin-top:10px; border-top:1px solid #e8ece9; padding-top:10px;"><div><strong>รับ</strong> ${esc(j.origin.address)} จ.${esc(j.origin.province)} · ${esc(j.origin.contact_name)} ${esc(j.origin.contact_phone)}</div>${j.stops ? "" : `<div><strong>ส่ง</strong> ${esc(j.destination.address)} จ.${esc(j.destination.province)} · ${esc(j.destination.receiver_name)} ${esc(j.destination.receiver_phone)}</div>`}${j.requirements ? `<div class="ld-h">${esc(j.requirements)}</div>` : ""}
          ${j.status === "open" && s.state !== "searching" ? sch : ""}${window.AgroLinkWorkFile && !["open", "cancelled"].includes(j.status) ? `<div class="ld-row"><button type="button" class="b" data-file="${j.job_id}">แจ้งปัญหา ขอรถใหม่ และดูหลักฐาน</button></div>` : ""}
          ${["open", "assigned"].includes(j.status) ? `<div class="ld-two" style="align-items:end;"><div><label class="t" for="ld_cx_${j.job_id}">ยกเลิกเพราะ</label><select id="ld_cx_${j.job_id}" name="ld_cx_${j.job_id}"><option>ไม่ต้องการส่งแล้ว</option><option>ใส่ข้อมูลผิด</option><option>รอนานเกินไป</option><option>คนขับขอให้ยกเลิก</option></select></div><div><button type="button" class="b r" data-cancel="${j.job_id}">ยกเลิกงานนี้</button></div></div>` : ""}</div>` : ""}</div>`;
    }
    async function load() {
      try {
        jobs = (await api.get("/local-delivery/jobs")).jobs; const hot = jobs.filter((j) => j.status === "open" && j.trip.state === "searching" && !j.asking).slice(0, 3);
        for (const j of hot) { const r = await api.get(`/local-delivery/jobs/${j.job_id}`); Object.assign(j, r.job); }
        for (const j of jobs.filter((x) => x.extra_waiting)) { const r = await api.get(`/transport-finance/jobs/${j.job_id}`); extras[j.job_id] = (r.extras || []).filter((x) => x.status === "proposed"); }
      } catch (e) { if (!jobs.length) { f("jobs").innerHTML = `<div class="ld-box">${esc(say(e))}</div>`; } arm(); return; }
      if (!el.contains(document.activeElement) || !document.activeElement.closest("[data-job]") || document.activeElement.tagName === "BUTTON") draw(); arm();
    }
    function draw() { const at = document.activeElement && document.activeElement.dataset ? { ...document.activeElement.dataset } : {}; f("head").style.display = jobs.length ? "" : "none"; f("jobs").innerHTML = jobs.map(card).join("") || (cfg.jobsOnly?"ยังไม่มีงานรับ–ส่งของ":""); if (at.more) { const b = el.querySelector(`[data-more="${at.more}"]`); if (b) b.focus(); } }
    function arm() { clearTimeout(timer); if (!el.isConnected) return; const s = jobs.some((j) => j.status === "open" && j.trip.state === "searching"); const l = jobs.some((j) => ["assigned", "picked_up", "in_transit"].includes(j.status)||(j.status==="open"&&j.trip.state==="waiting")); if (s || l) timer = setTimeout(() => { if (document.hidden || !el.offsetParent) arm(); else load(); }, s ? 6000 : 20000); }
    const run = async (b, fn, ok) => { b.disabled = true; try { await fn(); if (ok) toast(ok); await load(); } catch (e) { toast(say(e), true); b.disabled = false; } };

    el.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
      if (d.here) { if (!navigator.geolocation) { toast("เครื่องนี้ไม่รองรับตำแหน่ง", true); return; } b.disabled = true; navigator.geolocation.getCurrentPosition((p) => { b.disabled = false; set(d.here, p.coords.latitude, p.coords.longitude); }, () => { b.disabled = false; toast("ไม่ได้รับตำแหน่ง อนุญาตให้เว็บนี้ใช้ตำแหน่ง หรือปักบนแผนที่", true); }, { enableHighAccuracy: true, timeout: 15000 }); }
      if (d.add !== undefined) addDrop(); if (d.del) delDrop(d.del);
      if (d.pin) { aim(d.pin); f("map").scrollIntoView({ block: "center", behavior: "smooth" }); } if (d.quote !== undefined) getQuote(b); if (d.book !== undefined) book(b);
      if (d.more) { open = open === d.more ? "" : d.more; draw(); } if (d.re) run(b, () => api.post(`/local-delivery/jobs/${d.id}/retry`, { kind: d.re, pickup_at: d.re === "scheduled" ? new Date(`${v(`re_${d.id}`)}:00+07:00`) : null }), d.re === "now" ? "เริ่มหารถใหม่แล้ว" : "เปลี่ยนเวลาแล้ว");
      if (d.cancel) run(b, () => api.post(`/transport-network/jobs/${d.cancel}/cancel`, { reason: v(`cx_${d.cancel}`) }), "ยกเลิกแล้ว"); if (d.got) run(b, () => api.post(`/transport-network/jobs/${d.got}/confirm-received`, {}), "ขอบคุณ งานนี้เสร็จแล้ว");
      if (d.x) run(b, () => api.post(`/transport-finance/extras/${d.x}/decision`, { approve: d.ex === "1", note: d.ex === "1" ? "" : "ไม่ตรงกับที่ตกลง" }), "บันทึกแล้ว"); if (d.file) window.AgroLinkWorkFile.open({ api, kind: "transport_job", id: d.file, toast, onChange: load });
      if (d.link) { const u = new URL(`${cfg.trackPage || "transport-track.html"}?t=${encodeURIComponent(d.link)}`, location.href).href; navigator.clipboard.writeText(u).then(() => toast("คัดลอกแล้ว ส่งให้ผู้รับได้เลย")).catch(() => window.prompt("คัดลอกลิงก์นี้", u)); }
      if (d.rm) { pics.splice(Number(d.rm), 1); drawPics(); }
    });
    const drawPics = () => { f("pics").innerHTML = pics.map((x, i) => `<span><img src="${x}" alt="รูปของ ${i + 1}" style="width:84px;height:84px;object-fit:cover;border-radius:10px;display:block;"><button type="button" class="b r" data-rm="${i}" style="margin-top:4px;padding:4px 10px;">ลบ</button></span>`).join(""); };
    el.addEventListener("change", async (e) => {
      const n = e.target.name || ""; if(n==="ld_mode")f("window").hidden=ck("mode")!=="shared"; if(n==="ld_origin_prov")districtList(); if (n === "ld_cold") f("cold").style.display = e.target.checked ? "" : "none"; if (n === "ld_when") f("when").style.display = ck("when") === "scheduled" ? "" : "none"; if (n === "ld_car") { car = e.target.value; drawGo(); }
      if (e.target.id === "ld_pic") { for (const x of [...e.target.files].slice(0, 3 - pics.length)) { try { pics.push(await shrink(x)); } catch (er) { toast("เปิดรูปนี้ไม่ได้", true); } } e.target.value = ""; drawPics(); }
      if (/_pt$/.test(n)) { const [a, c] = e.target.value.split(",").map((x) => Number(x.trim())); if (a > 4 && a < 22 && c > 96 && c < 107) set(n.slice(3, -3), a, c, true); else if (e.target.value.trim()) toast("พิกัดไม่ถูกต้อง ใช้แบบ ละติจูด, ลองจิจูด", true); }
      if (e.target.closest('[data-l="form"]')) { f("err1").style.visibility = "hidden"; clearQuote(); } else if (f("err2")) f("err2").style.visibility = "hidden";   // ซ่อนโดยคงพื้นที่ ปุ่มจึงไม่ขยับหนีนิ้ว
    });
    (async () => { try { if(cfg.jobsOnly){await load();return;} O = await api.get("/local-delivery/options"); form(); if (O.open) aim("origin"); } catch (e) { f("form").innerHTML = `<div class="ld-box">${esc(say(e))}</div>`; return; } await load(); })();
    return { shown: () => { if (map) map.invalidateSize(); load(); } };
  }
  return { mount };
})();
