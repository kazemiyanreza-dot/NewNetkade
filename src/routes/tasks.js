const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, forbidden, optionalInt, positiveInt,
  parseDate, tehranToday, audit, addTaskHistory, addProjectHistory
} = require("../helpers");
const {
  authRequired, requirePerm, can, canAccessProject, canViewAllTasks, canViewReports
} = require("../access");

const router = express.Router();
const OPEN = ["new", "waiting", "in_progress", "returned"];
const PRIORITIES = ["low", "normal", "high", "urgent"];
const OPEN_SQL = "('new','waiting','in_progress','returned')";

async function loadTask(db, id, forUpdate = false) {
  const [rows] = await db.execute(
    `SELECT t.*, a.full_name AS assignee_name, c.full_name AS creator_name, cu.full_name AS customer_name,
       p.title AS project_title
     FROM tasks t JOIN users a ON a.id = t.assignee_id JOIN users c ON c.id = t.created_by
     LEFT JOIN customers cu ON cu.id = t.customer_id LEFT JOIN projects p ON p.id = t.project_id
     WHERE t.id = ? LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
    [id]
  );
  if (!rows.length) throw notFound("وظیفه پیدا نشد.");
  return rows[0];
}

async function canViewTask(user, task) {
  if (user.isAdmin || can(user, "tasks.view_all")) return true;
  if (Number(task.assignee_id) === Number(user.id) || Number(task.created_by) === Number(user.id)) return true;
  if (task.project_id && await canAccessProject(user, task.project_id)) return true;
  return false;
}

router.get("/api/tasks/counts", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const today = tehranToday();
  const [[mine]] = await pool.execute(
    `SELECT COUNT(*) AS open_count,
       COALESCE(SUM(CASE WHEN due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_count,
       COALESCE(SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END), 0) AS in_progress_count,
       COALESCE(SUM(CASE WHEN status IN ('new','waiting') THEN 1 ELSE 0 END), 0) AS pending_count
     FROM tasks WHERE assignee_id = ? AND status IN ${OPEN_SQL}`,
    [today, req.user.id]
  );
  const result = {
    openAssigned: Number(mine.open_count || 0),
    overdueAssigned: Number(mine.overdue_count || 0),
    inProgressAssigned: Number(mine.in_progress_count || 0),
    pendingAssigned: Number(mine.pending_count || 0)
  };
  if (canViewAllTasks(req.user)) {
    const [[all]] = await pool.execute(
      `SELECT COUNT(*) AS open_count,
         COALESCE(SUM(CASE WHEN due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_count
       FROM tasks WHERE status IN ${OPEN_SQL}`,
      [today]
    );
    result.openAll = Number(all.open_count || 0);
    result.overdueAll = Number(all.overdue_count || 0);
  }
  res.json(result);
}));

router.get("/api/tasks", authRequired, asyncRoute(async (req, res) => {
  const pool = getPool();
  const scope = ["inbox", "sent", "all", "project"].includes(req.query.scope) ? req.query.scope : "inbox";
  const where = [];
  const params = [];
  if (scope === "inbox") { where.push("t.assignee_id = ?"); params.push(req.user.id); }
  else if (scope === "sent") { where.push("t.created_by = ?"); params.push(req.user.id); }
  else if (scope === "project") {
    const projectId = positiveInt(req.query.projectId, "پروژه");
    if (!(await canAccessProject(req.user, projectId))) throw forbidden("به این پروژه دسترسی ندارید.");
    where.push("t.project_id = ?"); params.push(projectId);
  } else if (scope === "all") {
    if (!canViewAllTasks(req.user)) throw forbidden("مشاهده همه کارتابل‌ها به مجوز ویژه نیاز دارد.");
  }
  if (["new", "waiting", "in_progress", "returned", "done", "cancelled"].includes(req.query.status)) {
    where.push("t.status = ?"); params.push(req.query.status);
  }
  if (req.query.overdue === "1") {
    where.push("t.due_date IS NOT NULL AND t.due_date < ? AND t.status IN " + OPEN_SQL);
    params.push(tehranToday());
  }
  const q = clean(req.query.q, 100);
  if (q) { where.push("(t.title LIKE ? OR t.description LIKE ?)"); params.push(`%${q}%`, `%${q}%`); }
  const assigneeId = optionalInt(req.query.assigneeId, "ارجاع‌شونده");
  const projectId = optionalInt(req.query.projectId, "پروژه");
  const customerId = optionalInt(req.query.customerId, "مشتری");
  if (assigneeId && scope !== "inbox") { where.push("t.assignee_id = ?"); params.push(assigneeId); }
  if (projectId && scope !== "project") { where.push("t.project_id = ?"); params.push(projectId); }
  if (customerId) { where.push("t.customer_id = ?"); params.push(customerId); }
  const [rows] = await pool.query(
    `SELECT t.id, t.title, t.description, t.customer_id, t.project_id, t.created_by, t.assignee_id, t.priority,
       t.due_date, t.status, t.viewed_at, t.started_at, t.completed_at, t.reviewed_at, t.created_at, t.updated_at,
       a.full_name AS assignee_name, c.full_name AS creator_name, cu.full_name AS customer_name, p.title AS project_title,
       COALESCE((SELECT SUM(tl.duration_seconds) FROM task_time_logs tl WHERE tl.task_id = t.id), 0) AS duration_seconds
     FROM tasks t
     JOIN users a ON a.id = t.assignee_id
     JOIN users c ON c.id = t.created_by
     LEFT JOIN customers cu ON cu.id = t.customer_id
     LEFT JOIN projects p ON p.id = t.project_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY FIELD(t.status, 'new','returned','waiting','in_progress','done','cancelled'), t.id DESC
     LIMIT 400`,
    params
  );
  const today = tehranToday();
  res.json(rows.map((t) => ({
    ...t,
    duration_seconds: Number(t.duration_seconds || 0),
    is_overdue: Boolean(t.due_date && t.due_date < today && OPEN.includes(t.status))
  })));
}));

router.get("/api/tasks/:id", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه وظیفه");
  const pool = getPool();
  let task = await loadTask(pool, id);
  if (!(await canViewTask(req.user, task))) throw forbidden("به این وظیفه دسترسی ندارید.");
  if (Number(task.assignee_id) === Number(req.user.id)) {
    const isFirstView = !task.viewed_at;
    if (isFirstView) {
      await pool.execute("UPDATE tasks SET viewed_at = NOW() WHERE id = ? AND viewed_at IS NULL", [id]);
      await addTaskHistory(pool, id, req.user.id, "viewed", { comment: "مشاهده وظیفه توسط مجری" });
    }
    const [logs] = await pool.execute("SELECT id FROM task_time_logs WHERE task_id = ? AND user_id = ? LIMIT 1", [id, req.user.id]);
    if (!logs.length) {
      await pool.execute(
        "INSERT INTO task_time_logs (task_id, user_id, viewed_at, started_at) VALUES (?, ?, NOW(), CASE WHEN ? = 'in_progress' THEN NOW() ELSE NULL END)",
        [id, req.user.id, task.status]
      );
      if (task.status === "in_progress" && !task.started_at) {
        await pool.execute("UPDATE tasks SET started_at = NOW() WHERE id = ? AND started_at IS NULL", [id]);
        await task;
      }
    } else if (isFirstView) {
      await pool.execute("UPDATE task_time_logs SET viewed_at = COALESCE(viewed_at, NOW()) WHERE task_id = ? AND user_id = ?", [id, req.user.id]);
    }
    task = await loadTask(pool, id);
  }
  const [history] = await pool.execute(
    `SELECT th.id, th.user_id, th.event_type, th.from_status, th.to_status, th.comment, th.created_at, u.full_name AS user_name
     FROM task_history th LEFT JOIN users u ON u.id = th.user_id WHERE th.task_id = ? ORDER BY th.id DESC LIMIT 200`,
    [id]
  );
  const [timeLogs] = await pool.execute(
    `SELECT tl.id, tl.user_id, tl.viewed_at, tl.started_at, tl.ended_at, tl.duration_seconds, u.full_name AS user_name
     FROM task_time_logs tl JOIN users u ON u.id = tl.user_id WHERE tl.task_id = ? ORDER BY tl.id`,
    [id]
  );
  res.json({
    task: { ...task, duration_seconds: timeLogs.reduce((s, l) => s + Number(l.duration_seconds || 0), 0) },
    history,
    timeLogs: timeLogs.map((l) => ({ ...l, duration_seconds: Number(l.duration_seconds || 0) }))
  });
}));

router.post("/api/tasks", authRequired, requirePerm("tasks.manage"), asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 190);
  const description = clean(req.body.description, 2000);
  const assigneeId = positiveInt(req.body.assigneeId, "ارجاع‌شونده");
  const priority = PRIORITIES.includes(req.body.priority) ? req.body.priority : "normal";
  const dueDate = req.body.dueDate ? parseDate(req.body.dueDate, { label: "مهلت انجام" }) : null;
  const customerId = optionalInt(req.body.customerId, "مشتری");
  const projectId = optionalInt(req.body.projectId, "پروژه");
  if (!title) throw badRequest("عنوان وظیفه الزامی است.");
  if (!description) throw badRequest("شرح وظیفه الزامی است.");
  const pool = getPool();
  const [assignee] = await pool.execute("SELECT id, full_name FROM users WHERE id = ? AND is_active = 1", [assigneeId]);
  if (!assignee.length) throw badRequest("کاربر ارجاع‌شونده پیدا نشد یا غیرفعال است.");
  if (customerId) {
    const [c] = await pool.execute("SELECT id FROM customers WHERE id = ?", [customerId]);
    if (!c.length) throw badRequest("مشتری انتخاب‌شده پیدا نشد.");
  }
  if (projectId) {
    const [p] = await pool.execute("SELECT id, title FROM projects WHERE id = ?", [projectId]);
    if (!p.length) throw badRequest("پروژه انتخاب‌شده پیدا نشد.");
  }
  const id = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      `INSERT INTO tasks (title, description, customer_id, project_id, created_by, assignee_id, priority, due_date, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
      [title, description, customerId, projectId, req.user.id, assigneeId, priority, dueDate]
    );
    await addTaskHistory(conn, result.insertId, req.user.id, "created", { toStatus: "new", comment: `ارجاع به ${assignee[0].full_name}` });
    if (projectId) {
      await addProjectHistory(conn, projectId, req.user.id, "task_created", { task_id: result.insertId, title, assignee_id: assigneeId, assignee_name: assignee[0].full_name });
    }
    await audit(conn, req.user.id, "task_created", "task", result.insertId, { title, assigneeId, priority, projectId, customerId });
    return result.insertId;
  });
  res.status(201).json({ id });
}));

router.post("/api/tasks/:id/status", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه وظیفه");
  const target = req.body.status;
  if (!["in_progress", "waiting", "done"].includes(target)) throw badRequest("وضعیت انتخابی معتبر نیست.");
  const comment = clean(req.body.comment, 1000);
  await withTransaction(async (conn) => {
    const task = await loadTask(conn, id, true);
    const isAssignee = Number(task.assignee_id) === Number(req.user.id);
    if (!isAssignee && !req.user.isAdmin) throw forbidden("فقط ارجاع‌شونده می‌تواند وضعیت انجام وظیفه را تغییر دهد.");
    if (["done", "cancelled"].includes(task.status)) {
      if (task.status === target) return;
      throw badRequest(task.status === "done" ? "این وظیفه بسته شده است؛ برای بازگشت، بازبین باید آن را باز کند." : "وظیفه لغوشده قابل تغییر نیست.");
    }
    if (target === "in_progress") {
      await conn.execute(
        `UPDATE tasks SET status = 'in_progress', viewed_at = COALESCE(viewed_at, NOW()), started_at = COALESCE(started_at, NOW()), completed_at = NULL WHERE id = ?`,
        [id]
      );
      const [logs] = await conn.execute("SELECT id FROM task_time_logs WHERE task_id = ? AND user_id = ? LIMIT 1", [id, req.user.id]);
      if (!logs.length) {
        await conn.execute("INSERT INTO task_time_logs (task_id, user_id, viewed_at, started_at) VALUES (?, ?, NOW(), NOW())", [id, req.user.id]);
      } else {
        await conn.execute(
          "UPDATE task_time_logs SET viewed_at = COALESCE(viewed_at, NOW()), started_at = COALESCE(started_at, NOW()), ended_at = NULL WHERE task_id = ? AND user_id = ?",
          [id, req.user.id]
        );
      }
      await addTaskHistory(conn, id, req.user.id, "status_changed", { fromStatus: task.status, toStatus: "in_progress", comment: comment || "شروع کار" });
    } else if (target === "waiting") {
      await conn.execute("UPDATE tasks SET status = 'waiting', viewed_at = COALESCE(viewed_at, NOW()) WHERE id = ?", [id]);
      await addTaskHistory(conn, id, req.user.id, "status_changed", { fromStatus: task.status, toStatus: "waiting", comment: comment || "در انتظار" });
    } else if (target === "done") {
      await conn.execute(
        `UPDATE tasks SET status = 'done', viewed_at = COALESCE(viewed_at, NOW()), started_at = COALESCE(started_at, viewed_at, NOW()), completed_at = NOW() WHERE id = ?`,
        [id]
      );
      const [logs] = await conn.execute("SELECT id FROM task_time_logs WHERE task_id = ? AND user_id = ? LIMIT 1 FOR UPDATE", [id, req.user.id]);
      if (!logs.length) {
        await conn.execute(
          `INSERT INTO task_time_logs (task_id, user_id, viewed_at, started_at, ended_at, duration_seconds)
           VALUES (?, ?, NOW(), NOW(), NOW(), GREATEST(0, TIMESTAMPDIFF(SECOND, COALESCE(?, NOW()), NOW())))`,
          [id, req.user.id, task.started_at || task.viewed_at || task.created_at]
        );
      } else {
        await conn.execute(
          `UPDATE task_time_logs SET
             viewed_at = COALESCE(viewed_at, NOW()),
             duration_seconds = COALESCE(duration_seconds, 0) + GREATEST(0, TIMESTAMPDIFF(SECOND, COALESCE(started_at, viewed_at, ?, NOW()), NOW())),
             ended_at = NOW(), started_at = NULL
           WHERE task_id = ? AND user_id = ?`,
          [task.created_at, id, req.user.id]
        );
      }
      await addTaskHistory(conn, id, req.user.id, "status_changed", { fromStatus: task.status, toStatus: "done", comment: comment || "گزارش انجام کار ثبت شد" });
    }
    if (task.project_id) {
      await addProjectHistory(conn, task.project_id, req.user.id, "task_status_changed", { task_id: id, title: task.title, from: task.status, to: target });
    }
    await audit(conn, req.user.id, "task_status_changed", "task", id, { from: task.status, to: target });
  });
  res.json({ ok: true });
}));

router.post("/api/tasks/:id/review", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه وظیفه");
  const decision = req.body.decision === "reopen" ? "reopen" : req.body.decision === "approve" ? "approve" : null;
  if (!decision) throw badRequest("تصمیم بازبینی معتبر نیست.");
  const comment = clean(req.body.comment, 1000);
  await withTransaction(async (conn) => {
    const task = await loadTask(conn, id, true);
    if (Number(task.created_by) !== Number(req.user.id) && !req.user.isAdmin) throw forbidden("فقط ارجاع‌دهنده (بازبین) می‌تواند وظیفه را بازبینی کند.");
    if (task.status !== "done") throw badRequest("فقط وظیفه انجام‌شده قابل بازبینی است.");
    if (decision === "approve") {
      await conn.execute("UPDATE tasks SET reviewed_at = NOW() WHERE id = ?", [id]);
      await addTaskHistory(conn, id, req.user.id, "reviewed", { toStatus: "done", comment: comment || "تأیید بازبین" });
    } else {
      if (!comment) throw badRequest("لطفاً دلیل بازگشت وظیفه برای اصلاح را بنویسید.");
      await conn.execute("UPDATE tasks SET status = 'returned', completed_at = NULL, reviewed_at = NOW() WHERE id = ?", [id]);
      await conn.execute(
        `UPDATE task_time_logs SET viewed_at = NOW(), started_at = NULL, ended_at = NULL WHERE task_id = ? AND user_id = ?`,
        [id, task.assignee_id]
      );
      await addTaskHistory(conn, id, req.user.id, "reopened", { fromStatus: "done", toStatus: "returned", comment });
      if (task.project_id) {
        await addProjectHistory(conn, task.project_id, req.user.id, "task_status_changed", { task_id: id, title: task.title, from: "done", to: "returned" });
      }
    }
    await audit(conn, req.user.id, decision === "approve" ? "task_approved" : "task_reopened", "task", id, { comment });
  });
  res.json({ ok: true });
}));

router.post("/api/tasks/:id/cancel", authRequired, asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه وظیفه");
  const comment = clean(req.body.comment, 1000);
  await withTransaction(async (conn) => {
    const task = await loadTask(conn, id, true);
    if (Number(task.created_by) !== Number(req.user.id) && !req.user.isAdmin) throw forbidden("فقط ارجاع‌دهنده یا مدیر می‌تواند وظیفه را لغو کند.");
    if (task.status === "cancelled") return;
    if (task.status === "done") throw badRequest("وظیفه انجام‌شده قابل لغو نیست؛ می‌توانید آن را برای اصلاح باز کنید.");
    await conn.execute("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [id]);
    await addTaskHistory(conn, id, req.user.id, "status_changed", { fromStatus: task.status, toStatus: "cancelled", comment: comment || "لغو وظیفه" });
    if (task.project_id) {
      await addProjectHistory(conn, task.project_id, req.user.id, "task_status_changed", { task_id: id, title: task.title, from: task.status, to: "cancelled" });
    }
    await audit(conn, req.user.id, "task_cancelled", "task", id, {});
  });
  res.json({ ok: true });
}));

router.get("/api/tasks/report/stats", authRequired, asyncRoute(async (req, res) => {
  if (!canViewReports(req.user) && !canViewAllTasks(req.user) && !req.user.isAdmin) throw forbidden();
  const pool = getPool();
  const from = req.query.from ? parseDate(req.query.from, { label: "از تاریخ" }) : null;
  const to = req.query.to ? parseDate(req.query.to, { label: "تا تاریخ" }) : null;
  const today = tehranToday();
  const doneFilter = `${from ? " AND t.completed_at >= ?" : ""}${to ? " AND t.completed_at < DATE_ADD(?, INTERVAL 1 DAY)" : ""}`;
  const doneParams = [...(from ? [from] : []), ...(to ? [to] : [])];
  const [users] = await pool.query("SELECT id, full_name FROM users WHERE is_active = 1 ORDER BY full_name");
  const staff = [];
  for (const u of users) {
    const [[counts]] = await pool.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN t.status IN ${OPEN_SQL} THEN 1 ELSE 0 END), 0) AS open_count,
         COALESCE(SUM(CASE WHEN t.status = 'in_progress' THEN 1 ELSE 0 END), 0) AS in_progress_count,
         COALESCE(SUM(CASE WHEN t.status = 'done'${doneFilter} THEN 1 ELSE 0 END), 0) AS done_count,
         COALESCE(SUM(CASE WHEN t.status IN ${OPEN_SQL} AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_count
       FROM tasks t WHERE t.assignee_id = ?`,
      [...doneParams, today, u.id]
    );
    const [[times]] = await pool.execute(
      `SELECT COALESCE(SUM(x.dur), 0) AS total_seconds, COALESCE(AVG(x.dur), 0) AS avg_seconds
       FROM (
         SELECT COALESCE(SUM(tl.duration_seconds), 0) AS dur
         FROM tasks t JOIN task_time_logs tl ON tl.task_id = t.id AND tl.user_id = t.assignee_id
         WHERE t.assignee_id = ? AND t.status = 'done'${doneFilter}
         GROUP BY t.id
       ) x`,
      [u.id, ...doneParams]
    );
    staff.push({
      user_id: u.id, full_name: u.full_name,
      open_count: Number(counts.open_count || 0),
      in_progress_count: Number(counts.in_progress_count || 0),
      done_count: Number(counts.done_count || 0),
      overdue_count: Number(counts.overdue_count || 0),
      total_seconds: Number(times.total_seconds || 0),
      avg_seconds: Number(times.avg_seconds || 0)
    });
  }
  const [slowest] = await pool.query(
    `SELECT t.id, t.title, t.status, t.assignee_id, u.full_name AS assignee_name, p.title AS project_title,
       COALESCE(SUM(tl.duration_seconds), 0) AS seconds
     FROM tasks t JOIN users u ON u.id = t.assignee_id LEFT JOIN projects p ON p.id = t.project_id
     LEFT JOIN task_time_logs tl ON tl.task_id = t.id
     GROUP BY t.id HAVING seconds > 0 ORDER BY seconds DESC LIMIT 10`
  );
  const [[overall]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN status IN ${OPEN_SQL} THEN 1 ELSE 0 END), 0) AS open_count,
       COALESCE(SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END), 0) AS in_progress_count,
       COALESCE(SUM(CASE WHEN status IN ('new','waiting') THEN 1 ELSE 0 END), 0) AS pending_count,
       COALESCE(SUM(CASE WHEN status = 'done'${doneFilter} THEN 1 ELSE 0 END), 0) AS done_count,
       COALESCE(SUM(CASE WHEN status IN ${OPEN_SQL} AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_count
     FROM tasks`,
    [...doneParams, today]
  );
  res.json({
    from, to,
    overall: {
      open_count: Number(overall.open_count || 0), in_progress_count: Number(overall.in_progress_count || 0),
      pending_count: Number(overall.pending_count || 0), done_count: Number(overall.done_count || 0),
      overdue_count: Number(overall.overdue_count || 0)
    },
    staff,
    slowest: slowest.map((s) => ({ ...s, seconds: Number(s.seconds || 0) }))
  });
}));

module.exports = router;
