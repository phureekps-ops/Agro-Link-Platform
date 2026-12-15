/**
 * Provincial Portal ระยะ 4 ส่วนที่ 4 — โดเมนย่อยรายจังหวัด เช่น https://khon-kaen.agrolinkthai.com (grant_provincial_agent_p8.sql)
 *   ใช้ slug ของ registry.province (77 จังหวัด) · โดเมนหลักตั้งได้ด้วย PROVINCE_SUBDOMAIN_BASE (ค่าเริ่มต้น agrolinkthai.com)
 *   CORS อนุญาตเฉพาะโดเมนย่อยที่เป็นชื่อจังหวัดจริง (ไม่เปิดทุกโดเมนย่อย) — ดู lib/httpSecurity.js
 */
const SLUGS = new Set(['amnat-charoen', 'ang-thong', 'bangkok', 'bueng-kan', 'buri-ram', 'chachoengsao', 'chai-nat', 'chaiyaphum', 'chanthaburi', 'chiang-mai', 'chiang-rai', 'chon-buri', 'chumphon', 'kalasin', 'kamphaeng-phet', 'kanchanaburi', 'khon-kaen', 'krabi', 'lampang', 'lamphun', 'loei', 'lop-buri', 'mae-hong-son', 'maha-sarakham', 'mukdahan', 'nakhon-nayok', 'nakhon-pathom', 'nakhon-phanom', 'nakhon-ratchasima', 'nakhon-sawan', 'nakhon-si-thammarat', 'nan', 'narathiwat', 'nong-bua-lam-phu', 'nong-khai', 'nonthaburi', 'pathum-thani', 'pattani', 'phangnga', 'phatthalung', 'phayao', 'phetchabun', 'phetchaburi', 'phichit', 'phitsanulok', 'phra-nakhon-si-ayutthaya', 'phrae', 'phuket', 'prachin-buri', 'prachuap-khiri-khan', 'ranong', 'ratchaburi', 'rayong', 'roi-et', 'sa-kaeo', 'sakon-nakhon', 'samut-prakan', 'samut-sakhon', 'samut-songkhram', 'saraburi', 'satun', 'si-sa-ket', 'sing-buri', 'songkhla', 'sukhothai', 'suphan-buri', 'surat-thani', 'surin', 'tak', 'trang', 'trat', 'ubon-ratchathani', 'udon-thani', 'uthai-thani', 'uttaradit', 'yala', 'yasothon']);

const base = (env = process.env) => String(env.PROVINCE_SUBDOMAIN_BASE || 'agrolinkthai.com').trim().toLowerCase();

/** origin เป็นโดเมนย่อยจังหวัดหรือไม่ (https เท่านั้น) */
function isProvinceOrigin(origin, env = process.env) {
  let u;
  try { u = new URL(origin); } catch (e) { return false; }
  if (u.protocol !== 'https:' || u.port) return false;
  const suffix = `.${base(env)}`;
  if (!u.hostname.endsWith(suffix)) return false;
  return SLUGS.has(u.hostname.slice(0, -suffix.length));
}

const url = (slug, env = process.env) => `https://${slug}.${base(env)}`;

module.exports = { SLUGS, base, isProvinceOrigin, url };
