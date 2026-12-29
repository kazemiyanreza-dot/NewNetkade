/**
 * SMS.ir sender for ERP notifications.
 * Configuration is read from environment variables only (never stored in DB / never echoed):
 *   SMSIR_API_KEY     - API key from SMS.ir panel
 *   SMSIR_LINE_NUMBER - info line number (default 30008002227020)
 */
const DEFAULT_LINE = "30008002227020";

function isSmsConfigured() {
  return Boolean(process.env.SMSIR_API_KEY);
}

async function sendSms(phone, message) {
  const apiKey = String(process.env.SMSIR_API_KEY || "").trim();
  if (!apiKey) {
    return { ok: false, notConfigured: true, message: "کلید API پیامک (SMSIR_API_KEY) روی سرور ERP تنظیم نشده است." };
  }
  const line = String(process.env.SMSIR_LINE_NUMBER || DEFAULT_LINE).trim() || DEFAULT_LINE;
  const payload = {
    lineNumber: /^\d+$/.test(line) ? Number(line) : line,
    messageText: String(message || "").slice(0, 1000),
    mobiles: [phone],
    sendDateTime: null
  };
  let res;
  try {
    res = await fetch("https://api.sms.ir/v1/send/bulk", {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000)
    });
  } catch (error) {
    return { ok: false, httpCode: 0, message: `خطای ارتباط با سرویس پیامک: ${error.message}` };
  }
  const text = await res.text().catch(() => "");
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
  const ok = res.ok && body && Number(body.status) === 1;
  return {
    ok: Boolean(ok),
    httpCode: res.status,
    message: body && body.message ? String(body.message) : (ok ? "ارسال شد" : `خطای سرویس پیامک (HTTP ${res.status})`),
    packId: body && body.data && body.data.packId ? String(body.data.packId) : null
  };
}

module.exports = { sendSms, isSmsConfigured, DEFAULT_LINE };
