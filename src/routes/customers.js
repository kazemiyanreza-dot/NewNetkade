const express = require("express");
const { getPool, withTransaction } = require("../db");
const { asyncRoute, clean, badRequest, notFound, forbidden, optionalInt, normalizeIds, audit } = require("../helpers");
const {
  authRequired, requirePerm, can, customerScope, canAccessCustomer, canManageUsers
} = require("../access");

const router = express.Router();

const VALID_PAYMENT = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

async function tagsForCustomers(db, ids) {
  if (!ids.length) return new Map();
  const placeholders = ids.map(() => "?").join(",");
  const [rows] = await db.query(
    `SELECT ct.customer_id, t.id, t.title FROM customer_tags ct JOIN tags t ON t.id = ct.tag_id
     WHERE ct.customer_id IN (${placeholders}) ORDER BY t.title`,
    ids
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.customer_id)) map.set(r.customer_id, []);
    map.get(r.customer_id).push({ id: r.id, title: r.title });
  }
  return map;
}

async function resolveTagIds(db, tagIds, scope) {
  const ids = normalizeIds(tagIds);
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(",");
  const [rows] = await db.query(`SELECT id FROM tags WHERE scope = ? AND id IN (${ph})`, [scope, ...ids]);
  return rows.map((r) => r.id);
}

function parseCustomerBody(body) {
  const customerType = body.customerType === "legal" ? "legal" : "natural";
  const fullName = clean(body.fullName, 190);
  const companyName = clean(body.companyName, 190);
  const representativeName = clean(body.representativeName, 190);
  const phone = clean(body.phone, 30);
  const address = clean(body.address, 500);
  const location = clean(body.location, 255);
  const notes = clean(body.notes, 2000);
  const marketerId = optionalInt(body.marketerId, "شناسه بازاریاب");
  let displayName;
  if (customerType === "legal") {
    if (!companyName) throw badRequest("نام شرکت الزامی است.");
    displayName = companyName;
  } else {
    if (!fullName) throw badRequest("نام و نام خانوادگی مشتری الزامی است.");
    displayName = fullName;
  }
  return {
    customerType, fullName: displayName,
    companyName: customerType === "legal" ? companyName : null,
    representativeName: representativeName || null,
    phone, address, location, notes, marketerId, tagIds: normalizeIds(body.tagIds)
  };
}

async function assertMarketer(db, marketerId) {
  if (!marketerId) return null;
  const [rows] = await db.execute("SELECT id, is_marketer FROM persons WHERE id = ? LIMIT 1", [marketerId]);
  if (!rows.length) throw badRequest("بازاریاب انتخاب‌شده پیدا نشد.");
  if (!Number(rows[0].is_marketer)) throw badRequest("شخص انتخاب‌شده نقش بازاریاب ندارد.");
  return marketerId;
}

router.get("/api/customers", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const q = clean(req.query.q, 100);
  const tagId = optionalInt(req.query.tag, "شناسه برچسب");
  const includeInactive = req.query.includeInactive === "1";
  const scope = customerScope(req.user, "c");
  const where = [];
  const params = [];
  // Site customers created from online orders live in a separate section and are hidden here.
  where.push(req.query.source === "site" ? "c.source = 'site'" : "c.source <> 'site'");
  if (!includeInactive) where.push("c.is_active = 1");
  if (q) {
    where.push("(c.full_name LIKE ? OR c.phone LIKE ? OR c.company_name LIKE ? OR c.representative_name LIKE ? OR c.location LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (tagId) {
    where.push("EXISTS (SELECT 1 FROM customer_tags ct WHERE ct.customer_id = c.id AND ct.tag_id = ?)");
    params.push(tagId);
  }
  const [rows] = await pool.query(
    `SELECT c.id, c.customer_type, c.full_name, c.company_name, c.representative_name, c.phone, c.address,
       c.location, c.notes, c.is_active, c.marketer_id, c.created_at, pr.full_name AS marketer_name,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.customer_id = c.id) AS projects_count,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoiced_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS received_total
     FROM customers c
     LEFT JOIN persons pr ON pr.id = c.marketer_id
     WHERE 1=1 ${where.length ? " AND " + where.join(" AND ") : ""} ${scope.sql}
     ORDER BY c.id DESC`,
    [...params, ...scope.params]
  );
  const tagMap = await tagsForCustomers(pool, rows.map((r) => r.id));
  res.json(rows.map((r) => ({
    ...r,
    tags: tagMap.get(r.id) || [],
    invoiced_total: Number(r.invoiced_total || 0),
    received_total: Number(r.received_total || 0),
    balance: Number(r.invoiced_total || 0) - Number(r.received_total || 0)
  })));
}));

router.get("/api/customers/:id", authRequired, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه مشتری نامعتبر است.");
  const pool = getPool();
  if (!(await canAccessCustomer(req.user, id))) throw forbidden("به پرونده این مشتری دسترسی ندارید.");
  const [rows] = await pool.execute(
    `SELECT c.*, pr.full_name AS marketer_name FROM customers c LEFT JOIN persons pr ON pr.id = c.marketer_id WHERE c.id = ? LIMIT 1`,
    [id]
  );
  if (!rows.length) throw notFound("مشتری پیدا نشد.");
  const customer = rows[0];
  const [tags] = await pool.execute(
    `SELECT t.id, t.title FROM customer_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.customer_id = ? ORDER BY t.title`,
    [id]
  );
  const [projects] = await pool.execute(
    `SELECT p.id, p.code, p.title, p.status, p.archived_at, p.manager_id,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = pm.customer_id AND i.project_id = p.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS project_invoiced,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = pm.customer_id AND pay.project_id = p.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS project_received
     FROM project_members pm JOIN projects p ON p.id = pm.project_id
     WHERE pm.customer_id = ? ORDER BY p.id DESC`,
    [id]
  );
  const [accessUsers] = await pool.execute(
    `SELECT u.id, u.username, u.full_name, ra.granted_at FROM record_access ra JOIN users u ON u.id = ra.user_id
     WHERE ra.entity_type = 'customer' AND ra.entity_id = ? ORDER BY u.full_name`,
    [id]
  );
  const [invoices] = await pool.execute(
    `SELECT i.id, i.number, i.invoice_date, i.total, i.project_id, p.title AS project_title
     FROM invoices i LEFT JOIN projects p ON p.id = i.project_id
     WHERE i.customer_id = ? AND i.doc_type = 'sales' AND i.status = 'issued' ORDER BY i.invoice_date, i.id`,
    [id]
  );
  const [payments] = await pool.execute(
    `SELECT pay.id, pay.amount, pay.method, pay.payment_date, pay.description, pay.cheque_number, pay.cheque_due_date,
       pay.cheque_status, pay.project_id, p.title AS project_title
     FROM payments pay LEFT JOIN projects p ON p.id = pay.project_id
     WHERE pay.customer_id = ? AND pay.direction = 'in' AND ${VALID_PAYMENT} ORDER BY pay.payment_date, pay.id`,
    [id]
  );
  const entries = [];
  for (const inv of invoices) {
    entries.push({ id: `inv-${inv.id}`, date: inv.invoice_date, kind: "invoice", description: `فاکتور فروش ${inv.number || ""}`.trim(), project_title: inv.project_title || null, debit: Number(inv.total || 0), credit: 0 });
  }
  for (const pay of payments) {
    const methodLabels = { cash: "نقد", card_to_card: "کارت به کارت", bank_deposit: "واریز به حساب", cheque: "چک", online: "پرداخت آنلاین" };
    entries.push({ id: `pay-${pay.id}`, date: pay.payment_date, kind: "payment", description: pay.description || `دریافت (${methodLabels[pay.method] || pay.method})`, project_title: pay.project_title || null, debit: 0, credit: Number(pay.amount || 0), cheque_status: pay.cheque_status });
  }
  entries.sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : (a.date < b.date ? -1 : 1)));
  let running = 0;
  for (const e of entries) { running += e.debit - e.credit; e.balance = running; }
  const invoicedTotal = entries.reduce((s, e) => s + e.debit, 0);
  const receivedTotal = entries.reduce((s, e) => s + e.credit, 0);
  const [pendingCheques] = await pool.execute(
    `SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE customer_id = ? AND direction = 'in' AND method = 'cheque' AND cheque_status = 'pending' AND voided_at IS NULL`,
    [id]
  );
  res.json({
    customer,
    tags,
    marketer: customer.marketer_id ? { id: customer.marketer_id, full_name: customer.marketer_name } : null,
    projects: projects.map((p) => ({ ...p, project_balance: Number(p.project_invoiced || 0) - Number(p.project_received || 0) })),
    accessUsers,
    statement: {
      invoicedTotal, receivedTotal, balance: invoicedTotal - receivedTotal,
      pendingChequesTotal: Number(pendingCheques[0].total || 0),
      entries
    }
  });
}));

router.post("/api/customers", authRequired, requirePerm("customers.manage"), asyncRoute(async (req, res) => {
  const p = parseCustomerBody(req.body);
  const pool = getPool();
  const id = await withTransaction(async (conn) => {
    await assertMarketer(conn, p.marketerId);
    const tagIds = await resolveTagIds(conn, p.tagIds, "customer");
    const [result] = await conn.execute(
      `INSERT INTO customers (customer_type, full_name, company_name, representative_name, phone, address, location, notes, marketer_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.customerType, p.fullName, p.companyName, p.representativeName, p.phone || null, p.address || null,
        p.location || null, p.notes || null, p.marketerId, req.user.id]
    );
    const customerId = result.insertId;
    for (const tagId of tagIds) {
      await conn.execute("INSERT IGNORE INTO customer_tags (customer_id, tag_id) VALUES (?, ?)", [customerId, tagId]);
    }
    await conn.execute(
      "INSERT IGNORE INTO record_access (user_id, entity_type, entity_id, granted_by) VALUES (?, 'customer', ?, ?)",
      [req.user.id, customerId, req.user.id]
    );
    await audit(conn, req.user.id, "customer_created", "customer", customerId, { fullName: p.fullName, customerType: p.customerType });
    return customerId;
  });
  res.status(201).json({ id });
}));

router.put("/api/customers/:id", authRequired, requirePerm("customers.manage"), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه مشتری نامعتبر است.");
  const p = parseCustomerBody(req.body);
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT id, full_name FROM customers WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
    if (!rows.length) throw notFound("مشتری پیدا نشد.");
    await assertMarketer(conn, p.marketerId);
    const tagIds = await resolveTagIds(conn, p.tagIds, "customer");
    await conn.execute(
      `UPDATE customers SET customer_type = ?, full_name = ?, company_name = ?, representative_name = ?, phone = ?,
         address = ?, location = ?, notes = ?, marketer_id = ? WHERE id = ?`,
      [p.customerType, p.fullName, p.companyName, p.representativeName, p.phone || null, p.address || null,
        p.location || null, p.notes || null, p.marketerId, id]
    );
    await conn.execute("DELETE FROM customer_tags WHERE customer_id = ?", [id]);
    for (const tagId of tagIds) {
      await conn.execute("INSERT IGNORE INTO customer_tags (customer_id, tag_id) VALUES (?, ?)", [id, tagId]);
    }
    await audit(conn, req.user.id, "customer_updated", "customer", id, { fullName: p.fullName, previousName: rows[0].full_name });
  });
  res.json({ ok: true });
}));

router.post("/api/customers/:id/access", authRequired, asyncRoute(async (req, res) => {
  if (!can(req.user, "customers.manage") && !canManageUsers(req.user)) throw forbidden();
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه مشتری نامعتبر است.");
  const userIds = normalizeIds(req.body.userIds || req.body.userId);
  if (!userIds.length) throw badRequest("کاربری برای دسترسی انتخاب نشده است.");
  const pool = getPool();
  const [cust] = await pool.execute("SELECT id FROM customers WHERE id = ?", [id]);
  if (!cust.length) throw notFound("مشتری پیدا نشد.");
  const ph = userIds.map(() => "?").join(",");
  const [users] = await pool.query(`SELECT id FROM users WHERE id IN (${ph}) AND is_active = 1`, userIds);
  let count = 0;
  for (const u of users) {
    await pool.execute(
      "INSERT IGNORE INTO record_access (user_id, entity_type, entity_id, granted_by) VALUES (?, 'customer', ?, ?)",
      [u.id, id, req.user.id]
    );
    count++;
  }
  await audit(pool, req.user.id, "customer_access_granted", "customer", id, { userIds: users.map((u) => u.id) });
  res.status(201).json({ ok: true, count });
}));

router.delete("/api/customers/:id/access/:userId", authRequired, asyncRoute(async (req, res) => {
  if (!can(req.user, "customers.manage") && !canManageUsers(req.user)) throw forbidden();
  const id = Number(req.params.id);
  const userId = Number(req.params.userId);
  if (!Number.isInteger(id) || !Number.isInteger(userId)) throw badRequest("شناسه نامعتبر است.");
  await getPool().execute(
    "DELETE FROM record_access WHERE user_id = ? AND entity_type = 'customer' AND entity_id = ?",
    [userId, id]
  );
  await audit(getPool(), req.user.id, "customer_access_revoked", "customer", id, { userId });
  res.json({ ok: true });
}));

router.post("/api/customers/bulk-access", authRequired, asyncRoute(async (req, res) => {
  if (!can(req.user, "customers.manage") && !canManageUsers(req.user)) throw forbidden();
  const tagId = optionalInt(req.body.tagId, "برچسب");
  const userIds = normalizeIds(req.body.userIds);
  const action = req.body.action === "revoke" ? "revoke" : "grant";
  if (!tagId) throw badRequest("برچسب را انتخاب کنید.");
  if (!userIds.length) throw badRequest("حداقل یک کاربر را انتخاب کنید.");
  const pool = getPool();
  const [customers] = await pool.execute("SELECT customer_id FROM customer_tags WHERE tag_id = ?", [tagId]);
  if (!customers.length) return res.json({ ok: true, customers: 0, users: userIds.length, links: 0 });
  let links = 0;
  await withTransaction(async (conn) => {
    for (const userId of userIds) {
      for (const row of customers) {
        if (action === "grant") {
          await conn.execute(
            "INSERT IGNORE INTO record_access (user_id, entity_type, entity_id, granted_by) VALUES (?, 'customer', ?, ?)",
            [userId, row.customer_id, req.user.id]
          );
        } else {
          await conn.execute(
            "DELETE FROM record_access WHERE user_id = ? AND entity_type = 'customer' AND entity_id = ?",
            [userId, row.customer_id]
          );
        }
        links++;
      }
    }
  });
  await audit(pool, req.user.id, `customer_bulk_access_${action}`, "tag", tagId, { tagId, userIds, customers: customers.length, action });
  res.json({ ok: true, customers: customers.length, users: userIds.length, links });
}));

module.exports = router;
