const test = require("node:test");
const assert = require("node:assert");
const { ALLOWED_SCOPES, normalizeMime, parseAttachmentPayload, MAX_FILES } = require("../src/attachments");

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
