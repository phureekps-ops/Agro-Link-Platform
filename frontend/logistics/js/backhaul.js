// งานเที่ยวกลับ (ระบบขนส่งรวม ช่วง 8 · backend /logistics/backhaul) — เทียบ "วิ่งเปล่าไปนัดถัดไป" กับ "แวะรับงาน"
// งานที่ทำให้พลาดนัดด่าน กำหนดคืนตู้ หรืองานถัดไป ถูกตัดออกพร้อมเหตุผล แม้ราคาสูงกว่า
(function backhaul() {
  const el = document.getElementById("backhaulPage"); if (!el) return;
  const API = AgroLinkLogisticsAPI; const B = window.AgroLinkBorder; const RG = window.AgroLinkRig; const K = RG.kit; const { esc, num, dt, summary } = window.AgroLinkMultiStop; const { f, s, opt, btn } = K;
  let V = []; let DR = []; let EQ = []; let O = null; let R = null; let last = null; const F = {trip_mode:"empty",max_detour_km:"20",d_kind:"other"};
  let interval=null, revision=0, locating=false;
  const hidden=new Set();
  const modes={empty:"รถเที่ยวเปล่า",partial:"รถมีพื้นที่เหลือ",planned:"แจ้งล่วงหน้า",regular:"รถประจำเส้นทาง",legacy:"ค้นหางานทั่วไปแบบเดิม"};
  const smart=()=>F.trip_mode!=="legacy";
  const gps=()=>new Promise((resolve,reject)=>{
    if(!navigator.geolocation){reject();return;}
    navigator.geolocation.getCurrentPosition(p=>resolve(p.coords),reject,{timeout:12000,maximumAge:30000});
  });
  function stop(){
    clearInterval(interval);interval=null;revision++;
    const x=el.querySelector("[data-monitor]");if(x)x.hidden=true;
  }
  async function locate(){
    const seq=revision;
    try {
      const p=await gps();if(seq!==revision)return;
      F.point=p.latitude.toFixed(5)+", "+p.longitude.toFixed(5);
      F.free_at=K.local(new Date());
      el.querySelector('[name="point"]').value=F.point;
      el.querySelector('[name="free_at"]').value=F.free_at;
    }catch{throw new Error("gps");}
  }
  async function scan(auto=false){
    if(locating || (auto && (document.hidden || !el.getClientRects().length)))return;
    locating=true;
    const seq=revision;
    try{
      if(smart() && F.follow)await locate();
      if(smart() && !F.follow && !F.point)throw new Error("gps");
      if(seq!==revision)return;
      const params=input();
      const data=await API.post("/logistics/backhaul/search",params);
      if(seq!==revision)return;
      if(smart()){
        if(data.passing!==true){stop();toast("กำลังปรับปรุงระบบรถผ่านทาง กรุณาลองใหม่",true);return;}
        data.fit=data.fit.filter(j=>!hidden.has(j.job_id));
        data.rejected=[];
        const count=data.fit.filter(j=>!R?.fit.some(x=>x.job_id===j.job_id)).length;
        if(data.active?.some(a=>a.status==="assigned" && !R?.active?.some(x=>x.job_id===a.job_id && x.status==="assigned")))toast("ได้งานรถผ่านทางแล้ว กรุณาจัดคนขับในหน้างานเรียกรถ");
        else if(count)toast("พบงานผ่านทางตรงเส้นทาง "+count+" งาน");
        if(!interval)interval=setInterval(()=>scan(true),60000);
        el.querySelector("[data-monitor]").hidden=false;
      }
      const box=el.querySelector("[data-res]");
      const prices=Array.from(box.querySelectorAll("[data-price]"),x=>[x.dataset.price,x.value]);
      last=params;R=data;
      if(!auto || !box.contains(document.activeElement))box.innerHTML=result();
      for(const [id,val] of prices){const x=box.querySelector('[data-price="'+id+'"]');if(x)x.value=val;}
    }catch(e){stop();R=null;el.querySelector("[data-res]").innerHTML="";toast(e?.message==="gps"?"อ่าน GPS ไม่ได้ โปรดระบุพิกัดเองหรืออนุญาตตำแหน่ง":say(e),true);}
    finally{locating=false;}
  }

  const WHY = { route_mismatch:"ตรวจทิศทาง ระยะอ้อม น้ำหนักว่าง และเวลาประกัน", late_pickup: "ไปถึงจุดรับไม่ทัน", miss_border: "พลาดนัดด่าน", miss_return: "คืนตู้/หางไม่ทัน", miss_next_job: "กลับไปงานถัดไปไม่ทัน", miss_deadline: "พลาดนัด", miss_cutoff: "ถึงด่านไม่ทันเวลาของงานนี้", over_detour: "อ้อมเกินที่กำหนด", busy: "รถติดงานอื่น", held_at_border: "สินค้าถูกกักที่ด่าน", rig_incompatible: "หางใช้กับงานนี้ไม่ได้", no_border_permit: "ไม่มีสิทธิ์ข้ามแดน", not_tractor: "ต้องใช้หัวลาก", not_contract_carrier: "งานตามสัญญาของผู้ขนส่งรายอื่น", tractor_only: "หัวลากรับงานรถทั่วไปไม่ได้", class_too_small: "รถเล็กกว่าที่ขอ", class_unknown: "รถยังไม่ระบุขนาด", capacity_unknown: "รถยังไม่ระบุความจุ", over_capacity: "น้ำหนักเกินความจุ", over_volume: "ปริมาตรเกินพื้นที่รถ", temp_not_supported: "ตู้เย็นทำอุณหภูมินี้ไม่ได้", permit_expired: "ใบอนุญาตขนส่งหมดอายุ", dates_missing: "ยังไม่กรอกวันหมดประกันหรือภาษี", not_refrigerated: "ต้องใช้รถตู้เย็น", membership_required: "ต้องเป็นสมาชิกผู้ขนส่งที่ใช้งานอยู่", fee_overdue: "ค้างค่าธรรมเนียม", insurance_expired: "ประกันหมดอายุ", registration_expired: "ทะเบียน/ภาษีหมดอายุ", vehicle_not_verified: "รถยังไม่ผ่านการตรวจ", vehicle_suspended: "รถถูกระงับ", vehicle_inactive: "รถปิดใช้งาน" };
  const why = (w) => `${WHY[w.code] || w.code}${w.label ? ` (${esc(w.label)})` : ""}${w.code === "over_detour" ? ` ${num(w.detour_km, 0)} กม. จาก ${num(w.limit_km, 0)} กม.` : w.at && w.limit && w.code !== "busy" ? ` — ถึง ${esc(dt(w.at))} กำหนด ${esc(dt(w.limit))}` : ""}`;
  const say = (e) => { const b = (e && e.body) || {}; return b.error === "backhaul_rejected" ? `รับงานนี้ไม่ได้: ${b.why.map((w) => why(w).replace(/<[^>]+>/g, "")).join(" · ")}` : { regular_first:"ยังอยู่ในช่วงสิทธิ์รถประจำ", cargo_not_covered:"ประกันไม่ครอบคลุมเที่ยวนี้", job_not_open:"ปิดรับราคาแล้ว", job_taken: "มีผู้รับงานนี้ไปแล้ว", job_reserved: "งานนี้กำลังเสนอให้ผู้มีสิทธิ์ก่อน", staff_permission_denied: "บทบาทของท่านทำรายการนี้ไม่ได้", vehicle_not_found: "เลือกรถ", driver_not_found: "เลือกคนขับ" }[b.error] || (b.error === "invalid_input" ? { lat: "กรอกพิกัดจุดที่รถว่าง", free_at: "กรอกเวลาที่รถว่าง", "deadline.at": "เวลานัดต้องอยู่หลังเวลาที่รถว่าง", "deadline.lat": "กรอกพิกัดของนัด", max_detour_km: "ระยะอ้อมไม่ถูกต้อง" }[b.field] : null) || B.say(e); };
  function draw() {
    const v = V.find((x) => x.carrier_vehicle_id === F.vehicle_id); const tr = v && v.body_type === "tractor" ? EQ.filter((e) => e.kind === "trailer" && e.status === "active") : [];
    el.innerHTML = `<form data-bh class="panel">
      <div style="padding:14px;background:#edf8f2;border-radius:12px;margin-bottom:14px">
        ${s("trip_mode","ลักษณะเที่ยวรถ",opt(modes,F.trip_mode))}
        ${smart()?`<p>จับคู่เฉพาะงานที่บริษัทประกันยืนยันความเสียหายและสูญหาย ระบุพิกัดตามเส้นทางจริง เวลาประเทศไทย และน้ำหนักที่ยังรับได้</p>
        <div class="form-grid">${f("available_kg","รับเพิ่มได้ (กก.)",F.available_kg,'type="number" min="0.01" step="0.01" required')}
        ${f("end_point","พิกัดปลายทาง (ละติจูด, ลองจิจูด)",F.end_point,'required placeholder="13.7563, 100.5018"')}
        ${f("end_time","ต้องถึงปลายทางภายใน",F.end_time,'type="datetime-local" required')}</div>
        ${btn("ใช้ GPS ตอนนี้","data-gps")}
        <label><input style="width:auto" type="checkbox" data-follow ${F.follow?"checked":""}> ใช้ GPS ของอุปกรณ์นี้ทุกนาทีขณะเปิดหน้านี้สำหรับรถที่ว่างตอนนี้</label>
        <p>ให้ผู้ช่วยจัดรถใช้งานหรือจอดรถก่อนทำรายการ ระยะอ้อมและเวลาเป็นค่าประมาณ ตรวจเส้นทางจริงก่อนเสนอราคา</p>`:"งานทั่วไปไม่ได้ตรวจประกันสินค้าด้วยระบบรถผ่านทาง"}
      </div><div class="form-grid">${s("vehicle_id", "รถ", opt(Object.fromEntries(V.map((x) => [x.carrier_vehicle_id, `${x.license_plate}${x.body_type === "tractor" ? " (หัวลาก)" : ""}`])), F.vehicle_id, "— เลือก —"), "required")}${f("point", "จุดที่รถจะว่าง (ละติจูด, ลองจิจูด)", F.point, 'required placeholder="16.4322, 102.8236"')}${f("free_at", "ว่างตั้งแต่", F.free_at, 'type="datetime-local" required')}${f("max_detour_km", "ยอมวิ่งเพิ่มไม่เกิน (กม.)", F.max_detour_km, smart()?'type="number" min="0" max="500" required':'type="number" min="0"' )}${tr.length ? s("trailer_id", "หางที่ต่ออยู่", opt(Object.fromEntries(tr.map((e) => [e.equipment_id, `${e.registry_no} · ${e.type_th}`])), F.trailer_id, "ไม่ระบุ")) : ""}${s("days", "หางานภายใน", opt({ 0: "วันที่ว่าง", 1: "1 วัน", 3: "3 วัน", 7: "7 วัน" }, F.days ?? "3"))}</div>
      ${O ? `<div class="detail-line">${O.free ? `รถจะว่างที่ <strong>${esc(O.free.name)}</strong> ${esc(dt(O.free.at))} (จบงาน ${esc(O.free.job_no)})` : "รถไม่มีงานค้าง — กรอกจุดที่รถอยู่"}</div>${O.deadlines.map((d) => `<div class="detail-line">⏰ ${esc(d.kind_th)}: ${esc(d.label)} ภายใน <strong>${esc(dt(d.at))}</strong> <span class="muted">ระบบนับให้เอง</span></div>`).join("")}` : ""}
      <details ${smart()?"hidden":""} data-dl${F.d_open || F.d_at ? " open" : ""}><summary style="cursor:pointer;">เพิ่มนัดที่พลาดไม่ได้ (เช่น นัดด่าน)</summary><div class="form-grid" style="margin-top:6px;">${s("d_kind", "ประเภท", opt({ border: "นัดด่าน", return: "คืนตู้/หาง", other: "อื่น ๆ" }, F.d_kind))}${s("d_border", "ที่ด่าน", opt(Object.fromEntries(((O && O.borders) || []).map((b) => [b.border_id, b.name])), F.d_border, "— จุดอื่น กรอกพิกัด —"))}${F.d_border ? "" : f("d_point", "พิกัดของนัด", F.d_point)}${f("d_at", "ต้องถึงภายใน", F.d_at, 'type="datetime-local"')}</div></details>
      <div class="action-row"><button class="btn btn-primary btn-sm">${smart()?"ค้นหาและแจ้งงานทุกนาที":"หางานเที่ยวกลับ"}</button>${O ? btn("⚙️ ต้นทุนที่ใช้คิด", "data-cost") : ""}</div><div data-monitor ${interval?"":"hidden"} role="status">กำลังค้นหาเมื่อเปิดหน้านี้ ${btn("หยุดค้นหา","data-stop")}</div></form><div data-res aria-live="polite">${R ? result() : ""}</div>`;
  }
  const cost = (j) => `ค่าขนส่งสุทธิ ${num(j.net)} − วิ่งเพิ่ม ${num(j.added_km, 0)} กม. ${num(j.cost.distance)}${j.cost.wait ? ` − รอ ${num(j.wait_hours, 1)} ชม. ${num(j.cost.wait)}` : ""}${j.cost.swap ? ` − เปลี่ยนอุปกรณ์ ${num(j.cost.swap)}` : ""}`;
  function job(j, i) {
    return `<div class="item-card"${j.ok ? "" : ' style="opacity:.85;"'}><div class="row"><span class="title">${esc(j.origin_province)} → ${esc(j.dest_province)} · ${esc(j.cargo_desc)}</span>${j.ok ? `<span class="badge ${i === 0 ? "status-approved" : "status-active"}">${i === 0 ? "คุ้มที่สุด" : "ใช้ได้"}</span>` : '<span class="badge status-declined">ตัดออก</span>'}</div>
      <div class="detail-line">${esc(j.job_no)} · ${num(j.weight_tons)} ตัน · ${num(j.job_km, 0)} กม. · ${j.pricing_mode === "bidding" ? "ราคาอ้างอิง" : "ราคา"} <strong>${num(j.revenue)} บาท</strong></div>${B.board(j.border)}${RG.board(j.rig)}${summary(j.multi)}
      ${j.ok ? `<div class="detail-line" style="font-size:16px;">ได้เพิ่มจากการวิ่งเปล่า <strong style="color:${j.gain >= 0 ? "var(--green-900, #14532d)" : "#b42318"};">${num(j.gain)} บาท</strong></div><div class="detail-line muted">${cost(j)}</div><div class="detail-line">🕒 ถึงจุดรับ ${esc(dt(j.arrive_at))} · เริ่มขึ้นของ ${esc(dt(j.start_at))} · เสร็จ ${esc(dt(j.finish_at))}</div>${j.checks.map((k) => `<div class="detail-line">✅ ${esc(k.label)}: ถึง ${esc(dt(k.arrive_at))} เหลือเวลา ${num(k.slack_min / 60, 1)} ชม.</div>`).join("")}` : j.why.map((w) => `<div class="detail-line" style="color:#b42318;">❌ ${why(w)}</div>`).join("")}
      ${j.ok ? `<div class="action-row" style="flex-wrap:wrap;">${j.insured ? `<div style="width:100%">ยืนยันประกันสินค้าแล้ว · อ้อมประมาณ ${num(j.route_extra_km)} กม. · ข้อเสนอมีอายุสูงสุด 30 นาที</div>
          <label>ราคาเสนอ (บาท) <input style="width:140px" type="number" min="0.01" max="10000000" step="0.01" data-price="${j.job_id}" value="${Number(j.bid_price||j.revenue)}"></label>
          ${btn(j.bid_price?"เสนอราคาใหม่":"เสนอราคา", 'data-pass="'+j.job_id+'"',"btn-approve")}
          ${btn(j.bid_price?"ถอนข้อเสนอ":"ปฏิเสธ", 'data-skip="'+j.job_id+'"')}` : j.pricing_mode === "bidding" ? btn("ไปเสนอราคา", "data-tobid") : `<select data-drv="${j.job_id}" aria-label="คนขับ" style="max-width:220px;"><option value="">— เลือกคนขับ —</option>${DR.map((d) => `<option value="${d.driver_id}">${esc(d.full_name)}</option>`).join("")}</select>${btn("✔ รับงานและจองรถ", `data-take="${j.job_id}"`, "btn-approve")}`}</div>` : ""}</div>`;
  }
  const grid = (l) => (l.length ? `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${l.map(job).join("")}</div>` : "");
  function result() {
    const offers=R.active?.length?`<div class="panel"><strong>ข้อเสนอของบริษัท</strong>${R.active.map(a=>`<p>${esc(a.job_no)} · ${num(a.price)} บาท · ${a.status==="assigned"?"ได้งานแล้ว • ดูหน้างานเรียกรถเพื่อจัดคนขับ":`ถึง ${esc(dt(a.expires))} ${btn("ถอนข้อเสนอ",'data-skip="'+a.job_id+'"')}`}</p>`).join("")}</div>`:"";
    return `${offers}<div class="section-title" style="font-size:16px; margin-top:24px;">ถ้าไม่รับงานกลับ</div><div class="panel"><div class="detail-line">${R.empty.km ? `วิ่งเปล่าไป ${esc(R.empty.to)} ${num(R.empty.km, 0)} กม. ต้นทุนราว ${num(R.empty.cost)} บาท` : R.empty.to ? `นัดถัดไป (${esc(R.empty.to)}) อยู่จุดเดียวกับที่รถว่าง ไม่ต้องวิ่งเปล่า` : "ไม่มีนัดถัดไป — เทียบกับจอดรออยู่ที่เดิม"}</div><div class="detail-line muted">${R.estimated.map(esc).join(" ")} เป็นค่าประมาณ (${num(R.cost.cost_per_km)} บาท/กม. รอ ${num(R.cost.wait_cost_per_hour)} บาท/ชม.${R.cost.own ? "" : " — ค่ากลาง ตั้งของบริษัทท่านได้"}) · ระยะของงานเป็นระยะถนนตามราคา</div></div>
      <div class="section-title" style="font-size:16px;">งานที่ใช้ได้ (${R.fit.length})</div>${grid(R.fit) || '<div class="empty-state">ยังไม่มีงานที่ทันนัดและรถใช้ได้ — ลองเพิ่มจำนวนวันหรือระยะที่ยอมวิ่งเพิ่ม</div>'}${R.rejected.length ? `<details style="margin-top:14px;"${R.rejected.some((j) => R.fit[0] && j.revenue > R.fit[0].revenue) || !R.fit.length ? " open" : ""}><summary style="cursor:pointer; font-weight:600;">งานที่ตัดออก (${R.rejected.length}) — รวมงานที่ราคาสูงกว่าแต่ไม่ทันนัด</summary><div style="height:10px;"></div>${grid(R.rejected)}</details>` : ""}`;
  }
  async function options() { O = null; if (F.vehicle_id) { try { O = await API.get(`/logistics/backhaul/options?vehicle_id=${F.vehicle_id}`); if (O.free) { F.point = `${O.free.lat}, ${O.free.lng}`; F.free_at = K.local(O.free.at); } else if (!F.free_at) F.free_at = K.local(new Date(Date.now() + 36e5)); } catch (e) { toast(say(e), true); } } draw(); }
  const input = () => { const p = (x) => { const [lat, lng] = String(x || "").split(",").map((y) => Number(y.trim())); return { lat, lng }; }; return { vehicle_id: F.vehicle_id, ...p(F.point), free_at: K.iso(F.free_at), max_detour_km: F.max_detour_km || null, trailer_id: F.trailer_id || null, days: Number(F.days ?? 3), ...(smart()?{trip_mode:F.trip_mode,available_kg:Number(F.available_kg),max_detour_km:Number(F.max_detour_km),deadline:{kind:"other",...p(F.end_point),at:K.iso(F.end_time),label:"ปลายทางรถ"}}:F.d_at ? { deadline: { kind: F.d_kind || "border", border_id: F.d_border || null, ...(F.d_border ? {} : p(F.d_point)), at: K.iso(F.d_at) } } : {}) }; };
  async function load() { try { [V, DR, EQ] = await Promise.all([API.get("/logistics/vehicles"), API.get("/logistics/drivers"), API.get("/transport-network/equipment").then((r) => r.equipment).catch(() => [])]); V = V.filter((v) => v.status === "active"); DR = DR.filter((d) => d.status === "active"); draw(); } catch (e) { el.innerHTML = `<div class="empty-state">${esc(say(e))}</div>`; } }
  el.addEventListener("input",e=>{
    if(!e.target.closest("[data-bh]"))return;
    stop();last=null;R=null;el.querySelector("[data-res]").innerHTML="";
    if(e.target.name)F[e.target.name]=e.target.value;
    if(e.target.hasAttribute("data-follow"))F.follow=e.target.checked;
  });
  el.addEventListener("change", (e) => { if(e.target.name==="trip_mode"){F.follow=false;hidden.clear();draw();}else if (e.target.name === "vehicle_id") { hidden.clear();F.available_kg="";F.point="";F.follow=false;R = null; F.trailer_id = ""; options(); } else if (e.target.name === "d_border") draw(); });
  el.addEventListener("toggle", (e) => { if (e.target.matches("[data-dl]")) F.d_open = e.target.open; }, true);
  el.addEventListener("submit", async (e) => { e.preventDefault(); const b = e.target.querySelector("button.btn-primary"); b.disabled = true; try { await scan(); } finally { b.disabled=false; } });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset; if(d.stop!==undefined){stop();F.follow=false;R=null;last=null;draw();return;}
    if(d.gps!==undefined){stop();R=null;el.querySelector("[data-res]").innerHTML="";try{await locate();}catch{toast("อ่าน GPS ไม่ได้ โปรดกรอกพิกัด",true);}return;}
    if(d.pass||d.skip){
      const id=d.pass||d.skip;
      const j=R?.fit.find(x=>x.job_id===id);
      const pending=d.skip && R?.active?.some(a=>a.job_id===id && a.status==="open");
      if(!last || (!pending && !j?.insured))return;
      const url="/transport-network/carrier/jobs/"+id+"/bid";
      b.disabled=true;
      try{
        if(d.pass){
          const price=el.querySelector('[data-price="'+id+'"]');
          if(!price.reportValidity() || !(+price.value>0))return;
          if(!window.confirm("เสนอ "+price.value+" บาท สำหรับงาน "+j.job_no+" และจองรถเมื่อผู้ส่งยืนยัน?"))return;
          await API.put(url,{price:Number(price.value),passing:last});
          toast("ส่งข้อเสนอแล้ว เมื่อได้รับเลือกให้ระบุคนขับในหน้างานเรียกรถ");
        }else{
          if(pending || j?.bid_price){if(!window.confirm("ถอนข้อเสนอนี้?"))return;await API.post(url+"/withdraw",{});}
          hidden.add(id);
        }
        await scan();
      }catch(err){toast(say(err),true);}finally{b.disabled=false;}
      return;
    }
    if (d.tobid !== undefined) { document.querySelector('.logistics-nav-item[data-page="transport-jobs"]').click(); return; }
    if (d.cost !== undefined) { const k = O.cost; K.dialog(`<form>${K.head("ต้นทุนของบริษัท (ใช้เปรียบเทียบเท่านั้น)")}<div class="form-grid">${f("cost_per_km", "วิ่ง (บาท/กม.)", k.cost_per_km, 'type="number" min="0" step="any" required')}${f("wait_cost_per_hour", "รอ (บาท/ชม.)", k.wait_cost_per_hour, 'type="number" min="0" step="any" required')}${f("swap_cost", "เปลี่ยนหาง/ตู้ (บาท/ครั้ง)", k.swap_cost, 'type="number" min="0" step="any" required')}</div>${K.foot("บันทึก")}</form>`, async (v) => { const r = await API.put("/logistics/backhaul/costs", v); O.cost = r.cost; toast("บันทึกแล้ว — กดหางานอีกครั้งเพื่อคิดใหม่"); }); return; }
    if (!d.take) return; const drv = el.querySelector(`[data-drv="${d.take}"]`).value; if (!drv) { toast("เลือกคนขับ", true); return; } if (!window.confirm("รับงานนี้และจองรถทันที?")) return; b.disabled = true;
    try { const r = await API.post("/logistics/backhaul/accept", { ...last, job_id: d.take, driver_id: drv }); toast(`ได้งาน ${r.job_no} และจองรถแล้ว — ดูที่หน้างานเรียกรถ`); R = null; await options(); } catch (x) { toast(say(x), true); b.disabled = false; }
  });
  window.addEventListener("pagehide",stop);
  document.querySelectorAll(".logistics-nav-item").forEach(b=>b.addEventListener("click",()=>{stop();F.follow=false;R=null;last=null;}));
  document.querySelectorAll('[data-page="backhaul"]').forEach((b) => b.addEventListener("click", load));
}());
