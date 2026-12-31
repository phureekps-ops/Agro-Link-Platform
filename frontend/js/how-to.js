// วิธีใช้ในหน้าที่กำลังทำงาน: ปุ่ม [data-howto="กลุ่ม:หัวข้อ"] เปิดหน้าต่างซ้อน ข้อมูลที่กรอกค้างไว้ไม่หาย
// แต่ละกลุ่มเห็นเฉพาะของตน: ผู้ซื้อ = market.html · ร้าน = quote-reply, shop-order, seller-invite.html (ไม่มีบัญชี) · พอร์ทัลอื่นทั้งหมด = js/how-to-portals.js · CEO = agent/js/how-to-ceo.js
// แก้ข้อความที่นี่ที่เดียว ใบพิมพ์สำหรับร้านอยู่ที่ how-to-shop.html · ใช้ ES5 เพราะหน้าร้านเปิดใน LINE รุ่นเก่าได้
(function () {
  "use strict";
  var SHEET = '<a class="hw-pr" href="how-to-shop.html" target="_blank" rel="noopener">ใบสรุปหน้าเดียวสำหรับร้าน พิมพ์ได้</a>';
  // หัวข้อ: [รหัส, ชื่อ, ขั้นตอน[], หมายเหตุ[]] ข้อความเป็น HTML ที่เขียนไว้ในไฟล์นี้เท่านั้น ห้ามใส่ข้อมูลจากผู้ใช้
  var DOC = {
    buyer: { title: "วิธีใช้ร้านประจำ", foot: SHEET, parts: [
      ["order", "ขอราคาและสั่งซื้อ", [
        "กด <b>+ เพิ่มร้าน</b> ใส่ชื่อและเบอร์ร้าน ต้องมีเบอร์จึงสั่งซื้อได้",
        "กด <b>ขอราคาจากร้านประจำ</b> ใส่สินค้า จำนวน จังหวัดปลายทาง แล้วเลือกร้านได้ไม่เกิน 10 ร้าน",
        "กด <b>ส่งทาง LINE</b> ทีละร้าน ข้อความส่งจากเครื่องของคุณเอง",
        "ร้านตอบแล้ว เปิดคำขอเพื่อเทียบราคา แล้วกด <b>สั่งซื้อร้านนี้</b>",
        "ใส่ผู้ติดต่อและเลือกว่าใครจัดการส่ง กด <b>ส่งคำสั่งซื้อ</b> แล้วส่งลิงก์ให้ร้านยืนยัน"
      ], ["คำสั่งซื้อมีผลเมื่อขึ้นว่า <b>ร้านยืนยันแล้ว</b>", "คุณจ่ายร้านโดยตรง AgroLink ไม่ถือเงิน"]],
      ["change", "ร้านขอแก้หรือเลื่อนเวลา", [
        "คำสั่งซื้อจะขึ้นว่า <b>ร้านขอแก้ รอคุณตอบ</b> เปิดดูจำนวนและเวลาใหม่",
        "เลือกหนึ่งทาง: รับตามที่ร้านแก้ ให้ส่งตามเดิม หรือยกเลิกคำสั่งซื้อ"
      ], []],
      ["ship", "รวมหลายร้านส่งคิวรถเดียว", [
        "หลังร้านยืนยัน กด <b>หารถส่งของ</b> ในหน้าร้านประจำ",
        "เลือกคำสั่งซื้อที่จะส่งด้วยกัน ของแช่แข็งรวมกับแช่เย็นไม่ได้",
        "เลือกให้ร้านนำของมาส่งที่คิว หรือให้รถไปรับที่ร้าน แล้วใส่ที่อยู่ผู้รับ",
        "เลือกคิวรถได้ไม่เกิน 5 คิว กด <b>ขอราคาค่าส่ง</b> คิวไม่เห็นราคาสินค้า",
        "เทียบราคาที่คิวเสนอ กด <b>ตกลงราคานี้</b>",
        "กด <b>ติดตามรถ</b> ดูสถานะ ได้ของแล้วกด <b>รับของแล้ว</b> และจดปัญหาถ้ามี"
      ], ["ตกลงกับคิวแล้ว แก้หรือยกเลิกในระบบไม่ได้ ให้โทรหาร้านและคิว"]],
      ["refer", "ชวนร้านประจำเข้าระบบ", [
        "กด <b>ชวนร้านนี้เข้าระบบ</b> ใต้ชื่อร้านในสมุดร้าน ถ้าไม่เห็นปุ่ม แปลว่าส่วนกลางยังไม่เปิด",
        "เลือกหมวดที่ร้านขาย แล้วติ๊กยอมให้ส่งชื่อและเบอร์ร้าน"
      ], ["ผู้ดูแลจังหวัดที่ไปชวน ไม่เห็นว่าคุณเป็นคนแนะนำ และไม่เห็นราคาที่คุณซื้อ"]],
      ["fix", "ถ้าติดปัญหา", [], [
        "<b>ไม่มีปุ่มสั่งซื้อร้านนี้:</b> ราคาหมดอายุ หรือร้านยังไม่มีเบอร์ในสมุด ให้ขอราคาใหม่หรือเติมเบอร์",
        "<b>ร้านไม่ยืนยันในเวลา:</b> โทรหาร้าน แล้วสั่งใหม่หรือขอราคาใหม่",
        "<b>ร้านไม่ได้รับรหัส:</b> ตรวจว่าเบอร์ร้านในสมุดถูกต้อง",
        "<b>คิวไม่รับงาน:</b> ดูเหตุผลที่คิวเขียน แล้วขอราคาจากคิวอื่น"
      ]]
    ] },
    shop: { title: "วิธีใช้สำหรับร้าน", foot: SHEET, parts: [
      ["quote", "ตอบราคา", [
        "ใส่ราคาต่อหน่วยและจำนวนที่มี ถ้าไม่มีของให้เอาเครื่องหมายหน้า <b>มีของ</b> ออก",
        "เลือกวิธีส่ง และราคานี้ใช้ได้นานเท่าไร",
        "กด <b>ส่งราคา</b> ถ้าไม่ต้องการเสนอ กด <b>ไม่เสนอราคา</b>",
        "ราคาเปลี่ยน กดลิงก์เดิมมาแก้ได้ จนกว่าผู้ซื้อจะสั่งซื้อ"
      ], ["ไม่ต้องสมัครสมาชิก", "ราคานี้ผู้ซื้อที่ถามเห็นคนเดียว"]],
      ["order", "ยืนยันคำสั่งซื้อ", [
        "ตรวจรายการและยอดเงิน",
        "ใส่เวลาที่ของพร้อม จำนวนกล่อง น้ำหนักรวม การเก็บ และชื่อคนยืนยัน แล้วติ๊กว่ามีของตามนี้",
        "กด <b>ขอรหัสทาง SMS</b> รหัส 6 ตัวส่งไปที่เบอร์ร้าน ใช้ได้ 10 นาที",
        "ใส่รหัส กด <b>ยืนยันรับคำสั่งซื้อ</b>"
      ], ["ไม่มีของ กด <b>ไม่รับคำสั่งซื้อ</b>", "ผู้ซื้อจ่ายร้านโดยตรง AgroLink ไม่ถือเงิน"]],
      ["change", "ส่งไม่ครบหรือเลื่อนเวลา", [
        "กดลิงก์เดิม แล้วกด <b>ส่งไม่ครบหรือเลื่อนเวลา</b>",
        "ใส่จำนวนจริง เวลาใหม่ และเหตุผล",
        "รอผู้ซื้อตอบก่อน จึงจะเปลี่ยนตามที่แก้"
      ], ["ผู้ซื้อจองรถแล้ว แก้ในระบบไม่ได้ ให้โทรหาผู้ซื้อและคิว"]],
      ["box", "ส่งของที่คิวรถ", [
        "ผู้ซื้อจองรถแล้ว กดลิงก์เดิม จะเห็นชื่อคิว ที่อยู่ เบอร์ และเลขใบส่งของ",
        "กด <b>พิมพ์ใบแปะกล่อง</b> แล้วแปะทุกกล่อง",
        "ไม่มีเครื่องพิมพ์ ให้เขียนเลขใบส่งของกับเลขกล่อง เช่น 1/4 บนทุกกล่อง"
      ], []],
      ["fix", "ถ้าติดปัญหา", [], [
        "<b>รหัสไม่มา:</b> รอ 1 นาทีแล้วขอใหม่ ถ้ายังไม่มา ให้ผู้ซื้อตรวจเบอร์ร้านที่บันทึกไว้",
        "<b>ลิงก์ใช้ไม่ได้:</b> ขอลิงก์ล่าสุดจากคนที่ส่งมา"
      ]]
    ] },
    invite: { title: "ลิงก์ชวนร้านคืออะไร", foot: "", parts: [
      ["yes", "ถ้าสนใจ", [
        "ใส่ชื่อของคุณ แล้วติ๊กยอมให้ติดต่อ",
        "กด <b>ให้ติดต่อได้</b> ผู้ชวนจะโทรหาคุณ",
        "ถ้าจะสมัคร ให้ใช้เบอร์เดียวกับที่ได้รับลิงก์"
      ], ["ผู้ชวนเห็นว่าร้านสมัครหรือยืนยันตัวตนแล้วหรือยัง ไม่เห็นลูกค้าหรือราคาของร้าน"]],
      ["no", "ถ้าไม่สนใจ", [
        "กด <b>ไม่สนใจ ไม่ต้องติดต่ออีก</b>"
      ], ["ระบบลบเบอร์และชื่อผู้ติดต่อของร้าน ผู้ชวนรายนี้ชวนซ้ำไม่ได้", "เปลี่ยนใจภายหลัง กดลิงก์เดิมได้ก่อนลิงก์หมดอายุ"]]
    ] }
  };
  var CSS = ".hw{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:rgba(10,30,20,.5);z-index:9999;overflow:auto;color:#17251d;font:16px/1.65 'Noto Sans Thai',sans-serif}.hw::backdrop{background:transparent}"
    + ".hw-w{position:relative;max-width:640px;margin:24px auto;background:#fff;border-radius:16px;overflow:clip}.hw-h{position:sticky;top:0;z-index:1;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 10px 10px 20px;background:#154a30;color:#fff}.hw-h h2{margin:0;color:#fff;font-size:19px;line-height:1.4}"
    + ".hw-x{flex:none;min-width:64px;min-height:44px;padding:8px 14px;border:1px solid rgba(255,255,255,.5);border-radius:10px;background:transparent;color:#fff;font:inherit;font-weight:700;cursor:pointer}.hw-b{padding:6px 20px 22px}.hw details{border-bottom:1px solid #dfe7e1}.hw summary{padding:14px 0;font-size:17px;font-weight:700;color:#154a30;cursor:pointer}"
    + ".hw ol{margin:0;padding:0 0 4px 26px}.hw ul{margin:6px 0 14px;padding:12px 14px 12px 32px;border-radius:10px;background:#f1f6f1}.hw ol+ul{margin-top:10px}.hw li{margin:0 0 8px}.hw ul li:last-child{margin:0}.hw-pr{display:block;margin-top:18px;padding:12px;border:1px solid #2f7d32;border-radius:10px;color:#154a30;font-weight:700;text-align:center;text-decoration:none}"
    + ".hw a:focus-visible,.hw button:focus-visible,.hw summary:focus-visible,.hw-o:focus-visible{outline:3px solid #9fd0a8;outline-offset:2px}.hw-o{display:inline-block;min-height:44px;padding:8px 14px;border:1px solid #2f7d32;border-radius:10px;background:#fff;color:#154a30;font:inherit;font-size:15px;font-weight:700;line-height:1.5;cursor:pointer}header .hw-o:not(.hw-l){border-color:rgba(255,255,255,.55);background:transparent;color:#fff}"
    + "@media(max-width:860px){.sl-main .app-header .who.hw-bar{flex-wrap:nowrap}.sl-main .app-header .who.hw-bar .name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sl-main .who.hw-bar>button,.sl-main .who.hw-bar>a{flex:none}}"
    + "@media(max-width:680px){.hw{background:#fff}.hw-w{margin:0;min-height:100%;border-radius:0}}@media print{.hw-o{display:none}}";
  var el = null; var from = null;
  function li(l) { return l.map(function (x) { return "<li>" + x + "</li>"; }).join(""); }
  function close() { if (!el) return; var x = el; el = null; document.documentElement.style.overflow = ""; if (x.close && x.open) x.close(); x.remove(); if (from && document.contains(from)) from.focus(); from = null; }
  function open(key, btn) {
    var k = String(key || "").split(":"); var d = DOC[k[0]]; if (!d) return; close(); from = btn || null;
    var on = d.parts.some(function (p) { return p[0] === k[1]; }) ? k[1] : d.parts[0][0];
    el = document.createElement("dialog"); el.className = "hw"; el.setAttribute("aria-labelledby", "hwT");
    el.innerHTML = '<div class="hw-w"><div class="hw-h"><h2 id="hwT">' + d.title + '</h2><button type="button" class="hw-x">ปิด</button></div><div class="hw-b">' + d.parts.map(function (p) { return '<details data-hw="' + p[0] + '"' + (p[0] === on ? " open" : "") + "><summary>" + p[1] + "</summary>" + (p[2].length ? "<ol>" + li(p[2]) + "</ol>" : "") + (p[3].length ? "<ul>" + li(p[3]) + "</ul>" : "") + "</details>"; }).join("") + (d.foot || "") + "</div></div>";
    el.addEventListener("click", function (e) { if (e.target === el || e.target.closest(".hw-x")) close(); }); el.addEventListener("cancel", function (e) { e.preventDefault(); close(); });
    document.body.appendChild(el); document.documentElement.style.overflow = "hidden"; if (el.showModal) el.showModal(); else { el.setAttribute("open", ""); el.setAttribute("role", "dialog"); }
    el.querySelector(".hw-x").focus(); var s = el.querySelector("details[open]"); if (s && s !== el.querySelector("details")) s.scrollIntoView({ block: "center" });
  }
  var css = document.createElement("style"); css.textContent = CSS; document.head.appendChild(css);
  document.addEventListener("click", function (e) { var b = e.target.closest ? e.target.closest("[data-howto]") : null; if (b) { e.preventDefault(); open(b.getAttribute("data-howto"), b); } });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && el && !el.showModal) close(); });
  window.AgroLinkHowTo = { open: open, add: function (k, d) { DOC[k] = d; }, button: function (key) { return '<button type="button" class="hw-o" data-howto="' + key + '">วิธีใช้</button>'; } };
}());
