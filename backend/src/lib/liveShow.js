"use strict";
const bad = (code = "live_invalid") => {
  throw Object.assign(new Error(code), { liveCode: code });
};
const key = (p) => p.product_id + "/" + p.branch_id;
function validate(b, goods, now = Date.now()) {
  const title = typeof b.title === "string" ? b.title.trim() : "";
  const starts = Date.parse(b.starts),
    ends = Date.parse(b.ends);
  if (
    title.length < 3 ||
    title.length > 100 ||
    !Number.isFinite(starts + ends) ||
    starts < now - 900000 ||
    starts > now + 90 * 86400000 ||
    ends <= Math.max(starts, now) ||
    ends - starts > 43200000
  )
    bad();
  let u;
  try {
    u = new URL(b.url);
  } catch {
    bad();
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    u.href.length > 500
  )
    bad();
  const host = u.hostname.replace(/^(www|m)\./, "");
  const yt =
    host === "youtu.be"
      ? u.pathname.slice(1)
      : host === "youtube.com"
        ? u.pathname === "/watch"
          ? u.searchParams.get("v")
          : u.pathname.match(/^\/live\/([\w-]+)\/?$/)?.[1]
        : "";
  const fb =
    host === "facebook.com" &&
    (/^\/[\w.]+\/(videos|live)\/\d+\/?$/.test(u.pathname) ||
      (/^\/(watch\/?|video\.php|live\/video\/)$/.test(u.pathname) &&
        /^\d+$/.test(u.searchParams.get("v") || "")));
  if (!fb && !/^[\w-]{11}$/.test(yt || "")) bad();
  const url = fb
    ? "https://www.facebook.com" +
      u.pathname +
      (u.searchParams.has("v") && !/\d+\/?$/.test(u.pathname)
        ? "?v=" + u.searchParams.get("v")
        : "")
    : "https://www.youtube.com/watch?v=" + yt;
  const a = b.items;
  if (
    !Array.isArray(a) ||
    !a.length ||
    a.length > 20 ||
    new Set(a).size !== a.length ||
    a.some(
      (id) => !goods.some((p) => key(p) === id && +p.available >= +p.min_qty),
    )
  )
    bad("live_items");
  return [
    title,
    fb ? "Facebook" : "YouTube",
    url,
    new Date(starts),
    new Date(ends),
    a,
  ];
}
const categories = {
  shrimp: "บ่อกุ้ง",
  boat: "เรือประมงชายฝั่ง",
  fruit: "ผลไม้ท้ายตู้",
  meat: "เนื้อสัตว์และโรงงานแปรรูป",
  cold: "ห้องเย็น",
  food: "โรงงานผลิตอาหาร",
  wholesale: "แผงค้าส่ง",
  farm: "เกษตรกร",
  other: "อื่น ๆ",
};
async function directory(c) {
  if (
    !(
      await c.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema='market' AND table_name='live_show' AND column_name='queue_id'",
      )
    ).rows[0]
  )
    return {};
  const queues = (
    await c.query(`SELECT q.queue_id,q.name,q.hub_name,q.open_days,p.cold,
 to_char(p.drop_from,'HH24:MI') AS drop_from,to_char(p.cutoff,'HH24:MI') AS cutoff,
 to_char(p.mahachai_depart,'HH24:MI') AS depart,
 ARRAY(SELECT DISTINCT unnest(r.provinces) FROM logistics.queue_parcel_rate r WHERE r.active AND r.queue_id=q.queue_id ORDER BY 1) AS destinations
 FROM logistics.truck_queue q JOIN logistics.queue_parcel p USING(queue_id)
 JOIN identity.organization o ON o.org_id=q.owner_org_id
 WHERE q.status='active' AND p.active AND q.province='สมุทรสาคร' AND p.cutoff<=p.mahachai_depart
 AND o.kyb_status='Verified' AND NOT procurement.is_demo_org(q.owner_org_id)
 ORDER BY p.mahachai_depart,q.name`)
  ).rows.filter((q) => q.destinations.length && q.open_days?.length);
  return { categories, queues };
}
function fits(end, q, prep) {
  if (!q || !Number.isInteger(prep) || prep < 1 || prep > 720) return false;
  const day = new Date(+end + 7 * 3600000);
  const [h, m] = q.cutoff.split(":").map(Number);
  return (
    q.open_days.map(Number).includes(day.getUTCDay()) &&
    +day + prep * 60000 < day.setUTCHours(h, m, 0, 0)
  );
}
const cols =
  "to_jsonb(l)->>'category' AS category,to_jsonb(l)->>'queue_id' AS queue_id,(to_jsonb(l)->>'prep_minutes')::int AS prep_minutes,l.id,l.title,l.channel,l.url,l.starts,l.ends,l.starts<=now() AS started";
const active = ` FROM market.live_show l JOIN market.store s USING(org_id)
 JOIN identity.organization o USING(org_id)
 WHERE NOT l.cancelled AND l.ends>now() AND s.status='open' AND s.mode IN ('public','hybrid')
 AND o.kyb_status='Verified' AND NOT procurement.is_demo_org(o.org_id)`;
async function list(c, id) {
  const query =
    "SELECT " +
    cols +
    ",s.slug,o.org_name AS shop" +
    (id ? ",l.items" : "") +
    active +
    (id ? " AND l.id=$1" : " ORDER BY l.starts,l.id LIMIT 100");
  return (await c.query(query, id ? [id] : [])).rows;
}
async function create(c, org, b, goods) {
  const args = validate(b, goods);
  if (b.category != null || b.queue_id != null) {
    const category = b.category ?? "other";
    if (typeof category !== "string" || !Object.hasOwn(categories, category))
      bad();
    if (b.queue_id != null) {
      const q = (await directory(c)).queues?.find(
        (x) => x.queue_id === b.queue_id,
      );
      if (!fits(args[4], q, b.prep_minutes)) bad("live_cutoff");
      const branches = [...new Set(b.items.map((x) => x.split("/")[1]))];
      if (
        (
          await c.query(
            "SELECT branch_id FROM market.branch_queue WHERE active AND branch_id=ANY($1::uuid[])",
            [branches],
          )
        ).rows.length !== branches.length
      )
        bad("live_branch");
    }
    return (
      await c.query(
        "INSERT INTO market.live_show(org_id,title,channel,url,starts,ends,items,category,queue_id,prep_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
        [
          org,
          ...args,
          category,
          b.queue_id ?? null,
          b.queue_id ? b.prep_minutes : null,
        ],
      )
    ).rows[0];
  }
  return (
    await c.query(
      "INSERT INTO market.live_show(org_id,title,channel,url,starts,ends,items) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [org, ...args],
    )
  ).rows[0];
}
async function cancel(c, org, id) {
  return (
    await c.query(
      "UPDATE market.live_show SET cancelled=true WHERE org_id=$1 AND id=$2 AND NOT cancelled RETURNING id",
      [org, id],
    )
  ).rowCount;
}
module.exports = { directory, fits, key, validate, list, create, cancel };
