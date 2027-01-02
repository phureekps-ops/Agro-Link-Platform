// รูปแทนของสินค้าที่ร้านยังไม่ใส่รูป: เลือกตามหมวด และอาหารทะเลดูจากชื่อ (กุ้ง ปู หมึก หอย) · หมวดอื่นใช้กล่องเหมือนเดิม
window.AgroLinkIcon = function productIcon(p) {
  "use strict";
  var x = p || {}; var c = x.category_code || ""; var n = String(x.name || "");
  if (c === "fresh_seafood") return /หมึก/.test(n) ? "🦑" : /กุ้ง|กั้ง/.test(n) ? "🦐" : /ปู/.test(n) ? "🦀" : /หอย/.test(n) ? "🐚" : "🐟";
  return { fresh_fish: "🐟", fresh_chicken: "🍗", fresh_pork: "🥩", fresh_vegetable: "🥬", fresh_fruit: "🍊", food_egg: "🥚", food_dairy: "🥛", food_ready: "🍱" }[c] || "📦";
};
