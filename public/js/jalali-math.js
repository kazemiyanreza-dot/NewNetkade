/**
 * Pure Jalali (Shamsi) calendar math — shared by the browser app and node:test.
 *
 * Algorithm is the well-known jalaali-js implementation. In the browser this file
 * is loaded before app.js and also publishes the individual helpers as globals
 * (jalCal, j2d, d2j, jG2d, jD2g, jDiv, jMod, jPad) so existing code keeps working.
 * Under node it exports the API for unit tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof root === "object") {
    root.JalaliMath = api;
    root.jDiv = api.jDiv;
    root.jMod = api.jMod;
    root.jPad = api.jPad;
    root.jalCal = api.jalCal;
    root.jG2d = api.jG2d;
    root.jD2g = api.jD2g;
    root.j2d = api.j2d;
    root.d2j = api.d2j;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const jDiv = (a, b) => ~~(a / b);
  const jMod = (a, b) => a - ~~(a / b) * b;
  const jPad = (n) => String(n).padStart(2, "0");

  function jalCal(jy, withoutLeap) {
    const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
    const bl = breaks.length;
    const gy = jy + 621;
    let leapJ = -14, jp = breaks[0], jm, jump = 0, leap, leapG, march, n, i;
    if (jy < jp || jy >= breaks[bl - 1]) return null;
    for (i = 1; i < bl; i += 1) {
      jm = breaks[i]; jump = jm - jp;
      if (jy < jm) break;
      leapJ = leapJ + jDiv(jump, 33) * 8 + jDiv(jMod(jump, 33), 4);
      jp = jm;
    }
    n = jy - jp;
    leapJ = leapJ + jDiv(n, 33) * 8 + jDiv(jMod(n, 33) + 3, 4);
    if (jMod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
    leapG = jDiv(gy, 4) - jDiv((jDiv(gy, 100) + 1) * 3, 4) - 150;
    march = 20 + leapJ - leapG;
    if (!withoutLeap) {
      if (jump - n < 6) n = n - jump + jDiv(jump + 4, 33) * 33;
      leap = jMod(jMod(n + 1, 33) - 1, 4);
      if (leap === -1) leap = 4;
    }
    return { leap, gy, march };
  }

  function jG2d(gy, gm, gd) {
    let d = jDiv((gy + jDiv(gm - 8, 6) + 100100) * 1461, 4) + jDiv(153 * jMod(gm + 9, 12) + 2, 5) + gd - 34840408;
    d = d - jDiv(jDiv(gy + 100100 + jDiv(gm - 8, 6), 100) * 3, 4) + 752;
    return d;
  }

  function jD2g(jdn) {
    let j = 4 * jdn + 139361631;
    j = j + jDiv(jDiv(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
    const i = jDiv(jMod(j, 1461), 4) * 5 + 308;
    const gd = jDiv(jMod(i, 153), 5) + 1;
    const gm = jMod(jDiv(i, 153), 12) + 1;
    const gy = jDiv(j, 1461) - 100100 + jDiv(8 - gm, 6);
    return { gy, gm, gd };
  }

  function j2d(jy, jm, jd) {
    const r = jalCal(jy, true);
    if (!r) return NaN;
    return jG2d(r.gy, 3, r.march) + (jm - 1) * 31 - jDiv(jm, 7) * (jm - 7) + jd - 1;
  }

  function d2j(jdn) {
    const gy = jD2g(jdn).gy;
    let jy = gy - 621;
    const r = jalCal(jy, false);
    const jdn1f = jG2d(gy, 3, r.march);
    let jd, jm, k = jdn - jdn1f;
    if (k >= 0) {
      if (k <= 185) { jm = 1 + jDiv(k, 31); jd = jMod(k, 31) + 1; return { jy, jm, jd }; }
      k -= 186;
    } else {
      jy -= 1; k += 179;
      if (r.leap === 1) k += 1;
    }
    jm = 7 + jDiv(k, 30);
    jd = jMod(k, 30) + 1;
    return { jy, jm, jd };
  }

  /** Length of a Jalali month (1-6 => 31, 7-11 => 30, Esfand => 30 in a leap year else 29). */
  function monthLength(jy, jm) {
    if (jm <= 6) return 31;
    if (jm <= 11) return 30;
    const r = jalCal(jy, false);
    return r && r.leap === 0 ? 30 : 29;
  }

  /** Calendar grid for a Jalali month: { days, startWeekday } where startWeekday is 0=Saturday .. 6=Friday. */
  function grid(jy, jm) {
    return { days: monthLength(jy, jm), startWeekday: jMod(j2d(jy, jm, 1) + 2, 7) };
  }

  return { jDiv, jMod, jPad, jalCal, jG2d, jD2g, j2d, d2j, monthLength, grid };
});
