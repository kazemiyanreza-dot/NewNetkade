const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, money, quantity, optionalInt, positiveInt, normalizeIds,
  parseDate, optionalDate, tehranToday, audit, addProjectHistory
} = require("../helpers");
const { authRequired, requireAnyPerm, requirePerm } = require("../access");

const router = express.Router();

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function assertCustomer(db, customerId) {
  const [rows] = await db.execute("SELECT id, full_name FROM customers WHERE id = ? LIMIT 1", [customerId]);
  if (!rows.length) throw badRequest("مشتری انتخاب‌شده پیدا نشد.");
  return rows[0];
}

async function assertProjectForCustomer(db, projectId, customerId) {
  if (!projectId) return null;
  const [rows] = await db.execute("SELECT id FROM projects WHERE id = ? LIMIT 1", [projectId]);
  if (!rows.length) throw badRequest("پروژه انتخاب‌شده پیدا نشد.");
  const [members] = await db.execute(
    "SELECT 1 FROM project_members WHERE project_id = ? AND customer_id = ? LIMIT 1",
    [projectId, customerId]
  );
  if (!members.length) throw badRequest("پروژه انتخاب‌شده به این مشتری متصل نیست.");
  return projectId;
}

async function prepareInvoicePayload(db, body, defaults = {}) {
  const docType = body.docType === "sales" ? "sales" : body.docType === "proforma" ? "proforma" : (defaults.docType || "proforma");
  const customerId = positiveInt(body.customerId ?? defaults.customerId, "مشتری");
  const projectId = optionalInt(body.projectId ?? defaults.projectId, "پروژه");
  const invoiceDate = body.invoiceDate ? parseDate(body.invoiceDate, { label: "تاریخ فاکتور" }) : (defaults.invoiceDate || tehranToday());
  const notes = clean(body.notes ?? defaults.notes, 500);
  const discount = money(body.discount ?? defaults.discount ?? 0, { allowZero: true, label: "تخفیف" });
  const rawItems = Array.isArray(body.items) ? body.items : defaults.items;
  if (!Array.isArray(rawItems) || !rawItems.length) throw badRequest("فاکتور باید حداقل یک ردیف داشته باشد.");
  if (rawItems.length > 100) throw badRequest("تعداد ردیف‌های فاکتور بیش از حد مجاز است.");
  const customer = await assertCustomer(db, customerId);
  await assertProjectForCustomer(db, projectId, customerId);
  const productIds = normalizeIds(rawItems.map((i) => i.productId ?? i.product_id));
  const productMap = new Map();
  if (productIds.length) {
    const ph = productIds.map(() => "?").join(",");
    const [products] = await db.query(`SELECT id, name, sale_price, purchase_price FROM products WHERE id IN (${ph})`, productIds);
    for (const p of products) productMap.set(p.id, p);
  }
  const items = rawItems.map((raw, index) => {
    const productId = optionalInt(raw.productId ?? raw.product_id, "کالا");
    const product = productId ? productMap.get(productId) : null;
    if (productId && !product) throw badRequest(`کالای ردیف ${index + 1} پیدا نشد.`);
    let description = clean(raw.description, 300);
    if (!description && product) description = product.name;
    if (!description) throw badRequest(`شرح ردیف ${index + 1} الزامی است.`);
    const qty = quantity(raw.quantity, { label: `تعداد ردیف ${index + 1}` });
    const unitPriceRaw = raw.unitPrice ?? raw.unit_price;
    const unitPrice = unitPriceRaw === undefined || unitPriceRaw === null || unitPriceRaw === ""
      ? Number(product ? product.sale_price : 0)
      : money(unitPriceRaw, { allowZero: true, label: `قیمت واحد ردیف ${index + 1}` });
    const lineDiscount = money(raw.discount ?? 0, { allowZero: true, label: `تخفیف ردیف ${index + 1}` });
    const lineTotal = round2(qty * unitPrice - lineDiscount);
    if (lineTotal < 0) throw badRequest(`تخفیف ردیف ${index + 1} بیشتر از مبلغ آن است.`);
    return { productId, description, quantity: qty, unitPrice, discount: lineDiscount, lineTotal };
  });
  const subtotal = round2(items.reduce((s, it) => s + it.quantity * it.unitPrice, 0));
  const lineDiscountTotal = round2(items.reduce((s, it) => s + it.discount, 0));
  const total = round2(subtotal - lineDiscountTotal - discount);
  if (total < 0) throw badRequest("تخفیف کل فاکتور بیشتر از جمع اقلام است.");
  return { docType, customerId, customerName: customer.full_name, projectId, invoiceDate, notes, discount, items, subtotal, total };
}

async function insertItems(conn, invoiceId, items) {
  for (const it of items) {
    await conn.execute(
      "INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price, discount, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [invoiceId, it.productId, it.description, it.quantity, it.unitPrice, it.discount, it.lineTotal]
    );
  }
}

async function loadInvoiceForUpdate(conn, id) {
  const [rows] = await conn.execute("SELECT * FROM invoices WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
  if (!rows.length) throw notFound("فاکتور پیدا نشد.");
  return rows[0];
}

async function issueSalesInvoice(conn, invoice, userId) {
  const [items] = await conn.execute(
    `SELECT ii.product_id, ii.quantity, ii.description, ii.unit_price, p.purchase_price, p.name AS product_name
     FROM invoice_items ii LEFT JOIN products p ON p.id = ii.product_id WHERE ii.invoice_id = ? ORDER BY ii.id`,
    [invoice.id]
  );
  for (const it of items) {
    if (!it.product_id) continue;
    const unitCost = Number(it.purchase_price || 0);
    await conn.execute(
      `INSERT INTO stock_movements (product_id, project_id, invoice_id, movement_type, quantity, unit_cost, description, movement_date, created_by, reference_type)
       VALUES (?, ?, ?, 'out', ?, ?, ?, ?, ?, 'invoice')`,
      [it.product_id, invoice.project_id || null, invoice.id, it.quantity, unitCost, `فروش - فاکتور ${invoice.number || invoice.id}`, invoice.invoice_date, userId]
    );
  }
  await conn.execute("UPDATE invoices SET status = 'issued' WHERE id = ?", [invoice.id]);
  if (invoice.project_id) {
    await addProjectHistory(conn, invoice.project_id, userId, "invoice_issued", {
      invoice_id: invoice.id, number: invoice.number, total: Number(invoice.total), customer_id: invoice.customer_id
    });
  }
  await audit(conn, userId, "invoice_issued", "invoice", invoice.id, { number: invoice.number, total: Number(invoice.total), doc_type: "sales" });
}

router.get("/api/invoices", authRequired, requireAnyPerm(["finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const where = [];
  const params = [];
  if (["proforma", "sales"].includes(req.query.docType)) { where.push("i.doc_type = ?"); params.push(req.query.docType); }
  if (["draft", "issued", "converted", "cancelled"].includes(req.query.status)) { where.push("i.status = ?"); params.push(req.query.status); }
  const customerId = optionalInt(req.query.customerId, "مشتری");
  const projectId = optionalInt(req.query.projectId, "پروژه");
  if (customerId) { where.push("i.customer_id = ?"); params.push(customerId); }
  if (projectId) { where.push("i.project_id = ?"); params.push(projectId); }
  const from = req.query.from ? parseDate(req.query.from, { label: "از تاریخ" }) : null;
  const to = req.query.to ? parseDate(req.query.to, { label: "تا تاریخ" }) : null;
  if (from) { where.push("i.invoice_date >= ?"); params.push(from); }
  if (to) { where.push("i.invoice_date <= ?"); params.push(to); }
  const q = clean(req.query.q, 100);
  if (q) { where.push("(i.number LIKE ? OR i.notes LIKE ? OR c.full_name LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(
    `SELECT i.id, i.doc_type, i.number, i.customer_id, i.project_id, i.status, i.source_invoice_id, i.subtotal, i.discount, i.total,
       i.notes, i.invoice_date, i.created_at, i.updated_at,
       c.full_name AS customer_name, p.title AS project_title, u.full_name AS created_by_name,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.invoice_id = i.id AND pay.direction = 'in'
         AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS paid_total
     FROM invoices i
     JOIN customers c ON c.id = i.customer_id
     LEFT JOIN projects p ON p.id = i.project_id
     LEFT JOIN users u ON u.id = i.created_by
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY i.invoice_date DESC, i.id DESC LIMIT 500`,
    params
  );
  res.json(rows.map((r) => ({
    ...r,
    subtotal: Number(r.subtotal || 0), discount: Number(r.discount || 0), total: Number(r.total || 0),
    paid_total: Number(r.paid_total || 0),
    remaining: Math.max(0, round2(Number(r.total || 0) - Number(r.paid_total || 0)))
  })));
}));

router.get("/api/invoices/:id", authRequired, requireAnyPerm(["finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT i.*, c.full_name AS customer_name, p.title AS project_title, u.full_name AS created_by_name, su.number AS source_number
     FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN projects p ON p.id = i.project_id
     LEFT JOIN users u ON u.id = i.created_by LEFT JOIN invoices su ON su.id = i.source_invoice_id
     WHERE i.id = ? LIMIT 1`,
    [id]
  );
  if (!rows.length) throw notFound("فاکتور پیدا نشد.");
  const invoice = rows[0];
  const [items] = await pool.execute(
    `SELECT ii.id, ii.product_id, ii.description, ii.quantity, ii.unit_price, ii.discount, ii.line_total, pr.name AS product_name
     FROM invoice_items ii LEFT JOIN products pr ON pr.id = ii.product_id WHERE ii.invoice_id = ? ORDER BY ii.id`,
    [id]
  );
  const [payments] = await pool.execute(
    `SELECT pay.id, pay.amount, pay.method, pay.payment_date, pay.description, pay.cheque_number, pay.cheque_due_date,
       pay.cheque_status, pay.voided_at, pay.customer_id
     FROM payments pay WHERE pay.invoice_id = ? ORDER BY pay.payment_date, pay.id`,
    [id]
  );
  const paidTotal = payments.filter((p) => !p.voided_at && !(p.method === "cheque" && p.cheque_status === "returned"))
    .reduce((s, p) => s + Number(p.amount || 0), 0);
  res.json({
    invoice: {
      ...invoice,
      subtotal: Number(invoice.subtotal || 0), discount: Number(invoice.discount || 0), total: Number(invoice.total || 0),
      paid_total: paidTotal, remaining: Math.max(0, round2(Number(invoice.total || 0) - paidTotal))
    },
    items: items.map((it) => ({ ...it, quantity: Number(it.quantity || 0), unit_price: Number(it.unit_price || 0), discount: Number(it.discount || 0), line_total: Number(it.line_total || 0) })),
    payments
  });
}));

router.post("/api/invoices", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const p = await prepareInvoicePayload(getPool(), req.body);
  const issueNow = p.docType === "sales" && (req.body.status === "issued" || req.body.issue === true);
  const result = await withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO invoices (doc_type, customer_id, project_id, status, subtotal, discount, total, notes, invoice_date, created_by)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      [p.docType, p.customerId, p.projectId, p.subtotal, p.discount, p.total, p.notes || null, p.invoiceDate, req.user.id]
    );
    const id = ins.insertId;
    const number = (p.docType === "proforma" ? "PF-" : "SL-") + String(id).padStart(6, "0");
    await conn.execute("UPDATE invoices SET number = ? WHERE id = ?", [number, id]);
    await insertItems(conn, id, p.items);
    await audit(conn, req.user.id, "invoice_created", "invoice", id, { number, docType: p.docType, total: p.total });
    if (issueNow) {
      const invoice = await loadInvoiceForUpdate(conn, id);
      await issueSalesInvoice(conn, invoice, req.user.id);
    }
    return { id, number, status: issueNow ? "issued" : "draft" };
  });
  res.status(201).json(result);
}));

router.put("/api/invoices/:id", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  await withTransaction(async (conn) => {
    const invoice = await loadInvoiceForUpdate(conn, id);
    if (invoice.doc_type === "sales" && invoice.status !== "draft") throw badRequest("فقط فاکتور فروش پیش‌نویس قابل ویرایش است.");
    if (invoice.doc_type === "proforma" && !["draft", "issued"].includes(invoice.status)) throw badRequest("این پیش‌فاکتور قابل ویرایش نیست.");
    const defaults = {
      docType: invoice.doc_type, customerId: invoice.customer_id, projectId: invoice.project_id,
      invoiceDate: invoice.invoice_date, notes: invoice.notes || "", discount: Number(invoice.discount || 0)
    };
    const [oldItems] = await conn.execute("SELECT product_id, description, quantity, unit_price, discount FROM invoice_items WHERE invoice_id = ? ORDER BY id", [id]);
    defaults.items = oldItems.map((it) => ({ productId: it.product_id, description: it.description, quantity: it.quantity, unitPrice: it.unit_price, discount: it.discount }));
    const body = { ...req.body, docType: invoice.doc_type };
    if (!Array.isArray(body.items)) body.items = defaults.items;
    const p = await prepareInvoicePayload(conn, body, defaults);
    await conn.execute(
      "UPDATE invoices SET customer_id = ?, project_id = ?, subtotal = ?, discount = ?, total = ?, notes = ?, invoice_date = ? WHERE id = ?",
      [p.customerId, p.projectId, p.subtotal, p.discount, p.total, p.notes || null, p.invoiceDate, id]
    );
    await conn.execute("DELETE FROM invoice_items WHERE invoice_id = ?", [id]);
    await insertItems(conn, id, p.items);
    await audit(conn, req.user.id, "invoice_updated", "invoice", id, { number: invoice.number, total: p.total });
  });
  res.json({ ok: true });
}));

router.post("/api/invoices/:id/issue", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const result = await withTransaction(async (conn) => {
    const invoice = await loadInvoiceForUpdate(conn, id);
    if (invoice.status === "issued") return { ok: true, status: "issued" };
    if (invoice.doc_type === "proforma") {
      if (!["draft", "issued"].includes(invoice.status)) throw badRequest("این پیش‌فاکتور قابل صدور نیست.");
      await conn.execute("UPDATE invoices SET status = 'issued' WHERE id = ?", [id]);
      await audit(conn, req.user.id, "proforma_issued", "invoice", id, { number: invoice.number });
      return { ok: true, status: "issued" };
    }
    if (invoice.status !== "draft") throw badRequest("فقط فاکتور فروش پیش‌نویس قابل صدور است.");
    await issueSalesInvoice(conn, invoice, req.user.id);
    return { ok: true, status: "issued" };
  });
  res.json(result);
}));

router.post("/api/invoices/:id/convert", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const result = await withTransaction(async (conn) => {
    const source = await loadInvoiceForUpdate(conn, id);
    if (source.doc_type !== "proforma") throw badRequest("فقط پیش‌فاکتور قابل تبدیل به فاکتور فروش است.");
    if (source.status === "converted") throw badRequest("این پیش‌فاکتور قبلاً تبدیل شده است.");
    if (!["draft", "issued"].includes(source.status)) throw badRequest("این پیش‌فاکتور قابل تبدیل نیست.");
    const [sourceItems] = await conn.execute(
      "SELECT product_id, description, quantity, unit_price, discount FROM invoice_items WHERE invoice_id = ? ORDER BY id",
      [id]
    );
    const defaults = {
      docType: "sales", customerId: source.customer_id, projectId: source.project_id, invoiceDate: tehranToday(),
      notes: source.notes || "", discount: Number(source.discount || 0),
      items: sourceItems.map((it) => ({ productId: it.product_id, description: it.description, quantity: it.quantity, unitPrice: it.unit_price, discount: it.discount }))
    };
    const body = req.body && Object.keys(req.body).length ? { ...req.body, docType: "sales" } : {};
    if (body.items === undefined) body.items = defaults.items;
    const p = await prepareInvoicePayload(conn, body, defaults);
    const [ins] = await conn.execute(
      `INSERT INTO invoices (doc_type, customer_id, project_id, status, source_invoice_id, subtotal, discount, total, notes, invoice_date, created_by)
       VALUES ('sales', ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
      [p.customerId, p.projectId, id, p.subtotal, p.discount, p.total, p.notes || null, p.invoiceDate, req.user.id]
    );
    const newId = ins.insertId;
    const number = "SL-" + String(newId).padStart(6, "0");
    await conn.execute("UPDATE invoices SET number = ? WHERE id = ?", [number, newId]);
    await insertItems(conn, newId, p.items);
    await conn.execute("UPDATE invoices SET status = 'converted' WHERE id = ?", [id]);
    const invoice = await loadInvoiceForUpdate(conn, newId);
    await issueSalesInvoice(conn, invoice, req.user.id);
    await addProjectHistory(conn, p.projectId, req.user.id, "proforma_converted", { proforma_id: id, invoice_id: newId, number, total: p.total });
    await audit(conn, req.user.id, "proforma_converted", "invoice", id, { invoice_id: newId, number, total: p.total });
    return { id: newId, number, status: "issued" };
  });
  res.status(201).json(result);
}));

router.post("/api/invoices/:id/cancel", authRequired, requirePerm("finance.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  await withTransaction(async (conn) => {
    const invoice = await loadInvoiceForUpdate(conn, id);
    if (invoice.status === "cancelled") return;
    if (invoice.doc_type === "proforma" && invoice.status === "converted") throw badRequest("پیش‌فاکتور تبدیل‌شده قابل ابطال نیست.");
    if (invoice.status === "draft" || (invoice.doc_type === "proforma" && invoice.status === "issued")) {
      await conn.execute("UPDATE invoices SET status = 'cancelled' WHERE id = ?", [id]);
    } else if (invoice.doc_type === "sales" && invoice.status === "issued") {
      const [moves] = await conn.execute(
        "SELECT product_id, project_id, quantity, unit_cost FROM stock_movements WHERE invoice_id = ? AND movement_type = 'out' ORDER BY id",
        [id]
      );
      for (const m of moves) {
        if (!m.product_id) continue;
        await conn.execute(
          `INSERT INTO stock_movements (product_id, project_id, invoice_id, movement_type, quantity, unit_cost, description, movement_date, created_by, reference_type)
           VALUES (?, ?, ?, 'in', ?, ?, ?, ?, ?, 'invoice_cancel')`,
          [m.product_id, m.project_id || null, id, m.quantity, m.unit_cost, `ابطال فاکتور ${invoice.number || id}`, tehranToday(), req.user.id]
        );
      }
      await conn.execute("UPDATE invoices SET status = 'cancelled' WHERE id = ?", [id]);
      if (invoice.project_id) {
        await addProjectHistory(conn, invoice.project_id, req.user.id, "invoice_cancelled", { invoice_id: id, number: invoice.number, total: Number(invoice.total) });
      }
    } else {
      throw badRequest("این فاکتور قابل ابطال نیست.");
    }
    await audit(conn, req.user.id, "invoice_cancelled", "invoice", id, { number: invoice.number, docType: invoice.doc_type, total: Number(invoice.total) });
  });
  res.json({ ok: true });
}));

module.exports = router;
