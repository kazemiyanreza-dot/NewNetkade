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
  const created = new Date(row.created_at);
  if (Number.isNaN(created.getTime())) return false;
  const ageMs = now.getTime() - created.getTime();
  if (ageMs < 0) return false;
  return ageMs <= SUPERSEDE_WINDOW_HOURS * 3600 * 1000;
}

module.exports = { SUPERSEDE_WINDOW_HOURS, normalizePhone, toLatinDigits, isSupersedeCandidate };
