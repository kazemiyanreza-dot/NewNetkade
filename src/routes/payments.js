const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, money, optionalInt, positiveInt,
  parseDate, tehranToday, audit, addProjectHistory
} = require("../helpers");
const { authRequired, requireAnyPerm, requirePerm } = require("../access");
const { parseAttachmentPayload, saveAttachments } = require("../attachments");

const router = express.Router();
const METHODS = ["cash", "card_to_card", "bank_deposit", "cheque", "online"];
const CHEQUE_STATUSES = ["pending", "cashed", "returned"];
const ACCOUNT_TYPES = ["cash", "bank", "pos"];
const CATEGORY_DIRECTIONS = ["in", "out", "both"];
const VALID_PAYMENT = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

/* ------------------------- accounts & categories ------------------------- */
router.get("/api/accounts", authRequired, requireAnyPerm(["finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const [rows] = await getPool().query("SELECT id, title, account_type, is_active FROM accounts ORDER BY is_active DESC, id");
  res.json(rows);
}));

router.post("/api/accounts", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 120);
  if (!title) throw badRequest("عنوان حساب الزامی است.");
  const accountType = ACCOUNT_TYPES.includes(req.body.accountType) ? req.body.accountType : "cash";
  try {
    const [result] = await getPool().execute(
      "INSERT INTO accounts (title, account_type, created_by) VALUES (?, ?, ?)",
      [title, accountType, req.user.id]
    );
    await audit(getPool(), req.user.id, "account_created", "account", result.insertId, { title, accountType });
    res.status(201).json({ id: result.insertId, title, account_type: accountType, is_active: 1 });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") throw badRequest("حسابی با این عنوان قبلاً ثبت شده است.");
    throw error;
  }
}));

router.get("/api/payment-categories", authRequired, requireAnyPerm(["finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const [rows] = await getPool().query("SELECT id, title, direction, is_active FROM payment_categories ORDER BY is_active DESC, id");
  res.json(rows);
}));

router.post("/api/payment-categories", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 120);
  if (!title) throw badRequest("عنوان دسته‌بندی الزامی است.");
  const direction = CATEGORY_DIRECTIONS.includes(req.body.direction) ? req.body.direction : "both";
  try {
    const [result] = await getPool().execute(
      "INSERT INTO payment_categories (title, direction, created_by) VALUES (?, ?, ?)",
      [title, direction, req.user.id]
    );
    await audit(getPool(), req.user.id, "payment_category_created", "payment_category", result.insertId, { title, direction });
    res.status(201).json({ id: result.insertId, title, direction, is_active: 1 });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") throw badRequest("دسته‌بندی‌ای با این عنوان قبلاً ثبت شده است.");
    throw error;
  }
}));

/* ------------------------------- payments ------------------------------- */
router.get("/api/payments/stats", authRequired, requireAnyPerm(["finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const [[row]] = await getPool().query(
    `SELECT
       COALESCE(SUM(CASE WHEN pay.direction = 'in' AND ${VALID_PAYMENT} THEN pay.amount ELSE 0 END), 0) AS received_total,
       COALESCE(SUM(CASE WHEN pay.direction = 'out' AND ${VALID_PAYMENT} THEN pay.amount ELSE 0 END), 0) AS paid_total,
       COALESCE(SUM(CASE WHEN pay.direction = 'in' AND pay.method = 'cheque' AND pay.cheque_status = 'pending' AND pay.voided_at IS NULL THEN pay.amount ELSE 0 END), 0) AS pending_cheque_in,
       COALESCE(SUM(CASE WHEN pay.direction = 'out' AND pay.method = 'cheque' AND pay.cheque_status = 'pending' AND pay.voided_at IS NULL THEN pay.amount ELSE 0 END), 0) AS pending_cheque_out,
       COALESCE(SUM(CASE WHEN pay.direction = 'in' AND pay.method = 'cheque' AND pay.cheque_status = 'pending' AND pay.voided_at IS NULL THEN 1 ELSE 0 END), 0) AS pending_cheque_in_count,
       COALESCE(SUM(CASE WHEN pay.direction = 'out' AND pay.method = 'cheque' AND pay.cheque_status = 'pending' AND pay.voided_at IS NULL THEN 1 ELSE 0 END), 0) AS pending_cheque_out_count,
       COALESCE(SUM(CASE WHEN pay.voided_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS voided_count
     FROM payments pay`
  );
  res.json({
    receivedTotal: Number(row.received_total || 0),
    paidTotal: Number(row.paid_total || 0),
    netCash: Number(row.received_total || 0) - Number(row.paid_total || 0),
    pendingChequeIn: Number(row.pending_cheque_in || 0),
    pendingChequeOut: Number(row.pending_cheque_out || 0),
    pendingChequeInCount: Number(row.pending_cheque_in_count || 0),
    pendingChequeOutCount: Number(row.pending_cheque_out_count || 0),
    voidedCount: Number(row.voided_count || 0)
  });
}));

router.get("/api/payments", authRequired, requireAnyPerm(["finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const where = [];
  const params = [];
  if (["in", "out"].includes(req.query.direction)) { where.push("pay.direction = ?"); params.push(req.query.direction); }
  if (METHODS.includes(req.query.method)) { where.push("pay.method = ?"); params.push(req.query.method); }
  if (CHEQUE_STATUSES.includes(req.query.chequeStatus)) { where.push("pay.cheque_status = ?"); params.push(req.query.chequeStatus); }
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
  if (req.query.from) { where.push("pay.payment_date >= ?"); params.push(parseDate(req.query.from, { label: "از تاریخ" })); }
  if (req.query.to) { where.push("pay.payment_date <= ?"); params.push(parseDate(req.query.to, { label: "تا تاریخ" })); }
  if (req.query.valid === "1") where.push(VALID_PAYMENT);
  const [rows] = await pool.query(
    `SELECT pay.id, pay.direction, pay.customer_id, pay.person_id, pay.project_id, pay.invoice_id, pay.amount, pay.method,
       pay.category_id, pay.account_id, pay.payment_date, pay.description, pay.cheque_number, pay.cheque_due_date, pay.cheque_status,
       pay.created_by, pay.created_at, pay.voided_at, pay.voided_by,
       c.full_name AS customer_name, pr.full_name AS person_name, p.title AS project_title, i.number AS invoice_number,
       pc.title AS category_title, ac.title AS account_title,
       u.full_name AS created_by_name, vu.full_name AS voided_by_name
     FROM payments pay
     LEFT JOIN customers c ON c.id = pay.customer_id
     LEFT JOIN persons pr ON pr.id = pay.person_id
     LEFT JOIN projects p ON p.id = pay.project_id
     LEFT JOIN invoices i ON i.id = pay.invoice_id
     LEFT JOIN payment_categories pc ON pc.id = pay.category_id
     LEFT JOIN accounts ac ON ac.id = pay.account_id
     LEFT JOIN users u ON u.id = pay.created_by
     LEFT JOIN users vu ON vu.id = pay.voided_by
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY pay.payment_date DESC, pay.id DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({ ...r, amount: Number(r.amount || 0) })));
}));

router.post("/api/payments", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const direction = req.body.direction === "out" ? "out" : req.body.direction === "in" ? "in" : null;
  if (!direction) throw badRequest("نوع سند (دریافت/پرداخت) معتبر نیست.");
  const amount = money(req.body.amount, { label: "مبلغ" });
  const paymentDate = req.body.paymentDate ? parseDate(req.body.paymentDate, { label: "تاریخ سند" }) : tehranToday();
  const method = METHODS.includes(req.body.method) ? req.body.method : null;
  if (!method) throw badRequest("روش پرداخت معتبر نیست.");
  const description = clean(req.body.description, 500);
  const customerId = optionalInt(req.body.customerId, "مشتری");
  let personId = optionalInt(req.body.personId, "شخص");
  const projectId = optionalInt(req.body.projectId, "پروژه");
  const categoryId = optionalInt(req.body.categoryId, "دسته‌بندی");
  const accountId = optionalInt(req.body.accountId, "حساب");
  let invoiceId = optionalInt(req.body.invoiceId, "فاکتور");
  let chequeNumber = null, chequeDueDate = null, chequeStatus = null;
  if (direction === "in" && !customerId) throw badRequest("برای دریافت، انتخاب مشتری الزامی است.");
  if (direction === "out" && !personId) throw badRequest("برای پرداخت، انتخاب شخص (پیمانکار/تأمین‌کننده) الزامی است.");
  if (direction === "in") personId = null;
  if (direction === "out") invoiceId = null;
  if (method === "cheque") {
    chequeNumber = clean(req.body.chequeNumber, 60);
    if (!chequeNumber) throw badRequest("شماره چک الزامی است.");
    chequeDueDate = parseDate(req.body.chequeDueDate, { label: "تاریخ سررسید چک" });
    chequeStatus = CHEQUE_STATUSES.includes(req.body.chequeStatus) ? req.body.chequeStatus : "pending";
  }
  const pool = getPool();
  if (customerId) {
    const [c] = await pool.execute("SELECT id FROM customers WHERE id = ?", [customerId]);
    if (!c.length) throw badRequest("مشتری انتخاب‌شده پیدا نشد.");
  }
  if (personId) {
    const [p] = await pool.execute("SELECT id FROM persons WHERE id = ?", [personId]);
    if (!p.length) throw badRequest("شخص انتخاب‌شده پیدا نشد.");
  }
  if (projectId) {
    const [p] = await pool.execute("SELECT id FROM projects WHERE id = ?", [projectId]);
    if (!p.length) throw badRequest("پروژه انتخاب‌شده پیدا نشد.");
  }
  if (categoryId) {
    const [cat] = await pool.execute("SELECT id, direction FROM payment_categories WHERE id = ?", [categoryId]);
    if (!cat.length) throw badRequest("دسته‌بندی انتخاب‌شده پیدا نشد.");
    if (cat[0].direction !== "both" && cat[0].direction !== direction) throw badRequest("دسته‌بندی انتخاب‌شده با نوع سند (دریافت/پرداخت) هم‌خوانی ندارد.");
  }
  if (accountId) {
    const [acc] = await pool.execute("SELECT id FROM accounts WHERE id = ?", [accountId]);
    if (!acc.length) throw badRequest("حساب انتخاب‌شده پیدا نشد.");
  }
  if (invoiceId) {
    const [inv] = await pool.execute("SELECT id, customer_id, doc_type, status FROM invoices WHERE id = ?", [invoiceId]);
    if (!inv.length) throw badRequest("فاکتور انتخاب‌شده پیدا نشد.");
    if (inv[0].doc_type !== "sales" || inv[0].status !== "issued") throw badRequest("پرداخت فقط به فاکتور فروش صادرشده قابل اتصال است.");
    if (Number(inv[0].customer_id) !== Number(customerId)) throw badRequest("فاکتور انتخاب‌شده متعلق به این مشتری نیست.");
  }
  const created = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      `INSERT INTO payments (direction, customer_id, person_id, project_id, invoice_id, amount, method, category_id, account_id,
         payment_date, description, cheque_number, cheque_due_date, cheque_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [direction, customerId || null, personId || null, projectId || null, invoiceId || null, amount, method,
        categoryId || null, accountId || null, paymentDate, description || null, chequeNumber, chequeDueDate, chequeStatus, req.user.id]
    );
    await audit(conn, req.user.id, direction === "in" ? "receipt_recorded" : "payment_recorded", "payment", result.insertId,
      { direction, amount, method, customerId, personId, projectId, invoiceId, categoryId, accountId });
    if (projectId) {
      await addProjectHistory(conn, projectId, req.user.id, "payment_recorded", {
        payment_id: result.insertId, direction, amount, method, customer_id: customerId, person_id: personId, invoice_id: invoiceId
      });
    }
    const attachments = await saveAttachments(conn, {
      scope: "payment", refId: result.insertId, kind: "voucher", createdBy: req.user.id,
      files: parseAttachmentPayload(req.body || {})
    });
    return { id: result.insertId, attachments };
  });
  res.status(201).json(created);
}));

router.patch("/api/payments/:id/cheque", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پرداخت");
  const chequeStatus = req.body.chequeStatus;
  if (!CHEQUE_STATUSES.includes(chequeStatus)) throw badRequest("وضعیت چک معتبر نیست.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id, method, voided_at, project_id FROM payments WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) throw notFound("سند پرداخت پیدا نشد.");
  if (rows[0].method !== "cheque") throw badRequest("این سند چک نیست.");
  if (rows[0].voided_at) throw badRequest("این سند ابطال شده است.");
  await pool.execute("UPDATE payments SET cheque_status = ? WHERE id = ?", [chequeStatus, id]);
  await audit(pool, req.user.id, "cheque_status_changed", "payment", id, { chequeStatus });
  if (rows[0].project_id) await addProjectHistory(pool, rows[0].project_id, req.user.id, "cheque_status_changed", { payment_id: id, cheque_status: chequeStatus });
  res.json({ ok: true });
}));

router.post("/api/payments/:id/void", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پرداخت");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id, voided_at, project_id, direction, amount FROM payments WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) throw notFound("سند پرداخت پیدا نشد.");
  if (rows[0].voided_at) return res.json({ ok: true });
  await pool.execute("UPDATE payments SET voided_at = NOW(), voided_by = ? WHERE id = ?", [req.user.id, id]);
  await audit(pool, req.user.id, "payment_voided", "payment", id, { direction: rows[0].direction, amount: Number(rows[0].amount) });
  if (rows[0].project_id) await addProjectHistory(pool, rows[0].project_id, req.user.id, "payment_voided", { payment_id: id });
  res.json({ ok: true });
}));

module.exports = router;
