const test = require("node:test");
const assert = require("node:assert");
const { assertAccess } = require("../src/routes/attachments");

const finance = { id: 5, isAdmin: false, permissions: ["finance.view"] };
const nobody = { id: 6, isAdmin: false, permissions: [] };
const admin = { id: 7, isAdmin: true, permissions: [] };

test("finance user can access payment attachments", async () => {
  await assert.doesNotReject(assertAccess({}, finance, "payment", 1));
});

test("admin can access payment attachments", async () => {
  await assert.doesNotReject(assertAccess({}, admin, "payment", 1));
});

test("user without finance permission is forbidden for payment attachments", async () => {
  await assert.rejects(assertAccess({}, nobody, "payment", 1), /دسترسی/);
});
