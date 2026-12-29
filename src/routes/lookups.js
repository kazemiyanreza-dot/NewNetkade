const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, optionalInt } = require("../helpers");
const { authRequired, canAny, customerScope, projectScope } = require("../access");

const router = express.Router();

router.get("/api/lookups/customers", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const global = canAny(req.user, [
    "customers.view_all", "customers.manage", "projects.manage", "finance.manage", "finance.view",
    "tasks.manage", "tasks.view_all", "reports.view", "users.manage"
  ]);
  let rows;
  if (global) {
    [rows] = await pool.query(
      "SELECT id, full_name, customer_type, company_name, representative_name, phone FROM customers WHERE is_active = 1 AND source <> 'site' ORDER BY full_name"
    );
  } else {
    const scope = customerScope(req.user, "c");
    [rows] = await pool.query(
      `SELECT c.id, c.full_name, c.customer_type, c.company_name, c.representative_name, c.phone
       FROM customers c WHERE c.is_active = 1 AND c.source <> 'site'${scope.sql} ORDER BY c.full_name`,
      scope.params
    );
  }
  res.json(rows);
}));

router.get("/api/lookups/projects", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const customerId = optionalInt(req.query.customerId, "مشتری");
  const global = canAny(req.user, [
    "projects.view_all", "projects.manage", "finance.manage", "finance.view", "tasks.manage", "tasks.view_all",
    "customers.manage", "customers.view_all", "reports.view", "users.manage", "inventory.manage", "inventory.view"
  ]);
  const where = ["1=1"];
  const params = [];
  if (customerId) {
    where.push("EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.customer_id = ?)");
    params.push(customerId);
  }
  let scopeSql = ""; let scopeParams = [];
  if (!global) { const s = projectScope(req.user, "p"); scopeSql = s.sql; scopeParams = s.params; }
  const [rows] = await pool.query(
    `SELECT p.id, p.code, p.title, p.status, p.archived_at FROM projects p
     WHERE ${where.join(" AND ")}${scopeSql} ORDER BY p.id DESC LIMIT 500`,
    [...params, ...scopeParams]
  );
  res.json(rows);
}));

router.get("/api/lookups/persons", authRequired, asyncRoute(async (req, res) => {
  const role = ["marketer", "supplier", "contractor"].includes(req.query.role) ? req.query.role : null;
  if (!canAny(req.user, ["persons.manage", "finance.manage", "finance.view", "customers.manage", "inventory.manage"])) {
    return res.status(403).json({ error: "شما مجوز انجام این عملیات را ندارید." });
  }
  const where = ["is_active = 1"];
  if (role) where.push(`is_${role} = 1`);
  const [rows] = await getPool().query(
    `SELECT id, full_name, person_type, is_marketer, is_supplier, is_contractor, phone FROM persons WHERE ${where.join(" AND ")} ORDER BY full_name`
  );
  res.json(rows);
}));

router.get("/api/lookups/users", authRequired, asyncRoute(async (req, res) => {
  const [rows] = await getPool().query(
    "SELECT id, username, full_name, role FROM users WHERE is_active = 1 ORDER BY full_name, id"
  );
  res.json(rows);
}));

router.get("/api/lookups/products", authRequired, asyncRoute(async (req, res) => {
  if (!canAny(req.user, ["inventory.view", "inventory.manage", "finance.manage", "finance.view"])) {
    return res.status(403).json({ error: "شما مجوز انجام این عملیات را ندارید." });
  }
  const [rows] = await getPool().query(
    `SELECT p.id, p.name, p.sku, p.product_type, COALESCE(u.title, p.unit) AS unit_title, p.sale_price, p.purchase_price,
       COALESCE((SELECT SUM(CASE sm.movement_type WHEN 'in' THEN sm.quantity WHEN 'out' THEN -sm.quantity WHEN 'adjustment' THEN sm.quantity ELSE 0 END)
         FROM stock_movements sm WHERE sm.product_id = p.id), 0) AS stock
     FROM products p LEFT JOIN units u ON u.id = p.unit_id WHERE p.is_active = 1 ORDER BY p.product_type, p.name`
  );
  res.json(rows.map((p) => ({ ...p, sale_price: Number(p.sale_price || 0), purchase_price: Number(p.purchase_price || 0), stock: Number(p.stock || 0) })));
}));

router.get("/api/lookups/invoices", authRequired, asyncRoute(async (req, res) => {
  if (!canAny(req.user, ["finance.view", "finance.manage"])) return res.status(403).json({ error: "شما مجوز انجام این عملیات را ندارید." });
  const customerId = optionalInt(req.query.customerId, "مشتری");
  const where = ["i.doc_type = 'sales'", "i.status = 'issued'"];
  const params = [];
  if (customerId) { where.push("i.customer_id = ?"); params.push(customerId); }
  const [rows] = await getPool().query(
    `SELECT i.id, i.number, i.customer_id, i.project_id, i.total, i.invoice_date,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.invoice_id = i.id AND pay.direction = 'in'
         AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS paid_total
     FROM invoices i WHERE ${where.join(" AND ")} ORDER BY i.invoice_date DESC, i.id DESC LIMIT 300`,
    params
  );
  res.json(rows.map((r) => ({
    ...r, total: Number(r.total || 0), paid_total: Number(r.paid_total || 0),
    remaining: Math.max(0, Math.round((Number(r.total || 0) - Number(r.paid_total || 0)) * 100) / 100)
  })));
}));

module.exports = router;
