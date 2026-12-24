/**
 * ศูนย์บัญชาการสมาชิกระดับประเทศ (ระบบสมาชิกระดับประเทศ ช่วง 8) — จำนวนรวมรายจังหวัด ไม่มีข้อมูลรายบุคคล
 *   needs[] = เรื่องที่จังหวัดนั้นต้องการความช่วยเหลือ เรียงตามจำนวนสมาชิกที่ได้รับผล · เกณฑ์อยู่ใน NEEDS
 *   พันธมิตรที่ถูกระงับเขตชั่วคราวนับว่าไม่มีผู้ดูแลจนกว่าจะเปิดคืน (เหมือนคิวติดตามสมาชิก)
 */
const TX = require('./memberTxn');
const RF = require('./referral');
const F = require('./memberFollowup');

const NEEDS = {
  late: { th: 'พันธมิตรยังไม่ติดต่อสมาชิกใหม่', def: `สมัครเกิน ${F.LATE_DAYS} วันแล้วพันธมิตรยังไม่ติดต่อ` },
  hq_wait: { th: 'ส่วนกลางยังไม่ติดต่อ', def: 'สมาชิกใหม่ในคิวของส่วนกลางที่ยังไม่มีการติดต่อ' },
  overdue: { th: 'เลยกำหนดนัด', def: 'นัดครั้งถัดไปผ่านไปแล้วเกิน 1 วัน' },
  training: { th: 'รออบรม', def: 'ขออบรมไว้แล้วยังไม่ได้เข้าอบรม' },
  idle: { th: 'พร้อมใช้แต่ยังไม่ทำธุรกรรม', def: 'ผ่านการตรวจสอบเกิน 30 วันแล้วยังไม่มีธุรกรรม (แสดงเมื่อเกินครึ่งของสมาชิกที่พร้อมใช้ และมีอย่างน้อย 5 ราย)' },
  suspended: { th: 'เขตถูกระงับชั่วคราว', def: 'สมาชิกใหม่ไปที่ส่วนกลางจนกว่าจะเปิดเขตคืน' },
};

async function compute(c) {
  if (!(await RF.ready(c))) return null; await F.ready(c);
  const t = await TX.source(c, 1); const ctx = await F.withTraining(c, { office: 'hq', orgId: null, all: true, work: true });
  const q = F.scoped(ctx);
  const [people, queue, prov] = await TX.noJit(c, async () => [
    (await c.query(
      `WITH ppl AS MATERIALIZED (SELECT v.member_id, v.region_code, v.created_at, v.verification FROM membership.v_member v WHERE v.status = 'active' AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0)),
            ${t.sql.replace('txn AS (', 'txn AS MATERIALIZED (')},
            used AS MATERIALIZED (SELECT DISTINCT a.member_id FROM (SELECT buyer_type AS st, buyer_id AS sid FROM txn WHERE buyer_id IS NOT NULL UNION SELECT seller_type, seller_id FROM txn WHERE seller_id IS NOT NULL) s
              JOIN membership.member_account a ON a.subject_type = s.st AND a.subject_id = s.sid AND a.relation = 'self' AND a.ended_at IS NULL)
       SELECT p.region_code, count(*)::int AS members, count(*) FILTER (WHERE date_trunc('month', p.created_at AT TIME ZONE 'Asia/Bangkok') = date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok'))::int AS new_month,
              count(*) FILTER (WHERE p.verification = 'verified')::int AS ready, count(u.member_id)::int AS transacted,
              count(*) FILTER (WHERE p.verification = 'verified' AND u.member_id IS NULL AND p.created_at < now() - interval '30 days')::int AS idle
         FROM ppl p LEFT JOIN used u USING (member_id) GROUP BY 1`, [t.exclude])).rows,
    (await c.query(
      `WITH ${q.sql.replace('q AS (', 'q AS MATERIALIZED (')}
       SELECT q.region_code, count(*) FILTER (WHERE q.reason = 'late')::int AS late, count(*) FILTER (WHERE q.reason IN ('no_partner', 'unassigned', 'business', 'no_consent') AND q.stage = 'new')::int AS hq_wait,
              count(*) FILTER (WHERE q.wants_training AND q.stage <> 'closed')::int AS training,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM membership.follow_up f WHERE f.member_id = q.member_id AND f.closed_at IS NULL AND f.next_action_at < now() - interval '1 day' AND f.office = COALESCE(q.partner_id::text, 'hq')))::int AS overdue
         FROM q GROUP BY 1`, q.args)).rows,
    (await c.query(
      `SELECT p.iso_code, p.province_code, p.province_name_th AS name, p.region_th AS zone, p.abbr, t.status, t.org_name AS partner, t.ceos, t.starts_on::text AS since
         FROM registry.province p LEFT JOIN LATERAL (SELECT string_agg(o.org_name, ', ' ORDER BY x.created_at) AS org_name, min(x.starts_on) AS starts_on, count(*)::int AS ceos,
                CASE WHEN bool_or(x.status = 'active') THEN 'active' WHEN bool_or(x.status = 'pilot') THEN 'pilot' ELSE min(x.status) END AS status FROM provincial.territory x JOIN identity.organization o ON o.org_id = x.agent_org_id WHERE x.province_code = p.province_code AND x.status <> 'ended') t ON true WHERE p.iso_code IS NOT NULL ORDER BY p.province_name_th`)).rows,
  ]);
  const P = new Map(people.map((r) => [r.region_code, r])); const Q = new Map(queue.map((r) => [r.region_code, r]));
  const provinces = prov.map((p) => {
    const m = P.get(p.iso_code) || {}; const k = Q.get(p.iso_code) || {}; const live = ['pilot', 'active'].includes(p.status);
    const r = { iso: p.iso_code, name: p.name, zone: p.zone || 'อื่น ๆ', abbr: p.abbr, partner: p.partner || null, partner_status: p.status || null, ceos: p.ceos || 0, live, members: m.members || 0, new_month: m.new_month || 0, ready: m.ready || 0, transacted: m.transacted || 0 };
    const add = (key, n) => ({ key, th: NEEDS[key].th, n }); const idle = m.idle || 0;
    r.needs = [k.late ? add('late', k.late) : null, k.hq_wait ? add('hq_wait', k.hq_wait) : null, k.overdue ? add('overdue', k.overdue) : null, k.training ? add('training', k.training) : null,
      idle >= 5 && idle * 2 > r.ready ? add('idle', idle) : null, p.status === 'suspended' ? add('suspended', 0) : null].filter(Boolean).sort((a, b) => b.n - a.n);
    r.urgent = (k.late || 0) + (k.hq_wait || 0) + (k.overdue || 0) + (p.status === 'suspended' ? 1 : 0);
    return r;
  });
  const sum = (f) => people.reduce((a, r) => a + (r[f] || 0), 0); const none = P.get(null) || {}; const members = sum('members'); const liveN = provinces.filter((p) => p.live).length;
  const covered = provinces.filter((p) => p.live).reduce((a, p) => a + p.members, 0);
  return {
    totals: { members, new_month: sum('new_month'), ready: sum('ready'), transacted: sum('transacted'), provinces: provinces.length, with_partner: liveN, without_partner: provinces.length - liveN, covered, covered_rate: members ? Math.round((covered / members) * 1000) / 10 : 0, no_province: none.members || 0 },
    provinces, needs: Object.entries(NEEDS).map(([key, v]) => ({ key, ...v })),
  };
}
module.exports = { compute, NEEDS };
