/**
 * ระบบสมาชิกระดับประเทศ ช่วง 5 — ลิงก์แนะนำและแคมเปญ (db/grant_national_member_m5.sql)
 *   รหัสอ่านออก <จังหวัด>-<กลุ่มเป้าหมาย>-<ลำดับ> เช่น MSK-COOP-001 · รหัสเดิม 8 ตัวใช้ได้เหมือนเดิม
 *   ผลของลิงก์: เข้าชม → สมัคร → เปิดบริการ → ตรวจสอบตัวตนแล้ว → ทำธุรกรรม → ทำซ้ำ และมูลค่า — ทุกขั้นนับจากสมาชิกจริงชุดเดียวกัน (membership.v_invitee)
 *   ใช้วัดผลงาน ไม่ใช้คิดส่วนแบ่งรายได้ ยกเว้นลิงก์ประจำตัวของที่ปรึกษาธุรกิจจังหวัด (kind ADVISOR · lib/provincialAdvisor.js)
 */
const A = require('./authn');
const PV = require('./provincial');
const TX = require('./memberTxn');

/** กลุ่มเป้าหมาย · business = ประเภทธุรกิจที่หน้าสมัครเลือกไว้ให้ก่อน (แก้ได้) */
const KINDS = [
  { code: 'PARTNER', th: 'ทั่วไปของ CEO จังหวัด' }, { code: 'FARMER', th: 'เกษตรกร', business: 'M01' }, { code: 'COOP', th: 'สหกรณ์', business: 'M02' }, { code: 'SELLER', th: 'ผู้ขายสินค้า', business: 'M05' },
  { code: 'BUYER', th: 'ผู้ซื้อสินค้า', business: 'M04' }, { code: 'MILL', th: 'โรงสีข้าว', business: 'M06' }, { code: 'TRUCK', th: 'รถขนส่ง', business: 'M10' }, { code: 'MACHINE', th: 'เครื่องจักรกลและโดรน', business: 'M12' },
  { code: 'TRAINING', th: 'กิจกรรมอบรม' }, { code: 'EVENT', th: 'งานประชุมหรือออกบูธ' }, { code: 'ONLINE', th: 'สื่อออนไลน์' },
  { code: 'ADVISOR', th: 'ที่ปรึกษาธุรกิจจังหวัด', own: true }, // ระบบสร้างให้เมื่อที่ปรึกษาตอบรับ สร้างเองไม่ได้
  { code: 'CENTRAL', th: 'ทั่วไปของส่วนกลาง', hq: true }, // ลิงก์ของส่วนกลางเท่านั้น (grant_national_member_m9.sql)
];
const KIND = new Map(KINDS.map((k) => [k.code, k]));
/** กลุ่มที่แต่ละฝ่ายสร้างได้ · PARTNER = ของพันธมิตร CENTRAL = ของส่วนกลาง ที่เหลือใช้ร่วมกันและเลขลำดับต่อกันในจังหวัด */
const kindsFor = (hq) => KINDS.filter((k) => !k.own && (hq ? k.code !== 'PARTNER' : !k.hq)).map(({ code, th }) => ({ code, th }));
/** ลิงก์ (alias i) ใช้สมัครได้: ของพันธมิตรต้องยังถือเขตที่ทำงานได้ · ของส่วนกลาง (ไม่มีพันธมิตร) ใช้ได้จนกว่าจะปิด */
const USABLE = `i.active AND (i.agent_org_id IS NULL OR EXISTS (SELECT 1 FROM provincial.territory t WHERE t.agent_org_id = i.agent_org_id AND t.province_code = i.province_code AND t.status IN ('pilot', 'active')))`;
const HQ_NAME = 'AgroLink ส่วนกลาง';
const hqReady = async (c) => (await c.query(`SELECT NOT attnotnull AS ok FROM pg_attribute WHERE attrelid = to_regclass('provincial.invite') AND attname = 'agent_org_id'`)).rows.some((r) => r.ok);
const CODE_RE = /^(?:[A-Z0-9]{6,12}|[A-Z]{3}-[A-Z]{3,10}-\d{3,5})$/;
/** รหัสจากผู้ใช้: พิมพ์เล็กหรือเว้นวรรคได้ · รูปแบบไม่ถูก = null */
const normalize = (v) => { const k = PV.str(v).toUpperCase().replace(/\s+/g, ''); return CODE_RE.test(k) ? k : null; };
const ready = async (c) => (await c.query(`SELECT to_regclass('membership.v_invitee') IS NOT NULL AS ok`)).rows[0].ok;

/** ลำดับถัดไปของจังหวัด + กลุ่ม (นับต่อจากพันธมิตรรายก่อน รหัสไม่ซ้ำของเดิม) · เรียกในธุรกรรม */
async function nextCode(c, provinceCode, kind) {
  const abbr = ((await c.query('SELECT abbr FROM registry.province WHERE province_code = $1', [provinceCode])).rows[0] || {}).abbr; if (!abbr) return null;
  const head = `${abbr}-${kind}-`; await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`invite:${head}`]);
  const n = (await c.query(`SELECT COALESCE(max(substr(code, $2)::int), 0) + 1 AS n FROM provincial.invite WHERE code LIKE $1 || '%'`, [head, head.length + 1])).rows[0].n;
  return `${head}${String(n).padStart(3, '0')}`;
}

const VISITS_PER_IP = 200; // ต่อลิงก์ต่อวัน: งานประชุมที่ใช้ Wi-Fi เดียวกันยังนับได้ แต่ยิงซ้ำไม่จบไม่ได้
/** หน้าเว็บส่งมาครั้งเดียวต่อเครื่องต่อวันต่อรหัส */
async function visit(c, code, req) {
  const k = normalize(code); if (!k || !(await ready(c))) return false;
  const inv = (await c.query('SELECT invite_id FROM provincial.invite WHERE code = $1 AND active', [k])).rows[0]; if (!inv) return false;
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  const g = await c.query(
    `INSERT INTO provincial.invite_visit_guard AS g (invite_id, day, ip_hash) VALUES ($1, $2, $3) ON CONFLICT (invite_id, day, ip_hash) DO UPDATE SET n = g.n + 1 WHERE g.n < $4 RETURNING n`,
    [inv.invite_id, day, A.hmacHex('invite-visit', `${A.clientIp(req)}|${day}`), VISITS_PER_IP]); if (!g.rowCount) return false;
  await c.query(`INSERT INTO provincial.invite_visit AS v (invite_id, day, visits) VALUES ($1, $2, 1) ON CONFLICT (invite_id, day) DO UPDATE SET visits = v.visits + 1`, [inv.invite_id, day]);
  return true;
}
const cleanup = (c) => c.query(`DELETE FROM provincial.invite_visit_guard WHERE day < (now() AT TIME ZONE 'Asia/Bangkok')::date - 1`);

const STEPS = ['visits', 'registered', 'activated', 'verified', 'transacted', 'repeated'];
const ZERO = Object.freeze({ visits: 0, registered: 0, activated: 0, verified: 0, transacted: 0, repeated: 0, value: 0, last_30d: 0 });
/** ผลรายลิงก์ { invite_id: {...} } + ผลรวม (มูลค่ารวมนับรายการเดียวครั้งเดียวแม้ผู้ซื้อผู้ขายมาจากคนละลิงก์) */
async function stats(c, ids) {
  if (!ids.length) return { by: {}, total: { ...ZERO } };
  const t = await TX.source(c, 2);
  const rows = (await TX.noJit(c, () => c.query(
    `WITH ppl AS MATERIALIZED (SELECT i.invite_id, i.member_id, i.joined_at, v.accounts, v.verification FROM membership.v_invitee i JOIN membership.v_member v ON v.member_id = i.member_id
              WHERE i.invite_id = ANY($1::uuid[]) AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0)),
          subj AS MATERIALIZED (SELECT p.invite_id, p.member_id, a.subject_type, a.subject_id FROM ppl p JOIN membership.member_account a ON a.member_id = p.member_id AND a.relation = 'self' AND a.ended_at IS NULL),
          ${t.sql},
          hit AS MATERIALIZED (SELECT DISTINCT s.invite_id, s.member_id, x.flow, x.ref, x.amount FROM subj s JOIN txn x ON (x.buyer_type = s.subject_type AND x.buyer_id = s.subject_id) OR (x.seller_type = s.subject_type AND x.seller_id = s.subject_id)),
          per AS (SELECT invite_id, member_id, count(*) AS n FROM hit GROUP BY 1, 2)
     SELECT g.invite_id, COALESCE((SELECT sum(v.visits) FROM provincial.invite_visit v WHERE v.invite_id = g.invite_id OR (g.invite_id IS NULL AND v.invite_id = ANY($1::uuid[]))), 0)::int AS visits,
            (SELECT count(*) FROM ppl p WHERE g.invite_id IS NULL OR p.invite_id = g.invite_id)::int AS registered,
            (SELECT count(*) FROM ppl p WHERE (g.invite_id IS NULL OR p.invite_id = g.invite_id) AND p.accounts > 0)::int AS activated,
            (SELECT count(*) FROM ppl p WHERE (g.invite_id IS NULL OR p.invite_id = g.invite_id) AND p.verification = 'verified')::int AS verified,
            (SELECT count(*) FROM ppl p WHERE (g.invite_id IS NULL OR p.invite_id = g.invite_id) AND p.joined_at >= now() - interval '30 days')::int AS last_30d,
            (SELECT count(*) FROM per r WHERE g.invite_id IS NULL OR r.invite_id = g.invite_id)::int AS transacted,
            (SELECT count(*) FROM per r WHERE (g.invite_id IS NULL OR r.invite_id = g.invite_id) AND r.n > 1)::int AS repeated,
            COALESCE((SELECT sum(h.amount) FROM (SELECT DISTINCT flow, ref, amount FROM hit WHERE g.invite_id IS NULL OR hit.invite_id = g.invite_id) h), 0)::float AS value
       FROM (SELECT unnest($1::uuid[]) AS invite_id UNION ALL SELECT NULL) g`, [ids, t.exclude]))).rows;
  const pick = ({ invite_id: _, ...r }) => r;
  return { by: Object.fromEntries(rows.filter((r) => r.invite_id).map((r) => [r.invite_id, pick(r)])), total: pick(rows.find((r) => !r.invite_id)) };
}

function start() {
  const { withServiceRole } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('invite-visit-cleanup', 12 * 3600e3, () => withServiceRole(cleanup), { firstDelayMs: 10 * 60e3 }); // eslint-disable-line global-require
}
module.exports = { KINDS, KIND, kindsFor, USABLE, HQ_NAME, hqReady, STEPS, ZERO, normalize, ready, nextCode, visit, cleanup, stats, start };
