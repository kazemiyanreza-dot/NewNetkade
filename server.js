require("dotenv").config();

const path = require("path");
const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const MySQLStore = require("express-mysql-session")(session);
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const { rateLimit } = require("express-rate-limit");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const hasDatabaseConfig = Boolean(process.env.DB_HOST && process.env.DB_NAME && process.env.DB_USER);
let pool = null;
let sessionStore = null;

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));

if (hasDatabaseConfig) {
  pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: "utf8mb4",
    timezone: "+03:30"
  });
  sessionStore = new MySQLStore({
    clearExpired: true,
    checkExpirationInterval: 15 * 60 * 1000,
    expiration: 8 * 60 * 60 * 1000,
    createDatabaseTable: true
  }, pool);
}

app.use(session({
  name: "netkade.sid",
  secret: process.env.SESSION_SECRET || "CHANGE_THIS_SESSION_SECRET_BEFORE_PRODUCTION",
  store: sessionStore || undefined,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dbRequired = (req, res, next) => {
  if (!pool) return res.status(503).json({ error: "تنظیمات اتصال دیتابیس در متغیرهای محیطی سرور کامل نشده است." });
  next();
};
const authRequired = (req, res, next) => {
  if (!req.session.user) return res.status(401).json({ error: "برای ادامه وارد حساب کاربری شوید." });
  next();
};
const clean = (value, max = 190) => String(value ?? "").trim().slice(0, max);
const money = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error("مبلغ واردشده معتبر نیست.");
  return n;
};

app.get("/api/health", (req, res) => res.json({
  status: "ok",
  app: "netkade-accounting",
  databaseConfigured: Boolean(pool)
}));

app.post("/api/auth/login", loginLimiter, dbRequired, asyncRoute(async (req, res) => {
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
  req.session.user = { id: user.id, username: user.username, fullName: user.full_name, role: user.role };
  res.json({ user: req.session.user });
}));

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("netkade.sid");
    res.json({ ok: true });
  });
});

app.get("/api/auth/me", (req, res) => res.json({ user: req.session.user || null }));

app.get("/api/dashboard", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const [[customers]] = await pool.query("SELECT COUNT(*) AS total FROM customers WHERE is_active = 1");
  const [[projects]] = await pool.query("SELECT COUNT(*) AS total, SUM(status = 'in_progress') AS active FROM projects");
  const [[balances]] = await pool.query(`
    SELECT
      COALESCE(SUM(CASE WHEN type IN ('income','customer_payment') THEN amount ELSE 0 END),0) AS income,
      COALESCE(SUM(CASE WHEN type IN ('expense','supplier_payment') THEN amount ELSE 0 END),0) AS expense
    FROM financial_transactions
  `);
  const [recent] = await pool.query(`
    SELECT ft.id, ft.type, ft.amount, ft.description, ft.transaction_date,
           c.full_name AS customer_name
    FROM financial_transactions ft
    LEFT JOIN customers c ON c.id = ft.customer_id
    ORDER BY ft.transaction_date DESC, ft.id DESC LIMIT 6
  `);
  res.json({
    customers: Number(customers.total || 0),
    projects: Number(projects.total || 0),
    activeProjects: Number(projects.active || 0),
    income: Number(balances.income || 0),
    expense: Number(balances.expense || 0),
    net: Number(balances.income || 0) - Number(balances.expense || 0),
    recent
  });
}));

app.get("/api/customers", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT c.id, c.full_name, c.phone, c.address, c.notes, c.created_at,
      COALESCE(SUM(CASE WHEN ft.type IN ('income','customer_payment') THEN ft.amount
                        WHEN ft.type IN ('expense','supplier_payment') THEN -ft.amount ELSE 0 END),0) AS balance
    FROM customers c
    LEFT JOIN financial_transactions ft ON ft.customer_id = c.id
    WHERE c.is_active = 1
    GROUP BY c.id ORDER BY c.id DESC
  `);
  res.json(rows);
}));

app.post("/api/customers", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const fullName = clean(req.body.fullName);
  const phone = clean(req.body.phone, 30);
  const address = clean(req.body.address, 500);
  const notes = clean(req.body.notes, 2000);
  if (!fullName) return res.status(400).json({ error: "نام مشتری الزامی است." });
  const [result] = await pool.execute(
    "INSERT INTO customers (full_name, phone, address, notes, created_by) VALUES (?, ?, ?, ?, ?)",
    [fullName, phone || null, address || null, notes || null, req.session.user.id]
  );
  res.status(201).json({ id: result.insertId, fullName });
}));

app.get("/api/projects", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT p.id, p.title, p.location, p.status, p.start_date, p.notes,
      COUNT(DISTINCT pm.customer_id) AS member_count,
      COALESCE(SUM(DISTINCT pc.amount),0) AS project_cost
    FROM projects p
    LEFT JOIN project_members pm ON pm.project_id = p.id
    LEFT JOIN project_costs pc ON pc.project_id = p.id
    GROUP BY p.id ORDER BY p.id DESC
  `);
  res.json(rows);
}));

app.post("/api/projects", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const title = clean(req.body.title);
  const location = clean(req.body.location, 500);
  const notes = clean(req.body.notes, 2000);
  const startDate = req.body.startDate || null;
  if (!title) return res.status(400).json({ error: "عنوان پروژه الزامی است." });
  const [result] = await pool.execute(
    "INSERT INTO projects (title, location, start_date, notes, created_by) VALUES (?, ?, ?, ?, ?)",
    [title, location || null, startDate, notes || null, req.session.user.id]
  );
  res.status(201).json({ id: result.insertId, title });
}));

app.get("/api/projects/:id/members", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(`
    SELECT c.id, c.full_name, c.phone, pm.joined_at
    FROM project_members pm JOIN customers c ON c.id = pm.customer_id
    WHERE pm.project_id = ? ORDER BY c.full_name
  `, [Number(req.params.id)]);
  res.json(rows);
}));

app.post("/api/projects/:id/members", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const projectId = Number(req.params.id);
  const customerId = Number(req.body.customerId);
  if (!Number.isInteger(projectId) || !Number.isInteger(customerId)) return res.status(400).json({ error: "شناسه پروژه یا مشتری نامعتبر است." });
  await pool.execute(
    "INSERT INTO project_members (project_id, customer_id, added_by) VALUES (?, ?, ?)",
    [projectId, customerId, req.session.user.id]
  );
  res.status(201).json({ ok: true });
}));

app.get("/api/transactions", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT ft.id, ft.type, ft.amount, ft.description, ft.transaction_date,
           c.full_name AS customer_name, p.title AS project_title
    FROM financial_transactions ft
    LEFT JOIN customers c ON c.id = ft.customer_id
    LEFT JOIN projects p ON p.id = ft.project_id
    ORDER BY ft.transaction_date DESC, ft.id DESC LIMIT 200
  `);
  res.json(rows);
}));

app.post("/api/transactions", dbRequired, authRequired, asyncRoute(async (req, res) => {
  const type = clean(req.body.type, 40);
  const allowed = ["income", "expense", "customer_payment", "supplier_payment"];
  if (!allowed.includes(type)) return res.status(400).json({ error: "نوع تراکنش معتبر نیست." });
  const amount = money(req.body.amount);
  const description = clean(req.body.description, 500);
  const customerId = req.body.customerId ? Number(req.body.customerId) : null;
  const projectId = req.body.projectId ? Number(req.body.projectId) : null;
  if (!amount || !description) return res.status(400).json({ error: "مبلغ و شرح تراکنش الزامی است." });
  const [result] = await pool.execute(
    "INSERT INTO financial_transactions (type, amount, description, customer_id, project_id, transaction_date, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [type, amount, description, customerId, projectId, req.body.date || new Date().toISOString().slice(0, 10), req.session.user.id]
  );
  res.status(201).json({ id: result.insertId });
}));

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((err, req, res, next) => {
  console.error(err);
  if (err.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "این مورد قبلاً ثبت شده است." });
  res.status(500).json({ error: "خطای داخلی رخ داد. لطفاً دوباره تلاش کنید." });
});

async function bootstrapAdmin() {
  if (!pool || !process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) return;
  const username = clean(process.env.ADMIN_USERNAME, 80);
  const password = String(process.env.ADMIN_PASSWORD);
  if (password.length < 12) throw new Error("ADMIN_PASSWORD باید حداقل ۱۲ کاراکتر باشد.");
  const [rows] = await pool.execute("SELECT id FROM users WHERE username = ? LIMIT 1", [username]);
  if (!rows.length) {
    const hash = await bcrypt.hash(password, 12);
    await pool.execute(
      "INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, 'admin')",
      [username, hash, "مدیر سیستم"]
    );
    console.log("Initial administrator account created.");
  }
}

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`Netkade is listening on port ${PORT}`);
  if (pool) {
    try {
      await pool.query("SELECT 1");
      await bootstrapAdmin();
      console.log("Database connection is ready.");
    } catch (error) {
      console.error("Database initialization failed:", error.message);
    }
  } else {
    console.warn("Database is not configured. Add DB_HOST, DB_NAME and DB_USER.");
  }
});
