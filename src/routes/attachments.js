/**
 * Attachment access: list / download / delete for the generic in-DB `attachments` table.
 * Scopes: order, order_finance, contractor_invoice, payment.
 */
const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, notFound, forbidden, positiveInt, clean } = require("../helpers");
const { authRequired, can, canAny } = require("../access");
const { getAttachment, deleteAttachment, listAttachments } = require("../attachments");

const router = express.Router();

async function assertAccess(db, user, scope, refId) {
  if (!user) throw forbidden();
  if (user.isAdmin) return;
  if (scope === "order" || scope === "order_finance") {
    if (canAny(user, ["orders.view", "orders.manage", "orders.finance", "orders.admin"])) return;
  }
  if (scope === "contractor_invoice") {
    if (canAny(user, ["contractors.view", "contractors.manage"])) return;
    if (can(user, "contractor.portal")) {
      const [rows] = await db.execute(
        `SELECT 1 FROM contractors c JOIN contractor_invoices ci ON ci.contractor_id = c.id
          WHERE c.user_id = ? AND ci.id = ? LIMIT 1`,
        [user.id, Number(refId)]
      );
      if (rows.length) return;
    }
  }
  if (scope === "payment") {
    if (canAny(user, ["finance.view", "finance.manage"])) return;
  }
  throw forbidden("به این پیوست دسترسی ندارید.");
}

router.get("/api/attachments", authRequired, asyncRoute(async (req, res) => {
  const scope = clean(req.query.scope, 40);
  const refId = positiveInt(req.query.refId, "مرجع پیوست");
  const db = getPool();
  await assertAccess(db, req.user, scope, refId);
  res.json(await listAttachments(db, scope, refId));
}));

router.get("/api/attachments/:id(\\d+)", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پیوست");
  const db = getPool();
  const row = await getAttachment(db, id);
  if (!row) throw notFound("پیوست پیدا نشد.");
  await assertAccess(db, req.user, row.scope, row.ref_id);
  res.setHeader("Content-Type", row.mime || "application/octet-stream");
  res.setHeader("Content-Length", String(row.content ? row.content.length : 0));
  res.setHeader("Cache-Control", "private, max-age=300");
  const safe = clean(row.filename || `attachment-${row.id}`, 120).replace(/["\\]/g, "");
  res.setHeader("Content-Disposition", `inline; filename="${safe}"`);
  res.send(row.content);
}));

router.delete("/api/attachments/:id(\\d+)", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پیوست");
  const db = getPool();
  const row = await getAttachment(db, id);
  if (!row) throw notFound("پیوست پیدا نشد.");
  await assertAccess(db, req.user, row.scope, row.ref_id);
  const canDelete = user_is_privileged(req.user, row.scope);
  if (!canDelete) throw forbidden("حذف این پیوست مجاز نیست.");
  await deleteAttachment(db, id);
  res.json({ ok: true });
}));

function user_is_privileged(user, scope) {
  if (user.isAdmin) return true;
  if (scope === "order" || scope === "order_finance") return canAny(user, ["orders.finance", "orders.admin", "orders.manage"]);
  if (scope === "contractor_invoice") return canAny(user, ["contractors.manage"]);
  if (scope === "payment") return canAny(user, ["finance.manage"]);
  return false;
}

module.exports = router;
module.exports.assertAccess = assertAccess;
