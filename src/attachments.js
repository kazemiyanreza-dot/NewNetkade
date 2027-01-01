/**
 * In-database attachments (refund card-to-card receipts, finance vouchers, contractor documents, payment vouchers).
 * Rules: max 3 files per (scope, ref_id), each <= 2MB, jpg/png/webp/pdf only.
 * The raw bytes are stored in the `attachments` table (LONGBLOB) so nothing lives on disk.
 */
const { clean, badRequest, parseJson } = require("./helpers");

const MAX_FILES = 3;
const MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf"
};
const ALLOWED_SCOPES = ["order", "order_finance", "contractor_invoice", "payment"];

function normalizeMime(mime, filename) {
  let m = String(mime || "").toLowerCase().trim();
  if (m === "image/jpg" || m === "image/pjpeg") m = "image/jpeg";
  if (ALLOWED_MIME[m]) return m;
  const ext = String(filename || "").toLowerCase().split(".").pop();
  const byExt = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" };
  if (byExt[ext]) return byExt[ext];
  return null;
}

function decodeBase64(data) {
  let s = String(data || "").trim();
  const m = /^data:([^;,]+)?;base64,(.*)$/is.exec(s);
  if (m) s = m[2];
  s = s.replace(/\s+/g, "");
  if (!s) return null;
  try {
    return Buffer.from(s, "base64");
  } catch (_) {
    return null;
  }
}

/**
 * Persist a batch of base64 files for one owner. Returns the stored metadata rows.
 * Ignores silently a batch that is empty; throws on invalid type / size / count.
 */
async function saveAttachments(db, { scope, refId, kind = "other", createdBy = null, files }) {
  const s = clean(scope, 40);
  if (!ALLOWED_SCOPES.includes(s)) throw badRequest("نوع پیوست نامعتبر است.");
  const id = Number(refId);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("مرجع پیوست نامعتبر است.");
  const list = Array.isArray(files) ? files.filter((f) => f && f.data) : [];
  if (!list.length) return [];

  const [existing] = await db.execute("SELECT COUNT(*) AS c FROM attachments WHERE scope = ? AND ref_id = ?", [s, id]);
  const already = Number((existing[0] && existing[0].c) || 0);
  if (already + list.length > MAX_FILES) {
    throw badRequest(`حداکثر ${MAX_FILES} فایل می‌توانید پیوست کنید (اکنون ${already} فایل ثبت شده است).`);
  }

  const saved = [];
  for (const f of list) {
    const filename = clean(f.name || "file", 190) || "file";
    const mime = normalizeMime(f.mime, filename);
    if (!mime) throw badRequest(`فقط فایل‌های تصویری (JPG/PNG/WEBP) یا PDF مجاز هستند. فایل «${filename}» رد شد.`);
    const buf = decodeBase64(f.data);
    if (!buf || !buf.length) throw badRequest(`فایل «${filename}» خالی یا نامعتبر است.`);
    if (buf.length > MAX_BYTES) throw badRequest(`حجم فایل «${filename}» بیش از ۲ مگابایت است.`);
    const [ins] = await db.execute(
      `INSERT INTO attachments (scope, ref_id, kind, filename, mime, size_bytes, content, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [s, id, clean(kind, 40) || "other", filename, mime, buf.length, buf, createdBy || null]
    );
    saved.push({ id: ins.insertId, scope: s, ref_id: id, kind: clean(kind, 40) || "other", filename, mime, size_bytes: buf.length });
  }
  return saved;
}

async function listAttachments(db, scope, refId) {
  const [rows] = await db.execute(
    `SELECT a.id, a.scope, a.ref_id, a.kind, a.filename, a.mime, a.size_bytes, a.created_by, a.created_at, u.full_name AS created_by_name
       FROM attachments a LEFT JOIN users u ON u.id = a.created_by
      WHERE a.scope = ? AND a.ref_id = ? ORDER BY a.id`,
    [clean(scope, 40), Number(refId)]
  );
  return rows;
}

async function getAttachment(db, id) {
  const [rows] = await db.execute(
    "SELECT id, scope, ref_id, kind, filename, mime, size_bytes, content FROM attachments WHERE id = ? LIMIT 1",
    [Number(id)]
  );
  return rows[0] || null;
}

async function deleteAttachment(db, id) {
  const [rows] = await db.execute("SELECT id, scope, ref_id FROM attachments WHERE id = ? LIMIT 1", [Number(id)]);
  if (!rows.length) return null;
  await db.execute("DELETE FROM attachments WHERE id = ?", [Number(id)]);
  return rows[0];
}

function parseAttachmentPayload(body) {
  const raw = body && (body.attachments || body.files);
  if (!raw) return [];
  let arr = raw;
  if (typeof raw === "string") arr = parseJson(raw, []) || [];
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, MAX_FILES);
}

module.exports = {
  MAX_FILES, MAX_BYTES, ALLOWED_MIME, ALLOWED_SCOPES,
  normalizeMime, saveAttachments, listAttachments, getAttachment, deleteAttachment, parseAttachmentPayload
};
