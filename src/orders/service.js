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

const DEFAULT_SETTINGS = {
  unpaidAutoSmsEnabled: true,
  unpaidAutoSmsDelayMinutes: 15,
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
const FIELD_MAP_KEYS = ["name", "phone", "national_id", "address", "province", "customer_label", "latitude", "longitude", "email"];

/* ------------------------------ small utilities ------------------------------ */

function toTehranMysql(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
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

function normalizePhone(raw) {
  let phone = toLatinDigits(String(raw ?? "")).replace(/[\s\-().]/g, "");
  if (phone.startsWith("+98")) phone = `0${phone.slice(3)}`;
  else if (phone.startsWith("0098")) phone = `0${phone.slice(4)}`;
  else if (/^989\d{9}$/.test(phone)) phone = `0${phone.slice(2)}`;
  return /^09\d{9}$/.test(phone) ? phone : "";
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
  map.phone = pick(/موبایل|همراه|mobile|phone/i) || pick(/تلفن تماس|شماره تماس/);
  map.national_id = pick(/کد\s*ملی|national\s*id/i);
  map.province = pick(/استان|province|state/i);
  map.latitude = pick(/عرض جغرافیایی|latitude|\blat\b/i) || pick(/^.*\.1$/, /^$/);
  map.longitude = pick(/طول جغرافیایی|longitude|\blng\b|\blon\b/i) || pick(/^.*\.2$/, /^$/);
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
  const get = (key) => {
    const id = map[key];
    if (!id) return "";
    const v = fields ? fields[String(id)] : "";
    return v === undefined || v === null ? "" : String(v).trim();
  };
  const name = clean(get("name"), 190);
  const phone = normalizePhone(get("phone"));
  const nationalId = toLatinDigits(get("national_id")).replace(/\D+/g, "").slice(0, 10);
  const address = clean(get("address"), 500);
  const province = clean(get("province"), 60);
  const customerLabel = clean(get("customer_label"), 190);
  const lat = Number(toLatinDigits(get("latitude")).replace(/[^\d.\-]/g, ""));
  const lng = Number(toLatinDigits(get("longitude")).replace(/[^\d.\-]/g, ""));
  const latitude = Number.isFinite(lat) && Math.abs(lat) <= 90 && get("latitude") !== "" ? Math.round(lat * 1e7) / 1e7 : null;
  const longitude = Number.isFinite(lng) && Math.abs(lng) <= 180 && get("longitude") !== "" ? Math.round(lng * 1e7) / 1e7 : null;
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
async function resyncFormOrders(conn, formId, fieldMap) {
  const map = fieldMap && typeof fieldMap === "object" ? fieldMap : {};
  const active = ["name", "customer_label", "phone", "national_id", "address", "province", "latitude", "longitude"]
    .filter((key) => map[key]);
  if (!active.length) return 0;
  const [rows] = await conn.execute(
    "SELECT id, fields_json FROM service_orders WHERE external_form_id = ? ORDER BY id DESC LIMIT 5000",
    [formId]
  );
  let updated = 0;
  for (const row of rows) {
    const fields = parseJson(row.fields_json, {}) || {};
    if (!Object.keys(fields).length) continue;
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
  const fields = sanitizeFields(item.fields);
  const fieldMeta = sanitizeFieldMeta(item.field_meta);
  const metaJson = JSON.stringify(fieldMeta);
  const formTitle = clean(item.form_title, 190);
  const transactionId = clean(item.transaction_id, 120);
  const paymentMethod = clean(item.payment_method, 60);
  const gatewayStatus = clean(item.gateway_status || item.payment_status || "", 60);
  const currency = clean(item.currency || "IRT", 10) || "IRT";
  const sourceCreatedAt = toTehranMysql(item.created_at);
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
      if (fieldMapChanged) await resyncFormOrders(conn, formId, fieldMap);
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
  autoDetectFieldMap, extractCustomer, ensureCustomer, queueOrderSms,
  ingestBridgeItem, resyncFormOrders, kickNotifications, processNotifications, processAutoSms
};
