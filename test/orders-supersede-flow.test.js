const test = require("node:test");
const assert = require("node:assert");
const { supersedeStaleUnpaid } = require("../src/orders/service");

/** Minimal fake MySQL connection capturing every statement. */
function fakeConn(rows) {
  const calls = [];
  return {
    calls,
    async execute(sql, params) {
      calls.push({ sql, params });
      if (/FROM service_orders\s+WHERE external_form_id/.test(sql)) return [rows, []];
      return [{ affectedRows: 1 }, []];
    }
  };
}

const formId = 24;
function isoShift(hours) {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString().slice(0, 19).replace("T", " ");
}

test("only the same-form, same-phone, unpaid, in-window row is superseded", async () => {
  const rows = [
    { id: 10, external_form_id: 24, customer_phone: "09120000000", status: "unpaid_followup", payment_status: "unpaid", created_at: isoShift(2) },
    { id: 11, external_form_id: 24, customer_phone: "09129999999", status: "unpaid_followup", payment_status: "unpaid", created_at: isoShift(2) },
    { id: 12, external_form_id: 24, customer_phone: "09120000000", status: "unpaid_followup", payment_status: "unpaid", created_at: isoShift(72) },
    { id: 13, external_form_id: 24, customer_phone: "09120000000", status: "new", payment_status: "paid", created_at: isoShift(2) }
  ];
  const conn = fakeConn(rows);
  const n = await supersedeStaleUnpaid(conn, { formId, phone: "09120000000", paidOrderId: 99 });
  assert.strictEqual(n, 1);
  const update = conn.calls.find((c) => /UPDATE service_orders SET status = 'cancelled'/.test(c.sql));
  assert.ok(update, "an UPDATE should have run");
  assert.deepStrictEqual(update.params, [10]);
  const hist = conn.calls.find((c) => /INSERT INTO order_history/.test(c.sql));
  assert.ok(hist, "a history row should have run");
  assert.strictEqual(hist.params[0], 10);
  assert.strictEqual(hist.params[2], "superseded");
});

test("no phone and no rows means nothing happens", async () => {
  const conn = fakeConn([]);
  assert.strictEqual(await supersedeStaleUnpaid(conn, { formId, phone: "", paidOrderId: 1 }), 0);
  assert.strictEqual(conn.calls.length, 0);
  const conn2 = fakeConn([]);
  assert.strictEqual(await supersedeStaleUnpaid(conn2, { formId, phone: "09120000000", paidOrderId: 1 }), 0);
  assert.strictEqual(conn2.calls.length, 1); // only the SELECT
});
