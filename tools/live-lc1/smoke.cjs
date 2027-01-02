const { PGlite } = require("@electric-sql/pglite"),
  fs = require("fs"),
  L = require("../../backend/src/lib/liveShow"),
  a = require("node:assert/strict");
(async () => {
  const db = new PGlite();
  await db.exec(`CREATE ROLE agrolink_app;CREATE SCHEMA market;CREATE SCHEMA identity;CREATE SCHEMA procurement;
CREATE FUNCTION procurement.is_demo_org(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE TABLE market.store(org_id uuid primary key,slug text,status text,mode text);
CREATE TABLE identity.organization(org_id uuid primary key,org_name text,kyb_status text);
INSERT INTO market.store VALUES(gen_random_uuid(),'TESTABCD','open','public');
INSERT INTO identity.organization SELECT org_id,'shop','Verified' FROM market.store;`);
  const sql = fs.readFileSync("backend/db/grant_market_live_lc1.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql);
  const org = (await db.query("select * from market.store")).rows[0].org_id;
  const { id } = await L.create(
    db,
    org,
    {
      title: "ทดสอบ",
      url: "https://www.facebook.com/test/videos/1234",
      starts: new Date().toISOString(),
      ends: new Date(Date.now() + 600000).toISOString(),
      items: ["a/b"],
    },
    [{ product_id: "a", branch_id: "b", available: 4, min_qty: 1 }],
  );
  a.equal((await L.list(db))[0].id, id);
  a.deepEqual((await L.list(db, id))[0].items, ["a/b"]);
  await db.exec("update market.store set mode='private'");
  a.equal((await L.list(db)).length, 0);
  await db.exec("update market.store set mode='public', status='blocked'");
  a.equal((await L.list(db, id)).length, 0);
  await db.exec("update market.store set status='open'");
  const c = {
    query: async (...args) => {
      let r = await db.query(...args);
      return { rowCount: r.affectedRows };
    },
  };
  a.equal(await L.cancel(c, id, id), 0);
  a.equal(await L.cancel(c, org, id), 1);
  a.equal((await L.list(db)).length, 0);
  console.log("SQL PASS");
  await db.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
