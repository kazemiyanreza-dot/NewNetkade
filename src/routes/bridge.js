/**
 * Inbound webhook from the WordPress bridge plugin (netkade-erp-bridge).
 *
 * Security: HMAC-SHA256 shared secret (WP_BRIDGE_SECRET).
 *   headers: x-nk-timestamp (unix seconds), x-nk-signature
 *   signature = hex(hmac_sha256(secret, timestamp + "." + rawBody))
 * Requests older/newer than 5 minutes are rejected (replay protection).
 * This route does not use the ERP session/auth: it is machine-to-machine only.
 */
const express = require("express");
const crypto = require("crypto");
const { getPool } = require("../db");
const { clean, asyncRoute } = require("../helpers");
const { ingestBridgeItem, logBridge } = require("../orders/service");

const router = express.Router();
const MAX_SKEW_SECONDS = 300;

function secureEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function verifyPushSignature(req) {
  const secret = String(process.env.WP_BRIDGE_SECRET || "").trim();
  if (!secret) return { ok: false, status: 503, error: "اتصال وردپرس روی سرور ERP پیکربندی نشده است." };
  const tsRaw = String(req.get("x-nk-timestamp") || "").trim();
  const sig = String(req.get("x-nk-signature") || "").trim().toLowerCase();
  if (!/^\d{9,12}$/.test(tsRaw) || !/^[a-f0-9]{64}$/.test(sig)) {
    return { ok: false, status: 401, error: "امضای درخواست نامعتبر است." };
  }
  const ts = Number(tsRaw);
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > MAX_SKEW_SECONDS) {
    return { ok: false, status: 401, error: "زمان درخواست منقضی شده است." };
  }
  const rawBody = typeof req.rawBody === "string" ? req.rawBody : JSON.stringify(req.body || {});
  const expected = crypto.createHmac("sha256", secret).update(`${tsRaw}.${rawBody}`).digest("hex");
  if (!secureEqual(expected, sig)) return { ok: false, status: 401, error: "امضای درخواست معتبر نیست." };
  return { ok: true };
}

router.post("/api/bridge/wp/push", asyncRoute(async (req, res) => {
  const auth = verifyPushSignature(req);
  if (!auth.ok) {
    if (auth.status !== 503) {
      await logBridge(getPool(), { direction: "push", ok: false, httpCode: auth.status, message: `${auth.error} (IP: ${clean(req.ip, 60)})` });
    }
    return res.status(auth.status).json({ ok: false, error: auth.error });
  }
  const payload = req.body;
  let items = [];
  if (Array.isArray(payload)) items = payload;
  else if (payload && Array.isArray(payload.items)) items = payload.items;
  else if (payload && typeof payload === "object") items = [payload];
  if (!items.length) return res.status(400).json({ ok: false, error: "موردی برای ثبت ارسال نشده است." });
  if (items.length > 50) return res.status(400).json({ ok: false, error: "حداکثر ۵۰ مورد در هر درخواست مجاز است." });

  const results = [];
  let failed = 0;
  for (const item of items) {
    try {
      const r = await ingestBridgeItem(item, { via: "push" });
      results.push({
        ok: true,
        form_id: Number(item.form_id),
        entry_id: Number(item.entry_id),
        order_id: r.orderId,
        created: r.created,
        status: r.status,
        payment_status: r.paymentStatus
      });
    } catch (error) {
      failed += 1;
      results.push({
        ok: false,
        form_id: Number(item && item.form_id) || null,
        entry_id: Number(item && item.entry_id) || null,
        error: clean(error.message || "ثبت سفارش ناموفق بود.", 300)
      });
    }
  }
  await logBridge(getPool(), {
    direction: "push",
    ok: failed === 0,
    httpCode: 200,
    message: `دریافت ${items.length} مورد از وردپرس (موفق: ${items.length - failed}، ناموفق: ${failed})`
  });
  res.json({ ok: true, accepted: items.length - failed, failed, results });
}));

module.exports = router;
