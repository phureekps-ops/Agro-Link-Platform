/**
 * บันทึกการแบ่งค่าธรรมเนียมแบบแยกขา และกองทุนสองบัญชี (db/grant_provincial_multi_ceo_mc1.sql)
 *   ทุกค่าธรรมเนียมที่ AgroLink ได้รับแล้วของบริการที่ใช้วิธี legs มีหนึ่งแถวใน provincial.fee_split รวมทุกส่วนเท่ากับค่าธรรมเนียมพอดี
 *   ผู้มีสิทธิ์ = CEO ของสมาชิกฝั่งนั้น ณ วันที่ยืนยันคำสั่งซื้อ · ไม่มี = ส่วนของฝั่งนั้นเป็นของส่วนกลาง พร้อมเหตุผล
 *   CEO หลายหมวด หลายฝั่ง (grant_ceo_multi_scope_cm1.sql · lib/ceoRight.js): เก็บหมวด ขอบเขต และผู้ดูแลที่ใช้ตัดสิน · สิทธิซ้อนที่พักไว้อยู่ใน *_held จนกว่าจะตัดสิน อีกฝั่งและกองทุนแบ่งตามปกติ
 *   ค่าธรรมเนียมถูกยกเลิกหรือคืน = แถวเป็น reversed และไม่นับในกองทุน
 *   ใช้เงินกองทุน: ขอ → อีกคนอนุมัติ → บันทึกการจ่ายพร้อมหลักฐาน · อนุมัติเกินยอดคงเหลือไม่ได้
 */
const PV = require('./provincial');
const SP = require('./sharePolicy');
const RG = require('./provincialRegion');
const CR = require('./ceoRight');

const { str } = PV;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const PS = () => require('./provincialShare'); // eslint-disable-line global-require
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASON_TH = { ok: 'มี CEO', suspended: 'เขตถูกระงับ', unassigned: 'ยังไม่ได้ยืนยัน CEO', no_ceo: 'จังหวัดยังไม่มี CEO', no_province: 'ไม่ทราบจังหวัด', central_direct: 'ส่วนกลางดูแลเอง', hold: 'พักไว้รอตัดสินสิทธิ', out_of_scope: 'อยู่นอกขอบเขตของ CEO' };
const POOLS = {
  reward: { th: 'Reward Pool', categories: { ceo: 'CEO ผลงานดีหรือเติบโต', transport: 'คุณภาพขนส่ง', coop: 'สหกรณ์', satisfaction: 'ความพึงพอใจ', innovation: 'นวัตกรรม', member: 'รางวัลสมาชิก' } },
  marketing: { th: 'Marketing Pool', categories: { roadshow: 'Roadshow จังหวัด', matching: 'Business Matching', digital: 'Digital Marketing', co_marketing: 'Co-Marketing', academy: 'NextGen Thailand Academy' } },
};
const MONTH = (col) => `date_trunc('month', ${col} AT TIME ZONE 'Asia/Bangkok')::date`;
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const need = async (c) => { if (!(await SP.legsReady(c))) fail(503, 'multi_ceo_not_ready'); };
/** บริการที่มีรุ่น legs อย่างน้อยหนึ่งรุ่น */
async function types(c) {
  if (!(await SP.legsReady(c))) return []; const on = new Set((await c.query(`SELECT DISTINCT revenue_type FROM provincial.share_policy WHERE mode = 'legs'`)).rows.map((r) => r.revenue_type));
  return (await PS().available(c)).filter((k) => on.has(k) && PS().TYPES[k].parties);
}
/** ค่าธรรมเนียมที่ต้องแบ่งแบบ legs แต่ยังไม่มีบันทึก พร้อมผลแบ่ง */
async function missing(c, k, until = null) {
  const T = PS().TYPES[k]; const has = await RG.hasRegionAt(c); const cr = await CR.ready(c); const ceo = (side) => CR.lookup(cr, PS().who(k, side), PS().sideRegion(k, side, has, 'src.ord'), 'src.ord', side, k, 'src.source_id'); const ref = (a) => (cr ? `${a}.right_id AS ${a}_right, ${a}.assign_id AS ${a}_assign, ${a}.claim_id AS ${a}_claim` : `NULL::uuid AS ${a}_right, NULL::uuid AS ${a}_assign, NULL::uuid AS ${a}_claim`);
  const rows = (await c.query(
    `WITH src AS (${T.sql}), party(charge_id, buyer_type, buyer_id, seller_type, seller_id) AS (${T.parties})
     SELECT src.source_id, src.source_no, src.payer, o.org_name, src.amount, src.at, src.ord, ${await SP.otherSharesSql(c, k)} AS other, pol.policy_id, pol.buyer_percent::float, pol.seller_percent::float, pol.reward_percent::float, pol.marketing_percent::float,
            party.buyer_type, party.buyer_id, party.seller_type, party.seller_id, b.territory_id AS buyer_territory_id, b.agent_org_id AS buyer_agent, b.province_code AS buyer_province, b.reason AS buyer_reason,
            s.territory_id AS seller_territory_id, s.agent_org_id AS seller_agent, s.province_code AS seller_province, s.reason AS seller_reason, ${ref('b')}, ${ref('s')}, ${cr ? `provincial.fee_category('${k}', src.source_id)` : 'NULL::text'} AS category_code
       FROM src JOIN identity.organization o ON o.org_id = src.payer JOIN party ON party.charge_id = src.source_id
       ${k==='transport_fee' ? `LEFT JOIN LATERAL (
         SELECT x.* FROM provincial.share_policy x WHERE x.revenue_type=$1 AND
          (CASE WHEN src.local_v7 THEN x.created_by='local-goods-v1'
          ELSE x.active AND x.effective_from<=${MONTH('src.at')} END)
         ORDER BY x.effective_from DESC LIMIT 1) pol ON true` : SP.policyLateral('$1', MONTH('src.at'))}
       CROSS JOIN LATERAL ${ceo('buyer')} b CROSS JOIN LATERAL ${ceo('seller')} s
      WHERE src.ok AND src.amount > 0 AND pol.mode = 'legs' AND ($2::text IS NULL OR src.at < ((($2 || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'Asia/Bangkok'))
        AND NOT EXISTS (SELECT 1 FROM provincial.fee_split x WHERE x.revenue_type = $1 AND x.source_id = src.source_id)
        AND NOT EXISTS (SELECT 1 FROM provincial.statement_line l JOIN provincial.statement q USING (statement_id) WHERE l.revenue_type = $1 AND l.source_id = src.source_id AND l.kind = 'share' AND NOT l.voided AND q.status <> 'draft' AND l.policy_id IS DISTINCT FROM pol.policy_id)
      ORDER BY src.at LIMIT 20000`, [k, until])).rows;
  return rows.map((r) => ({ ...r, ...SP.splitLegs({ fee: r.amount, other: r.other, pct: r, buyerOk: r.buyer_reason === 'ok', sellerOk: r.seller_reason === 'ok', buyerHold: r.buyer_reason === 'hold', sellerHold: r.seller_reason === 'hold' }) }));
}
/** ตัดสินแล้ว: ยอดที่พักไว้ไปอยู่กับผู้มีสิทธิ หรือกลับส่วนกลาง · ยังไม่ตัดสิน = พักต่อ */
async function release(c, k) {
  /* eslint-disable no-await-in-loop */
  for (const side of ['buyer', 'seller']) {
    await c.query(`UPDATE provincial.fee_split x SET ${side}_reason = z.reason, ${side}_territory_id = z.territory_id, ${side}_right_id = z.right_id, ${side}_amount = CASE WHEN z.reason = 'ok' THEN x.${side}_held ELSE 0 END, hq_amount = x.hq_amount + CASE WHEN z.reason = 'ok' THEN 0 ELSE x.${side}_held END, ${side}_held = 0
       FROM (SELECT y.split_id, CASE WHEN r.winner_territory IS NOT NULL THEN 'ok' WHEN r.winner = 'central' THEN 'central_direct' ELSE 'unassigned' END AS reason, r.winner_territory AS territory_id, r.winner_right AS right_id FROM provincial.fee_split y JOIN provincial.right_claim r ON r.claim_id = y.${side}_claim_id WHERE y.revenue_type = $1 AND y.status = 'active' AND y.${side}_reason = 'hold' AND r.state IN ('resolved', 'rejected')) z WHERE z.split_id = x.split_id`, [k]);
  }
  /* eslint-enable no-await-in-loop */
}
/** บันทึกรายการใหม่ · ทำเครื่องหมายรายการที่ถูกยกเลิก · คำนวณใหม่เมื่อรุ่นของกติกาถูกแทนก่อนอนุมัติใบ (ทำซ้ำได้) */
async function sync(c) {
  const ks = await types(c); if (!ks.length) return { added: 0, reversed: 0 }; const cr = await CR.ready(c); await c.query('SET LOCAL jit = off'); // คำสั่งรวมหลายตาราง เตรียม JIT นานกว่าทำงานจริง (เหมือน provincialShare.compute)
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('provincial.fee_split', 0))`); let added = 0; let reversed = 0;
  /* eslint-disable no-await-in-loop */
  for (const k of ks) {
    reversed += (await c.query(`UPDATE provincial.fee_split x SET status = 'reversed', reversed_at = now() FROM (${PS().TYPES[k].sql}) src WHERE x.revenue_type = $1 AND x.source_id = src.source_id AND x.status = 'active' AND NOT src.ok`, [k])).rowCount;
    await c.query(`DELETE FROM provincial.fee_split x WHERE x.revenue_type = $1 AND x.status = 'active' AND NOT EXISTS (SELECT 1 FROM provincial.share_policy lpol WHERE lpol.policy_id=x.policy_id AND lpol.created_by='local-goods-v1') AND x.policy_id IS DISTINCT FROM (SELECT z.policy_id FROM provincial.share_policy z WHERE z.active AND z.revenue_type = $1 AND z.effective_from <= ${MONTH('x.paid_at')} ORDER BY z.effective_from DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM provincial.statement_line l JOIN provincial.statement q USING (statement_id) WHERE l.revenue_type = $1 AND l.source_id = x.source_id AND l.kind = 'share' AND NOT l.voided AND q.status <> 'draft')`, [k]);
    if (cr) await release(c, k);
    for (const r of await missing(c, k)) {
      const more = cr ? ['category_code', 'buyer_right_id', 'seller_right_id', 'buyer_assign_id', 'seller_assign_id', 'buyer_claim_id', 'seller_claim_id', 'buyer_held', 'seller_held'] : [];
      added += (await c.query(`INSERT INTO provincial.fee_split (revenue_type, source_id, source_no, policy_id, order_at, paid_at, fee_amount, logistics_amount, buyer_amount, seller_amount, reward_amount, marketing_amount, hq_amount, buyer_territory_id, seller_territory_id, buyer_province, seller_province, buyer_reason, seller_reason${more.map((x) => `, ${x}`).join('')})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19${more.map((x, i) => `, $${i + 20}`).join('')}) ON CONFLICT DO NOTHING`, [k, r.source_id, r.source_no, r.policy_id, r.ord, r.at, r.fee, r.logistics, r.buyer, r.seller, r.reward, r.marketing, r.hq, r.buyer_territory_id, r.seller_territory_id, r.buyer_province, r.seller_province, r.buyer_reason, r.seller_reason, ...(cr ? [r.category_code, r.b_right, r.s_right, r.b_assign, r.s_assign, r.b_claim, r.s_claim, r.buyer_held, r.seller_held] : [])])).rowCount;
    }
  }
  /* eslint-enable no-await-in-loop */
  return { added, reversed };
}
/** บรรทัดของใบแจ้งยอดของ CEO รายหนึ่ง */
async function linesFor(c, k, agentOrgId, period, excludeStatement) {
  const T = PS().TYPES[k];
  const saved = (await c.query(
    `WITH party(charge_id, buyer_type, buyer_id, seller_type, seller_id) AS (${T.parties}), src AS (${T.sql})
     SELECT x.source_id, x.source_no, src.payer, o.org_name, x.paid_at AS at, x.fee_amount::float AS fee, (x.fee_amount - x.logistics_amount)::float AS base, x.policy_id, z.buyer_percent::float, z.seller_percent::float, x.buyer_amount::float AS buyer, x.seller_amount::float AS seller,
            b.agent_org_id AS buyer_agent, s.agent_org_id AS seller_agent, x.buyer_province, x.seller_province, x.buyer_reason, x.seller_reason, party.buyer_type, party.buyer_id, party.seller_type, party.seller_id
       FROM provincial.fee_split x JOIN src ON src.source_id = x.source_id JOIN identity.organization o ON o.org_id = src.payer JOIN party ON party.charge_id = x.source_id JOIN provincial.share_policy z USING (policy_id)
       LEFT JOIN provincial.territory b ON b.territory_id = x.buyer_territory_id LEFT JOIN provincial.territory s ON s.territory_id = x.seller_territory_id
      WHERE x.revenue_type = $1 AND x.status = 'active' AND src.ok AND x.paid_at < ((($2 || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'Asia/Bangkok') AND $3::uuid IN (b.agent_org_id, s.agent_org_id)`, [k, period, agentOrgId])).rows;
  const rows = [...saved, ...await missing(c, k, period)]; const out = []; if (!rows.length) return out;
  const used = new Set((await c.query(`SELECT source_id::text || side AS k FROM provincial.statement_line WHERE revenue_type = $1 AND kind = 'share' AND NOT voided AND statement_id IS DISTINCT FROM $2::uuid AND source_id = ANY($3::uuid[])`, [k, excludeStatement, rows.map((r) => r.source_id)])).rows.map((r) => r.k));
  for (const r of rows) {
    for (const side of ['buyer', 'seller']) {
      if (r[`${side}_agent`] !== agentOrgId || r[`${side}_reason`] !== 'ok' || used.has(`${r.source_id}${side}`) || used.has(`${r.source_id}payer`)) continue;
      out.push({ kind: 'share', revenue_type: k, side, source_id: r.source_id, source_no: r.source_no, payer_org_id: r.payer, payer_name: r.org_name, province_code: r[`${side}_province`], recognized_at: r.at, base_amount: r.base, share_percent: r[`${side}_percent`], rule_id: null,
        share_amount: r[side], capped: false, fee_amount: r.fee, policy_id: r.policy_id, party_type: r[`${side}_type`], party_id: r[`${side}_id`] });
    }
  }
  return out.sort((a, b) => a.recognized_at - b.recognized_at);
}

/* ---------------- รายงานและกองทุน (ส่วนกลาง) ---------------- */
const period = (v, field) => { const p = str(v); if (p && !PS().PERIOD_RE.test(p)) fail(400, 'invalid_input', { field }); return p || null; };
/** ยอดแบ่งของเดือน: สรุป เหตุผลที่ส่วนแบ่งกลับมาส่วนกลาง และรายการ */
async function report(c, q) {
  await need(c); const month = period(q.period, 'period') || PS().bkkMonth(); const args = [`${month}-01`]; const W = `${MONTH('x.paid_at')} = $1::date`; const cr = await CR.ready(c);
  const total = (await c.query(`SELECT count(*)::int AS count, COALESCE(sum(fee_amount), 0)::float AS fee, COALESCE(sum(hq_amount), 0)::float AS hq, COALESCE(sum(buyer_amount), 0)::float AS buyer, COALESCE(sum(seller_amount), 0)::float AS seller, COALESCE(sum(reward_amount), 0)::float AS reward, COALESCE(sum(marketing_amount), 0)::float AS marketing, COALESCE(sum(logistics_amount), 0)::float AS logistics, ${cr ? 'COALESCE(sum(buyer_held + seller_held), 0)::float' : '0'} AS held
       FROM provincial.fee_split x WHERE ${W} AND x.status = 'active'`, args)).rows[0];
  const reasons = (await c.query(`SELECT r.reason, count(*)::int AS count FROM provincial.fee_split x CROSS JOIN LATERAL (VALUES (x.buyer_reason), (x.seller_reason)) r(reason) WHERE ${W} AND x.status = 'active' AND r.reason <> 'ok' GROUP BY 1 ORDER BY 2 DESC`, args)).rows.map((r) => ({ ...r, th: REASON_TH[r.reason] }));
  const rows = (await c.query(`SELECT x.split_id, x.revenue_type, x.source_no, x.order_at, x.paid_at, x.status, x.fee_amount::float AS fee, x.hq_amount::float AS hq, x.buyer_amount::float AS buyer, x.seller_amount::float AS seller, x.reward_amount::float AS reward, x.marketing_amount::float AS marketing, x.logistics_amount::float AS logistics, ${cr ? '(x.buyer_held + x.seller_held)::float AS held, (SELECT g.name_th FROM provincial.right_category g WHERE g.code = x.category_code) AS category' : '0 AS held, NULL AS category'},
        x.buyer_reason, x.seller_reason, b.ceo_code AS buyer_code, bo.org_name AS buyer_ceo, s.ceo_code AS seller_code, so.org_name AS seller_ceo, bp.province_name_th AS buyer_province, sp.province_name_th AS seller_province
       FROM provincial.fee_split x LEFT JOIN provincial.territory b ON b.territory_id = x.buyer_territory_id LEFT JOIN identity.organization bo ON bo.org_id = b.agent_org_id LEFT JOIN provincial.territory s ON s.territory_id = x.seller_territory_id LEFT JOIN identity.organization so ON so.org_id = s.agent_org_id
       LEFT JOIN registry.province bp ON bp.province_code = x.buyer_province LEFT JOIN registry.province sp ON sp.province_code = x.seller_province WHERE ${W} ORDER BY x.paid_at DESC, x.split_id LIMIT 300`, args)).rows
    .map((r) => ({ ...r, label: PS().TYPES[r.revenue_type] ? PS().TYPES[r.revenue_type].th : r.revenue_type, buyer_reason_th: REASON_TH[r.buyer_reason], seller_reason_th: REASON_TH[r.seller_reason] }));
  return { period: month, total, balanced: r2(total.hq + total.buyer + total.seller + total.reward + total.marketing + total.logistics + total.held) === r2(total.fee), reasons, rows, limit: 300 };
}
const BAL = `SELECT k.pool, COALESCE((SELECT sum(CASE k.pool WHEN 'reward' THEN x.reward_amount ELSE x.marketing_amount END) FROM provincial.fee_split x WHERE x.status = 'active'), 0)::float AS received,
    COALESCE((SELECT sum(amount) FROM provincial.pool_request r WHERE r.pool = k.pool AND r.status = 'paid'), 0)::float AS paid, COALESCE((SELECT sum(amount) FROM provincial.pool_request r WHERE r.pool = k.pool AND r.status = 'approved'), 0)::float AS approved,
    COALESCE((SELECT sum(amount) FROM provincial.pool_request r WHERE r.pool = k.pool AND r.status = 'pending'), 0)::float AS pending FROM (VALUES ('reward'), ('marketing')) k(pool)`;
const RCOLS = `r.request_id, r.request_no, r.pool, r.category, r.amount::float AS amount, r.purpose, r.payee, r.status, r.requested_by, r.created_at, r.decided_by, r.decided_at, r.decision_note, to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, r.bank_ref, r.evidence_url`;
async function pools(c, actor) {
  await need(c);
  const bal = (await c.query(BAL)).rows.map((b) => ({ ...b, th: POOLS[b.pool].th, balance: r2(b.received - b.paid - b.approved), categories: Object.entries(POOLS[b.pool].categories).map(([code, th]) => ({ code, th })) }));
  const months = (await c.query(`SELECT to_char(${MONTH('x.paid_at')}, 'YYYY-MM') AS period, sum(x.reward_amount)::float AS reward, sum(x.marketing_amount)::float AS marketing FROM provincial.fee_split x WHERE x.status = 'active' GROUP BY 1 ORDER BY 1 DESC LIMIT 12`)).rows;
  const requests = (await c.query(`SELECT ${RCOLS} FROM provincial.pool_request r ORDER BY (r.status = 'pending') DESC, (r.status = 'approved') DESC, r.created_at DESC LIMIT 200`)).rows.map((r) => ({ ...r, category_th: POOLS[r.pool].categories[r.category] || r.category, mine: r.requested_by === actor }));
  return { pools: bal, months, requests };
}
async function askPool(c, b, actor) {
  await need(c); const pool = str(b.pool); if (!POOLS[pool]) fail(400, 'invalid_input', { field: 'pool' }); const cat = str(b.category); if (!POOLS[pool].categories[cat]) fail(400, 'invalid_input', { field: 'category' });
  const amount = Number(b.amount); if (str(b.amount) === '' || !Number.isFinite(amount) || amount <= 0 || amount > 1e9 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) fail(400, 'invalid_input', { field: 'amount' });
  const purpose = str(b.purpose); if (purpose.length < 5 || purpose.length > 500) fail(400, 'invalid_input', { field: 'purpose' }); const payee = str(b.payee); if (payee.length < 2 || payee.length > 200) fail(400, 'invalid_input', { field: 'payee' });
  return (await c.query(`INSERT INTO provincial.pool_request AS r (pool, category, amount, purpose, payee, requested_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${RCOLS}`, [pool, cat, amount, purpose, payee, actor])).rows[0];
}
async function actPool(c, id, act, b, actor) {
  await need(c); if (!UUID_RE.test(str(id))) fail(404, 'request_not_found');
  const r = (await c.query('SELECT * FROM provincial.pool_request WHERE request_id = $1 FOR UPDATE', [id])).rows[0]; if (!r) fail(404, 'request_not_found');
  const from = (s) => { if (r.status !== s) fail(409, 'request_status_conflict', { status: r.status }); }; const note = str(b.note).slice(0, 500) || null;
  if (act === 'approve') {
    from('pending'); if (r.requested_by === actor) fail(409, 'second_person_required'); await sync(c); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pool:${r.pool}`]);
    const p = (await c.query(BAL)).rows.find((x) => x.pool === r.pool); const left = r2(p.received - p.paid - p.approved); if (Number(r.amount) > left) fail(409, 'pool_not_enough', { balance: left });
    await c.query(`UPDATE provincial.pool_request SET status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3 WHERE request_id = $1`, [id, actor, note]);
  } else if (act === 'reject') {
    from('pending'); if (!note || note.length < 3) fail(400, 'invalid_input', { field: 'note' }); await c.query(`UPDATE provincial.pool_request SET status = $4, decided_by = $2, decided_at = now(), decision_note = $3 WHERE request_id = $1`, [id, actor, note, r.requested_by === actor ? 'cancelled' : 'rejected']);
  } else {
    from('approved'); const on = str(b.paid_on); const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(on)) || on > today) fail(400, 'invalid_input', { field: 'paid_on' });
    const ref = str(b.bank_ref); if (ref.length < 2 || ref.length > 120) fail(400, 'invalid_input', { field: 'bank_ref' }); const ev = str(b.evidence_url); if (!/^https:\/\/\S+$/i.test(ev) || ev.length > 500) fail(400, 'invalid_input', { field: 'evidence_url' });
    await c.query(`UPDATE provincial.pool_request SET status = 'paid', paid_on = $2, bank_ref = $3, evidence_url = $4, paid_by = $5 WHERE request_id = $1`, [id, on, ref, ev, actor]);
  }
  return pools(c, actor);
}
/** บันทึกการแบ่งทุก 10 นาที (หน้าแอดมินและการออกใบเรียกเองด้วย) */
function start() {
  const { withServiceRole } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('fee-split', 10 * 60e3, () => withServiceRole(async (c) => { await c.query('BEGIN'); try { const r = await sync(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } }), { firstDelayMs: 90e3 }); // eslint-disable-line global-require
}

module.exports = { REASON_TH, POOLS, sync, linesFor, report, pools, askPool, actPool, start, need };
