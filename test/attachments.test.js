const test = require("node:test");
const assert = require("node:assert");
const { ALLOWED_SCOPES, normalizeMime, parseAttachmentPayload, saveAttachments, MAX_FILES } = require("../src/attachments");

test("payment is an allowed attachment scope", () => {
  assert.ok(ALLOWED_SCOPES.includes("payment"));
});

test("normalizeMime maps jpg alias and rejects text", () => {
  assert.strictEqual(normalizeMime("image/jpg", "a.jpg"), "image/jpeg");
  assert.strictEqual(normalizeMime("text/plain", "a.txt"), null);
});

test("parseAttachmentPayload reads attachments and caps at MAX_FILES", () => {
  const files = Array.from({ length: MAX_FILES + 2 }, (_, i) => ({ name: `f${i}.png`, mime: "image/png", data: "x" }));
  assert.strictEqual(parseAttachmentPayload({ attachments: files }).length, MAX_FILES);
  assert.deepStrictEqual(parseAttachmentPayload({}), []);
});

test("saveAttachments ignores entries without data (no DB touch)", async () => {
  // A file entry lacking `data` must be filtered out; with nothing left, the
  // function returns [] before it ever touches the connection.
  const out = await saveAttachments(null, { scope: "contractor_invoice", refId: 1, files: [{ name: "x" }, null] });
  assert.deepStrictEqual(out, []);
});

test("saveAttachments rejects a scope that is not allowed", async () => {
  await assert.rejects(saveAttachments(null, { scope: "bogus", refId: 1, files: [{ data: "x" }] }), /نوع پیوست/);
});
