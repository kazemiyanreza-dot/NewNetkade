const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, parseDate, tehranToday, monthRange } = require("../helpers");
const { lastJalaliMonths } = require("../jalali");
const {
  authRequired, requirePerm, can, customerScope, projectScope,
  canViewFinance, canViewInventory, canViewReports, canViewAllTasks
} = require("../access");
const { computeDashboard } = require("../dashboard");

const router = express.Router();
const VALID_PAYMENT_IN = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

router.get("/api/dashboard", authRequired, asyncRoute(async (req, res) => {
  res.json(await computeDashboard(req.user));
}));

router.get("/api/reports/summary", authRequired, requirePerm("reports.view"), asyncRoute(async (req, res) => {
  const pool = getPool();
  const from = req.query.from ? parseDate(req.query.from, { label: "از تاریخ" }) : null;
  const to = req.query.to ? parseDate(req.query.to, { label: "تا تاریخ" }) : null;
  if (from && to && from > to) throw new (require("../helpers").HttpError)(400, "تاریخ شروع نباید بعد از تاریخ پایان باشد.");

  const invWhere = ["doc_type = 'sales'", "status = 'issued'"]; const invParams = [];
  const payWhere = [VALID_PAYMENT_IN]; const payParams = [];
  if (from) { invWhere.push("invoice_date >= ?"); invParams.push(from); }
  if (to) { invWhere.push("invoice_date <= ?"); invParams.push(to); }
  if (from) { payWhere.push("payment_date >= ?"); payParams.push(from); }
  if (to) { payWhere.push("payment_date <= ?"); payParams.push(to); }
  const [[inv]] = await pool.query(`SELECT COALESCE(SUM(total),0) AS invoiced, COUNT(*) AS count FROM invoices WHERE ${invWhere.join(" AND ")}`, invParams);
  const [byDirection] = await pool.query(
    `SELECT direction, COALESCE(SUM(amount),0) AS total, COUNT(*) AS count FROM payments pay WHERE ${payWhere.join(" AND ")} GROUP BY direction`,
    payParams
  );
  const received = Number((byDirection.find((d) => d.direction === "in") || {}).total || 0);
  const paidOut = Number((byDirection.find((d) => d.direction === "out") || {}).total || 0);
  const [byMethod] = await pool.query(
    `SELECT method, direction, COALESCE(SUM(amount),0) AS total, COUNT(*) AS count FROM payments pay
     WHERE ${payWhere.join(" AND ")} GROUP BY method, direction ORDER BY direction, total DESC`,
    payParams
  );
  const [[allTime]] = await pool.query(
    `SELECT
       COALESCE((SELECT SUM(total) FROM invoices WHERE doc_type = 'sales' AND status = 'issued'), 0) AS invoiced,
       COALESCE((SELECT SUM(amount) FROM payments pay WHERE pay.direction = 'in' AND ${VALID_PAYMENT_IN}), 0) AS received`
  );

  // Last 6 Jalali (Shamsi) months with real Jalali month boundaries
  const months = lastJalaliMonths(6, tehranToday());
  const monthly = [];
  for (const m of months) {
    const [[mi]] = await pool.query(
      "SELECT COALESCE(SUM(total),0) AS total FROM invoices WHERE doc_type = 'sales' AND status = 'issued' AND invoice_date BETWEEN ? AND ?",
      [m.from, m.to]
    );
    const [[mp]] = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN pay.direction = 'in' THEN pay.amount ELSE 0 END),0) AS received,
              COALESCE(SUM(CASE WHEN pay.direction = 'out' THEN pay.amount ELSE 0 END),0) AS paid
       FROM payments pay WHERE ${VALID_PAYMENT_IN} AND pay.payment_date BETWEEN ? AND ?`,
      [m.from, m.to]
    );
    monthly.push({
      month: m.key, label: m.label, from: m.from, to: m.to,
      invoiced: Number(mi.total || 0), received: Number(mp.received || 0), paidOut: Number(mp.paid || 0)
    });
  }

  const [projects] = await pool.query(
    `SELECT p.id, p.code, p.title, p.status, p.archived_at, mu.full_name AS manager_name,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.project_id = p.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS revenue,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = p.id AND pay.direction = 'out' AND ${VALID_PAYMENT_IN}), 0) AS out_payments,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = p.id AND pay.direction = 'in' AND ${VALID_PAYMENT_IN}), 0) AS collected,
       COALESCE((SELECT SUM(sm.quantity * sm.unit_cost) FROM stock_movements sm
         JOIN invoices i ON i.id = sm.invoice_id AND i.doc_type = 'sales' AND i.status = 'issued'
         WHERE sm.project_id = p.id AND sm.invoice_id IS NOT NULL AND sm.movement_type = 'out'), 0) AS cogs
     FROM projects p LEFT JOIN users mu ON mu.id = p.manager_id ORDER BY p.id DESC`
  );
  const projectRows = projects.map((p) => {
    const revenue = Number(p.revenue || 0), outPayments = Number(p.out_payments || 0), cogs = Number(p.cogs || 0);
    return { ...p, revenue, out_payments: outPayments, collected: Number(p.collected || 0), cogs, profit: revenue - outPayments - cogs };
  });

  const [customers] = await pool.query(
    `SELECT c.id, c.full_name, c.phone,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoiced,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in' AND ${VALID_PAYMENT_IN}), 0) AS received
     FROM customers c WHERE c.is_active = 1 AND c.source <> 'site' HAVING invoiced <> received ORDER BY (invoiced - received) DESC LIMIT 100`
  );
  const customerRows = customers.map((c) => ({ ...c, invoiced: Number(c.invoiced || 0), received: Number(c.received || 0), balance: Number(c.invoiced || 0) - Number(c.received || 0) }));

  const [inventoryRows] = await pool.query(
    `SELECT p.id, p.name, p.sku, p.product_type, COALESCE(u.title, p.unit) AS unit_title, p.purchase_price, p.sale_price, p.min_stock,
       COALESCE((SELECT SUM(CASE sm.movement_type WHEN 'in' THEN sm.quantity WHEN 'out' THEN -sm.quantity WHEN 'adjustment' THEN sm.quantity ELSE 0 END)
         FROM stock_movements sm WHERE sm.product_id = p.id), 0) AS stock
     FROM products p LEFT JOIN units u ON u.id = p.unit_id WHERE p.is_active = 1 ORDER BY p.name`
  );
  const inventory = inventoryRows.map((p) => ({
    ...p, purchase_price: Number(p.purchase_price || 0), sale_price: Number(p.sale_price || 0),
    min_stock: Number(p.min_stock || 0), stock: Number(p.stock || 0),
    stock_value: Math.max(0, Number(p.stock || 0)) * Number(p.purchase_price || 0),
    low_stock: Number(p.stock || 0) < Number(p.min_stock || 0)
  }));

  res.json({
    from, to,
    financial: {
      invoiced: Number(inv.invoiced || 0), invoiceCount: Number(inv.count || 0),
      received, paidOut,
      netCash: received - paidOut,
      receivablesAllTime: Number(allTime.invoiced || 0) - Number(allTime.received || 0),
      byMethod: byMethod.map((m) => ({ ...m, total: Number(m.total || 0), count: Number(m.count || 0) })),
      monthly
    },
    projects: projectRows,
    customers: customerRows,
    inventory
  });
}));

module.exports = router;
