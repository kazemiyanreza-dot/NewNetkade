/**
 * ERP -> WordPress client (periodic pull + reconciliation + ping).
 * Auth: HMAC-SHA256 shared secret (WP_BRIDGE_SECRET), same scheme as the push webhook:
 *   timestamp = unix seconds, payload = raw body (POST) or "GET.<path+query>" (GET)
 *   signature = hex(hmac_sha256(secret, timestamp + "." + payload))
 */
const crypto = require("crypto");
const { getPool } = require("../db");
const { parseJson } = require("../helpers");
const {
  ingestBridgeItem, getSetting, setSetting, logBridge, toTehranMysql
} = require("../orders/service");

function bridgeConfig() {
  const base = String(process.env.WP_BASE_URL || "").trim().replace(/\/+$/, "");
  const secret = String(process.env.WP_BRIDGE_SECRET || "").trim();
  return { base, secret, configured: Boolean(base && secret) };
}

function signPayload(secret, timestamp, payload) {
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
}

async function wpRequest(method, route, body) {
  const { base, secret, configured } = bridgeConfig();
  if (!configured) throw new Error("اتصال وردپرس پیکربندی نشده است (WP_BASE_URL و WP_BRIDGE_SECRET).");
  const u = new URL(base);
  const prefix = u.pathname.replace(/\/+$/, "");
  const rel = `${prefix}/wp-json/netkade-erp/v1${route}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const payload = body === undefined ? `GET.${rel}` : JSON.stringify(body);
  const headers = {
    Accept: "application/json",
    "X-NK-Timestamp": ts,
    "X-NK-Signature": signPayload(secret, ts, payload),
    "User-Agent": "NetkadeERP/2.0"
  };
  let requestBody;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestBody = payload;
  }
  let res;
  try {
    res = await fetch(`${u.origin}${rel}`, {
      method, headers, body: requestBody, signal: AbortSignal.timeout(20000)
    });
  } catch (error) {
    const err = new Error(`خطای ارتباط با وردپرس: ${error.message}`);
    err.httpCode = 0;
    throw err;
  }
  const text = await res.text();
  const data = parseJson(text, null);
  if (!res.ok || !data || data.ok !== true) {
    let msg = (data && (data.message || data.error)) || `پاسخ نامعتبر از وردپرس (HTTP ${res.status})`;
    if (typeof msg !== "string") msg = JSON.stringify(msg);
    const err = new Error(msg);
    err.httpCode = res.status;
    throw err;
  }
  return data;
}

async function pingWordpress() {
  const started = Date.now();
  try {
    const data = await wpRequest("GET", "/ping");
    await logBridge(getPool(), {
      direction: "ping", ok: true, httpCode: 200,
      message: `پاسخ از ${String(data.site || "وردپرس").slice(0, 120)} (نسخه ${String(data.version || "?").slice(0, 20)})`
    });
    return { ...data, ms: Date.now() - started };
  } catch (error) {
    await logBridge(getPool(), { direction: "ping", ok: false, httpCode: error.httpCode || 0, message: error.message });
    throw error;
  }
}

async function pullFromWordpress({ maxPages = 25, batchSize = 25 } = {}) {
  const { configured } = bridgeConfig();
  if (!configured) throw new Error("اتصال وردپرس پیکربندی نشده است (WP_BASE_URL و WP_BRIDGE_SECRET).");
  const pool = getPool();
  const startedAt = Date.now();
  let cursor = Number(await getSetting(pool, "wp_pull_cursor", "0")) || 0;
  let total = 0;
  let created = 0;
  let updated = 0;
  let pages = 0;
  try {
    let hasMore = true;
    while (hasMore && pages < maxPages) {
      const data = await wpRequest("GET", `/orders?since_id=${cursor}&limit=${batchSize}`);
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        const result = await ingestBridgeItem(item, { via: "pull" });
        if (result.created) created += 1;
        else updated += 1;
      }
      if (items.length) {
        const ackItems = items
          .map((it) => ({ form_id: Number(it.form_id), entry_id: Number(it.entry_id) }))
          .filter((x) => Number.isInteger(x.form_id) && x.form_id > 0 && Number.isInteger(x.entry_id) && x.entry_id > 0);
        if (ackItems.length) await wpRequest("POST", "/ack", { items: ackItems });
      }
      const nextCursor = Number(data.cursor || cursor) || cursor;
      if (nextCursor !== cursor) {
        cursor = nextCursor;
        await setSetting(pool, "wp_pull_cursor", String(cursor));
      }
      total += items.length;
      pages += 1;
      hasMore = Boolean(data.has_more) && items.length > 0;
    }
    await setSetting(pool, "wp_last_pull_at", toTehranMysql(new Date()));
    await setSetting(pool, "wp_last_pull_error", "");
    await setSetting(pool, "wp_last_pull_items", String(total));
    await logBridge(pool, {
      direction: "pull", ok: true, httpCode: 200,
      message: `دریافت ${total} مورد (جدید: ${created}، به‌روزرسانی: ${updated}، صفحه: ${pages})`
    });
    return { ok: true, total, created, updated, pages, cursor, ms: Date.now() - startedAt };
  } catch (error) {
    await setSetting(pool, "wp_last_pull_at", toTehranMysql(new Date()));
    await setSetting(pool, "wp_last_pull_error", String(error.message || "خطای همگام‌سازی").slice(0, 500));
    await logBridge(pool, { direction: "pull", ok: false, httpCode: error.httpCode || 0, message: error.message });
    throw error;
  }
}

/**
 * Page through the historical Gravity Forms entries of one form via the bridge's read-only
 * `/entries` route. `after`/`before` are site-local YYYY-MM-DD bounds (optional).
 */
async function fetchFormEntries({ formId, page = 1, perPage = 25, after = "", before = "" } = {}) {
  const qs = [`form_id=${Number(formId)}`, `page=${Number(page)}`, `per_page=${Number(perPage)}`];
  if (after) qs.push(`after=${after}`);
  if (before) qs.push(`before=${before}`);
  const data = await wpRequest("GET", `/entries?${qs.join("&")}`);
  return {
    items: Array.isArray(data.items) ? data.items : [],
    total: Number(data.total || 0),
    page: Number(data.page || page),
    perPage: Number(data.per_page || perPage)
  };
}

module.exports = { bridgeConfig, signPayload, wpRequest, pingWordpress, pullFromWordpress, fetchFormEntries };
