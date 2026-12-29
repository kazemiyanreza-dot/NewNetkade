const express = require("express");
const { getPool, withTransaction } = require("../db");
const {
  asyncRoute, clean, badRequest, notFound, forbidden, optionalInt, positiveInt, money,
  tehranToday, parseJson, audit, addOrderHistory, boolInt
} = require("../helpers");
const { authRequired, requirePerm, requireAnyPerm, can, canAny } = require("../access");
const { isoToJalali, jalaliToIso, jalaliMonthLength, lastJalaliMonths, jalaliMonthLabel } = require("../jalali");
const {
  getOrdersSettings, setSetting, getSetting, queueOrderSms, kickNotifications, slaDueFrom, FIELD_MAP_KEYS, TEMPLATE_KEYS
} = require("../orders/service");
const { pullFromWordpress, pingWordpress, bridgeConfig } = require("../bridge/wp");
const { isSmsConfigured, DEFAULT_LINE } = require("../sms");

const router = express.Router();
const pad2 = (n) => String(n).padStart(2, "0");

const ORDER_PERMS = ["orders.view", "orders.manage", "orders.finance", "orders.admin"];
const ORDER_STATUSES = ["unpaid_followup", "new", "claimed", "in_progress", "done", "problem", "refund_requested", "refunded", "cancelled"];
const PAYMENT_METHODS = ["cash", "card_to_card", "bank_deposit", "online"];
const CLOSE_FOLLOWUP_RESULTS = ["not_interested", "invalid", "cancelled", "closed"];

const isOrderAdmin = (user) => can(user, "orders.admin");
const canManageOrders = (user) => canAny(user, ["orders.manage", "orders.admin"]);
const canFinanceOrders = (user) => canAny(user, ["orders.finance", "orders.admin"]);

function typeScope(user, alias = "o") {
  if (isOrderAdmin(user)) return { sql: "", params: [] };
  return {
    sql: ` AND EXISTS (SELECT 1 FROM order_type_users otu WHERE otu.order_type_id = ${alias}.order_type_id AND otu.user_id = ?)`,
    params: [user.id]
  };
}

async function getTypeRow(db, typeId) {
  if (!typeId) return null;
  const [rows] = await db.execute(
    "SELECT id, title, slug, commission_percent, sla_hours, notify_paid, is_active FROM order_types WHERE id = ? LIMIT 1",
    [typeId]
  );
  return rows[0] || null;
}

async function visibleTypeIds(db, user) {
  if (isOrderAdmin(user) || can(user, "orders.finance")) {
    const [rows] = await db.query("SELECT id FROM order_types ORDER BY sort_order, id");
    return rows.map((r) => r.id);
  }
  const [rows] = await db.execute(
    "SELECT ot.id FROM order_types ot JOIN order_type_users otu ON otu.order_type_id = ot.id WHERE otu.user_id = ? ORDER BY ot.sort_order, ot.id",
    [user.id]
  );
  return rows.map((r) => r.id);
}

async function loadOrder(db, id) {
  const [rows] = await db.execute(
    `SELECT o.*, ot.title AS order_type_title, ot.slug AS order_type_slug, ot.commission_percent AS type_commission_percent,
       ot.sla_hours AS type_sla_hours, ot.notify_paid AS type_notify_paid,
       cu.full_name AS customer_record_name, cl.full_name AS claimed_by_name, co.full_name AS completed_by_name,
       pb.full_name AS problem_by_name, rr.full_name AS refund_requested_by_name, rd.full_name AS refund_decided_by_name,
       pay.description AS refund_payment_desc,
       (o.sla_due_at IS NOT NULL AND o.sla_due_at < NOW() AND o.status IN ('new','claimed','in_progress')) AS sla_overdue
     FROM service_orders o
     LEFT JOIN order_types ot ON ot.id = o.order_type_id
     LEFT JOIN customers cu ON cu.id = o.customer_id
     LEFT JOIN users cl ON cl.id = o.claimed_by
     LEFT JOIN users co ON co.id = o.completed_by
     LEFT JOIN users pb ON pb.id = o.problem_by
     LEFT JOIN users rr ON rr.id = o.refund_requested_by
     LEFT JOIN users rd ON rd.id = o.refund_decided_by
     LEFT JOIN payments pay ON pay.id = o.refund_payment_id
     WHERE o.id = ? LIMIT 1`,
    [id]
  );
  if (!rows.length) throw notFound("سفارش پیدا نشد.");
  return rows[0];
}

async function lockOrder(conn, id) {
  const [rows] = await conn.execute("SELECT * FROM service_orders WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
  if (!rows.length) throw notFound("سفارش پیدا نشد.");
  return rows[0];
}

async function canAccessOrder(db, user, order) {
  if (isOrderAdmin(user)) return true;
  if (Number(order.claimed_by) === Number(user.id) || Number(order.completed_by) === Number(user.id)) return true;
  if (can(user, "orders.finance") && ["problem", "refund_requested", "refunded"].includes(order.status)) return true;
  if (order.order_type_id) {
    const [rows] = await db.execute(
      "SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1",
      [order.order_type_id, user.id]
    );
    if (rows.length) return true;
  }
  return false;
}

function assertProcessor(user, order) {
  if (isOrderAdmin(user)) return;
  if (!can(user, "orders.manage")) throw forbidden("مجوز پردازش سفارش را ندارید.");
  if (Number(order.claimed_by) !== Number(user.id)) throw forbidden("این سفارش در اختیار کارشناس دیگری است.");
}

/* ------------------------------ summary & list ------------------------------ */

router.get("/api/orders/summary", authRequired, requireAnyPerm(ORDER_PERMS), asyncRoute(async (req, res) => {
  const pool = getPool();
  const scope = typeScope(req.user, "o");
  const [[row]] = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN o.status = 'new' THEN 1 ELSE 0 END), 0) AS queue_count,
       COALESCE(SUM(CASE WHEN o.claimed_by = ? AND o.status IN ('claimed','in_progress','problem','refund_requested') THEN 1 ELSE 0 END), 0) AS mine_count,
       COALESCE(SUM(CASE WHEN o.status = 'unpaid_followup' AND o.followup_status = 'pending' THEN 1 ELSE 0 END), 0) AS unpaid_pending,
       COALESCE(SUM(CASE WHEN o.status = 'unpaid_followup' AND o.followup_status <> 'closed' THEN 1 ELSE 0 END), 0) AS unpaid_open,
       COALESCE(SUM(CASE WHEN o.status = 'problem' THEN 1 ELSE 0 END), 0) AS problems
     FROM service_orders o WHERE 1=1 ${scope.sql}`,
    [req.user.id, ...scope.params]
  );
  let financePending = 0;
  let unmapped = 0;
  if (canFinanceOrders(req.user)) {
    const [[r]] = await pool.query("SELECT COUNT(*) AS c FROM service_orders WHERE status = 'refund_requested'");
    financePending = Number(r.c || 0);
  }
  if (isOrderAdmin(req.user)) {
    const [[r]] = await pool.query("SELECT COUNT(*) AS c FROM service_orders WHERE order_type_id IS NULL AND status IN ('new','unpaid_followup')");
    unmapped = Number(r.c || 0);
  }
  const typeIds = await visibleTypeIds(pool, req.user);
  let types = [];
  if (typeIds.length) {
    const [rows] = await pool.query(
      `SELECT id, title FROM order_types WHERE id IN (${typeIds.map(() => "?").join(",")}) ORDER BY sort_order, id`,
      typeIds
    );
    types = rows;
  }
  res.json({
    queue: Number(row.queue_count || 0),
    mine: Number(row.mine_count || 0),
    unpaidPending: Number(row.unpaid_pending || 0),
    unpaidOpen: Number(row.unpaid_open || 0),
    problems: Number(row.problems || 0),
    financePending,
    unmapped,
    types
  });
}));

router.get("/api/orders", authRequired, requireAnyPerm(ORDER_PERMS), asyncRoute(async (req, res) => {
  const pool = getPool();
  const admin = isOrderAdmin(req.user);
  const finance = canFinanceOrders(req.user);
  const scope = ["queue", "mine", "unpaid", "problems", "finance", "all", "unmapped"].includes(String(req.query.scope || ""))
    ? String(req.query.scope) : "queue";
  if (["all", "unmapped"].includes(scope) && !admin) throw forbidden("این بخش فقط برای مدیر سفارش‌ها در دسترس است.");
  if (scope === "finance" && !finance) throw forbidden("این بخش فقط برای حسابدار/مدیر مالی در دسترس است.");

  const where = [];
  const params = [];
  if (scope === "queue") {
    where.push("o.status = 'new'");
    const s = typeScope(req.user, "o"); where.push(`1=1${s.sql}`); params.push(...s.params);
  } else if (scope === "mine") {
    where.push("o.claimed_by = ? AND o.status IN ('claimed','in_progress','problem','refund_requested')");
    params.push(req.user.id);
  } else if (scope === "unpaid") {
    where.push("o.status = 'unpaid_followup' AND o.followup_status <> 'closed'");
    const s = typeScope(req.user, "o"); where.push(`1=1${s.sql}`); params.push(...s.params);
  } else if (scope === "problems") {
    where.push("o.status IN ('problem','refund_requested')");
    const s = typeScope(req.user, "o"); where.push(`1=1${s.sql}`); params.push(...s.params);
  } else if (scope === "finance") {
    where.push("o.status IN ('refund_requested','problem','refunded')");
  } else if (scope === "unmapped") {
    where.push("o.order_type_id IS NULL AND o.status IN ('new','unpaid_followup')");
  }

  const typeId = optionalInt(req.query.typeId, "نوع سفارش");
  if (typeId) { where.push("o.order_type_id = ?"); params.push(typeId); }
  if (ORDER_STATUSES.includes(String(req.query.status || ""))) { where.push("o.status = ?"); params.push(String(req.query.status)); }
  const q = clean(req.query.q, 100);
  if (q) {
    where.push("(o.customer_name LIKE ? OR o.customer_phone LIKE ? OR o.tracking_number LIKE ? OR o.transaction_id LIKE ? OR CAST(o.id AS CHAR) LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  const orderBy = scope === "unpaid"
    ? "FIELD(o.followup_status,'pending','contacted','closed'), o.id ASC"
    : scope === "queue" ? "o.id ASC" : "o.id DESC";

  const [rows] = await pool.query(
    `SELECT o.id, o.order_type_id, o.source, o.source_site, o.external_form_id, o.external_entry_id, o.form_title,
       o.external_status, o.payment_status, o.payment_method, o.transaction_id, o.amount, o.currency,
       o.customer_id, o.customer_name, o.customer_phone, o.status, o.claimed_by, o.claimed_at, o.completed_by,
       o.completed_at, o.tracking_number, o.problem_reason, o.problem_at, o.refund_amount, o.refund_requested_at,
       o.refunded_at, o.commission_percent, o.commission_amount, o.followup_status, o.followup_count,
       o.last_followup_at, o.auto_sms_at, o.sla_due_at, o.source_created_at, o.created_at, o.updated_at,
       ot.title AS order_type_title, cl.full_name AS claimed_by_name, co.full_name AS completed_by_name,
       cu.full_name AS customer_record_name,
       (o.sla_due_at IS NOT NULL AND o.sla_due_at < NOW() AND o.status IN ('new','claimed','in_progress')) AS sla_overdue
     FROM service_orders o
     LEFT JOIN order_types ot ON ot.id = o.order_type_id
     LEFT JOIN users cl ON cl.id = o.claimed_by
     LEFT JOIN users co ON co.id = o.completed_by
     LEFT JOIN customers cu ON cu.id = o.customer_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY ${orderBy}
     LIMIT 500`,
    params
  );
  const revealCommission = admin || finance;
  res.json(rows.map((r) => {
    const out = { ...r, sla_overdue: Boolean(Number(r.sla_overdue)) };
    if (!revealCommission && Number(r.completed_by) !== Number(req.user.id)) {
      out.commission_percent = null;
      out.commission_amount = null;
    }
    return out;
  }));
}));

/* ------------------------------ order detail ------------------------------ */

// Numeric-only :id so static routes (/api/orders/dashboard, /api/orders/admin/...) are never swallowed.
router.get("/api/orders/:id(\\d+)", authRequired, requireAnyPerm(ORDER_PERMS), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const pool = getPool();
  const order = await loadOrder(pool, id);
  if (!(await canAccessOrder(pool, req.user, order))) throw forbidden("به این سفارش دسترسی ندارید.");

  const admin = isOrderAdmin(req.user);
  const finance = canFinanceOrders(req.user);
  const manage = canManageOrders(req.user);
  let hasTypeAccess = admin;
  if (!hasTypeAccess && order.order_type_id) {
    const [rows] = await pool.execute("SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1", [order.order_type_id, req.user.id]);
    hasTypeAccess = rows.length > 0;
  }
  const [history] = await pool.execute(
    `SELECT h.id, h.user_id, h.event_type, h.from_status, h.to_status, h.comment, h.meta, h.created_at, u.full_name AS user_name
     FROM order_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.order_id = ? ORDER BY h.id DESC LIMIT 200`,
    [id]
  );
  const [followups] = await pool.execute(
    `SELECT f.id, f.user_id, f.method, f.result, f.note, f.created_at, u.full_name AS user_name
     FROM order_followups f LEFT JOIN users u ON u.id = f.user_id WHERE f.order_id = ? ORDER BY f.id DESC LIMIT 200`,
    [id]
  );
  const [notifications] = await pool.execute(
    `SELECT n.id, n.phone, n.event, n.message, n.status, n.attempts, n.last_error, n.provider_message_id, n.created_by,
       n.created_at, n.sent_at, u.full_name AS creator_name
     FROM order_notifications n LEFT JOIN users u ON u.id = n.created_by WHERE n.order_id = ? ORDER BY n.id DESC LIMIT 100`,
    [id]
  );

  const fieldsObj = parseJson(order.fields_json, {}) || {};
  const meta = parseJson(order.field_meta_json, []) || [];
  const fieldValues = [];
  const seen = new Set();
  for (const m of Array.isArray(meta) ? meta : []) {
    const key = String(m.id);
    if (fieldsObj[key] !== undefined && fieldsObj[key] !== "") {
      fieldValues.push({ id: key, label: m.label || key, value: fieldsObj[key] });
      seen.add(key);
    }
  }
  for (const [k, v] of Object.entries(fieldsObj)) {
    if (!seen.has(k) && v !== "" && v !== null) fieldValues.push({ id: k, label: k, value: v });
  }

  const canProcess = admin || (manage && Number(order.claimed_by) === Number(req.user.id));
  const canComplete = canProcess && ["claimed", "in_progress"].includes(order.status);
  const actions = {
    canClaim: (admin || (manage && hasTypeAccess)) && order.status === "new" && order.payment_status === "paid" && Boolean(order.order_type_id),
    canStart: canProcess && order.status === "claimed",
    canComplete,
    canProblem: canComplete,
    canResume: canProcess && order.status === "problem",
    canRequestRefund: canProcess && order.status === "problem",
    canRefundDecide: finance && order.status === "refund_requested",
    canFollowup: (admin || (manage && hasTypeAccess)) && order.status === "unpaid_followup" && order.payment_status === "unpaid",
    canCloseFollowup: (admin || (manage && hasTypeAccess)) && order.status === "unpaid_followup" && order.payment_status === "unpaid" && order.followup_status !== "closed",
    canAssignType: admin && ["new", "unpaid_followup"].includes(order.status),
    canReassign: admin && ["claimed", "in_progress", "problem"].includes(order.status)
  };

  if (!(admin || finance || Number(order.completed_by) === Number(req.user.id))) {
    order.commission_percent = null;
    order.commission_amount = null;
  }
  let suggestedCommissionPercent = null;
  if (order.order_type_id) {
    const [[rate]] = await pool.execute(
      `SELECT COALESCE((SELECT commission_percent FROM order_type_users WHERE order_type_id = ? AND user_id = ? AND commission_percent IS NOT NULL), ot.commission_percent, 0) AS percent
       FROM order_types ot WHERE ot.id = ?`,
      [order.order_type_id, Number(order.claimed_by) || Number(req.user.id), order.order_type_id]
    );
    suggestedCommissionPercent = rate ? Number(rate.percent || 0) : 0;
  }
  let orderTypes = [];
  let assignableUsers = [];
  let accounts = [];
  if (admin || actions.canAssignType) {
    const [rows] = await pool.query("SELECT id, title, is_active FROM order_types ORDER BY sort_order, id");
    orderTypes = rows;
  }
  if (actions.canReassign && order.order_type_id) {
    const [rows] = await pool.execute(
      `SELECT DISTINCT u.id, u.full_name, u.role FROM users u
       WHERE u.is_active = 1 AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM order_type_users otu WHERE otu.user_id = u.id AND otu.order_type_id = ?))
       ORDER BY u.full_name`,
      [order.order_type_id]
    );
    assignableUsers = rows;
  }
  if (finance) {
    const [rows] = await pool.query("SELECT id, title, account_type FROM accounts WHERE is_active = 1 ORDER BY id");
    accounts = rows;
  }
  const settings = await getOrdersSettings(pool);
  res.json({
    order: { ...order, sla_overdue: Boolean(Number(order.sla_overdue)) },
    history: history.map((h) => ({ ...h, meta: parseJson(h.meta, null) })),
    followups,
    notifications,
    fieldValues,
    actions,
    perms: { manage, finance, admin },
    suggestedCommissionPercent,
    orderTypes,
    assignableUsers,
    accounts,
    settings: { unpaidAutoSmsEnabled: settings.unpaidAutoSmsEnabled, unpaidAutoSmsDelayMinutes: settings.unpaidAutoSmsDelayMinutes }
  });
}));

/* ------------------------------ workflow actions ------------------------------ */

router.post("/api/orders/:id/claim", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    if (order.status !== "new") throw badRequest(order.claimed_by ? "این سفارش قبلاً توسط کارشناس دیگری برداشته شده است." : "این سفارش در وضعیت قابل برداشتن نیست.");
    if (order.payment_status !== "paid") throw badRequest("فقط سفارش‌های پرداخت‌شده قابل برداشتن هستند.");
    if (!order.order_type_id) throw badRequest("نوع این سفارش هنوز مشخص نشده است؛ مدیر باید نوع سفارش را تعیین کند.");
    if (!isOrderAdmin(req.user)) {
      const [rows] = await conn.execute("SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1", [order.order_type_id, req.user.id]);
      if (!rows.length) throw forbidden("شما به صف این نوع سفارش دسترسی ندارید.");
    }
    await conn.execute("UPDATE service_orders SET status = 'claimed', claimed_by = ?, claimed_at = NOW() WHERE id = ?", [req.user.id, id]);
    await addOrderHistory(conn, id, req.user.id, "claimed", { fromStatus: "new", toStatus: "claimed", comment: "سفارش توسط کارشناس برداشته شد" });
    await audit(conn, req.user.id, "order_claimed", "service_order", id, {});
  });
  res.json({ ok: true });
}));

router.post("/api/orders/:id/start", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    assertProcessor(req.user, order);
    if (order.status !== "claimed") throw badRequest("فقط سفارش برداشته‌شده قابل شروع کار است.");
    await conn.execute("UPDATE service_orders SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ?", [id]);
    await addOrderHistory(conn, id, req.user.id, "started", { fromStatus: "claimed", toStatus: "in_progress", comment: "شروع کار توسط کارشناس" });
    await audit(conn, req.user.id, "order_started", "service_order", id, {});
  });
  res.json({ ok: true });
}));

router.post("/api/orders/:id/complete", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const tracking = clean(req.body.trackingNumber, 120);
  const note = clean(req.body.completionNote, 1000);
  if (tracking.length < 3) throw badRequest("شماره پیگیری / قرارداد مخابرات الزامی است.");
  const outcome = await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    assertProcessor(req.user, order);
    if (!["claimed", "in_progress"].includes(order.status)) throw badRequest("فقط سفارش برداشته‌شده یا در حال انجام قابل ثبت به‌عنوان «انجام شد» است.");
    const actorId = order.claimed_by ? Number(order.claimed_by) : Number(req.user.id);
    const [rateRows] = await conn.execute(
      `SELECT COALESCE((SELECT commission_percent FROM order_type_users WHERE order_type_id = ? AND user_id = ? AND commission_percent IS NOT NULL), ot.commission_percent, 0) AS percent,
         ot.title, ot.sla_hours
       FROM order_types ot WHERE ot.id = ? LIMIT 1`,
      [order.order_type_id, actorId, order.order_type_id]
    );
    const typeRow = rateRows[0] || null;
    let percent = typeRow ? Number(typeRow.percent || 0) : 0;
    if (!Number.isFinite(percent) || percent < 0) percent = 0;
    if (percent > 100) percent = 100;
    percent = Math.round(percent * 100) / 100;
    const commissionAmount = Math.round(Number(order.amount || 0) * percent) / 100;
    await conn.execute(
      `UPDATE service_orders SET status = 'done', completed_by = ?, completed_at = NOW(), tracking_number = ?, completion_note = ?,
         commission_percent = ?, commission_amount = ?, started_at = COALESCE(started_at, NOW()) WHERE id = ?`,
      [actorId, tracking, note || null, percent, commissionAmount, id]
    );
    await addOrderHistory(conn, id, req.user.id, "completed", {
      fromStatus: order.status, toStatus: "done", comment: note || `کد پیگیری: ${tracking}`,
      meta: { tracking_number: tracking, commission_percent: percent, commission_amount: commissionAmount }
    });
    const settings = await getOrdersSettings(conn);
    const notificationId = await queueOrderSms(conn, {
      order: { id, customer_name: order.customer_name, customer_phone: order.customer_phone, amount: order.amount, tracking_number: tracking },
      typeRow, event: "done", settings, createdBy: req.user.id
    });
    await audit(conn, req.user.id, "order_completed", "service_order", id, { tracking, percent, commissionAmount });
    return { commissionAmount, commissionPercent: percent, notificationId };
  });
  kickNotifications();
  res.json({ ok: true, ...outcome });
}));

router.post("/api/orders/:id/problem", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const reason = clean(req.body.reason, 1000);
  if (reason.length < 3) throw badRequest("ذکر دلیل مشکل‌دار بودن سفارش الزامی است.");
  let notificationId = null;
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    assertProcessor(req.user, order);
    if (!["claimed", "in_progress"].includes(order.status)) throw badRequest("ثبت مشکل فقط برای سفارش‌های برداشته‌شده یا در حال انجام ممکن است.");
    await conn.execute(
      "UPDATE service_orders SET status = 'problem', problem_reason = ?, problem_at = NOW(), problem_by = ?, started_at = COALESCE(started_at, NOW()) WHERE id = ?",
      [reason, req.user.id, id]
    );
    await addOrderHistory(conn, id, req.user.id, "problem", { fromStatus: order.status, toStatus: "problem", comment: reason });
    const typeRow = order.order_type_id ? await getTypeRow(conn, order.order_type_id) : null;
    const settings = await getOrdersSettings(conn);
    notificationId = await queueOrderSms(conn, {
      order: { id, customer_name: order.customer_name, customer_phone: order.customer_phone, amount: order.amount, tracking_number: null },
      typeRow, event: "problem", settings, createdBy: req.user.id
    });
    await audit(conn, req.user.id, "order_problem", "service_order", id, { reason });
  });
  kickNotifications();
  res.json({ ok: true, notificationId });
}));

router.post("/api/orders/:id/resume", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const note = clean(req.body.note, 1000);
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    assertProcessor(req.user, order);
    if (order.status !== "problem") throw badRequest("فقط سفارش‌های مشکل‌دار قابل ادامه کار هستند.");
    await conn.execute("UPDATE service_orders SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ?", [id]);
    await addOrderHistory(conn, id, req.user.id, "resumed", { fromStatus: "problem", toStatus: "in_progress", comment: note || "ادامه کار پس از رفع مشکل" });
    await audit(conn, req.user.id, "order_resumed", "service_order", id, { note });
  });
  res.json({ ok: true });
}));

router.post("/api/orders/:id/request-refund", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const note = clean(req.body.note, 1000);
  if (note.length < 3) throw badRequest("توضیح دلیل درخواست استرداد الزامی است.");
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    assertProcessor(req.user, order);
    if (order.status !== "problem") throw badRequest("درخواست استرداد فقط برای سفارش‌های مشکل‌دار ممکن است.");
    const amount = money(req.body.amount === undefined || req.body.amount === null || req.body.amount === "" ? order.amount : req.body.amount, { label: "مبلغ استرداد" });
    if (amount > Number(order.amount) + 0.01) throw badRequest("مبلغ استرداد نمی‌تواند بیشتر از مبلغ سفارش باشد.");
    await conn.execute(
      `UPDATE service_orders SET status = 'refund_requested', refund_amount = ?, refund_note = ?, refund_requested_by = ?, refund_requested_at = NOW(),
         refund_decided_by = NULL, refund_decided_at = NULL, refund_decision_note = NULL WHERE id = ?`,
      [amount, note, req.user.id, id]
    );
    await addOrderHistory(conn, id, req.user.id, "refund_requested", {
      fromStatus: "problem", toStatus: "refund_requested", comment: note, meta: { amount }
    });
    await audit(conn, req.user.id, "order_refund_requested", "service_order", id, { amount });
  });
  res.json({ ok: true });
}));

router.post("/api/orders/:id/refund-decision", authRequired, requireAnyPerm(["orders.finance", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const decision = req.body.decision === "approve" ? "approve" : req.body.decision === "reject" ? "reject" : null;
  if (!decision) throw badRequest("تصمیم استرداد معتبر نیست.");
  const note = clean(req.body.note, 1000);
  const method = PAYMENT_METHODS.includes(req.body.method) ? req.body.method : "cash";
  const accountId = optionalInt(req.body.accountId, "حساب");
  let notificationId = null;
  const outcome = await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    if (order.status !== "refund_requested") throw badRequest("این سفارش در انتظار تصمیم استرداد نیست.");
    if (decision === "reject") {
      if (note.length < 3) throw badRequest("دلیل رد درخواست استرداد را بنویسید.");
      const requestedAmount = Number(order.refund_amount || 0);
      await conn.execute(
        `UPDATE service_orders SET status = 'problem', refund_amount = NULL, refund_note = NULL, refund_requested_by = NULL, refund_requested_at = NULL,
           refund_decided_by = ?, refund_decided_at = NOW(), refund_decision_note = ? WHERE id = ?`,
        [req.user.id, note, id]
      );
      await addOrderHistory(conn, id, req.user.id, "refund_rejected", {
        fromStatus: "refund_requested", toStatus: "problem", comment: note, meta: { requested_amount: requestedAmount }
      });
      await audit(conn, req.user.id, "order_refund_rejected", "service_order", id, { note });
      return { decision: "reject" };
    }
    const amount = Number(order.refund_amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) throw badRequest("مبلغ استرداد برای این سفارش ثبت نشده است.");
    if (accountId) {
      const [acc] = await conn.execute("SELECT id FROM accounts WHERE id = ? LIMIT 1", [accountId]);
      if (!acc.length) throw badRequest("حساب انتخاب‌شده پیدا نشد.");
    }
    const [cats] = await conn.query("SELECT id FROM payment_categories WHERE title = 'استرداد وجه سفارش' LIMIT 1");
    const categoryId = cats.length ? cats[0].id : null;
    const typeRow = order.order_type_id ? await getTypeRow(conn, order.order_type_id) : null;
    const typeTitle = typeRow ? typeRow.title : "";
    const description = clean(`استرداد وجه سفارش #${id}${typeTitle ? ` - ${typeTitle}` : ""}${order.customer_name ? ` - ${order.customer_name}` : ""}`, 500);
    const [pay] = await conn.execute(
      `INSERT INTO payments (direction, customer_id, amount, method, payment_date, description, created_by, category_id, account_id)
       VALUES ('out', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [order.customer_id || null, amount, method, tehranToday(), description, req.user.id, categoryId, accountId]
    );
    await conn.execute(
      `UPDATE service_orders SET status = 'refunded', payment_status = 'refunded', refunded_at = NOW(), refund_decided_by = ?, refund_decided_at = NOW(),
         refund_decision_note = ?, refund_payment_id = ?, commission_percent = 0, commission_amount = 0 WHERE id = ?`,
      [req.user.id, note || null, pay.insertId, id]
    );
    await addOrderHistory(conn, id, req.user.id, "refunded", {
      fromStatus: "refund_requested", toStatus: "refunded", comment: note || "استرداد وجه تأیید و ثبت شد",
      meta: { amount, method, payment_id: pay.insertId, account_id: accountId || null }
    });
    const settings = await getOrdersSettings(conn);
    notificationId = await queueOrderSms(conn, {
      order: { id, customer_name: order.customer_name, customer_phone: order.customer_phone, amount, tracking_number: null },
      typeRow: typeRow || { title: "سفارش" }, event: "refund", settings, createdBy: req.user.id
    });
    await audit(conn, req.user.id, "order_refunded", "service_order", id, { amount, method, payment_id: pay.insertId });
    return { decision: "approve", paymentId: pay.insertId, notificationId };
  });
  if (notificationId) kickNotifications();
  res.json({ ok: true, ...outcome });
}));

router.post("/api/orders/:id/followup", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const method = req.body.method === "sms" ? "sms" : req.body.method === "call" ? "call" : null;
  if (!method) throw badRequest("روش پیگیری معتبر نیست.");
  const result = clean(req.body.result, 60) || (method === "call" ? "answered" : "sent");
  const note = clean(req.body.note, 1000);
  const message = clean(req.body.message, 500);
  if (method === "call" && note.length < 2) throw badRequest("توضیح نتیجهٔ تماس الزامی است.");
  let notificationId = null;
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    if (order.status !== "unpaid_followup" || order.payment_status !== "unpaid") throw badRequest("این سفارش در صف پیگیری پرداخت‌نشده‌ها نیست.");
    if (!isOrderAdmin(req.user)) {
      if (!order.order_type_id) throw forbidden("نوع این سفارش هنوز مشخص نشده است.");
      const [rows] = await conn.execute("SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1", [order.order_type_id, req.user.id]);
      if (!rows.length) throw forbidden("شما به این نوع سفارش دسترسی ندارید.");
    }
    const nextFollowup = CLOSE_FOLLOWUP_RESULTS.includes(result) ? "closed" : "contacted";
    if (method === "sms") {
      const typeRow = order.order_type_id ? await getTypeRow(conn, order.order_type_id) : null;
      const settings = await getOrdersSettings(conn);
      notificationId = await queueOrderSms(conn, {
        order: { id, customer_name: order.customer_name, customer_phone: order.customer_phone, amount: order.amount, tracking_number: null },
        typeRow, event: "followup_sms", settings, createdBy: req.user.id, messageOverride: message || null
      });
      if (!notificationId) throw badRequest("شماره موبایل معتبر برای این سفارش ثبت نشده است.");
    }
    await conn.execute(
      "INSERT INTO order_followups (order_id, user_id, method, result, note) VALUES (?, ?, ?, ?, ?)",
      [id, req.user.id, method, clean(method === "sms" ? "sms_sent" : result, 60), clean(method === "sms" ? (message || "پیامک پیگیری برای مشتری ارسال شد") : note, 1000)]
    );
    await conn.execute(
      "UPDATE service_orders SET followup_status = ?, followup_count = followup_count + 1, last_followup_at = NOW() WHERE id = ?",
      [nextFollowup, id]
    );
    await addOrderHistory(conn, id, req.user.id, "followup", {
      toStatus: "unpaid_followup",
      comment: method === "sms" ? "پیامک پیگیری برای مشتری ارسال شد" : `تماس با مشتری: ${note}`,
      meta: { method, result, notification_id: notificationId }
    });
    await audit(conn, req.user.id, "order_followup", "service_order", id, { method, result });
  });
  if (notificationId) kickNotifications();
  res.json({ ok: true, notificationId });
}));

router.post("/api/orders/:id/close-followup", authRequired, requireAnyPerm(["orders.manage", "orders.admin"]), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const note = clean(req.body.note, 1000);
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    if (order.status !== "unpaid_followup" || order.payment_status !== "unpaid") throw badRequest("این سفارش در صف پیگیری پرداخت‌نشده‌ها نیست.");
    if (order.followup_status === "closed") throw badRequest("این پیگیری قبلاً بسته شده است.");
    if (!isOrderAdmin(req.user)) {
      if (!order.order_type_id) throw forbidden("نوع این سفارش هنوز مشخص نشده است.");
      const [rows] = await conn.execute("SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1", [order.order_type_id, req.user.id]);
      if (!rows.length) throw forbidden("شما به این نوع سفارش دسترسی ندارید.");
    }
    await conn.execute("UPDATE service_orders SET followup_status = 'closed' WHERE id = ?", [id]);
    await conn.execute("INSERT INTO order_followups (order_id, user_id, method, result, note) VALUES (?, ?, 'note', 'closed', ?)", [id, req.user.id, note || "بستن پیگیری پرداخت‌نشده"]);
    await addOrderHistory(conn, id, req.user.id, "followup_closed", { toStatus: "unpaid_followup", comment: note || "پیگیری پرداخت‌نشده بسته شد" });
    await audit(conn, req.user.id, "order_followup_closed", "service_order", id, { note });
  });
  res.json({ ok: true });
}));

router.post("/api/orders/:id/assign-type", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const orderTypeId = positiveInt(req.body.orderTypeId, "نوع سفارش");
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    if (!["new", "unpaid_followup"].includes(order.status)) throw badRequest("تغییر نوع فقط برای سفارش‌های جدید یا پرداخت‌نشده ممکن است.");
    if (Number(order.order_type_id) === orderTypeId) return;
    const typeRow = await getTypeRow(conn, orderTypeId);
    if (!typeRow || !Number(typeRow.is_active)) throw badRequest("نوع سفارش انتخاب‌شده پیدا نشد یا غیرفعال است.");
    let slaDueAt = order.sla_due_at || null;
    if (order.status === "new" && typeRow.sla_hours) slaDueAt = slaDueFrom(typeRow.sla_hours);
    await conn.execute("UPDATE service_orders SET order_type_id = ?, sla_due_at = ? WHERE id = ?", [orderTypeId, slaDueAt, id]);
    await addOrderHistory(conn, id, req.user.id, "type_assigned", {
      fromStatus: order.status, toStatus: order.status, comment: "نوع سفارش توسط مدیر تعیین شد", meta: { order_type_id: orderTypeId }
    });
    await audit(conn, req.user.id, "order_type_assigned", "service_order", id, { orderTypeId, previous: order.order_type_id || null });
  });
  res.json({ ok: true });
}));

router.post("/api/orders/:id/reassign", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه سفارش");
  const userId = positiveInt(req.body.userId, "کارشناس");
  await withTransaction(async (conn) => {
    const order = await lockOrder(conn, id);
    if (!["claimed", "in_progress", "problem"].includes(order.status)) throw badRequest("تخصیص مجدد فقط برای سفارش‌های در جریان یا مشکل‌دار ممکن است.");
    if (Number(order.claimed_by) === userId) return;
    const [users] = await conn.execute("SELECT id, role, full_name FROM users WHERE id = ? AND is_active = 1 LIMIT 1", [userId]);
    if (!users.length) throw badRequest("کارشناس انتخاب‌شده پیدا نشد یا غیرفعال است.");
    const target = users[0];
    if (target.role !== "admin" && order.order_type_id) {
      const [rows] = await conn.execute("SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1", [order.order_type_id, userId]);
      if (!rows.length) throw badRequest("کارشناس انتخاب‌شده به این نوع سفارش دسترسی ندارد.");
    }
    await conn.execute("UPDATE service_orders SET claimed_by = ?, claimed_at = COALESCE(claimed_at, NOW()) WHERE id = ?", [userId, id]);
    await addOrderHistory(conn, id, req.user.id, "reassigned", {
      fromStatus: order.status, toStatus: order.status,
      comment: `تخصیص مجدد به ${target.full_name}`, meta: { from_user_id: order.claimed_by || null, to_user_id: userId }
    });
    await audit(conn, req.user.id, "order_reassigned", "service_order", id, { from: order.claimed_by || null, to: userId });
  });
  res.json({ ok: true });
}));

/* ------------------------------ dashboard (per-operator, monthly) ------------------------------ */

router.get("/api/orders/dashboard", authRequired, requireAnyPerm(ORDER_PERMS), asyncRoute(async (req, res) => {
  const pool = getPool();
  const today = tehranToday();
  const jNow = isoToJalali(today);
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : `${jNow.jy}-${pad2(jNow.jm)}`;
  const [jy, jm] = month.split("-").map(Number);
  let from;
  let to;
  try {
    from = jalaliToIso(jy, jm, 1);
    to = jalaliToIso(jy, jm, jalaliMonthLength(jy, jm));
  } catch (_) {
    throw badRequest("ماه انتخاب‌شده معتبر نیست.");
  }
  const adminView = isOrderAdmin(req.user);
  const [users] = adminView
    ? await pool.query(
      `SELECT DISTINCT u.id, u.full_name, u.role FROM users u
       WHERE u.is_active = 1 AND (
         u.role = 'admin'
         OR EXISTS (SELECT 1 FROM order_type_users otu WHERE otu.user_id = u.id)
         OR EXISTS (SELECT 1 FROM service_orders o WHERE o.claimed_by = u.id OR o.completed_by = u.id)
       ) ORDER BY u.full_name`
    )
    : [[{ id: req.user.id, full_name: req.user.fullName || req.user.username, role: req.user.role }]];

  const rows = [];
  for (const u of users) {
    const [[done]] = await pool.execute(
      `SELECT COUNT(*) AS done_count, COALESCE(SUM(o.amount), 0) AS done_amount,
         COALESCE(SUM(o.commission_amount), 0) AS commission_total,
         COALESCE(AVG(TIMESTAMPDIFF(MINUTE, COALESCE(o.claimed_at, o.created_at), o.completed_at)), 0) AS avg_minutes
       FROM service_orders o
       WHERE o.completed_by = ? AND o.status = 'done' AND o.completed_at >= ? AND o.completed_at < DATE_ADD(?, INTERVAL 1 DAY)`,
      [u.id, from, to]
    );
    const [[open]] = await pool.execute(
      "SELECT COUNT(*) AS c FROM service_orders WHERE claimed_by = ? AND status IN ('claimed','in_progress','problem','refund_requested')",
      [u.id]
    );
    const [[probs]] = await pool.execute("SELECT COUNT(*) AS c FROM service_orders WHERE claimed_by = ? AND status = 'problem'", [u.id]);
    const [[refs]] = await pool.execute(
      "SELECT COUNT(*) AS c FROM service_orders WHERE claimed_by = ? AND status = 'refunded' AND refunded_at >= ? AND refunded_at < DATE_ADD(?, INTERVAL 1 DAY)",
      [u.id, from, to]
    );
    let unpaidCount = 0;
    if (u.role === "admin") {
      const [[r]] = await pool.query("SELECT COUNT(*) AS c FROM service_orders WHERE status = 'unpaid_followup' AND followup_status <> 'closed'");
      unpaidCount = Number(r.c || 0);
    } else {
      const [[r]] = await pool.execute(
        `SELECT COUNT(*) AS c FROM service_orders o
         WHERE o.status = 'unpaid_followup' AND o.followup_status <> 'closed'
           AND EXISTS (SELECT 1 FROM order_type_users otu WHERE otu.order_type_id = o.order_type_id AND otu.user_id = ?)`,
        [u.id]
      );
      unpaidCount = Number(r.c || 0);
    }
    rows.push({
      user_id: u.id, full_name: u.full_name, role: u.role,
      done_count: Number(done.done_count || 0),
      done_amount: Number(done.done_amount || 0),
      commission_total: Number(done.commission_total || 0),
      avg_minutes: Math.round(Number(done.avg_minutes || 0)),
      open_count: Number(open.c || 0),
      problem_count: Number(probs.c || 0),
      refunded_count: Number(refs.c || 0),
      unpaid_open: unpaidCount
    });
  }
  const totals = rows.reduce((acc, r) => ({
    done_count: acc.done_count + r.done_count,
    done_amount: acc.done_amount + r.done_amount,
    commission_total: acc.commission_total + r.commission_total,
    open_count: acc.open_count + r.open_count,
    problem_count: acc.problem_count + r.problem_count,
    refunded_count: acc.refunded_count + r.refunded_count,
    unpaid_open: acc.unpaid_open + r.unpaid_open
  }), { done_count: 0, done_amount: 0, commission_total: 0, open_count: 0, problem_count: 0, refunded_count: 0, unpaid_open: 0 });
  res.json({
    month, label: jalaliMonthLabel(month), from, to, rows, totals,
    monthOptions: lastJalaliMonths(12, today).slice().reverse()
  });
}));

/* ------------------------------ admin settings ------------------------------ */

router.get("/api/orders/admin/settings", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const pool = getPool();
  const settings = await getOrdersSettings(pool);
  const [types] = await pool.query(
    `SELECT ot.*, (SELECT COUNT(*) FROM order_forms f WHERE f.order_type_id = ot.id) AS forms_count
     FROM order_types ot ORDER BY ot.sort_order, ot.id`
  );
  const [tu] = await pool.query(
    `SELECT otu.order_type_id, otu.user_id, otu.commission_percent, u.full_name
     FROM order_type_users otu JOIN users u ON u.id = otu.user_id ORDER BY u.full_name, u.id`
  );
  const [users] = await pool.query("SELECT id, full_name, role FROM users WHERE is_active = 1 ORDER BY full_name, id");
  const [formRows] = await pool.query("SELECT * FROM order_forms ORDER BY form_id");
  const [logs] = await pool.query("SELECT id, direction, ref, ok, http_code, message, created_at FROM bridge_log ORDER BY id DESC LIMIT 30");

  const typesOut = types.map((t) => ({
    ...t,
    commission_percent: Number(t.commission_percent || 0),
    users: tu.filter((x) => Number(x.order_type_id) === Number(t.id)).map((x) => ({
      user_id: x.user_id,
      full_name: x.full_name,
      commission_percent: x.commission_percent === null ? null : Number(x.commission_percent)
    }))
  }));
  const formsOut = formRows.map((f) => ({
    ...f,
    field_map: parseJson(f.field_map, {}) || {},
    field_meta: parseJson(f.field_meta, []) || []
  }));
  const bridge = bridgeConfig();
  let cursor = 0;
  let lastPullAt = null;
  let lastPullError = "";
  let lastPullItems = 0;
  try {
    cursor = Number(await getSetting(pool, "wp_pull_cursor", "0")) || 0;
    lastPullAt = await getSetting(pool, "wp_last_pull_at", null);
    lastPullError = (await getSetting(pool, "wp_last_pull_error", "")) || "";
    lastPullItems = Number(await getSetting(pool, "wp_last_pull_items", "0")) || 0;
  } catch (_) { /* ignore */ }
  res.json({
    settings,
    types: typesOut,
    forms: formsOut,
    users,
    logs,
    bridge: {
      configured: bridge.configured,
      wpBaseUrl: bridge.base,
      smsConfigured: isSmsConfigured(),
      smsLine: String(process.env.SMSIR_LINE_NUMBER || DEFAULT_LINE),
      cursor,
      lastPullAt,
      lastPullError,
      lastPullItems,
      pullIntervalMinutes: Number(process.env.WP_PULL_INTERVAL_MINUTES || 5)
    }
  });
}));

function parseTypePayload(body) {
  const title = clean(body.title, 160);
  if (!title) throw badRequest("عنوان نوع سفارش الزامی است.");
  const description = clean(body.description, 500);
  const pctRaw = body.commissionPercent === "" || body.commissionPercent === undefined || body.commissionPercent === null ? 0 : Number(body.commissionPercent);
  if (!Number.isFinite(pctRaw) || pctRaw < 0 || pctRaw > 100) throw badRequest("درصد پورسانت باید بین ۰ تا ۱۰۰ باشد.");
  const commissionPercent = Math.round(pctRaw * 100) / 100;
  const slaRaw = body.slaHours === "" || body.slaHours === undefined || body.slaHours === null ? null : Number(body.slaHours);
  if (slaRaw !== null && (!Number.isInteger(slaRaw) || slaRaw < 0 || slaRaw > 2000)) throw badRequest("مهلت SLA (ساعت) معتبر نیست.");
  const slaHours = slaRaw === 0 ? null : slaRaw;
  const notifyPaid = boolInt(body.notifyPaid, 0);
  const isActive = body.isActive === undefined ? 1 : boolInt(body.isActive, 0);
  const sortOrder = Number.isFinite(Number(body.sortOrder)) ? Math.trunc(Number(body.sortOrder)) : 0;
  const usersIn = Array.isArray(body.users) ? body.users : [];
  const users = [];
  const seen = new Set();
  for (const u of usersIn.slice(0, 200)) {
    const uid = Number(u && typeof u === "object" ? u.userId : u);
    if (!Number.isInteger(uid) || uid <= 0 || seen.has(uid)) continue;
    let pct = null;
    const raw = u && typeof u === "object" ? u.commissionPercent : undefined;
    if (raw !== "" && raw !== null && raw !== undefined) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) throw badRequest("درصد پورسانت اختصاصی کارشناس معتبر نیست.");
      pct = Math.round(n * 100) / 100;
    }
    seen.add(uid);
    users.push({ userId: uid, commissionPercent: pct });
  }
  return { title, description, commissionPercent, slaHours, notifyPaid, isActive, sortOrder, users };
}

async function saveTypeUsers(conn, typeId, users, actorId) {
  const ids = users.map((u) => u.userId);
  if (ids.length) {
    const [rows] = await conn.query(`SELECT id FROM users WHERE id IN (${ids.map(() => "?").join(",")}) AND is_active = 1`, ids);
    if (rows.length !== ids.length) throw badRequest("یکی از کاربران انتخاب‌شده پیدا نشد یا غیرفعال است.");
  }
  await conn.execute("DELETE FROM order_type_users WHERE order_type_id = ?", [typeId]);
  for (const u of users) {
    await conn.execute(
      "INSERT INTO order_type_users (order_type_id, user_id, commission_percent, added_by) VALUES (?, ?, ?, ?)",
      [typeId, u.userId, u.commissionPercent, actorId]
    );
  }
}

router.post("/api/orders/admin/order-types", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const data = parseTypePayload(req.body || {});
  const id = await withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO order_types (title, description, commission_percent, sla_hours, notify_paid, is_active, sort_order, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.title, data.description || null, data.commissionPercent, data.slaHours, data.notifyPaid, data.isActive, data.sortOrder, req.user.id]
    );
    await saveTypeUsers(conn, ins.insertId, data.users, req.user.id);
    await audit(conn, req.user.id, "order_type_created", "order_type", ins.insertId, { title: data.title, commissionPercent: data.commissionPercent });
    return ins.insertId;
  });
  res.status(201).json({ ok: true, id });
}));

router.put("/api/orders/admin/order-types/:id", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه نوع سفارش");
  const data = parseTypePayload(req.body || {});
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT id FROM order_types WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) throw notFound("نوع سفارش پیدا نشد.");
    await conn.execute(
      `UPDATE order_types SET title = ?, description = ?, commission_percent = ?, sla_hours = ?, notify_paid = ?, is_active = ?, sort_order = ? WHERE id = ?`,
      [data.title, data.description || null, data.commissionPercent, data.slaHours, data.notifyPaid, data.isActive, data.sortOrder, id]
    );
    await saveTypeUsers(conn, id, data.users, req.user.id);
    await audit(conn, req.user.id, "order_type_updated", "order_type", id, { title: data.title, commissionPercent: data.commissionPercent, users: data.users.length });
  });
  res.json({ ok: true });
}));

async function assignUnmappedOrders(conn, formId, orderTypeId, actorId) {
  const typeRow = await getTypeRow(conn, orderTypeId);
  const slaDue = typeRow && typeRow.sla_hours ? slaDueFrom(typeRow.sla_hours) : null;
  const [rows] = await conn.execute(
    "SELECT id, status FROM service_orders WHERE external_form_id = ? AND order_type_id IS NULL AND status IN ('unpaid_followup','new')",
    [formId]
  );
  for (const row of rows) {
    await conn.execute(
      "UPDATE service_orders SET order_type_id = ?, sla_due_at = CASE WHEN status = 'new' AND sla_due_at IS NULL AND ? IS NOT NULL THEN ? ELSE sla_due_at END WHERE id = ?",
      [orderTypeId, slaDue, slaDue, row.id]
    );
    await addOrderHistory(conn, row.id, actorId, "type_assigned", {
      fromStatus: row.status, toStatus: row.status, comment: "تعیین نوع سفارش بر اساس نگاشت فرم", meta: { order_type_id: orderTypeId, form_id: formId }
    });
  }
  return rows.length;
}

router.post("/api/orders/admin/forms", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const formId = positiveInt(req.body.formId, "شناسه فرم");
  if (formId > 999999) throw badRequest("شناسه فرم معتبر نیست.");
  const formTitle = clean(req.body.formTitle, 190) || null;
  const pool = getPool();
  const [existing] = await pool.execute("SELECT id FROM order_forms WHERE form_id = ? LIMIT 1", [formId]);
  if (existing.length) throw badRequest("این فرم قبلاً ثبت شده است.");
  await pool.execute(
    "INSERT INTO order_forms (form_id, form_title, auto_detected, is_active) VALUES (?, ?, 1, 1)",
    [formId, formTitle]
  );
  await audit(pool, req.user.id, "order_form_added", "order_form", formId, {});
  res.status(201).json({ ok: true });
}));

router.put("/api/orders/admin/forms/:formId", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const formId = positiveInt(req.params.formId, "شناسه فرم");
  const body = req.body || {};
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT * FROM order_forms WHERE form_id = ? LIMIT 1 FOR UPDATE", [formId]);
    if (!rows.length) throw notFound("این فرم ثبت نشده است.");
    const form = rows[0];
    const updates = [];
    const params = [];
    let orderTypeId = form.order_type_id;
    if (body.orderTypeId !== undefined) {
      const tid = body.orderTypeId === "" || body.orderTypeId === null ? null : positiveInt(body.orderTypeId, "نوع سفارش");
      if (tid) {
        const [t] = await conn.execute("SELECT id FROM order_types WHERE id = ? LIMIT 1", [tid]);
        if (!t.length) throw badRequest("نوع سفارش انتخاب‌شده پیدا نشد.");
      }
      orderTypeId = tid;
      updates.push("order_type_id = ?");
      params.push(tid);
    }
    if (body.formTitle !== undefined) {
      updates.push("form_title = ?");
      params.push(clean(body.formTitle, 190) || null);
    }
    if (body.isActive !== undefined) {
      updates.push("is_active = ?");
      params.push(boolInt(body.isActive, 0));
    }
    if (body.fieldMap && typeof body.fieldMap === "object") {
      const map = {};
      for (const key of FIELD_MAP_KEYS) {
        const v = clean(body.fieldMap[key], 40);
        if (v) map[key] = v;
      }
      updates.push("field_map = ?", "auto_detected = 0");
      params.push(JSON.stringify(map));
    }
    if (!updates.length) throw badRequest("داده‌ای برای ذخیره ارسال نشده است.");
    params.push(formId);
    await conn.execute(`UPDATE order_forms SET ${updates.join(", ")} WHERE form_id = ?`, params);
    let assigned = 0;
    if (orderTypeId) assigned = await assignUnmappedOrders(conn, formId, orderTypeId, req.user.id);
    await audit(conn, req.user.id, "order_form_updated", "order_form", formId, { orderTypeId: orderTypeId || null, assigned });
  });
  res.json({ ok: true });
}));

router.put("/api/orders/admin/settings", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const pool = getPool();
  const current = await getOrdersSettings(pool);
  const body = req.body || {};
  const next = {
    unpaidAutoSmsEnabled: body.unpaidAutoSmsEnabled === undefined ? current.unpaidAutoSmsEnabled : Boolean(body.unpaidAutoSmsEnabled),
    unpaidAutoSmsDelayMinutes: current.unpaidAutoSmsDelayMinutes,
    templates: { ...current.templates }
  };
  if (body.unpaidAutoSmsDelayMinutes !== undefined) {
    const d = Number(body.unpaidAutoSmsDelayMinutes);
    if (!Number.isInteger(d) || d < 1 || d > 1440) throw badRequest("تأخیر ارسال پیامک یادآوری باید بین ۱ تا ۱۴۴۰ دقیقه باشد.");
    next.unpaidAutoSmsDelayMinutes = d;
  }
  if (body.templates && typeof body.templates === "object") {
    for (const key of TEMPLATE_KEYS) {
      if (body.templates[key] === undefined) continue;
      const v = clean(body.templates[key], 600);
      if (v) next.templates[key] = v;
    }
  }
  await setSetting(pool, "orders_settings", JSON.stringify(next));
  await audit(pool, req.user.id, "order_settings_updated", "app_settings", null, { unpaidAutoSmsEnabled: next.unpaidAutoSmsEnabled, delay: next.unpaidAutoSmsDelayMinutes });
  res.json({ ok: true, settings: next });
}));

router.post("/api/orders/admin/bridge/ping", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  try {
    const data = await pingWordpress();
    res.json({ ok: true, data });
  } catch (error) {
    res.status(502).json({ error: error.message || "اتصال به وردپرس برقرار نشد." });
  }
}));

router.post("/api/orders/admin/bridge/pull", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  try {
    const result = await pullFromWordpress({ maxPages: 10, batchSize: 25 });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(502).json({ error: error.message || "همگام‌سازی با وردپرس ناموفق بود." });
  }
}));

router.post("/api/orders/admin/notifications/:id/retry", authRequired, requirePerm("orders.admin"), asyncRoute(async (req, res) => {
  const id = positiveInt(req.params.id, "شناسه پیامک");
  const pool = getPool();
  const [result] = await pool.execute(
    "UPDATE order_notifications SET status = 'queued', attempts = 0, last_error = NULL, sent_at = NULL WHERE id = ? AND status IN ('failed','skipped')",
    [id]
  );
  if (!result.affectedRows) throw badRequest("این پیامک قابل ارسال مجدد نیست.");
  kickNotifications();
  res.json({ ok: true });
}));

module.exports = router;
