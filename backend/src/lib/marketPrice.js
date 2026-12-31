/** ตั้งหรือเสนอราคาของสินค้าหนึ่งรายการ ใช้ร่วมกันระหว่าง routes/marketSeller.js และร่างของผู้ช่วย AI (lib/sellerAI.js) */
const M = require('./marketCore');
const F = require('./marketFuel');

const { fail, bad, str, text } = M;
/** p = แถวสินค้าที่ล็อกแล้ว · staff = true เสนอไว้รอเจ้าของร้านอนุมัติ · คืน { id, status } */
async function save(c, me, x, p, b, staff, { branchOf }) {
  if (p.status === 'archived') fail(409, 'product_archived');
  let branch = null; if (str(b.branch_id)) { branch = (await branchOf(c, me, x, b.branch_id)).branch_id; if (!(await c.query('SELECT 1 FROM market.product_branch WHERE product_id = $1 AND branch_id = $2', [p.product_id, branch])).rowCount) fail(409, 'not_sold_here'); } else if (x.branches) bad('branch_id'); // ผู้จัดการเสนอได้เฉพาะราคาของสาขาตน
  const audience = str(b.audience) || 'general'; if (!['general', 'group', 'contract'].includes(audience)) bad('audience');
  const group = audience === 'group' ? str(b.group_code) : null; if (group !== null && !(await M.groupList(c, me)).some(([g]) => g === group)) bad('group_code');
  let buyer = null; if (audience === 'contract') { buyer = str(b.buyer_org_id); if (!M.isUuid(buyer) || buyer === me || !(await c.query(`SELECT 1 FROM identity.organization WHERE org_id = $1 AND kyb_status = 'Verified'`, [buyer])).rowCount) bad('buyer_org_id'); }
  const time = (k) => { const v = str(b[k]); if (!v) return null; const d = new Date(M.isDate(v) ? `${v}T00:00:00+07:00` : v); if (Number.isNaN(d.getTime())) bad(k); return d; };
  const now = new Date(); let from = time('starts_at'); if (!from || from < now) from = now; const until = time('ends_at'); if (until && until <= from) bad('ends_at'); if (from - now > 366 * 864e5) bad('starts_at'); await F.checkPrice(c, p.fuel_type, from, until);
  const id = await M.insertPrice(c, { product_id: p.product_id, branch_id: branch, audience, group_code: group, buyer_org_id: buyer, contract_ref: audience === 'contract' ? text(b.contract_ref, 'contract_ref', 0, 80) : null, from, until, status: 'proposed', note: text(b.note, 'note', 0, 300), created_by: x.actor }, M.readTiers(b.tiers));
  if (!staff) await M.activatePrice(c, id, x.actor);
  await M.log(c, { org: me, branch, subject: 'price', id: p.product_id, action: staff ? 'proposed' : 'set', detail: { name: p.name, audience }, actor: x.actor });
  return { id, status: staff ? 'proposed' : 'active' };
}
module.exports = { save };
