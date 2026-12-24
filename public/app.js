/* Netkade Business Suite - frontend core (helpers, auth, router, modal) */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const faDigits = (v) => String(v ?? "").replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const num = (v) => Number(v || 0);
const fmt = (v) => faDigits(num(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const money = (v) => `${fmt(v)} تومان`;
const faDate = (v) => (v ? faDigits(String(v).slice(0, 10)) : "—");
const faDateTime = (v) => (v ? faDigits(String(v).slice(0, 16)) : "—");
const todayStr = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const initial = (name) => esc((String(name || "?").trim()[0] || "?"));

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
  financeTab: "proformas",
  paymentDirFilter: "",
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
  personType: { natural: "حقیقی", legal: "حقوقی" },
  movement: { in: "ورود", out: "خروج (فروش)", adjustment: "اصلاح موجودی" },
  role: { admin: "مدیر سیستم", manager: "مدیر", accountant: "حسابدار", operator: "اپراتور", viewer: "فقط مشاهده" },
  section: { customers: "مشتریان", projects: "پروژه‌ها", finance: "مالی", inventory: "انبار", tasks: "کارتابل", reports: "گزارش‌ها", users: "کاربران", persons: "اشخاص", tags: "برچسب‌ها" },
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
const PAGE_TITLES = {
  dashboard: "داشبورد", inbox: "کارتابل", customers: "مشتریان", projects: "پروژه‌ها",
  finance: "امور مالی", inventory: "انبار و کالا", users: "کاربران و مجوزها", reports: "گزارش‌ها"
};

/* ------------------------------- auth / api ------------------------------- */
function can(code) { return Boolean(state.user && (state.user.isAdmin || (state.user.permissions || []).includes(code))); }
function canAny(codes) { return Boolean(state.user && (state.user.isAdmin || codes.some((c) => (state.user.permissions || []).includes(c)))); }

async function api(method, url, body) {
  const opts = { method, headers: {}, credentials: "same-origin" };
  if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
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
      try { await onSubmit(new FormData(form), form); }
      catch (err) { toast(err.message || "خطا در ذخیره اطلاعات", "error"); if (btn) btn.disabled = false; }
    }
  });
  $$("[data-modal-close]", form).forEach((b) => b.addEventListener("click", closeModal));
  if (onMount) onMount(form);
  if (!dialog.open) dialog.showModal();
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
}
function setActiveNav() {
  $$("#mainNav .nav-item").forEach((b) => b.classList.toggle("active", b.dataset.page === state.page));
}
function navigate(page, params = {}) {
  if (!PAGES[page]) page = "dashboard";
  state.page = page;
  if (params.projectId !== undefined) state.projectView = params.projectId;
  $("#sidebar").classList.remove("open");
  $("#pageTitle").textContent = PAGE_TITLES[page] || "";
  setActiveNav();
  renderPage();
  window.scrollTo({ top: 0 });
}
async function renderPage() {
  const content = $("#pageContent");
  content.innerHTML = `<div class="panel"><div class="muted">در حال بارگذاری...</div></div>`;
  try {
    const html = await PAGES[state.page]();
    if (typeof html === "string") content.innerHTML = html;
  } catch (err) {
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
    showLogin();
  });
  $("#menuBtn").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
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
