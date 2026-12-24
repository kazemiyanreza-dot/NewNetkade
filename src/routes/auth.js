const express = require("express");
const bcrypt = require("bcryptjs");
const { rateLimit } = require("express-rate-limit");
const { getPool } = require("../db");
const { asyncRoute, clean } = require("../helpers");

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

async function loadPermissions(userId) {
  const [rows] = await getPool().execute(
    `SELECT p.code FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.user_id = ?`,
    [userId]
  );
  return rows.map((r) => r.code);
}

async function openTaskCount(userId) {
  try {
    const [[row]] = await getPool().execute(
      `SELECT COUNT(*) AS total FROM tasks WHERE assignee_id = ? AND status IN ('new','waiting','in_progress','returned')`,
      [userId]
    );
    return Number(row.total || 0);
  } catch (_) {
    return 0;
  }
}

router.post("/api/auth/login", loginLimiter, asyncRoute(async (req, res) => {
  const pool = getPool();
  if (!pool) return res.status(503).json({ error: "تنظیمات اتصال دیتابیس در متغیرهای محیطی سرور کامل نشده است." });
  const username = clean(req.body.username, 80);
  const password = String(req.body.password || "");
  if (!username || !password) return res.status(400).json({ error: "نام کاربری و رمز عبور را وارد کنید." });
  const [rows] = await pool.execute(
    "SELECT id, username, password_hash, full_name, role, is_active FROM users WHERE username = ? LIMIT 1",
    [username]
  );
  const user = rows[0];
  if (!user || !user.is_active || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: "نام کاربری یا رمز عبور صحیح نیست." });
  }
  let permissions = [];
  try { permissions = await loadPermissions(user.id); } catch (_) { permissions = []; }
  const safeUser = {
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    role: user.role,
    isAdmin: user.role === "admin",
    permissions: user.role === "admin" ? permissions : permissions
  };
  req.session.user = { id: user.id, username: user.username, fullName: user.full_name, role: user.role };
  await new Promise((resolve) => req.session.save(resolve));
  res.json({ user: safeUser, openTasks: await openTaskCount(user.id) });
}));

router.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("netkade.sid");
    res.json({ ok: true });
  });
});

router.get("/api/auth/me", asyncRoute(async (req, res) => {
  if (!req.user) return res.json({ user: null, openTasks: 0 });
  res.json({ user: req.user, openTasks: await openTaskCount(req.user.id) });
}));

module.exports = router;
