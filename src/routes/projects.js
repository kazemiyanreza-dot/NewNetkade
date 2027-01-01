const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, forbidden, optionalInt, positiveInt, normalizeIds,
  parseDate, optionalDate, tehranToday, boolInt, parseJson, audit, addProjectHistory
} = require("../helpers");
const {
  authRequired, requirePerm, can, projectScope, canAccessProject, canManageUsers
} = require("../access");

const router = express.Router();
const VALID_PAYMENT = "pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')";

function canManageProject(user, project) {
  return can(user, "projects.manage") || Number(project.manager_id) === Number(user.id);
}

async function loadProjectOr404(id) {
  const [rows] = await getPool().execute("SELECT * FROM projects WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) throw notFound("پروژه پیدا نشد.");
  return rows[0];
}

async function isTeamMember(user, project) {
  if (canManageProject(user, project)) return true;
  const [rows] = await getPool().execute(
    "SELECT 1 FROM project_users WHERE project_id = ? AND user_id = ? LIMIT 1",
    [project.id, user.id]
  );
  return rows.length > 0;
}

async function resolveTagIds(db, tagIds) {
  const ids = normalizeIds(tagIds);
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(",");
  const [rows] = await db.query(`SELECT id FROM tags WHERE scope = 'project' AND id IN (${ph})`, ids);
  return rows.map((r) => r.id);
}

function parseCoord(value, existingValue, min, max, label) {
  if (value === undefined) return existingValue === undefined ? null : existingValue;
  if (value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw badRequest(`${label} نامعتبر است.`);
  return Math.round(n * 1e7) / 1e7;
}

function parseProjectBody(body, existing = null) {
  const title = clean(body.title, 190);
  if (!title) throw badRequest("عنوان پروژه الزامی است.");
  const location = clean(body.location, 500);
  const centralOffice = clean(body.centralOffice, 190);
  const latitude = parseCoord(body.latitude, existing ? existing.latitude : null, -90, 90, "عرض جغرافیایی");
  const longitude = parseCoord(body.longitude, existing ? existing.longitude : null, -180, 180, "طول جغرافیایی");
  if ((latitude === null) !== (longitude === null)) throw badRequest("موقعیت نقشه باید هر دو مقدار عرض و طول جغرافیایی را داشته باشد.");
  const notes = clean(body.notes, 4000);
  const managerId = optionalInt(body.managerId, "مسئول پروژه");
  const startDate = body.startDate ? parseDate(body.startDate, { label: "تاریخ شروع" }) : (existing ? existing.start_date : tehranToday());
  const endDate = body.endDate ? optionalDate(body.endDate, "تاریخ پایان") : (existing ? existing.end_date : null);
  return {
    title, location, centralOffice: centralOffice || null, latitude, longitude, notes, managerId, startDate, endDate,
    tagIds: normalizeIds(body.tagIds),
    customerIds: Array.isArray(body.customerIds) ? normalizeIds(body.customerIds) : null,
    userIds: Array.isArray(body.userIds) ? normalizeIds(body.userIds) : null
  };
}

async function assertActiveUser(db, userId, label = "کاربر") {
  const [rows] = await db.execute("SELECT id FROM users WHERE id = ? AND is_active = 1 LIMIT 1", [userId]);
  if (!rows.length) throw badRequest(`${label} انتخاب‌شده پیدا نشد یا غیرفعال است.`);
}

router.get("/api/projects", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const archivedParam = req.query.archived;
  const archived = archivedParam === "1" || archivedParam === "archived" || archivedParam === "true" ? "archived" : archivedParam === "all" ? "all" : "active";
  const q = clean(req.query.q, 100);
  const tagId = optionalInt(req.query.tag, "شناسه برچسب");
  const scope = projectScope(req.user, "p");
  const where = [];
  const params = [];
  if (archived === "active") where.push("p.archived_at IS NULL");
  else if (archived === "archived") where.push("p.archived_at IS NOT NULL");
  if (q) { where.push("(p.title LIKE ? OR p.code LIKE ? OR p.location LIKE ? OR p.central_office LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  if (tagId) { where.push("EXISTS (SELECT 1 FROM project_tags pt WHERE pt.project_id = p.id AND pt.tag_id = ?)"); params.push(tagId); }
  const [rows] = await pool.query(
    `SELECT p.id, p.code, p.title, p.location, p.central_office, p.latitude, p.longitude, p.status, p.start_date, p.end_date, p.notes, p.manager_id,
       p.archived_at, p.created_by, p.created_at, p.updated_at,
       mu.full_name AS manager_name, cu.full_name AS creator_name,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS customer_count,
       (SELECT COUNT(*) FROM project_users pu WHERE pu.project_id = p.id) AS team_count,
       (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN ('new','waiting','in_progress','returned')) AS open_tasks,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.project_id = p.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoice_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = p.id AND pay.direction = 'out' AND ${VALID_PAYMENT}), 0) AS out_payments,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = p.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS received_total,
       COALESCE((SELECT SUM(sm.quantity * sm.unit_cost) FROM stock_movements sm
         JOIN invoices i ON i.id = sm.invoice_id AND i.doc_type = 'sales' AND i.status = 'issued'
         WHERE sm.project_id = p.id AND sm.invoice_id IS NOT NULL AND sm.movement_type = 'out'), 0) AS cogs,
       COALESCE((SELECT SUM(ci.total) FROM contractor_invoices ci WHERE ci.project_id = p.id AND ci.status IN ('approved','paid')), 0) AS contractor_cost
     FROM projects p
     LEFT JOIN users mu ON mu.id = p.manager_id
     LEFT JOIN users cu ON cu.id = p.created_by
     WHERE 1=1 ${where.length ? " AND " + where.join(" AND ") : ""} ${scope.sql}
     ORDER BY p.id DESC`,
    [...params, ...scope.params]
  );
  const ids = rows.map((r) => r.id);
  const tagMap = new Map();
  if (ids.length) {
    const [tagRows] = await pool.query(
      `SELECT pt.project_id, t.id, t.title FROM project_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.project_id IN (${ids.map(() => "?").join(",")}) ORDER BY t.title`,
      ids
    );
    for (const r of tagRows) {
      if (!tagMap.has(r.project_id)) tagMap.set(r.project_id, []);
      tagMap.get(r.project_id).push({ id: r.id, title: r.title });
    }
  }
  res.json(rows.map((r) => {
    const invoiceTotal = Number(r.invoice_total || 0);
    const outPayments = Number(r.out_payments || 0);
    const cogs = Number(r.cogs || 0);
    const contractorCost = Number(r.contractor_cost || 0);
    return {
      ...r,
      latitude: r.latitude === null || r.latitude === undefined ? null : Number(r.latitude),
      longitude: r.longitude === null || r.longitude === undefined ? null : Number(r.longitude),
      tags: tagMap.get(r.id) || [],
      invoice_total: invoiceTotal,
      out_payments: outPayments,
      cogs,
      contractor_cost: contractorCost,
      received_total: Number(r.received_total || 0),
      profit: invoiceTotal - outPayments - cogs - contractorCost
    };
  }));
}));

router.get("/api/projects/:id", authRequired, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه پروژه نامعتبر است.");
  if (!(await canAccessProject(req.user, id))) throw forbidden("به این پروژه دسترسی ندارید.");
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT p.*, mu.full_name AS manager_name, cu.full_name AS creator_name
     FROM projects p LEFT JOIN users mu ON mu.id = p.manager_id LEFT JOIN users cu ON cu.id = p.created_by
     WHERE p.id = ? LIMIT 1`,
    [id]
  );
  if (!rows.length) throw notFound("پروژه پیدا نشد.");
  const project = rows[0];
  const [tags] = await pool.execute(
    "SELECT t.id, t.title FROM project_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.project_id = ? ORDER BY t.title",
    [id]
  );
  const [customers] = await pool.execute(
    `SELECT c.id, c.full_name, c.customer_type, c.company_name, c.representative_name, c.phone, pm.joined_at,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.project_id = pm.project_id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS project_invoiced,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.project_id = pm.project_id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS project_received,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS total_invoiced,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS total_received
     FROM project_members pm JOIN customers c ON c.id = pm.customer_id
     WHERE pm.project_id = ? ORDER BY c.full_name`,
    [id]
  );
  const [team] = await pool.execute(
    `SELECT u.id, u.username, u.full_name, u.role, pu.added_at FROM project_users pu JOIN users u ON u.id = pu.user_id
     WHERE pu.project_id = ? ORDER BY u.full_name`,
    [id]
  );
  const [accessUsers] = await pool.execute(
    `SELECT u.id, u.username, u.full_name, ra.granted_at FROM record_access ra JOIN users u ON u.id = ra.user_id
     WHERE ra.entity_type = 'project' AND ra.entity_id = ? ORDER BY u.full_name`,
    [id]
  );
  const [history] = await pool.execute(
    `SELECT ph.id, ph.event_type, ph.details, ph.created_at, ph.user_id, u.full_name AS user_name
     FROM project_history ph LEFT JOIN users u ON u.id = ph.user_id
     WHERE ph.project_id = ? ORDER BY ph.id DESC LIMIT 200`,
    [id]
  );
  const [tasks] = await pool.execute(
    `SELECT t.id, t.title, t.status, t.priority, t.due_date, t.assignee_id, t.created_by, t.created_at, t.completed_at,
       u.full_name AS assignee_name, cu.full_name AS creator_name
     FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id LEFT JOIN users cu ON cu.id = t.created_by
     WHERE t.project_id = ? ORDER BY t.id DESC LIMIT 100`,
    [id]
  );
  const [messages] = await pool.execute(
    `SELECT m.id, m.user_id, m.body, m.mentions, m.created_at, u.full_name AS user_name
     FROM project_messages m LEFT JOIN users u ON u.id = m.user_id
     WHERE m.project_id = ? ORDER BY m.id DESC LIMIT 200`,
    [id]
  );
  const [attachments] = await pool.execute(
    `SELECT a.id, a.title, a.file_name, a.mime_type, a.size_bytes, a.user_id, a.created_at, u.full_name AS user_name
     FROM project_attachments a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.project_id = ? ORDER BY a.id DESC`,
    [id]
  );
  const [summaryRows] = await pool.execute(
    `SELECT
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.project_id = ? AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoice_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = ? AND pay.direction = 'out' AND ${VALID_PAYMENT}), 0) AS out_payments,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id = ? AND pay.direction = 'in' AND ${VALID_PAYMENT}), 0) AS received_total,
       COALESCE((SELECT SUM(sm.quantity * sm.unit_cost) FROM stock_movements sm
         JOIN invoices i ON i.id = sm.invoice_id AND i.doc_type = 'sales' AND i.status = 'issued'
         WHERE sm.project_id = ? AND sm.invoice_id IS NOT NULL AND sm.movement_type = 'out'), 0) AS cogs,
       COALESCE((SELECT SUM(ci.total) FROM contractor_invoices ci WHERE ci.project_id = ? AND ci.status IN ('approved','paid')), 0) AS contractor_cost`,
    [id, id, id, id, id]
  );
  const s = summaryRows[0];
  const invoiceTotal = Number(s.invoice_total || 0);
  const outPayments = Number(s.out_payments || 0);
  const cogs = Number(s.cogs || 0);
  const contractorCost = Number(s.contractor_cost || 0);
  project.latitude = project.latitude === null || project.latitude === undefined ? null : Number(project.latitude);
  project.longitude = project.longitude === null || project.longitude === undefined ? null : Number(project.longitude);
  res.json({
    project: { ...project, canManage: canManageProject(req.user, project), isTeam: await isTeamMember(req.user, project) },
    tags,
    customers: customers.map((c) => ({
      ...c,
      project_invoiced: Number(c.project_invoiced || 0),
      project_received: Number(c.project_received || 0),
      project_balance: Number(c.project_invoiced || 0) - Number(c.project_received || 0),
      total_balance: Number(c.total_invoiced || 0) - Number(c.total_received || 0)
    })),
    team,
    accessUsers,
    history: history.map((h) => ({ ...h, details: parseJson(h.details, null) })),
    tasks,
    messages: messages.reverse().map((m) => ({ ...m, mentions: parseJson(m.mentions, []) || [] })),
    attachments,
    summary: {
      invoice_total: invoiceTotal, out_payments: outPayments, cogs,
      contractor_cost: contractorCost,
      received_total: Number(s.received_total || 0),
      profit: invoiceTotal - outPayments - cogs - contractorCost
    }
  });
}));

router.post("/api/projects", authRequired, requirePerm("projects.manage"), asyncRoute(async (req, res) => {
  const p = parseProjectBody(req.body);
  const managerId = p.managerId || req.user.id;
  const status = req.body.status === "completed" ? "completed" : "in_progress";
  const id = await withTransaction(async (conn) => {
    await assertActiveUser(conn, managerId, "مسئول پروژه");
    const tagIds = await resolveTagIds(conn, p.tagIds);
    const [result] = await conn.execute(
      `INSERT INTO projects (title, location, central_office, latitude, longitude, status, start_date, end_date, notes, manager_id, created_by, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${status === "completed" ? "NOW()" : "NULL"})`,
      [p.title, p.location || null, p.centralOffice, p.latitude, p.longitude, status, p.startDate, p.endDate, p.notes || null, managerId, req.user.id]
    );
    const projectId = result.insertId;
    await conn.execute("UPDATE projects SET code = CONCAT('P-', LPAD(id, 6, '0')) WHERE id = ? AND (code IS NULL OR code = '')", [projectId]);
    for (const tagId of tagIds) {
      await conn.execute("INSERT IGNORE INTO project_tags (project_id, tag_id) VALUES (?, ?)", [projectId, tagId]);
    }
    if (p.customerIds && p.customerIds.length) {
      const ph = p.customerIds.map(() => "?").join(",");
      const [custs] = await conn.query(`SELECT id, full_name FROM customers WHERE id IN (${ph})`, p.customerIds);
      for (const c of custs) {
        await conn.execute("INSERT IGNORE INTO project_members (project_id, customer_id, added_by) VALUES (?, ?, ?)", [projectId, c.id, req.user.id]);
        await addProjectHistory(conn, projectId, req.user.id, "customer_added", { customer_id: c.id, name: c.full_name });
      }
    }
    if (p.userIds && p.userIds.length) {
      const ph = p.userIds.map(() => "?").join(",");
      const [users] = await conn.query(`SELECT id, full_name FROM users WHERE id IN (${ph}) AND is_active = 1`, p.userIds);
      for (const u of users) {
        await conn.execute("INSERT IGNORE INTO project_users (project_id, user_id, added_by) VALUES (?, ?, ?)", [projectId, u.id, req.user.id]);
        await addProjectHistory(conn, projectId, req.user.id, "user_added", { user_id: u.id, name: u.full_name });
      }
    }
    await conn.execute(
      "INSERT IGNORE INTO record_access (user_id, entity_type, entity_id, granted_by) VALUES (?, 'project', ?, ?)",
      [req.user.id, projectId, req.user.id]
    );
    await addProjectHistory(conn, projectId, req.user.id, "created", { title: p.title, manager_id: managerId, status, central_office: p.centralOffice });
    await audit(conn, req.user.id, "project_created", "project", projectId, { title: p.title });
    return projectId;
  });
  res.status(201).json({ id });
}));

router.put("/api/projects/:id", authRequired, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه پروژه نامعتبر است.");
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT * FROM projects WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
    if (!rows.length) throw notFound("پروژه پیدا نشد.");
    const existing = rows[0];
    if (!canManageProject(req.user, existing)) throw forbidden("اجازه ویرایش این پروژه را ندارید.");
    const p = parseProjectBody(req.body, existing);
    const managerId = p.managerId || existing.manager_id || req.user.id;
    await assertActiveUser(conn, managerId, "مسئول پروژه");
    const tagIds = await resolveTagIds(conn, p.tagIds);
    await conn.execute(
      `UPDATE projects SET title = ?, location = ?, central_office = ?, latitude = ?, longitude = ?, notes = ?, manager_id = ?, start_date = ?, end_date = ? WHERE id = ?`,
      [p.title, p.location || null, p.centralOffice, p.latitude, p.longitude, p.notes || null, managerId, p.startDate, p.endDate, id]
    );
    await conn.execute("DELETE FROM project_tags WHERE project_id = ?", [id]);
    for (const tagId of tagIds) {
      await conn.execute("INSERT IGNORE INTO project_tags (project_id, tag_id) VALUES (?, ?)", [id, tagId]);
    }
    if (p.customerIds) {
      const [current] = await conn.execute("SELECT customer_id FROM project_members WHERE project_id = ?", [id]);
      const currentIds = current.map((r) => r.customer_id);
      const toAdd = p.customerIds.filter((cid) => !currentIds.includes(cid));
      const toRemove = currentIds.filter((cid) => !p.customerIds.includes(cid));
      for (const cid of toRemove) {
        await conn.execute("DELETE FROM project_members WHERE project_id = ? AND customer_id = ?", [id, cid]);
        await addProjectHistory(conn, id, req.user.id, "customer_removed", { customer_id: cid });
      }
      for (const cid of toAdd) {
        const [c] = await conn.execute("SELECT id, full_name FROM customers WHERE id = ?", [cid]);
        if (!c.length) continue;
        await conn.execute("INSERT IGNORE INTO project_members (project_id, customer_id, added_by) VALUES (?, ?, ?)", [id, cid, req.user.id]);
        await addProjectHistory(conn, id, req.user.id, "customer_added", { customer_id: cid, name: c[0].full_name });
      }
    }
    if (p.userIds) {
      const [current] = await conn.execute("SELECT user_id FROM project_users WHERE project_id = ?", [id]);
      const currentIds = current.map((r) => r.user_id);
      const toAdd = p.userIds.filter((uid) => !currentIds.includes(uid));
      const toRemove = currentIds.filter((uid) => !p.userIds.includes(uid));
      for (const uid of toRemove) {
        await conn.execute("DELETE FROM project_users WHERE project_id = ? AND user_id = ?", [id, uid]);
        await addProjectHistory(conn, id, req.user.id, "user_removed", { user_id: uid });
      }
      for (const uid of toAdd) {
        const [u] = await conn.execute("SELECT id, full_name FROM users WHERE id = ? AND is_active = 1", [uid]);
        if (!u.length) continue;
        await conn.execute("INSERT IGNORE INTO project_users (project_id, user_id, added_by) VALUES (?, ?, ?)", [id, uid, req.user.id]);
        await addProjectHistory(conn, id, req.user.id, "user_added", { user_id: uid, name: u[0].full_name });
      }
    }
    const changes = { title: p.title, central_office: p.centralOffice, location: p.location || null };
    if ((existing.central_office || null) !== (p.centralOffice || null)) changes.central_office_changed = { from: existing.central_office || null, to: p.centralOffice || null };
    if ((existing.location || null) !== (p.location || null)) changes.location_changed = { from: existing.location || null, to: p.location || null };
    if (Number(existing.latitude) !== Number(p.latitude) || Number(existing.longitude) !== Number(p.longitude)) changes.location_on_map_changed = true;
    await addProjectHistory(conn, id, req.user.id, "updated", changes);
    await audit(conn, req.user.id, "project_updated", "project", id, { title: p.title });
  });
  res.json({ ok: true });
}));

router.post("/api/projects/:id/status", authRequired, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body.status === "completed" ? "completed" : req.body.status === "in_progress" ? "in_progress" : null;
  if (!status) throw badRequest("وضعیت پروژه معتبر نیست.");
  const pool = getPool();
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project)) throw forbidden("اجازه تغییر وضعیت این پروژه را ندارید.");
  if (project.status === status && ((status === "completed" && project.archived_at) || (status === "in_progress" && !project.archived_at))) {
    return res.json({ ok: true });
  }
  await withTransaction(async (conn) => {
    if (status === "completed") {
      await conn.execute("UPDATE projects SET status = 'completed', archived_at = NOW(), end_date = COALESCE(end_date, ?) WHERE id = ?", [tehranToday(), id]);
    } else {
      await conn.execute("UPDATE projects SET status = 'in_progress', archived_at = NULL, end_date = NULL WHERE id = ?", [id]);
    }
    await addProjectHistory(conn, id, req.user.id, "status_changed", { from: project.status, to: status, archived: status === "completed" });
    await audit(conn, req.user.id, status === "completed" ? "project_archived" : "project_reopened", "project", id, { from: project.status, to: status });
  });
  res.json({ ok: true });
}));

router.post("/api/projects/:id/customers", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const customerId = positiveInt(req.body.customerId, "شناسه مشتری");
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project)) throw forbidden();
  const pool = getPool();
  const [cust] = await pool.execute("SELECT id, full_name FROM customers WHERE id = ?", [customerId]);
  if (!cust.length) throw notFound("مشتری پیدا نشد.");
  const [result] = await pool.execute(
    "INSERT IGNORE INTO project_members (project_id, customer_id, added_by) VALUES (?, ?, ?)",
    [id, customerId, req.user.id]
  );
  if (result.affectedRows) await addProjectHistory(pool, id, req.user.id, "customer_added", { customer_id: customerId, name: cust[0].full_name });
  res.status(201).json({ ok: true });
}));

router.delete("/api/projects/:id/customers/:customerId", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const customerId = positiveInt(req.params.customerId, "شناسه مشتری");
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project)) throw forbidden();
  await getPool().execute("DELETE FROM project_members WHERE project_id = ? AND customer_id = ?", [id, customerId]);
  await addProjectHistory(getPool(), id, req.user.id, "customer_removed", { customer_id: customerId });
  res.json({ ok: true });
}));

router.post("/api/projects/:id/users", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const userId = positiveInt(req.body.userId, "شناسه کاربر");
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project)) throw forbidden();
  const pool = getPool();
  await assertActiveUser(pool, userId);
  const [result] = await pool.execute(
    "INSERT IGNORE INTO project_users (project_id, user_id, added_by) VALUES (?, ?, ?)",
    [id, userId, req.user.id]
  );
  if (result.affectedRows) await addProjectHistory(pool, id, req.user.id, "user_added", { user_id: userId });
  res.status(201).json({ ok: true });
}));

router.delete("/api/projects/:id/users/:userId", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const userId = positiveInt(req.params.userId, "شناسه کاربر");
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project)) throw forbidden();
  await getPool().execute("DELETE FROM project_users WHERE project_id = ? AND user_id = ?", [id, userId]);
  await addProjectHistory(getPool(), id, req.user.id, "user_removed", { user_id: userId });
  res.json({ ok: true });
}));

router.post("/api/projects/:id/access", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project) && !canManageUsers(req.user)) throw forbidden();
  const userIds = normalizeIds(req.body.userIds || req.body.userId);
  if (!userIds.length) throw badRequest("کاربری انتخاب نشده است.");
  const pool = getPool();
  let count = 0;
  for (const userId of userIds) {
    const [u] = await pool.execute("SELECT id FROM users WHERE id = ? AND is_active = 1", [userId]);
    if (!u.length) continue;
    await pool.execute(
      "INSERT IGNORE INTO record_access (user_id, entity_type, entity_id, granted_by) VALUES (?, 'project', ?, ?)",
      [userId, id, req.user.id]
    );
    count++;
  }
  await addProjectHistory(pool, id, req.user.id, "access_granted", { userIds });
  await audit(pool, req.user.id, "project_access_granted", "project", id, { userIds });
  res.status(201).json({ ok: true, count });
}));

router.delete("/api/projects/:id/access/:userId", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const userId = positiveInt(req.params.userId, "شناسه کاربر");
  const project = await loadProjectOr404(id);
  if (!canManageProject(req.user, project) && !canManageUsers(req.user)) throw forbidden();
  await getPool().execute("DELETE FROM record_access WHERE user_id = ? AND entity_type = 'project' AND entity_id = ?", [userId, id]);
  await addProjectHistory(getPool(), id, req.user.id, "access_revoked", { user_id: userId });
  res.json({ ok: true });
}));

router.post("/api/projects/bulk-access", authRequired, asyncRoute(async (req, res) => {
  if (!can(req.user, "projects.manage") && !canManageUsers(req.user)) throw forbidden();
  const tagId = optionalInt(req.body.tagId, "برچسب");
  const userIds = normalizeIds(req.body.userIds);
  const action = req.body.action === "revoke" ? "revoke" : "grant";
  if (!tagId) throw badRequest("برچسب را انتخاب کنید.");
  if (!userIds.length) throw badRequest("حداقل یک کاربر را انتخاب کنید.");
  const pool = getPool();
  const [projects] = await pool.execute("SELECT project_id FROM project_tags WHERE tag_id = ?", [tagId]);
  if (!projects.length) return res.json({ ok: true, projects: 0, users: userIds.length, links: 0 });
  let links = 0;
  await withTransaction(async (conn) => {
    for (const userId of userIds) {
      for (const row of projects) {
        if (action === "grant") {
          await conn.execute(
            "INSERT IGNORE INTO record_access (user_id, entity_type, entity_id, granted_by) VALUES (?, 'project', ?, ?)",
            [userId, row.project_id, req.user.id]
          );
        } else {
          await conn.execute(
            "DELETE FROM record_access WHERE user_id = ? AND entity_type = 'project' AND entity_id = ?",
            [userId, row.project_id]
          );
        }
        links++;
      }
    }
  });
  await audit(pool, req.user.id, `project_bulk_access_${action}`, "tag", tagId, { tagId, userIds, projects: projects.length, action });
  res.json({ ok: true, projects: projects.length, users: userIds.length, links });
}));

router.get("/api/projects/:id/history", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  if (!(await canAccessProject(req.user, id))) throw forbidden();
  const [rows] = await getPool().execute(
    `SELECT ph.id, ph.event_type, ph.details, ph.created_at, ph.user_id, u.full_name AS user_name
     FROM project_history ph LEFT JOIN users u ON u.id = ph.user_id WHERE ph.project_id = ? ORDER BY ph.id DESC LIMIT 300`,
    [id]
  );
  res.json(rows.map((r) => ({ ...r, details: parseJson(r.details, null) })));
}));

router.get("/api/projects/:id/messages", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  if (!(await canAccessProject(req.user, id))) throw forbidden();
  const [rows] = await getPool().execute(
    `SELECT m.id, m.user_id, m.body, m.mentions, m.created_at, u.full_name AS user_name
     FROM project_messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.id ASC LIMIT 500`,
    [id]
  );
  res.json(rows.map((m) => ({ ...m, mentions: parseJson(m.mentions, []) || [] })));
}));

router.post("/api/projects/:id/messages", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const project = await loadProjectOr404(id);
  if (!(await isTeamMember(req.user, project))) throw forbidden("فقط مسئول یا اعضای تیم پروژه می‌توانند پیام ثبت کنند.");
  const body = clean(req.body.body, 2000);
  if (!body) throw badRequest("متن پیام را وارد کنید.");
  let mentions = normalizeIds(req.body.mentions);
  if (mentions.length) {
    const ph = mentions.map(() => "?").join(",");
    const [users] = await getPool().query(`SELECT id FROM users WHERE id IN (${ph}) AND is_active = 1`, mentions);
    mentions = users.map((u) => u.id);
  }
  const [result] = await getPool().execute(
    "INSERT INTO project_messages (project_id, user_id, body, mentions) VALUES (?, ?, ?, ?)",
    [id, req.user.id, body, mentions.length ? JSON.stringify(mentions) : null]
  );
  await addProjectHistory(getPool(), id, req.user.id, "message", { message_id: result.insertId, excerpt: body.slice(0, 120), mentions });
  res.status(201).json({ id: result.insertId });
}));

router.get("/api/projects/:id/attachments", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  if (!(await canAccessProject(req.user, id))) throw forbidden();
  const [rows] = await getPool().execute(
    `SELECT a.id, a.title, a.file_name, a.mime_type, a.size_bytes, a.user_id, a.created_at, u.full_name AS user_name
     FROM project_attachments a LEFT JOIN users u ON u.id = a.user_id WHERE a.project_id = ? ORDER BY a.id DESC`,
    [id]
  );
  res.json(rows);
}));

router.post("/api/projects/:id/attachments", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const project = await loadProjectOr404(id);
  if (!(await isTeamMember(req.user, project))) throw forbidden("فقط مسئول یا اعضای تیم پروژه می‌توانند فایل پیوست کنند.");
  const fileName = clean(req.body.fileName, 255);
  const title = clean(req.body.title, 190);
  const mimeType = clean(req.body.mimeType, 120) || "application/octet-stream";
  const dataBase64 = String(req.body.dataBase64 || "");
  if (!fileName) throw badRequest("نام فایل الزامی است.");
  const cleanedBase64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
  const buffer = Buffer.from(cleanedBase64, "base64");
  if (!buffer.length) throw badRequest("فایل خالی یا نامعتبر است.");
  if (buffer.length > 8 * 1024 * 1024) throw badRequest("حجم فایل نباید بیشتر از ۸ مگابایت باشد.");
  const [result] = await getPool().execute(
    "INSERT INTO project_attachments (project_id, user_id, title, file_name, mime_type, size_bytes, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [id, req.user.id, title || null, fileName, mimeType, buffer.length, buffer]
  );
  await addProjectHistory(getPool(), id, req.user.id, "attachment_added", { attachment_id: result.insertId, file_name: fileName, size: buffer.length });
  await audit(getPool(), req.user.id, "attachment_uploaded", "project", id, { file_name: fileName, size: buffer.length });
  res.status(201).json({ id: result.insertId });
}));

router.get("/api/projects/:id/attachments/:attachmentId/download", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const attachmentId = positiveInt(req.params.attachmentId, "شناسه پیوست");
  if (!(await canAccessProject(req.user, id))) throw forbidden();
  const [rows] = await getPool().execute(
    "SELECT file_name, mime_type, content FROM project_attachments WHERE id = ? AND project_id = ? LIMIT 1",
    [attachmentId, id]
  );
  if (!rows.length) throw notFound("پیوست پیدا نشد.");
  const a = rows[0];
  res.setHeader("Content-Type", a.mime_type || "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(a.file_name)}`);
  res.send(a.content);
}));

router.delete("/api/projects/:id/attachments/:attachmentId", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پروژه");
  const attachmentId = positiveInt(req.params.attachmentId, "شناسه پیوست");
  const project = await loadProjectOr404(id);
  const [rows] = await getPool().execute("SELECT id, user_id, file_name FROM project_attachments WHERE id = ? AND project_id = ?", [attachmentId, id]);
  if (!rows.length) throw notFound("پیوست پیدا نشد.");
  if (!canManageProject(req.user, project) && Number(rows[0].user_id) !== Number(req.user.id)) throw forbidden();
  await getPool().execute("DELETE FROM project_attachments WHERE id = ?", [attachmentId]);
  await addProjectHistory(getPool(), id, req.user.id, "attachment_removed", { attachment_id: attachmentId, file_name: rows[0].file_name });
  res.json({ ok: true });
}));

module.exports = router;
