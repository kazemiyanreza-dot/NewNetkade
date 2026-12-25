const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, clean, badRequest, notFound, boolInt, parseDate, tehranToday, monthRange, audit } = require("../helpers");
const { authRequired, requirePerm } = require("../access");

const router = express.Router();

function personPayload(body) {
  const personType = body.personType === "legal" ? "legal" : "natural";
  const fullName = clean(body.fullName, 190);
  const representativeName = clean(body.representativeName, 190);
  const phone = clean(body.phone, 30);
  const address = clean(body.address, 500);
  const location = clean(body.location, 255);
  const notes = clean(body.notes, 2000);
  const isMarketer = boolInt(body.isMarketer, 0);
  const isSupplier = boolInt(body.isSupplier, 0);
  const isContractor = boolInt(body.isContractor, 0);
  const isActive = boolInt(body.isActive, 1);
  if (!fullName) throw badRequest(personType === "legal" ? "نام شرکت الزامی است." : "نام و نام خانوادگی شخص الزامی است.");
  if (!isMarketer && !isSupplier && !isContractor) throw badRequest("حداقل یکی از نقش‌های بازاریاب، تأمین‌کننده یا پیمانکار را انتخاب کنید.");
  return { personType, fullName, representativeName, phone, address, location, notes, isMarketer, isSupplier, isContractor, isActive };
}

router.get("/api/persons", authRequired, requirePerm("persons.manage"), asyncRoute(async (req, res) => {
  const role = ["marketer", "supplier", "contractor"].includes(req.query.role) ? req.query.role : null;
  const q = clean(req.query.q, 100);
  const where = [];
  const params = [];
  if (role) { where.push(`p.is_${role} = 1`); }
  if (q) { where.push("(p.full_name LIKE ? OR p.phone LIKE ? OR p.representative_name LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const [rows] = await getPool().query(
    `SELECT p.*,
       (SELECT COUNT(*) FROM customers c WHERE c.marketer_id = p.id) AS customers_count,
       COALESCE((SELECT SUM(pi.total) FROM purchase_invoices pi WHERE pi.supplier_id = p.id), 0) AS purchases_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.person_id = p.id AND pay.direction = 'out'
         AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS paid_total
     FROM persons p
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY p.id DESC`,
    params
  );
  res.json(rows.map((r) => {
    const purchasesTotal = Number(r.purchases_total || 0);
    const paidTotal = Number(r.paid_total || 0);
    // Positive means we owe this supplier (purchases are not fully paid yet)
    return { ...r, purchases_total: purchasesTotal, paid_total: paidTotal, our_debt: Number(r.is_supplier) ? purchasesTotal - paidTotal : 0 };
  }));
}));

router.get("/api/persons/:id", authRequired, requirePerm("persons.manage"), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه شخص نامعتبر است.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT * FROM persons WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) throw notFound("شخص پیدا نشد.");
  const person = rows[0];
  const today = tehranToday();
  const range = monthRange(today);
  const from = req.query.from ? parseDate(req.query.from, { label: "تاریخ شروع" }) : range.from;
  const to = req.query.to ? parseDate(req.query.to, { label: "تاریخ پایان" }) : range.to;
  if (from > to) throw badRequest("تاریخ شروع نباید بعد از تاریخ پایان باشد.");
  const [customers] = await pool.execute(
    `SELECT c.id, c.full_name, c.customer_type, c.company_name, c.representative_name, c.phone, c.marketer_id,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in'
         AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')
         AND pay.payment_date BETWEEN ? AND ?), 0) AS received_in_range,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in'
         AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS received_total,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoiced_total
     FROM customers c WHERE c.marketer_id = ? ORDER BY c.full_name`,
    [from, to, id]
  );
  const [allTime] = await pool.execute(
    `SELECT COALESCE(SUM(pay.amount),0) AS total FROM payments pay JOIN customers c ON c.id = pay.customer_id
     WHERE c.marketer_id = ? AND pay.direction = 'in' AND pay.voided_at IS NULL
       AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')`,
    [id]
  );
  const totalReceived = customers.reduce((sum, c) => sum + Number(c.received_in_range || 0), 0);

  // Supplier ledger: purchase invoices (what we bought) vs valid out payments (what we paid)
  let supplier = null;
  if (Number(person.is_supplier)) {
    const [[purchases]] = await pool.execute(
      "SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS count FROM purchase_invoices WHERE supplier_id = ?", [id]
    );
    const [[paid]] = await pool.execute(
      `SELECT COALESCE(SUM(pay.amount),0) AS total FROM payments pay WHERE pay.person_id = ? AND pay.direction = 'out'
         AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')`, [id]
    );
    const [purchaseInvoices] = await pool.execute(
      `SELECT pi.id, pi.number, pi.invoice_date, pi.total, pi.notes,
         (SELECT COUNT(*) FROM purchase_items pii WHERE pii.purchase_invoice_id = pi.id) AS items_count
       FROM purchase_invoices pi WHERE pi.supplier_id = ? ORDER BY pi.invoice_date DESC, pi.id DESC LIMIT 100`, [id]
    );
    const [supplierPayments] = await pool.execute(
      `SELECT pay.id, pay.payment_date, pay.amount, pay.method, pay.cheque_status, pay.description
       FROM payments pay WHERE pay.person_id = ? AND pay.direction = 'out' AND pay.voided_at IS NULL
       ORDER BY pay.payment_date DESC, pay.id DESC LIMIT 100`, [id]
    );
    const purchasesTotal = Number(purchases.total || 0);
    const paidTotal = Number(paid.total || 0);
    supplier = {
      purchasesTotal, paidTotal,
      balance: paidTotal - purchasesTotal, // negative => we owe this supplier
      invoices: purchaseInvoices.map((x) => ({ ...x, total: Number(x.total || 0), items_count: Number(x.items_count || 0) })),
      payments: supplierPayments.map((x) => ({ ...x, amount: Number(x.amount || 0) }))
    };
  }

  res.json({
    person,
    report: {
      from, to,
      totalReceived,
      allTimeReceived: Number(allTime[0].total || 0),
      customers: customers.map((c) => ({ ...c, balance: Number(c.invoiced_total || 0) - Number(c.received_total || 0) })),
      supplier
    }
  });
}));

router.post("/api/persons", authRequired, requirePerm("persons.manage"), asyncRoute(async (req, res) => {
  const p = personPayload(req.body);
  const pool = getPool();
  const [result] = await pool.execute(
    `INSERT INTO persons (person_type, full_name, representative_name, phone, address, location,
       is_marketer, is_supplier, is_contractor, notes, is_active, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.personType, p.fullName, p.representativeName || null, p.phone || null, p.address || null, p.location || null,
      p.isMarketer, p.isSupplier, p.isContractor, p.notes || null, p.isActive, req.user.id]
  );
  await audit(pool, req.user.id, "person_created", "person", result.insertId, { fullName: p.fullName, roles: { marketer: p.isMarketer, supplier: p.isSupplier, contractor: p.isContractor } });
  res.status(201).json({ id: result.insertId });
}));

router.put("/api/persons/:id", authRequired, requirePerm("persons.manage"), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه شخص نامعتبر است.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id FROM persons WHERE id = ?", [id]);
  if (!rows.length) throw notFound("شخص پیدا نشد.");
  const p = personPayload(req.body);
  await pool.execute(
    `UPDATE persons SET person_type = ?, full_name = ?, representative_name = ?, phone = ?, address = ?, location = ?,
       is_marketer = ?, is_supplier = ?, is_contractor = ?, notes = ?, is_active = ? WHERE id = ?`,
    [p.personType, p.fullName, p.representativeName || null, p.phone || null, p.address || null, p.location || null,
      p.isMarketer, p.isSupplier, p.isContractor, p.notes || null, p.isActive, id]
  );
  await audit(pool, req.user.id, "person_updated", "person", id, { fullName: p.fullName });
  res.json({ ok: true });
}));

module.exports = router;
