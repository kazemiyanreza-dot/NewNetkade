const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, money, quantity, optionalInt, positiveInt, parseDate, tehranToday, audit
} = require("../helpers");
const { authRequired, requireAnyPerm, requirePerm } = require("../access");

const router = express.Router();
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const canViewPurchases = requireAnyPerm(["inventory.view", "inventory.manage", "finance.view", "finance.manage"]);

router.get("/api/purchase-invoices", authRequired, canViewPurchases, asyncRoute(async (req, res) => {
  const pool = getPool();
  const where = [];
  const params = [];
  if (req.query.from) { where.push("pi.invoice_date >= ?"); params.push(parseDate(req.query.from, { label: "از تاریخ" })); }
  if (req.query.to) { where.push("pi.invoice_date <= ?"); params.push(parseDate(req.query.to, { label: "تا تاریخ" })); }
  const supplierId = optionalInt(req.query.supplierId, "تأمین‌کننده");
  if (supplierId) { where.push("pi.supplier_id = ?"); params.push(supplierId); }
  const q = clean(req.query.q, 100);
  if (q) { where.push("(pi.number LIKE ? OR pi.notes LIKE ? OR pe.full_name LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(
    `SELECT pi.id, pi.number, pi.supplier_id, pi.invoice_date, pi.total, pi.notes, pi.created_by, pi.created_at,
       pe.full_name AS supplier_name, u.full_name AS created_by_name,
       (SELECT COUNT(*) FROM purchase_items pii WHERE pii.purchase_invoice_id = pi.id) AS items_count
     FROM purchase_invoices pi
     LEFT JOIN persons pe ON pe.id = pi.supplier_id
     LEFT JOIN users u ON u.id = pi.created_by
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY pi.invoice_date DESC, pi.id DESC LIMIT 300`,
    params
  );
  res.json(rows.map((r) => ({ ...r, total: Number(r.total || 0), items_count: Number(r.items_count || 0) })));
}));

router.get("/api/purchase-invoices/:id", authRequired, canViewPurchases, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور خرید");
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT pi.*, pe.full_name AS supplier_name, u.full_name AS created_by_name
     FROM purchase_invoices pi LEFT JOIN persons pe ON pe.id = pi.supplier_id LEFT JOIN users u ON u.id = pi.created_by
     WHERE pi.id = ? LIMIT 1`,
    [id]
  );
  if (!rows.length) throw notFound("فاکتور خرید پیدا نشد.");
  const [items] = await pool.execute(
    `SELECT pii.id, pii.product_id, pii.quantity, pii.unit_price, pii.line_total, pr.name AS product_name, pr.sku AS product_sku,
       COALESCE(un.title, pr.unit) AS unit_title
     FROM purchase_items pii JOIN products pr ON pr.id = pii.product_id
     LEFT JOIN units un ON un.id = pr.unit_id
     WHERE pii.purchase_invoice_id = ? ORDER BY pii.id`,
    [id]
  );
  res.json({
    invoice: { ...rows[0], total: Number(rows[0].total || 0) },
    items: items.map((it) => ({ ...it, quantity: Number(it.quantity || 0), unit_price: Number(it.unit_price || 0), line_total: Number(it.line_total || 0) }))
  });
}));

router.post("/api/purchase-invoices", authRequired, requirePerm("inventory.manage"), asyncRoute(async (req, res) => {
  const supplierId = optionalInt(req.body.supplierId, "تأمین‌کننده");
  const invoiceDate = req.body.invoiceDate ? parseDate(req.body.invoiceDate, { label: "تاریخ فاکتور خرید" }) : tehranToday();
  const notes = clean(req.body.notes, 500);
  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (!rawItems.length) throw badRequest("فاکتور خرید باید حداقل یک ردیف داشته باشد.");
  if (rawItems.length > 200) throw badRequest("تعداد ردیف‌های فاکتور خرید بیش از حد مجاز است.");
  const items = rawItems.map((raw, index) => {
    const productId = positiveInt(raw.productId ?? raw.product_id, `کالای ردیف ${index + 1}`);
    const qty = quantity(raw.quantity, { label: `تعداد ردیف ${index + 1}` });
    const unitPrice = money(raw.unitPrice ?? raw.unit_price ?? 0, { allowZero: true, label: `قیمت خرید ردیف ${index + 1}` });
    return { productId, quantity: qty, unitPrice, lineTotal: round2(qty * unitPrice) };
  });
  // Merge duplicate product rows so stock movements stay clean
  const merged = new Map();
  for (const it of items) {
    const prev = merged.get(it.productId);
    if (prev) {
      prev.quantity = Math.round((prev.quantity + it.quantity) * 1000) / 1000;
      prev.lineTotal = round2(prev.lineTotal + it.lineTotal);
      // Weighted average purchase price per unit for merged rows
      prev.unitPrice = prev.quantity > 0 ? round2(prev.lineTotal / prev.quantity) : prev.unitPrice;
    } else merged.set(it.productId, { ...it });
  }
  const mergedItems = [...merged.values()];
  const total = round2(mergedItems.reduce((s, it) => s + it.lineTotal, 0));
  const result = await withTransaction(async (conn) => {
    if (supplierId) {
      const [per] = await conn.execute("SELECT id, is_supplier FROM persons WHERE id = ? LIMIT 1", [supplierId]);
      if (!per.length) throw badRequest("تأمین‌کننده انتخاب‌شده پیدا نشد.");
    }
    const ids = mergedItems.map((it) => it.productId);
    const ph = ids.map(() => "?").join(",");
    const [products] = await conn.query(`SELECT id, name, product_type FROM products WHERE id IN (${ph}) FOR UPDATE`, ids);
    const productMap = new Map(products.map((p) => [Number(p.id), p]));
    for (const it of mergedItems) {
      if (!productMap.has(Number(it.productId))) throw badRequest(`کالای ردیف با شناسه ${it.productId} پیدا نشد.`);
    }
    const [ins] = await conn.execute(
      "INSERT INTO purchase_invoices (supplier_id, invoice_date, total, notes, created_by) VALUES (?, ?, ?, ?, ?)",
      [supplierId, invoiceDate, total, notes || null, req.user.id]
    );
    const purchaseId = ins.insertId;
    const number = "PI-" + String(purchaseId).padStart(6, "0");
    await conn.execute("UPDATE purchase_invoices SET number = ? WHERE id = ?", [number, purchaseId]);
    for (const it of mergedItems) {
      const product = productMap.get(Number(it.productId));
      await conn.execute(
        "INSERT INTO purchase_items (purchase_invoice_id, product_id, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)",
        [purchaseId, it.productId, it.quantity, it.unitPrice, it.lineTotal]
      );
      await conn.execute(
        `INSERT INTO stock_movements (product_id, project_id, invoice_id, purchase_id, person_id, movement_type, quantity, unit_cost, description, movement_date, created_by, reference_type)
         VALUES (?, NULL, NULL, ?, ?, 'in', ?, ?, ?, ?, ?, 'purchase_invoice')`,
        [it.productId, purchaseId, supplierId, it.quantity, it.unitPrice, `فاکتور خرید ${number} — ${product.name}`, invoiceDate, req.user.id]
      );
      if (it.unitPrice > 0) {
        await conn.execute("UPDATE products SET purchase_price = ? WHERE id = ?", [it.unitPrice, it.productId]);
      }
    }
    await audit(conn, req.user.id, "purchase_invoice_created", "purchase_invoice", purchaseId, { number, total, supplierId, items: mergedItems.length });
    return { id: purchaseId, number, total, itemsCount: mergedItems.length };
  });
  res.status(201).json(result);
}));

module.exports = router;
