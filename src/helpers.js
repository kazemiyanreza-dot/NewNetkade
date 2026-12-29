const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const clean = (value, max = 190) => String(value ?? "").trim().slice(0, max);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const badRequest = (message) => new HttpError(400, message);
const notFound = (message) => new HttpError(404, message || "مورد درخواستی پیدا نشد.");
const forbidden = (message) => new HttpError(403, message || "شما مجوز انجام این عملیات را ندارید.");

function money(value, { allowZero = false, label = "مبلغ" } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) {
    throw badRequest(`${label} واردشده معتبر نیست.`);
  }
  return Math.round(n * 100) / 100;
}

function quantity(value, { allowZero = false, allowNegative = false, label = "تعداد" } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || (!allowZero && n === 0) || (!allowNegative && n < 0)) {
    throw badRequest(`${label} واردشده معتبر نیست.`);
  }
  return Math.round(n * 1000) / 1000;
}

function positiveInt(value, label = "شناسه") {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`${label} نامعتبر است.`);
  return n;
}

function optionalInt(value, label = "شناسه") {
  if (value === null || value === undefined || value === "" || value === 0 || value === "0") return null;
  return positiveInt(value, label);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidDateString(value) {
  if (!DATE_RE.test(String(value || ""))) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function parseDate(value, { fallback = null, label = "تاریخ" } = {}) {
  if (value === null || value === undefined || value === "") {
    if (fallback) return fallback;
    throw badRequest(`${label} الزامی است.`);
  }
  const s = String(value).trim().slice(0, 10);
  if (!isValidDateString(s)) throw badRequest(`${label} معتبر نیست (قالب صحیح: YYYY-MM-DD).`);
  return s;
}

function optionalDate(value, label = "تاریخ") {
  if (value === null || value === undefined || value === "") return null;
  return parseDate(value, { label });
}

function tehranToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function monthRange(dateStr) {
  const base = dateStr || tehranToday();
  const [y, m] = base.split("-").map(Number);
  const start = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { from: start, to: end };
}

function boolInt(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value ? 1 : 0;
  return ["1", 1, "true", "on", "yes"].includes(value) ? 1 : 0;
}

function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

async function audit(db, userId, action, entityType, entityId = null, details = null) {
  try {
    await db.execute(
      "INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)",
      [userId || null, clean(action, 100), clean(entityType, 100), entityId || null, details ? JSON.stringify(details) : null]
    );
  } catch (error) {
    console.error("audit log failed:", error.message);
  }
}

async function addProjectHistory(db, projectId, userId, eventType, details = null) {
  if (!projectId) return;
  try {
    await db.execute(
      "INSERT INTO project_history (project_id, user_id, event_type, details) VALUES (?, ?, ?, ?)",
      [projectId, userId || null, clean(eventType, 60), details ? JSON.stringify(details) : null]
    );
  } catch (error) {
    console.error("project history failed:", error.message);
  }
}

async function addTaskHistory(db, taskId, userId, eventType, { fromStatus = null, toStatus = null, comment = null } = {}) {
  try {
    await db.execute(
      "INSERT INTO task_history (task_id, user_id, event_type, from_status, to_status, comment) VALUES (?, ?, ?, ?, ?, ?)",
      [taskId, userId || null, clean(eventType, 60), fromStatus || null, toStatus || null, comment ? clean(comment, 1000) : null]
    );
  } catch (error) {
    console.error("task history failed:", error.message);
  }
}

async function addOrderHistory(db, orderId, userId, eventType, { fromStatus = null, toStatus = null, comment = null, meta = null } = {}) {
  try {
    await db.execute(
      "INSERT INTO order_history (order_id, user_id, event_type, from_status, to_status, comment, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [orderId, userId || null, clean(eventType, 60), fromStatus || null, toStatus || null, comment ? clean(comment, 1000) : null, meta ? JSON.stringify(meta) : null]
    );
  } catch (error) {
    console.error("order history failed:", error.message);
  }
}

function normalizeIds(value) {
  if (!value) return [];
  const arr = Array.isArray(value) ? value : [value];
  return [...new Set(arr.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
}

module.exports = {
  asyncRoute, clean, HttpError, badRequest, notFound, forbidden,
  money, quantity, positiveInt, optionalInt,
  parseDate, optionalDate, isValidDateString, tehranToday, monthRange,
  boolInt, parseJson, audit, addProjectHistory, addTaskHistory, addOrderHistory, normalizeIds
};
