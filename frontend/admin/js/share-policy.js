// วิธีแบ่งรายได้ต่อบริการ (ฝั่งเดียว / สองฝั่ง) เพดานรวม และเครื่องมือจำลอง — ส่วนกลาง
// backend /admin/provincial/share-policies · /share-simulate · grant_national_member_m7.sql · โหลดหลัง js/dashboard.js
(function sharePolicy() {
  const el = document.getElementById("sharePolicy");
  if (!el) return;
  const ERR = { policy_backdated: "เริ่มใช้ย้อนหลังไม่ได้ — เลือกเดือนนี้หรือเดือนถัดไป", policy_in_use: "รุ่นของเดือนนี้ถูกใช้ในใบที่อนุมัติแล้ว — ตั้งรุ่นใหม่ให้เริ่มเดือนถัดไป",
    one_sided_service: "บริการนี้มีฝั่งเดียว แบ่งสองฝั่งไม่ได้", policy_not_found: "ไม่พบรุ่นนี้", not_ready: "ยังไม่ได้รัน grant_national_member_m7.sql", multi_ceo_not_ready: "ยังไม่ได้รัน grant_provincial_multi_ceo_mc1.sql" };
  const LEG = [["buyer", "CEO ฝั่งผู้ซื้อ (ปลายทาง)", 35], ["seller", "CEO ฝั่งผู้ขาย (ต้นทาง)", 20], ["reward", "Reward Pool", 5], ["marketing", "Marketing Pool", 5]];
  const FIELD = { revenue_type: "บริการ", mode: "วิธีแบ่ง", buyer_portion: "สัดส่วนฝั่งผู้ซื้อ", cap_percent: "เพดานรวม", effective_from: "เดือนที่เริ่มใช้", amount: "มูลค่าธุรกรรม",
    fee_percent: "ค่าธรรมเนียม %", share_percent: "อัตราของ CEO จังหวัด", logistics_percent: "ส่วนแบ่งขนส่ง", note: "หมายเหตุ", months: "ช่วงเวลา", legs_total: " % ทุกส่วนรวมกันต้องไม่เกิน 100", buyer_percent: " % ฝั่งผู้ซื้อ", seller_percent: " % ฝั่งผู้ขาย", reward_percent: " % Reward Pool", marketing_percent: " % Marketing Pool" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const val = (id) => (document.getElementById(id) || {}).value || "";
  const hqOf = (p) => Math.round((100 - LEG.reduce((a, [k]) => a + Number(p[`${k}_percent`] || 0), 0)) * 100) / 100;
  const how = (p) => (!p ? "–" : p.mode === "legs" ? `แยกขา · ส่วนกลาง ${hqOf(p)}% / ผู้ซื้อ ${p.buyer_percent}% / ผู้ขาย ${p.seller_percent}% / Reward ${p.reward_percent}% / Marketing ${p.marketing_percent}%` : p.mode === "two_sided" ? `สองฝั่ง · ผู้ซื้อ ${p.buyer_portion}% / ผู้ขาย ${Math.round((100 - p.buyer_portion) * 100) / 100}%` : "ฝั่งผู้จ่ายฝั่งเดียว");
  const PART = { agrolink: ["AgroLink ส่วนกลาง", "#14532d"], buyer: ["CEO จังหวัดฝั่งผู้ซื้อ", "#2563eb"], seller: ["CEO จังหวัดฝั่งผู้ขาย", "#d97706"], payer: ["CEO จังหวัดฝั่งผู้จ่าย", "#7c3aed"], reward: ["Reward Pool", "#be185d"], marketing: ["Marketing Pool", "#0e7490"], logistics: ["คิว/เส้นทาง/ศูนย์ขนส่ง", "#64748b"] };
  let d = null; let showAll = false; let timer = null; let seq = 0;

  const css = `<style>
    #sharePolicy .sp-t { width:100%; border-collapse:collapse; font-size:13.5px; } #sharePolicy .sp-t th { text-align:left; color:var(--gray-500); padding:5px 8px 5px 0; }
    #sharePolicy .sp-t td { padding:7px 8px 7px 0; border-top:1px solid #eef0ee; vertical-align:baseline; } #sharePolicy .sp-t .sp-n { text-align:right; white-space:nowrap; padding-right:16px; }
    #sharePolicy .sp-w { overflow-x:auto; } @media (max-width:640px) { #sharePolicy .sp-w .sp-t { min-width:600px; } }
    #sharePolicy .sp-bar { display:flex; gap:2px; height:26px; margin:12px 0 10px; border-radius:6px; overflow:hidden; } #sharePolicy .sp-bar span { min-width:3px; }
    #sharePolicy .sp-key { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px; } #sharePolicy .sp-key b { display:block; font-size:19px; }
    #sharePolicy .sp-dot { display:inline-block; width:10px; height:10px; border-radius:3px; margin-right:6px; }
    #sharePolicy .sp-chk { display:flex; gap:16px; flex-wrap:wrap; font-size:13.5px; margin:8px 0 0; } #sharePolicy .sp-chk label { display:flex; gap:6px; align-items:center; } #sharePolicy .sp-chk input { width:auto; }
  </style>`;

  function parts(r, total) {
    const keys = ["agrolink", "buyer", "seller", "payer", "reward", "marketing", "logistics"].filter((k) => r[k] > 0 || k === "agrolink");
    return `<div class="sp-bar" role="img" aria-label="${keys.map((k) => `${PART[k][0]} ${baht(r[k])} บาท`).join(", ")}">${keys.map((k) => `<span style="flex:${Math.max(r[k], 0.0001)}; background:${PART[k][1]};" title="${PART[k][0]} ${baht(r[k])} บาท"></span>`).join("")}</div>
      <div class="sp-key">${keys.map((k) => `<div><span class="sp-dot" style="background:${PART[k][1]};"></span>${PART[k][0]}<b>${baht(r[k])}</b><span class="muted" style="font-size:12.5px;">${total ? Math.round((r[k] / total) * 1000) / 10 : 0}% ของค่าธรรมเนียม</span></div>`).join("")}</div>`;
  }

  function render() {
    if (!d.ready) { el.innerHTML = '<div class="section-title" style="font-size:16px;">⚖️ วิธีแบ่งต่อบริการ</div><div class="panel detail-line muted">ยังไม่ได้รัน grant_national_member_m7.sql — ระบบใช้การแบ่งฝั่งเดียวแบบเดิม</div>'; return; }
    const svc = Object.fromEntries(d.services.map((s) => [s.revenue_type, s]));
    const hist = d.policies.filter((p) => svc[p.revenue_type] && (showAll || (p.active && p.effective_from > d.current_month) || p.version_no > 1));
    el.innerHTML = `${css}
      <div class="section-title" style="font-size:16px;">⚖️ วิธีแบ่งต่อบริการ</div>
      <p class="muted" style="font-size:12.5px; margin:-4px 0 8px;">แยกขา = กำหนด % ของค่าธรรมเนียมให้แต่ละส่วนโดยตรง ฝั่งที่ไม่มี CEO เข้าส่วนกลาง กองทุนคงเดิม และดูสิทธิ์ CEO ณ วันที่ยืนยันคำสั่งซื้อ · สองฝั่ง = แบ่งค่าธรรมเนียมเป็นส่วนของผู้ซื้อและผู้ขาย แล้วคูณอัตราของ CEO จังหวัดที่ดูแลจังหวัดฝั่งนั้น (อัตราตั้งในตารางถัดไป) · ฝั่งที่ไม่มี CEO ดูแลเป็นของ AgroLink ·
        ใช้รุ่นที่มีผล ณ เดือนที่ได้รับเงิน เริ่มย้อนหลังไม่ได้ และใบที่อนุมัติแล้วไม่เปลี่ยน</p>
      <div class="panel"><div class="sp-w"><table class="sp-t" id="spNow"><thead><tr><th>บริการ</th><th>ใช้อยู่เดือนนี้</th><th class="sp-n">เพดานรวม</th><th class="sp-n">รุ่น</th><th>รุ่นถัดไป</th></tr></thead>
        <tbody>${d.services.map((s) => `<tr><td>${escapeHtml(s.label)}</td><td>${how(s.current)}${s.two_sided_ok ? "" : ' <span class="muted" style="font-size:12px;">(มีฝั่งเดียว)</span>'}</td>
          <td class="sp-n">${s.current ? s.current.cap_percent : 100}%</td><td class="sp-n">${s.current ? s.current.version_no : "–"}</td>
          <td>${s.upcoming ? `<span class="badge status-pending">${escapeHtml(s.upcoming.effective_from)}</span> ${how(s.upcoming)} · เพดาน ${s.upcoming.cap_percent}%` : ""}</td></tr>`).join("")}</tbody></table></div>
        <div class="form-grid" style="margin-top:12px;">
          <div class="field"><label for="spType">บริการ</label><select id="spType">${d.services.map((s) => `<option value="${s.revenue_type}">${escapeHtml(s.label)}</option>`).join("")}</select></div>
          <div class="field"><label for="spMode">วิธีแบ่ง</label><select id="spMode"><option value="legs">แยกขา 35 / 35 / 20 / 5 / 5</option><option value="two_sided">สองฝั่ง คูณอัตราของ CEO แต่ละราย</option><option value="payer">ฝั่งผู้จ่ายฝั่งเดียว (แบบเดิม)</option></select></div>
          <div class="field" id="spPortionBox"><label for="spPortion">สัดส่วนฝั่งผู้ซื้อ %</label><input id="spPortion" type="number" min="0" max="100" step="0.01" value="50"></div>
          ${LEG.map(([k, th, v]) => `<div class="field" data-leg><label for="spL${k}">${th} %</label><input id="spL${k}" type="number" min="0" max="100" step="0.01" value="${v}"></div>`).join("")}
          <div class="field" data-leg><label for="spHq">AgroLink ส่วนกลาง %</label><input id="spHq" readonly></div>
          <div class="field" id="spCapBox"><label for="spCap">เพดานรวมทุกผู้รับ %</label><input id="spCap" type="number" min="0" max="100" step="0.01" value="100"></div>
          <div class="field"><label for="spFrom">เริ่มใช้เดือน</label><input id="spFrom" type="month" min="${d.current_month}" value="${d.current_month}"></div>
          <div class="field"><label for="spNote">หมายเหตุ/เลขมติ</label><input id="spNote" maxlength="300"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="spSave">เพิ่มรุ่นใหม่</button>
          <button type="button" class="btn btn-ghost btn-sm" id="spAll">${showAll ? "ซ่อนรุ่นตั้งต้น" : "ดูทุกรุ่น"}</button></div>
        ${hist.length ? `<div class="sp-w" style="margin-top:10px;"><table class="sp-t" id="spHist"><thead><tr><th>บริการ</th><th class="sp-n">รุ่น</th><th>วิธีแบ่ง</th><th class="sp-n">เพดาน</th><th>เริ่มใช้</th><th>สถานะ</th><th></th></tr></thead>
          <tbody>${hist.map((p) => `<tr><td>${escapeHtml(svc[p.revenue_type].label)}${p.note ? `<div class="muted" style="font-size:12px;">${escapeHtml(p.note)}</div>` : ""}</td><td class="sp-n">${p.version_no}</td><td>${how(p)}</td><td class="sp-n">${p.cap_percent}%</td><td>${escapeHtml(p.effective_from)}</td>
            <td>${p.active ? (p.effective_from > d.current_month ? "รอเริ่มใช้" : p.in_use ? "ใช้ในใบที่อนุมัติแล้ว" : "ประกาศแล้ว") : p.replaced_by_version ? `ถูกแทนด้วยรุ่น ${p.replaced_by_version}` : "ยกเลิก"}</td>
            <td>${p.active && !p.in_use && p.version_no > 1 && p.effective_from >= d.current_month ? `<button type="button" class="btn btn-ghost btn-sm" data-spoff="${p.policy_id}">ยกเลิกรุ่น</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}</div>

      <div class="section-title" style="font-size:16px; margin-top:18px;">🧮 เครื่องมือจำลองส่วนแบ่ง</div>
      <p class="muted" style="font-size:12.5px; margin:-4px 0 8px;">ลองตัวเลขก่อนตั้งจริง ไม่บันทึกอะไรในระบบ · ยังไม่รวมภาษีหรือรายการปรับยอด</p>
      <div class="panel" id="spSim"><div class="form-grid">
          <div class="field"><label for="smAmt">มูลค่าธุรกรรม (บาท)</label><input id="smAmt" type="number" min="1" value="1000000"></div>
          <div class="field"><label for="smFee">ค่าธรรมเนียมแพลตฟอร์ม %</label><input id="smFee" type="number" min="0" max="100" step="0.01" value="1"></div>
          <div class="field"><label for="smMode">วิธีแบ่ง</label><select id="smMode">${d.leg_default ? '<option value="legs">แยกขา (ใช้ตัวเลขในแบบฟอร์มด้านบน)</option>' : ""}<option value="two_sided">สองฝั่ง</option><option value="payer">ฝั่งผู้จ่ายฝั่งเดียว</option></select></div>
          <div class="field"><label for="smRate">อัตราของ CEO จังหวัด %</label><input id="smRate" type="number" min="0" max="100" step="0.01" value="40"></div>
          <div class="field"><label for="smPortion">สัดส่วนฝั่งผู้ซื้อ %</label><input id="smPortion" type="number" min="0" max="100" step="0.01" value="50"></div>
          <div class="field"><label for="smCap">เพดานรวมทุกผู้รับ %</label><input id="smCap" type="number" min="0" max="100" step="0.01" value="100"></div>
          <div class="field"><label for="smLog">ส่วนแบ่งขนส่ง %</label><input id="smLog" type="number" min="0" max="100" step="0.01" value="0"></div>
          <div class="field"><label for="smType">เทียบกับค่าธรรมเนียมจริง</label><select id="smType"><option value="">ไม่เทียบ</option>${d.services.map((s) => `<option value="${s.revenue_type}">${escapeHtml(s.label)}</option>`).join("")}</select></div>
          <div class="field"><label for="smMonths">ย้อนหลัง</label><select id="smMonths"><option value="1">เดือนนี้</option><option value="3" selected>3 เดือน</option><option value="6">6 เดือน</option><option value="12">12 เดือน</option></select></div></div>
        <div class="sp-chk" id="smSides"><label><input type="checkbox" id="smB" checked> จังหวัดผู้ซื้อมี CEO</label><label><input type="checkbox" id="smS" checked> จังหวัดผู้ขายมี CEO</label></div>
        <div id="smOut"></div></div>`;
    modeUi(); simulate();
  }

  const legVals = () => Object.fromEntries(LEG.map(([k]) => [`${k}_percent`, val(`spL${k}`)]));
  function modeUi() {
    const s = d.services.find((x) => x.revenue_type === val("spType"));
    const m = document.getElementById("spMode");
    m.options[0].disabled = !s.legs_ok; m.options[1].disabled = !s.two_sided_ok;
    if (m.selectedOptions[0].disabled) m.value = s.two_sided_ok ? "two_sided" : "payer";
    el.querySelectorAll("[data-leg]").forEach((x) => { x.style.display = m.value === "legs" ? "" : "none"; }); document.getElementById("spCapBox").style.display = m.value === "legs" ? "none" : ""; document.getElementById("spHq").value = hqOf(legVals());
    document.getElementById("spPortionBox").style.display = m.value === "two_sided" ? "" : "none";
    const two = val("smMode") === "two_sided"; const lg = val("smMode") === "legs"; for (const id of ["smRate", "smCap"]) document.getElementById(id).closest(".field").style.display = lg ? "none" : "";
    document.getElementById("smPortion").closest(".field").style.display = two ? "" : "none";
    document.getElementById("smSides").style.display = two || lg ? "" : "none";
  }

  async function simulate() {
    const out = document.getElementById("smOut"); seq += 1; const my = seq;
    try {
      const r = await AgroLinkAdminAPI.post("/admin/provincial/share-simulate", { amount: val("smAmt"), fee_percent: val("smFee"), mode: val("smMode"), share_percent: val("smRate"), buyer_portion: val("smPortion"),
        cap_percent: val("smCap"), logistics_percent: val("smLog"), buyer_partner: document.getElementById("smB").checked, seller_partner: document.getElementById("smS").checked, revenue_type: val("smType") || null, months: val("smMonths"), ...legVals() });
      if (my !== seq) return;
      const x = r.example; const z = r.real;
      out.innerHTML = `<div class="detail-line" style="margin-top:12px;">ค่าธรรมเนียมรวม <strong>${baht(x.fee)} บาท</strong>${x.capped ? ' <span class="badge status-pending">ติดเพดานรวม</span>' : ""}</div>${parts(x, x.fee)}
        ${z ? `<div style="border-top:1px solid #eef0ee; margin-top:14px; padding-top:12px;" id="smReal"><strong>${escapeHtml(z.label)} — ค่าธรรมเนียมที่ได้รับจริง ${z.months === 1 ? "เดือนนี้" : `${z.months} เดือนล่าสุด`}</strong>
          ${z.count ? `<div class="detail-line">${baht(z.count)}${z.truncated ? "+" : ""} รายการ รวม ${baht(z.fees)} บาท ${val("smMode") === "legs" ? "" : ` · ใช้อัตรา ${val("smRate")}% กับ CEO จังหวัดทุกราย`}${z.capped ? ` · ติดเพดาน ${baht(z.capped)} รายการ` : ""}</div>${parts(z.result, z.fees)}
            <div class="detail-line muted" style="margin-top:8px;">${val("smMode") !== "payer" ? `มี CEO ดูแลฝั่งผู้ซื้อ ${baht(z.covered.buyer)} รายการ ฝั่งผู้ขาย ${baht(z.covered.seller)} รายการ ครบสองฝั่ง ${baht(z.covered.both)} รายการ · ถ้าแบ่งฝั่งเดียวด้วยอัตราเดียวกัน CEO จังหวัดได้ ${baht(z.one_sided.payer)} บาท` : `มี CEO ดูแลฝั่งผู้จ่าย ${baht(z.covered.payer)} รายการ`}</div>
            ${z.provinces.length ? `<div class="detail-line">จังหวัดที่ได้มากที่สุด: ${z.provinces.slice(0, 5).map((p) => `${escapeHtml(p.province)} ${baht(p.share)}`).join(" · ")}</div>` : ""}` : '<div class="detail-line muted">ยังไม่มีค่าธรรมเนียมที่ได้รับเงินในช่วงนี้</div>'}</div>` : ""}`;
    } catch (err) { if (my === seq) out.innerHTML = `<div class="detail-line" style="margin-top:12px; color:#b91c1c;">${escapeHtml(errText(err))}</div>`; }
  }

  async function load() {
    try { d = await AgroLinkAdminAPI.get("/admin/provincial/share-policies"); render(); } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }
  const saved = (r) => (r.unchanged ? "ค่าเดียวกับรุ่นที่มีอยู่ ไม่ได้เพิ่มรุ่น" : `บันทึกแล้ว${r.drafts_recalculated ? ` · คำนวณใบร่างใหม่ ${r.drafts_recalculated} ใบ` : ""}`);
  async function act(fn) {
    try { toast(saved(await fn())); await load(); document.dispatchEvent(new CustomEvent("share-policy-changed")); } catch (err) { toast(errText(err), true); }
  }

  el.addEventListener("input", (e) => { if (e.target.closest("#spSim")) { clearTimeout(timer); timer = setTimeout(() => { modeUi(); simulate(); }, 350); } });
  el.addEventListener("change", (e) => { if (["spType", "spMode"].includes(e.target.id) || String(e.target.id).startsWith("spL")) { modeUi(); if (val("smMode") === "legs") simulate(); } });
  el.addEventListener("click", (e) => {
    const t = e.target;
    if (t.id === "spSave") {
      const s = d.services.find((x) => x.revenue_type === val("spType"));
      const p = { mode: val("spMode"), buyer_portion: Number(val("spPortion")), ...legVals() };
      if (!window.confirm(`${s.label}\n${how(p)}${p.mode === "legs" ? "\nฝั่งที่ไม่มี CEO เข้าส่วนกลาง · อัตรารายคนในตารางด้านล่างจะไม่ใช้กับบริการนี้" : ` · เพดานรวม ${val("spCap")}%`}\nเริ่มใช้เดือน ${val("spFrom")}\n\nเพิ่มรุ่นใหม่นี้?`)) return; // eslint-disable-line no-alert
      act(() => AgroLinkAdminAPI.post("/admin/provincial/share-policies", { revenue_type: val("spType"), mode: val("spMode"), buyer_portion: val("spPortion"), cap_percent: val("spCap"), effective_from: val("spFrom"), note: val("spNote"), ...legVals() }));
    } else if (t.id === "spAll") { showAll = !showAll; render(); } else if (t.dataset.spoff) act(() => AgroLinkAdminAPI.post(`/admin/provincial/share-policies/${t.dataset.spoff}/cancel`, {}));
  });
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
