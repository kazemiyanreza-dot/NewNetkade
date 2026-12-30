const { withTransaction } = require("../db");
const { clean, positiveInt, parseJson, audit } = require("../helpers");
const { can, canAny, customerScope, canAccessCustomer } = require("../access");
const { getOrdersSettings, normalizePhone } = require("../orders/service");
const { computeDashboard } = require("../dashboard");

const ORDER_PERMS = ["orders.view", "orders.manage", "orders.finance", "orders.admin"];
const ORDER_STATUSES = ["unpaid_followup", "new", "claimed", "in_progress", "done", "problem", "refund_requested", "refunded", "cancelled"];
const STATUS_LABELS = {
  unpaid_followup: "پیگیری پرداخت‌نشده", new: "جدید", claimed: "برداشته‌شده", in_progress: "در حال انجام",
  done: "انجام‌شده", problem: "مشکل‌دار", refund_requested: "درخواست استرداد", refunded: "استردادشده", cancelled: "لغوشده"
};
const PAYMENT_LABELS = { paid: "پرداخت‌شده", unpaid: "پرداخت‌نشده", refunded: "استردادشده", free: "رایگان" };

const isOrderAdmin = (user) => can(user, "orders.admin");
const canFinanceOrders = (user) => canAny(user, ["orders.finance", "orders.admin"]);
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function typeScopeSql(user, alias = "o") {
  if (isOrderAdmin(user)) return { sql: "", params: [] };
  return {
    sql: ` AND EXISTS (SELECT 1 FROM order_type_users otu WHERE otu.order_type_id = ${alias}.order_type_id AND otu.user_id = ?)`,
    params: [user.id]
  };
}

function assertOrderPerm(user) {
  if (!canAny(user, ORDER_PERMS)) throw new Error("شما مجوز مشاهدهٔ سفارش‌های سایت را ندارید.");
}

function assertManageAndAdmin(user) {
  if (!can(user, "assistant.manage")) throw new Error("شما مجوز اعمال تغییرات با دستیار (assistant.manage) را ندارید.");
  if (!can(user, "orders.admin")) throw new Error("این تغییر فقط برای مدیر سفارش‌های سایت (orders.admin) مجاز است.");
}

function statusLabel(code) {
  return STATUS_LABELS[code] || code || "";
}

function paymentLabel(code) {
  return PAYMENT_LABELS[code] || code || "";
}

async function hasTypeAccess(db, user, orderTypeId) {
  if (isOrderAdmin(user)) return true;
  if (!orderTypeId) return false;
  const [rows] = await db.execute("SELECT 1 FROM order_type_users WHERE order_type_id = ? AND user_id = ? LIMIT 1", [orderTypeId, user.id]);
  return rows.length > 0;
}

/* ------------------------------- read tools ------------------------------- */

async function searchOrders({ db, user, args }) {
  assertOrderPerm(user);
  const where = ["1=1"];
  const params = [];
  const s = typeScopeSql(user, "o");
  if (s.sql) { where.push(`1=1${s.sql}`); params.push(...s.params); }
  const q = clean(args.q, 100);
  if (q) {
    where.push("(o.customer_name LIKE ? OR o.customer_phone LIKE ? OR o.tracking_number LIKE ? OR o.transaction_id LIKE ? OR CAST(o.id AS CHAR) = ? OR o.form_title LIKE ?)");
    const like = `%${q}%`;
    const digits = q.replace(/\D/g, "");
    params.push(like, like, like, like, digits || q, like);
  }
  const status = clean(args.status, 30);
  if (status) {
    if (!ORDER_STATUSES.includes(status)) throw new Error(`وضعیت نامعتبر است. مقادیر مجاز: ${ORDER_STATUSES.join("، ")}`);
    where.push("o.status = ?"); params.push(status);
  }
  const typeId = Number(args.typeId);
  if (Number.isInteger(typeId) && typeId > 0) { where.push("o.order_type_id = ?"); params.push(typeId); }
  if (DATE_RE.test(String(args.from || ""))) { where.push("COALESCE(o.source_created_at, o.created_at) >= ?"); params.push(`${args.from} 00:00:00`); }
  if (DATE_RE.test(String(args.to || ""))) { where.push("COALESCE(o.source_created_at, o.created_at) < DATE_ADD(?, INTERVAL 1 DAY)"); params.push(String(args.to)); }
  const limit = Math.min(20, Math.max(1, Number.parseInt(args.limit, 10) || 10));
  const [rows] = await db.query(
    `SELECT o.id, o.order_type_id, o.status, o.payment_status, o.payment_method, o.amount, o.currency,
       o.customer_name, o.customer_phone, o.province, o.tracking_number, o.transaction_id, o.form_title,
       o.source_created_at, o.created_at, o.completed_at, o.claimed_by, o.completed_by,
       o.commission_percent, o.commission_amount, o.refund_amount,
       ot.title AS order_type_title, cl.full_name AS claimed_by_name, co.full_name AS completed_by_name
     FROM service_orders o
     LEFT JOIN order_types ot ON ot.id = o.order_type_id
     LEFT JOIN users cl ON cl.id = o.claimed_by
     LEFT JOIN users co ON co.id = o.completed_by
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(o.source_created_at, o.created_at) DESC, o.id DESC
     LIMIT ?`,
    [...params, limit]
  );
  const reveal = isOrderAdmin(user) || canFinanceOrders(user);
  const orders = rows.map((r) => {
    const out = {
      id: r.id, order_type_id: r.order_type_id, order_type_title: r.order_type_title || "بدون نوع",
      status: r.status, status_label: statusLabel(r.status), payment_status: r.payment_status, payment_status_label: paymentLabel(r.payment_status),
      amount: Number(r.amount || 0), currency: r.currency || "IRT", customer_name: r.customer_name, customer_phone: r.customer_phone,
      province: r.province, tracking_number: r.tracking_number, form_title: r.form_title,
      source_created_at: r.source_created_at, created_at: r.created_at, completed_at: r.completed_at,
      claimed_by_name: r.claimed_by_name || null, completed_by_name: r.completed_by_name || null
    };
    if (reveal || Number(r.completed_by) === Number(user.id)) {
      out.commission_percent = r.commission_percent === null ? null : Number(r.commission_percent);
      out.commission_amount = r.commission_amount === null ? null : Number(r.commission_amount);
    }
    return out;
  });
  return { count: orders.length, orders, note: "حداکثر ۲۰ نتیجه؛ برای جزئیات بیشتر get_order را با شناسه صدا بزنید." };
}

async function getOrder({ db, user, args }) {
  assertOrderPerm(user);
  const id = positiveInt(args.orderId, "شناسه سفارش");
  const [rows] = await db.execute(
    `SELECT o.*, ot.title AS order_type_title, ot.icon AS order_type_icon, ot.commission_percent AS type_commission_percent,
       cl.full_name AS claimed_by_name, co.full_name AS completed_by_name, pb.full_name AS problem_by_name,
       rr.full_name AS refund_requested_by_name, rd.full_name AS refund_decided_by_name, re.full_name AS refund_executed_by_name
     FROM service_orders o
     LEFT JOIN order_types ot ON ot.id = o.order_type_id
     LEFT JOIN users cl ON cl.id = o.claimed_by
     LEFT JOIN users co ON co.id = o.completed_by
     LEFT JOIN users pb ON pb.id = o.problem_by
     LEFT JOIN users rr ON rr.id = o.refund_requested_by
     LEFT JOIN users rd ON rd.id = o.refund_decided_by
     LEFT JOIN users re ON re.id = o.refund_executed_by
     WHERE o.id = ? LIMIT 1`,
    [id]
  );
  if (!rows.length) throw new Error("سفارش پیدا نشد.");
  const o = rows[0];
  const allowed = isOrderAdmin(user)
    || Number(o.claimed_by) === Number(user.id)
    || Number(o.completed_by) === Number(user.id)
    || (can(user, "orders.finance") && ["problem", "refund_requested", "refunded"].includes(o.status))
    || (await hasTypeAccess(db, user, o.order_type_id));
  if (!allowed) throw new Error("به این سفارش دسترسی ندارید.");
  const [history] = await db.execute(
    `SELECT h.event_type, h.from_status, h.to_status, h.comment, h.created_at, u.full_name AS user_name
     FROM order_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.order_id = ? ORDER BY h.id DESC LIMIT 10`,
    [id]
  );
  const [followups] = await db.execute(
    `SELECT f.method, f.result, f.note, f.created_at, u.full_name AS user_name
     FROM order_followups f LEFT JOIN users u ON u.id = f.user_id WHERE f.order_id = ? ORDER BY f.id DESC LIMIT 5`,
    [id]
  );
  const reveal = isOrderAdmin(user) || canFinanceOrders(user) || Number(o.completed_by) === Number(user.id);
  const order = {
    id: o.id, order_type_id: o.order_type_id, order_type_title: o.order_type_title || "بدون نوع",
    status: o.status, status_label: statusLabel(o.status), payment_status: o.payment_status, payment_status_label: paymentLabel(o.payment_status),
    payment_method: o.payment_method, amount: Number(o.amount || 0), currency: o.currency || "IRT",
    customer_id: o.customer_id, customer_name: o.customer_name, customer_phone: o.customer_phone, province: o.province,
    form_title: o.form_title, tracking_number: o.tracking_number, transaction_id: o.transaction_id,
    problem_reason: o.problem_reason, refund_amount: Number(o.refund_amount || 0),
    source_created_at: o.source_created_at, created_at: o.created_at, claimed_at: o.claimed_at, completed_at: o.completed_at,
    claimed_by_name: o.claimed_by_name || null, completed_by_name: o.completed_by_name || null,
    followup_status: o.followup_status, followup_count: Number(o.followup_count || 0)
  };
  if (reveal) {
    order.commission_percent = o.commission_percent === null ? null : Number(o.commission_percent);
    order.commission_amount = o.commission_amount === null ? null : Number(o.commission_amount);
  }
  const fields = parseJson(o.fields_json, {}) || {};
  const fieldsText = JSON.stringify(fields).slice(0, 3000);
  return {
    order,
    history: history.map((h) => ({ ...h, from_status_label: h.from_status ? statusLabel(h.from_status) : null, to_status_label: h.to_status ? statusLabel(h.to_status) : null })),
    followups,
    form_fields: fieldsText
  };
}

async function searchCustomers({ db, user, args }) {
  const q = clean(args.q, 100);
  const source = args.source === "site" ? "site" : "manual";
  const limit = Math.min(20, Math.max(1, Number.parseInt(args.limit, 10) || 10));
  if (source === "site") {
    if (!canAny(user, ["orders.finance", "orders.admin"])) throw new Error("دسترسی به مشتریان سایت فقط برای مدیر یا مالی سفارش‌های سایت مجاز است.");
    const where = ["c.source = 'site'"];
    const params = [];
    if (q) { where.push("(c.full_name LIKE ? OR c.phone LIKE ? OR c.national_id LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const [rows] = await db.query(
      `SELECT c.id, c.full_name, c.phone, c.national_id, c.address, c.created_at,
         COUNT(so.id) AS orders_count,
         COALESCE(SUM(CASE WHEN so.payment_status IN ('paid','refunded') THEN 1 ELSE 0 END), 0) AS paid_count,
         COALESCE(SUM(CASE WHEN so.payment_status IN ('paid','refunded') THEN so.amount ELSE 0 END), 0) AS paid_total,
         COALESCE(SUM(CASE WHEN so.payment_status = 'refunded' THEN so.refund_amount ELSE 0 END), 0) AS refund_total
       FROM customers c LEFT JOIN service_orders so ON so.customer_id = c.id
       WHERE ${where.join(" AND ")}
       GROUP BY c.id, c.full_name, c.phone, c.national_id, c.address, c.created_at
       ORDER BY c.id DESC LIMIT ?`,
      [...params, limit]
    );
    return {
      source: "site", count: rows.length,
      customers: rows.map((r) => ({
        id: r.id, full_name: r.full_name, phone: r.phone, national_id: r.national_id, address: r.address,
        source: "site", orders_count: Number(r.orders_count || 0), paid_count: Number(r.paid_count || 0),
        paid_total: Number(r.paid_total || 0), refund_total: Number(r.refund_total || 0), created_at: r.created_at
      }))
    };
  }
  const scope = customerScope(user, "c");
  const where = ["c.source <> 'site'"];
  const params = [];
  if (q) {
    where.push("(c.full_name LIKE ? OR c.phone LIKE ? OR c.company_name LIKE ? OR c.representative_name LIKE ? OR c.location LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const [rows] = await db.query(
    `SELECT c.id, c.customer_type, c.full_name, c.company_name, c.representative_name, c.phone, c.address, c.location, c.is_active,
       (SELECT COUNT(*) FROM project_members pm WHERE pm.customer_id = c.id) AS projects_count,
       COALESCE((SELECT SUM(i.total) FROM invoices i WHERE i.customer_id = c.id AND i.doc_type = 'sales' AND i.status = 'issued'), 0) AS invoiced_total,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.customer_id = c.id AND pay.direction = 'in' AND pay.voided_at IS NULL AND (pay.method <> 'cheque' OR pay.cheque_status IS NULL OR pay.cheque_status <> 'returned')), 0) AS received_total
     FROM customers c
     WHERE ${where.join(" AND ")} ${scope.sql}
     ORDER BY c.id DESC LIMIT ?`,
    [...params, ...scope.params, limit]
  );
  return {
    source: "manual", count: rows.length,
    customers: rows.map((r) => ({
      id: r.id, customer_type: r.customer_type, full_name: r.full_name, company_name: r.company_name,
      representative_name: r.representative_name, phone: r.phone, address: r.address, location: r.location,
      is_active: Boolean(Number(r.is_active)), source: "manual", projects_count: Number(r.projects_count || 0),
      invoiced_total: Number(r.invoiced_total || 0), received_total: Number(r.received_total || 0),
      balance: Number(r.invoiced_total || 0) - Number(r.received_total || 0)
    }))
  };
}

async function getCustomerHistory({ db, user, args }) {
  let customer = null;
  if (args.customerId !== undefined && args.customerId !== null && args.customerId !== "") {
    const id = positiveInt(args.customerId, "شناسه مشتری");
    const [rows] = await db.execute("SELECT * FROM customers WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) throw new Error("مشتری پیدا نشد.");
    customer = rows[0];
  } else if (clean(args.phone, 30)) {
    const raw = clean(args.phone, 30);
    const phone = normalizePhone(raw) || raw.replace(/\D/g, "");
    if (phone.length < 4) throw new Error("شمارهٔ تماس معتبر نیست.");
    const [rows] = await db.execute(
      "SELECT * FROM customers WHERE phone LIKE ? ORDER BY (source = 'site') DESC, id DESC LIMIT 6",
      [`%${phone.slice(-10)}%`]
    );
    if (!rows.length) throw new Error("مشتری با این شماره پیدا نشد.");
    const visible = [];
    for (const r of rows) {
      if (r.source === "site") { if (canAny(user, ["orders.finance", "orders.admin"])) visible.push(r); }
      else if (await canAccessCustomer(user, r.id)) visible.push(r);
    }
    if (!visible.length) {
      if (rows.some((r) => r.source === "site")) throw new Error("پروندهٔ مشتریان سایت فقط برای مدیر یا مالی سفارش‌های سایت در دسترس است.");
      throw new Error("مشتری با این شماره در محدودهٔ دسترسی شما پیدا نشد.");
    }
    if (visible.length > 1) {
      return {
        ambiguous: true,
        matches: visible.map((r) => ({ id: r.id, full_name: r.full_name, phone: r.phone, source: r.source || "manual" })),
        note: "چند مشتری با این شماره پیدا شد؛ لطفاً با customerId مشخص کنید."
      };
    }
    customer = visible[0];
  } else {
    throw new Error("برای مشاهدهٔ تاریخچه، customerId یا phone لازم است.");
  }

  const isSite = customer.source === "site";
  const full = canFinanceOrders(user);
  if (isSite && !full) throw new Error("پروندهٔ مشتریان سایت فقط برای مدیر یا مالی سفارش‌های سایت در دسترس است.");
  if (!isSite && !(await canAccessCustomer(user, customer.id))) throw new Error("به پروندهٔ این مشتری دسترسی ندارید.");

  const canOrders = canAny(user, ORDER_PERMS);
  let orders = [];
  if (canOrders) {
    const where = ["(o.customer_id = ? OR (o.customer_phone IS NOT NULL AND o.customer_phone = ?))"];
    const params = [customer.id, customer.phone || "__none__"];
    if (!full) {
      const s = typeScopeSql(user, "o");
      if (s.sql) { where.push(`1=1${s.sql}`); params.push(...s.params); }
    }
    const [rows] = await db.query(
      `SELECT o.id, o.order_type_id, o.status, o.payment_status, o.amount, o.refund_amount, o.tracking_number, o.transaction_id,
         o.commission_percent, o.commission_amount, o.source_created_at, o.created_at, o.completed_at, o.customer_name, o.customer_phone,
         ot.title AS order_type_title, co.full_name AS completed_by_name
       FROM service_orders o
       LEFT JOIN order_types ot ON ot.id = o.order_type_id
       LEFT JOIN users co ON co.id = o.completed_by
       WHERE ${where.join(" AND ")}
       ORDER BY COALESCE(o.source_created_at, o.created_at) DESC, o.id DESC LIMIT 100`,
      params
    );
    orders = rows.map((r) => {
      const out = {
        id: r.id, order_type_id: r.order_type_id, order_type_title: r.order_type_title || "بدون نوع",
        status: r.status, status_label: statusLabel(r.status), payment_status: r.payment_status, payment_status_label: paymentLabel(r.payment_status),
        tracking_number: r.tracking_number, source_created_at: r.source_created_at, created_at: r.created_at, completed_at: r.completed_at,
        completed_by_name: r.completed_by_name || null
      };
      if (full) {
        out.amount = Number(r.amount || 0);
        out.refund_amount = Number(r.refund_amount || 0);
        out.transaction_id = r.transaction_id;
        out.commission_percent = r.commission_percent === null ? null : Number(r.commission_percent);
        out.commission_amount = r.commission_amount === null ? null : Number(r.commission_amount);
      }
      return out;
    });
  }

  const base = {
    id: customer.id, full_name: customer.full_name, phone: customer.phone, source: isSite ? "site" : "manual",
    created_at: customer.created_at
  };
  if (isSite || full) {
    base.national_id = customer.national_id || null;
    base.address = customer.address || null;
  }
  const result = {
    customer: base,
    access: full ? "full" : "limited",
    orders_count: orders.length,
    orders
  };
  if (!canOrders) result.note = "شما مجوز مشاهدهٔ سفارش‌های سایت را ندارید؛ فقط اطلاعات مشتری نمایش داده شد.";
  if (full) {
    const paid = orders.filter((o) => ["paid", "refunded"].includes(o.payment_status));
    result.financial = {
      paid_orders: paid.length,
      paid_total: paid.reduce((s, o) => s + Number(o.amount || 0), 0),
      refund_total: orders.reduce((s, o) => s + Number(o.refund_amount || 0), 0)
    };
  } else if (isSite) {
    result.note = "جزئیات مالی سفارش‌ها فقط برای مدیر یا مالی سفارش‌های سایت نمایش داده می‌شود.";
  }
  return result;
}

async function getOrdersSummary({ db, user }) {
  assertOrderPerm(user);
  const scope = typeScopeSql(user, "o");
  const settings = await getOrdersSettings(db);
  const grace = Math.max(0, Number(settings.unpaidGraceMinutes) || 0);
  const [[row]] = await db.query(
    `SELECT
       COALESCE(SUM(CASE WHEN o.status = 'new' THEN 1 ELSE 0 END), 0) AS queue_count,
       COALESCE(SUM(CASE WHEN o.claimed_by = ? AND o.status IN ('claimed','in_progress','problem','refund_requested') THEN 1 ELSE 0 END), 0) AS mine_count,
       COALESCE(SUM(CASE WHEN o.status = 'unpaid_followup' AND o.followup_status = 'pending' AND o.created_at <= DATE_SUB(NOW(), INTERVAL ${grace} MINUTE) THEN 1 ELSE 0 END), 0) AS unpaid_pending,
       COALESCE(SUM(CASE WHEN o.status = 'unpaid_followup' AND o.followup_status <> 'closed' AND o.created_at <= DATE_SUB(NOW(), INTERVAL ${grace} MINUTE) THEN 1 ELSE 0 END), 0) AS unpaid_open,
       COALESCE(SUM(CASE WHEN o.status = 'unpaid_followup' AND o.followup_status = 'closed' THEN 1 ELSE 0 END), 0) AS unpaid_closed,
       COALESCE(SUM(CASE WHEN o.status = 'problem' THEN 1 ELSE 0 END), 0) AS problems
     FROM service_orders o WHERE 1=1 ${scope.sql}`,
    [user.id, ...scope.params]
  );
  let financePending = 0;
  let unmapped = 0;
  if (canFinanceOrders(user)) {
    const [[r]] = await db.query("SELECT COUNT(*) AS c FROM service_orders WHERE status = 'refund_requested'");
    financePending = Number(r.c || 0);
  }
  if (isOrderAdmin(user)) {
    const [[r]] = await db.query("SELECT COUNT(*) AS c FROM service_orders WHERE order_type_id IS NULL AND status IN ('new','unpaid_followup')");
    unmapped = Number(r.c || 0);
  }
  let types = [];
  if (isOrderAdmin(user) || can(user, "orders.finance")) {
    const [rows] = await db.query("SELECT id, title FROM order_types ORDER BY sort_order, id");
    types = rows;
  } else {
    const [rows] = await db.execute(
      "SELECT ot.id, ot.title FROM order_types ot JOIN order_type_users otu ON otu.order_type_id = ot.id WHERE otu.user_id = ? ORDER BY ot.sort_order, ot.id",
      [user.id]
    );
    types = rows;
  }
  return {
    queue: Number(row.queue_count || 0),
    mine: Number(row.mine_count || 0),
    unpaidPending: Number(row.unpaid_pending || 0),
    unpaidOpen: Number(row.unpaid_open || 0),
    unpaidClosed: Number(row.unpaid_closed || 0),
    problems: Number(row.problems || 0),
    financePending,
    unmapped,
    visibleTypes: types
  };
}

async function getDashboardSummary({ user }) {
  return computeDashboard(user);
}

async function listOrderTypes({ db, user }) {
  const admin = isOrderAdmin(user);
  if (admin) {
    const [types] = await db.query("SELECT id, title, slug, description, icon, commission_percent, sla_hours, notify_paid, is_active, sort_order FROM order_types ORDER BY sort_order, id");
    const [tu] = await db.query(
      `SELECT otu.order_type_id, otu.user_id, otu.commission_percent, u.full_name
       FROM order_type_users otu JOIN users u ON u.id = otu.user_id ORDER BY u.full_name, u.id`
    );
    return {
      types: types.map((t) => ({
        ...t,
        commission_percent: Number(t.commission_percent || 0),
        notify_paid: Boolean(Number(t.notify_paid)),
        is_active: Boolean(Number(t.is_active)),
        user_rates: tu.filter((x) => Number(x.order_type_id) === Number(t.id)).map((x) => ({
          user_id: x.user_id, full_name: x.full_name, commission_percent: x.commission_percent === null ? null : Number(x.commission_percent)
        }))
      }))
    };
  }
  const [types] = await db.query("SELECT id, title, slug, icon, sla_hours, is_active, sort_order FROM order_types ORDER BY sort_order, id");
  return { types: types.map((t) => ({ ...t, is_active: Boolean(Number(t.is_active)) })) };
}

async function getOrderSettingsTool({ db, user }) {
  if (!isOrderAdmin(user)) throw new Error("مشاهدهٔ تنظیمات سفارش‌ها فقط برای مدیر سفارش‌های سایت (orders.admin) مجاز است.");
  return getOrdersSettings(db);
}

/* ------------------------------- write tools ------------------------------- */

async function updateOrderTypeInfo({ db, user, args }) {
  assertManageAndAdmin(user);
  const id = positiveInt(args.orderTypeId, "شناسه نوع سفارش");
  const sets = [];
  const params = [];
  const changed = {};
  if (args.title !== undefined) {
    const title = clean(args.title, 160);
    if (!title) throw new Error("عنوان نوع سفارش نمی‌تواند خالی باشد.");
    sets.push("title = ?"); params.push(title); changed.title = title;
  }
  if (args.description !== undefined) {
    const description = clean(args.description, 1000);
    sets.push("description = ?"); params.push(description || null); changed.description = description || null;
  }
  if (args.slaHours !== undefined) {
    if (args.slaHours === null || args.slaHours === "") {
      sets.push("sla_hours = NULL"); changed.sla_hours = null;
    } else {
      const n = Number(args.slaHours);
      if (!Number.isInteger(n) || n < 1 || n > 720) throw new Error("مهلت SLA باید عدد صحیح بین ۱ تا ۷۲۰ ساعت باشد.");
      sets.push("sla_hours = ?"); params.push(n); changed.sla_hours = n;
    }
  }
  if (args.sortOrder !== undefined) {
    const n = Number(args.sortOrder);
    if (!Number.isInteger(n) || n < -100000 || n > 100000) throw new Error("ترتیب نمایش باید عدد صحیح باشد.");
    sets.push("sort_order = ?"); params.push(n); changed.sort_order = n;
  }
  if (!sets.length) throw new Error("حداقل یکی از فیلدهای title، description، slaHours یا sortOrder لازم است.");
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT * FROM order_types WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
    if (!rows.length) throw new Error("نوع سفارش پیدا نشد.");
    await conn.execute(`UPDATE order_types SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
    await audit(conn, user.id, "assistant_update_order_type_info", "order_type", id, {
      via: "assistant", changes: changed, before: { title: rows[0].title, description: rows[0].description, sla_hours: rows[0].sla_hours, sort_order: rows[0].sort_order }
    });
    return { ok: true, applied: true, orderTypeId: id, title: changed.title !== undefined ? changed.title : rows[0].title, changes: changed };
  });
}

function validateCommissionPercent(value, label = "نرخ پورسانت") {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`${label} باید عددی بین ۰ تا ۱۰۰ باشد.`);
  return round2(n);
}

async function prepareSetOrderTypeCommission({ db, user, args }) {
  assertManageAndAdmin(user);
  const id = positiveInt(args.orderTypeId, "شناسه نوع سفارش");
  const pct = validateCommissionPercent(args.commissionPercent);
  const [rows] = await db.execute("SELECT id, title, commission_percent FROM order_types WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) throw new Error("نوع سفارش پیدا نشد.");
  const row = rows[0];
  const oldValue = round2(Number(row.commission_percent || 0));
  if (oldValue === pct) throw new Error(`نرخ پورسانت «${row.title}» همین الان ${pct}٪ است؛ تغییری لازم نیست.`);
  const snapshot = [{ table: "order_types", id, field: "commission_percent", oldValue, newValue: pct }];
  const previewRows = [{ label: `نوع سفارش «${row.title}» — نرخ پیش‌فرض پورسانت`, from: oldValue, to: pct }];
  return {
    title: "تعیین نرخ پورسانت یک نوع سفارش",
    summary: `نرخ پیش‌فرض پورسانت «${row.title}» از ${oldValue}٪ به ${pct}٪ تغییر می‌کند. سفارش‌های انجام‌شده تغییری نمی‌کنند.`,
    rows: previewRows,
    snapshot
  };
}

async function prepareAdjustAllCommissions({ db, user, args }) {
  assertManageAndAdmin(user);
  const delta = Number(args.delta);
  if (!Number.isFinite(delta) || delta < -100 || delta > 100) throw new Error("مقدار تغییر (delta) باید عددی بین ۱۰۰- تا ۱۰۰+ واحد درصد باشد.");
  const d = round2(delta);
  if (d === 0) throw new Error("مقدار تغییر نمی‌تواند صفر باشد.");
  const [types] = await db.query("SELECT id, title, commission_percent FROM order_types ORDER BY sort_order, id");
  const [overrides] = await db.query(
    `SELECT otu.id, otu.commission_percent, ot.title, u.full_name
     FROM order_type_users otu JOIN order_types ot ON ot.id = otu.order_type_id JOIN users u ON u.id = otu.user_id
     WHERE otu.commission_percent IS NOT NULL ORDER BY ot.sort_order, u.full_name, otu.id`
  );
  const targets = [];
  for (const t of types) {
    const oldValue = round2(Number(t.commission_percent || 0));
    targets.push({
      table: "order_types", id: t.id, field: "commission_percent", oldValue, newValue: round2(oldValue + d),
      label: `نرخ پیش‌فرض — ${t.title}`
    });
  }
  for (const o of overrides) {
    const oldValue = round2(Number(o.commission_percent));
    targets.push({
      table: "order_type_users", id: o.id, field: "commission_percent", oldValue, newValue: round2(oldValue + d),
      label: `نرخ اختصاصی — ${o.full_name} / ${o.title}`
    });
  }
  if (!targets.length) throw new Error("هیچ نرخ پورسانتی برای تغییر پیدا نشد.");
  const overflow = targets.filter((t) => t.newValue < 0 || t.newValue > 100);
  if (overflow.length) {
    const sample = overflow.slice(0, 5).map((t) => `${t.label} (${t.oldValue}٪ → ${t.newValue}٪)`).join("؛ ");
    throw new Error(`با این تغییر ${overflow.length} نرخ از بازهٔ مجاز ۰ تا ۱۰۰ خارج می‌شود: ${sample}. هیچ تغییری انجام نشد؛ مقدار کمتری انتخاب کنید.`);
  }
  const direction = d > 0 ? "افزایش" : "کاهش";
  const abs = Math.abs(d);
  const overrideCount = overrides.length;
  return {
    title: `${direction} ${abs} واحد درصدی پورسانت‌ها`,
    summary: `${direction} ${abs} واحد درصد (${d > 0 ? "+" : ""}${d}) روی ${types.length} نرخ پیش‌فرض${overrideCount ? ` و ${overrideCount} نرخ اختصاصی کاربران` : ""} اعمال می‌شود. سفارش‌های انجام‌شده تغییری نمی‌کنند.`,
    rows: targets.map((t) => ({ label: t.label, from: t.oldValue, to: t.newValue })),
    snapshot: targets.map(({ table, id, field, oldValue, newValue }) => ({ table, id, field, oldValue, newValue }))
  };
}

/* ------------------------------- registry ------------------------------- */

const TOOLS = [
  {
    name: "search_orders", risk: "read",
    description: "جست‌وجوی سفارش‌های سایت با نام یا موبایل مشتری، کد سفارش، کد پیگیری، شمارهٔ تراکنش یا عنوان فرم؛ فیلتر وضعیت/نوع/بازهٔ تاریخ میلادی (YYYY-MM-DD). فقط سفارش‌های در محدودهٔ دسترسی کاربر. حداکثر ۲۰ نتیجه.",
    parameters: {
      type: "object",
      properties: {
        q: { type: "string", description: "متن جست‌وجو: نام مشتری، موبایل، کد سفارش، کد پیگیری یا شمارهٔ تراکنش" },
        status: { type: "string", enum: ORDER_STATUSES, description: "فیلتر وضعیت سفارش" },
        typeId: { type: "integer", description: "شناسهٔ نوع سفارش" },
        from: { type: "string", description: "از تاریخ میلادی YYYY-MM-DD" },
        to: { type: "string", description: "تا تاریخ میلادی YYYY-MM-DD" },
        limit: { type: "integer", description: "تعداد نتیجه (۱ تا ۲۰، پیش‌فرض ۱۰)" }
      }
    },
    run: searchOrders
  },
  {
    name: "get_order", risk: "read",
    description: "جزئیات کامل یک سفارش سایت با شناسه: وضعیت، نوع، مبلغ، مشتری، کد پیگیری، تاریخ‌ها، ۱۰ رویداد آخر تاریخچه و ۵ پیگیری آخر. فقط اگر کاربر به آن سفارش دسترسی داشته باشد.",
    parameters: { type: "object", properties: { orderId: { type: "integer", description: "شناسهٔ سفارش" } }, required: ["orderId"] },
    run: getOrder
  },
  {
    name: "search_customers", risk: "read",
    description: "جست‌وجوی مشتریان با نام، موبایل، شرکت یا موقعیت. source=manual مشتریان دستی/کسب‌وکار (با محدودهٔ دسترسی کاربر) و source=site مشتریان سفارش‌های سایت (فقط مدیر/مالی سفارش‌ها). حداکثر ۲۰ نتیجه.",
    parameters: {
      type: "object",
      properties: {
        q: { type: "string", description: "نام، موبایل، شرکت، کد ملی یا موقعیت" },
        source: { type: "string", enum: ["manual", "site"], description: "manual = مشتریان دستی (پیش‌فرض)، site = مشتریان سایت" },
        limit: { type: "integer", description: "تعداد نتیجه (۱ تا ۲۰)" }
      }
    },
    run: searchCustomers
  },
  {
    name: "get_customer_history", risk: "read",
    description: "پیدا کردن مشترک و تاریخچهٔ سفارش‌هایش با customerId یا شمارهٔ موبایل (phone). برای مشتریان سایت خلاصهٔ مالی هم برمی‌گردد (فقط مدیر/مالی). برای اپراتور فقط سفارش‌های نوع‌های مجاز و بدون دادهٔ مالی.",
    parameters: {
      type: "object",
      properties: {
        customerId: { type: "integer", description: "شناسهٔ مشتری" },
        phone: { type: "string", description: "شمارهٔ موبایل مشتری (مثل 0912...)" }
      }
    },
    run: getCustomerHistory
  },
  {
    name: "get_orders_summary", risk: "read",
    description: "شمارش سفارش‌های سایت بر اساس صف/وضعیت در محدودهٔ دید کاربر: صف جدید، در اختیار من، پیگیری پرداخت‌نشده (باز/بسته)، مشکلات، در انتظار مالی، بدون نوع و فهرست انواع قابل مشاهده.",
    parameters: { type: "object", properties: {} },
    run: getOrdersSummary
  },
  {
    name: "get_dashboard_summary", risk: "read",
    description: "خلاصهٔ داشبورد بر اساس دسترسی کاربر: تعداد مشتریان فعال، پروژه‌ها، وظایف (باز/معوق/انجام‌شده)، خلاصهٔ مالی (مطالبات، دریافتی/پرداختی این ماه) در صورت مجوز، و خلاصهٔ انبار در صورت مجوز.",
    parameters: { type: "object", properties: {} },
    run: getDashboardSummary
  },
  {
    name: "list_order_types", risk: "read",
    description: "فهرست انواع سفارش سایت. نرخ‌های پورسانت (پیش‌فرض و اختصاصی کاربران) فقط برای مدیر سفارش‌ها برگردانده می‌شود.",
    parameters: { type: "object", properties: {} },
    run: listOrderTypes
  },
  {
    name: "get_order_settings", risk: "read",
    description: "تنظیمات سفارش‌های سایت (مهلت پیگیری پرداخت‌نشده، پیامک‌های خودکار و قالب‌ها). فقط برای مدیر سفارش‌ها (orders.admin).",
    parameters: { type: "object", properties: {} },
    run: getOrderSettingsTool
  },
  {
    name: "update_order_type_info", risk: "low", requiresManage: true,
    description: "ویرایش اطلاعات یک نوع سفارش (title، description، slaHours یا sortOrder). تغییر تک‌رکوردی کم‌خطر است و فوراً اعمال و در گزارش ممیزی ثبت می‌شود. نیازمند مجوز اعمال تغییرات و orders.admin.",
    parameters: {
      type: "object",
      properties: {
        orderTypeId: { type: "integer", description: "شناسهٔ نوع سفارش" },
        title: { type: "string", description: "عنوان جدید (حداکثر ۱۶۰ نویسه)" },
        description: { type: "string", description: "توضیح جدید (حداکثر ۱۰۰۰ نویسه)" },
        slaHours: { type: "integer", description: "مهلت انجام به ساعت (۱ تا ۷۲۰)؛ null برای حذف" },
        sortOrder: { type: "integer", description: "ترتیب نمایش" }
      },
      required: ["orderTypeId"]
    },
    run: updateOrderTypeInfo
  },
  {
    name: "set_order_type_commission", risk: "confirm", requiresManage: true,
    description: "تعیین نرخ پیش‌فرض پورسانت یک نوع سفارش (۰ تا ۱۰۰ درصد). تغییر مالی است؛ فقط پیشنهاد ساخته می‌شود و مدیر باید آن را تأیید کند. روی سفارش‌های انجام‌شده اثری ندارد.",
    parameters: {
      type: "object",
      properties: {
        orderTypeId: { type: "integer", description: "شناسهٔ نوع سفارش" },
        commissionPercent: { type: "number", description: "نرخ پورسانت جدید بین ۰ تا ۱۰۰" }
      },
      required: ["orderTypeId", "commissionPercent"]
    },
    prepare: prepareSetOrderTypeCommission
  },
  {
    name: "adjust_all_commissions", risk: "confirm", requiresManage: true,
    description: "افزودن یا کاستن یک مقدار واحد درصد (delta، بین ۱۰۰- تا ۱۰۰+) به همهٔ نرخ‌های پورسانت: نرخ پیش‌فرض همهٔ انواع سفارش و نرخ‌های اختصاصی غیرخالی کاربران. مثلاً «نیم درصد افزایش» یعنی delta=0.5 و «کم کن» یعنی delta منفی. اگر نرخی از ۰ تا ۱۰۰ خارج شود پیشنهاد ساخته نمی‌شود. نیاز به تأیید مدیر دارد و سفارش‌های انجام‌شده را تغییر نمی‌دهد.",
    parameters: {
      type: "object",
      properties: { delta: { type: "number", description: "مقدار تغییر بر حسب واحد درصد؛ مثلاً 0.5 برای نیم درصد افزایش یا -0.5 برای کاهش" } },
      required: ["delta"]
    },
    prepare: prepareAdjustAllCommissions
  }
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function canSeeTool(user, tool) {
  if (tool.requiresManage && !can(user, "assistant.manage")) return false;
  if (tool.risk !== "read" && !isOrderAdmin(user)) return false;
  return true;
}

function getToolDefinitions(user) {
  return TOOLS.filter((t) => canSeeTool(user, t)).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }));
}

function getTool(name) {
  return BY_NAME.get(name) || null;
}

// Executes read and low-risk tools. Confirm tools are handled by service.prepareProposal.
async function executeTool(name, ctx) {
  const tool = BY_NAME.get(name);
  if (!tool) throw new Error(`ابزار ناشناخته: ${name}`);
  if (!canSeeTool(ctx.user, tool)) {
    if (tool.requiresManage && !can(ctx.user, "assistant.manage")) throw new Error("شما مجوز اعمال تغییرات با دستیار (assistant.manage) را ندارید.");
    throw new Error("شما مجوز استفاده از این ابزار را ندارید.");
  }
  if (tool.risk === "confirm") throw new Error("این ابزار فقط از طریق پیشنهاد و تأیید مدیر اجرا می‌شود.");
  return tool.run(ctx);
}

module.exports = {
  TOOLS, ORDER_PERMS, ORDER_STATUSES, STATUS_LABELS, getToolDefinitions, getTool, executeTool, canSeeTool,
  round2, isOrderAdmin, canFinanceOrders, typeScopeSql
};
