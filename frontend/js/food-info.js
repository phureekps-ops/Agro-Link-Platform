// ส่วนประกอบ สารก่อภูมิแพ้ และคำเตือนตามผู้รับ (backend lib/foodInfo.js · grant_longevity_food_lv2.sql)
// ใช้ร่วมกันใน market.html · family.html · inputsupplier/market.html · ข้อมูลส่วนประกอบมาจากร้าน ระบบช่วยเตือนเท่านั้น
(function foodInfo() {
  const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const list = (l) => l.map(esc).join(", ");
  /** ประโยคเดียวของคำเตือน · d = { state, hits, may, unknown } */
  const text = (d) => (!d || d.state === "ok" ? "" : d.state === "no" ? `มี${list(d.hits)}` : [d.may && d.may.length ? `อาจมี${list(d.may)}ปน` : "", d.unknown ? "ร้านยังไม่ได้แจ้งส่วนประกอบ" : ""].filter(Boolean).join(" · "));
  const chip = (d) => (!d ? "" : d.state === "ok" ? '<span class="mk-chip ok">ไม่พบของที่ผู้รับแพ้</span>' : `<span class="mk-chip ${d.state === "no" ? "bad" : "no"}">${text(d)}</span>`);
  /** กล่องในหน้าสินค้า */
  const block = (f, d, name) => (!f ? "" : `<div class="mk-note" style="margin-top:12px;background:#f6f8f4;border-color:#dfe7df;">${d && !(d.unknown && !d.may.length) ? `<div style="margin-bottom:8px;">${chip(d)}${d.state === "no" ? ` <b>สั่งให้${esc(name)}ไม่ได้</b>` : d.state === "ask" ? ` ถามร้านก่อนสั่งให้${esc(name)}` : ""}</div>` : ""}${f.told ? `<b>ส่วนประกอบ</b> ${esc(f.ingredients)}` : `<b>ร้านยังไม่ได้แจ้งส่วนประกอบ</b> ${d ? `ถามร้านก่อนสั่งให้${esc(name)}` : "ถ้าแพ้อาหาร ถามร้านก่อนสั่ง"}`}${f.contains.length ? `<div><b>มี</b> ${list(f.contains)}</div>` : ""}${f.may_contain.length ? `<div><b>อาจปนเปื้อน</b> ${list(f.may_contain)}</div>` : ""}${f.storage ? `<div><b>วิธีเก็บ</b> ${esc(f.storage)}</div>` : ""}<div class="mk-sub">ร้านเป็นผู้แจ้งข้อมูลนี้ แพ้รุนแรงให้โทรถามร้านทุกครั้ง</div></div>`);
  /** ช่องให้ติ๊กยืนยันก่อนสั่ง · items จาก backend (state = ask) */
  const ask = (items, id, name) => (items && items.length ? `<label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:10px;"><input type="checkbox" id="${id}" style="width:auto;margin-top:5px;"> <span>${items.map((x) => `<b>${esc(x.name)}</b> ${text(x)}`).join("<br>")}<br>ตรวจกับร้านแล้ว ยืนยันสั่งให้${esc(name)}</span></label>` : "");
  const plain = (items) => items.map((x) => `${x.name}: ${[x.hits && x.hits.length ? `มี${x.hits.join(", ")}` : "", x.may && x.may.length ? `อาจมี${x.may.join(", ")}ปน` : "", x.unknown ? "ร้านยังไม่ได้แจ้งส่วนประกอบ" : ""].filter(Boolean).join(" · ")}`).join("\n");
  /** ส่งคำขอ ถ้า backend ให้ยืนยันก่อน ถามแล้วส่งซ้ำพร้อมรหัสคำเตือน · ไม่ยืนยัน = คืน null */
  async function withDiet(send, body) {
    try { return await send(body); } catch (e) {
      const b = (e && e.body) || {}; if (b.error !== "diet_confirm") throw e; if (!window.confirm(`${plain(b.items)}\n\nตรวจกับร้านแล้ว ยืนยันสั่งให้ผู้รับคนนี้ไหม`)) return null; // eslint-disable-line no-alert
      return send({ ...body, diet_ok: [...(body.diet_ok || []), ...b.items.map((x) => x.key)] });
    }
  }
  const errText = (b) => (b.error === "diet_blocked" ? `ผู้รับแพ้หรือไม่กิน — ${plain(b.items || []).replace(/\n/g, " · ")}` : b.error === "diet_confirm" ? "มีสินค้าที่ต้องตรวจกับร้านก่อน ติ๊กยืนยันแล้วสั่งอีกครั้ง" : "");
  /** รายการให้เลือก · tags = [[รหัส, ชื่อ, กลุ่ม]] */
  const picks = (tags, on, name, lock = []) => ["allergy", "avoid"].map((g) => `<div style="margin-top:8px;"><div class="mk-sub">${g === "allergy" ? "สารก่อภูมิแพ้" : "ของที่บางคนไม่กิน"}</div><div class="mk-check" style="display:flex;flex-wrap:wrap;gap:6px 16px;">${tags.filter((t) => t[2] === g).map(([k, t]) => `<label style="font-weight:400;margin:0;"><input type="checkbox" name="${name}" value="${k}" style="width:auto;"${on.includes(k) || lock.includes(k) ? " checked" : ""}${lock.includes(k) ? " disabled" : ""}> ${esc(t)}</label>`).join("")}</div></div>`).join("");
  const picked = (root, name) => [...root.querySelectorAll(`[name="${name}"]:checked`)].map((i) => i.value);
  window.AgroLinkFood = { text, chip, block, ask, withDiet, errText, picks, picked, plain };
}());
