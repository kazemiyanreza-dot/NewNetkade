const express = require("express");
const { getPool } = require("../db");
const { asyncRoute, clean, badRequest, notFound, audit } = require("../helpers");
const { authRequired, requirePerm } = require("../access");

const router = express.Router();
const SCOPES = ["customer", "project"];

router.get("/api/tags", authRequired, asyncRoute(async (req, res) => {
  const scope = SCOPES.includes(req.query.scope) ? req.query.scope : null;
  const params = [];
  let where = "";
  if (scope) { where = "WHERE t.scope = ?"; params.push(scope); }
  const [rows] = await getPool().query(
    `SELECT t.id, t.scope, t.title, t.created_at,
       (SELECT COUNT(*) FROM customer_tags ct WHERE ct.tag_id = t.id) AS customer_count,
       (SELECT COUNT(*) FROM project_tags pt WHERE pt.tag_id = t.id) AS project_count
     FROM tags t ${where} ORDER BY t.scope, t.title`,
    params
  );
  res.json(rows);
}));

router.post("/api/tags", authRequired, requirePerm("tags.manage"), asyncRoute(async (req, res) => {
  const scope = clean(req.body.scope, 20);
  const title = clean(req.body.title, 120);
  if (!SCOPES.includes(scope)) throw badRequest("نوع برچسب معتبر نیست.");
  if (!title) throw badRequest("عنوان برچسب الزامی است.");
  const pool = getPool();
  try {
    const [result] = await pool.execute(
      "INSERT INTO tags (scope, title, created_by) VALUES (?, ?, ?)",
      [scope, title, req.user.id]
    );
    await audit(pool, req.user.id, "tag_created", "tag", result.insertId, { scope, title });
    res.status(201).json({ id: result.insertId, scope, title });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") throw badRequest("این برچسب قبلاً در همین بخش ثبت شده است.");
    throw error;
  }
}));

router.put("/api/tags/:id", authRequired, requirePerm("tags.manage"), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const title = clean(req.body.title, 120);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه برچسب نامعتبر است.");
  if (!title) throw badRequest("عنوان برچسب الزامی است.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id, scope FROM tags WHERE id = ?", [id]);
  if (!rows.length) throw notFound("برچسب پیدا نشد.");
  try {
    await pool.execute("UPDATE tags SET title = ? WHERE id = ?", [title, id]);
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") throw badRequest("این برچسب قبلاً در همین بخش ثبت شده است.");
    throw error;
  }
  await audit(pool, req.user.id, "tag_updated", "tag", id, { title });
  res.json({ ok: true });
}));

router.delete("/api/tags/:id", authRequired, requirePerm("tags.manage"), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("شناسه برچسب نامعتبر است.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id, scope, title FROM tags WHERE id = ?", [id]);
  if (!rows.length) throw notFound("برچسب پیدا نشد.");
  await pool.execute("DELETE FROM tags WHERE id = ?", [id]);
  await audit(pool, req.user.id, "tag_deleted", "tag", id, rows[0]);
  res.json({ ok: true });
}));

module.exports = router;
