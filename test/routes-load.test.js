const test = require("node:test");
const assert = require("node:assert");

const ROUTE_MODULES = [
  "../src/routes/attachments",
  "../src/routes/payments",
  "../src/routes/contractors",
  "../src/routes/projects",
  "../src/routes/orders"
];

for (const mod of ROUTE_MODULES) {
  test(`route module loads: ${mod}`, () => {
    const r = require(mod);
    assert.strictEqual(typeof r, "function", `${mod} should export an express router function`);
  });
}

test("payments route exports a function after attachment import", () => {
  const r = require("../src/routes/payments");
  assert.strictEqual(typeof r, "function");
});
