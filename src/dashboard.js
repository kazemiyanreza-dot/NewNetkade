const { getPool } = require("./db");
const { tehranToday, monthRange } = require("./helpers");
const {
  can, customerScope, projectScope, canViewFinance, canViewInventory, canViewReports, canViewAllTasks
} = require("./access");

const VALID_PAYMENT_IN = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

// Shared by GET /api/dashboard and the assistant's get_dashboard_summary tool.
async function computeDashboard(user) {
  const pool = getPool();
  const today = tehranToday();
  const range = monthRange(today);
  const cScope = customerScope(user, "c");
  const pScope = projectScope(user, "p");

  const [[custRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM customers c WHERE c.is_active = 1 AND c.source <> 'site'${cScope.sql}`, cScope.params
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

  return {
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
  };
}

module.exports = { computeDashboard, VALID_PAYMENT_IN };
