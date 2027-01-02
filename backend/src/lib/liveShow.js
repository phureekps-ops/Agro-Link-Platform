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
const cols =
  "l.id,l.title,l.channel,l.url,l.starts,l.ends,l.starts<=now() AS started";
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
module.exports = { key, validate, list, create, cancel };
