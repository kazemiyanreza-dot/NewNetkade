const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, parseDate, tehranToday, monthRange } = require("../helpers");
const {
  authRequired, requirePerm, can, customerScope, projectScope,
  canViewFinance, canViewInventory, canViewReports, canViewAllTasks
} = require("../access");

const router = express.Router();
const VALID_PAYMENT_IN = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

router.get("/api/dashboard", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const user = req.user;
  const today = tehranToday();
  const range = monthRange(today);
  const cScope = customerScope(user, "c");
  const pScope = projectScope(user, "p");

  const [[custRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM customers c WHERE c.is_active = 1${cScope.sql}`, cScope.params
  );
  const [[projRow]] = await pool.query(
    `SELECT COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN p.archived_at IS NULL AND p.status <> 'cancelled' THEN 1 ELSE 0 END), 0) AS active,
       COALESCE(SUM(CASE WHEN p.archived_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS archived,
       COALESCE(SUM(CASE WHEN p.status = 'completed' THEN 1 ELSE 0 END), 0) AS completed
     FROM projects p WHERE 1=1${pScope.sql}`, pScope.params
  );

  const globalTasks = canViewAllTasks(user) || canViewReports(user);
  const taskWhere = globalTasks ? "1=1" : "t.assignee_id = ?";
  const taskParams = globalTasks ? [] : [user.id];
  const [[taskRow]] = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN t.status IN ('new','waiting','in_progress','returned') THEN 1 ELSE 0 END), 0) AS open_tasks,
       COALESCE(SUM(CASE WHEN t.status IN ('new','waiting') THEN 1 ELSE 0 END), 0) AS pending_referrals,
       COALESCE(SUM(CASE WHEN t.status = 'in_progress' THEN 1 ELSE 0 END), 0) AS in_progress_tasks,
       COALESCE(SUM(CASE WHEN t.status IN ('new','waiting','in_progress','returned') AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_tasks,
       COALESCE(SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END), 0) AS done_tasks
     FROM tasks t WHERE ${taskWhere}`,
    [today, ...taskParams]
  );
  const [[myTasks]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM tasks WHERE assignee_id = ? AND status IN ('new','waiting','in_progress','returned')`,
    [user.id]
  );
  const [myRecentTasks] = await pool.execute(
    `SELECT t.id, t.title, t.status, t.priority, t.due_date, t.project_id, t.customer_id,
       p.title AS project_title, c.full_name AS customer_name
     FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN customers c ON c.id = t.customer_id
     WHERE t.assignee_id = ? ORDER BY FIELD(t.status,'returned','new','waiting','in_progress','done','cancelled'), t.id DESC LIMIT 6`,
    [user.id]
  );

  let financial = null;
  if (canViewFinance(user) || canViewReports(user)) {
    const [[inv]] = await pool.query(
      "SELECT COALESCE(SUM(total),0) AS invoiced FROM invoices WHERE doc_type = 'sales' AND status = 'issued'"
    );
    const [[rec]] = await pool.query(
      `SELECT COALESCE(SUM(pay.amount),0) AS received FROM payments pay WHERE pay.direction = 'in' AND ${VALID_PAYMENT_IN}`
    );
    const [[paid]] = await pool.query(
      `SELECT COALESCE(SUM(pay.amount),0) AS paid FROM payments pay WHERE pay.direction = 'out' AND ${VALID_PAYMENT_IN}`
    );
    const [[month]] = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN pay.direction = 'in' AND pay.payment_date BETWEEN ? AND ? AND ${VALID_PAYMENT_IN} THEN pay.amount ELSE 0 END), 0) AS received_month,
         COALESCE(SUM(CASE WHEN pay.direction = 'out' AND pay.payment_date BETWEEN ? AND ? AND ${VALID_PAYMENT_IN} THEN pay.amount ELSE 0 END), 0) AS paid_month
       FROM payments pay`,
      [range.from, range.to, range.from, range.to]
    );
    const [recentPayments] = await pool.query(
      `SELECT pay.id, pay.direction, pay.amount, pay.method, pay.payment_date, pay.description,
         c.full_name AS customer_name, pr.full_name AS person_name
       FROM payments pay LEFT JOIN customers c ON c.id = pay.customer_id LEFT JOIN persons pr ON pr.id = pay.person_id
       WHERE ${VALID_PAYMENT_IN} ORDER BY pay.payment_date DESC, pay.id DESC LIMIT 6`
    );
    const [recentInvoices] = await pool.query(
      `SELECT i.id, i.number, i.doc_type, i.status, i.total, i.invoice_date, c.full_name AS customer_name
       FROM invoices i JOIN customers c ON c.id = i.customer_id ORDER BY i.id DESC LIMIT 6`
    );
    const invoiced = Number(inv.invoiced || 0);
    const received = Number(rec.received || 0);
    const paidOut = Number(paid.paid || 0);
    financial = {
      invoiced, received, paidOut,
      receivables: invoiced - received,
      receivedThisMonth: Number(month.received_month || 0),
      paidThisMonth: Number(month.paid_month || 0),
      recentPayments, recentInvoices
    };
  }

  let inventory = null;
  if (canViewInventory(user)) {
    const [[row]] = await pool.query(
      `SELECT COUNT(*) AS products,
         COALESCE(SUM(CASE WHEN s.stock < p.min_stock THEN 1 ELSE 0 END), 0) AS low_stock,
         COALESCE(SUM(GREATEST(s.stock, 0) * p.purchase_price), 0) AS stock_value
       FROM products p
       JOIN (SELECT product_id, SUM(CASE movement_type WHEN 'in' THEN quantity WHEN 'out' THEN -quantity WHEN 'adjustment' THEN quantity ELSE 0 END) AS stock
             FROM stock_movements GROUP BY product_id) s ON s.product_id = p.id
       WHERE p.is_active = 1`
    );
    inventory = {
      products: Number(row.products || 0), lowStock: Number(row.low_stock || 0), stockValue: Number(row.stock_value || 0)
    };
  }

  res.json({
    date: today,
    customers: Number(custRow.total || 0),
    projects: Number(projRow.total || 0),
    activeProjects: Number(projRow.active || 0),
    archivedProjects: Number(projRow.archived || 0),
    completedProjects: Number(projRow.completed || 0),
    tasks: {
      scope: globalTasks ? "all" : "mine",
      open: Number(taskRow.open_tasks || 0),
      pending: Number(taskRow.pending_referrals || 0),
      inProgress: Number(taskRow.in_progress_tasks || 0),
      overdue: Number(taskRow.overdue_tasks || 0),
      done: Number(taskRow.done_tasks || 0)
    },
    myOpenTasks: Number(myTasks.total || 0),
    myRecentTasks,
    financial,
    inventory
  });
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

  const currentYm = tehranToday().slice(0, 7);
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(shiftMonth(currentYm, -i));
  const firstMonth = months[0] + "-01";
  const monthInv = await pool.query(
    `SELECT DATE_FORMAT(invoice_date, '%Y-%m') AS ym, COALESCE(SUM(total),0) AS total FROM invoices
     WHERE doc_type = 'sales' AND status = 'issued' AND invoice_date >= ? GROUP BY ym`,
    [firstMonth]
  );
  const monthPay = await pool.query(
    `SELECT DATE_FORMAT(payment_date, '%Y-%m') AS ym, direction, COALESCE(SUM(amount),0) AS total FROM payments pay
     WHERE ${VALID_PAYMENT_IN} AND payment_date >= ? GROUP BY ym, direction`,
    [firstMonth]
  );
  const invMap = new Map(monthInv[0].map((r) => [r.ym, Number(r.total || 0)]));
  const recMap = new Map(); const paidMap = new Map();
  for (const r of monthPay[0]) {
    if (r.direction === "in") recMap.set(r.ym, Number(r.total || 0)); else paidMap.set(r.ym, Number(r.total || 0));
  }
  const monthly = months.map((ym) => ({ month: ym, invoiced: invMap.get(ym) || 0, received: recMap.get(ym) || 0, paidOut: paidMap.get(ym) || 0 }));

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
     FROM customers c WHERE c.is_active = 1 HAVING invoiced <> received ORDER BY (invoiced - received) DESC LIMIT 100`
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
