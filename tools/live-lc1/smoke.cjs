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
  a.deepEqual(await L.directory(db), {});
  await db.exec(`CREATE SCHEMA logistics;
CREATE TABLE logistics.truck_queue(queue_id uuid primary key,owner_org_id uuid,name text,hub_name text,province text,status text,open_days int[]);
CREATE TABLE logistics.queue_parcel(queue_id uuid,active boolean,cold boolean,drop_from time,cutoff time);
CREATE TABLE logistics.queue_parcel_rate(queue_id uuid,active boolean,provinces text[]);
CREATE TABLE market.branch_queue(branch_id uuid,active boolean);
INSERT INTO logistics.truck_queue SELECT org_id,org_id,'คิวหนึ่ง','มหาชัย','สมุทรสาคร','active',array[0,1,2,3,4,5,6] FROM market.store;
INSERT INTO logistics.queue_parcel SELECT org_id,true,true,'17:00','19:00' FROM market.store;
INSERT INTO logistics.queue_parcel_rate SELECT org_id,true,array['ขอนแก่น'] FROM market.store;
INSERT INTO market.branch_queue SELECT org_id,true FROM market.store;`);
  const upgrade = fs.readFileSync(
    "backend/db/grant_market_live_lc2.sql",
    "utf8",
  );
  await db.exec(upgrade);
  await db.exec(upgrade);
  a.equal((await L.directory(db)).queues.length, 0);
  await db.exec("UPDATE logistics.queue_parcel SET mahachai_depart='20:00'");
  const q = (await L.directory(db)).queues[0];
  a.deepEqual(q.destinations, ["ขอนแก่น"]);
  const day = new Date(Date.now() + 172800000).toISOString().slice(0, 10);
  const b = {
    title: "กุ้งขาว",
    url: "https://youtu.be/abcdefghijk",
    category: "shrimp",
    starts: day + "T12:00+07:00",
    ends: day + "T17:30+07:00",
    items: ["x/" + org],
    queue_id: org,
    prep_minutes: 90,
  };
  const post = () =>
    L.create(db, org, b, [
      { product_id: "x", branch_id: org, available: 5, min_qty: 1 },
    ]);
  await a.rejects(post, /live_cutoff/);
  b.prep_minutes = 89;
  a.equal(L.fits(new Date(b.ends), { ...q, open_days: [] }, 89), false);
  await db.exec("UPDATE market.branch_queue SET active=false");
  await a.rejects(post, /live_branch/);
  await db.exec("UPDATE market.branch_queue SET active=true");
  const show = await post();
  a.equal((await L.list(db, show.id))[0].queue_id, org);
  await db.exec("UPDATE logistics.truck_queue SET status='paused'");
  a.equal((await L.directory(db)).queues.length, 0);
  await a.rejects(post, /live_cutoff/);
  console.log("LC1 + LC2 SQL PASS");
  await db.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
