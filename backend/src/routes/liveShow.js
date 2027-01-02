"use strict";
const ST = require("../lib/store");
const L = require("../lib/liveShow");
const { withServiceRole } = require("../db/pool");
const { needOwner, read, write } = require("../lib/marketSession");
const { wrap, fail, UUID_RE } = require("../lib/logisticsCommon");
const QR = require("qrcode-generator");
const check = (id) => {
  if (!UUID_RE.test(id)) fail(404, "live_missing");
};
async function enabled(c) {
  if (
    !(await ST.isOpen(c)) ||
    !(await c.query("SELECT to_regclass('market.live_show') AS live")).rows[0]
      .live
  )
    fail(404, "live_off");
}
async function shop(c, org) {
  await enabled(c);
  const row = (
    await c.query(
      "SELECT slug FROM market.store WHERE org_id=$1 AND status='open' AND mode IN ('public','hybrid')",
      [org],
    )
  ).rows[0];
  if (!row) fail(403, "live_shop");
  return (await ST.page(c, row.slug)).products || [];
}
function seller(r) {
  r.get(
    "/store/live",
    read(async (c, org, x, req) => {
      needOwner(req);
      const goods = await shop(c, org);
      const shows = (
        await c.query(
          "SELECT id,title,starts,ends FROM market.live_show WHERE org_id=$1 AND NOT cancelled AND ends>now() ORDER BY starts",
          [org],
        )
      ).rows;
      return {
        ...(await L.directory(c)),
        goods,
        shows: shows.map((s) => {
          const url = new URL("/live.html?id=" + s.id, ST.urlOf("")).href;
          const qr = QR(0, "M");
          qr.addData(url);
          qr.make();
          return { ...s, url, qr: qr.createDataURL(4, 16) };
        }),
      };
    }),
  );
  r.post(
    "/store/live",
    write(async (c, org, x, req, b) => {
      needOwner(req);
      const goods = await shop(c, org);
      try {
        return await L.create(c, org, b, goods);
      } catch (e) {
        if (e.liveCode) fail(400, e.liveCode);
        throw e;
      }
    }, 201),
  );
  r.post(
    "/store/live/:id/cancel",
    write(async (c, org, x, req) => {
      needOwner(req);
      check(req.params.id);
      await enabled(c);
      if (!(await L.cancel(c, org, req.params.id))) fail(404, "live_missing");
      return { cancelled: true };
    }),
  );
}
function viewer(r) {
  r.get(
    "/live/shows{/:id}",
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    wrap((req) =>
      withServiceRole(async (c) => {
        const id = req.params.id;
        if (id) check(id);
        await enabled(c);
        const rows = await L.list(c, id);
        const dir = await L.directory(c);
        for (const row of rows)
          if (
            row.queue_id &&
            !L.fits(
              new Date(row.ends),
              dir.queues?.find((q) => q.queue_id === row.queue_id),
              row.prep_minutes,
            )
          ) {
            row.queue_id = null;
            row.schedule_changed = true;
          }
        if (!id) return { ...dir, shows: rows };
        if (!rows.length) fail(404, "live_missing");
        const { items, ...show } = rows[0];
        const page = await ST.page(c, show.slug);
        if (!page.products) fail(404, "live_missing");
        const goods = items
          .map((id, i) => {
            const p = page.products.find((g) => L.key(g) === id);
            return p && { ...p, code: "A" + String(i + 1).padStart(2, "0") };
          })
          .filter(Boolean);
        return { ...dir, show, goods };
      }),
    ),
  );
}
module.exports = { seller, viewer };
