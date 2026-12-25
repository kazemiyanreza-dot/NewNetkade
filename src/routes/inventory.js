const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, money, quantity, optionalInt, positiveInt, boolInt,
  parseDate, tehranToday, audit, addProjectHistory
} = require("../helpers");
const { authRequired, requirePerm, requireAnyPerm } = require("../access");

const router = express.Router();

async function resolveUnit(db, body) {
  const unitId = optionalInt(body.unitId, "واحد");
  if (unitId) {
    const [rows] = await db.execute("SELECT id, title FROM units WHERE id = ? LIMIT 1", [unitId]);
    if (!rows.length) throw badRequest("واحد انتخاب‌شده پیدا نشد.");
    return { unitId: rows[0].id, unitTitle: rows[0].title };
  }
  const title = clean(body.unit, 40) || "عدد";
  const [rows] = await db.execute("SELECT id, title FROM units WHERE title = ? LIMIT 1", [title]);
  if (rows.length) return { unitId: rows[0].id, unitTitle: rows[0].title };
  const [ins] = await db.execute("INSERT INTO units (title) VALUES (?)", [title]);
  return { unitId: ins.insertId, unitTitle: title };
}

function productPayload(body) {
  const name = clean(body.name, 190);
  if (!name) throw badRequest("نام کالا یا خدمت الزامی است.");
  const sku = clean(body.sku, 80);
  const productType = body.productType === "service" ? "service" : "good";
  const purchasePrice = money(body.purchasePrice ?? 0, { allowZero: true, label: "قیمت خرید" });
  const salePrice = money(body.salePrice ?? 0, { allowZero: true, label: "قیمت فروش" });
  const minStock = quantity(body.minStock ?? 0, { allowZero: true, label: "حداقل موجودی" });
  const isActive = boolInt(body.isActive, 1);
  return { name, sku: sku || null, productType, purchasePrice, salePrice, minStock, isActive };
}

router.get("/api/units", authRequired, asyncRoute(async (req, res) => {
  const [rows] = await getPool().query("SELECT id, title FROM units ORDER BY id");
  res.json(rows);
}));

router.post("/api/units", authRequired, requirePerm("inventory.manage"), asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 60);
  if (!title) throw badRequest("عنوان واحد الزامی است.");
  try {
    const [result] = await getPool().execute("INSERT INTO units (title) VALUES (?)", [title]);
    await audit(getPool(), req.user.id, "unit_created", "unit", result.insertId, { title });
    res.status(201).json({ id: result.insertId, title });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") throw badRequest("این واحد قبلاً تعریف شده است.");
    throw error;
  }
}));

router.get("/api/products", authRequired, requireAnyPerm(["inventory.view", "inventory.manage", "finance.manage", "finance.view"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const where = [];
  const params = [];
  const q = clean(req.query.q, 100);
  if (q) { where.push("(p.name LIKE ? OR p.sku LIKE ?)"); params.push(`%${q}%`, `%${q}%`); }
  if (["good", "service"].includes(req.query.type)) { where.push("p.product_type = ?"); params.push(req.query.type); }
  if (req.query.includeInactive !== "1") where.push("p.is_active = 1");
  const [rows] = await pool.query(
    `SELECT p.id, p.sku, p.name, p.product_type, p.unit, p.unit_id, COALESCE(u.title, p.unit) AS unit_title,
       p.purchase_price, p.sale_price, p.min_stock, p.is_active, p.created_at,
       COALESCE((SELECT SUM(CASE sm.movement_type WHEN 'in' THEN sm.quantity WHEN 'out' THEN -sm.quantity WHEN 'adjustment' THEN sm.quantity ELSE 0 END)
         FROM stock_movements sm WHERE sm.product_id = p.id), 0) AS stock
     FROM products p LEFT JOIN units u ON u.id = p.unit_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY p.product_type, p.name`,
    params
  );
  res.json(rows.map((r) => ({
    ...r,
    purchase_price: Number(r.purchase_price || 0),
    sale_price: Number(r.sale_price || 0),
    min_stock: Number(r.min_stock || 0),
    stock: Number(r.stock || 0),
    low_stock: Number(r.stock || 0) < Number(r.min_stock || 0)
  })));
}));

router.post("/api/products", authRequired, requirePerm("inventory.manage"), asyncRoute(async (req, res) => {
  const p = productPayload(req.body);
  const id = await withTransaction(async (conn) => {
    const unit = await resolveUnit(conn, req.body);
    const [result] = await conn.execute(
      `INSERT INTO products (sku, name, product_type, unit, unit_id, purchase_price, sale_price, min_stock, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.sku, p.name, p.productType, unit.unitTitle, unit.unitId, p.purchasePrice, p.salePrice, p.minStock, p.isActive]
    );
    await audit(conn, req.user.id, "product_created", "product", result.insertId, { name: p.name, productType: p.productType });
    return result.insertId;
  });
  res.status(201).json({ id });
}));

router.put("/api/products/:id", authRequired, requirePerm("inventory.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه کالا");
  const p = productPayload(req.body);
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id FROM products WHERE id = ?", [id]);
  if (!rows.length) throw notFound("کالا یا خدمت پیدا نشد.");
  const unit = await resolveUnit(pool, req.body);
  try {
    await pool.execute(
      `UPDATE products SET sku = ?, name = ?, product_type = ?, unit = ?, unit_id = ?, purchase_price = ?, sale_price = ?, min_stock = ?, is_active = ? WHERE id = ?`,
      [p.sku, p.name, p.productType, unit.unitTitle, unit.unitId, p.purchasePrice, p.salePrice, p.minStock, p.isActive, id]
    );
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") throw badRequest("این کد کالا (SKU) قبلاً ثبت شده است.");
    throw error;
  }
  await audit(pool, req.user.id, "product_updated", "product", id, { name: p.name });
  res.json({ ok: true });
}));

router.post("/api/products/:id/stock-in", authRequired, requirePerm("inventory.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه کالا");
  const qty = quantity(req.body.quantity, { label: "تعداد ورودی" });
  const unitCost = money(req.body.unitCost ?? 0, { allowZero: true, label: "قیمت خرید واحد" });
  const movementDate = req.body.movementDate ? parseDate(req.body.movementDate, { label: "تاریخ ورود" }) : tehranToday();
  const description = clean(req.body.description, 500) || "ورود به انبار";
  const personId = optionalInt(req.body.personId, "تأمین‌کننده");
  const projectId = optionalInt(req.body.projectId, "پروژه");
  const movementId = await withTransaction(async (conn) => {
    const [products] = await conn.execute("SELECT id, name FROM products WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
    if (!products.length) throw notFound("کالا یا خدمت پیدا نشد.");
    if (personId) {
      const [per] = await conn.execute("SELECT id FROM persons WHERE id = ?", [personId]);
      if (!per.length) throw badRequest("شخص انتخاب‌شده پیدا نشد.");
    }
    if (projectId) {
      const [prj] = await conn.execute("SELECT id FROM projects WHERE id = ?", [projectId]);
      if (!prj.length) throw badRequest("پروژه انتخاب‌شده پیدا نشد.");
    }
    const [result] = await conn.execute(
      `INSERT INTO stock_movements (product_id, project_id, invoice_id, person_id, movement_type, quantity, unit_cost, description, movement_date, created_by, reference_type)
       VALUES (?, ?, NULL, ?, 'in', ?, ?, ?, ?, ?, 'purchase')`,
      [id, projectId, personId, qty, unitCost, description, movementDate, req.user.id]
    );
    if (unitCost > 0) {
      await conn.execute("UPDATE products SET purchase_price = ? WHERE id = ?", [unitCost, id]);
    }
    await audit(conn, req.user.id, "stock_in", "product", id, { quantity: qty, unitCost, projectId, personId });
    if (projectId) await addProjectHistory(conn, projectId, req.user.id, "stock_in", { product_id: id, name: products[0].name, quantity: qty, unit_cost: unitCost });
    return result.insertId;
  });
  res.status(201).json({ id: movementId });
}));

router.post("/api/products/:id/adjust", authRequired, requirePerm("inventory.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه کالا");
  const qty = quantity(req.body.quantity, { allowNegative: true, label: "تعداد اصلاح" });
  const movementDate = req.body.movementDate ? parseDate(req.body.movementDate, { label: "تاریخ اصلاح" }) : tehranToday();
  const description = clean(req.body.description, 500) || "اصلاح موجودی";
  const projectId = optionalInt(req.body.projectId, "پروژه");
  const pool = getPool();
  const [products] = await pool.execute("SELECT id, name, purchase_price FROM products WHERE id = ? LIMIT 1", [id]);
  if (!products.length) throw notFound("کالا یا خدمت پیدا نشد.");
  const [result] = await pool.execute(
    `INSERT INTO stock_movements (product_id, project_id, invoice_id, person_id, movement_type, quantity, unit_cost, description, movement_date, created_by, reference_type)
     VALUES (?, ?, NULL, NULL, 'adjustment', ?, ?, ?, ?, ?, 'adjustment')`,
    [id, projectId, qty, Number(products[0].purchase_price || 0), description, movementDate, req.user.id]
  );
  await audit(pool, req.user.id, "stock_adjusted", "product", id, { quantity: qty, description });
  if (projectId) await addProjectHistory(pool, projectId, req.user.id, "stock_adjusted", { product_id: id, name: products[0].name, quantity: qty });
  res.status(201).json({ id: result.insertId });
}));

router.get("/api/inventory/movements", authRequired, requireAnyPerm(["inventory.view", "inventory.manage", "finance.view", "finance.manage"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const where = [];
  const params = [];
  const productId = optionalInt(req.query.productId, "کالا");
  const projectId = optionalInt(req.query.projectId, "پروژه");
  if (productId) { where.push("sm.product_id = ?"); params.push(productId); }
  if (projectId) { where.push("sm.project_id = ?"); params.push(projectId); }
  if (["in", "out", "adjustment"].includes(req.query.type)) { where.push("sm.movement_type = ?"); params.push(req.query.type); }
  if (req.query.from) { where.push("sm.movement_date >= ?"); params.push(parseDate(req.query.from, { label: "از تاریخ" })); }
  if (req.query.to) { where.push("sm.movement_date <= ?"); params.push(parseDate(req.query.to, { label: "تا تاریخ" })); }
  const [rows] = await pool.query(
    `SELECT sm.id, sm.product_id, sm.project_id, sm.invoice_id, sm.purchase_id, sm.person_id, sm.movement_type, sm.quantity, sm.unit_cost,
       sm.description, sm.movement_date, sm.created_at, sm.reference_type,
       pr.name AS product_name, pr.unit AS product_unit, pj.title AS project_title, inv.number AS invoice_number,
       pinv.number AS purchase_number,
       pe.full_name AS person_name, u.full_name AS created_by_name
     FROM stock_movements sm
     JOIN products pr ON pr.id = sm.product_id
     LEFT JOIN projects pj ON pj.id = sm.project_id
     LEFT JOIN invoices inv ON inv.id = sm.invoice_id
     LEFT JOIN purchase_invoices pinv ON pinv.id = sm.purchase_id
     LEFT JOIN persons pe ON pe.id = sm.person_id
     LEFT JOIN users u ON u.id = sm.created_by
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY sm.movement_date DESC, sm.id DESC LIMIT 400`,
    params
  );
  res.json(rows.map((r) => ({ ...r, quantity: Number(r.quantity || 0), unit_cost: Number(r.unit_cost || 0) })));
}));

module.exports = router;
