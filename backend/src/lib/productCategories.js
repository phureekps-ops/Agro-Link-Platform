/**
 * หมวดสินค้าในแค็ตตาล็อก (db/grant_product_categories_v2.sql) — ใช้ร่วมกันใน inputsupplier.js · farmer.js · coopcollection.js
 *   ลำดับตามที่แสดงในหน้าจอ · fertilizer_hormone = "ปุ๋ย" และ chemical_pesticide = "สารเคมี" (รหัสเดิม เก็บไว้ไม่ให้ข้อมูลเก่าเสีย)
 *   produce / processed_good เป็นหมวดของแค็ตตาล็อกผลผลิตสหกรณ์ — ไม่อยู่ในรายการนี้
 */
const PRODUCT_CATEGORY_TH = {
  fertilizer_hormone: 'ปุ๋ย',
  hormone: 'ฮอร์โมน',
  chemical_pesticide: 'สารเคมี',
  equipment: 'อุปกรณ์',
  seafood: 'อาหารทะเล',
  chicken: 'ไก่',
  pork: 'หมู',
  vegetable_fruit: 'ผัก/ผลไม้',
  egg: 'ไข่ไก่',
  packaging: 'บรรจุภัณฑ์',
  other: 'อื่นๆ',
};
const PRODUCT_CATEGORIES = Object.keys(PRODUCT_CATEGORY_TH);

module.exports = { PRODUCT_CATEGORIES, PRODUCT_CATEGORY_TH };
