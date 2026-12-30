require("dotenv").config();

const path = require("path");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const session = require("express-session");
const MySQLStore = require("express-mysql-session")(session);
const bcrypt = require("bcryptjs");

const { initPool, getPool } = require("./src/db");
const { runMigrations } = require("./src/migrate");
const { loadUser } = require("./src/access");
const { clean } = require("./src/helpers");
const { startScheduler } = require("./src/scheduler");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const pool = initPool();
let sessionStore = null;
let migrationsReady = false;
let migrationError = null;

app.set("trust proxy", 1);
app.set("x-powered-by", false);
app.use(helmet({ contentSecurityPolicy: false }));
// gzip/deflate responses (JS bundles ~200KB uncompressed, JSON payloads) — big win on slow links.
app.use(compression({ threshold: 1024 }));
// Keep the exact raw body for HMAC verification of the WordPress bridge webhook.
app.use(express.json({
  limit: "12mb",
  verify: (req, res, buf) => {
    const url = String(req.originalUrl || req.url || "");
    if (url.startsWith("/api/bridge/")) req.rawBody = Buffer.from(buf).toString("utf8");
  }
}));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

if (pool) {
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

app.use(loadUser);

app.use((req, res, next) => {
  if (!pool && req.path.startsWith("/api/") && req.path !== "/api/health") {
    return res.status(503).json({ error: "تنظیمات اتصال دیتابیس در متغیرهای محیطی سرور کامل نشده است." });
  }
  if (migrationError && req.path.startsWith("/api/") && req.path !== "/api/health") {
    return res.status(503).json({ error: "به‌روزرسانی ساختار دیتابیس با خطا مواجه شد؛ لطفاً با مدیر سیستم تماس بگیرید." });
  }
  next();
});

app.get("/api/health", (req, res) => res.json({
  status: "ok",
  app: "netkade-accounting",
  databaseConfigured: Boolean(pool),
  migrationsReady,
  migrationError: migrationError ? String(migrationError.message || migrationError) : null
}));

// Route modules
app.use(require("./src/routes/bridge"));
app.use(require("./src/routes/orders"));
app.use(require("./src/routes/assistant"));
app.use(require("./src/routes/attachments"));
app.use(require("./src/routes/contractors"));
app.use(require("./src/routes/auth"));
app.use(require("./src/routes/users"));
app.use(require("./src/routes/tags"));
app.use(require("./src/routes/persons"));
app.use(require("./src/routes/customers"));
app.use(require("./src/routes/projects"));
app.use(require("./src/routes/invoices"));
app.use(require("./src/routes/payments"));
app.use(require("./src/routes/inventory"));
app.use(require("./src/routes/purchase"));
app.use(require("./src/routes/tasks"));
app.use(require("./src/routes/reports"));
app.use(require("./src/routes/exports"));
app.use(require("./src/routes/map"));
app.use(require("./src/routes/lookups"));

app.use("/api", (req, res) => res.status(404).json({ error: "آدرس درخواستی پیدا نشد." }));

app.use(express.static(path.join(__dirname, "public"), {
  etag: true,
  setHeaders(res, filePath) {
    // Vendor assets (leaflet) are version-stable; everything else revalidates with ETag so deploys show up immediately.
    if (filePath.includes(`${path.sep}vendor${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=2592000, immutable");
  }
}));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || (err.code === "ER_DUP_ENTRY" ? 409 : 500);
  if (status >= 500) console.error(err);
  if (err.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "این مورد قبلاً ثبت شده است." });
  if (err.code === "ER_NO_REFERENCED_ROW_2" || err.code === "ER_ROW_IS_REFERENCED_2") {
    return res.status(400).json({ error: "این مورد به اطلاعات مرتبط دیگری وابسته است و قابل تغییر یا حذف نیست." });
  }
  if (err.type === "entity.too.large") return res.status(413).json({ error: "حجم اطلاعات ارسالی بیش از حد مجاز است." });
  if (status >= 500) {
    if (process.env.NODE_ENV !== "production") return res.status(500).json({ error: err.message || "خطای داخلی رخ داد." });
    return res.status(500).json({ error: "خطای داخلی رخ داد. لطفاً دوباره تلاش کنید." });
  }
  res.status(status).json({ error: err.message || "درخواست نامعتبر است." });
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

async function initializeDatabase() {
  if (!pool) return;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      await pool.query("SELECT 1");
      const ran = await runMigrations(pool);
      if (ran.length) console.log("Database migrations applied:", ran.join(", "));
      migrationsReady = true;
      migrationError = null;
      break;
    } catch (error) {
      migrationError = error;
      console.error(`Database initialization failed (attempt ${attempt}), retrying in 10s:`, error.message);
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
  }
  try {
    await bootstrapAdmin();
  } catch (error) {
    console.error("Admin bootstrap failed:", error.message);
  }
  console.log("Database connection is ready.");
  try {
    startScheduler();
  } catch (error) {
    console.error("Scheduler start failed:", error.message);
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Netkade is listening on port ${PORT}`);
  if (pool) initializeDatabase();
  else console.warn("Database is not configured. Add DB_HOST, DB_NAME and DB_USER.");
});
