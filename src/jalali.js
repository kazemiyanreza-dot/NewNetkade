/**
 * Jalali (Shamsi / Persian) calendar helpers.
 * Database always stores Gregorian ISO dates (YYYY-MM-DD); these helpers are
 * used for reports (Jalali month buckets) and Excel exports (Jalali labels).
 * Algorithm is the well-known jalaali-js implementation.
 */
const div = (a, b) => ~~(a / b);
const mod = (a, b) => a - ~~(a / b) * b;

const J_MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];

function jalCal(jy, withoutLeap) {
  const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
  const bl = breaks.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = breaks[0];
  let jm, jump = 0, leap, leapG, march, n, i;
  if (jy < jp || jy >= breaks[bl - 1]) throw new Error("سال شمسی نامعتبر است.");
  for (i = 1; i < bl; i += 1) {
    jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  march = 20 + leapJ - leapG;
  if (!withoutLeap) {
    if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
    leap = mod(mod(n + 1, 33) - 1, 4);
    if (leap === -1) leap = 4;
  }
  return { leap, gy, march };
}

function g2d(gy, gm, gd) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy, jm, jd) {
  const r = jalCal(jy, true);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn) {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy, false);
  const jdn1f = g2d(gy, 3, r.march);
  let jd, jm;
  let k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) {
      jm = 1 + div(k, 31);
      jd = mod(k, 31) + 1;
      return { jy, jm, jd };
    }
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  jm = 7 + div(k, 30);
  jd = mod(k, 30) + 1;
  return { jy, jm, jd };
}

const isLeapJalali = (jy) => jalCal(jy, false).leap === 0;
const jalaliMonthLength = (jy, jm) => (jm <= 6 ? 31 : jm <= 11 ? 30 : isLeapJalali(jy) ? 30 : 29);
const pad2 = (n) => String(n).padStart(2, "0");

function isoToJalali(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return null;
  const gy = Number(m[1]), gm = Number(m[2]), gd = Number(m[3]);
  if (!gm || !gd) return null;
  return d2j(g2d(gy, gm, gd));
}

function jalaliToIso(jy, jm, jd) {
  const g = d2g(j2d(jy, jm, jd));
  return `${g.gy}-${pad2(g.gm)}-${pad2(g.gd)}`;
}

/** Convert ASCII digits to Persian digits (for display labels in reports / Excel) */
function faDigits(value) {
  return String(value ?? "").replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

/** Convert Persian / Arabic digits to Latin digits (for parsing user input and site payloads) */
function toLatinDigits(value) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/** ISO date -> "۱۴۰۵/۱۰/۰۴" (Jalali with Persian digits) */
function jalaliLabel(iso) {
  const j = isoToJalali(iso);
  if (!j) return "";
  return faDigits(`${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`);
}

/** ISO datetime -> "۱۴۰۵/۱۰/۰۴ ۱۴:۳۰" */
function jalaliDateTimeLabel(v) {
  if (!v) return "";
  const d = jalaliLabel(v);
  const t = /(\d{2}:\d{2})/.exec(String(v));
  return t ? `${d} ${faDigits(t[1])}` : d;
}

/** Last n Jalali months (oldest first) covering the current Tehran Jalali month. */
function lastJalaliMonths(n, todayIso) {
  const base = isoToJalali(todayIso || new Date().toISOString().slice(0, 10));
  if (!base) return [];
  let jy = base.jy, jm = base.jm;
  const list = [];
  for (let i = 0; i < n; i += 1) {
    const from = jalaliToIso(jy, jm, 1);
    const to = jalaliToIso(jy, jm, jalaliMonthLength(jy, jm));
    list.unshift({ jy, jm, key: `${jy}-${pad2(jm)}`, label: faDigits(`${J_MONTHS[jm - 1]} ${jy}`), from, to });
    jm -= 1;
    if (jm < 1) { jm = 12; jy -= 1; }
  }
  return list;
}

function jalaliMonthLabel(ym) {
  if (!ym) return "";
  const [y, m] = String(ym).split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return String(ym);
  return faDigits(`${J_MONTHS[m - 1]} ${y}`);
}

module.exports = {
  J_MONTHS, isLeapJalali, jalaliMonthLength, isoToJalali, jalaliToIso, faDigits, toLatinDigits,
  jalaliLabel, jalaliDateTimeLabel, lastJalaliMonths, jalaliMonthLabel
};
