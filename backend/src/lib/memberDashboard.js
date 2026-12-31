/**
 * ระบบสมาชิกระดับประเทศ ช่วง 6 — หน้ารวมสมาชิกของจังหวัด/ทั้งประเทศ (ไม่มี SQL ใหม่ ใช้ตารางของช่วง 1–5)
 *   นับรวมเท่านั้น ไม่มีข้อมูลรายบุคคล · สมาชิก = จังหวัดหลักปัจจุบัน · ธุรกรรม = จังหวัดของผู้ซื้อ/ผู้ขาย ณ เวลาที่เกิดรายการ
 *   กรวย 6 ขั้น นับ "ถึงขั้นนี้หรือเลยไปแล้ว" — สมาชิกที่เริ่มใช้งานเองโดยไม่ผ่านการแนะนำจึงไม่ทำให้ขั้นหลังมากกว่าขั้นก่อน
 *   ธุรกรรมหนึ่งรายการนับครั้งเดียวในจังหวัดหนึ่ง และครั้งเดียวในยอดทั้งประเทศ · ซื้อขายข้ามจังหวัดเห็นทั้งสองจังหวัด (ผลรวมทุกจังหวัดจึงมากกว่ายอดประเทศ)
 */
const TX = require('./memberTxn');
const RF = require('./referral');

const STEPS = [
  { key: 'registered', th: 'ลงทะเบียน', def: 'มีเลขสมาชิก' }, { key: 'contactable', th: 'ยืนยันตัวตน', def: 'ยืนยันเบอร์หรือ LINE แล้ว' }, { key: 'introduced', th: 'ได้รับการแนะนำบริการ', def: 'พันธมิตรหรือส่วนกลางแนะนำบริการแล้ว หรือเข้าอบรมแล้ว' },
  { key: 'ready', th: 'พร้อมใช้งาน', def: 'เปิดบริการและผ่านการตรวจสอบแล้ว' }, { key: 'transacted', th: 'ทำธุรกรรม', def: 'มีธุรกรรมที่จบแล้วอย่างน้อย 1 รายการ' }, { key: 'repeated', th: 'ทำธุรกรรมซ้ำ', def: 'มีธุรกรรมที่จบแล้วตั้งแต่ 2 รายการ' },
];
const GROUPS = [
  { key: 'farmer', th: 'เกษตรกร', codes: ['M01'], orgs: [] },
  { key: 'coop', th: 'สหกรณ์และวิสาหกิจชุมชน', codes: ['M02', 'M03'], orgs: ['Cooperative', 'AgriCommunityEnterprise'] },
  { key: 'buyer', th: 'ผู้ซื้อ ลานรับซื้อ โรงสี และผู้ส่งออก', codes: ['M04', 'M06', 'M07', 'M08', 'M20', 'M28', 'M29', 'M30'], orgs: ['Buyer', 'Mill', 'RiceBroker', 'RiceCollector'] },
  { key: 'seller', th: 'ผู้ขายสินค้า', codes: ['M05', 'M09', 'M27'], orgs: ['InputSupplier', 'FeedSupplier', 'FertilizerMixingService', 'SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier'] },
  { key: 'transport', th: 'ขนส่ง', codes: ['M10', 'M11', 'M21', 'M22', 'M23', 'M24', 'M25'], orgs: ['Logistics', 'TruckService'] },
  { key: 'machinery', th: 'เครื่องจักรกลและโดรน', codes: ['M12', 'M13'], orgs: ['MachineryService', 'TractorService', 'DroneService', 'HarvesterService'] },
  { key: 'finance', th: 'การเงินและประกันภัย', codes: ['M14', 'M15'], orgs: ['Bank', 'Lender', 'SavingsCooperative', 'CreditUnion', 'VillageFund', 'FarmerAidFund', 'InsuranceCompany'] },
  { key: 'other', th: 'อื่น ๆ', codes: ['M16', 'M17', 'M18', 'M19', 'M26'], orgs: ['BookingProvider'] },
];
const SOURCES = { referral: 'ลิงก์แนะนำ / QR', staff: 'เจ้าหน้าที่ช่วยสมัคร', provincial_web: 'เว็บไซต์จังหวัด', main_web: 'เว็บไซต์หลัก', web: 'ฟอร์มสมัครเดิม', legacy: 'มีบัญชีก่อนเปิดระบบสมาชิก' };
const MONTHS = 6;
const bkk = (x) => `to_char(${x} AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM')`;

/** @param isos ['TH-44'] · null = ทั้งประเทศ · ceo = เลขเขต นับเฉพาะสมาชิกของ CEO รายนั้น (จังหวัดหลาย CEO) · คืน null เมื่อยังไม่รัน m5 */
async function compute(c, isos = null, ceo = null) {
  if (!(await RF.ready(c))) return null;
  const own = ceo ? ` AND EXISTS (SELECT 1 FROM provincial.member_ceo z WHERE z.member_id = v.member_id AND z.territory_id = $5::uuid AND z.valid_to IS NULL)` : '';
  const side = (type, id, region) => (ceo ? `CASE WHEN ${region} = ANY($1::text[]) AND NOT ${require('./provincialCeo').ownedAt(type, id, '(SELECT q.province_code FROM provincial.territory q WHERE q.territory_id = $5::uuid)', 'x.at', '$5::uuid')} THEN '-' ELSE ${region} END` : region); // '-' = สมาชิกของ CEO รายอื่น
  const t = await TX.source(c, 2); const mapKey = []; const mapVal = [];
  GROUPS.forEach((g) => { g.codes.forEach((k) => { mapKey.push(`c:${k}`); mapVal.push(g.key); }); g.orgs.forEach((k) => { mapKey.push(`o:${k}`); mapVal.push(g.key); }); });
  const d = (await TX.noJit(c, () => c.query(
    `WITH mon AS (SELECT to_char(m, 'YYYY-MM') AS month, (m + interval '1 month') AT TIME ZONE 'Asia/Bangkok' AS until, m AT TIME ZONE 'Asia/Bangkok' AS since
              FROM generate_series(date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') - make_interval(months => ${MONTHS - 1}), date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok'), interval '1 month') m),
          ppl AS MATERIALIZED (SELECT v.member_id, v.created_at, v.source, v.accounts, v.verification, v.has_farmer FROM membership.v_member v
              WHERE v.status = 'active' AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0) AND ($1::text[] IS NULL OR v.region_code = ANY($1::text[]))${own}),
          ${t.sql.replace('txn AS (', 'txn AS MATERIALIZED (')},
          side AS (SELECT flow, ref, at, buyer_type AS st, buyer_id AS sid FROM txn WHERE buyer_id IS NOT NULL UNION ALL SELECT flow, ref, at, seller_type, seller_id FROM txn WHERE seller_id IS NOT NULL),
          used AS MATERIALIZED (SELECT p.member_id, count(DISTINCT (s.flow, s.ref)) AS n, min(s.at) AS first_at FROM side s
              JOIN membership.member_account a ON a.subject_type = s.st AND a.subject_id = s.sid AND a.relation = 'self' AND a.ended_at IS NULL JOIN ppl p ON p.member_id = a.member_id GROUP BY 1),
          intro AS (SELECT member_id FROM membership.follow_up WHERE introduced_at IS NOT NULL UNION SELECT member_id FROM membership.training_entry WHERE attended_at IS NOT NULL),
          st AS MATERIALIZED (SELECT p.member_id, p.created_at, p.source, u.n, u.first_at,
              CASE WHEN u.n > 1 THEN 6 WHEN u.n = 1 THEN 5 WHEN p.verification = 'verified' THEN 4 WHEN i.member_id IS NOT NULL THEN 3 WHEN p.verification = 'contact' THEN 2 ELSE 1 END AS step
              FROM ppl p LEFT JOIN used u USING (member_id) LEFT JOIN intro i USING (member_id)),
          grp AS (SELECT DISTINCT x.member_id, COALESCE(k.g, 'other') AS g FROM (
                SELECT p.member_id, 'c:' || b.code AS key FROM ppl p JOIN membership.member_business b ON b.member_id = p.member_id AND b.removed_at IS NULL
                UNION ALL SELECT member_id, 'c:M01' FROM ppl WHERE has_farmer
                UNION ALL SELECT p.member_id, 'o:' || o.org_type FROM ppl p JOIN membership.member_account a ON a.member_id = p.member_id AND a.subject_type = 'organization' AND a.relation = 'self' AND a.ended_at IS NULL JOIN identity.organization o ON o.org_id = a.subject_id
                UNION ALL SELECT p.member_id, 'o:' || r.role_type FROM ppl p JOIN membership.member_account a ON a.member_id = p.member_id AND a.subject_type = 'organization' AND a.relation = 'self' AND a.ended_at IS NULL JOIN identity.organization_role r ON r.org_id = a.subject_id AND r.status = 'Verified') x
              LEFT JOIN unnest($3::text[], $4::text[]) k(key, g) ON k.key = x.key),
          -- จังหวัดของแต่ละฝั่ง ณ เวลาที่เกิดรายการ (ย้ายจังหวัดแล้วรายการเก่าไม่ย้ายตาม)
          rt AS (SELECT x.flow, x.ref, x.at, x.amount, x.buyer_id, x.seller_id,
                ${side('x.buyer_type', 'x.buyer_id', 'COALESCE(hb.region_code, bf.region_code, bo.region_code)')} AS br, ${side('x.seller_type', 'x.seller_id', 'COALESCE(hs.region_code, sf.region_code, so.region_code)')} AS sr
              FROM txn x
              LEFT JOIN provincial.region_history hb ON hb.subject_type = x.buyer_type AND hb.subject_id = x.buyer_id AND hb.valid_from <= x.at AND (hb.valid_to IS NULL OR hb.valid_to > x.at)
              LEFT JOIN identity.farmer bf ON x.buyer_type = 'farmer' AND bf.farmer_id = x.buyer_id LEFT JOIN identity.organization bo ON x.buyer_type = 'organization' AND bo.org_id = x.buyer_id
              LEFT JOIN provincial.region_history hs ON hs.subject_type = x.seller_type AND hs.subject_id = x.seller_id AND hs.valid_from <= x.at AND (hs.valid_to IS NULL OR hs.valid_to > x.at)
              LEFT JOIN identity.farmer sf ON x.seller_type = 'farmer' AND sf.farmer_id = x.seller_id LEFT JOIN identity.organization so ON x.seller_type = 'organization' AND so.org_id = x.seller_id
              WHERE x.at >= (SELECT min(since) FROM mon) AND x.at < (SELECT max(until) FROM mon)),
          mine AS MATERIALIZED (SELECT DISTINCT ON (flow, ref) flow, ref, ${bkk('at')} AS month, COALESCE(amount, 0) AS amount,
                CASE WHEN br IS NULL OR sr IS NULL THEN 'unknown' WHEN $1::text[] IS NULL THEN CASE WHEN br = sr THEN 'within' ELSE 'cross' END
                     WHEN br = ANY($1::text[]) AND sr = ANY($1::text[]) THEN 'within' WHEN br = ANY($1::text[]) THEN 'buy_out' ELSE 'sell_out' END AS way
              FROM rt WHERE $1::text[] IS NULL OR br = ANY($1::text[]) OR sr = ANY($1::text[]) ORDER BY flow, ref)
     SELECT (SELECT json_object_agg(k, n) FROM (SELECT g.k, count(*)::int AS n FROM st JOIN generate_series(1, 6) g(k) ON st.step >= g.k GROUP BY 1) x) AS funnel_all,
            (SELECT json_object_agg(k, n) FROM (SELECT g.k, count(*)::int AS n FROM st JOIN generate_series(1, 6) g(k) ON st.step >= g.k WHERE st.source <> 'legacy' GROUP BY 1) x) AS funnel_new,
            (SELECT json_agg(x ORDER BY x.month) FROM (SELECT m.month, (SELECT count(*)::int FROM st WHERE st.created_at < m.until) AS members, (SELECT count(*)::int FROM st WHERE st.created_at >= m.since AND st.created_at < m.until) AS new_members,
                (SELECT count(*)::int FROM st WHERE st.first_at >= m.since AND st.first_at < m.until) AS first_txn, (SELECT count(*)::int FROM mine WHERE mine.month = m.month) AS txns, (SELECT COALESCE(sum(amount), 0)::float FROM mine WHERE mine.month = m.month) AS value FROM mon m) x) AS months,
            (SELECT json_object_agg(g, n) FROM (SELECT g, count(*)::int AS n FROM grp GROUP BY 1) x) AS types,
            (SELECT json_object_agg(s, n) FROM (SELECT CASE WHEN p.source = 'web' AND EXISTS (SELECT 1 FROM membership.v_invitee i WHERE i.member_id = p.member_id) THEN 'referral' ELSE p.source END AS s, count(*)::int AS n FROM ppl p GROUP BY 1) x) AS sources,
            (SELECT count(*)::int FROM ppl p LEFT JOIN membership.training_need tn USING (member_id) LEFT JOIN LATERAL (SELECT e.attended_at, e.result FROM membership.training_entry e WHERE e.member_id = p.member_id AND e.attended_at IS NOT NULL ORDER BY e.attended_at DESC LIMIT 1) ta ON true
               WHERE CASE WHEN tn.need IS NOT NULL AND (ta.attended_at IS NULL OR tn.updated_at > ta.attended_at) THEN tn.need = 'want' ELSE COALESCE(ta.result = 'needs_help', false) END) AS waiting_training,
            (SELECT json_agg(x ORDER BY x.value DESC, x.n DESC) FROM (SELECT flow, count(*)::int AS n, sum(amount)::float AS value FROM mine GROUP BY 1) x) AS flows,
            (SELECT json_object_agg(way, json_build_object('n', n, 'value', value)) FROM (SELECT way, count(*)::int AS n, sum(amount)::float AS value FROM mine GROUP BY 1) x) AS ways`,
    [isos, t.exclude, mapKey, mapVal, ...(ceo ? [ceo] : [])]))).rows[0];
  const funnel = (o) => STEPS.map((s, i) => ({ ...s, n: (o || {})[i + 1] || 0 })); const all = funnel(d.funnel_all); const now = d.months[d.months.length - 1]; const total = all[0].n;
  const way = (k) => ({ n: 0, value: 0, ...((d.ways || {})[k] || {}) });
  return {
    totals: { members: total, new_month: now.new_members, transacted: all[4].n, first_month: now.first_txn, waiting_training: d.waiting_training, rate: total ? Math.round((all[4].n / total) * 1000) / 10 : 0 },
    funnel: { all, new: funnel(d.funnel_new) }, months: d.months,
    types: GROUPS.map((g) => ({ key: g.key, th: g.th, n: (d.types || {})[g.key] || 0 })), sources: Object.entries(SOURCES).map(([key, th]) => ({ key, th, n: (d.sources || {})[key] || 0 })),
    flows: (d.flows || []).map((f) => ({ flow: f.flow, th: TX.FLOWS[f.flow].th, n: f.n, value: f.value })),
    ways: isos ? { within: way('within'), buy_out: way('buy_out'), sell_out: way('sell_out'), unknown: way('unknown') } : { within: way('within'), cross: way('cross'), unknown: way('unknown') },
  };
}
module.exports = { compute, STEPS, GROUPS, SOURCES };
