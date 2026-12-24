const { getPool } = require("./db");
const { forbidden } = require("./helpers");

function can(user, code) {
  return Boolean(user && (user.isAdmin || (user.permissions || []).includes(code)));
}

function canAny(user, codes) {
  return Boolean(user && (user.isAdmin || codes.some((c) => (user.permissions || []).includes(c))));
}

async function loadUser(req, res, next) {
  req.user = null;
  const sessionUser = req.session && req.session.user;
  if (!sessionUser || !sessionUser.id) return next();
  const pool = getPool();
  if (!pool) return next();
  try {
    const [rows] = await pool.execute(
      "SELECT id, username, full_name, role, is_active FROM users WHERE id = ? LIMIT 1",
      [sessionUser.id]
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      req.session.user = null;
      return next();
    }
    let permissions = [];
    try {
      const [permRows] = await pool.execute(
        `SELECT p.code FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.user_id = ?`,
        [user.id]
      );
      permissions = permRows.map((r) => r.code);
    } catch (error) {
      // migration not applied yet; keep working with role-based admin only
      console.error("permission load failed:", error.message);
    }
    req.user = {
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      role: user.role,
      isAdmin: user.role === "admin",
      permissions
    };
    req.session.user = { id: user.id, username: user.username, fullName: user.full_name, role: user.role };
    next();
  } catch (error) {
    next(error);
  }
}

function authRequired(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "برای ادامه وارد حساب کاربری شوید." });
  next();
}

function requirePerm(code) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "برای ادامه وارد حساب کاربری شوید." });
    if (!can(req.user, code)) return next(forbidden());
    next();
  };
}

function requireAnyPerm(codes) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "برای ادامه وارد حساب کاربری شوید." });
    if (!canAny(req.user, codes)) return next(forbidden());
    next();
  };
}

function customerScope(user, alias = "c") {
  if (can(user, "customers.view_all")) return { sql: "", params: [] };
  return {
    sql: ` AND EXISTS (SELECT 1 FROM record_access ra WHERE ra.user_id = ? AND ra.entity_type = 'customer' AND ra.entity_id = ${alias}.id)`,
    params: [user.id]
  };
}

function projectScope(user, alias = "p") {
  if (can(user, "projects.view_all")) return { sql: "", params: [] };
  return {
    sql: ` AND (${alias}.manager_id = ? OR EXISTS (SELECT 1 FROM project_users pu WHERE pu.project_id = ${alias}.id AND pu.user_id = ?) OR EXISTS (SELECT 1 FROM record_access ra WHERE ra.user_id = ? AND ra.entity_type = 'project' AND ra.entity_id = ${alias}.id))`,
    params: [user.id, user.id, user.id]
  };
}

async function canAccessCustomer(user, customerId) {
  if (can(user, "customers.view_all")) return true;
  const [rows] = await getPool().execute(
    "SELECT 1 FROM record_access WHERE user_id = ? AND entity_type = 'customer' AND entity_id = ? LIMIT 1",
    [user.id, customerId]
  );
  return rows.length > 0;
}

async function canAccessProject(user, projectId) {
  if (can(user, "projects.view_all")) return true;
  const pool = getPool();
  const [rows] = await pool.execute("SELECT manager_id FROM projects WHERE id = ? LIMIT 1", [projectId]);
  if (!rows.length) return false;
  if (Number(rows[0].manager_id) === Number(user.id)) return true;
  const [team] = await pool.execute(
    "SELECT 1 FROM project_users WHERE project_id = ? AND user_id = ? LIMIT 1",
    [projectId, user.id]
  );
  if (team.length) return true;
  const [access] = await pool.execute(
    "SELECT 1 FROM record_access WHERE user_id = ? AND entity_type = 'project' AND entity_id = ? LIMIT 1",
    [user.id, projectId]
  );
  return access.length > 0;
}

const canViewFinance = (user) => canAny(user, ["finance.view", "finance.manage"]);
const canManageFinance = (user) => can(user, "finance.manage");
const canViewInventory = (user) => canAny(user, ["inventory.view", "inventory.manage", "finance.manage"]);
const canViewReports = (user) => can(user, "reports.view");
const canViewAllTasks = (user) => canAny(user, ["tasks.view_all"]);
const canManageUsers = (user) => can(user, "users.manage");
const canManagePersons = (user) => can(user, "persons.manage");
const canManageTags = (user) => can(user, "tags.manage");

module.exports = {
  can, canAny, loadUser, authRequired, requirePerm, requireAnyPerm,
  customerScope, projectScope, canAccessCustomer, canAccessProject,
  canViewFinance, canManageFinance, canViewInventory, canViewReports,
  canViewAllTasks, canManageUsers, canManagePersons, canManageTags
};
