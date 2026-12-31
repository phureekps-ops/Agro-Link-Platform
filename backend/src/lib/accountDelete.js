/**
 * ลบบัญชีผู้ใช้ (db/grant_account_delete_ad1.sql) — ข้อบังคับของ App Store และ Google Play และสิทธิขอลบตาม PDPA
 *   เจ้าของบัญชียื่นเองหลังเข้าสู่ระบบ ยกเลิกได้จนกว่าส่วนกลางจะลบ · ครบกำหนดใน 30 วัน
 *   ลบ = ชื่อ เบอร์ อีเมล เลขบัตร ช่องทางเข้าสู่ระบบ สมุดร้าน ผู้รับของที่บ้าน · รายการซื้อขายและเอกสารบัญชีเก็บไว้โดยไม่มีชื่อ
 *   บัญชีองค์กร: เฉพาะเจ้าของยื่นได้ พนักงานลบได้เฉพาะบัญชีของตน
 */
const { fail, str } = require('./logisticsCommon');
const { ORG_TYPE_TH = {} } = require('./provincial');

const TYPES = ['farmer', 'organization', 'organization_member', 'member'];
const WORD = 'ลบบัญชี';
let ready = false;
async function isReady(c) { if (!ready) ready = (await c.query(`SELECT to_regclass('membership.delete_request') IS NOT NULL AS ok`)).rows[0].ok; return ready; }
const need = async (c) => { if (!(await isReady(c))) fail(503, 'not_ready'); };

/** บัญชีที่ใช้ได้อยู่ของบุคคลเดียวกัน บัญชีที่เข้าอยู่มาก่อน */
async function accounts(c, me) {
  const linked = me.type === 'organization_member' ? [] : (await c.query(
    `SELECT a.subject_type AS t, a.subject_id AS id FROM membership.member_account a WHERE a.relation = 'self' AND a.ended_at IS NULL
        AND a.member_id = CASE WHEN $1 = 'member' THEN $2::uuid ELSE (SELECT member_id FROM membership.member_account WHERE subject_type = $1 AND subject_id = $2 AND relation = 'self' AND ended_at IS NULL) END`, [me.type, me.id])).rows;
  const all = [{ t: me.type, id: me.id }, ...linked.filter((x) => !(x.t === me.type && x.id === me.id))]; const ids = (t) => all.filter((x) => x.t === t).map((x) => x.id);
  const rows = (await c.query(
    `SELECT 'farmer' AS t, farmer_id AS id, full_name AS name, NULL AS kind FROM identity.farmer WHERE farmer_id = ANY($1::uuid[]) AND status <> 'closed'
     UNION ALL SELECT 'organization', org_id, org_name, org_type FROM identity.organization WHERE org_id = ANY($2::uuid[]) AND tax_id NOT LIKE 'deleted:%'
     UNION ALL SELECT 'organization_member', member_id, full_name, NULL FROM identity.organization_member WHERE member_id = ANY($3::uuid[]) AND status = 'Active'
     UNION ALL SELECT 'member', member_id, display_name, NULL FROM membership.member WHERE member_id = ANY($4::uuid[]) AND status = 'active'`,
    [ids('farmer'), ids('organization'), ids('organization_member'), ids('member')])).rows;
  const label = (r) => ({ farmer: 'เกษตรกร', organization: ORG_TYPE_TH[r.kind] || 'กิจการ', organization_member: 'พนักงาน', member: 'สมาชิกทั่วไป' }[r.t]);
  return all.map((x) => rows.find((r) => r.t === x.t && r.id === x.id)).filter(Boolean).map((r) => ({ t: r.t, id: r.id, name: r.name, label: label(r), current: r.t === me.type && r.id === me.id }));
}

/** เรื่องที่ยังไม่จบ ให้เจ้าของและส่วนกลางเห็นก่อนลบ */
async function openWork(c, list) {
  const own = list.filter((x) => x.t !== 'organization_member'); const orgs = own.filter((x) => x.t === 'organization').map((x) => x.id); const farmers = own.filter((x) => x.t === 'farmer').map((x) => x.id); const ids = own.map((x) => x.id);
  if (!ids.length) return [];
  const has = async (t) => (await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', [t])).rows[0].ok; const n = async (sql, a) => (await c.query(sql, a)).rows[0].n; const out = [];
  if (await has('market.sale')) {
    out.push(['คำสั่งซื้อที่ยังไม่จบ', await n(`SELECT count(*)::int AS n FROM market.sale WHERE buyer_id = ANY($1::uuid[]) AND status IN ('placed', 'priced', 'confirmed')`, [ids])]);
    if (orgs.length) out.push(['คำสั่งขายที่ยังไม่จบ', await n(`SELECT count(*)::int AS n FROM market.sale WHERE seller_org_id = ANY($1::uuid[]) AND status IN ('placed', 'priced', 'confirmed')`, [orgs])]);
  }
  if (await has('procurement.transport_job')) out.push(['งานขนส่งที่ยังไม่จบ', await n(`SELECT count(*)::int AS n FROM procurement.transport_job WHERE (requester_org_id = ANY($1::uuid[]) OR carrier_org_id = ANY($1::uuid[]) OR requester_farmer_id = ANY($2::uuid[])) AND status IN ('open', 'assigned', 'picked_up', 'in_transit', 'delivered')`, [orgs, farmers])]);
  if (await has('contract.contract_party')) out.push(['สัญญาที่ยังมีผล รวมสัญญาเงินกู้', await n(`SELECT count(DISTINCT k.contract_id)::int AS n FROM contract.contract k JOIN contract.contract_party p USING (contract_id) WHERE p.party_id = ANY($1::uuid[]) AND k.status IN ('pending_signature', 'active', 'breached')`, [ids])]);
  return out.filter(([, v]) => v > 0).map(([what, count]) => ({ what, count }));
}

const HEAD = `request_id, request_no, subject_type, subjects, reason, status, hold_note, requested_at, due_at, closed_at`;
/** คำขอที่รออยู่ซึ่งมีบัญชีนี้อยู่ด้วย (ยื่นจากบัญชีไหนก็เห็น) */
const waiting = async (c, me) => (await c.query(`SELECT ${HEAD} FROM membership.delete_request WHERE status = 'waiting' AND subjects @> jsonb_build_array(jsonb_build_object('t', $1::text, 'id', $2::text)) LIMIT 1`, [me.type, me.id])).rows[0] || null;
const shape = (r) => r && ({ request_no: r.request_no, status: r.status, accounts: r.subjects.map((x) => x.name), hold_note: r.hold_note, requested_at: r.requested_at, due_at: r.due_at });

async function view(c, me) {
  if (!TYPES.includes(me.type)) fail(403, 'user_subject_required'); if (!(await isReady(c))) return { ready: false };
  const list = await accounts(c, me); if (!list.length) fail(401, 'account_not_found');
  return { ready: true, accounts: list.map(({ name, label, current }) => ({ name, label, current })), open_work: await openWork(c, list), request: shape(await waiting(c, me)), word: WORD, days: 30 };
}
async function ask(c, me, b) {
  if (!TYPES.includes(me.type)) fail(403, 'user_subject_required'); await need(c);
  if (str(b.confirm).replace(/\s+/g, '') !== WORD) fail(400, 'invalid_input', { field: 'confirm' }); const reason = str(b.reason); if (reason.length > 300) fail(400, 'invalid_input', { field: 'reason' });
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`account_delete:${me.type}:${me.id}`]);
  const list = (await accounts(c, me)).filter((x) => b.scope === 'all' || x.current); if (!list.length) fail(401, 'account_not_found'); if (await waiting(c, me)) fail(409, 'already_asked');
  await c.query(`INSERT INTO membership.delete_request (subject_type, subject_id, subjects, reason) VALUES ($1, $2, $3, $4)`, [me.type, me.id, JSON.stringify(list.map(({ t, id, name }) => ({ t, id, name }))), reason || null]);
  return view(c, me);
}
async function cancel(c, me) {
  await need(c); const r = await waiting(c, me); if (!r) fail(404, 'no_request');
  await c.query(`UPDATE membership.delete_request SET status = 'cancelled', closed_at = now(), closed_by = 'owner' WHERE request_id = $1 AND status = 'waiting'`, [r.request_id]); return view(c, me);
}

// ---------------------------------------------------------------- ส่วนกลาง
async function list(c) {
  if (!(await isReady(c))) return { ready: false };
  const rows = (await c.query(`SELECT ${HEAD}, due_at < now() AS late FROM membership.delete_request WHERE status = 'waiting' ORDER BY due_at`)).rows; const out = [];
  for (const r of rows) { // eslint-disable-next-line no-await-in-loop
    out.push({ request_id: r.request_id, ...shape(r), reason: r.reason, late: r.late, has_org: r.subjects.some((x) => x.t === 'organization'), open_work: await openWork(c, r.subjects) });
  }
  const done = (await c.query(`SELECT request_no, status, requested_at, closed_at, closed_by, jsonb_array_length(subjects) AS n FROM membership.delete_request WHERE status <> 'waiting' ORDER BY closed_at DESC LIMIT 30`)).rows;
  return { ready: true, waiting: out, done };
}
const pick = async (c, id) => { await need(c); if (!/^[0-9a-f-]{36}$/i.test(str(id))) fail(404, 'no_request'); const r = (await c.query(`SELECT ${HEAD} FROM membership.delete_request WHERE request_id = $1 FOR UPDATE`, [id])).rows[0]; if (!r) fail(404, 'no_request'); if (r.status !== 'waiting') fail(409, 'already_closed'); return r; };
/** แจ้งเจ้าของบัญชีว่าต้องจบเรื่องใดก่อน */
async function hold(c, id, b) {
  const r = await pick(c, id); const note = str(b.note); if (note.length < 3 || note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  await c.query('UPDATE membership.delete_request SET hold_note = $2 WHERE request_id = $1', [r.request_id, note]); return list(c);
}
async function erase(c, id, b, by) {
  const r = await pick(c, id); if (b.confirm !== true) fail(400, 'invalid_input', { field: 'confirm' });
  if ((await openWork(c, r.subjects)).length && b.checked !== true) fail(409, 'open_work');
  for (const s of r.subjects) await c.query('SELECT membership.erase_account($1, $2, $3)', [s.t, s.id, b.keep_name === true]); // eslint-disable-line no-await-in-loop
  if ((await c.query(`SELECT to_regclass('market.store_member') IS NOT NULL AS ok`)).rows[0].ok) for (const s of r.subjects) await c.query('DELETE FROM market.store_member WHERE buyer_type = $1 AND buyer_id = $2', [s.t, s.id]); // eslint-disable-line no-await-in-loop
  if ((await c.query(`SELECT to_regclass('market.stall_follow') IS NOT NULL AS ok`)).rows[0].ok) for (const s of r.subjects) await c.query('DELETE FROM market.stall_follow WHERE follower_type = $1 AND follower_id = $2', [s.t, s.id]); // eslint-disable-line no-await-in-loop
  await c.query(`UPDATE membership.delete_request SET status = 'done', closed_at = now(), closed_by = $2, reason = NULL, hold_note = NULL, subjects = (SELECT jsonb_agg(x - 'name') FROM jsonb_array_elements(subjects) x) WHERE request_id = $1`, [r.request_id, by]);
  return list(c);
}

module.exports = { view, ask, cancel, list, hold, erase, WORD };
