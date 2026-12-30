const { getPool, withTransaction } = require("../db");
const { HttpError, badRequest, forbidden, notFound, clean, audit, parseJson } = require("../helpers");
const { can } = require("../access");
const { runAssistantLoop } = require("./llm");
const tools = require("./tools");

const MAX_MESSAGES = 20;
const MAX_CONTENT = 4000;
const PROPOSAL_TTL_MIN = 15;
const ALLOWED_SNAPSHOT = {
  order_types: "commission_percent",
  order_type_users: "commission_percent"
};

function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) throw badRequest("فهرست پیام‌ها نامعتبر است.");
  const out = [];
  for (const m of raw.slice(-MAX_MESSAGES)) {
    if (!m || !["user", "assistant"].includes(m.role)) continue;
    const content = clean(m.content, MAX_CONTENT);
    if (!content) continue;
    out.push({ role: m.role, content });
  }
  if (!out.length || out[out.length - 1].role !== "user") throw badRequest("پیام کاربر الزامی است.");
  return out;
}

async function chat({ user, messages }) {
  const convo = sanitizeMessages(messages);
  const pool = getPool();
  const created = [];
  const toolDefs = tools.getToolDefinitions(user);
  const { reply } = await runAssistantLoop({
    user,
    messages: convo,
    toolDefs,
    executeTool: async (name, args) => {
      const tool = tools.getTool(name);
      if (!tool) return { ok: false, error: `ابزار ناشناخته: ${name}` };
      if (!tools.canSeeTool(user, tool)) return { ok: false, error: "شما مجوز استفاده از این ابزار را ندارید." };
      if (tool.risk !== "confirm") return tools.executeTool(name, { db: pool, user, args });
      const argsKey = JSON.stringify(args);
      const existing = created.find((p) => p.tool === name && p.argsKey === argsKey);
      if (existing) {
        return {
          ok: true, status: "pending_confirmation", proposalId: existing.id, title: existing.title,
          summary: existing.summary, rows: existing.rows,
          message: "این پیشنهاد قبلاً ساخته شده و در انتظار تأیید مدیر است؛ هنوز هیچ تغییری اعمال نشده."
        };
      }
      const prepared = await tool.prepare({ db: pool, user, args });
      const preview = { rows: prepared.rows, snapshot: prepared.snapshot, title: prepared.title };
      const [res] = await pool.execute(
        `INSERT INTO assistant_proposals (user_id, tool, args_json, preview_json, summary, status, expires_at)
         VALUES (?, ?, ?, ?, ?, 'pending', DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
        [user.id, tool.name, JSON.stringify(args), JSON.stringify(preview), clean(prepared.summary, 500), PROPOSAL_TTL_MIN]
      );
      const proposal = { id: res.insertId, tool: tool.name, title: prepared.title, summary: prepared.summary, rows: prepared.rows, status: "pending", argsKey };
      created.push(proposal);
      return {
        ok: true, status: "pending_confirmation", proposalId: proposal.id, title: proposal.title,
        summary: proposal.summary, rows: proposal.rows,
        message: "پیشنهاد ساخته شد و در انتظار تأیید مدیر است؛ هنوز هیچ تغییری اعمال نشده."
      };
    }
  });
  return {
    reply,
    proposals: created.map(({ argsKey, ...p }) => p)
  };
}

async function applyProposal({ user, id }) {
  if (!can(user, "assistant.manage")) throw forbidden("شما مجوز اعمال تغییرات با دستیار را ندارید.");
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) throw badRequest("شناسهٔ پیشنهاد نامعتبر است.");
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute("SELECT * FROM assistant_proposals WHERE id = ? LIMIT 1 FOR UPDATE", [pid]);
    if (!rows.length) throw notFound("پیشنهاد پیدا نشد.");
    const p = rows[0];
    if (Number(p.user_id) !== Number(user.id)) throw forbidden("این پیشنهاد متعلق به شما نیست.");
    if (p.status !== "pending") throw badRequest("این پیشنهاد قبلاً اعمال یا لغو شده است.");
    const [[exp]] = await conn.execute(
      "SELECT (expires_at IS NOT NULL AND expires_at < NOW()) AS expired FROM assistant_proposals WHERE id = ?", [pid]
    );
    if (Number(exp && exp.expired)) throw badRequest("این پیشنهاد منقضی شده است؛ لطفاً درخواست تازه بدهید.");
    const tool = tools.getTool(p.tool);
    if (!tool || tool.risk !== "confirm") throw badRequest("نوع این پیشنهاد پشتیبانی نمی‌شود.");
    if (!tools.canSeeTool(user, tool)) throw forbidden("مجوز لازم برای اعمال این پیشنهاد را ندارید.");
    const preview = parseJson(p.preview_json, {}) || {};
    const snapshot = Array.isArray(preview.snapshot) ? preview.snapshot : [];
    if (!snapshot.length) throw badRequest("پیش‌نمایش این پیشنهاد معتبر نیست؛ لطفاً پیشنهاد تازه بگیرید.");
    // 1) Lock target rows and verify nothing changed since the preview.
    const changes = [];
    for (const entry of snapshot) {
      const table = String(entry.table || "");
      if (!ALLOWED_SNAPSHOT[table] || ALLOWED_SNAPSHOT[table] !== entry.field) throw badRequest("ردیف پیشنهاد نامعتبر است.");
      const targetId = Number(entry.id);
      if (!Number.isInteger(targetId) || targetId <= 0) throw badRequest("شناسهٔ ردیف پیشنهاد نامعتبر است.");
      const [cur] = await conn.execute(`SELECT commission_percent FROM ${table} WHERE id = ? LIMIT 1 FOR UPDATE`, [targetId]);
      if (!cur.length) throw new HttpError(409, "یکی از موارد پیشنهاد دیگر وجود ندارد؛ لطفاً پیشنهاد تازه بگیرید.");
      const currentValue = tools.round2(Number(cur[0].commission_percent || 0));
      if (Math.abs(currentValue - Number(entry.oldValue)) > 0.001) {
        throw new HttpError(409, "داده‌ها از زمان پیش‌نمایش تغییر کرده‌اند؛ لطفاً پیشنهاد تازه بگیرید.");
      }
      const newValue = tools.round2(Number(entry.newValue));
      if (!Number.isFinite(newValue) || newValue < 0 || newValue > 100) throw badRequest("مقدار جدید خارج از بازهٔ مجاز است.");
      changes.push({ table, id: targetId, oldValue: currentValue, newValue });
    }
    // 2) Apply the snapshotted values (not a recomputed delta).
    for (const c of changes) {
      await conn.execute(`UPDATE ${c.table} SET commission_percent = ? WHERE id = ?`, [c.newValue, c.id]);
    }
    await audit(conn, user.id, `assistant_${tool.name}`, "assistant_proposal", pid, {
      proposalId: pid, tool: tool.name, summary: p.summary, via: "assistant", changes
    });
    await conn.execute("UPDATE assistant_proposals SET status = 'applied', applied_at = NOW() WHERE id = ? AND status = 'pending'", [pid]);
    return { ok: true, id: pid, status: "applied", changes: changes.length };
  });
}

async function cancelProposal({ user, id }) {
  if (!can(user, "assistant.manage")) throw forbidden("شما مجوز لغو پیشنهادهای دستیار را ندارید.");
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) throw badRequest("شناسهٔ پیشنهاد نامعتبر است.");
  const pool = getPool();
  const [rows] = await pool.execute("SELECT id, user_id, status FROM assistant_proposals WHERE id = ? LIMIT 1", [pid]);
  if (!rows.length) throw notFound("پیشنهاد پیدا نشد.");
  if (Number(rows[0].user_id) !== Number(user.id)) throw forbidden("این پیشنهاد متعلق به شما نیست.");
  if (rows[0].status !== "pending") throw badRequest("فقط پیشنهادهای در انتظار تأیید قابل لغو هستند.");
  await pool.execute("UPDATE assistant_proposals SET status = 'cancelled' WHERE id = ? AND status = 'pending'", [pid]);
  await audit(pool, user.id, "assistant_proposal_cancelled", "assistant_proposal", pid, { proposalId: pid });
  return { ok: true, id: pid, status: "cancelled" };
}

module.exports = { chat, applyProposal, cancelProposal, sanitizeMessages, PROPOSAL_TTL_MIN };
