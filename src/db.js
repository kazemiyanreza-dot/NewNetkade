const mysql = require("mysql2/promise");

let pool = null;

function initPool() {
  if (pool) return pool;
  const hasDatabaseConfig = Boolean(process.env.DB_HOST && process.env.DB_NAME && process.env.DB_USER);
  if (!hasDatabaseConfig) return null;
  pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    allowPublicKeyRetrieval: true,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: "utf8mb4",
    timezone: "+03:30",
    multipleStatements: true,
    dateStrings: true
  });
  // Make every pooled connection use Tehran time so NOW()/CURRENT_TIMESTAMP, TIMESTAMP
  // conversions and DATETIME comparisons (SLA, follow-ups, reports) are all consistent.
  const core = pool.pool || pool;
  if (core && typeof core.on === "function") {
    core.on("connection", (connection) => {
      connection.query("SET time_zone = '+03:30'", (err) => {
        if (err) console.error("Setting session time zone failed:", err.message);
      });
    });
  }
  return pool;
}

function getPool() {
  return pool;
}

async function withTransaction(fn) {
  if (!pool) throw Object.assign(new Error("اتصال دیتابیس برقرار نیست."), { status: 503 });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    try { await conn.rollback(); } catch (_) { /* ignore rollback error */ }
    throw error;
  } finally {
    conn.release();
  }
}

module.exports = { initPool, getPool, withTransaction };
