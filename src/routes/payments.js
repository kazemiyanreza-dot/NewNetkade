const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, money, optionalInt, positiveInt,
  parseDate, tehranToday, audit, addProjectHistory
} = require("../helpers");
const { authRequired, requireAnyPerm, requirePerm } = require("../access");

const router = express.Router();
const METHODS = ["cash", "card_to_card", "bank_deposit", "cheque", "online"];
const CHEQUE_STATUSES = ["pending", "cashed", "returned"];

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
  if (customerId) { where.push("pay.customer_id = ?"); params.push(customerId); }
  if (personId) { where.push("pay.person_id = ?"); params.push(personId); }
  if (projectId) { where.push("pay.project_id = ?"); params.push(projectId); }
  if (req.query.from) { where.push("pay.payment_date >= ?"); params.push(parseDate(req.query.from, { label: "از تاریخ" })); }
  if (req.query.to) { where.push("pay.payment_date <= ?"); params.push(parseDate(req.query.to, { label: "تا تاریخ" })); }
  const [rows] = await pool.query(
    `SELECT pay.id, pay.direction, pay.customer_id, pay.person_id, pay.project_id, pay.invoice_id, pay.amount, pay.method,
       pay.payment_date, pay.description, pay.cheque_number, pay.cheque_due_date, pay.cheque_status, pay.created_by, pay.created_at,
       pay.voided_at, pay.voided_by,
       c.full_name AS customer_name, pr.full_name AS person_name, p.title AS project_title, i.number AS invoice_number,
       u.full_name AS created_by_name, vu.full_name AS voided_by_name
     FROM payments pay
     LEFT JOIN customers c ON c.id = pay.customer_id
     LEFT JOIN persons pr ON pr.id = pay.person_id
     LEFT JOIN projects p ON p.id = pay.project_id
     LEFT JOIN invoices i ON i.id = pay.invoice_id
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
  if (invoiceId) {
    const [inv] = await pool.execute("SELECT id, customer_id, doc_type, status FROM invoices WHERE id = ?", [invoiceId]);
    if (!inv.length) throw badRequest("فاکتور انتخاب‌شده پیدا نشد.");
    if (inv[0].doc_type !== "sales" || inv[0].status !== "issued") throw badRequest("پرداخت فقط به فاکتور فروش صادرشده قابل اتصال است.");
    if (Number(inv[0].customer_id) !== Number(customerId)) throw badRequest("فاکتور انتخاب‌شده متعلق به این مشتری نیست.");
  }
  const id = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      `INSERT INTO payments (direction, customer_id, person_id, project_id, invoice_id, amount, method, payment_date, description,
         cheque_number, cheque_due_date, cheque_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [direction, customerId || null, personId || null, projectId || null, invoiceId || null, amount, method, paymentDate,
        description || null, chequeNumber, chequeDueDate, chequeStatus, req.user.id]
    );
    await audit(conn, req.user.id, direction === "in" ? "receipt_recorded" : "payment_recorded", "payment", result.insertId,
      { direction, amount, method, customerId, personId, projectId, invoiceId });
    if (projectId) {
      await addProjectHistory(conn, projectId, req.user.id, "payment_recorded", {
        payment_id: result.insertId, direction, amount, method, customer_id: customerId, person_id: personId, invoice_id: invoiceId
      });
    }
    return result.insertId;
  });
  res.status(201).json({ id });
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
