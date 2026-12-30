/* Netkade Business Suite - frontend core (helpers, auth, router, modal) */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const faDigits = (v) => String(v ?? "").replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const num = (v) => Number(v || 0);
const fmt = (v) => faDigits(num(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const money = (v) => `${fmt(v)} تومان`;
const initial = (name) => esc((String(name || "?").trim()[0] || "?"));

/* ------------------------------ Jalali (Shamsi) calendar ------------------------------ */
const J_MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const jDiv = (a, b) => ~~(a / b);
const jMod = (a, b) => a - ~~(a / b) * b;
function jalCal(jy, withoutLeap) {
  const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
  const bl = breaks.length;
  const gy = jy + 621;
  let leapJ = -14, jp = breaks[0], jm, jump = 0, leap, leapG, march, n, i;
  if (jy < jp || jy >= breaks[bl - 1]) return null;
  for (i = 1; i < bl; i += 1) {
    jm = breaks[i]; jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + jDiv(jump, 33) * 8 + jDiv(jMod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;
  leapJ = leapJ + jDiv(n, 33) * 8 + jDiv(jMod(n, 33) + 3, 4);
  if (jMod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  leapG = jDiv(gy, 4) - jDiv((jDiv(gy, 100) + 1) * 3, 4) - 150;
  march = 20 + leapJ - leapG;
  if (!withoutLeap) {
    if (jump - n < 6) n = n - jump + jDiv(jump + 4, 33) * 33;
    leap = jMod(jMod(n + 1, 33) - 1, 4);
    if (leap === -1) leap = 4;
  }
  return { leap, gy, march };
}
function jG2d(gy, gm, gd) {
  let d = jDiv((gy + jDiv(gm - 8, 6) + 100100) * 1461, 4) + jDiv(153 * jMod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - jDiv(jDiv(gy + 100100 + jDiv(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}
function jD2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + jDiv(jDiv(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = jDiv(jMod(j, 1461), 4) * 5 + 308;
  const gd = jDiv(jMod(i, 153), 5) + 1;
  const gm = jMod(jDiv(i, 153), 12) + 1;
  const gy = jDiv(j, 1461) - 100100 + jDiv(8 - gm, 6);
  return { gy, gm, gd };
}
function j2d(jy, jm, jd) {
  const r = jalCal(jy, true);
  if (!r) return NaN;
  return jG2d(r.gy, 3, r.march) + (jm - 1) * 31 - jDiv(jm, 7) * (jm - 7) + jd - 1;
}
function d2j(jdn) {
  const gy = jD2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy, false);
  const jdn1f = jG2d(gy, 3, r.march);
  let jd, jm, k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) { jm = 1 + jDiv(k, 31); jd = jMod(k, 31) + 1; return { jy, jm, jd }; }
    k -= 186;
  } else {
    jy -= 1; k += 179;
    if (r.leap === 1) k += 1;
  }
  jm = 7 + jDiv(k, 30);
  jd = jMod(k, 30) + 1;
  return { jy, jm, jd };
}
const jPad = (n) => String(n).padStart(2, "0");
function isoToJalali(iso) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(iso || "").trim());
  if (!m) return null;
  const gy = Number(m[1]), gm = Number(m[2]), gd = Number(m[3]);
  if (!gy || gm < 1 || gm > 12 || gd < 1 || gd > 31) return null;
  return d2j(jG2d(gy, gm, gd));
}
/** Gregorian ISO ("YYYY-MM-DD...") -> ASCII Jalali "YYYY/MM/DD" (for date inputs) */
function jDate(iso) {
  const j = isoToJalali(iso);
  if (!j) return "";
  return `${j.jy}/${jPad(j.jm)}/${jPad(j.jd)}`;
}
function toLatinDigits(v) { return String(v ?? "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)); }
/** Jalali input ("1405/10/04" or "1405-10-4" or "14051004") -> Gregorian ISO "YYYY-MM-DD", or null if invalid */
function parseJalaliInput(value) {
  const raw = toLatinDigits(value).trim();
  if (!raw) return "";
  let m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/.exec(raw);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (!m) return null;
  const jy = Number(m[1]), jm = Number(m[2]), jd = Number(m[3]);
  if (jy < 1200 || jy > 1600 || jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  const r = jalCal(jy, false);
  if (!r) return null;
  const leap = r.leap === 0;
  const len = jm <= 6 ? 31 : jm <= 11 ? 30 : leap ? 30 : 29;
  if (jd > len) return null;
  const g = jD2g(j2d(jy, jm, jd));
  return `${g.gy}-${jPad(g.gm)}-${jPad(g.gd)}`;
}
/** jalaliMonthLabel("1405-10") -> "دی ۱۴۰۵" */
function jalaliMonthLabel(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ""));
  if (!m) return faDigits(ym || "");
  const mi = Number(m[2]);
  return `${J_MONTHS[mi - 1] || m[2]} ${faDigits(m[1])}`;
}
const faDate = (v) => { const j = isoToJalali(v); return j ? faDigits(`${j.jy}/${jPad(j.jm)}/${jPad(j.jd)}`) : "—"; };
const faDateTime = (v) => {
  const j = isoToJalali(v);
  if (!j) return "—";
  const t = /(\d{1,2}:\d{2})/.exec(String(v));
  return faDigits(`${j.jy}/${jPad(j.jm)}/${jPad(j.jd)}`) + (t ? ` ${faDigits(t[1])}` : "");
};
/** Gregorian ISO date of today in Tehran (used when talking to the API) */
const todayStr = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const todayJalali = () => jDate(todayStr());
/** Text input for Jalali dates; value is Gregorian ISO, shown as Jalali, converted back to ISO on submit */
function jInput(name, isoValue, attrs = "") {
  return `<input type="text" inputmode="numeric" autocomplete="off" data-jdate placeholder="مثلاً ${faDigits(todayJalali())}" name="${esc(name)}" value="${esc(jDate(isoValue))}" ${attrs}>`;
}
function applyJalaliDateFields(form, fd) {
  for (const inp of $$("[data-jdate]", form)) {
    const raw = String(inp.value || "").trim();
    if (!raw) { fd.set(inp.name, ""); continue; }
    const iso = parseJalaliInput(raw);
    if (!iso) {
      inp.focus(); inp.select();
      throw new Error(`تاریخ واردشده در «${inp.dataset.label || inp.name}» معتبر نیست. نمونه صحیح: ${todayJalali()} (مثلاً ${faDigits(todayJalali())})`);
    }
    fd.set(inp.name, iso);
  }
}
function formDataWithDates(form) {
  const fd = new FormData(form);
  applyJalaliDateFields(form, fd);
  return fd;
}

/* ------------------------------ money sign helpers ------------------------------ */
/** Signed money: negative (we owe) shows with a minus sign */
function signedMoney(v) { const n = num(v); return n < 0 ? `−${money(Math.abs(n))}` : money(n); }
/** Balance cell: minus/red when we owe the other side, green when they owe us */
function balanceHtml(v, tag = "b") {
  const n = num(v);
  const cls = n < 0 ? "balance-negative" : n > 0 ? "balance-positive" : "";
  return `<${tag} class="${cls}">${signedMoney(n)}</${tag}>`;
}

/* ------------------------------ Excel export helper ------------------------------ */
async function exportExcel(type, params = {}) {
  const qs = new URLSearchParams({ type });
  Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") qs.set(k, v); });
  try {
    const res = await fetch(`/api/export?${qs.toString()}`, { credentials: "same-origin" });
    if (!res.ok) {
      let msg = "خطا در تهیه خروجی اکسل";
      try { const d = await res.json(); msg = (d && d.error) || msg; } catch (_) { /* ignore */ }
      if (res.status === 401) { state.user = null; showLogin(); }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    let filename = `netkade-${type}.xlsx`;
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
    if (m) { try { filename = decodeURIComponent(m[1]); } catch (_) { filename = m[1]; } }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast("فایل اکسل آماده و دانلود شد.");
  } catch (e) { toast(e.message || "خطا در تهیه خروجی اکسل", "error"); }
}


const state = {
  user: null,
  openTasks: 0,
  page: "dashboard",
  customerFilters: { q: "", tag: "" },
  projectFilters: { archived: "active", q: "", tag: "" },
  projectView: null,
  projectDetail: null,
  projTab: "overview",
  taskFilters: { scope: "inbox", status: "" },
  ordersTab: "queue",
  contractorTab: "contractors",
  orderFilters: { q: "", typeId: "", status: "", unmapped: false, month: "", mapFrom: "", mapTo: "", finFrom: "", finTo: "", custQ: "", from: "", to: "", page: 1, perPage: 20 },
  financeTab: "proformas",
  paymentFilters: { direction: "", categoryId: "", accountId: "", from: "", to: "" },
  personsRoleFilter: "",
  reportRange: { from: "", to: "" },
  lookups: {}
};

const LABELS = {
  invoiceStatus: { draft: "پیش‌نویس", issued: "صادرشده", converted: "تبدیل‌شده", cancelled: "ابطال‌شده" },
  docType: { proforma: "پیش‌فاکتور", sales: "فاکتور فروش" },
  method: { cash: "نقد", card_to_card: "کارت به کارت", bank_deposit: "واریز به حساب", cheque: "چک", online: "پرداخت آنلاین" },
  taskStatus: { new: "جدید", waiting: "در انتظار", in_progress: "در حال انجام", returned: "برگشت برای اصلاح", done: "انجام‌شده", cancelled: "لغوشده" },
  taskStatusClass: { new: "info", waiting: "warn", in_progress: "info", returned: "bad", done: "good", cancelled: "" },
  priority: { low: "کم", normal: "عادی", high: "زیاد", urgent: "فوری" },
  priorityClass: { low: "", normal: "", high: "warn", urgent: "bad" },
  projectStatus: { planned: "برنامه‌ریزی‌شده", in_progress: "در حال انجام", completed: "تکمیل‌شده", cancelled: "لغوشده" },
  chequeStatus: { pending: "در انتظار وصول", cashed: "وصول‌شده", returned: "برگشتی" },
  chequeClass: { pending: "warn", cashed: "good", returned: "bad" },
  accountType: { cash: "صندوق نقدی", bank: "حساب بانکی", pos: "کارت‌خوان" },
  categoryDirection: { in: "دریافتی", out: "پرداختی", both: "دریافتی و پرداختی" },
  personType: { natural: "حقیقی", legal: "حقوقی" },
  movement: { in: "ورود", out: "خروج (فروش)", adjustment: "اصلاح موجودی" },
  role: { admin: "مدیر سیستم", manager: "مدیر", accountant: "حسابدار", operator: "اپراتور", viewer: "فقط مشاهده" },
  section: { customers: "مشتریان", projects: "پروژه‌ها", finance: "مالی", inventory: "انبار", tasks: "کارتابل", reports: "گزارش‌ها", users: "کاربران", persons: "اشخاص", tags: "برچسب‌ها", contractors: "پیمانکاران و تأمین‌کنندگان", assistant: "دستیار هوشمند" },
  taskEvent: { created: "ایجاد وظیفه", viewed: "مشاهده وظیفه", status_changed: "تغییر وضعیت", reviewed: "تأیید بازبین", reopened: "بازگشت برای اصلاح" },
  projectEvent: {
    created: "ایجاد پروژه", updated: "ویرایش پروژه", status_changed: "تغییر وضعیت", customer_added: "افزودن مشتری",
    customer_removed: "حذف مشتری", user_added: "افزودن عضو تیم", user_removed: "حذف عضو تیم", access_granted: "اعطای دسترسی",
    access_revoked: "سلب دسترسی", invoice_issued: "صدور فاکتور فروش", invoice_cancelled: "ابطال فاکتور", proforma_converted: "تبدیل پیش‌فاکتور",
    payment_recorded: "ثبت سند مالی", payment_voided: "ابطال سند مالی", cheque_status_changed: "تغییر وضعیت چک",
    task_created: "ایجاد وظیفه", task_status_changed: "تغییر وضعیت وظیفه", message: "پیام جدید", attachment_added: "افزودن پیوست",
    attachment_removed: "حذف پیوست", stock_in: "ورود کالا به انبار", stock_adjusted: "اصلاح موجودی"
  }
};

const PAGES = {};
const ACTIONS = {};
ACTIONS["export-excel"] = (el) => {
  const params = {};
  Object.entries(el.dataset).forEach(([k, v]) => { if (!["action", "type"].includes(k)) params[k] = v; });
  return exportExcel(el.dataset.type, params);
};
const PAGE_TITLES = {
  dashboard: "داشبورد", inbox: "کارتابل", orders: "سفارش‌های سایت", customers: "مشتریان", projects: "پروژه‌ها",
  finance: "امور مالی", inventory: "انبار و کالا", users: "کاربران و مجوزها", reports: "گزارش‌ها",
  contractors: "پیمانکاران و تأمین‌کنندگان", "contractor-portal": "پنل پیمانکار", assistant: "دستیار هوشمند"
};

/* ------------------------------- auth / api ------------------------------- */
function can(code) { return Boolean(state.user && (state.user.isAdmin || (state.user.permissions || []).includes(code))); }
function canAny(codes) { return Boolean(state.user && (state.user.isAdmin || codes.some((c) => (state.user.permissions || []).includes(c)))); }

const apiInflight = new Map();
async function api(method, url, body) {
  const opts = { method, headers: {}, credentials: "same-origin" };
  if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
  // De-duplicate identical concurrent GETs (two panels asking the same lookups/endpoint at once).
  const dedupeKey = (method === "GET" && body === undefined) ? url : null;
  if (dedupeKey && apiInflight.has(dedupeKey)) return apiInflight.get(dedupeKey);
  const run = (async () => {
    let res;
    try { res = await fetch(url, opts); } catch (_) { throw new Error("ارتباط با سرور برقرار نشد. اتصال اینترنت را بررسی کنید."); }
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (res.status === 401 && !url.includes("/api/auth/")) {
      state.user = null; showLogin(); throw new Error((data && data.error) || "نشست شما منقضی شده است؛ دوباره وارد شوید.");
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `خطای سرور (${res.status})`);
      err.status = res.status; throw err;
    }
    return data;
  })();
  if (dedupeKey) {
    apiInflight.set(dedupeKey, run);
    run.then(() => apiInflight.delete(dedupeKey), () => apiInflight.delete(dedupeKey));
  }
  return run;
}
const GET = (u) => api("GET", u);
const POST = (u, b) => api("POST", u, b === undefined ? {} : b);
const PUT = (u, b) => api("PUT", u, b);
const PATCH = (u, b) => api("PATCH", u, b);
const DEL = (u) => api("DELETE", u);

/* ------------------------------- toast / modal ------------------------------- */
let toastTimer = null;
function toast(message, type = "success") {
  const el = $("#toast");
  el.textContent = message;
  el.className = `toast ${type}`;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3500);
}

function openModal({ title, wide = false, html = "", onSubmit = null, submitText = "ذخیره", cancelText = "بستن", onMount = null }) {
  const dialog = $("#modal");
  dialog.classList.toggle("wide", Boolean(wide));
  $("#modalTitle").textContent = title;
  const footer = onSubmit
    ? `<div class="dialog-actions"><button type="button" class="btn ghost" data-modal-close>${esc(cancelText)}</button><button type="submit" class="btn primary" id="modalSubmit">${esc(submitText)}</button></div>`
    : `<div class="dialog-actions"><button type="button" class="btn ghost" data-modal-close>${esc(cancelText)}</button></div>`;
  $("#modalBody").innerHTML = `<form id="modalForm" novalidate>${html}${footer}</form>`;
  const form = $("#modalForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (onSubmit) {
      const btn = $("#modalSubmit");
      if (btn) btn.disabled = true;
      try {
        const fd = new FormData(form);
        applyJalaliDateFields(form, fd);
        await onSubmit(fd, form);
      }
      catch (err) { toast(err.message || "خطا در ذخیره اطلاعات", "error"); if (btn) btn.disabled = false; }
    }
  });
  $$("[data-modal-close]", form).forEach((b) => b.addEventListener("click", closeModal));
  if (onMount) onMount(form);
  if (!dialog.open) dialog.showModal();
  const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  if (!coarse) {
    const first = form.querySelector("input:not([type=hidden]),select,textarea");
    if (first) setTimeout(() => { try { first.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }, 30);
  }
}

function closeModal() { const d = $("#modal"); if (d.open) d.close(); }

/* ------------------------------- shared ui helpers ------------------------------- */
function opt(value, label, selected) { return `<option value="${esc(value)}" ${String(selected ?? "") === String(value) ? "selected" : ""}>${esc(label)}</option>`; }
function optionsFrom(list, valueKey, labelKey, selected, placeholder) {
  return `${placeholder ? opt("", placeholder, selected) : ""}${list.map((r) => opt(r[valueKey], r[labelKey], selected)).join("")}`;
}
function checkListHtml(name, items, selectedIds, labelKey = "title", valueKey = "id") {
  if (!items.length) return `<div class="muted">موردی موجود نیست.</div>`;
  const selected = (selectedIds || []).map(String);
  return `<div class="check-list">${items.map((it) => `<label><input type="checkbox" name="${esc(name)}" value="${esc(it[valueKey])}" ${selected.includes(String(it[valueKey])) ? "checked" : ""}> ${esc(it[labelKey] || it.full_name || it.name || "")}</label>`).join("")}</div>`;
}
function checkedValues(form, name) { return $$(`input[name="${name}"]:checked`, form).map((el) => Number(el.value)); }
function pill(text, cls = "") { return `<span class="pill ${cls}">${esc(text)}</span>`; }
function tagsHtml(tags) { return (tags || []).map((t) => pill(t.title)).join("") || `<span class="muted">—</span>`; }
function taskStatusPill(status) { return pill(LABELS.taskStatus[status] || status, LABELS.taskStatusClass[status] || ""); }
function invoiceStatusPill(status) { return pill(LABELS.invoiceStatus[status] || status, status === "issued" ? "good" : status === "cancelled" ? "bad" : status === "converted" ? "info" : "warn"); }
function projectStatusPill(p) {
  if (p.archived_at) return pill("بایگانی‌شده", "warn");
  return pill(LABELS.projectStatus[p.status] || p.status, p.status === "in_progress" ? "good" : p.status === "completed" ? "info" : "warn");
}
function errorPanel(err) { return `<div class="alert bad">${esc(err.message || "خطا در دریافت اطلاعات")}</div>`; }

async function lookup(name, force = false) {
  if (!force && state.lookups[name]) return state.lookups[name];
  const data = await GET(`/api/lookups/${name}`);
  state.lookups[name] = data;
  return data;
}
function clearLookups() { state.lookups = {}; }

function emptyRow(colspan, text = "موردی برای نمایش وجود ندارد.") { return `<tr><td colspan="${colspan}" class="empty">${esc(text)}</td></tr>`; }

/* Stat card (KPI) — shared by all dashboards so the same markup/style is used everywhere. */
function statCard(label, value, foot, icon = "◈", cls = "") {
  return `<div class="stat-card ${esc(cls)}"><div class="stat-top"><span>${esc(label)}</span><span class="stat-icon">${icon}</span></div>
    <div class="stat-value ${esc(cls)}">${value}</div><div class="stat-foot">${esc(foot || "")}</div></div>`;
}

/* Tab strip with real-data count badges and proper ARIA. */
function tabsHtml(items) {
  const buttons = items.map((it) => {
    const count = it.count === null || it.count === undefined ? "" : `<span class="count">${faDigits(it.count)}</span>`;
    return `<button type="button" role="tab" aria-selected="${it.active ? "true" : "false"}" class="tab${it.active ? " active" : ""}" ${it.attrs || ""}>${esc(it.label)}${count}</button>`;
  }).join("");
  return `<div class="tabs" role="tablist">${buttons}</div>`;
}

/* ------------------------------- tags modal ------------------------------- */
ACTIONS["manage-tags"] = async (el) => {
  const scope = el.dataset.scope;
  await openTagsModal(scope);
};
async function openTagsModal(scope) {
  let tags = [];
  try { tags = await GET(`/api/tags?scope=${scope}`); } catch (e) { toast(e.message, "error"); return; }
  const scopeTitle = scope === "customer" ? "مشتریان" : "پروژه‌ها";
  const html = `
    <div class="alert info">برچسب‌ها برای دسته‌بندی و اعطای دسترسی گروهی به ${scopeTitle} استفاده می‌شوند.</div>
    <div class="toolbar"><input type="text" id="newTagTitle" placeholder="عنوان برچسب جدید" style="flex:1"><button type="button" class="btn primary" id="addTagBtn">افزودن برچسب</button></div>
    <div id="tagList">${tags.length ? tags.map((t) => `
      <div class="list-line"><span>${esc(t.title)} ${pill(t.scope === "customer" ? `${faDigits(t.customer_count)} مشتری` : `${faDigits(t.project_count)} پروژه`)}</span>
      <span><button type="button" class="btn sm ghost" data-rename-tag="${t.id}">تغییر نام</button> <button type="button" class="btn sm danger" data-del-tag="${t.id}">حذف</button></span></div>`).join("") : `<div class="muted">هنوز برچسبی ثبت نشده است.</div>`}</div>`;
  openModal({ title: `مدیریت برچسب‌های ${scopeTitle}`, html, onMount(form) {
    const add = async () => {
      const title = $("#newTagTitle", form).value.trim();
      if (!title) return toast("عنوان برچسب را وارد کنید.", "error");
      try { await POST("/api/tags", { scope, title }); toast("برچسب ثبت شد."); await openTagsModal(scope); if (PAGES[state.page]) renderPage(); }
      catch (e) { toast(e.message, "error"); }
    };
    $("#addTagBtn", form).addEventListener("click", add);
    $("#newTagTitle", form).addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    $$("[data-rename-tag]", form).forEach((b) => b.addEventListener("click", async () => {
      const t = tags.find((x) => x.id === Number(b.dataset.renameTag));
      const title = prompt("عنوان جدید برچسب:", t ? t.title : "");
      if (!title || !title.trim()) return;
      try { await PUT(`/api/tags/${b.dataset.renameTag}`, { title: title.trim() }); toast("برچسب ویرایش شد."); await openTagsModal(scope); }
      catch (e) { toast(e.message, "error"); }
    }));
    $$("[data-del-tag]", form).forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("این برچسب حذف شود؟ اتصال آن از مشتریان/پروژه‌ها برداشته می‌شود.")) return;
      try { await DEL(`/api/tags/${b.dataset.delTag}`); toast("برچسب حذف شد."); await openTagsModal(scope); if (PAGES[state.page]) renderPage(); }
      catch (e) { toast(e.message, "error"); }
    }));
  } });
}

/* ------------------------------- shell / navigation ------------------------------- */
function applyNavPermissions() {
  $$("#mainNav .nav-item").forEach((btn) => {
    const perms = btn.dataset.perm ? btn.dataset.perm.split(",") : null;
    btn.classList.toggle("hidden", Boolean(perms && !canAny(perms)));
  });
  $$("#mainNav .nav-group").forEach((group) => {
    const visible = $$(".nav-item:not(.hidden)", group).length;
    group.classList.toggle("hidden", visible === 0);
  });
}
function toggleSidebar(open) {
  const bar = $("#sidebar"); const bd = $("#sidebarBackdrop");
  if (bar) bar.classList.toggle("open", open);
  if (bd) bd.classList.toggle("show", open);
}
function setActiveNav() {
  $$("#mainNav .nav-item").forEach((b) => b.classList.toggle("active", b.dataset.page === state.page));
}
function navigate(page, params = {}) {
  if (!PAGES[page]) page = "dashboard";
  state.page = page;
  if (params.projectId !== undefined) state.projectView = params.projectId;
  toggleSidebar(false);
  $("#pageTitle").textContent = PAGE_TITLES[page] || "";
  setActiveNav();
  renderPage();
  window.scrollTo({ top: 0 });
}
let renderToken = 0;
async function renderPage() {
  const token = ++renderToken;
  const content = $("#pageContent");
  content.innerHTML = `<div class="panel"><div class="muted">در حال بارگذاری...</div></div>`;
  try {
    const html = await PAGES[state.page]();
    if (token !== renderToken) return; // a newer render superseded this one
    if (typeof html === "string") content.innerHTML = html;
  } catch (err) {
    if (token !== renderToken) return;
    content.innerHTML = `<div class="panel">${errorPanel(err)} <button class="btn ghost" data-action="refresh-page">تلاش دوباره</button></div>`;
  }
}
ACTIONS["refresh-page"] = () => renderPage();

function showLogin() {
  closeModal();
  $("#appView").classList.add("hidden");
  $("#loginView").classList.remove("hidden");
  $("#loginError").textContent = "";
  const u = $("#loginForm input[name=username]"); if (u) u.focus();
}
function showApp() {
  $("#loginView").classList.add("hidden");
  $("#appView").classList.remove("hidden");
  const u = state.user;
  $("#userName").textContent = u.fullName || u.username;
  $("#userAvatar").textContent = (u.fullName || u.username || "?").trim()[0] || "?";
  $("#userRole").textContent = LABELS.role[u.role] || u.role;
  applyNavPermissions();
  updateBell(state.openTasks);
  const dateEl = $("#topDate");
  if (dateEl) dateEl.textContent = `امروز ${faDate(todayStr())}`;
  if (!PAGES[state.page]) state.page = "dashboard";
  if (state.page === "dashboard") { setActiveNav(); $("#pageTitle").textContent = PAGE_TITLES.dashboard; }
  renderPage();
}
function updateBell(count) {
  state.openTasks = num(count);
  const el = $("#bellCount");
  if (state.openTasks > 0) { el.textContent = faDigits(state.openTasks); el.classList.remove("hidden"); }
  else el.classList.add("hidden");
}
async function refreshBell() {
  if (!state.user) return;
  try {
    const c = await GET("/api/tasks/counts");
    updateBell(c.openAssigned);
  } catch (_) { /* ignore */ }
}

function bindShell() {
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.loginLoading) return;
    const fd = new FormData(e.target);
    const btn = $("#loginForm button[type=submit]");
    state.loginLoading = true; btn.disabled = true; $("#loginError").textContent = "";
    try {
      const data = await POST("/api/auth/login", { username: fd.get("username"), password: fd.get("password") });
      state.user = data.user; state.openTasks = data.openTasks || 0;
      e.target.reset();
      showApp();
    } catch (err) { $("#loginError").textContent = err.message || "ورود ناموفق بود."; }
    finally { state.loginLoading = false; btn.disabled = false; }
  });
  $("#logoutBtn").addEventListener("click", async () => {
    try { await POST("/api/auth/logout"); } catch (_) { /* ignore */ }
    state.user = null; state.projectView = null; state.projectDetail = null; clearLookups();
    state.page = "dashboard"; state.financeTab = "proformas"; state.taskFilters = { scope: "inbox", status: "" };
    state.ordersTab = "queue"; state.orderFilters = { q: "", typeId: "", status: "", unmapped: false, month: "", mapFrom: "", mapTo: "", finFrom: "", finTo: "", custQ: "", from: "", to: "", page: 1, perPage: 20 };
    showLogin();
  });
  $("#menuBtn").addEventListener("click", () => toggleSidebar(!$("#sidebar").classList.contains("open")));
  const backdrop = $("#sidebarBackdrop");
  if (backdrop) backdrop.addEventListener("click", () => toggleSidebar(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") toggleSidebar(false); });
  $$("#mainNav .nav-item").forEach((btn) => btn.addEventListener("click", () => {
    if (btn.classList.contains("hidden")) return;
    if (btn.dataset.page === "projects") { state.projectView = null; state.projectDetail = null; }
    navigate(btn.dataset.page);
  }));
  $("#bellBtn").addEventListener("click", () => navigate("inbox"));
  $("#modalClose").addEventListener("click", closeModal);
  $("#modal").addEventListener("click", (e) => { if (e.target === $("#modal")) closeModal(); });
  $("#pageContent").addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el || !$("#pageContent").contains(el)) return;
    const fn = ACTIONS[el.dataset.action];
    if (fn) { e.preventDefault(); Promise.resolve(fn(el)).catch((err) => toast(err.message || "خطا", "error")); }
  });
  $("#pageContent").addEventListener("change", (e) => {
    const el = e.target.closest("[data-change]");
    if (!el) return;
    const fn = ACTIONS[el.dataset.change];
    if (fn) { Promise.resolve(fn(el)).catch((err) => toast(err.message || "خطا", "error")); }
  });
  // Live formatting of Jalali date inputs (Latin digits, YYYY/MM/DD) everywhere (pages + modal)
  document.addEventListener("input", (e) => {
    const el = e.target && e.target.closest ? e.target.closest("[data-jdate]") : null;
    if (!el) return;
    let digits = toLatinDigits(el.value).replace(/[^\d]/g, "").slice(0, 8);
    if (digits.length > 6) el.value = `${digits.slice(0, 4)}/${digits.slice(4, 6)}/${digits.slice(6)}`;
    else if (digits.length > 4) el.value = `${digits.slice(0, 4)}/${digits.slice(4)}`;
    else el.value = digits;
  });
}

async function boot() {
  bindShell();
  try {
    const data = await GET("/api/auth/me");
    if (data && data.user) { state.user = data.user; state.openTasks = data.openTasks || 0; showApp(); }
    else showLogin();
  } catch (err) {
    showLogin();
  }
}
window.addEventListener("load", boot);
