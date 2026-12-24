const fs = require("fs");
const path = require("path");

/**
 * Applies every database/migrations/*.sql file once, in filename order.
 * Applied files are recorded in schema_migrations so the additive migrations
 * stay safe across restarts and deployments.
 */
async function runMigrations(pool) {
  const conn = await pool.getConnection();
  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name VARCHAR(190) NOT NULL PRIMARY KEY,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    const dir = path.join(__dirname, "..", "database", "migrations");
    if (!fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".sql")).sort();
    const [appliedRows] = await conn.query("SELECT name FROM schema_migrations");
    const applied = new Set(appliedRows.map((r) => r.name));
    const ran = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      console.log(`Applying migration ${file} ...`);
      await conn.query(sql);
      await conn.execute("INSERT INTO schema_migrations (name) VALUES (?)", [file]);
      ran.push(file);
      console.log(`Migration ${file} applied.`);
    }
    return ran;
  } finally {
    conn.release();
  }
}

module.exports = { runMigrations };
