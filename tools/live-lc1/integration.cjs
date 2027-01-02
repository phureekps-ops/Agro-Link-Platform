const fs = require("fs"),
  vm = require("vm"),
  express = require("express"),
  assert = require("node:assert/strict");
const L = require("../../backend/src/lib/liveShow"),
  app = express(),
  r = express.Router();
const id = "7e560b49-4321-433e-bb2c-d617f951c6e8";
const fail = (status, msg) => {
  throw Object.assign(Error(msg), { status });
};
const wrap = (fn) => async (req, res) => res.json(await fn(req));
const db = {
  query: async (sql) => ({
    rows: sql.includes("information_schema")
      ? []
      : sql.includes("to_regclass")
        ? [{ live: true }]
        : sql.startsWith("SELECT slug")
          ? [{ slug: "SHOP" }]
          : [{ id, items: ["x/b", "y/b"], slug: "SHOP" }],
  }),
};
const st = {
  isOpen: async () => true,
  page: async () => ({ products: [{ product_id: "y", branch_id: "b" }] }),
  urlOf: () => "https://www.agrolinkthai.com/store.html",
};
const deps = {
  "../lib/liveShow": L,
  "../lib/store": st,
  "../lib/marketSession": {
    read: (fn) => wrap((req) => fn(db, id, {}, req)),
    write: () => () => {},
    needOwner: (req) => {
      if (req.query.staff) fail(403, "owner");
    },
  },
  "../lib/logisticsCommon": { wrap, fail, UUID_RE: /^[a-f0-9-]{36}$/ },
  "../db/pool": { withServiceRole: (fn) => fn(db) },
  "qrcode-generator": require("qrcode-generator"),
};
const mod = {};
vm.runInNewContext(fs.readFileSync("backend/src/routes/liveShow.js", "utf8"), {
  module: mod,
  require: (k) => deps[k],
  URL,
});
mod.exports.viewer(r);
mod.exports.seller(r);
app.use(r);
app.use((e, req, res, next) => res.status(e.status || 500).send(e.message));
const server = app.listen(0, "127.0.0.1", async () => {
  const get = (p) => fetch("http://127.0.0.1:" + server.address().port + p);
  try {
    assert.equal((await get("/live/shows")).status, 200);
    assert.equal(
      (await (await get("/live/shows/" + id)).json()).goods[0].code,
      "A02",
    );
    assert.equal((await get("/live/shows/bad")).status, 404);
    assert.equal((await get("/store/live?staff=1")).status, 403);
    const x = (await (await get("/store/live")).json()).shows[0];
    assert.ok(x.qr.startsWith("data:image/gif"));
    assert.equal(x.url, "https://www.agrolinkthai.com/live.html?id=" + id);
    console.log("HTTP PASS");
  } finally {
    server.close();
  }
});
