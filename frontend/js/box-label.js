// ป้ายแปะกล่อง: พิมพ์หนึ่งป้ายต่อหนึ่งกล่อง มีเลขกล่อง และ QR ที่มีเฉพาะรหัสใบ — ใช้ใน queue-slip.html และหน้าคำสั่งซื้อของร้าน (js/market-queue.js)
// AgroLinkBoxLabel.open() ต้องเรียกตอนผู้ใช้กดปุ่ม (ก่อนรอข้อมูล) แล้วค่อย print(หน้าต่าง, ข้อมูล, { paper, from, to })
(function () {
  "use strict";
  var MAX = 300;
  var esc = function (s) { return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var TEMP = { normal: "", chilled: "แช่เย็น", frozen: "แช่แข็ง" };
  var CSS = 'body{margin:0;color:#000;font-family:"Noto Sans Thai",Sarabun,Tahoma,sans-serif;line-height:1.3}.bar{padding:14px;background:#eef3ef;font-size:16px}.bar button{min-height:48px;margin-right:10px;padding:8px 22px;border:0;border-radius:8px;background:#2f7d32;color:#fff;font:inherit;font-weight:700}'
    + ".l{position:relative;box-sizing:border-box;padding:6mm;overflow:hidden;display:flex;flex-direction:column;gap:2mm;break-inside:avoid}.h{display:flex;justify-content:space-between;gap:4mm;padding-bottom:2mm;border-bottom:.5mm solid #000}.h b{font-size:12pt;-webkit-line-clamp:2}.h span{font-size:9pt;-webkit-line-clamp:1}.no{flex:none;text-align:right;font-size:9pt}.no strong{display:block;font-size:25pt;line-height:1}"
    + ".pv{font-size:32pt;font-weight:700;line-height:1.15}.to{font-size:18pt;font-weight:700;-webkit-line-clamp:2}.ph{font-size:19pt;font-weight:700}.ad{font-size:12.5pt;-webkit-line-clamp:3}.g{font-size:12pt;-webkit-line-clamp:2}.to,.ad,.g,.h b,.h span,.i div{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}.l>div{flex:none}.t{display:inline-block;padding:0 2mm;border:.5mm solid #000;font-size:12pt;font-weight:700;line-height:1.5}.f{display:flex;gap:4mm;align-items:flex-end;margin-top:auto}.f svg{width:31mm;height:31mm;display:block}.q{flex:none;text-align:center}.c{font-size:13pt;font-weight:700;letter-spacing:.3mm}.i{font-size:10.5pt;min-width:0;max-height:37mm;overflow:hidden}.i div{margin-top:.5mm;-webkit-line-clamp:2}"
    + "@media print{.bar{display:none}}";
  var PAPER = { a4: "@page{size:A4;margin:0}.s{width:210mm;height:296mm;display:grid;grid-template-columns:105mm 105mm;grid-template-rows:148mm 148mm;break-after:page}.s:last-child{break-after:auto}.l{width:105mm;height:148mm;border:.2mm dashed #999}", sticker: "@page{size:100mm 150mm;margin:0}.l{width:100mm;height:149mm;break-after:page}.l:last-child{break-after:auto}" };
  function one(d, n) {
    return '<div class="l"><div class="h"><div><b>' + esc(d.queue) + "</b><span>" + esc(d.hub || "") + '</span></div><div class="no">กล่องที่<strong>' + n + "/" + d.boxes + '</strong></div></div><div class="pv">' + esc(d.province) + '</div><div class="to">' + esc(d.receiver_name) + '</div><div class="ph">' + esc(d.receiver_phone) + '</div><div class="ad">' + esc(d.receiver_address) + '</div><div class="g">' + (TEMP[d.temp] ? '<span class="t">' + TEMP[d.temp] + "</span> " : "") + esc(d.goods) + "</div>"
      + '<div class="f"><div class="q">' + (d.svg || "") + '<div class="c">' + esc(d.code) + '</div></div><div class="i">' + (d.lines || []).filter(Boolean).map(function (x) { return "<div>" + esc(x) + "</div>"; }).join("") + "</div></div></div>";
  }
  /** คืนจำนวนป้ายที่พิมพ์ */
  function print(w, d, o) {
    var from = Math.max(1, Number(o.from) || 1); var to = Math.min(d.boxes, Number(o.to) || d.boxes, from + MAX - 1); var all = []; for (var n = from; n <= to; n += 1) all.push(one(d, n)); var body = all.join("");
    if (o.paper !== "sticker") { body = ""; for (var i = 0; i < all.length; i += 4) body += '<div class="s">' + all.slice(i, i + 4).join("") + "</div>"; }
    w.document.open(); w.document.write('<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ใบแปะกล่อง ' + esc(d.code) + '</title><link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Thai:wght@400;700&display=swap" rel="stylesheet"><style>' + CSS + (PAPER[o.paper] || PAPER.a4) + '</style></head><body><div class="bar"><button type="button" onclick="print()">พิมพ์ ' + all.length + " ใบ</button>ตั้งขนาดกระดาษเป็น " + (o.paper === "sticker" ? "100 x 150 มม." : "A4") + " และพิมพ์ขนาดจริง 100%</div>" + body + "</body></html>"); w.document.close(); w.focus();
    setTimeout(function () { try { w.print(); } catch (e) { /* กดปุ่มพิมพ์ในหน้านั้นได้ */ } }, 700); return all.length;
  }
  window.AgroLinkBoxLabel = { MAX: MAX, open: function () { return window.open("", "_blank"); }, print: print };
}());
