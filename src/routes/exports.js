const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, parseDate, tehranToday, clean, optionalInt, forbidden, badRequest } = require("../helpers");
const { authRequired, can, canAny, customerScope, projectScope } = require("../access");
const { jalaliLabel, jalaliDateTimeLabel, lastJalaliMonths } = require("../jalali");
const { buildXlsx } = require("../xlsx");

const router = express.Router();
const VALID_PAYMENT = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

const LABELS = {
  docType: { proforma: "پیش‌فاکتور", sales: "فاکتور فروش" },
  invoiceStatus: { draft: "پیش‌نویس", issued: "صادرشده", converted: "تبدیل‌شده", cancelled: "ابطال‌شده" },
  method: { cash: "نقد", card_to_card: "کارت به کارت", bank_deposit: "واریز به حساب", cheque: "چک", online: "پرداخت آنلاین" },
  chequeStatus: { pending: "در انتظار وصول", cashed: "وصول‌شده", returned: "برگشتی" },
  direction: { in: "دریافت", out: "پرداخت" },
  priority: { low: "کم", normal: "عادی", high: "زیاد", urgent: "فوری" },
  taskStatus: { new: "جدید", waiting: "در انتظار", in_progress: "در حال انجام", returned: "برگشت برای اصلاح", done: "انجام‌شده", cancelled: "لغوشده" },
  projectStatus: { planned: "برنامه‌ریزی‌شده", in_progress: "در حال انجام", completed: "تکمیل‌شده", cancelled: "لغوشده" },
  personType: { natural: "حقیقی", legal: "حقوقی" },
  movement: { in: "ورود", out: "خروج (فروش)", adjustment: "اصلاح موجودی" }
};

const dateOnly = (v) => (v ? jalaliLabel(v) : "");
const dateTime = (v) => (v ? jalaliDateTimeLabel(v) : "");
const numOrZero = (v) => Number(v || 0);

function sendWorkbook(res, filename, sheets) {
  const buf = buildXlsx(sheets);
  const ascii = filename.replace(/[^a-zA-Z0-9_-]/g, "-");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${ascii}.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}.xlsx`);
  res.send(buf);
}

function rangeParams(req) {
  const from = req.query.from ? parseDate(req.query.from, { label: "از تاریخ" }) : null;
  const to = req.query.to ? parseDate(req.query.to, { label: "تا تاریخ" }) : null;
  if (from && to && from > to) throw badRequest("تاریخ شروع نباید بعد از تاریخ پایان باشد.");
  return { from, to };
}

function requireOne(user, perms) {
  if (!canAny(user, perms)) throw forbidden();
}

/* ------------------------------ shared datasets ------------------------------ */
async function customersSheet(pool, user, q) {
  const where = ["c.is_active = 1", "c.source <> 'site'"];
  const params = [];
  const search = clean(q.q, 100);
  if (search) {
    where.push("(c.full_name LIKE ? OR c.phone LIKE ? OR c.company_name LIKE ? OR c.representative_name LIKE ? OR c.location LIKE ?)");
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  const tagId = optionalInt(q.tag, "برچسب");
  if (tagId) { where.push("EXISTS (SELECT 1 FROM customer_tags ct WHERE ct.customer_id = c.id AND ct.tag_id = ?)"); params.push(tagId); }
  const scope = customerScope(user, "c");
  const [rows] = await pool.query(
    `SELECT c.id, c.customer_type, c.full_name, c.phone, c.address, c.location, c.notes, pr.full_name AS marketer_name,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.customer_id = c.id) AS projects_count,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoiced_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS received_total,
       (SELECT GROUP_CONCAT(t.title ORDER BY t.title SEPARATOR '، ') FROM customer_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.customer_id = c.id) AS tags
     FROM customers c LEFT JOIN persons pr ON pr.id = c.marketer_id
     WHERE ${where.join(" AND ")} ${scope.sql}
     ORDER BY c.id DESC`,
    [...params, ...scope.params]
  );
  return {
    name: "مشتریان",
    columns: [
      { label: "نام مشتری", key: "full_name", width: 28 },
      { label: "نوع", value: (r) => LABELS.personType[r.customer_type] || "حقیقی", width: 10 },
      { label: "تلفن", key: "phone", width: 15 },
      { label: "آدرس", key: "address", width: 36 },
      { label: "منطقه / موقعیت", key: "location", width: 18 },
      { label: "بازاریاب", key: "marketer_name", width: 18 },
      { label: "برچسب‌ها", key: "tags", width: 24 },
      { label: "تعداد پروژه", value: (r) => numOrZero(r.projects_count), width: 10 },
      { label: "جمع فروش (تومان)", value: (r) => numOrZero(r.invoiced_total), width: 16 },
      { label: "جمع دریافتی (تومان)", value: (r) => numOrZero(r.received_total), width: 16 },
      { label: "مانده حساب (منفی = بدهی ما به مشتری)", value: (r) => numOrZero(r.invoiced_total) - numOrZero(r.received_total), width: 20 },
      { label: "یادداشت", key: "notes", width: 30 }
    ],
    rows
  };
}

async function projectsSheet(pool, user, q, scopeAll) {
  const where = [];
  const params = [];
  const archived = q.archived === "archived" ? "archived" : q.archived === "all" ? "all" : q.archived === "active" ? "active" : null;
  if (archived === "active") where.push("p.archived_at IS NULL");
  else if (archived === "archived") where.push("p.archived_at IS NOT NULL");
  const search = clean(q.q, 100);
  if (search) { where.push("(p.title LIKE ? OR p.code LIKE ? OR p.location LIKE ? OR p.central_office LIKE ?)"); params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`); }
  const tagId = optionalInt(q.tag, "برچسب");
  if (tagId) { where.push("EXISTS (SELECT 1 FROM project_tags pt WHERE pt.project_id = p.id AND pt.tag_id = ?)"); params.push(tagId); }
  const office = clean(q.centralOffice, 190);
  if (office) { where.push("p.central_office = ?"); params.push(office); }
  const scope = scopeAll ? { sql: "", params: [] } : projectScope(user, "p");
  const [rows] = await pool.query(
    `SELECT p.id, p.code, p.title, p.central_office, p.location, p.latitude, p.longitude, p.status, p.start_date, p.end_date,
       p.archived_at, mu.full_name AS manager_name,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS customer_count,
       (SELECT GROUP_CONCAT(c.full_name ORDER BY c.full_name SEPARATOR '، ') FROM project_members pm JOIN customers c ON c.id = pm.customer_id WHERE pm.project_id = p.id) AS customer_names,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.project_id = p.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoice_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = p.id AND pay.direction = 'out' AND ${VALID_PAYMENT}), 0) AS out_payments,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = p.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS received_total,
       COALESCE((SELECT SUM(sm.quantity * sm.unit_cost) FROM stock_movements sm
         JOIN invoices i ON i.id = sm.invoice_id AND i.doc_type = 'sales' AND i.status = 'issued'
         WHERE sm.project_id = p.id AND sm.invoice_id IS NOT NULL AND sm.movement_type = 'out'), 0) AS cogs
     FROM projects p LEFT JOIN users mu ON mu.id = p.manager_id
     WHERE 1=1 ${where.length ? " AND " + where.join(" AND ") : ""} ${scope.sql}
     ORDER BY p.id DESC`,
    [...params, ...scope.params]
  );
  return {
    name: "پروژه‌ها",
    columns: [
      { label: "کد", key: "code", width: 10 },
      { label: "عنوان پروژه", key: "title", width: 28 },
      { label: "مرکز مخابراتی", key: "central_office", width: 18 },
      { label: "موقعیت / آدرس", key: "location", width: 36 },
      { label: "مشتریان پروژه", key: "customer_names", width: 30 },
      { label: "مسئول پروژه", key: "manager_name", width: 18 },
      { label: "وضعیت", value: (r) => (r.archived_at ? "بایگانی‌شده" : LABELS.projectStatus[r.status] || r.status), width: 12 },
      { label: "تاریخ شروع", value: (r) => dateOnly(r.start_date), width: 12 },
      { label: "تاریخ پایان", value: (r) => dateOnly(r.end_date), width: 12 },
      { label: "تعداد مشتری", value: (r) => numOrZero(r.customer_count), width: 9 },
      { label: "فروش پروژه", value: (r) => numOrZero(r.invoice_total), width: 16 },
      { label: "دریافتی پروژه", value: (r) => numOrZero(r.received_total), width: 16 },
      { label: "پرداختی پروژه", value: (r) => numOrZero(r.out_payments), width: 16 },
      { label: "بهای کالای فروش‌رفته", value: (r) => numOrZero(r.cogs), width: 16 },
      { label: "سود پروژه", value: (r) => numOrZero(r.invoice_total) - numOrZero(r.out_payments) - numOrZero(r.cogs), width: 16 },
      { label: "عرض جغرافیایی", value: (r) => (r.latitude === null ? "" : Number(r.latitude)), width: 13 },
      { label: "طول جغرافیایی", value: (r) => (r.longitude === null ? "" : Number(r.longitude)), width: 13 }
    ],
    rows
  };
}

async function customersBalanceSheet(pool) {
  const [rows] = await pool.query(
    `SELECT c.id, c.full_name, c.phone,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoiced,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS received
     FROM customers c WHERE c.is_active = 1
     HAVING invoiced <> received ORDER BY (invoiced - received) DESC LIMIT 2000`
  );
  return {
    name: "بدهی مشتریان",
    columns: [
      { label: "مشتری", key: "full_name", width: 28 },
      { label: "تلفن", key: "phone", width: 15 },
      { label: "جمع فروش", value: (r) => numOrZero(r.invoiced), width: 16 },
      { label: "جمع دریافتی", value: (r) => numOrZero(r.received), width: 16 },
      { label: "مانده حساب (منفی = بدهی ما به مشتری)", value: (r) => numOrZero(r.invoiced) - numOrZero(r.received), width: 20 },
      { label: "وضعیت", value: (r) => (numOrZero(r.invoiced) - numOrZero(r.received) < 0 ? "بدهی ما به مشتری" : "طلب ما از مشتری"), width: 18 }
    ],
    rows
  };
}

async function monthlySheet(pool) {
  const months = lastJalaliMonths(6, tehranToday());
  const rows = [];
  for (const m of months) {
    const [[mi]] = await pool.query(
      "SELECT COALESCE(SUM(total),0) AS total FROM invoices WHERE doc_type = 'sales' AND status = 'issued' AND invoice_date BETWEEN ? AND ?",
      [m.from, m.to]
    );
    const [[mp]] = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN pay.direction = 'in' THEN pay.amount ELSE 0 END),0) AS received,
              COALESCE(SUM(CASE WHEN pay.direction = 'out' THEN pay.amount ELSE 0 END),0) AS paid
       FROM payments pay WHERE ${VALID_PAYMENT} AND pay.payment_date BETWEEN ? AND ?`,
      [m.from, m.to]
    );
    rows.push({
      label: m.label, from: dateOnly(m.from), to: dateOnly(m.to),
      invoiced: numOrZero(mi.total), received: numOrZero(mp.received), paidOut: numOrZero(mp.paid)
    });
  }
  return {
    name: "روند ماهانه",
    columns: [
      { label: "ماه شمسی", key: "label", width: 16 },
      { label: "از تاریخ", key: "from", width: 12 },
      { label: "تا تاریخ", key: "to", width: 12 },
      { label: "فروش", key: "invoiced", width: 16 },
      { label: "دریافتی", key: "received", width: 16 },
      { label: "پرداختی", value: (r) => r.paidOut, width: 16 },
      { label: "خالص", value: (r) => r.received - r.paidOut, width: 16 }
    ],
    rows
  };
}

async function methodsSheet(pool, from, to) {
  const where = [VALID_PAYMENT];
  const params = [];
  if (from) { where.push("pay.payment_date >= ?"); params.push(from); }
  if (to) { where.push("pay.payment_date <= ?"); params.push(to); }
  const [rows] = await pool.query(
    `SELECT pay.method, pay.direction, COALESCE(SUM(pay.amount),0) AS total, COUNT(*) AS count
     FROM payments pay WHERE ${where.join(" AND ")} GROUP BY pay.method, pay.direction ORDER BY pay.direction, total DESC`,
    params
  );
  return {
    name: "روش‌های پرداخت",
    columns: [
      { label: "روش", value: (r) => LABELS.method[r.method] || r.method, width: 16 },
      { label: "نوع", value: (r) => LABELS.direction[r.direction] || r.direction, width: 10 },
      { label: "تعداد", value: (r) => numOrZero(r.count), width: 10 },
      { label: "مبلغ (تومان)", value: (r) => numOrZero(r.total), width: 18 }
    ],
    rows
  };
}

function periodSummarySheet(summaryRows) {
  return {
    name: "خلاصه مالی",
    columns: [{ label: "شرح", key: "title", width: 34 }, { label: "مقدار", value: (r) => r.value, width: 20 }],
    rows: summaryRows.map((r) => ({ title: r.title, value: r.value }))
  };
}

async function inventorySheet(pool) {
  const [rows] = await pool.query(
    `SELECT p.id, p.name, p.sku, p.product_type, COALESCE(u.title, p.unit) AS unit_title, p.purchase_price, p.sale_price, p.min_stock, p.is_active,
       COALESCE((SELECT SUM(CASE sm.movement_type WHEN 'in' THEN sm.quantity WHEN 'out' THEN -sm.quantity WHEN 'adjustment' THEN sm.quantity ELSE 0 END)
         FROM stock_movements sm WHERE sm.product_id = p.id), 0) AS stock
     FROM products p LEFT JOIN units u ON u.id = p.unit_id ORDER BY p.name`
  );
  return {
    name: "انبار",
    columns: [
      { label: "نام کالا / خدمت", key: "name", width: 28 },
      { label: "کد (SKU)", key: "sku", width: 14 },
      { label: "نوع", value: (r) => (r.product_type === "service" ? "خدمت" : "کالا"), width: 10 },
      { label: "واحد", key: "unit_title", width: 10 },
      { label: "موجودی", value: (r) => numOrZero(r.stock), width: 10 },
      { label: "حداقل موجودی", value: (r) => numOrZero(r.min_stock), width: 12 },
      { label: "قیمت خرید", value: (r) => numOrZero(r.purchase_price), width: 16 },
      { label: "قیمت فروش", value: (r) => numOrZero(r.sale_price), width: 16 },
      { label: "ارزش موجودی (به قیمت خرید)", value: (r) => Math.max(0, numOrZero(r.stock)) * numOrZero(r.purchase_price), width: 20 },
      { label: "وضعیت", value: (r) => (Number(r.is_active) ? "فعال" : "غیرفعال"), width: 10 }
    ],
    rows
  };
}

async function tasksSheet(pool, user, q) {
  const scope = ["inbox", "sent", "all"].includes(q.scope) ? q.scope : "inbox";
  if (scope === "all" && !can(user, "tasks.view_all") && !can(user, "reports.view")) throw forbidden();
  const where = [];
  const params = [];
  if (scope === "inbox") { where.push("t.assignee_id = ?"); params.push(user.id); }
  else if (scope === "sent") { where.push("t.created_by = ?"); params.push(user.id); }
  if (Object.keys(LABELS.taskStatus).includes(q.status)) { where.push("t.status = ?"); params.push(q.status); }
  const from = q.from || null, to = q.to || null;
  if (from) { where.push("t.created_at >= ?"); params.push(`${from} 00:00:00`); }
  if (to) { where.push("t.created_at <= ?"); params.push(`${to} 23:59:59`); }
  const [rows] = await pool.query(
    `SELECT t.id, t.title, t.description, t.priority, t.status, t.due_date, t.created_at, t.completed_at, t.started_at,
       cu.full_name AS creator_name, au.full_name AS assignee_name, c.full_name AS customer_name, p.title AS project_title
     FROM tasks t
     LEFT JOIN users cu ON cu.id = t.created_by LEFT JOIN users au ON au.id = t.assignee_id
     LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN projects p ON p.id = t.project_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY t.id DESC LIMIT 5000`,
    params
  );
  return {
    name: "وظایف",
    columns: [
      { label: "عنوان", key: "title", width: 30 },
      { label: "شرح", key: "description", width: 40 },
      { label: "ارجاع‌دهنده", key: "creator_name", width: 18 },
      { label: "ارجاع‌شونده", key: "assignee_name", width: 18 },
      { label: "مشتری", key: "customer_name", width: 20 },
      { label: "پروژه", key: "project_title", width: 20 },
      { label: "اولویت", value: (r) => LABELS.priority[r.priority] || r.priority, width: 10 },
      { label: "وضعیت", value: (r) => LABELS.taskStatus[r.status] || r.status, width: 14 },
      { label: "مهلت انجام", value: (r) => dateOnly(r.due_date), width: 12 },
      { label: "تاریخ ایجاد", value: (r) => dateTime(r.created_at), width: 16 },
      { label: "شروع کار", value: (r) => dateTime(r.started_at), width: 16 },
      { label: "پایان کار", value: (r) => dateTime(r.completed_at), width: 16 }
    ],
    rows
  };
}

/* --------------------------------- routes --------------------------------- */
router.get("/api/export", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const user = req.user;
  const type = String(req.query.type || "");
  const stamp = jalaliLabel(tehranToday()).replace(/\//g, "-");

  if (type === "customers") {
    sendWorkbook(res, `netkade-customers-${stamp}`, [await customersSheet(pool, user, req.query)]);
    return;
  }
  if (type === "projects") {
    sendWorkbook(res, `netkade-projects-${stamp}`, [await projectsSheet(pool, user, req.query, false)]);
    return;
  }
  if (type === "project-profit") {
    requireOne(user, ["reports.view"]);
    sendWorkbook(res, `netkade-project-profit-${stamp}`, [await projectsSheet(pool, user, req.query, true)]);
    return;
  }
  if (type === "customers-balance") {
    requireOne(user, ["reports.view"]);
    sendWorkbook(res, `netkade-customers-balance-${stamp}`, [await customersBalanceSheet(pool)]);
    return;
  }
  if (type === "monthly") {
    requireOne(user, ["reports.view"]);
    sendWorkbook(res, `netkade-monthly-${stamp}`, [await monthlySheet(pool)]);
    return;
  }
  if (type === "methods") {
    requireOne(user, ["reports.view"]);
    const { from, to } = rangeParams(req);
    sendWorkbook(res, `netkade-payment-methods-${stamp}`, [await methodsSheet(pool, from, to)]);
    return;
  }
  if (type === "reports") {
    requireOne(user, ["reports.view"]);
    const { from, to } = rangeParams(req);
    const invWhere = ["doc_type = 'sales'", "status = 'issued'"]; const invParams = [];
    const payWhere = [VALID_PAYMENT.replace(/pay\./g, "")]; const payParams = [];
    if (from) { invWhere.push("invoice_date >= ?"); invParams.push(from); }
    if (to) { invWhere.push("invoice_date <= ?"); invParams.push(to); }
    if (from) { payWhere.push("payment_date >= ?"); payParams.push(from); }
    if (to) { payWhere.push("payment_date <= ?"); payParams.push(to); }
    const [[inv]] = await pool.query(`SELECT COALESCE(SUM(total),0) AS invoiced, COUNT(*) AS count FROM invoices WHERE ${invWhere.join(" AND ")}`, invParams);
    const [[sums]] = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END),0) AS received,
              COALESCE(SUM(CASE WHEN direction = 'out' THEN amount ELSE 0 END),0) AS paid
       FROM payments pay WHERE ${payWhere.join(" AND ")}`, payParams
    );
    const invoiced = numOrZero(inv.invoiced), received = numOrZero(sums.received), paidOut = numOrZero(sums.paid);
    const periodLabel = (from || to) ? `بازه ${from ? dateOnly(from) : "ابتدا"} تا ${to ? dateOnly(to) : "اکنون"}` : "کل دوره‌ها";
    const summary = periodSummarySheet([
      { title: `بازه گزارش`, value: periodLabel },
      { title: "فروش (فاکتورهای صادرشده) — تومان", value: invoiced },
      { title: "تعداد فاکتورهای فروش", value: numOrZero(inv.count) },
      { title: "دریافتی — تومان", value: received },
      { title: "پرداختی — تومان", value: paidOut },
      { title: "خالص جریان نقدی — تومان", value: received - paidOut }
    ]);
    const sheets = [
      summary,
      await monthlySheet(pool),
      await methodsSheet(pool, from, to),
      await projectsSheet(pool, user, {}, true),
      await customersBalanceSheet(pool),
      await inventorySheet(pool)
    ];
    sendWorkbook(res, `netkade-reports-${stamp}`, sheets);
    return;
  }
  if (type === "invoices") {
    requireOne(user, ["finance.view", "finance.manage"]);
    const where = [];
    const params = [];
    if (["proforma", "sales"].includes(req.query.docType)) { where.push("i.doc_type = ?"); params.push(req.query.docType); }
    if (["draft", "issued", "converted", "cancelled"].includes(req.query.status)) { where.push("i.status = ?"); params.push(req.query.status); }
    const customerId = optionalInt(req.query.customerId, "مشتری");
    const projectId = optionalInt(req.query.projectId, "پروژه");
    if (customerId) { where.push("i.customer_id = ?"); params.push(customerId); }
    if (projectId) { where.push("i.project_id = ?"); params.push(projectId); }
    const { from, to } = rangeParams(req);
    if (from) { where.push("i.invoice_date >= ?"); params.push(from); }
    if (to) { where.push("i.invoice_date <= ?"); params.push(to); }
    const q = clean(req.query.q, 100);
    if (q) { where.push("(i.number LIKE ? OR i.notes LIKE ? OR c.full_name LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const [rows] = await pool.query(
      `SELECT i.id, i.doc_type, i.number, i.status, i.invoice_date, c.full_name AS customer_name, p.title AS project_title,
         i.subtotal, i.discount, i.total, i.notes, u.full_name AS created_by_name,
         COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.invoice_id = i.id AND pay.direction = 'in'
           AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS paid_total
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       LEFT JOIN projects p ON p.id = i.project_id LEFT JOIN users u ON u.id = i.created_by
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY i.invoice_date DESC, i.id DESC LIMIT 5000`,
      params
    );
    const sheet = {
      name: "فاکتورها",
      columns: [
        { label: "شماره", key: "number", width: 14 },
        { label: "نوع", value: (r) => LABELS.docType[r.doc_type] || r.doc_type, width: 12 },
        { label: "وضعیت", value: (r) => LABELS.invoiceStatus[r.status] || r.status, width: 12 },
        { label: "تاریخ", value: (r) => dateOnly(r.invoice_date), width: 12 },
        { label: "مشتری", key: "customer_name", width: 26 },
        { label: "پروژه", key: "project_title", width: 22 },
        { label: "جمع اقلام", value: (r) => numOrZero(r.subtotal), width: 16 },
        { label: "تخفیف", value: (r) => numOrZero(r.discount), width: 14 },
        { label: "مبلغ کل", value: (r) => numOrZero(r.total), width: 16 },
        { label: "دریافتی", value: (r) => numOrZero(r.paid_total), width: 16 },
        { label: "مانده", value: (r) => Math.max(0, numOrZero(r.total) - numOrZero(r.paid_total)), width: 16 },
        { label: "توضیحات", key: "notes", width: 30 },
        { label: "ثبت‌کننده", key: "created_by_name", width: 16 }
      ],
      rows
    };
    sendWorkbook(res, `netkade-invoices-${stamp}`, [sheet]);
    return;
  }
  if (type === "payments") {
    requireOne(user, ["finance.view", "finance.manage"]);
    const where = [];
    const params = [];
    if (["in", "out"].includes(req.query.direction)) { where.push("pay.direction = ?"); params.push(req.query.direction); }
    if (["cash", "card_to_card", "bank_deposit", "cheque", "online"].includes(req.query.method)) { where.push("pay.method = ?"); params.push(req.query.method); }
    if (["pending", "cashed", "returned"].includes(req.query.chequeStatus)) { where.push("pay.cheque_status = ?"); params.push(req.query.chequeStatus); }
    const customerId = optionalInt(req.query.customerId, "مشتری");
    const personId = optionalInt(req.query.personId, "شخص");
    const projectId = optionalInt(req.query.projectId, "پروژه");
    const categoryId = optionalInt(req.query.categoryId, "دسته‌بندی");
    const accountId = optionalInt(req.query.accountId, "حساب");
    if (customerId) { where.push("pay.customer_id = ?"); params.push(customerId); }
    if (personId) { where.push("pay.person_id = ?"); params.push(personId); }
    if (projectId) { where.push("pay.project_id = ?"); params.push(projectId); }
    if (categoryId) { where.push("pay.category_id = ?"); params.push(categoryId); }
    if (accountId) { where.push("pay.account_id = ?"); params.push(accountId); }
    const { from, to } = rangeParams(req);
    if (from) { where.push("pay.payment_date >= ?"); params.push(from); }
    if (to) { where.push("pay.payment_date <= ?"); params.push(to); }
    const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
    const [rows] = await pool.query(
      `SELECT pay.id, pay.direction, pay.amount, pay.method, pay.payment_date, pay.description, pay.cheque_number, pay.cheque_due_date,
         pay.cheque_status, pay.voided_at, c.full_name AS customer_name, pr.full_name AS person_name, p.title AS project_title,
         i.number AS invoice_number, pc.title AS category_title, ac.title AS account_title, u.full_name AS created_by_name
       FROM payments pay
       LEFT JOIN customers c ON c.id = pay.customer_id LEFT JOIN persons pr ON pr.id = pay.person_id
       LEFT JOIN projects p ON p.id = pay.project_id LEFT JOIN invoices i ON i.id = pay.invoice_id
       LEFT JOIN payment_categories pc ON pc.id = pay.category_id LEFT JOIN accounts ac ON ac.id = pay.account_id
       LEFT JOIN users u ON u.id = pay.created_by
       ${whereSql} ORDER BY pay.payment_date DESC, pay.id DESC LIMIT 10000`,
      params
    );
    const [[totals]] = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN pay.direction = 'in' AND ${VALID_PAYMENT} THEN pay.amount ELSE 0 END), 0) AS received,
         COALESCE(SUM(CASE WHEN pay.direction = 'out' AND ${VALID_PAYMENT} THEN pay.amount ELSE 0 END), 0) AS paid
       FROM payments pay ${whereSql}`, params
    );
    const sheet = {
      name: "دریافت‌ها و پرداخت‌ها",
      columns: [
        { label: "تاریخ", value: (r) => dateOnly(r.payment_date), width: 12 },
        { label: "نوع", value: (r) => LABELS.direction[r.direction] || r.direction, width: 9 },
        { label: "طرف حساب", value: (r) => r.customer_name || r.person_name || "", width: 26 },
        { label: "پروژه", key: "project_title", width: 20 },
        { label: "فاکتور", key: "invoice_number", width: 12 },
        { label: "روش", value: (r) => LABELS.method[r.method] || r.method, width: 14 },
        { label: "دسته‌بندی", key: "category_title", width: 18 },
        { label: "حساب", key: "account_title", width: 14 },
        { label: "مبلغ (تومان)", value: (r) => numOrZero(r.amount), width: 16 },
        { label: "شماره چک", key: "cheque_number", width: 12 },
        { label: "سررسید چک", value: (r) => dateOnly(r.cheque_due_date), width: 12 },
        { label: "وضعیت چک", value: (r) => (r.cheque_status ? LABELS.chequeStatus[r.cheque_status] || r.cheque_status : ""), width: 14 },
        { label: "وضعیت سند", value: (r) => (r.voided_at ? "ابطال‌شده" : "معتبر"), width: 10 },
        { label: "توضیحات", key: "description", width: 32 },
        { label: "ثبت‌کننده", key: "created_by_name", width: 16 }
      ],
      rows
    };
    const summary = periodSummarySheet([
      { title: "دریافتی معتبر (تومان)", value: numOrZero(totals.received) },
      { title: "پرداختی معتبر (تومان)", value: numOrZero(totals.paid) },
      { title: "خالص (تومان)", value: numOrZero(totals.received) - numOrZero(totals.paid) },
      { title: "تعداد اسناد در خروجی", value: rows.length }
    ]);
    sendWorkbook(res, `netkade-payments-${stamp}`, [sheet, summary]);
    return;
  }
  if (type === "persons") {
    requireOne(user, ["persons.manage"]);
    const [rows] = await pool.query(
      `SELECT p.*,
         (SELECT COUNT(*) FROM customers c WHERE c.marketer_id = p.id) AS customers_count,
         COALESCE((SELECT SUM(pi.total) FROM purchase_invoices pi WHERE pi.supplier_id = p.id), 0) AS purchases_total,
         COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.person_id = p.id AND pay.direction = 'out'
           AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS paid_total
       FROM persons p ORDER BY p.id DESC`
    );
    const sheet = {
      name: "اشخاص",
      columns: [
        { label: "نام / شرکت", key: "full_name", width: 28 },
        { label: "نوع", value: (r) => LABELS.personType[r.person_type] || "حقیقی", width: 10 },
        { label: "نقش‌ها", value: (r) => [r.is_marketer ? "بازاریاب" : "", r.is_supplier ? "تأمین‌کننده" : "", r.is_contractor ? "پیمانکار" : ""].filter(Boolean).join("، "), width: 20 },
        { label: "تلفن", key: "phone", width: 15 },
        { label: "آدرس", key: "address", width: 34 },
        { label: "تعداد مشتریان (بازاریاب)", value: (r) => numOrZero(r.customers_count), width: 14 },
        { label: "جمع خرید از شخص", value: (r) => numOrZero(r.purchases_total), width: 16 },
        { label: "جمع پرداختی به شخص", value: (r) => numOrZero(r.paid_total), width: 16 },
        { label: "مانده حساب (منفی = بدهی ما به شخص)", value: (r) => (Number(r.is_supplier) ? -(numOrZero(r.purchases_total) - numOrZero(r.paid_total)) : 0), width: 22 },
        { label: "وضعیت", value: (r) => (Number(r.is_active) ? "فعال" : "غیرفعال"), width: 10 }
      ],
      rows
    };
    sendWorkbook(res, `netkade-persons-${stamp}`, [sheet]);
    return;
  }
  if (type === "inventory") {
    requireOne(user, ["inventory.view", "inventory.manage", "finance.manage", "finance.view"]);
    sendWorkbook(res, `netkade-inventory-${stamp}`, [await inventorySheet(pool)]);
    return;
  }
  if (type === "movements") {
    requireOne(user, ["inventory.view", "inventory.manage", "finance.view", "finance.manage"]);
    const where = [];
    const params = [];
    const productId = optionalInt(req.query.productId, "کالا");
    const projectId = optionalInt(req.query.projectId, "پروژه");
    if (productId) { where.push("sm.product_id = ?"); params.push(productId); }
    if (projectId) { where.push("sm.project_id = ?"); params.push(projectId); }
    if (["in", "out", "adjustment"].includes(req.query.type)) { where.push("sm.movement_type = ?"); params.push(req.query.type); }
    const { from, to } = rangeParams(req);
    if (from) { where.push("sm.movement_date >= ?"); params.push(from); }
    if (to) { where.push("sm.movement_date <= ?"); params.push(to); }
    const [rows] = await pool.query(
      `SELECT sm.*, pr.name AS product_name, pr.unit AS product_unit, pj.title AS project_title, inv.number AS invoice_number,
         pinv.number AS purchase_number, pe.full_name AS person_name, u.full_name AS created_by_name
       FROM stock_movements sm
       JOIN products pr ON pr.id = sm.product_id
       LEFT JOIN projects pj ON pj.id = sm.project_id
       LEFT JOIN invoices inv ON inv.id = sm.invoice_id
       LEFT JOIN purchase_invoices pinv ON pinv.id = sm.purchase_id
       LEFT JOIN persons pe ON pe.id = sm.person_id
       LEFT JOIN users u ON u.id = sm.created_by
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY sm.movement_date DESC, sm.id DESC LIMIT 5000`,
      params
    );
    const sheet = {
      name: "گردش انبار",
      columns: [
        { label: "تاریخ", value: (r) => dateOnly(r.movement_date), width: 12 },
        { label: "نوع", value: (r) => LABELS.movement[r.movement_type] || r.movement_type, width: 14 },
        { label: "کالا / خدمت", key: "product_name", width: 26 },
        { label: "تعداد", value: (r) => numOrZero(r.quantity), width: 10 },
        { label: "واحد", key: "product_unit", width: 9 },
        { label: "قیمت واحد", value: (r) => numOrZero(r.unit_cost), width: 14 },
        { label: "مبلغ کل", value: (r) => numOrZero(r.quantity) * numOrZero(r.unit_cost), width: 16 },
        { label: "پروژه", key: "project_title", width: 20 },
        { label: "فاکتور فروش", key: "invoice_number", width: 12 },
        { label: "فاکتور خرید", key: "purchase_number", width: 12 },
        { label: "شخص", key: "person_name", width: 18 },
        { label: "توضیحات", key: "description", width: 34 },
        { label: "ثبت‌کننده", key: "created_by_name", width: 16 }
      ],
      rows
    };
    sendWorkbook(res, `netkade-stock-movements-${stamp}`, [sheet]);
    return;
  }
  if (type === "purchases") {
    requireOne(user, ["inventory.view", "inventory.manage", "finance.view", "finance.manage"]);
    const where = [];
    const params = [];
    const { from, to } = rangeParams(req);
    if (from) { where.push("pi.invoice_date >= ?"); params.push(from); }
    if (to) { where.push("pi.invoice_date <= ?"); params.push(to); }
    const supplierId = optionalInt(req.query.supplierId, "تأمین‌کننده");
    if (supplierId) { where.push("pi.supplier_id = ?"); params.push(supplierId); }
    const [headers] = await pool.query(
      `SELECT pi.id, pi.number, pi.invoice_date, pi.total, pi.notes, pe.full_name AS supplier_name, u.full_name AS created_by_name,
         (SELECT COUNT(*) FROM purchase_items pii WHERE pii.purchase_invoice_id = pi.id) AS items_count
       FROM purchase_invoices pi LEFT JOIN persons pe ON pe.id = pi.supplier_id LEFT JOIN users u ON u.id = pi.created_by
       ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY pi.invoice_date DESC, pi.id DESC LIMIT 3000`,
      params
    );
    const ids = headers.map((h) => h.id);
    let items = [];
    if (ids.length) {
      const [itemRows] = await pool.query(
        `SELECT pii.purchase_invoice_id, pi.number, pi.invoice_date, pr.name AS product_name, pii.quantity, pii.unit_price, pii.line_total
         FROM purchase_items pii JOIN purchase_invoices pi ON pi.id = pii.purchase_invoice_id JOIN products pr ON pr.id = pii.product_id
         WHERE pii.purchase_invoice_id IN (${ids.map(() => "?").join(",")}) ORDER BY pii.purchase_invoice_id, pii.id`,
        ids
      );
      items = itemRows;
    }
    const headerSheet = {
      name: "فاکتورهای خرید",
      columns: [
        { label: "شماره", key: "number", width: 12 },
        { label: "تاریخ", value: (r) => dateOnly(r.invoice_date), width: 12 },
        { label: "تأمین‌کننده", key: "supplier_name", width: 24 },
        { label: "تعداد اقلام", value: (r) => numOrZero(r.items_count), width: 10 },
        { label: "مبلغ کل (تومان)", value: (r) => numOrZero(r.total), width: 18 },
        { label: "توضیحات", key: "notes", width: 30 },
        { label: "ثبت‌کننده", key: "created_by_name", width: 16 }
      ],
      rows: headers
    };
    const itemsSheet = {
      name: "اقلام فاکتورهای خرید",
      columns: [
        { label: "شماره فاکتور", key: "number", width: 12 },
        { label: "تاریخ", value: (r) => dateOnly(r.invoice_date), width: 12 },
        { label: "کالا", key: "product_name", width: 28 },
        { label: "تعداد", value: (r) => numOrZero(r.quantity), width: 10 },
        { label: "قیمت خرید واحد", value: (r) => numOrZero(r.unit_price), width: 16 },
        { label: "مبلغ ردیف", value: (r) => numOrZero(r.line_total), width: 16 }
      ],
      rows: items
    };
    sendWorkbook(res, `netkade-purchases-${stamp}`, [headerSheet, itemsSheet]);
    return;
  }
  if (type === "tasks") {
    const { from, to } = rangeParams(req);
    sendWorkbook(res, `netkade-tasks-${stamp}`, [await tasksSheet(pool, user, { ...req.query, from, to })]);
    return;
  }
  throw badRequest("نوع خروجی اکسل مشخص نیست.");
}));

module.exports = router;
