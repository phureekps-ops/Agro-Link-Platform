const PV = require('./provincial');

// Run only the additive schema setup as the migration role, never from a user request.
async function setup(pool) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '4s'");
    await c.query("SELECT pg_advisory_xact_lock(hashtext('provincial.ceo_page.setup'))");
    const { rows } = await c.query("SELECT to_regclass('provincial.ceo_page') AS installed, to_regclass('provincial.multi_ceo') AS multi");
    if (!rows[0].installed && rows[0].multi) {
      const sql = require('fs').readFileSync(require('path').join(__dirname, '../../db/ceo_websites.sql'), 'utf8');
      await c.query(sql);
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally { c.release(); }
}

// Identifiers are constants. Only use a territory after resolving membership on the server.
function target(t) {
  if (!t.shared) return {table:'provincial.page', key:'province_code', id:t.province_code};
  if (!t.territory_id) throw PV.httpErr(404, 'province_not_assigned');
  return {table:'provincial.ceo_page', key:'territory_id', id:t.territory_id};
}
function choose(territories, code) {
  const match = territories.find(t => t.shared && PV.LIVE.includes(t.status) && t.ceo_code === code);
  if (!match) throw PV.httpErr(404, 'province_not_found');
  return match;
}
async function forAdmin(c, key) {
  const code = PV.str(key);
  if (!code.startsWith('site-')) return target({ province_code: code });
  const row = (await c.query("SELECT territory_id FROM provincial.territory WHERE ceo_code=$1 AND shared_from IS NOT NULL AND status IN ('pilot','active')", [code.slice(5)])).rows[0];
  if (!row) throw PV.httpErr(404, 'page_not_found');
  return target({...row, shared:true});
}
module.exports = { setup, target, choose, forAdmin };
