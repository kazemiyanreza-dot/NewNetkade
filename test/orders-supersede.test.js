const test = require("node:test");
const assert = require("node:assert");
const { isSupersedeCandidate, SUPERSEDE_WINDOW_HOURS, normalizePhone, parseDbDate } = require("../src/orders/supersede");

const formId = 24, phone = "09120000000";
const now = new Date("2027-01-01T12:00:00Z");

test("window is 48 hours", () => assert.strictEqual(SUPERSEDE_WINDOW_HOURS, 48));

test("same form + phone + unpaid within 48h is a candidate", () => {
  const row = { external_form_id: 24, customer_phone: "09120000000", status: "unpaid_followup", payment_status: "unpaid", created_at: "2027-01-01T06:00:00Z" };
  assert.strictEqual(isSupersedeCandidate(row, { formId, phone, now }), true);
});

test("different phone, different form, older than 48h, or already paid are not candidates", () => {
  const base = { external_form_id: 24, customer_phone: "09120000000", status: "unpaid_followup", payment_status: "unpaid", created_at: "2027-01-01T06:00:00Z" };
  assert.strictEqual(isSupersedeCandidate({ ...base, customer_phone: "09129999999" }, { formId, phone, now }), false);
  assert.strictEqual(isSupersedeCandidate({ ...base, external_form_id: 9 }, { formId, phone, now }), false);
  assert.strictEqual(isSupersedeCandidate({ ...base, created_at: "2026-12-29T06:00:00Z" }, { formId, phone, now }), false);
  assert.strictEqual(isSupersedeCandidate({ ...base, payment_status: "paid" }, { formId, phone, now }), false);
  assert.strictEqual(isSupersedeCandidate({ ...base, status: "new" }, { formId, phone, now }), false);
});

test("a future-dated row (clock skew) is not a candidate", () => {
  const row = { external_form_id: 24, customer_phone: "09120000000", status: "unpaid_followup", payment_status: "unpaid", created_at: "2027-01-01T13:00:00Z" };
  assert.strictEqual(isSupersedeCandidate(row, { formId, phone, now }), false);
});

test("normalizePhone converts +98/0098 and strips separators", () => {
  assert.strictEqual(normalizePhone("+98 912 000 0000"), "09120000000");
  assert.strictEqual(normalizePhone("0098-912-000-0000"), "09120000000");
  assert.strictEqual(normalizePhone("0912-000-0000"), "09120000000");
  assert.strictEqual(normalizePhone("989120000000"), "09120000000");
  assert.strictEqual(normalizePhone("۰۹۱۲۰۰۰۰۰۰۰"), "09120000000");
  assert.strictEqual(normalizePhone("123"), "");
  assert.strictEqual(normalizePhone(""), "");
});

test("parseDbDate treats a bare DB datetime as Tehran wall-clock (not the process timezone)", () => {
  // "2027-01-01 08:00:00" Tehran == "2027-01-01T04:30:00Z"
  assert.strictEqual(parseDbDate("2027-01-01 08:00:00").toISOString(), "2027-01-01T04:30:00.000Z");
  // explicit designators are respected
  assert.strictEqual(parseDbDate("2027-01-01T08:00:00Z").toISOString(), "2027-01-01T08:00:00.000Z");
});

test("a freshly-created Tehran-timestamped unpaid order is superseded regardless of host TZ", () => {
  // now = 09:30 Tehran; row created 08:00 Tehran (1.5h earlier) => candidate.
  const now = new Date("2027-01-01T06:00:00Z");
  const row = { external_form_id: 24, customer_phone: "09120000000", status: "unpaid_followup", payment_status: "unpaid", created_at: "2027-01-01 08:00:00" };
  assert.strictEqual(isSupersedeCandidate(row, { formId, phone, now }), true);
});
