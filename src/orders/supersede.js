/**
 * Pure logic for superseding a stale, unpaid order when a matching paid order
 * arrives from the same WordPress form and the same customer phone.
 *
 * Kept dependency-free (only local digit normalisation) so it can be unit tested
 * with node:test and reused by the orders service.
 */

/** A stale unpaid order is only superseded if it was created within this window. */
const SUPERSEDE_WINDOW_HOURS = 48;

const FA = "۰۱۲۳۴۵۶۷۸۹";
const AR = "٠١٢٣٤٥٦٧٨٩";

/** Parse a DB datetime on the same basis as `now`: bare "YYYY-MM-DD HH:MM:SS" values are
 *  Tehran wall-clock (the pool forces session tz +03:30), anything with an explicit
 *  timezone designator is parsed as-is. Avoids the process-timezone trap. */
function parseDbDate(value) {
  if (value instanceof Date) return value;
  const s = String(value == null ? "" : value).trim();
  if (!s) return new Date(NaN);
  if (/[zZ]$/.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) return new Date(s);
  return new Date(`${s.replace(" ", "T")}+03:30`);
}

function toLatinDigits(value) {
  return String(value == null ? "" : value)
    .replace(/[۰-۹]/g, (d) => String(FA.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)));
}

/** Normalise an Iranian mobile to "09xxxxxxxxx", or "" when it is not a valid mobile. */
function normalizePhone(raw) {
  let phone = toLatinDigits(String(raw == null ? "" : raw)).replace(/[\s\-().]/g, "");
  if (phone.startsWith("+98")) phone = `0${phone.slice(3)}`;
  else if (phone.startsWith("0098")) phone = `0${phone.slice(4)}`;
  else if (/^989\d{9}$/.test(phone)) phone = `0${phone.slice(2)}`;
  return /^09\d{9}$/.test(phone) ? phone : "";
}

/**
 * Is `row` a stale unpaid order superseded by a just-recorded paid order?
 * @param {{external_form_id:any, customer_phone:any, status:string, payment_status:string, created_at:any}} row
 * @param {{formId:any, phone:any, now?:Date}} ctx
 */
function isSupersedeCandidate(row, { formId, phone, now = new Date() }) {
  if (!row) return false;
  if (Number(row.external_form_id) !== Number(formId)) return false;
  if (row.status !== "unpaid_followup" || row.payment_status !== "unpaid") return false;
  const a = normalizePhone(row.customer_phone);
  const b = normalizePhone(phone);
  if (!a || !b || a !== b) return false;
  const created = parseDbDate(row.created_at);
  if (Number.isNaN(created.getTime())) return false;
  const ageMs = now.getTime() - created.getTime();
  if (ageMs < 0) return false;
  return ageMs <= SUPERSEDE_WINDOW_HOURS * 3600 * 1000;
}

module.exports = { SUPERSEDE_WINDOW_HOURS, normalizePhone, toLatinDigits, parseDbDate, isSupersedeCandidate };
