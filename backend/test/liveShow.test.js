const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../src/lib/liveShow");
const p = { product_id: "p", branch_id: "b", min_qty: 2, available: 3 };
const t = Date.now();
const b = {
  title: "สดจากมหาชัย",
  starts: new Date(t).toISOString(),
  ends: new Date(t + 60000).toISOString(),
  url: "https://youtu.be/abcdef12345?si=123",
  items: ["p/b"],
};
test("canonical watch links", () => {
  assert.equal(
    L.validate(b, [p], t)[2],
    "https://www.youtube.com/watch?v=abcdef12345",
  );
  assert.equal(
    L.validate(
      { ...b, url: "https://www.facebook.com/shop/videos/1234/?ref=abc" },
      [p],
      t,
    )[2],
    "https://www.facebook.com/shop/videos/1234/",
  );
});
test("reject untrusted links, duplicate or unavailable goods and invalid windows", () => {
  for (const x of [
    { items: [] },
    { items: ["p/b", "p/b"] },
    { items: ["p/z"] },
    { ends: b.starts },
    { url: "https://facebook.com.example.com/shop/videos/1" },
    { url: "https://youtube.com/redirect?v=abcdef12345" },
    { url: "javascript:alert(1)" },
    { starts: "invalid" },
    { ends: new Date(t + 86400000).toISOString() },
  ])
    assert.throws(() => L.validate({ ...b, ...x }, [p], t));
  assert.throws(() => L.validate(b, [{ ...p, available: 1 }], t));
});
