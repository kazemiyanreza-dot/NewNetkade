const express = require("express");
const bcrypt = require("bcryptjs");
const { getPool, withTransaction } = require("../db");
const { asyncRoute, clean, badRequest, notFound, audit, normalizeIds } = require("../helpers");
const { authRequired, requirePerm, canManageUsers } = require("../access");

const router = express.Router();
const ROLES = ["admin", "manager", "accountant", "operator", "viewer"];

async function getPermissionMap(db) {
  const [rows] = await db.query("SELECT id, code, title, section FROM permissions ORDER BY section, id");
  return rows;
}

async function assertPermissionCodes(db, codes) {
  const wanted = [...new Set((codes || []).map((c) => clean(c, 80)).filter(Boolean))];
  if (!wanted.length) return [];
  const all = await getPermissionMap(db);
  const byCode = new Map(all.map((p) => [p.code, p.id]));
  const unknown = wanted.filter((c) => !byCode.has(c));
  if (unknown.length) throw badRequest(`مجوز ناشناخته: ${unknown.join(", ")}`);
  return wanted.map((c) => byCode.get(c));
}

router.get("/api/permissions", authRequired, requirePerm("users.manage"), asyncRoute(async (req, res) => {
  res.json(await getPermissionMap(getPool()));
}));

router.get("/api/users/lookup", authRequired, asyncRoute(async (req, res) => {
  const [rows] = await getPool().query(
    "SELECT id, username, full_name, role FROM users WHERE is_active = 1 ORDER BY full_name, id"
  );
  res.json(rows);
}));

router.get("/api/users", authRequired, requirePerm("users.manage"), asyncRoute(async (req, res) => {
  const pool = getPool();
  const [users] = await pool.query(
    "SELECT id, username, full_name, role, is_active, created_at FROM users ORDER BY id"
  );
  const [assignments] = await pool.query(
    "SELECT up.user_id, p.code FROM user_permissions up JOIN permissions p ON p.id = up.permission_id"
  );
  const byUser = new Map();
  for (const row of assignments) {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row.code);
  }
  res.json(users.map((u) => ({ ...u, permissions: byUser.get(u.id) || [], isAdmin: u.role === "admin" })));
}));

router.post("/api/users", authRequired, requirePerm("users.manage"), asyncRoute(async (req, res) => {
  const username = clean(req.body.username, 80);
  const fullName = clean(req.body.fullName, 160);
  const password = String(req.body.password || "");
  const role = ROLES.includes(req.body.role) ? req.body.role : "operator";
  if (!/^[a-zA-Z0-9_.-]{3,80}$/.test(username)) throw badRequest("نام کاربری باید ۳ تا ۸۰ نویسه انگلیسی/عدد باشد.");
  if (!fullName) throw badRequest("نام و نام خانوادگی کاربر الزامی است.");
  if (password.length < 8) throw badRequest("رمز عبور باید حداقل ۸ کاراکتر باشد.");
  const pool = getPool();
  const permIds = await assertPermissionCodes(pool, req.body.permissionCodes || []);
  const hash = await bcrypt.hash(password, 12);
  const id = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      "INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)",
      [username, hash, fullName, role]
    );
    for (const pid of permIds) {
      await conn.execute(
        "INSERT IGNORE INTO user_permissions (user_id, permission_id, granted_by) VALUES (?, ?, ?)",
        [result.insertId, pid, req.user.id]
      );
    }
    await audit(conn, req.user.id, "user_created", "user", result.insertId, { username, role, permissionCount: permIds.length });
    return result.insertId;
  });
  res.status(201).json({ id });
}));

router.put("/api/users/:id", authRequired, requirePerm("users.manage"), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه کاربر نامعتبر است.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id, role, is_active FROM users WHERE id = ? LIMIT 1", [id]);
  if (!rows.length) throw notFound("کاربر پیدا نشد.");
  const target = rows[0];
  const fullName = clean(req.body.fullName, 160);
  const role = ROLES.includes(req.body.role) ? req.body.role : target.role;
  const isActive = req.body.isActive === undefined ? Number(target.is_active) : (req.body.isActive ? 1 : 0);
  const password = String(req.body.password || "");
  if (!fullName) throw badRequest("نام و نام خانوادگی کاربر الزامی است.");
  if (password && password.length < 8) throw badRequest("رمز عبور جدید باید حداقل ۸ کاراکتر باشد.");
  if (target.role === "admin" && (role !== "admin" || !isActive)) {
    if (id === req.user.id) throw badRequest("نمی‌توانید نقش مدیر یا وضعیت فعال بودن حساب خودتان را تغییر دهید.");
    const [[{ cnt }]] = await pool.query("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?", [id]);
    if (!Number(cnt)) throw badRequest("حداقل یک مدیر فعال باید در سیستم باقی بماند.");
  }
  if (id === req.user.id && !isActive) throw badRequest("نمی‌توانید حساب خودتان را غیرفعال کنید.");
  const hasPerms = Array.isArray(req.body.permissionCodes);
  const permIds = hasPerms ? await assertPermissionCodes(pool, req.body.permissionCodes) : null;
  const hash = password ? await bcrypt.hash(password, 12) : null;
  await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE users SET full_name = ?, role = ?, is_active = ?${hash ? ", password_hash = ?" : ""} WHERE id = ?`,
      hash ? [fullName, role, isActive, hash, id] : [fullName, role, isActive, id]
    );
    if (hasPerms) {
      await conn.execute("DELETE FROM user_permissions WHERE user_id = ?", [id]);
      for (const pid of permIds) {
        await conn.execute(
          "INSERT INTO user_permissions (user_id, permission_id, granted_by) VALUES (?, ?, ?)",
          [id, pid, req.user.id]
        );
      }
    }
    await audit(conn, req.user.id, "user_updated", "user", id, { role, isActive, permissionsChanged: hasPerms, passwordChanged: Boolean(hash) });
  });
  res.json({ ok: true });
}));

module.exports = router;
