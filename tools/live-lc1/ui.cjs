const { JSDOM } = require("jsdom"),
  fs = require("fs"),
  a = require("node:assert/strict");
const w = new JSDOM(fs.readFileSync("frontend/live.html", "utf8"), {
  url: "https://www.agrolinkthai.com/live.html?id=test",
  runScripts: "outside-only",
}).window;
const goods = [
  {
    code: "A01",
    name: "กุ้งขาว",
    available: 9,
    min_qty: 3,
    unit: "กก.",
    price: 150,
    branch_id: "12345678",
    product_id: "abc",
  },
];
const show = {
  title: "<img>",
  started: true,
  shop: "ตลาด",
  slug: "TESTABCD",
  url: "https://www.youtube.com/watch?v=abcdef12345",
  starts: new Date(),
  ends: new Date(Date.now() + 60000),
};
w.fetch = async () => ({ ok: true, json: async () => ({ show, goods }) });
const tick = () => new Promise((r) => setTimeout(r, 10));
(async () => {
  w.eval(fs.readFileSync("frontend/js/live.js", "utf8"));
  await tick();
  const d = w.document;
  a.ok(
    d.querySelector("article a").href.endsWith("s=TESTABCD&p=abc%2F12345678"),
  );
  a.equal(d.querySelector("img"), null);
  goods[0].available = 0;
  d.querySelector("button").click();
  await tick();
  a.equal(d.querySelector("article a"), null);
  goods[0].available = 10;
  w.eval(fs.readFileSync("frontend/inputsupplier/js/live-seller.js", "utf8"));
  let sent;
  w.liveSeller(d.body, async (m, path, b) => {
    if (m === "POST") sent = b;
    return { shows: [], goods };
  });
  d.querySelector("details").open = true;
  await tick();
  let f = d.querySelector("form");
  a.ok(f);
  [show.shop, show.url, "2027-01-02T08:00", "2027-01-02T09:00"].forEach(
    (v, i) => (f.elements[i].value = v),
  );
  f.elements[4].checked = true;
  await f.onsubmit({ preventDefault() {} });
  a.equal(sent.items[0], "abc/12345678");
  a.equal(sent.starts, "2027-01-02T08:00+07:00");
  w.close();
  console.log("UI PASS");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
