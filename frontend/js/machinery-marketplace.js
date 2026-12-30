/*
 * เรียกเครื่องจักรกล (เกษตรกร): เลือกงาน → แปลง → วัน → AI คัดรถมาให้พิจารณา → ยืนยัน แล้วติดตามจนรถรับงาน
 * API: GET /farmer/machinery-start · POST /farmer/machinery-picks · /machinery-providers · GET/POST /farmer/machinery-bookings (backend/src/lib/machineryCall.js)
 */
(function machineryCall() {
  const session = AgroLinkAPI.requireSessionOrRedirect(); if (!session) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const num = (n) => Number(n).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  let toastT; function toast(m, bad) { const e = $("toast"); e.textContent = m; e.className = "toast show" + (bad ? " error" : ""); clearTimeout(toastT); toastT = setTimeout(() => { e.className = "toast"; }, 3600); }
  const ERR = { machinery_listing_not_found: "เจ้าของรถรายนี้ปิดรับงานแล้ว เลือกรายอื่น", not_coop_member: "ท่านไม่ได้เป็นสมาชิกของสหกรณ์ที่เลือก", invalid_preferred_date: "เลือกวันที่ใหม่ ต้องเป็นวันนี้หรือหลังจากนี้", invalid_quantity: "ตรวจจำนวนอีกครั้ง",
    invalid_place: "ตำแหน่งแปลงต้องอยู่ในประเทศไทย", invalid_place_note: "จุดสังเกตยาวเกิน 300 ตัวอักษร", unit_not_found: "ไม่พบแปลงนี้ เลือกแปลงใหม่", booking_not_cancellable: "เจ้าของรถตอบแล้ว ยกเลิกในระบบไม่ได้ โทรคุยกับเจ้าของรถ" };
  const why = (e) => ERR[(e && e.body && e.body.error) || (e && e.message)] || "ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง";
  const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  const at = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`);
  const thDay = (d) => at(d).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  // วันที่จาก API เป็นเวลาเที่ยงคืนของเซิร์ฟเวอร์ (คอลัมน์ date)
  const dateOnly = (v) => String(v || "").slice(0, 10);

  const JOB = { plow_rough: ["🚜", "ไถดะ"], plow_secondary_seed: ["🌱", "ไถแปรและหว่าน"], rotary_till: ["⚙️", "ปั่นดิน"], laser_land_leveling: ["📐", "ปรับพื้นที่ด้วยเลเซอร์"], spraying: ["🚁", "ฉีดพ่นสารเคมี"], harvesting: ["🌾", "เกี่ยวข้าว"],
    trucking: ["🚚", "รถบรรทุก"], drying: ["☀️", "ลานตาก"], straw_baling: ["📦", "อัดก้อนฟาง"], straw_pelletizing: ["🔸", "อัดเม็ดฟาง"], machinery_rental: ["🔧", "เช่าเครื่องจักร"], awd_sensor_rental: ["💧", "เช่าเซนเซอร์วัดน้ำ"] };
  const ORDER = Object.keys(JOB);
  const unit = (p) => String(p || "").replace(/^บาท\//, "");
  const countable = (p) => /^บาท\/[^-]+$/.test(String(p || ""));
  const COME = (k) => !["drying", "awd_sensor_rental", "machinery_rental"].includes(k);   // งานที่รถต้องไปถึงแปลง

  const S = { start: null, step: 1, prov: "", dist: "", list: [], job: "", plot: null, qty: "", pt: "", note: "", date: "", pick: null, skip: [], coop: "", msg: "", sending: false, ai: null, aiKey: "" };
  const first = () => S.list.find((x) => x.service_key === S.job);
  const provName = (c) => (TH_PROVINCES.find(([k]) => k === c) || [])[1] || "ทุกจังหวัด";
  const plotName = (p, i) => `แปลงที่ ${i + 1}${p.commodity ? ` · ${p.commodity}` : ""}`;
  const total = (l) => (countable(l.price_unit) && Number(S.qty) > 0 ? Math.round(Number(l.unit_price) * Number(S.qty) * 100) / 100 : null);

  // ---------------------------------------------------------------- ขั้นที่ทำแล้ว (กดเพื่อแก้)
  function doneRow(n, title, sub) { return `<button type="button" class="mc-done" data-go="${n}"><span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span><em>แก้</em></button>`; }
  function doneRows() {
    const out = [];
    if (S.step > 1) out.push(doneRow(1, JOB[S.job] ? JOB[S.job][1] : first().label_th, `${S.prov ? `จังหวัด${provName(S.prov)}` : "ทุกจังหวัด"}`));
    if (S.step > 2) out.push(doneRow(2, `${S.qty ? `${num(S.qty)} ${unit(first().price_unit)}` : "ยังไม่ระบุจำนวน"}`, [S.plot ? plotName(S.plot, S.start.plots.indexOf(S.plot)) : (S.pt ? "ปักตำแหน่งแล้ว" : ""), S.note].filter(Boolean).join(" · ")));
    if (S.step > 3) out.push(doneRow(3, thDay(S.date)));
    return out.join("");
  }
  const head = (t) => `<p class="mc-no">ขั้นที่ ${Math.min(S.step, 4)} จาก 4</p><h2 tabindex="-1">${esc(t)}</h2>`;
  const err = () => (S.msg ? `<p class="mc-err" role="alert">${esc(S.msg)}</p>` : "");

  function step1() {
    const jobs = {}; S.list.forEach((x) => { (jobs[x.service_key] = jobs[x.service_key] || []).push(x); });
    const keys = Object.keys(jobs).sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
    const opt = (rows, v, all) => `<option value="">${all}</option>` + rows.map(([c, n]) => `<option value="${esc(c)}"${c === v ? " selected" : ""}>${esc(n)}</option>`).join("");
    return `${head("ต้องการให้รถทำอะไร")}
      <div class="mc-area"><div><label class="l" for="mcProv">แปลงอยู่จังหวัด</label><select id="mcProv">${opt(TH_PROVINCES, S.prov, "ทุกจังหวัด")}</select></div>
        <div><label class="l" for="mcDist">อำเภอ</label><select id="mcDist"${S.prov ? "" : " disabled"}>${opt(TH_DISTRICTS.filter((d) => d[2] === S.prov), S.dist, "ทุกอำเภอ")}</select></div></div>
      ${keys.length ? `<div class="mc-jobs">${keys.map((k) => { const r = jobs[k]; const j = JOB[k] || ["🚜", r[0].label_th]; const low = r.reduce((a, b) => (Number(b.unit_price) < Number(a.unit_price) ? b : a));
    return `<button type="button" class="mc-job" data-job="${esc(k)}" aria-pressed="${S.job === k}"><i aria-hidden="true">${j[0]}</i><b>${esc(j[1])}</b><small>เริ่ม ${num(low.unit_price)} ${esc(low.price_unit)}</small><small>มีให้เลือก ${r.length} ราย</small></button>`; }).join("")}</div>`
    : `<div class="empty-state">ยังไม่มีเจ้าของรถเปิดรับงานในพื้นที่นี้${S.dist ? `<br><button type="button" class="btn btn-ghost" data-wide="dist" style="margin-top:10px;">ดูทั้งจังหวัด</button>` : S.prov ? `<br><button type="button" class="btn btn-ghost" data-wide="prov" style="margin-top:10px;">ดูทุกจังหวัด</button>` : ""}</div>`}`;
  }
  function step2() {
    const u = unit(first().price_unit); const come = COME(S.job); const plots = S.start.plots;
    return `${head(come ? "ให้รถไปที่แปลงไหน" : "ต้องการใช้เท่าไร")}
      ${come && plots.length ? plots.map((p, i) => `<button type="button" class="mc-pick" data-plot="${i}" aria-pressed="${S.plot === p}"><span><b>${esc(plotName(p, i))}</b><small>${num(p.area_rai)} ไร่ · มีตำแหน่งแปลงแล้ว</small></span></button>`).join("")
        + `<button type="button" class="mc-pick" data-plot="x" aria-pressed="${!S.plot}"><span><b>แปลงอื่น</b><small>ปักตำแหน่งเอง</small></span></button>` : ""}
      <div class="mc-f"><label class="l" for="mcQty">${u === "ไร่" ? "ทำกี่ไร่" : `จำนวน (${esc(u)})`}</label><div class="mc-qty"><input id="mcQty" type="number" inputmode="decimal" min="0.25" step="any" value="${esc(S.qty)}"><span>${esc(u)}</span></div></div>
      ${come && !S.plot ? `<div class="mc-f"><label class="l">ตำแหน่งแปลง</label><div class="mc-row"><button type="button" class="btn btn-ghost" id="mcHere">📍 ฉันอยู่ที่แปลง</button><button type="button" class="btn btn-ghost" id="mcMapBtn">🗺️ ปักบนแผนที่</button></div>
        <input type="hidden" id="mcPt" value="${esc(S.pt)}"><div class="mc-map" id="mcMap"></div><p class="mc-ok" id="mcPtOk"${S.pt ? "" : " hidden"}>✓ ได้ตำแหน่งแปลงแล้ว</p></div>` : ""}
      <div class="mc-f"><label class="l" for="mcNote">${come ? "จุดสังเกตหรือทางเข้า" : "บอกเจ้าของรถเพิ่มเติม"}</label><textarea id="mcNote" maxlength="300" placeholder="${come ? "เช่น หลังวัดบ้านหนองบัว ทางลูกรัง" : "ไม่กรอกก็ได้"}">${esc(S.note)}</textarea></div>
      ${err()}<button type="button" class="btn btn-primary mc-go" id="mcNext2">ถัดไป</button>`;
  }
  function step3() {
    const names = ["วันนี้", "พรุ่งนี้", "มะรืนนี้"]; const quick = [0, 1, 2, 3, 4, 5, 6].map(day);
    return `${head("ให้รถมาวันไหน")}<div class="mc-days">${quick.map((d, i) => `<button type="button" class="mc-day" data-day="${d}" aria-pressed="${S.date === d}"><small>${names[i] || at(d).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "long" }).replace("วัน", "")}</small><b>${at(d).getUTCDate()}</b><small>${at(d).toLocaleDateString("th-TH", { timeZone: "UTC", month: "short" })}</small></button>`).join("")}</div>
      <div class="mc-f"><label class="l" for="mcDate">หรือเลือกวันอื่น</label><input id="mcDate" type="date" min="${day(0)}" value="${quick.includes(S.date) ? "" : esc(S.date)}"></div>${err()}`;
  }
  // AI คัดรถ: เรียกเมื่อถึงขั้นเลือกรถ · ผลชุดเดิมใช้ซ้ำจนกว่าจะเปลี่ยนงาน พื้นที่ วัน หรือจำนวน · คัดไม่ได้ = แสดงรายชื่อทั้งหมด
  const askKey = () => JSON.stringify([S.job, S.prov, S.dist, S.date, S.qty, S.skip]);
  async function loadPicks() {
    const key = askKey(); if (S.aiKey === key) return; S.aiKey = key; S.ai = null; let r;
    try { r = await AgroLinkAPI.post("/farmer/machinery-picks", { service_key: S.job, preferred_date: S.date, quantity: S.qty ? Number(S.qty) : undefined, province_code: S.prov || undefined, district_code: S.dist || undefined, skip_org_ids: S.skip }); } catch (e) { r = { picks: [] }; }
    if (S.aiKey !== key) return; S.ai = r; if (S.step === 4) draw();
  }
  function car(l, p, best) {
    const t = total(l); return `<div class="mc-car${best ? " best" : ""}">${best ? `<p class="mc-best">เหมาะที่สุด</p>` : ""}<div class="top"><div><b class="n">${esc(l.org_name)}</b>${l.featured && !p ? ` <span class="badge status-approved">แนะนำ</span>` : ""}<span class="d">${num(l.unit_price)} ${esc(l.price_unit)}</span>${!p && l.done_count ? `<span class="d">ทำงานผ่านระบบเสร็จแล้ว ${num(l.done_count)} งาน</span>` : ""}</div>
      ${t !== null ? `<div class="sum"><small>ประมาณ</small><b>${num(t)}</b> บาท</div>` : ""}</div>
      ${p && (p.reasons.length || p.watch.length) ? `<ul class="mc-why">${p.reasons.map((x) => `<li class="y">${esc(x)}</li>`).join("")}${p.watch.map((x) => `<li class="w">${esc(x)}</li>`).join("")}</ul>` : ""}
      <button type="button" class="btn ${p && !best ? "btn-ghost" : "btn-primary"}" data-pick="${l.listing_id}">เลือกรายนี้</button></div>`;
  }
  function step4() {
    const rows = S.list.filter((x) => x.service_key === S.job && !S.skip.includes(x.org_id)).sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || Number(a.unit_price) - Number(b.unit_price));
    if (!rows.length) return `${head("เลือกรถ")}<div class="empty-state">ไม่มีเจ้าของรถรายอื่นในพื้นที่นี้<br><button type="button" class="btn btn-ghost" data-go="1" style="margin-top:10px;">เปลี่ยนพื้นที่</button></div>`;
    if (S.aiKey !== askKey() || !S.ai) { setTimeout(loadPicks, 0); return `${head("กำลังคัดรถให้ท่าน")}<div class="mc-wait" role="status"><span></span>ดูราคา พื้นที่ ประวัติงาน และคิววันนั้น</div>`; }
    const picks = S.ai.picks.map((p) => ({ p, l: rows.find((x) => x.listing_id === p.listing_id) })).filter((x) => x.l); if (!picks.length) return head("เลือกรถ") + rows.map((l) => car(l)).join("");
    const one = rows.length === 1; const rest = rows.filter((l) => !picks.some((x) => x.l === l));
    return `${head(one ? "มีเจ้าของรถรายเดียวในพื้นที่นี้" : S.ai.by_ai ? `AI คัดรถมาให้พิจารณา ${picks.length} ราย` : `คัดรถมาให้พิจารณา ${picks.length} ราย`)}${picks.map((x, i) => car(x.l, x.p, i === 0 && !one)).join("")}
      ${one ? "" : `<p class="mc-hint">${S.ai.by_ai ? "AI ดูจากราคา พื้นที่ ประวัติงาน และคิววันนั้น ท่านเป็นคนตัดสินใจ" : "ดูจากราคา พื้นที่ ประวัติงาน และคิววันนั้น ท่านเป็นคนตัดสินใจ"}</p>`}
      ${rest.length ? `<details class="mc-all"><summary>ดูรายอื่นอีก ${rest.length} ราย</summary>${rest.map((l) => car(l)).join("")}</details>` : ""}`;
  }
  function step5() {
    const l = S.pick; const t = total(l); const cs = S.start.coops;
    return `<h2 tabindex="-1">ตรวจแล้วกดเรียกเครื่องจักรกล</h2><table class="mc-sum"><tr><td>รถ</td><td><b>${esc(l.org_name)}</b></td></tr><tr><td>งาน</td><td>${esc(l.label_th)}${S.qty ? ` ${num(S.qty)} ${esc(unit(l.price_unit))}` : ""}</td></tr><tr><td>วันที่</td><td>${esc(thDay(S.date))}</td></tr>
      ${S.plot || S.note ? `<tr><td>แปลง</td><td>${esc([S.plot ? plotName(S.plot, S.start.plots.indexOf(S.plot)) : "", S.note].filter(Boolean).join(" · "))}</td></tr>` : ""}
      <tr><td>ค่าบริการ</td><td>${t !== null ? `<span class="big">ประมาณ ${num(t)} บาท</span><br>` : ""}${num(l.unit_price)} ${esc(l.price_unit)}</td></tr></table>
      ${cs.length ? `<div class="mc-f"><label class="l" for="mcCoop">เรียกในนามสมาชิกสหกรณ์</label><select id="mcCoop">${cs.length > 1 ? `<option value="">ไม่ระบุสหกรณ์</option>` : ""}${cs.map((c) => `<option value="${c.org_id}"${S.coop === c.org_id ? " selected" : ""}>${esc(c.org_name)}</option>`).join("")}</select><p class="mc-hint">ราคาเท่าเดิม ไม่มีบวกเพิ่ม</p></div>` : ""}
      <p class="mc-hint">จ่ายเงินให้เจ้าของรถที่หน้างาน ตามจำนวนที่ทำจริง เจ้าของรถจะเห็นชื่อ เบอร์โทร และตำแหน่งแปลงของท่าน</p>
      ${err()}<button type="button" class="btn btn-primary mc-go" id="mcSend"${S.sending ? " disabled" : ""}>🚜 เรียกเครื่องจักรกล</button><button type="button" class="btn btn-ghost mc-go" style="margin-top:8px;" data-go="4">เลือกรถรายอื่น</button>`;
  }
  function draw(focus) {
    $("call").innerHTML = doneRows() + `<div class="mc-step">${[step1, step2, step3, step4, step5][S.step - 1]()}</div>`;
    if (S.step === 2) wirePlace();
    if (focus) { const h = $("call").querySelector(".mc-step h2"); h.focus({ preventScroll: true }); const y = $("call").getBoundingClientRect().top + window.scrollY - 12; window.scrollTo({ top: y, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }
  }
  function go(n) { S.step = n; S.msg = ""; draw(true); }

  function wirePlace() {
    const pt = $("mcPt"); if (!pt) return; const m = AgroLinkOrderDelivery.pinMap($("mcMap"), pt);
    pt.addEventListener("change", () => { S.pt = pt.value; $("mcPtOk").hidden = !S.pt; const e = $("call").querySelector(".mc-err"); if (e) { S.msg = ""; e.remove(); } });
    $("mcMapBtn").addEventListener("click", async () => { await m.open(); if ($("mcMap").style.display === "none") toast("เปิดแผนที่ไม่ได้ พิมพ์จุดสังเกตแทนได้", true); });
    $("mcHere").addEventListener("click", () => {
      if (!navigator.geolocation) { toast("เครื่องนี้หาตำแหน่งไม่ได้ พิมพ์จุดสังเกตแทนได้", true); return; } const b = $("mcHere"); b.disabled = true; b.textContent = "กำลังหาตำแหน่ง…";
      const end = () => { b.disabled = false; b.textContent = "📍 ฉันอยู่ที่แปลง"; };
      navigator.geolocation.getCurrentPosition((p) => { end(); m.set(p.coords.latitude, p.coords.longitude); m.open(); }, () => { end(); toast("หาตำแหน่งไม่ได้ เปิดตำแหน่งในมือถือ หรือพิมพ์จุดสังเกตแทน", true); }, { enableHighAccuracy: true, timeout: 15000 });
    });
  }
  function keep2() { if ($("mcQty")) { S.qty = $("mcQty").value; S.note = $("mcNote").value.trim(); } }

  async function loadList() {
    const q = new URLSearchParams(); if (S.prov) q.set("province_code", S.prov); if (S.prov && S.dist) q.set("district_code", S.dist);
    S.list = await AgroLinkAPI.get(`/farmer/machinery-providers${q.toString() ? `?${q}` : ""}`);
  }
  async function area() { try { await loadList(); if (!first()) S.job = ""; draw(); } catch (e) { toast(why(e), true); } }

  $("call").addEventListener("change", (e) => {
    if (e.target.id === "mcProv") { S.prov = e.target.value; S.dist = ""; area(); } else if (e.target.id === "mcDist") { S.dist = e.target.value; area(); }
    else if (e.target.id === "mcDate" && e.target.value) { if (e.target.value < day(0)) { S.msg = ERR.invalid_preferred_date; draw(); return; } S.date = e.target.value; go(4); } else if (e.target.id === "mcCoop") S.coop = e.target.value;
  });
  $("call").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.go) { go(Number(d.go)); return; }
    if (d.wide) { if (d.wide === "prov") S.prov = ""; S.dist = ""; area(); return; }
    if (d.job) { const old = first(); S.job = d.job; S.skip = []; if (!old || unit(old.price_unit) !== unit(first().price_unit)) S.qty = ""; if (S.start.plots.length && COME(S.job) && !S.plot && !S.pt) S.plot = S.start.plots[0]; if (S.plot && !S.qty && unit(first().price_unit) === "ไร่") S.qty = String(Number(S.plot.area_rai)); go(2); return; }
    if (d.plot) { keep2(); S.plot = d.plot === "x" ? null : S.start.plots[Number(d.plot)]; if (unit(first().price_unit) === "ไร่") S.qty = S.plot ? String(Number(S.plot.area_rai)) : ""; S.msg = ""; draw(); return; }
    if (b.id === "mcNext2") {
      keep2(); S.msg = !(Number(S.qty) > 0) ? `กรอกจำนวน${unit(first().price_unit)}ก่อน` : COME(S.job) && !S.plot && !S.pt && S.note.length < 3 ? "ปักตำแหน่งแปลง หรือพิมพ์จุดสังเกตให้รถไปถูก" : "";
      if (S.msg) { draw(); $("call").querySelector(".mc-err").scrollIntoView({ block: "center" }); return; } go(S.date && S.date >= day(0) ? 4 : 3); return;
    }
    if (d.day) { S.date = d.day; go(4); return; }
    if (d.pick) { S.pick = S.list.find((x) => x.listing_id === d.pick); if (S.start.coops.length === 1) S.coop = S.start.coops[0].org_id; go(5); return; }
    if (b.id === "mcSend" && !S.sending) {
      S.sending = true; S.msg = ""; b.disabled = true; const [lat, lng] = S.pt.split(",").map(Number); const pin = !S.plot && COME(S.job) && S.pt;
      try {
        await AgroLinkAPI.post("/farmer/machinery-bookings", { listing_id: S.pick.listing_id, preferred_date: S.date, quantity: S.qty ? Number(S.qty) : undefined, unit_id: S.plot && COME(S.job) ? S.plot.unit_id : undefined, place_lat: pin ? lat : undefined, place_lng: pin ? lng : undefined,
          place_note: S.note || undefined, farmer_note: S.start.ready ? undefined : S.note || undefined, coop_org_id: S.coop || undefined, pick_id: (S.ai && S.ai.pick_id) || undefined });
        S.sending = false; S.pick = null; S.step = 1; S.job = ""; S.plot = null; S.qty = ""; S.pt = ""; S.note = ""; S.date = ""; S.skip = []; S.ai = null; S.aiKey = ""; toast("ส่งคำขอแล้ว รอเจ้าของรถตอบ"); await mine(); draw(); window.scrollTo({ top: 0 });
      } catch (x) { S.sending = false; S.msg = why(x); draw(); }
    }
  });

  // ---------------------------------------------------------------- งานของท่าน
  const TITLE = { Requested: ["", "⏳ รอเจ้าของรถตอบ"], Accepted: ["ok", "✅ เจ้าของรถรับงานแล้ว"], Declined: ["no", "เจ้าของรถรับงานนี้ไม่ได้"], Cancelled: ["", "ยกเลิกแล้ว"], Completed: ["ok", "งานเสร็จแล้ว"] };
  let rows = []; let timer = null;
  const money = (b) => (b.est_total ? `ประมาณ ${num(b.est_total)} บาท (${num(b.unit_price)} ${b.price_unit})` : `${num(b.unit_price)} ${b.price_unit}`);
  const isNow = (b) => b.status === "Requested" || b.status === "Accepted" || (b.status === "Declined" && b.decided_at && Date.now() - Date.parse(b.decided_at) < 3 * 864e5 && dateOnly(b.preferred_date) >= day(0)
    && !rows.some((x) => x.service_key === b.service_key && x.status !== "Declined" && x.status !== "Cancelled" && x.requested_at > b.requested_at));
  function mineCard(b) {
    const [cls, title] = TITLE[b.status]; const where = b.place_note || b.farmer_note;
    return `<div class="mc-mine ${cls}"><h3>${title}</h3><p><b>${esc(b.org_name)}</b></p><p>${esc(b.label_th)}${b.quantity_note ? ` ${esc(b.quantity_note)}` : ""}</p><p>${esc(thDay(dateOnly(b.preferred_date)))}</p><p>${esc(money(b))}</p>${where ? `<p class="mc-hint">${esc(where)}</p>` : ""}${b.coop_name ? `<p class="mc-hint">🤝 ${b.booked_by === "coop" ? "สหกรณ์เรียกให้" : "ในนามสมาชิก"} ${esc(b.coop_name)}</p>` : ""}
      ${b.status === "Accepted" ? (b.provider_phone ? `<div class="mc-row"><a class="btn btn-primary" href="tel:${esc(b.provider_phone)}">📞 โทรหาเจ้าของรถ ${esc(b.provider_phone)}</a></div>` : `<p class="mc-hint">เจ้าของรถมีเบอร์ของท่านแล้ว และจะโทรหาก่อนวันงาน</p>`) + `<p class="mc-hint">จ่ายเงินที่หน้างานตามจำนวนที่ทำจริง</p>` : ""}
      ${b.status === "Declined" ? `${b.decided_reason ? `<p>เหตุผล: ${esc(b.decided_reason)}</p>` : ""}<div class="mc-row"><button type="button" class="btn btn-primary" data-again="${b.booking_id}">เลือกรถรายอื่น</button></div>` : ""}
      ${b.status === "Requested" && b.booked_by !== "coop" ? `<div class="mc-row"><button type="button" class="btn btn-ghost" data-cancel="${b.booking_id}">ยกเลิกคำขอ</button></div>` : ""}</div>`;
  }
  function pastRow(b) { return `<div class="mc-old"><b>${esc(b.label_th)}${b.quantity_note ? ` ${esc(b.quantity_note)}` : ""}</b> · ${esc(TITLE[b.status][1])}<small>${esc(b.org_name)} · ${esc(thDay(dateOnly(b.preferred_date)))}</small>${b.status === "Completed" ? `<small>ค่าบริการที่เจ้าของรถบันทึก <b>${num(b.completed_amount)} บาท</b></small>` : ""}${b.status === "Declined" && b.decided_reason ? `<small>เหตุผล: ${esc(b.decided_reason)}</small>` : ""}</div>`; }
  async function mine() {
    let list; try { list = await AgroLinkAPI.get("/farmer/machinery-bookings"); } catch (e) { if (!rows.length) $("mine").innerHTML = `<div class="empty-state">โหลดงานของท่านไม่สำเร็จ ลองเปิดหน้านี้ใหม่</div>`; return; }
    const before = new Map(rows.map((b) => [b.booking_id, b.status])); rows = list;
    rows.forEach((b) => { if (before.get(b.booking_id) === "Requested" && b.status === "Accepted") toast(`${b.org_name} รับงานแล้ว`); });
    const now = rows.filter(isNow); const old = rows.filter((b) => !now.includes(b));
    const html = now.length ? `<h2>งานของท่าน</h2>${now.map(mineCard).join("")}<h2 style="margin-top:20px;">เรียกเครื่องจักรกลเพิ่ม</h2>` : ""; if ($("mine").innerHTML !== html && $("mine").dataset.h !== html) { $("mine").innerHTML = html; $("mine").dataset.h = html; }
    const open = $("past").querySelector("details[open]"); $("past").innerHTML = old.length ? `<details${open ? " open" : ""}><summary>งานที่ผ่านมา ${old.length} รายการ</summary>${old.map(pastRow).join("")}</details>` : "";
    clearTimeout(timer); if (rows.some((b) => b.status === "Requested")) timer = setTimeout(() => { if (document.hidden) timer = null; else mine(); }, 20000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S.start) mine(); });
  $("mine").addEventListener("click", async (e) => {
    const c = e.target.closest("[data-cancel]"); const a = e.target.closest("[data-again]");
    if (c) { if (!window.confirm("ยกเลิกคำขอนี้?")) return; c.disabled = true; try { await AgroLinkAPI.post(`/farmer/machinery-bookings/${c.dataset.cancel}/cancel`, {}); toast("ยกเลิกแล้ว"); } catch (x) { toast(why(x), true); } await mine(); return; }
    if (a) {
      const b = rows.find((x) => x.booking_id === a.dataset.again); S.job = b.service_key; S.plot = S.start.plots.find((p) => p.unit_id === b.unit_id) || null; S.qty = b.quantity ? String(Number(b.quantity)) : ""; S.note = b.place_note || b.farmer_note || ""; S.pt = !S.plot && b.place_lat ? `${b.place_lat}, ${b.place_lng}` : "";
      S.date = dateOnly(b.preferred_date); S.skip = rows.filter((x) => x.status === "Declined" && x.service_key === b.service_key && dateOnly(x.preferred_date) === S.date).map((x) => x.org_id);
      if (!first()) { S.dist = ""; try { await loadList(); } catch (x) { /* ใช้รายการเดิม */ } } if (!first()) { S.job = ""; go(1); return; } go(S.qty ? 4 : 2);
    }
  });

  (async function init() {
    try {
      S.start = await AgroLinkAPI.get("/farmer/machinery-start"); const s = S.start;
      if (TH_PROVINCES.some(([c]) => c === s.province_code)) { S.prov = s.province_code; if (TH_DISTRICTS.some((d) => d[0] === s.district_code && d[2] === S.prov)) S.dist = s.district_code; }
      await Promise.all([loadList(), mine()]); if (!S.list.length && S.dist) { S.dist = ""; await loadList(); } draw();
    } catch (e) { $("call").innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วเปิดหน้านี้ใหม่</div>`; }
  }());
}());
