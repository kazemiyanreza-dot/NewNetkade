/**
 * Contractor / supplier portal.
 *  - Admin/finance manage contractors, their allowed item catalogue and the invoice workflow.
 *  - Each contractor (linked to a portal user) issues and tracks its own invoices to us and sees its
 *    balance and our payment records.
 * Workflow: draft → pending → approved (we owe) → paid  (or rejected with a reason).
 * Goods invoices convert to a warehouse (stock) entry when approved. Payments are written to the
 * shared `payments` ledger (the main finance module) so nothing here is a parallel book.
 */
const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, forbidden, optionalInt, positiveInt, money,
  tehranToday, parseJson, audit, boolInt
} = require("../helpers");
const { authRequired, requirePerm, requireAnyPerm, can, canAny } = require("../access");
const { saveAttachments, listAttachments, parseAttachmentPayload } = require("../attachments");

const router = express.Router();

const PAY_METHODS = ["cash", "card_to_card", "bank_deposit", "cheque", "online"];
const INV_STATUSES = ["draft", "pending", "approved", "rejected", "paid", "cancelled"];
const KINDS = ["services", "goods", "mixed"];

const isContractorAdmin = (user) => can(user, "contractors.manage") || user.isAdmin;
const canViewContractors = (user) => canAny(user, ["contractors.view", "contractors.manage"]);

async function addInvHistory(conn, invoiceId, userId, eventType, { fromStatus = null, toStatus = null, comment = null, meta = null } = {}) {
  await conn.execute(
    "INSERT INTO contractor_invoice_history (invoice_id, user_id, event_type, from_status, to_status, comment, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [invoiceId, userId || null, clean(eventType, 60) || "event", fromStatus, toStatus, clean(comment, 1000) || null, meta ? JSON.stringify(meta) : null]
  );
}

/* ------------------------------ contractor accounts ------------------------------ */

router.get("/api/contractors", authRequired, requireAnyPerm(["contractors.view", "contractors.manage"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const q = clean(req.query.q, 100);
  const where = [];
  const params = [];
  if (q) { where.push("(c.title LIKE ? OR c.phone LIKE ? OR c.national_id LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(
    `SELECT c.*, u.username AS portal_username, u.full_name AS portal_name,
       COALESCE((SELECT SUM(ci.total) FROM contractor_invoices ci WHERE ci.contractor_id = c.id AND ci.status = 'approved'), 0) AS balance_debt,
       COALESCE((SELECT SUM(ci.total) FROM contractor_invoices ci WHERE ci.contractor_id = c.id AND ci.status = 'pending'), 0) AS pending_total,
       COALESCE((SELECT SUM(ci.total) FROM contractor_invoices ci WHERE ci.contractor_id = c.id AND ci.status = 'paid'), 0) AS paid_total,
       COALESCE((SELECT COUNT(*) FROM contractor_invoices ci WHERE ci.contractor_id = c.id), 0) AS invoices_count
     FROM contractors c
     LEFT JOIN users u ON u.id = c.user_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY c.is_active DESC, c.title`,
    params
  );
  const totals = {
    contractors: rows.length,
    totalDebt: rows.reduce((s, r) => s + Number(r.balance_debt || 0), 0),
    totalPending: rows.reduce((s, r) => s + Number(r.pending_total || 0), 0),
    totalPaid: rows.reduce((s, r) => s + Number(r.paid_total || 0), 0)
  };
  res.json({ contractors: rows, totals });
}));

async function ensureContractorPerson(conn, { title, kind, phone, address, actorId }) {
  const [ins] = await conn.execute(
    "INSERT INTO persons (person_type, full_name, phone, address, is_supplier, is_contractor, created_by) VALUES ('natural', ?, ?, ?, ?, 1, ?)",
    [title, phone || null, address || null, kind === "goods" ? 1 : 0, actorId || null]
  );
  return ins.insertId;
}

router.post("/api/contractors", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 190);
  if (!title) throw badRequest("نام پیمانکار / تأمین‌کننده الزامی است.");
  const kind = ["services", "goods", "both"].includes(req.body.kind) ? req.body.kind : "services";
  const phone = clean(req.body.phone, 30);
  const nationalId = clean(req.body.nationalId, 20);
  const address = clean(req.body.address, 500);
  const notes = clean(req.body.notes, 1000);
  const userId = optionalInt(req.body.userId, "کاربر پنل");
  const personIdIn = optionalInt(req.body.personId, "شخص");
  const id = await withTransaction(async (conn) => {
    if (userId) {
      const [u] = await conn.execute("SELECT id FROM users WHERE id = ? AND is_active = 1 LIMIT 1", [userId]);
      if (!u.length) throw badRequest("کاربر پنل انتخاب‌شده پیدا نشد.");
    }
    const personId = personIdIn || await ensureContractorPerson(conn, { title, kind, phone, address, actorId: req.user.id });
    const [ins] = await conn.execute(
      `INSERT INTO contractors (user_id, person_id, title, kind, phone, national_id, address, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId || null, personId, title, kind, phone || null, nationalId || null, address || null, notes || null, req.user.id]
    );
    await audit(conn, req.user.id, "contractor_created", "contractor", ins.insertId, { title, kind });
    return ins.insertId;
  });
  res.status(201).json({ ok: true, id });
}));

router.put("/api/contractors/:id", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پیمانکار");
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT * FROM contractors WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) throw notFound("پیمانکار پیدا نشد.");
    const c = rows[0];
    const title = req.body.title === undefined ? c.title : clean(req.body.title, 190);
    if (!title) throw badRequest("نام پیمانکار الزامی است.");
    const kind = req.body.kind === undefined ? c.kind : (["services", "goods", "both"].includes(req.body.kind) ? req.body.kind : c.kind);
    const userId = req.body.userId === undefined ? c.user_id : (req.body.userId === "" || req.body.userId === null ? null : positiveInt(req.body.userId, "کاربر پنل"));
    const isActive = req.body.isActive === undefined ? Number(c.is_active) : boolInt(req.body.isActive, 0);
    if (userId) {
      const [u] = await conn.execute("SELECT id FROM users WHERE id = ? AND is_active = 1 LIMIT 1", [userId]);
      if (!u.length) throw badRequest("کاربر پنل انتخاب‌شده پیدا نشد.");
      const [dup] = await conn.execute("SELECT id FROM contractors WHERE user_id = ? AND id <> ? LIMIT 1", [userId, id]);
      if (dup.length) throw badRequest("این کاربر قبلاً به پیمانکار دیگری متصل شده است.");
    }
    await conn.execute(
      `UPDATE contractors SET title = ?, kind = ?, phone = ?, national_id = ?, address = ?, notes = ?, user_id = ?, is_active = ? WHERE id = ?`,
      [title, kind, clean(req.body.phone, 30) || c.phone, clean(req.body.nationalId, 20) || c.national_id,
       clean(req.body.address, 500) || c.address, clean(req.body.notes, 1000) || c.notes, userId, isActive, id]
    );
    if (c.person_id) {
      await conn.execute(
        "UPDATE persons SET full_name = ?, phone = ?, address = ?, is_supplier = ?, is_contractor = 1 WHERE id = ?",
        [title, clean(req.body.phone, 30) || c.phone, clean(req.body.address, 500) || c.address, kind === "goods" ? 1 : 0, c.person_id]
      );
    }
    await audit(conn, req.user.id, "contractor_updated", "contractor", id, { title, kind });
  });
  res.json({ ok: true });
}));

router.delete("/api/contractors/:id", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پیمانکار");
  const pool = getPool();
  const [[cnt]] = await pool.execute("SELECT COUNT(*) AS c FROM contractor_invoices WHERE contractor_id = ?", [id]);
  if (Number(cnt.c || 0) > 0) throw badRequest("برای این پیمانکار فاکتور ثبت شده است؛ به‌جای حذف، آن را غیرفعال کنید.");
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT id FROM contractors WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) throw notFound("پیمانکار پیدا نشد.");
    await conn.execute("DELETE FROM contractor_items WHERE contractor_id = ?", [id]);
    await conn.execute("DELETE FROM contractors WHERE id = ?", [id]);
    await audit(conn, req.user.id, "contractor_deleted", "contractor", id, {});
  });
  res.json({ ok: true });
}));

/* ------------------------------ allowed item catalogue ------------------------------ */

router.get("/api/contractor-items", authRequired, requireAnyPerm(["contractors.view", "contractors.manage"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const contractorId = optionalInt(req.query.contractorId, "پیمانکار");
  const where = [];
  const params = [];
  if (contractorId) { where.push("(ci.contractor_id IS NULL OR ci.contractor_id = ?)"); params.push(contractorId); }
  const [rows] = await pool.query(
    `SELECT ci.*, p.name AS product_name, c.title AS contractor_title
     FROM contractor_items ci
     LEFT JOIN products p ON p.id = ci.product_id
     LEFT JOIN contractors c ON c.id = ci.contractor_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY ci.sort_order, ci.id`,
    params
  );
  res.json({ items: rows });
}));

router.post("/api/contractor-items", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 190);
  if (!title) throw badRequest("عنوان قلم الزامی است.");
  const kind = req.body.kind === "good" ? "good" : "service";
  const unit = clean(req.body.unit, 30);
  const defaultPrice = money(req.body.defaultPrice || 0, { label: "قیمت پیش‌فرض" });
  const productId = optionalInt(req.body.productId, "کالا");
  const contractorId = optionalInt(req.body.contractorId, "پیمانکار");
  const id = await withTransaction(async (conn) => {
    if (productId) {
      const [p] = await conn.execute("SELECT id FROM products WHERE id = ? LIMIT 1", [productId]);
      if (!p.length) throw badRequest("کالای انتخاب‌شده پیدا نشد.");
    }
    const [ins] = await conn.execute(
      `INSERT INTO contractor_items (contractor_id, title, kind, unit, default_price, product_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [contractorId || null, title, kind, unit || null, defaultPrice, productId || null, req.user.id]
    );
    await audit(conn, req.user.id, "contractor_item_created", "contractor_item", ins.insertId, { title, kind });
    return ins.insertId;
  });
  res.status(201).json({ ok: true, id });
}));

router.put("/api/contractor-items/:id", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه قلم");
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT * FROM contractor_items WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) throw notFound("قلم پیدا نشد.");
    const it = rows[0];
    const title = req.body.title === undefined ? it.title : clean(req.body.title, 190);
    if (!title) throw badRequest("عنوان قلم الزامی است.");
    const kind = req.body.kind === undefined ? it.kind : (req.body.kind === "good" ? "good" : "service");
    const defaultPrice = req.body.defaultPrice === undefined ? Number(it.default_price) : money(req.body.defaultPrice, { label: "قیمت پیش‌فرض" });
    const isActive = req.body.isActive === undefined ? Number(it.is_active) : boolInt(req.body.isActive, 0);
    await conn.execute(
      "UPDATE contractor_items SET title = ?, kind = ?, unit = ?, default_price = ?, is_active = ?, sort_order = ? WHERE id = ?",
      [title, kind, clean(req.body.unit, 30) || it.unit, defaultPrice, isActive,
       Number.isFinite(Number(req.body.sortOrder)) ? Math.trunc(Number(req.body.sortOrder)) : it.sort_order, id]
    );
    await audit(conn, req.user.id, "contractor_item_updated", "contractor_item", id, { title, kind });
  });
  res.json({ ok: true });
}));

router.delete("/api/contractor-items/:id", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه قلم");
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT id FROM contractor_items WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) throw notFound("قلم پیدا نشد.");
    await conn.execute("DELETE FROM contractor_items WHERE id = ?", [id]);
    await audit(conn, req.user.id, "contractor_item_deleted", "contractor_item", id, {});
  });
  res.json({ ok: true });
}));

/* ------------------------------ invoice helpers ------------------------------ */

function normalizeItems(raw) {
  const list = Array.isArray(raw) ? raw.slice(0, 200) : [];
  const items = [];
  for (const it of list) {
    if (!it) continue;
    const title = clean(it.title, 190);
    if (!title) continue;
    const kind = it.kind === "good" ? "good" : "service";
    const unit = clean(it.unit, 30) || null;
    const quantityRaw = Number(it.quantity);
    const quantity = Number.isFinite(quantityRaw) && quantityRaw > 0 ? Math.round(quantityRaw * 1000) / 1000 : 1;
    const unitPrice = money(it.unitPrice || 0, { label: "قیمت واحد" });
    if (unitPrice < 0) throw badRequest("قیمت واحد نمی‌تواند منفی باشد.");
    const itemId = optionalInt(it.itemId, "قلم مجاز");
    const productId = optionalInt(it.productId, "کالا");
    const lineTotal = Math.round(quantity * unitPrice * 100) / 100;
    items.push({ itemId, productId, title, kind, unit, quantity, unitPrice, lineTotal });
  }
  if (!items.length) throw badRequest("حداقل یک ردیف معتبر وارد کنید.");
  return items;
}

function kindOf(items) {
  const hasGood = items.some((i) => i.kind === "good");
  const hasService = items.some((i) => i.kind === "service");
  return hasGood && hasService ? "mixed" : hasGood ? "goods" : "services";
}

async function replaceItems(conn, invoiceId, items) {
  await conn.execute("DELETE FROM contractor_invoice_items WHERE invoice_id = ?", [invoiceId]);
  let subtotal = 0;
  for (const it of items) {
    await conn.execute(
      `INSERT INTO contractor_invoice_items (invoice_id, item_id, title, kind, unit, quantity, unit_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [invoiceId, it.itemId || null, it.title, it.kind, it.unit, it.quantity, it.unitPrice, it.lineTotal]
    );
    subtotal += it.lineTotal;
  }
  subtotal = Math.round(subtotal * 100) / 100;
  await conn.execute("UPDATE contractor_invoices SET subtotal = ?, total = ? WHERE id = ?", [subtotal, subtotal, invoiceId]);
  return subtotal;
}

async function createInvoice(conn, { contractorId, actorId, title, kind, notes, invoiceDate, items, files = [], projectId = null }) {
  const [c] = await conn.execute("SELECT id, kind, person_id FROM contractors WHERE id = ? AND is_active = 1 LIMIT 1", [contractorId]);
  if (!c.length) throw badRequest("پیمانکار انتخاب‌شده پیدا نشد یا غیرفعال است.");
  projectId = optionalInt(projectId, "پروژه");
  if (projectId) {
    const [p] = await conn.execute("SELECT id FROM projects WHERE id = ? LIMIT 1", [projectId]);
    if (!p.length) throw badRequest("پروژه انتخاب‌شده پیدا نشد.");
  }
  const normalized = normalizeItems(items);
  const derivedKind = kindOf(normalized);
  const [ins] = await conn.execute(
    `INSERT INTO contractor_invoices (contractor_id, project_id, kind, status, title, notes, invoice_date, created_by)
     VALUES (?, ?, ?, 'draft', ?, ?, ?, ?)`,
    [contractorId, projectId || null, derivedKind, clean(title, 190) || null, clean(notes, 1000) || null, /^\d{4}-\d{2}-\d{2}$/.test(String(invoiceDate || "")) ? invoiceDate : tehranToday(), actorId]
  );
  const invoiceId = ins.insertId;
  await conn.execute("UPDATE contractor_invoices SET number = ? WHERE id = ?", [`CI-${String(invoiceId).padStart(6, "0")}`, invoiceId]);
  const total = await replaceItems(conn, invoiceId, normalized);
  if (files.length) {
    await saveAttachments(conn, { scope: "contractor_invoice", refId: invoiceId, kind: "invoice", createdBy: actorId, files });
  }
  await addInvHistory(conn, invoiceId, actorId, "created", { toStatus: "draft", comment: "فاکتور ایجاد شد", meta: { total } });
  return { invoiceId, total };
}

/** Persist any newly uploaded invoice attachments onto an existing invoice (edit path). */
async function saveInvoiceAttachments(conn, invoiceId, actorId, body) {
  const files = parseAttachmentPayload(body || {});
  if (!files.length) return;
  await saveAttachments(conn, { scope: "contractor_invoice", refId: invoiceId, kind: "invoice", createdBy: actorId, files });
}

async function loadInvoice(db, id) {
  const [rows] = await db.execute(
    `SELECT ci.*, c.title AS contractor_title, c.kind AS contractor_kind, c.person_id AS contractor_person_id, c.user_id AS contractor_user_id,
       p.title AS project_title,
       dc.full_name AS decided_by_name, pc.full_name AS paid_by_name, cc.full_name AS created_by_name
     FROM contractor_invoices ci
     LEFT JOIN contractors c ON c.id = ci.contractor_id
     LEFT JOIN projects p ON p.id = ci.project_id
     LEFT JOIN users dc ON dc.id = ci.decided_by
     LEFT JOIN users pc ON pc.id = ci.paid_by
     LEFT JOIN users cc ON cc.id = ci.created_by
     WHERE ci.id = ? LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

/** Validate an optional project reference, returning its id or null. */
async function validateProject(conn, raw) {
  const id = optionalInt(raw, "پروژه");
  if (!id) return null;
  const [p] = await conn.execute("SELECT id FROM projects WHERE id = ? LIMIT 1", [id]);
  if (!p.length) throw badRequest("پروژه انتخاب‌شده پیدا نشد.");
  return id;
}

/* ------------------------------ invoice workflow (admin / finance) ------------------------------ */

router.get("/api/contractor-invoices", authRequired, requireAnyPerm(["contractors.view", "contractors.manage"]), asyncRoute(async (req, res) => {
  const pool = getPool();
  const where = [];
  const params = [];
  const status = INV_STATUSES.includes(String(req.query.status || "")) ? String(req.query.status) : "";
  if (status) { where.push("ci.status = ?"); params.push(status); }
  const contractorId = optionalInt(req.query.contractorId, "پیمانکار");
  if (contractorId) { where.push("ci.contractor_id = ?"); params.push(contractorId); }
  const q = clean(req.query.q, 100);
  if (q) { where.push("(ci.number LIKE ? OR ci.title LIKE ? OR c.title LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || "")) ? String(req.query.from) : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || "")) ? String(req.query.to) : "";
  if (from) { where.push("COALESCE(ci.invoice_date, DATE(ci.created_at)) >= ?"); params.push(from); }
  if (to) { where.push("COALESCE(ci.invoice_date, DATE(ci.created_at)) <= ?"); params.push(to); }
  const perPage = [20, 50, 100].includes(Number(req.query.perPage)) ? Number(req.query.perPage) : 20;
  let page = Math.max(1, Math.trunc(Number(req.query.page) || 1));
  const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS c FROM contractor_invoices ci LEFT JOIN contractors c ON c.id = ci.contractor_id ${whereSql}`,
    params
  );
  const total = Number(countRow.c || 0);
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  if (page > pageCount) page = pageCount;
  const [rows] = await pool.query(
    `SELECT ci.id, ci.contractor_id, ci.project_id, ci.number, ci.kind, ci.status, ci.title, ci.subtotal, ci.total, ci.invoice_date,
       ci.submitted_at, ci.decided_at, ci.paid_at, ci.created_at, c.title AS contractor_title,
       (SELECT COUNT(*) FROM contractor_invoice_items i WHERE i.invoice_id = ci.id) AS items_count
     FROM contractor_invoices ci LEFT JOIN contractors c ON c.id = ci.contractor_id
     ${whereSql}
     ORDER BY COALESCE(ci.invoice_date, DATE(ci.created_at)) DESC, ci.id DESC
     LIMIT ? OFFSET ?`,
    [...params, perPage, (page - 1) * perPage]
  );
  const [[agg]] = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN ci.status = 'pending' THEN ci.total ELSE 0 END), 0) AS pending_total,
       COALESCE(SUM(CASE WHEN ci.status = 'approved' THEN ci.total ELSE 0 END), 0) AS approved_total,
       COALESCE(SUM(CASE WHEN ci.status = 'paid' THEN ci.total ELSE 0 END), 0) AS paid_total
     FROM contractor_invoices ci LEFT JOIN contractors c ON c.id = ci.contractor_id ${whereSql}`,
    params
  );
  res.json({
    rows, total, page, perPage, pageCount,
    totals: { pendingTotal: Number(agg.pending_total || 0), approvedTotal: Number(agg.approved_total || 0), paidTotal: Number(agg.paid_total || 0) }
  });
}));

router.get("/api/contractor-invoices/:id(\\d+)", authRequired, requireAnyPerm(["contractors.view", "contractors.manage"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const pool = getPool();
  const invoice = await loadInvoice(pool, id);
  if (!invoice) throw notFound("فاکتور پیدا نشد.");
  const [items] = await pool.execute("SELECT * FROM contractor_invoice_items WHERE invoice_id = ? ORDER BY id", [id]);
  const [history] = await pool.execute(
    `SELECT h.*, u.full_name AS user_name FROM contractor_invoice_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.invoice_id = ? ORDER BY h.id DESC LIMIT 200`,
    [id]
  );
  const attachments = await listAttachments(pool, "contractor_invoice", id);
  const manage = isContractorAdmin(req.user);
  res.json({
    invoice, items, history: history.map((h) => ({ ...h, meta: parseJson(h.meta, null) })), attachments,
    actions: {
      canEdit: manage && invoice.status === "draft",
      canSend: manage && invoice.status === "draft",
      canApprove: manage && invoice.status === "pending",
      canReject: manage && invoice.status === "pending",
      canPay: can(req.user, "contractors.manage") && invoice.status === "approved",
      canAttach: manage
    }
  });
}));

router.post("/api/contractor-invoices", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const contractorId = positiveInt(req.body.contractorId, "پیمانکار");
  const result = await withTransaction((conn) => createInvoice(conn, {
    contractorId, actorId: req.user.id, title: req.body.title, kind: req.body.kind,
    notes: req.body.notes, invoiceDate: req.body.invoiceDate, items: req.body.items,
    files: parseAttachmentPayload(req.body || {}), projectId: req.body.projectId
  }));
  res.status(201).json({ ok: true, ...result });
}));

router.put("/api/contractor-invoices/:id(\\d+)", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "draft") throw badRequest("فقط فاکتورهای پیش‌نویس قابل ویرایش هستند.");
    const items = req.body.items === undefined ? null : normalizeItems(req.body.items);
    await conn.execute(
      "UPDATE contractor_invoices SET title = ?, notes = ?, kind = ?, invoice_date = ? WHERE id = ?",
      [clean(req.body.title, 190) || invoice.title, clean(req.body.notes, 1000) || invoice.notes,
       items ? kindOf(items) : invoice.kind,
       /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.invoiceDate || "")) ? req.body.invoiceDate : invoice.invoice_date, id]
    );
    if (items) {
      const total = await replaceItems(conn, id, items);
      await addInvHistory(conn, id, req.user.id, "edited", { comment: "فاکتور ویرایش شد", meta: { total } });
    }
    await saveInvoiceAttachments(conn, id, req.user.id, req.body);
    if (req.body.projectId !== undefined) {
      const projectId = await validateProject(conn, req.body.projectId);
      await conn.execute("UPDATE contractor_invoices SET project_id = ? WHERE id = ?", [projectId, id]);
    }
    await audit(conn, req.user.id, "contractor_invoice_updated", "contractor_invoice", id, {});
  });
  res.json({ ok: true });
}));

router.post("/api/contractor-invoices/:id(\\d+)/send", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "draft") throw badRequest("فقط فاکتور پیش‌نویس قابل ارسال است.");
    await conn.execute("UPDATE contractor_invoices SET status = 'pending', submitted_at = NOW() WHERE id = ?", [id]);
    await addInvHistory(conn, id, req.user.id, "submitted", { fromStatus: "draft", toStatus: "pending", comment: "فاکتور برای بررسی ارسال شد" });
    await audit(conn, req.user.id, "contractor_invoice_sent", "contractor_invoice", id, {});
  });
  res.json({ ok: true });
}));

// Post the goods side of an invoice into the warehouse (idempotent via warehouse_posted).
async function postWarehouse(conn, invoice, actorId) {
  if (Number(invoice.warehouse_posted)) return 0;
  const [items] = await conn.execute("SELECT * FROM contractor_invoice_items WHERE invoice_id = ? AND kind = 'good'", [invoice.id]);
  let posted = 0;
  for (const it of items) {
    if (!it.product_id) continue;
    await conn.execute(
      `INSERT INTO stock_movements (product_id, project_id, invoice_id, purchase_id, person_id, movement_type, quantity, unit_cost, description, movement_date, created_by, reference_type)
       VALUES (?, NULL, NULL, NULL, ?, 'in', ?, ?, ?, ?, ?, 'contractor_invoice')`,
      [it.product_id, invoice.contractor_person_id || null, it.quantity, it.unit_price,
       `فاکتور پیمانکار ${invoice.number || ""} — ${it.title}`.slice(0, 500), invoice.invoice_date || tehranToday(), actorId]
    );
    posted += 1;
  }
  await conn.execute("UPDATE contractor_invoices SET warehouse_posted = 1 WHERE id = ?", [invoice.id]);
  return posted;
}

router.post("/api/contractor-invoices/:id(\\d+)/approve", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const note = clean(req.body.note, 1000);
  const posted = await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "pending") throw badRequest("فقط فاکتورهای در انتظار بررسی قابل تأیید هستند.");
    const projectId = req.body.projectId !== undefined && req.body.projectId !== null && req.body.projectId !== ""
      ? await validateProject(conn, req.body.projectId)
      : (invoice.project_id || null);
    await conn.execute("UPDATE contractor_invoices SET status = 'approved', project_id = ?, decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ?", [projectId, req.user.id, note || null, id]);
    const count = await postWarehouse(conn, invoice, req.user.id);
    await addInvHistory(conn, id, req.user.id, "approved", { fromStatus: "pending", toStatus: "approved", comment: note || "فاکتور تأیید شد (بدهی ما به پیمانکار)", meta: { warehouse_posted: count, project_id: projectId } });
    await audit(conn, req.user.id, "contractor_invoice_approved", "contractor_invoice", id, { total: Number(invoice.total || 0), warehouse_posted: count, project_id: projectId });
    return count;
  });
  res.json({ ok: true, warehousePosted: posted });
}));

router.post("/api/contractor-invoices/:id(\\d+)/reject", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const reason = clean(req.body.reason, 1000);
  if (reason.length < 3) throw badRequest("دلیل رد فاکتور را بنویسید.");
  await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "pending") throw badRequest("فقط فاکتورهای در انتظار بررسی قابل رد هستند.");
    await conn.execute("UPDATE contractor_invoices SET status = 'rejected', decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ?", [req.user.id, reason, id]);
    await addInvHistory(conn, id, req.user.id, "rejected", { fromStatus: "pending", toStatus: "rejected", comment: reason });
    await audit(conn, req.user.id, "contractor_invoice_rejected", "contractor_invoice", id, { reason });
  });
  res.json({ ok: true });
}));

router.post("/api/contractor-invoices/:id(\\d+)/pay", authRequired, requirePerm("contractors.manage"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const method = PAY_METHODS.includes(req.body.method) ? req.body.method : "cash";
  const paidOn = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.date || "")) ? String(req.body.date) : tehranToday();
  const note = clean(req.body.note, 500);
  const files = Array.isArray(req.body.attachments) ? req.body.attachments.filter((f) => f && f.data) : [];
  let paymentId = null;
  await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "approved") throw badRequest("فقط فاکتورهای تأییدشده قابل پرداخت هستند.");
    const amount = req.body.amount === undefined || req.body.amount === "" ? Number(invoice.total || 0) : money(req.body.amount, { label: "مبلغ پرداخت" });
    if (amount <= 0) throw badRequest("مبلغ پرداخت معتبر نیست.");
    const description = clean(`پرداخت فاکتور پیمانکار ${invoice.number || `#${id}`} — ${invoice.contractor_title || ""}`, 500);
    const [pay] = await conn.execute(
      `INSERT INTO payments (direction, customer_id, person_id, project_id, invoice_id, amount, method, category_id, payment_date, description, created_by)
       VALUES ('out', NULL, ?, NULL, NULL, ?, ?, (SELECT id FROM payment_categories WHERE title = 'پرداخت به پیمانکار / تأمین‌کننده' LIMIT 1), ?, ?, ?)`,
      [invoice.contractor_person_id || null, amount, method, paidOn, description, req.user.id]
    );
    paymentId = pay.insertId;
    await conn.execute("UPDATE contractor_invoices SET status = 'paid', paid_at = NOW(), paid_by = ?, payment_id = ?, payment_note = ? WHERE id = ?", [req.user.id, paymentId, note || null, id]);
    if (files.length) {
      await saveAttachments(conn, { scope: "contractor_invoice", refId: id, kind: "payment", createdBy: req.user.id, files });
    }
    await addInvHistory(conn, id, req.user.id, "paid", { fromStatus: "approved", toStatus: "paid", comment: note || "پرداخت انجام شد", meta: { amount, method, payment_id: paymentId } });
    await audit(conn, req.user.id, "contractor_invoice_paid", "contractor_invoice", id, { amount, method, payment_id: paymentId });
  });
  res.json({ ok: true, paymentId });
}));

/* ------------------------------ contractor portal (own data only) ------------------------------ */

async function portalContractor(db, user) {
  const [rows] = await db.execute("SELECT * FROM contractors WHERE user_id = ? LIMIT 1", [user.id]);
  if (!rows.length) throw forbidden("حساب شما به هیچ پیمانکار/تأمین‌کننده‌ای متصل نیست. با مدیر سیستم تماس بگیرید.");
  return rows[0];
}

async function contractorBalance(db, contractorId) {
  const [[row]] = await db.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'approved' THEN total ELSE 0 END), 0) AS debt,
       COALESCE(SUM(CASE WHEN status = 'pending' THEN total ELSE 0 END), 0) AS pending,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN total ELSE 0 END), 0) AS paid
     FROM contractor_invoices WHERE contractor_id = ?`,
    [contractorId]
  );
  return { debt: Number(row.debt || 0), pending: Number(row.pending || 0), paid: Number(row.paid || 0) };
}

router.get("/api/contractor/portal", authRequired, requirePerm("contractor.portal"), asyncRoute(async (req, res) => {
  const pool = getPool();
  const contractor = await portalContractor(pool, req.user);
  const balance = await contractorBalance(pool, contractor.id);
  const [items] = await pool.execute(
    "SELECT id, title, kind, unit, default_price FROM contractor_items WHERE is_active = 1 AND (contractor_id IS NULL OR contractor_id = ?) ORDER BY sort_order, id",
    [contractor.id]
  );
  const [invoices] = await pool.execute(
    `SELECT id, number, kind, status, title, total, project_id, invoice_date, submitted_at, decided_at, decision_note, paid_at, created_at
     FROM contractor_invoices WHERE contractor_id = ? ORDER BY id DESC LIMIT 500`,
    [contractor.id]
  );
  const [payments] = await pool.execute(
    `SELECT p.id, p.amount, p.method, p.payment_date, p.description, ci.number AS invoice_number
     FROM contractor_invoices ci JOIN payments p ON p.id = ci.payment_id
     WHERE ci.contractor_id = ? ORDER BY p.payment_date DESC, p.id DESC LIMIT 500`,
    [contractor.id]
  );
  res.json({
    contractor: { id: contractor.id, title: contractor.title, kind: contractor.kind, phone: contractor.phone, national_id: contractor.national_id, address: contractor.address },
    balance, items, invoices, payments
  });
}));

router.post("/api/contractor/portal/invoices", authRequired, requirePerm("contractor.portal"), asyncRoute(async (req, res) => {
  const pool = getPool();
  const contractor = await portalContractor(pool, req.user);
  const result = await withTransaction((conn) => createInvoice(conn, {
    contractorId: contractor.id, actorId: req.user.id, title: req.body.title,
    notes: req.body.notes, invoiceDate: req.body.invoiceDate, items: req.body.items,
    files: parseAttachmentPayload(req.body || {}), projectId: req.body.projectId
  }));
  res.status(201).json({ ok: true, ...result });
}));

router.put("/api/contractor/portal/invoices/:id(\\d+)", authRequired, requirePerm("contractor.portal"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const pool = getPool();
  const contractor = await portalContractor(pool, req.user);
  await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice || Number(invoice.contractor_id) !== Number(contractor.id)) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "draft") throw badRequest("فقط پیش‌نویس‌ها قابل ویرایش هستند.");
    const items = req.body.items === undefined ? null : normalizeItems(req.body.items);
    await conn.execute(
      "UPDATE contractor_invoices SET title = ?, notes = ?, kind = ?, invoice_date = ? WHERE id = ?",
      [clean(req.body.title, 190) || invoice.title, clean(req.body.notes, 1000) || invoice.notes,
       items ? kindOf(items) : invoice.kind,
       /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.invoiceDate || "")) ? req.body.invoiceDate : invoice.invoice_date, id]
    );
    if (items) await replaceItems(conn, id, items);
    await saveInvoiceAttachments(conn, id, req.user.id, req.body);
    if (req.body.projectId !== undefined) {
      const projectId = await validateProject(conn, req.body.projectId);
      await conn.execute("UPDATE contractor_invoices SET project_id = ? WHERE id = ?", [projectId, id]);
    }
    await addInvHistory(conn, id, req.user.id, "edited", { comment: "فاکتور توسط پیمانکار ویرایش شد" });
  });
  res.json({ ok: true });
}));

router.post("/api/contractor/portal/invoices/:id(\\d+)/send", authRequired, requirePerm("contractor.portal"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const pool = getPool();
  const contractor = await portalContractor(pool, req.user);
  await withTransaction(async (conn) => {
    const invoice = await loadInvoice(conn, id);
    if (!invoice || Number(invoice.contractor_id) !== Number(contractor.id)) throw notFound("فاکتور پیدا نشد.");
    if (invoice.status !== "draft") throw badRequest("فقط پیش‌نویس‌ها قابل ارسال هستند.");
    await conn.execute("UPDATE contractor_invoices SET status = 'pending', submitted_at = NOW() WHERE id = ?", [id]);
    await addInvHistory(conn, id, req.user.id, "submitted", { fromStatus: "draft", toStatus: "pending", comment: "فاکتور توسط پیمانکار ارسال شد" });
  });
  res.json({ ok: true });
}));

router.get("/api/contractor/portal/invoices/:id(\\d+)", authRequired, requirePerm("contractor.portal"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه فاکتور");
  const pool = getPool();
  const contractor = await portalContractor(pool, req.user);
  const invoice = await loadInvoice(pool, id);
  if (!invoice || Number(invoice.contractor_id) !== Number(contractor.id)) throw notFound("فاکتور پیدا نشد.");
  const [items] = await pool.execute("SELECT * FROM contractor_invoice_items WHERE invoice_id = ? ORDER BY id", [id]);
  const [history] = await pool.execute(
    `SELECT h.*, u.full_name AS user_name FROM contractor_invoice_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.invoice_id = ? ORDER BY h.id DESC LIMIT 200`,
    [id]
  );
  const attachments = await listAttachments(pool, "contractor_invoice", id);
  res.json({ invoice, items, history: history.map((h) => ({ ...h, meta: parseJson(h.meta, null) })), attachments });
}));

module.exports = router;
