/**
 * Shared domain service for the orders module:
 * - WordPress/Gravity Forms order ingestion (push + pull use the same path)
 * - customer auto-creation for paid orders
 * - SMS outbox processing & unpaid-order automatic reminder
 * - settings helpers
 */
const { getPool, withTransaction } = require("../db");
const { clean, parseJson, badRequest, addOrderHistory } = require("../helpers");
const { faDigits, toLatinDigits } = require("../jalali");
const { sendSms } = require("../sms");
const { SUPERSEDE_WINDOW_HOURS, normalizePhone, isSupersedeCandidate } = require("./supersede");

const DEFAULT_SETTINGS = {
  unpaidAutoSmsEnabled: true,
  unpaidAutoSmsDelayMinutes: 15,
  // A submission that reached the gateway but is not yet paid is held out of the follow-up
  // queue for this many minutes, so an in-flight Zibal payment can still complete.
  unpaidGraceMinutes: 10,
  // Master switches for every customer-facing SMS event (the «انجام شد» etc. are always logged in
  // the order timeline even when their SMS is disabled).
  smsEvents: {
    paid: true,
    done: true,
    problem: true,
    refund: true,
    unpaid_reminder: true,
    followup_sms: true
  },
  templates: {
    paid: "نتکده: پرداخت شما برای «{type}» با موفقیت ثبت شد. کد سفارش: {order_code}. کارشناس ما تا {sla} ساعت کاری با شما تماس می‌گیرد. ۰۳۱۳۲۶۴۸۰۰۸",
    done: "نتکده: خدمت «{type}» انجام شد. کد پیگیری: {tracking}. با تشکر از اعتماد شما. ۰۳۱۳۲۶۴۸۰۰۸",
    problem: "نتکده: دربارهٔ درخواست «{type}» نیاز به بررسی بیشتر است. کارشناسان ما به‌زودی با شما تماس می‌گیرند. ۰۳۱۳۲۶۴۸۰۰۸",
    refund: "نتکده: مبلغ {amount} تومان بابت استرداد «{type}» به شما پرداخت شد. ۰۳۱۳۲۶۴۸۰۰۸",
    unpaid_reminder: "نتکده: درخواست شما برای «{type}» ثبت شد اما پرداخت تکمیل نشد. برای ادامه با ۰۳۱۳۲۶۴۸۰۰۸ تماس بگیرید.",
    followup_sms: "نتکده: پیگیری درخواست «{type}»؛ لطفاً برای تکمیل پرداخت با ۰۳۱۳۲۶۴۸۰۰۸ تماس بگیرید."
  }
};
const TEMPLATE_KEYS = Object.keys(DEFAULT_SETTINGS.templates);
const SMS_EVENT_KEYS = Object.keys(DEFAULT_SETTINGS.smsEvents);
const FIELD_MAP_KEYS = ["name", "name_alt", "phone", "phone_alt", "national_id", "address", "province", "province_alt", "customer_label", "latitude", "longitude", "email"];

/* ------------------------------ small utilities ------------------------------ */

function toTehranMysql(value, { assumeUtcWallClock = false } = {}) {
  if (!value) return null;
  let d;
  // The WordPress bridge formats Gravity Forms' `date_created` (which is UTC) but labels it with
  // the site timezone, so the wall-clock part is really UTC. When the payload does not declare a
  // local clock basis we reinterpret that wall clock as UTC and convert it to Tehran properly.
  if (assumeUtcWallClock && typeof value === "string") {
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
    if (m) d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  }
  if (!d) d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(d);
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function slaDueFrom(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0) return null;
  return toTehranMysql(new Date(Date.now() + h * 3600 * 1000));
}

function hostOf(site) {
  let s = clean(site, 190).toLowerCase();
  if (!s) return "wordpress";
  s = s.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  return s || "wordpress";
}

function faAmount(value) {
  const n = Number(value || 0);
  return faDigits(Math.round(n).toLocaleString("en-US"));
}

function formatTemplate(template, vars) {
  let out = String(template || "");
  for (const [key, value] of Object.entries(vars || {})) {
    out = out.split(`{${key}}`).join(String(value ?? ""));
  }
  return out.slice(0, 1000);
}

function sanitizeFields(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 200) break;
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(key)) continue;
    if (value === null || value === undefined) continue;
    let v;
    if (typeof value === "object") {
      try { v = JSON.stringify(value); } catch (_) { v = ""; }
    } else {
      v = String(value);
    }
    out[key] = v.slice(0, 2000);
    count += 1;
  }
  return out;
}

function sanitizeFieldMeta(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== "object") continue;
    const id = clean(item.id, 40);
    if (!id) continue;
    out.push({ id, label: clean(item.label, 190) || id, type: clean(item.type, 40) });
  }
  return out;
}

/* ------------------------------ settings ------------------------------ */

async function getSetting(db, key, fallback = null) {
  const [rows] = await db.execute("SELECT v FROM app_settings WHERE k = ? LIMIT 1", [key]);
  return rows.length && rows[0].v !== null ? rows[0].v : fallback;
}

async function setSetting(db, key, value) {
  await db.execute(
    "INSERT INTO app_settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)",
    [key, value === null || value === undefined ? null : String(value)]
  );
}

async function getOrdersSettings(db) {
  const raw = parseJson(await getSetting(db, "orders_settings", null), {}) || {};
  const templates = { ...DEFAULT_SETTINGS.templates };
  if (raw.templates && typeof raw.templates === "object") {
    for (const key of TEMPLATE_KEYS) {
      if (typeof raw.templates[key] === "string" && raw.templates[key].trim()) templates[key] = raw.templates[key].trim().slice(0, 600);
    }
  }
  const smsEvents = { ...DEFAULT_SETTINGS.smsEvents };
  if (raw.smsEvents && typeof raw.smsEvents === "object") {
    for (const key of SMS_EVENT_KEYS) {
      if (raw.smsEvents[key] !== undefined) smsEvents[key] = Boolean(raw.smsEvents[key]);
    }
  }
  return {
    unpaidAutoSmsEnabled: raw.unpaidAutoSmsEnabled === undefined ? DEFAULT_SETTINGS.unpaidAutoSmsEnabled : Boolean(raw.unpaidAutoSmsEnabled),
    unpaidAutoSmsDelayMinutes: Math.min(1440, Math.max(1, Number(raw.unpaidAutoSmsDelayMinutes) || DEFAULT_SETTINGS.unpaidAutoSmsDelayMinutes)),
    unpaidGraceMinutes: Math.min(240, Math.max(0, Number.isFinite(Number(raw.unpaidGraceMinutes)) ? Number(raw.unpaidGraceMinutes) : DEFAULT_SETTINGS.unpaidGraceMinutes)),
    smsEvents,
    templates
  };
}

async function logBridge(db, { direction, ref = null, ok = true, httpCode = null, message = null }) {
  try {
    await db.execute(
      "INSERT INTO bridge_log (direction, ref, ok, http_code, message) VALUES (?, ?, ?, ?, ?)",
      [["push", "pull", "ack", "ping", "system"].includes(direction) ? direction : "system", clean(ref, 190) || null, ok ? 1 : 0,
       Number.isFinite(Number(httpCode)) && httpCode ? Number(httpCode) : null, clean(message, 500) || null]
    );
  } catch (error) {
    console.error("bridge log failed:", error.message);
  }
}

/* ------------------------------ field mapping ------------------------------ */

// The bridge sends two parallel structures: `field_meta` (real Gravity Forms field ids +
// labels + types, in form order) and `fields` (the values). Some site stacks re-index the
// Gravity Forms entry, so the values arrive under positional keys 0..N instead of the real
// field ids. To keep mapping usable we re-align the positional value block to the meta list
// (answered simple fields appear in form order) with a weighted sequence alignment.

const IRAN_PROVINCES = new Set([
  "آذربایجان شرقی", "آذربایجان غربی", "اردبیل", "اصفهان", "البرز", "ایلام", "بوشهر", "تهران",
  "چهارمحال و بختیاری", "خراسان جنوبی", "خراسان رضوی", "خراسان شمالی", "خوزستان", "زنجان",
  "سمنان", "سیستان و بلوچستان", "فارس", "قزوین", "قم", "کردستان", "کرمان", "کرمانشاه",
  "کهگیلویه و بویراحمد", "گلستان", "گیلان", "لرستان", "مازندران", "مرکزی", "هرمزگان", "همدان", "یزد"
]);

const PLAIN_KEY_RE = /^\d+$/;
const DOTTED_KEY_RE = /^\d+(\.\d+)+$/;
// Words that never appear in a natural person's name but do appear in choice/label-like answers;
// used to keep generic sentences (e.g. «ثبت نام اینترنت مخابرات») out of the name slots.
const NAME_STOPWORDS = /ثبت|نام|درخواست|سرویس|پرداخت|مخابرات|خدمات|اینترنت|تلفن|همراه|موبایل|آدرس|استان|مشاوره|مالکیت|دسترسی|امکان|بسته|کاربری|واحد|محل|شماره|مبلغ|دارم|دارید|هستم|نیاز|خیر|بله|منزل|ساختمان/;

function classifyValue(raw) {
  const value = String(raw == null ? "" : raw).trim();
  const latin = toLatinDigits(value);
  const digits = latin.replace(/[^\d]/g, "");
  const hasLetter = /[\u0600-\u06FFA-Za-z]/.test(latin);
  const words = latin.split(/\s+/).filter(Boolean);
  return {
    value, latin, digits, hasLetter, len: latin.length, words: words.length,
    mobile: !hasLetter && /^09\d{9}$/.test(digits),
    landline: !hasLetter && /^0[1-8]\d{8,9}$/.test(digits),
    natId: !hasLetter && /^\d{10}$/.test(digits),
    postal: !hasLetter && /^\d{10}$/.test(digits),
    date: /^\d{4}-\d{2}-\d{2}$/.test(latin),
    province: IRAN_PROVINCES.has(latin),
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(latin),
    url: /https?:\/\//i.test(latin)
  };
}

function fieldExpectation(meta) {
  const label = String((meta && meta.label) || "");
  const type = String((meta && meta.type) || "").toLowerCase();
  if (type === "fileupload" || type === "post_image" || /فایل|بارگذاری|آپلود|upload/i.test(label)) return "file";
  if (/کد\s*ملی|national/i.test(label) || type === "ir_national_id") return "national_id";
  if (/کد\s*پستی|کدپستی|postal/i.test(label)) return "postal";
  if (/همراه|موبایل|mobile/i.test(label)) return "mobile";
  if (type === "phone" || /تلفن|شماره\s*ثابت|شماره\s*تلفن/i.test(label)) return "landline";
  if (type === "email" || /ایمیل|email/i.test(label)) return "email";
  if (type === "date" || /تاریخ|date/i.test(label)) return "date";
  if (/استان|province|state/i.test(label)) return "province";
  if (/آدرس|نشانی|address/i.test(label)) return "address";
  if (/نام|name/i.test(label) || type === "name") return "name";
  if (type === "hidden" || type === "website") return "url";
  if (type === "select" || type === "radio" || type === "checkbox" || type === "multiselect") return "choice";
  return "text";
}

function scoreFieldValue(meta, raw) {
  const v = classifyValue(raw);
  if (!v.latin) return -1e9;
  switch (fieldExpectation(meta)) {
    case "mobile": return v.mobile ? 14 : (v.landline ? 2 : (v.hasLetter ? -9 : -3));
    case "landline": return v.landline ? 14 : (v.mobile ? 3 : (v.hasLetter ? -9 : -3));
    case "national_id": return v.natId ? 12 : (v.url ? -9 : (v.digits.length >= 8 && v.digits.length <= 12 ? 1 : -6));
    case "postal": return v.postal ? 8 : (v.hasLetter ? -7 : 0);
    case "date": return v.date ? 14 : (v.hasLetter ? -9 : -5);
    case "province": return v.province ? 14 : (!v.url && !v.digits && v.hasLetter && v.words <= 3 && v.len <= 22 ? 3 : -7);
    case "email": return v.email ? 12 : -6;
    case "address": return (!v.url && !v.date && v.len >= 12) ? 10 : ((v.url || v.len < 8) ? -3 : 1);
    case "name": {
      if (v.digits || v.url || !v.hasLetter) return -9;
      if (NAME_STOPWORDS.test(v.latin)) return -2;
      if (v.words <= 3 && v.len <= 40) return 12;
      if (v.len <= 45) return 5;
      return -2;
    }
    case "file": return v.url ? 14 : (v.hasLetter ? 1 : 0);
    case "url": return v.url ? 14 : (v.len > 6 && /[A-Za-z0-9]/.test(v.latin) ? 1 : -3);
    case "choice": return (!v.url && v.hasLetter && v.words <= 12 && v.len <= 60) ? 4 : (v.url ? -9 : (v.digits.length === 10 ? 1 : 0));
    default: return v.url ? -6 : (v.hasLetter ? 4 : (v.digits.length > 6 ? -1 : 1));
  }
}

const STRUCTURAL_FIELD_TYPES = new Set(["html", "section", "page", "submit", "captcha", "hcaptcha", "turnstile", "recaptcha", "password"]);

/**
 * Map a bridge payload's `fields` onto real Gravity Forms field ids.
 *
 * The WordPress bridge reads the Gravity Forms entry, and on this site the entry is re-indexed
 * by another plugin, so the values arrive under positional keys (`"0".."N"`, the answered fields
 * in form order) instead of the real field ids. The `field_meta` list, however, carries the real
 * ids + labels + types in form order. We rebuild the real keys by:
 *  - copying dotted sub-input keys (e.g. `1.3`, `9.2`) verbatim (those keep real ids), and
 *  - aligning the contiguous positional value block to the meta list with a weighted
 *    edit-distance alignment driven by value classification (mobile/landline/national id/date/…).
 *
 * When the keys already look like real ids (no positional block starting at 0) nothing is guessed.
 */
function alignFieldsToMeta(fields, meta) {
  const raw = fields && typeof fields === "object" ? fields : {};
  const out = {};
  const metaList = (Array.isArray(meta) ? meta : []).filter((m) => m && m.id);

  // Real ids appear verbatim for compound sub-inputs (product price, name first/last, location…).
  for (const [k, val] of Object.entries(raw)) {
    if (DOTTED_KEY_RE.test(k) && val !== null && val !== undefined && String(val).trim() !== "") out[k] = String(val);
  }

  // The answer sequence: contiguous integer keys starting at 0 (a second offset duplicate block,
  // when present, is intentionally ignored).
  const positional = [];
  for (let i = 0; ; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, String(i))) break;
    const val = raw[String(i)];
    positional.push(val === null || val === undefined ? "" : String(val).trim());
  }
  if (positional.length < 1) return { ...raw }; // already real ids — keep as-is

  // Candidates: meta fields that can actually carry an answer, in form order.
  const dottedParents = new Set();
  for (const m of metaList) if (DOTTED_KEY_RE.test(String(m.id))) dottedParents.add(String(m.id).split(".")[0]);
  const candidates = metaList.filter((m) => {
    const id = String(m.id);
    if (!PLAIN_KEY_RE.test(id)) return false;                        // dotted handled above
    if (dottedParents.has(id)) return false;                         // compound field -> values are dotted
    if (STRUCTURAL_FIELD_TYPES.has(String(m.type || "").toLowerCase())) return false;
    return true;
  });
  if (candidates.length < 1) return out;

  const n = positional.length;
  const m = candidates.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  const op = Array.from({ length: n + 1 }, () => new Array(m + 1).fill("skipAns"));
  for (let j = 0; j <= m; j += 1) op[0][j] = "skipCand";
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      let best = dp[i - 1][j];
      let bestOp = "skipAns";
      if (dp[i][j - 1] > best) { best = dp[i][j - 1]; bestOp = "skipCand"; }
      const sc = scoreFieldValue(candidates[j - 1], positional[i - 1]) - j * 1e-4;
      if (dp[i - 1][j - 1] + sc > best) { best = dp[i - 1][j - 1] + sc; bestOp = "match"; }
      dp[i][j] = best;
      op[i][j] = bestOp;
    }
  }
  let i = n;
  let j = m;
  const pairs = [];
  while (i > 0 && j > 0) {
    const o = op[i][j];
    if (o === "match") { pairs.push([String(candidates[j - 1].id), positional[i - 1]]); i -= 1; j -= 1; }
    else if (o === "skipCand") { j -= 1; }
    else { i -= 1; }
  }
  for (const [id, val] of pairs) {
    if (val !== null && val !== undefined && String(val).trim() !== "") out[id] = val;
  }
  return out;
}

function autoDetectFieldMap(fieldMeta) {
  const items = Array.isArray(fieldMeta) ? fieldMeta : [];
  const pick = (re, excludeRe = null) => {
    const hit = items.find((f) => {
      const hay = `${f.label || ""} ${f.id || ""}`;
      return re.test(hay) && (!excludeRe || !excludeRe.test(hay));
    });
    return hit ? String(hit.id) : "";
  };
  const map = {};
  const byType = (type, suffix) => {
    const hit = items.find((f) => String(f.type || "").toLowerCase() === type && String(f.id || "").endsWith(`.${suffix}`));
    return hit ? String(hit.id) : "";
  };
  map.phone = pick(/موبایل|همراه|mobile|phone/i) || pick(/تلفن تماس|شماره تماس/);
  map.national_id = pick(/کد\s*ملی|national\s*id/i);
  map.province = pick(/استان|province|state/i);
  map.latitude = pick(/عرض جغرافیایی|latitude/i) || byType("teeweb_location", "1");
  map.longitude = pick(/طول جغرافیایی|longitude/i) || byType("teeweb_location", "2");
  map.address = pick(/آدرس|نشانی|address/i, /ایمیل|email/i);
  map.email = pick(/ایمیل|email/i);
  map.name = pick(/نام و نام خانوادگی|نام کامل|full\s*name|^نام$/i, /کاربری|username|نام شرکت|نام پدر/i)
    || pick(/^نام/, /کاربری|username|نام شرکت|نام پدر/i);
  // Customer display label: prefer an explicit family-name field, otherwise fall back to the name field.
  map.customer_label = pick(/نام خانوادگی|فامیل|last\s*name|family/i) || map.name || "";
  for (const key of Object.keys(map)) if (!map[key]) delete map[key];
  return map;
}

function extractCustomer(fields, fieldMap) {
  const map = fieldMap && typeof fieldMap === "object" ? fieldMap : {};
  const readId = (id) => {
    if (!id) return "";
    const direct = fields ? fields[String(id)] : "";
    if (direct !== undefined && direct !== null && String(direct).trim() !== "") return String(direct).trim();
    // Compound field (e.g. a name split into prefix/first/middle/last): join its sub-inputs in order.
    const parts = [];
    for (const k of Object.keys(fields || {})) {
      if (k.startsWith(`${id}.`)) {
        const order = Number(String(k).slice(String(id).length + 1).split(".")[0]) || 0;
        const val = fields[k];
        if (val !== undefined && val !== null && String(val).trim() !== "") parts.push([order, String(val).trim()]);
      }
    }
    parts.sort((a, b) => a[0] - b[0]);
    return parts.map((p) => p[1]).join(" ").trim();
  };
  // Conditional Gravity Forms fields can swap which id carries the answer (e.g. form 33 puts the
  // mobile in id 65 for some submissions and in id 4 for others). `<key>_alt` is an optional fallback.
  const get = (key) => readId(map[key]) || readId(map[`${key}_alt`]);
  const name = clean(get("name"), 190);
  const phone = normalizePhone(get("phone"));
  const nationalId = toLatinDigits(get("national_id")).replace(/\D+/g, "").slice(0, 10);
  const address = clean(get("address"), 500);
  const province = clean(get("province"), 60);
  const customerLabel = clean(get("customer_label"), 190);
  const num = (raw) => {
    const s = toLatinDigits(String(raw == null ? "" : raw)).replace(/[^\d.\-]/g, "");
    if (!/\d/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n * 1e7) / 1e7 : null;
  };
  let latitude = num(get("latitude"));
  let longitude = num(get("longitude"));
  if (latitude !== null && Math.abs(latitude) > 90) latitude = null;
  if (longitude !== null && Math.abs(longitude) > 180) longitude = null;
  // If the mapped coordinate is empty/unusable (or happens to point at an option/price field),
  // fall back to any `x.1`/`x.2` sub-input pair that looks like a real latitude/longitude. Location
  // pickers often expose several such pairs and only one carries the picked point.
  if (latitude === null || longitude === null) {
    for (const k of Object.keys(fields || {})) {
      const m = /^(\d+)\.1$/.exec(k);
      if (!m) continue;
      const pLat = num(fields[k]);
      const pLng = num(fields[`${m[1]}.2`]);
      if (pLat !== null && pLng !== null && Math.abs(pLat) <= 90 && Math.abs(pLng) <= 180) {
        latitude = pLat;
        longitude = pLng;
        break;
      }
    }
  }
  return { name, phone, nationalId, address, province, customerLabel, latitude, longitude };
}

/* ------------------------------ customers / notifications ------------------------------ */

async function ensureCustomer(conn, customer, orderId) {
  const name = clean(customer.name, 190);
  const phone = normalizePhone(customer.phone || "");
  const nationalId = clean(customer.nationalId, 20);
  const address = clean(customer.address, 500);
  // Site customers live in their own separate bucket (source='site') and must never be merged
  // with manually-created accounting/project customers (even if the phone/national id matches).
  if (phone) {
    const [rows] = await conn.execute(
      "SELECT id, national_id, address FROM customers WHERE source = 'site' AND (phone = ? OR (national_id IS NOT NULL AND national_id <> '' AND national_id = ?)) ORDER BY id LIMIT 1",
      [phone, nationalId || "__none__"]
    );
    if (rows.length) {
      const existing = rows[0];
      if ((!existing.national_id && nationalId) || (!existing.address && address)) {
        await conn.execute(
          "UPDATE customers SET national_id = COALESCE(NULLIF(national_id, ''), ?), address = COALESCE(NULLIF(address, ''), ?) WHERE id = ?",
          [nationalId || null, address || null, existing.id]
        );
      }
      return existing.id;
    }
  }
  if (!phone && !name) return null;
  const [ins] = await conn.execute(
    "INSERT INTO customers (customer_type, source, full_name, phone, national_id, address, notes, created_by) VALUES ('natural', 'site', ?, ?, ?, ?, ?, NULL)",
    [name || `مشتری سایت ${phone || ""}`.trim(), phone || null, nationalId || null, address || null, `ایجاد خودکار از سفارش سایت #${orderId}`]
  );
  return ins.insertId;
}

async function queueOrderSms(conn, { order, typeRow, event, settings, createdBy = null, messageOverride = null }) {
  const phone = normalizePhone(order.customer_phone || "");
  if (!phone) return null;
  const evt = clean(event, 60);
  // Master on/off switch per SMS event (paid is additionally gated per order type).
  const gates = (settings && settings.smsEvents) || DEFAULT_SETTINGS.smsEvents;
  if (gates[evt] === false) return null;
  const tpl = messageOverride || (settings && settings.templates && settings.templates[evt]) || DEFAULT_SETTINGS.templates[evt];
  if (!tpl) return null;
  const message = formatTemplate(tpl, {
    type: (typeRow && typeRow.title) || "سفارش",
    name: order.customer_name || "",
    amount: faAmount(order.amount),
    order_code: faDigits(order.id),
    tracking: order.tracking_number || "—",
    sla: typeRow && typeRow.sla_hours ? faDigits(typeRow.sla_hours) : "۲۴",
    phone: phone
  });
  if (!message) return null;
  const [ins] = await conn.execute(
    "INSERT INTO order_notifications (order_id, phone, event, message, status, created_by) VALUES (?, ?, ?, ?, 'queued', ?)",
    [order.id, phone, evt, message, createdBy || null]
  );
  return ins.insertId;
}

/* ------------------------------ WordPress/Gravity Forms ingest ------------------------------ */

/**
 * Re-derive the customer-facing columns of existing orders of a form from their stored
 * fields_json using a (possibly changed) field map. Only columns whose mapping key exists
 * are touched, so partial maps never wipe previously good values.
 */
async function resyncFormOrders(conn, formId, fieldMap, { realign = false } = {}) {
  const map = fieldMap && typeof fieldMap === "object" ? fieldMap : {};
  const active = ["name", "customer_label", "phone", "national_id", "address", "province", "latitude", "longitude"]
    .filter((key) => map[key]);
  if (!active.length) return 0;
  const [rows] = await conn.execute(
    "SELECT id, fields_json, field_meta_json FROM service_orders WHERE external_form_id = ? ORDER BY id DESC LIMIT 5000",
    [formId]
  );
  let updated = 0;
  for (const row of rows) {
    const storedFields = parseJson(row.fields_json, {}) || {};
    if (!Object.keys(storedFields).length) continue;
    // Legacy rows were stored with the bridge's positional keys; re-align them onto real field ids
    // using the meta captured with the order. Idempotent: already-aligned rows pass through.
    const fields = realign ? alignFieldsToMeta(storedFields, parseJson(row.field_meta_json, []) || []) : storedFields;
    const c = extractCustomer(fields, map);
    const sets = [];
    const params = [];
    const push = (col, val) => { sets.push(`${col} = ?`); params.push(val); };
    if (map.name) push("customer_name", c.name || null);
    if (map.customer_label) push("customer_label", c.customerLabel || null);
    if (map.phone) push("customer_phone", c.phone || null);
    if (map.national_id) push("customer_national_id", c.nationalId || null);
    if (map.address) push("customer_address", c.address || null);
    if (map.province) push("province", c.province || null);
    if (map.latitude) push("latitude", c.latitude);
    if (map.longitude) push("longitude", c.longitude);
    if (!sets.length) continue;
    if (realign) { sets.push("fields_json = ?"); params.push(JSON.stringify(fields)); }
    params.push(row.id);
    await conn.execute(`UPDATE service_orders SET ${sets.join(", ")} WHERE id = ?`, params);
    updated += 1;
  }
  return updated;
}

async function loadTypeRow(db, typeId) {
  if (!typeId) return null;
  const [rows] = await db.execute("SELECT id, title, slug, icon, commission_percent, sla_hours, notify_paid, is_active FROM order_types WHERE id = ? LIMIT 1", [typeId]);
  return rows[0] || null;
}

/**
 * Close stale, unpaid orders that the just-recorded paid order supersedes: same WP form
 * and same customer mobile, created within the 48h window. Each closed order gets a
 * `superseded` history entry. Runs inside the ingest transaction.
 */
async function supersedeStaleUnpaid(conn, { formId, phone, paidOrderId }) {
  const normalized = normalizePhone(phone);
  if (!normalized) return 0;
  const cutoff = toTehranMysql(new Date(Date.now() - SUPERSEDE_WINDOW_HOURS * 3600 * 1000));
  const [rows] = await conn.execute(
    `SELECT id, external_form_id, customer_phone, status, payment_status, created_at
       FROM service_orders
      WHERE external_form_id = ? AND status = 'unpaid_followup' AND payment_status = 'unpaid'
        AND created_at >= ?
      FOR UPDATE`,
    [formId, cutoff]
  );
  const now = new Date();
  let n = 0;
  for (const row of rows) {
    if (Number(row.id) === Number(paidOrderId)) continue;
    if (!isSupersedeCandidate(row, { formId, phone: normalized, now })) continue;
    await conn.execute("UPDATE service_orders SET status = 'cancelled', followup_status = 'closed' WHERE id = ?", [row.id]);
    await addOrderHistory(conn, row.id, null, "superseded", {
      fromStatus: row.status, toStatus: "cancelled",
      comment: "سفارش پرداخت‌نشدهٔ تکراری با ثبت پرداخت جدید بسته شد",
      meta: { superseded_by: paidOrderId }
    });
    n += 1;
  }
  return n;
}

async function ingestBridgeItem(item, { via = "push" } = {}) {
  if (!item || typeof item !== "object") throw badRequest("دادهٔ سفارش نامعتبر است.");
  const formId = Number(item.form_id);
  const entryId = Number(item.entry_id);
  if (!Number.isInteger(formId) || formId <= 0) throw badRequest("شناسه فرم وردپرس نامعتبر است.");
  if (!Number.isInteger(entryId) || entryId <= 0) throw badRequest("شناسه ورودی فرم وردپرس نامعتبر است.");
  const site = hostOf(item.site);
  const externalKey = `wp:${site}:${formId}:${entryId}`.slice(0, 190);
  const incomingPayment = item.payment_status === "paid" ? "paid" : item.payment_status === "refunded" ? "refunded" : "unpaid";
  const amountRaw = Number(item.amount);
  const amount = Number.isFinite(amountRaw) && amountRaw > 0 ? Math.round(amountRaw * 100) / 100 : 0;
  const fieldMeta = sanitizeFieldMeta(item.field_meta);
  const fields = alignFieldsToMeta(sanitizeFields(item.fields), fieldMeta);
  const metaJson = JSON.stringify(fieldMeta);
  const formTitle = clean(item.form_title, 190);
  const transactionId = clean(item.transaction_id, 120);
  const paymentMethod = clean(item.payment_method, 60);
  const gatewayStatus = clean(item.gateway_status || item.payment_status || "", 60);
  const currency = clean(item.currency || "IRT", 10) || "IRT";
  const sourceCreatedAt = toTehranMysql(item.created_at, { assumeUtcWallClock: item.time_basis !== "local" });
  const settings = await getOrdersSettings(getPool());
  let queued = false;

  const result = await withTransaction(async (conn) => {
    // 1) form -> order type mapping + field map
    const [formRows] = await conn.execute("SELECT * FROM order_forms WHERE form_id = ? LIMIT 1 FOR UPDATE", [formId]);
    let formRow = formRows[0] || null;
    if (!formRow) {
      const autoMap = autoDetectFieldMap(fieldMeta);
      const [ins] = await conn.execute(
        `INSERT INTO order_forms (form_id, form_title, order_type_id, field_map, field_meta, auto_detected, is_active, last_received_at)
         VALUES (?, ?, NULL, ?, ?, 1, 1, NOW())`,
        [formId, formTitle || `فرم ${formId}`, JSON.stringify(autoMap), metaJson]
      );
      formRow = { id: ins.insertId, form_id: formId, form_title: formTitle || `فرم ${formId}`, order_type_id: null, field_map: autoMap, field_meta: fieldMeta, auto_detected: 1, is_active: 1 };
    } else {
      let fieldMap = parseJson(formRow.field_map, {}) || {};
      let autoDetected = Number(formRow.auto_detected) === 1;
      // Never wipe previously learned field metadata/mapping with an event that carries no field info.
      const effectiveMeta = fieldMeta.length ? fieldMeta : (parseJson(formRow.field_meta, []) || []);
      const effectiveMetaJson = JSON.stringify(effectiveMeta);
      let fieldMapChanged = false;
      // Auto-detected forms are re-derived on every event so newly supported mapping keys
      // (province, customer display label) are picked up without any manual edit. Once the
      // user saves the mapping, auto_detected flips to 0 and the manual map is kept.
      if (autoDetected) {
        const derived = autoDetectFieldMap(effectiveMeta);
        if (JSON.stringify(derived) !== JSON.stringify(fieldMap)) fieldMapChanged = true;
        fieldMap = derived;
      }
      await conn.execute(
        `UPDATE order_forms SET form_title = COALESCE(?, form_title), field_map = ?, field_meta = ?, auto_detected = ?, last_received_at = NOW() WHERE id = ?`,
        [formTitle || null, JSON.stringify(fieldMap), effectiveMetaJson, autoDetected ? 1 : 0, formRow.id]
      );
      formRow = { ...formRow, form_title: formTitle || formRow.form_title, field_map: fieldMap, field_meta: effectiveMeta, auto_detected: autoDetected ? 1 : 0 };
      // Backfill freshly detected fields (e.g. province / customer label) on older orders of this form.
      if (fieldMapChanged) await resyncFormOrders(conn, formId, fieldMap, { realign: true });
    }
    const fieldMap = parseJson(formRow.field_map, {}) || {};
    const mappedTypeId = Number(formRow.is_active) === 1 && formRow.order_type_id ? Number(formRow.order_type_id) : null;
    const customer = extractCustomer(fields, fieldMap);

    const [exRows] = await conn.execute("SELECT * FROM service_orders WHERE external_key = ? LIMIT 1 FOR UPDATE", [externalKey]);
    const existing = exRows[0] || null;

    if (!existing) {
      const typeRow = mappedTypeId ? await loadTypeRow(conn, mappedTypeId) : null;
      const paid = incomingPayment === "paid";
      const status = paid ? "new" : "unpaid_followup";
      const slaDue = paid && typeRow && typeRow.sla_hours ? slaDueFrom(typeRow.sla_hours) : null;
      const [ins] = await conn.execute(
        `INSERT INTO service_orders
           (order_type_id, source, source_site, external_key, external_form_id, external_entry_id, form_title, external_status,
            payment_status, payment_method, transaction_id, amount, currency, customer_name, customer_label, customer_phone, customer_national_id,
            customer_address, province, latitude, longitude, fields_json, field_meta_json, status, followup_status, sla_due_at, source_created_at)
         VALUES (?, 'wordpress', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [mappedTypeId, site, externalKey, formId, entryId, formTitle || formRow.form_title || null, gatewayStatus || null,
         paid ? "paid" : "unpaid", paymentMethod || null, transactionId || null, amount, currency,
         customer.name || null, customer.customerLabel || null, customer.phone || null, customer.nationalId || null,
         customer.address || null, customer.province || null,
         customer.latitude, customer.longitude, JSON.stringify(fields), metaJson, status, paid ? "closed" : "pending", slaDue, sourceCreatedAt]
      );
      const orderId = ins.insertId;
      await addOrderHistory(conn, orderId, null, "created", {
        toStatus: status,
        comment: paid ? "ثبت سفارش پرداخت‌شده از سایت" : "ثبت درخواست پرداخت‌نشده از سایت",
        meta: { via, form_id: formId, entry_id: entryId, amount, transaction_id: transactionId || null }
      });
      if (paid) {
        const customerId = await ensureCustomer(conn, customer, orderId);
        if (customerId) await conn.execute("UPDATE service_orders SET customer_id = ? WHERE id = ?", [customerId, orderId]);
        if (typeRow && Number(typeRow.notify_paid) === 1) {
          const nid = await queueOrderSms(conn, {
            order: { id: orderId, customer_name: customer.name, customer_phone: customer.phone, amount, tracking_number: null },
            typeRow, event: "paid", settings, createdBy: null
          });
          if (nid) queued = true;
        }
        await supersedeStaleUnpaid(conn, { formId, phone: customer.phone, paidOrderId: orderId });
      }
      return { orderId, created: true, status, paymentStatus: paid ? "paid" : "unpaid", orderTypeId: mappedTypeId, externalKey };
    }

    // 2) existing order: update data, upgrade unpaid -> paid only (never downgrade)
    const incomingFields = Object.keys(fields).length ? fields : (parseJson(existing.fields_json, {}) || {});
    const fieldsJson = JSON.stringify(incomingFields);
    const orderMeta = fieldMeta.length ? fieldMeta : (parseJson(existing.field_meta_json, []) || []);
    const orderMetaJson = JSON.stringify(orderMeta);
    const customerEff = Object.keys(fields).length ? customer : extractCustomer(incomingFields, fieldMap);
    let paymentStatus = existing.payment_status;
    let status = existing.status;
    let followupStatus = existing.followup_status;
    let orderTypeId = existing.order_type_id ? Number(existing.order_type_id) : null;
    let slaDueAt = existing.sla_due_at || null;
    let transaction = existing.transaction_id || "";
    let paymentMethodVal = existing.payment_method || "";
    let amountVal = Number(existing.amount || 0);
    let customerId = existing.customer_id || null;
    const oldStatus = existing.status;
    const paymentUpgraded = paymentStatus === "unpaid" && incomingPayment === "paid";
    if (paymentUpgraded) paymentStatus = "paid";
    if (amount > 0) amountVal = amount;
    if (transactionId) transaction = transactionId;
    if (paymentMethod) paymentMethodVal = paymentMethod;
    if (!orderTypeId && mappedTypeId) orderTypeId = mappedTypeId;
    const typeAssigned = orderTypeId && Number(orderTypeId) !== Number(existing.order_type_id || 0);

    if (paymentUpgraded) {
      if (status === "unpaid_followup") { status = "new"; followupStatus = "closed"; }
      const typeRow = orderTypeId ? await loadTypeRow(conn, orderTypeId) : null;
      if (!slaDueAt && typeRow && typeRow.sla_hours) slaDueAt = slaDueFrom(typeRow.sla_hours);
      customerId = customerId || await ensureCustomer(conn, {
        name: customerEff.name || existing.customer_name,
        phone: customerEff.phone || existing.customer_phone,
        nationalId: customerEff.nationalId || existing.customer_national_id,
        address: customerEff.address || existing.customer_address
      }, existing.id);
    } else if (typeAssigned && status === "new" && !slaDueAt) {
      const typeRow = await loadTypeRow(conn, orderTypeId);
      if (typeRow && typeRow.sla_hours) slaDueAt = slaDueFrom(typeRow.sla_hours);
    }

    await conn.execute(
      `UPDATE service_orders SET
         order_type_id = ?, form_title = COALESCE(?, form_title), external_status = ?, payment_status = ?, payment_method = ?,
         transaction_id = ?, amount = ?, currency = ?, customer_id = ?,
         customer_name = COALESCE(?, customer_name), customer_label = COALESCE(?, customer_label), customer_phone = COALESCE(?, customer_phone),
         customer_national_id = COALESCE(?, customer_national_id), customer_address = COALESCE(?, customer_address), province = COALESCE(?, province),
         latitude = COALESCE(?, latitude), longitude = COALESCE(?, longitude),
         fields_json = ?, field_meta_json = ?, status = ?, followup_status = ?, sla_due_at = ?,
         source_created_at = COALESCE(?, source_created_at)
       WHERE id = ?`,
      [orderTypeId, formTitle || null, gatewayStatus || existing.external_status || null, paymentStatus, paymentMethodVal || null,
       transaction || null, amountVal, currency, customerId,
       customerEff.name || null, customerEff.customerLabel || null, customerEff.phone || null, customerEff.nationalId || null,
       customerEff.address || null, customerEff.province || null,
       customerEff.latitude, customerEff.longitude, fieldsJson, orderMetaJson, status, followupStatus, slaDueAt,
       sourceCreatedAt, existing.id]
    );

    if (typeAssigned) {
      await addOrderHistory(conn, existing.id, null, "type_assigned", {
        fromStatus: oldStatus, toStatus: status, comment: "تعیین نوع سفارش بر اساس نگاشت فرم", meta: { order_type_id: orderTypeId }
      });
    }
    if (paymentUpgraded) {
      await addOrderHistory(conn, existing.id, null, "payment_received", {
        fromStatus: oldStatus, toStatus: status, comment: "پرداخت با موفقیت تکمیل شد",
        meta: { via, transaction_id: transaction || null, amount: amountVal }
      });
      const typeRow = orderTypeId ? await loadTypeRow(conn, orderTypeId) : null;
      if (typeRow && Number(typeRow.notify_paid) === 1) {
        const nid = await queueOrderSms(conn, {
          order: {
            id: existing.id, customer_name: customerEff.name || existing.customer_name,
            customer_phone: customerEff.phone || existing.customer_phone, amount: amountVal, tracking_number: null
          },
          typeRow, event: "paid", settings, createdBy: null
        });
        if (nid) queued = true;
      }
      await supersedeStaleUnpaid(conn, { formId, phone: customerEff.phone || existing.customer_phone, paidOrderId: existing.id });
    }
    return {
      orderId: existing.id, created: false, status, paymentStatus, orderTypeId,
      externalKey, paymentUpgraded
    };
  });

  if (queued) kickNotifications();
  return result;
}

/* ------------------------------ SMS outbox ------------------------------ */

function kickNotifications() {
  setImmediate(() => {
    processNotifications().catch((error) => console.error("SMS queue error:", error.message));
  });
}

let notificationsRunning = false;

async function processNotifications(limit = 30) {
  // Single in-process lock: push-triggered kickNotifications() and the scheduler must never send the same row twice.
  if (notificationsRunning) return { busy: true, sent: 0, failed: 0, skipped: 0 };
  notificationsRunning = true;
  try {
    return await processNotificationsInner(limit);
  } finally {
    notificationsRunning = false;
  }
}

async function processNotificationsInner(limit = 30) {
  const pool = getPool();
  if (!pool) return { sent: 0, failed: 0, skipped: 0 };
  // Any row left in "sending" at the start of a run is stale (single app instance, previous crash/restart).
  await pool.query("UPDATE order_notifications SET status = 'queued' WHERE status = 'sending'");
  const stats = { sent: 0, failed: 0, skipped: 0 };
  for (let i = 0; i < limit; i += 1) {
    const [rows] = await pool.query(
      `SELECT n.*, o.payment_status AS order_payment_status, o.status AS order_status, o.followup_status AS order_followup_status
       FROM order_notifications n LEFT JOIN service_orders o ON o.id = n.order_id
       WHERE n.status = 'queued' ORDER BY n.id LIMIT 1`
    );
    if (!rows.length) break;
    const n = rows[0];
    let skipReason = null;
    if (n.event === "unpaid_reminder") {
      if (!n.order_id || n.order_payment_status !== "unpaid") skipReason = "سفارش دیگر پرداخت‌نشده نیست";
      else if (n.order_status !== "unpaid_followup" || n.order_followup_status === "closed") skipReason = "پیگیری این سفارش بسته شده است";
    }
    if (skipReason) {
      await pool.execute("UPDATE order_notifications SET status = 'skipped', last_error = ? WHERE id = ? AND status = 'queued'", [skipReason, n.id]);
      stats.skipped += 1;
      continue;
    }
    const [claim] = await pool.execute("UPDATE order_notifications SET status = 'sending' WHERE id = ? AND status = 'queued'", [n.id]);
    if (!claim.affectedRows) continue;
    const result = await sendSms(n.phone, n.message);
    if (result.ok) {
      await pool.execute(
        "UPDATE order_notifications SET status = 'sent', attempts = attempts + 1, sent_at = NOW(), provider_message_id = ?, last_error = NULL WHERE id = ?",
        [result.packId ? String(result.packId).slice(0, 120) : null, n.id]
      );
      stats.sent += 1;
    } else if (result.notConfigured) {
      await pool.execute("UPDATE order_notifications SET status = 'queued', last_error = ? WHERE id = ?", [clean(result.message, 500), n.id]);
      break;
    } else {
      const attempts = Number(n.attempts || 0) + 1;
      await pool.execute(
        "UPDATE order_notifications SET status = ?, attempts = ?, last_error = ? WHERE id = ?",
        [attempts >= 5 ? "failed" : "queued", attempts, clean(result.message, 500), n.id]
      );
      stats.failed += 1;
      if (attempts < 5) {
        // avoid hammering a failing provider inside one run; next scheduler tick retries
        break;
      }
    }
  }
  return stats;
}

/** Queue automatic SMS reminders for unpaid orders older than the configured delay. */
async function processAutoSms() {
  const pool = getPool();
  if (!pool) return { queued: 0 };
  const settings = await getOrdersSettings(pool);
  if (!settings.unpaidAutoSmsEnabled || settings.smsEvents.unpaid_reminder === false) return { queued: 0 };
  const delayMinutes = Math.max(1, Math.min(1440, Math.trunc(Number(settings.unpaidAutoSmsDelayMinutes) || 15)));
  const [rows] = await pool.query(
    `SELECT o.id, o.amount, o.customer_name, o.customer_phone, o.order_type_id
     FROM service_orders o
     WHERE o.payment_status = 'unpaid' AND o.status = 'unpaid_followup' AND o.followup_status <> 'closed'
       AND o.auto_sms_at IS NULL AND o.customer_phone IS NOT NULL AND o.customer_phone <> ''
       AND o.created_at <= DATE_SUB(NOW(), INTERVAL ${delayMinutes} MINUTE)
     ORDER BY o.id LIMIT 50`
  );
  let queued = 0;
  for (const row of rows) {
    const created = await withTransaction(async (conn) => {
      const [locked] = await conn.execute("SELECT id, auto_sms_at, payment_status, status, followup_status FROM service_orders WHERE id = ? FOR UPDATE", [row.id]);
      const o = locked[0];
      if (!o || o.auto_sms_at || o.payment_status !== "unpaid" || o.status !== "unpaid_followup" || o.followup_status === "closed") return false;
      const typeRow = row.order_type_id ? await loadTypeRow(conn, row.order_type_id) : null;
      const nid = await queueOrderSms(conn, {
        order: { id: row.id, customer_name: row.customer_name, customer_phone: row.customer_phone, amount: row.amount, tracking_number: null },
        typeRow, event: "unpaid_reminder", settings, createdBy: null
      });
      await conn.execute("UPDATE service_orders SET auto_sms_at = NOW() WHERE id = ?", [row.id]);
      await addOrderHistory(conn, row.id, null, "unpaid_reminder_queued", {
        toStatus: "unpaid_followup", comment: "پیامک یادآوری پرداخت به‌صورت خودکار در صف ارسال قرار گرفت", meta: { notification_id: nid || null }
      });
      return Boolean(nid);
    });
    if (created) queued += 1;
  }
  if (queued) kickNotifications();
  return { queued };
}

module.exports = {
  DEFAULT_SETTINGS, TEMPLATE_KEYS, SMS_EVENT_KEYS, FIELD_MAP_KEYS,
  toTehranMysql, slaDueFrom, normalizePhone, hostOf, faAmount, formatTemplate,
  getSetting, setSetting, getOrdersSettings, logBridge,
  supersedeStaleUnpaid,
  autoDetectFieldMap, extractCustomer, ensureCustomer, queueOrderSms,
  alignFieldsToMeta,
  ingestBridgeItem, resyncFormOrders, kickNotifications, processNotifications, processAutoSms
};
