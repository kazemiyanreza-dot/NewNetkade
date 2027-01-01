const test = require("node:test");
const assert = require("node:assert");
const JalaliMath = require("../public/js/jalali-math");

test("Esfand length is 30 in a leap year and 29 in a common year", () => {
  assert.strictEqual(JalaliMath.monthLength(1403, 12), 30); // 1403 leap
  assert.strictEqual(JalaliMath.monthLength(1404, 12), 29); // 1404 common
});

test("first six months have 31 days and months 7-11 have 30", () => {
  for (let m = 1; m <= 6; m++) assert.strictEqual(JalaliMath.monthLength(1405, m), 31);
  for (let m = 7; m <= 11; m++) assert.strictEqual(JalaliMath.monthLength(1405, m), 30);
});

test("grid startWeekday is within 0..6 and days matches monthLength", () => {
  for (let m = 1; m <= 12; m++) {
    const g = JalaliMath.grid(1405, m);
    assert.ok(g.startWeekday >= 0 && g.startWeekday <= 6, `month ${m}`);
    assert.strictEqual(g.days, JalaliMath.monthLength(1405, m), `month ${m}`);
  }
});

test("startWeekday of Dey 1405 is Tuesday (3, Saturday-based)", () => {
  // 1405/10/11 is a Friday (2027-01-01). 11th day from a Tuesday start => Friday.
  const g = JalaliMath.grid(1405, 10);
  assert.strictEqual(g.startWeekday, 3);
  assert.strictEqual((g.startWeekday + 10) % 7, 6);
});

test("round-trips a known Jalali date through jdn", () => {
  const jdn = JalaliMath.j2d(1405, 10, 11);
  assert.deepStrictEqual(JalaliMath.d2j(jdn), { jy: 1405, jm: 10, jd: 11 });
  assert.deepStrictEqual(JalaliMath.jD2g(jdn), { gy: 2027, gm: 1, gd: 1 });
});
