// ระบบขนส่งรวม ช่วง 4 — ศูนย์ควบคุมการจ่ายงาน (backend/src/routes/dispatchAdmin.js · lib/dispatch.js · lib/transportDemo.js)
//   งานที่กำลังจัดสรร · รายละเอียด (รถทุกระดับ คะแนน เหตุผลที่เสนอไม่ได้ ประวัติ) + ข้ามลำดับ · กติกา · ข้อมูลตัวอย่าง [DEMO]
// โหลดหลัง js/dashboard.js (AgroLinkAdminAPI, toast) และ ../js/truck-queue-ui.js
(function dispatchCenter() {
  const el = document.getElementById("dispatchCenter"); if (!el) return;
  const API = AgroLinkAdminAPI; const Q = window.AgroLinkTruckQueue; const { esc, num, dt, L } = Q;
  let tab = "live"; let jobId = null; let demo = false; let D = null; let S = null; let T = null; let RESULT = null; let seq = 0; let picked = "";
  const BLOCK = { vehicle_inactive: "ปิดใช้งานรถ", vehicle_suspended: "ทีมงานระงับรถ", vehicle_not_verified: "ยังไม่ตรวจเอกสารรถ", membership_required: "ไม่เป็นสมาชิกผู้ขนส่ง/รถยังไม่ชำระ", fee_overdue: "ค้างค่าธรรมเนียม", class_unknown: "ไม่ระบุขนาดรถ", class_too_small: "รถเล็กกว่าที่ขอ",
    capacity_unknown: "ไม่ระบุความจุ", over_capacity: "น้ำหนักเกินความจุ", not_refrigerated: "ไม่ใช่รถเย็น", insurance_expired: "ประกันหมดอายุ", registration_expired: "ทะเบียน/ภาษีหมดอายุ", busy: "ติดงานช่วงเวลานี้", route_daily_limit: "เส้นทางครบจำนวนเที่ยวต่อวัน", day_off: "ไม่ใช่วันของรถคันนี้", out_of_period: "นอกช่วงสัญญา",
    queue_unavailable: "ปิดรับงานในคิว", queue_closed_day: "คิวไม่เปิดวันนั้น", queue_closed_hours: "นอกเวลาเปิดคิว" };
  const FACTOR = { route: "ตรงเส้นทาง", ready: "ว่างไม่กระชั้น", distance: "ใกล้ต้นทาง", capacity: "ใช้ความจุคุ้ม", history: "ประวัติส่งตรงเวลา/ตอบรับ" };
  const ACT = { started: "เริ่มจัดสรร", offered: "เสนองาน", offer_expired: "ไม่ตอบในเวลา", offer_accepted: "ตอบรับ", offer_declined: "ไม่รับ", offer_withdrawn: "ถอนข้อเสนอ", truck_became_busy: "รถติดงานอื่นแล้ว — ถอนข้อเสนอ", tier_skipped: "ข้ามระดับ (ไม่มีรถที่เสนอได้)", opened_nationwide: "เปิดทั้งประเทศ", opened_bidding: "ผู้เรียกรถเปลี่ยนเป็นเสนอราคา",
    job_assigned: "ได้ผู้ขนส่ง", job_cancelled: "ยกเลิกงาน", override_offer: "ทีมงานเสนอข้ามลำดับ", override_next_tier: "ทีมงานเลื่อนระดับ", override_open_board: "ทีมงานเปิดทั้งประเทศ", override_restart: "ทีมงานเริ่มลำดับใหม่" };
  const OFFER = { offered: ["รอตอบ", "status-pending"], accepted: ["ได้งาน", "status-approved"], declined: ["ไม่รับ", "status-declined"], expired: ["ไม่ตอบในเวลา", "status-declined"], withdrawn: ["ปิดก่อนตอบ", "status-pending"] };
  const ERR = { reason_required: "กรอกเหตุผลอย่างน้อย 3 ตัวอักษร", invalid_reason_code: "เลือกประเภทเหตุผล", vehicle_not_found: "เลือกรถ", vehicle_not_eligible: "รถคันนี้ไม่ผ่านเงื่อนไขบังคับ", job_taken: "งานนี้มีผู้รับแล้วหรือถูกยกเลิก", already_on_board: "งานเปิดทั้งประเทศอยู่แล้ว", bidding_job: "งานนี้เปิดให้เสนอราคา",
    dedicated_must_be_first: "รถหลักต้องมาก่อนรถประจำเพิ่ม และรถประจำต้องมาก่อนรถคิวกับรถในภูมิภาค", weights_must_be_100: "น้ำหนักคะแนนรวมต้องเท่ากับ 100", cargo_types_required: "เลือกประเภทสินค้าของชุดคะแนน", cargo_type_in_two_profiles: "ประเภทสินค้าหนึ่งใช้ได้ชุดเดียว", invalid_timeout_minutes: "เวลาตอบรับ 1–1,440 นาที",
    invalid_batch_size: "เสนอพร้อมกัน 1–50 คัน", invalid_rounds: "จำนวนรอบ 1–10", invalid_weights: "น้ำหนักคะแนนเป็นเลข 0–100", invalid_profile_name: "ชื่อชุดคะแนน 2–80 ตัวอักษร", invalid_minutes: "เวลาตอบรับ 1–1,440 นาที", demo_not_set_up: "สร้างข้อมูลตัวอย่างก่อน", dispatch_disabled: "เปิดการจัดสรรอัตโนมัติที่แท็บกติกาก่อน",
    demo_step_failed: "ขั้นตัวอย่างไม่สำเร็จ", scenario_failed: "สถานการณ์ไม่สำเร็จ", scenario_mismatch: "ผลไม่ตรงกับบท", no_pricing_rule: "ยังไม่ตั้งราคารถ 10 ล้อ ที่เมนูราคาค่าขนส่ง" };
  const errText = (e) => { const b = e.body || {}; const t = ERR[b.error] || Q.errText(e); return b.reason && BLOCK[b.reason] ? `${t}: ${BLOCK[b.reason]}` : b.cause || b.step ? `${t}: ${ERR[b.cause] || b.step}` : b.detail ? `${t}: ${b.detail}` : t; };
  const badge = ([t, c]) => `<span class="badge ${c}">${esc(t)}</span>`;
  const btn = (l, a, c = "btn-ghost") => `<button type="button" class="btn ${c} btn-sm" style="width:auto;" ${a}>${l}</button>`;
  const mins = (d) => { const m = Math.round((new Date(d) - Date.now()) / 60e3); return m <= 0 ? "ในไม่ถึง 1 นาที" : `อีก ${m} นาที`; };
  const css = document.createElement("style");
  css.textContent = "#dispatchCenter table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px} #dispatchCenter th{text-align:left;padding:8px;white-space:nowrap;background:var(--gray-100)} #dispatchCenter td{padding:8px;vertical-align:top;border-top:1px solid var(--gray-300)} #dispatchCenter td>input,#dispatchCenter [data-dc-prof] input:not([type=checkbox]){padding:7px 8px;border:1px solid var(--gray-300);border-radius:8px;font:inherit}";
  document.head.appendChild(css);
  const table = (head, rows) => `<div class="table-wrap" style="overflow-x:auto;"><table class="data-table" style="font-size:13px;"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const state = (j) => (j.status === "offering" ? badge([`เสนอ: ${D.tier_th[j.tier] || j.tier}`, "status-active"]) : j.status === "board" ? badge(["เปิดทั้งประเทศ", "status-pending"]) : j.job_status === "cancelled" ? badge(["ยกเลิก", "status-declined"]) : j.closed_reason === "bidding" || j.pricing_mode === "bidding" ? badge(["เปิดเสนอราคา", "status-pending"]) : badge(["ได้รถแล้ว", "status-approved"]));

  async function load(quiet) {
    const my = ++seq;
    try {
      if (jobId) { const x = await API.get(`/admin/dispatch/jobs/${jobId}`); if (my === seq) { D = x; el.innerHTML = tabs() + detail(x); } return; }
      if (tab === "live") { const x = await API.get(`/admin/dispatch/overview${demo ? "?demo=1" : ""}`); if (my === seq) { D = x; el.innerHTML = tabs() + overview(x); } }
      if (tab === "rules") { const x = await API.get("/admin/dispatch/settings"); if (my === seq) { S = x; S.tiers = S.tiers.filter((t) => t.tier !== "national"); el.innerHTML = tabs() + rules(); } }
      if (tab === "demo") { const x = await API.get("/admin/transport-demo"); if (my === seq) { T = x; el.innerHTML = tabs() + demoPage(); } }
    } catch (e) { if (my === seq && !quiet) el.innerHTML = `${tabs()}<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(e))}</div>`; }
  }
  const tabs = () => `<div class="action-row" style="margin-bottom:12px; flex-wrap:wrap;">${[["live", "งานที่กำลังจัดสรร"], ["rules", "กติกาและคะแนน"], ["demo", "🧪 ข้อมูลตัวอย่าง"]].map(([k, l]) => btn(l, `data-dc-tab="${k}"`, tab === k ? "btn-primary" : "btn-ghost")).join("")}</div>`;

  // ---------------------------------------------------------------- ภาพรวม
  function overview(x) {
    const by = Object.fromEntries(x.stats.map((s) => [s.tier, s])); const active = x.jobs.filter((j) => j.status !== "closed"); const t = x.total;
    const tile = (v, l) => `<div class="panel" style="padding:12px 14px; margin:0;"><div style="font-size:22px; font-weight:700;">${v}</div><div class="muted" style="font-size:13px;">${l}</div></div>`;
    return `<div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; margin-bottom:14px;">${tile(num(active.filter((j) => j.status === "offering").length), "งานกำลังเสนอตามลำดับ")}${tile(num(active.filter((j) => j.status === "board").length), "งานเปิดทั้งประเทศ รอคนรับ")}
        ${tile(t.assigned ? (t.avg_minutes < 1 ? "ไม่ถึง 1 นาที" : `${num(t.avg_minutes)} นาที`) : "–", "เวลาเฉลี่ยจนได้รถ (30 วัน)")}${tile(t.assigned ? `${num((t.assigned - t.via_board) / t.assigned * 100)}%` : "–", `ได้รถก่อนเปิดทั้งประเทศ (${num(t.assigned)} งาน)`)}</div>
      <label style="display:inline-flex; gap:6px; align-items:center; font-weight:400; font-size:13px; margin-bottom:8px;"><input type="checkbox" data-dc-demo ${demo ? "checked" : ""} style="width:auto; margin:0;"> รวมงานตัวอย่าง [DEMO]</label>
      ${x.jobs.length ? table(["งาน", "เส้นทาง", "สินค้า / รถ", "รับสินค้า", "สถานะ", "เสนออยู่กับ", ""], x.jobs.map((j) => `<tr><td><strong>${esc(j.job_no)}</strong><div class="muted">${esc(j.requester_name || "-")}</div></td><td>${esc(j.origin_province)} → ${esc(j.dest_province)}</td><td>${esc(j.cargo_desc)} ${num(j.weight_tons)} ตัน<div class="muted">${num(j.price)} บาท</div></td>
        <td style="white-space:nowrap;">${esc(dt(j.plan_start_at))}</td><td>${state(j)}<div class="muted">เสนอแล้ว ${num(j.offered_total)} คัน</div></td><td>${j.offers.length ? j.offers.slice(0, 3).map((o) => `${esc(o.plate)} <span class="muted">${esc(o.carrier)}</span>`).join("<br>") + (j.offers.length > 3 ? `<br><span class="muted">และอีก ${j.offers.length - 3} คัน</span>` : "") + `<div class="muted">หมดเวลา${mins(j.offers[0].expires_at)}</div>` : j.carrier_name ? `${esc(j.carrier_name)}${j.plate ? ` · ${esc(j.plate)}` : ""}` : "–"}</td>
        <td>${btn("ดู / จัดการ", `data-dc-job="${j.job_id}"`)}</td></tr>`).join("")) : '<div class="empty-state">ยังไม่มีงานที่กำลังจัดสรร — งานเรียกรถราคาระบบที่สร้างใหม่จะขึ้นที่นี่</div>'}
      <div class="section-title" style="font-size:15px; margin-top:18px;">ผลการเสนองานรายระดับ (30 วัน)</div>
      ${table(["ระดับ", "ข้อเสนอ", "ตอบรับ", "ไม่รับ", "ไม่ตอบ", "อัตราตอบรับ", "ตอบเฉลี่ย"], ["own", "route_primary", "route_support", "queue", "regional", "override"].map((k) => { const s = by[k] || { offers: 0, accepted: 0, declined: 0, expired: 0 }; const n = s.accepted + s.declined + s.expired; return `<tr><td>${esc(x.tier_th[k])}</td><td>${num(s.offers)}</td><td>${num(s.accepted)}</td><td>${num(s.declined)}</td><td>${num(s.expired)}</td><td>${n ? `${num(s.accepted / n * 100)}%` : "–"}</td><td>${s.avg_minutes ? `${num(s.avg_minutes)} นาที` : "–"}</td></tr>`; }).join(""))}`;
  }

  // ---------------------------------------------------------------- งานหนึ่งงาน
  function detail(x) {
    const j = x.job; const open = j.job_status === "open" && j.pricing_mode === "fixed"; const run = x.run;
    const live = x.offers.filter((o) => o.status === "offered");
    const trucks = (x.candidates || []).flatMap((c) => c.trucks.filter((t) => !t.block).map((t) => ({ ...t, tier_th: c.tier_th })));
    const seen = new Set(); const pick = trucks.filter((t) => !seen.has(t.vehicle_id) && seen.add(t.vehicle_id));
    return `<div class="action-row">${btn("← งานทั้งหมด", "data-dc-back")}${btn("↻ โหลดใหม่", "data-dc-reload")}</div>
      <div class="panel"><div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong style="font-size:16px;">${esc(j.job_no)} · ${esc(j.origin_province)} → ${esc(j.dest_province)}</strong>${state({ ...j, status: run ? run.status : "board", tier: run && run.tier, closed_reason: run && run.closed_reason })}</div>
        <div class="detail-line">${esc(j.cargo_desc)} (${esc(L.cargo[j.cargo_type] || j.cargo_type)}) ${num(j.weight_tons)} ตัน · ${num(j.price)} บาท · ผู้เรียกรถ ${esc(j.requester_name || "-")}${j.carrier_name ? ` · ได้งาน: <strong>${esc(j.carrier_name)}</strong> ${esc(j.plate || "")}` : ""}</div>
        ${run ? `<div class="detail-line muted">ใช้รถ ${esc(dt(run.plan_start_at))} – ${esc(dt(run.plan_end_at))}</div>` : ""}
        ${live.length ? `<div class="detail-line">กำลังรอตอบ: ${live.map((o) => `<strong>${esc(o.license_plate)}</strong> (${esc(o.carrier_name)})`).join(", ")} · หมดเวลา${mins(live[0].expires_at)}</div>` : ""}</div>
      ${open ? `<form class="panel" data-dc-over style="margin-top:12px;"><strong>ข้ามลำดับ</strong> <span class="muted" style="font-size:13px;">— รถต้องผ่านเงื่อนไขบังคับ (ขนาด ความจุ เอกสาร เวลาว่าง) และผู้ขนส่งยังต้องกดรับเอง</span>
        <div class="form-grid" style="margin-top:8px;"><div class="field"><label>ทำอะไร</label><select name="action" aria-label="การข้ามลำดับ"><option value="offer">เสนอรถที่เลือกทันที</option>${run && run.status === "offering" ? '<option value="next_tier">เลื่อนไประดับถัดไป</option><option value="open_board">เปิดทั้งประเทศเลย</option>' : ""}<option value="restart">เริ่มลำดับใหม่ทั้งหมด</option></select></div>
          <div class="field" data-dc-veh><label>รถ</label><select name="vehicle_id" aria-label="รถ"><option value="">— เลือกรถ (${pick.length} คันที่ผ่านเงื่อนไข) —</option>${pick.map((t) => `<option value="${t.vehicle_id}"${t.vehicle_id === picked ? " selected" : ""}>${esc(t.license_plate)} · ${esc(t.carrier_name)} · ${esc(t.tier_th)}</option>`).join("")}</select></div>
          <div class="field" data-dc-veh><label>ให้ตอบภายใน (นาที)</label><input type="number" name="minutes" aria-label="เวลาตอบรับ" min="1" max="1440" value="15"></div>
          <div class="field"><label>ประเภทเหตุผล</label><select name="reason_code" aria-label="ประเภทเหตุผล"><option value="">— เลือก —</option>${Object.entries(x.reasons).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></div>
          <div class="field full"><label>เหตุผล (บันทึกในประวัติ)</label><input name="reason" aria-label="เหตุผล" maxlength="300" placeholder="เช่น ผักใบต้องถึงตลาดก่อนตี 4"></div></div><button class="btn btn-primary btn-sm" style="width:auto;">บันทึกการข้ามลำดับ</button></form>` : ""}
      ${x.candidates ? `<div class="section-title" style="font-size:15px; margin-top:18px;">รถแต่ละระดับ</div>${x.candidates.map((c) => `<details class="panel" style="padding:10px 14px; margin-bottom:8px;" ${run && run.tier === c.tier ? "open" : ""}><summary style="cursor:pointer;"><strong>${esc(c.tier_th)}</strong> · ผ่านเงื่อนไข ${c.trucks.filter((t) => !t.block).length} จาก ${c.trucks.length} คัน${c.enabled ? "" : " · ปิดใช้ระดับนี้"}</summary>
        ${c.trucks.length ? table(["รถ", "ทำไมอยู่ในกลุ่มนี้", "คะแนน", "ผล"], c.trucks.map((t) => `<tr><td><strong>${esc(t.license_plate)}</strong><div class="muted">${esc(t.carrier_name)} · ${t.capacity_ton ? `${num(t.capacity_ton)} ตัน` : "ไม่ระบุความจุ"}</div></td><td>${esc(t.why)}</td><td title="${esc(Object.entries(t.parts).map(([k, v]) => `${FACTOR[k]} ${v}`).join(" · "))}">${num(t.score)}<div class="muted" style="font-size:11px;">${Object.entries(t.parts).map(([k, v]) => `${esc(FACTOR[k])} ${v}`).join(" · ")}</div></td>
          <td>${t.block ? badge([BLOCK[t.block] || t.block, "status-declined"]) : `${badge(["เสนอได้", "status-approved"])}${open ? ` ${btn("เลือก", `data-dc-pick="${t.vehicle_id}"`)}` : ""}`}</td></tr>`).join("")) : '<div class="detail-line muted">ไม่มีรถในกลุ่มนี้</div>'}</details>`).join("")}` : ""}
      ${x.offers.length ? `<div class="section-title" style="font-size:15px; margin-top:18px;">ข้อเสนอทั้งหมด</div>${table(["เสนอเมื่อ", "ระดับ", "รถ", "เหตุผลที่ได้รับข้อเสนอ", "คะแนน", "ผล"], x.offers.map((o) => `<tr><td style="white-space:nowrap;">${esc(dt(o.offered_at))}</td><td>${esc(x.tier_th[o.tier] || o.tier)}</td><td><strong>${esc(o.license_plate)}</strong><div class="muted">${esc(o.carrier_name)}</div></td><td>${esc(o.reason)}</td><td>${num(o.score)}</td><td>${badge(OFFER[o.status])}${o.decline_reason ? `<div class="muted">${esc(o.decline_reason)}</div>` : ""}</td></tr>`).join(""))}` : ""}
      <div class="section-title" style="font-size:15px; margin-top:18px;">ประวัติการจัดสรร</div><div class="panel">${x.log.map((l) => `<div class="detail-line" style="padding:5px 0; border-bottom:1px solid var(--gray-300);"><span class="muted">${esc(dt(l.created_at))}</span> · <strong>${esc(ACT[l.action] || l.action)}</strong>${l.tier && l.tier !== "override" ? ` · ${esc(x.tier_th[l.tier] || l.tier)}` : ""}${l.license_plate || l.detail.plate ? ` · ${esc(l.license_plate || l.detail.plate)}` : ""}${l.detail.reasons && Object.keys(l.detail.reasons).length ? ` — ${Object.entries(l.detail.reasons).map(([k, n]) => `${esc(BLOCK[k] || k)} ${n} คัน`).join(", ")}` : ""}${l.detail.code_th ? ` — ${esc(l.detail.code_th)}: ${esc(l.detail.reason)}` : l.detail.reason ? ` — ${esc(l.detail.reason)}` : ""} <span class="muted">โดย ${esc(l.actor_name || "-")}</span></div>`).join("") || '<div class="muted">งานนี้ไม่ได้ผ่านการจัดสรรอัตโนมัติ</div>'}</div>`;
  }

  // ---------------------------------------------------------------- กติกา
  const n = (name, v, lo, hi, label) => `<input type="number" data-k="${name}" aria-label="${label}" min="${lo}" max="${hi}" value="${esc(v)}" style="width:84px;">`;
  function profileRow(p, i) {
    return `<div class="panel" data-dc-prof="${i}" style="margin-bottom:10px;"><div class="action-row" style="flex-wrap:wrap; margin:0 0 8px;"><input data-k="name" aria-label="ชื่อชุดคะแนน" maxlength="80" value="${esc(p.name)}" style="max-width:220px;">${p.is_default ? badge(["ใช้กับสินค้าที่ไม่อยู่ในชุดอื่น", "status-active"]) : `<label style="display:inline-flex; gap:6px; align-items:center; font-weight:400;"><input type="checkbox" data-k="active" ${p.active ? "checked" : ""} style="width:auto; margin:0;"> ใช้งาน</label>`}</div>
      ${p.is_default ? "" : `<div style="display:flex; flex-wrap:wrap; gap:4px 14px; margin-bottom:8px;">${Object.entries(L.cargo).map(([k, l]) => `<label style="display:inline-flex; gap:5px; align-items:center; font-weight:400; font-size:13px;"><input type="checkbox" data-cargo="${k}" ${p.cargo_types.includes(k) ? "checked" : ""} style="width:auto; margin:0;"> ${esc(l)}</label>`).join("")}</div>`}
      <div style="display:flex; flex-wrap:wrap; gap:10px;">${S.factors.map((k) => `<label style="font-size:13px; font-weight:400;">${esc(FACTOR[k])}<br><input type="number" data-w="${k}" min="0" max="100" value="${esc(p.weights[k])}" style="width:84px;"></label>`).join("")}<div style="font-size:13px; align-self:end; padding-bottom:8px;">รวม <strong data-sum>${S.factors.reduce((a, k) => a + Number(p.weights[k] || 0), 0)}</strong> / 100</div></div>
      <details style="margin-top:8px;"><summary style="cursor:pointer; font-size:13px;">เวลาตอบรับเฉพาะชุดนี้ (นาที — เว้นว่าง = ใช้ค่าของระดับ)</summary><div style="display:flex; flex-wrap:wrap; gap:10px; margin-top:6px;">${S.tiers.map((t) => `<label style="font-size:13px; font-weight:400;">${esc(t.tier_th)}<br><input type="number" data-tm="${t.tier}" min="1" max="1440" value="${esc(p.timeouts[t.tier] || "")}" style="width:84px;"></label>`).join("")}</div></details></div>`;
  }
  function rules() {
    return `<form data-dc-rules><div class="panel" style="margin-bottom:12px;"><label style="display:inline-flex; gap:8px; align-items:center;"><input type="checkbox" name="enabled" ${S.enabled ? "checked" : ""} style="width:auto; margin:0;"> เปิดการจัดสรรอัตโนมัติ</label> <span class="muted" style="font-size:13px;">— ปิด = งานใหม่ขึ้นกระดานให้ทุกรายกดรับทันทีเหมือนเดิม</span></div>
      <div class="section-title" style="font-size:15px;">ลำดับสิทธิ์</div>
      ${table(["ลำดับ", "กลุ่มรถ", "ใช้งาน", "ตอบภายใน (นาที)", "เสนอพร้อมกัน (คัน)", "จำนวนรอบ"], S.tiers.map((t, i) => `<tr data-dc-tier="${t.tier}"><td style="white-space:nowrap;">${i + 1} ${btn("↑", `data-dc-up="${i}" aria-label="เลื่อน ${esc(t.tier_th)} ขึ้น" ${i ? "" : "disabled"}`)}</td><td>${esc(t.tier_th)}</td><td><input type="checkbox" data-k="enabled" aria-label="ใช้ระดับ ${esc(t.tier_th)}" ${t.enabled ? "checked" : ""} style="width:auto;"></td><td>${n("timeout_minutes", t.timeout_minutes, 1, 1440, "เวลาตอบรับ")}</td><td>${n("batch_size", t.batch_size, 1, 50, "จำนวนรถ")}</td><td>${n("rounds", t.rounds, 1, 10, "จำนวนรอบ")}</td></tr>`).join("") + `<tr><td>${S.tiers.length + 1}</td><td>เปิดทั้งประเทศ</td><td colspan="4" class="muted">ขั้นสุดท้ายเสมอ — ทุกรายกดรับได้ รายแรกได้งาน</td></tr>`)}
      <div class="section-title" style="font-size:15px; margin-top:18px;">ชุดคะแนน</div><p class="muted" style="font-size:13px; margin:-4px 0 10px;">คะแนนใช้เรียงรถภายในระดับเดียวกันเท่านั้น — รถระดับถัดไปแซงด้วยคะแนนไม่ได้</p>
      ${S.profiles.map(profileRow).join("")}<div class="action-row">${btn("+ เพิ่มชุดคะแนนตามประเภทสินค้า", "data-dc-padd")}<button class="btn btn-primary btn-sm" style="width:auto;">บันทึกกติกา</button></div></form>`;
  }
  function readRules() {
    const f = el.querySelector("[data-dc-rules]"); if (!f) return;
    S.enabled = f.elements.enabled.checked;
    S.tiers = S.tiers.map((t) => { const r = f.querySelector(`[data-dc-tier="${t.tier}"]`); const v = (k) => r.querySelector(`[data-k="${k}"]`); return { ...t, enabled: v("enabled").checked, timeout_minutes: v("timeout_minutes").value, batch_size: v("batch_size").value, rounds: v("rounds").value }; });
    S.profiles = S.profiles.map((p, i) => { const r = f.querySelector(`[data-dc-prof="${i}"]`); const a = r.querySelector('[data-k="active"]'); return { ...p, name: r.querySelector('[data-k="name"]').value, active: a ? a.checked : true, cargo_types: [...r.querySelectorAll("[data-cargo]:checked")].map((c) => c.dataset.cargo), weights: Object.fromEntries([...r.querySelectorAll("[data-w]")].map((c) => [c.dataset.w, c.value])), timeouts: Object.fromEntries([...r.querySelectorAll("[data-tm]")].filter((c) => c.value).map((c) => [c.dataset.tm, c.value])) }; });
  }

  // ---------------------------------------------------------------- ข้อมูลตัวอย่าง
  function demoPage() {
    return `<div class="panel"><div class="detail-line">องค์กร รถ คิว และเส้นทางขึ้นต้นด้วย [DEMO] ทำงานผ่านระบบจริงทุกขั้น — ผู้ขนส่งจริงไม่เห็นงานเหล่านี้ และรถตัวอย่างไม่ได้รับงานจริง · ไม่เกิดค่าธรรมเนียม</div>
        <div class="action-row">${btn(T.ready ? "ตรวจ/เติมข้อมูลตัวอย่างให้ครบ" : "สร้างข้อมูลตัวอย่าง", "data-dc-setup", T.ready ? "btn-ghost" : "btn-primary")}</div>
        ${T.ready ? `${table(["องค์กรตัวอย่าง", "รหัสเข้าพอร์ทัล"], T.orgs.map((o) => `<tr><td>${esc(o.name)}</td><td><code style="user-select:all; overflow-wrap:anywhere;">${esc(o.login_code || "")}</code></td></tr>`).join(""))}
          ${table(["รถ", "ผู้ขนส่ง", "อยู่ในคิว", "รถประจำเส้นทาง"], T.trucks.map((v) => `<tr><td>${esc(v.license_plate)}</td><td>${esc(v.org_name)}</td><td>${v.queues ? `${v.queues} คิว` : "–"}</td><td>${esc((v.routes || "–").replace("primary", "รถหลัก").replace("secondary", "รถประจำเพิ่ม").replace("backup", "รถสำรอง"))}</td></tr>`).join(""))}` : ""}</div>
      ${T.ready ? `<div class="section-title" style="font-size:15px; margin-top:18px;">สถานการณ์จำลอง</div><div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:10px;">${T.scenarios.map((s) => `<div class="item-card" style="margin:0;"><strong>${esc(s.title)}</strong><div class="detail-line muted">${esc(s.expect)}</div><div class="action-row">${btn("▶ รันสถานการณ์นี้", `data-dc-run="${s.key}"`, "btn-primary")}</div></div>`).join("")}</div>` : ""}
      ${RESULT ? `<div class="panel" style="margin-top:14px;" id="dcResult"><strong>ผล: ${esc(RESULT.title)}</strong><ol style="margin:8px 0 0; padding-left:22px; display:flex; flex-direction:column; gap:4px;">${RESULT.log.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>${RESULT.error ? `<div class="detail-line" style="color:#b42318;">${esc(RESULT.error)}</div>` : ""}<div class="action-row" style="flex-wrap:wrap;">${(RESULT.jobs || []).map((j) => btn(`ดูการจัดสรร ${esc(j.job_no)}`, `data-dc-job="${j.job_id}"`)).join("")}</div></div>` : ""}`;
  }

  const redraw = () => { el.innerHTML = tabs() + rules(); };
  const vehBoxes = () => { const f = el.querySelector("[data-dc-over]"); if (f) f.querySelectorAll("[data-dc-veh]").forEach((x) => { x.style.display = f.elements.action.value === "offer" ? "" : "none"; }); };
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.dcTab) { tab = d.dcTab; jobId = null; RESULT = null; load(); }
    if (d.dcJob) { jobId = d.dcJob; picked = ""; await load(); window.scrollTo(0, 0); }
    if (d.dcBack !== undefined) { jobId = null; load(); }
    if (d.dcReload !== undefined) load();
    if (d.dcPick) { const f = el.querySelector("[data-dc-over]"); picked = d.dcPick; f.elements.action.value = "offer"; f.elements.vehicle_id.value = picked; vehBoxes(); f.scrollIntoView({ block: "center" }); f.elements.reason_code.focus(); }
    if (d.dcUp) { readRules(); const i = Number(d.dcUp); [S.tiers[i - 1], S.tiers[i]] = [S.tiers[i], S.tiers[i - 1]]; redraw(); }
    if (d.dcPadd !== undefined) { readRules(); S.profiles.push({ name: "", cargo_types: [], weights: { ...S.profiles.find((p) => p.is_default).weights }, timeouts: {}, is_default: false, active: true }); redraw(); }
    if (d.dcSetup !== undefined || d.dcRun) {
      el.querySelectorAll("button").forEach((x) => { x.disabled = true; }); b.textContent = "กำลังทำงาน…";
      try { if (d.dcRun) RESULT = await API.post(`/admin/transport-demo/scenarios/${d.dcRun}`, {}); else { await API.post("/admin/transport-demo/setup", {}); toast("ข้อมูลตัวอย่างพร้อมแล้ว"); } } catch (err) { const x = err.body || {}; if (x.log) RESULT = { title: "ไม่สำเร็จ", log: x.log, error: errText(err) }; toast(errText(err), true); }
      await load(); const r = document.getElementById("dcResult"); if (r && d.dcRun) r.scrollIntoView({ block: "center" });
    }
  });
  el.addEventListener("change", (e) => { if (e.target.dataset.dcDemo !== undefined) { demo = e.target.checked; load(); } if (e.target.name === "action") vehBoxes(); if (e.target.name === "vehicle_id") picked = e.target.value; });
  el.addEventListener("input", (e) => { if (e.target.dataset.w) { const p = e.target.closest("[data-dc-prof]"); p.querySelector("[data-sum]").textContent = [...p.querySelectorAll("[data-w]")].reduce((a, x) => a + Number(x.value || 0), 0); } });
  el.addEventListener("submit", async (e) => {
    e.preventDefault(); const b = e.submitter; if (b) b.disabled = true;
    try {
      if (e.target.matches("[data-dc-over]")) { await API.post(`/admin/dispatch/jobs/${jobId}/override`, Object.fromEntries(new FormData(e.target))); toast("บันทึกการข้ามลำดับแล้ว"); picked = ""; await load(); return; }
      if (e.target.matches("[data-dc-rules]")) { readRules(); await API.put("/admin/dispatch/settings", { enabled: S.enabled, tiers: S.tiers, profiles: S.profiles }); toast("บันทึกกติกาแล้ว — มีผลกับงานใหม่และรอบถัดไปของงานที่กำลังเสนอ"); await load(); return; }
    } catch (err) { toast(errText(err), true); }
    if (b) b.disabled = false;
  });
  document.querySelectorAll('[data-page="dispatch-center"]').forEach((b) => b.addEventListener("click", () => { jobId = null; load(); }));
  setInterval(() => { if (!document.hidden && tab === "live" && !jobId && document.querySelector('[data-page-content="dispatch-center"]').style.display !== "none") load(true); }, 15000);
}());
