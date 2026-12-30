/* Orders module: site purchases queue, experts workflow, unpaid follow-up, refunds, commissions */
"use strict";

const ORDER_STATUS = {
  unpaid_followup: "پرداخت‌نشده (پیگیری)",
  new: "جدید (در صف)",
  claimed: "برداشته‌شده",
  in_progress: "در حال انجام",
  done: "انجام‌شده",
  problem: "مشکل‌دار",
  refund_requested: "در انتظار استرداد",
  refunded: "مسترد‌شده",
  cancelled: "لغوشده"
};
const ORDER_STATUS_CLASS = {
  unpaid_followup: "warn", new: "info", claimed: "info", in_progress: "info", done: "good",
  problem: "bad", refund_requested: "warn", refunded: "", cancelled: ""
};
const ORDER_PAYMENT = { unpaid: "پرداخت‌نشده", paid: "پرداخت‌شده", refunded: "مسترد‌شده" };
const ORDER_PAYMENT_CLASS = { unpaid: "warn", paid: "good", refunded: "bad" };
const ORDER_FOLLOWUP = { pending: "در انتظار پیگیری", contacted: "پیگیری شده", closed: "بسته‌شده" };
const ORDER_FOLLOWUP_CLASS = { pending: "warn", contacted: "info", closed: "" };
const ORDER_FOLLOWUP_RESULTS = [
  ["answered", "پاسخ داد"],
  ["no_answer", "پاسخ نداد"],
  ["will_pay", "قرار شد پرداخت کند"],
  ["not_interested", "علاقه‌مند نیست (بستن پیگیری)"],
  ["invalid", "شماره / اطلاعات نامعتبر (بستن پیگیری)"],
  ["cancelled", "انصراف مشتری (بستن پیگیری)"]
];
const ORDER_EVENTS = {
  created: "ثبت سفارش", type_assigned: "تعیین نوع سفارش", payment_received: "دریافت پرداخت",
  claimed: "برداشتن سفارش", started: "شروع کار", completed: "انجام شد", problem: "ثبت مشکل",
  resumed: "ادامه کار", refund_requested: "درخواست استرداد", refund_rejected: "رد درخواست استرداد",
  refunded: "استرداد وجه", followup: "پیگیری پرداخت‌نشده", followup_closed: "بستن پیگیری",
  unpaid_reminder_queued: "یادآوری خودکار پرداخت", reassigned: "تخصیص مجدد"
};
const ORDER_NOTIFY_EVENT = {
  paid: "تأیید پرداخت", done: "انجام شد", problem: "مشکل‌دار", refund: "استرداد وجه",
  unpaid_reminder: "یادآوری پرداخت‌نشده", followup_sms: "پیگیری پرداخت‌نشده"
};
const ORDER_NOTIFY_STATUS = { queued: "در صف ارسال", sending: "در حال ارسال", sent: "ارسال‌شده", failed: "ناموفق", skipped: "ارسال‌نشده" };
const ORDER_NOTIFY_CLASS = { queued: "warn", sending: "info", sent: "good", failed: "bad", skipped: "" };
const ORDER_ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M20 6 9 17l-5-5"/></svg>',
  percent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M19 5 5 19"/><circle cx="7.5" cy="7.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z"/></svg>'
};

const ORDER_TABS_META = [
  ["queue", "صف کارشناسان"],
  ["mine", "سفارش‌های من"],
  ["unpaid", "پیگیری پرداخت‌نشده"],
  ["problems", "مشکل‌دارها"],
  ["map", "نقشه درخواست‌ها"],
  ["finance", "استرداد وجه"],
  ["sitefinance", "مالی سایت"],
  ["customers", "مشتریان سایت"],
  ["dashboard", "داشبورد عملکرد"],
  ["all", "همه سفارش‌ها"],
  ["settings", "تنظیمات و اتصال سایت"]
];
const ORDER_PAYMENT_METHODS = [
  ["cash", "نقد"], ["card_to_card", "کارت به کارت"], ["bank_deposit", "واریز به حساب"], ["online", "پرداخت آنلاین"]
];
const ORDER_FIELD_MAP_FIELDS = [
  ["name", "نام و نام خانوادگی"], ["name_alt", "نام جایگزین (اختیاری)"], ["phone", "شماره موبایل"],
  ["phone_alt", "موبایل جایگزین (اختیاری)"], ["national_id", "کد ملی"],
  ["address", "آدرس"], ["province", "استان"], ["province_alt", "استان جایگزین (اختیاری)"],
  ["customer_label", "فیلد نام نمایشی مشتری (ستون «مشتری»)"],
  ["latitude", "عرض جغرافیایی (Lat)"], ["longitude", "طول جغرافیایی (Lng)"], ["email", "ایمیل"]
];
const ORDER_ICON_OPTIONS = [
  ["☎️", "تلفن ثابت"], ["📱", "موبایل"], ["📶", "اینترنت ADSL/VDSL"], ["🛰️", "فیبر نوری"],
  ["🌐", "اینترنت / دیتا"], ["⭐", "خط رند / ویژه"], ["🧭", "امکان‌سنجی"], ["📍", "عمومی"],
  ["🏢", "سازمانی"], ["🔌", "تجهیزات"], ["🗺️", "موقعیت"], ["⚡", "فوری"], ["🏠", "خانگی"], ["📡", "مخابراتی"]
];
const ORDER_TEMPLATE_META = [
  ["paid", "پیامک ثبت سفارش پرداخت‌شده (اختیاری؛ فقط اگر برای نوع سفارش فعال باشد)"],
  ["done", "پیامک «انجام شد»"],
  ["problem", "پیامک «مشکل‌دار شد»"],
  ["refund", "پیامک تأیید استرداد وجه"],
  ["unpaid_reminder", "پیامک یادآوری خودکار پرداخت‌نشده"],
  ["followup_sms", "پیامک پیگیری دستی پرداخت‌نشده"]
];
const ORDER_SMS_EVENT_META = [
  ["paid", "پیامک تأیید پرداخت (در کنار گزینهٔ هر نوع سفارش)"],
  ["done", "پیامک «انجام شد»"],
  ["problem", "پیامک «مشکل‌دار شد»"],
  ["refund", "پیامک تأیید استرداد وجه"],
  ["unpaid_reminder", "پیامک یادآوری خودکار پرداخت‌نشده"],
  ["followup_sms", "پیامک پیگیری دستی پرداخت‌نشده"]
];

let ordersAdminCache = null;
let ordersAutoTimer = null;

/* --- attachment helpers (client-side compression to keep every file <= 2MB) --- */
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(new Error("خواندن فایل ناموفق بود."));
    r.readAsDataURL(file);
  });
}
async function compressImageFile(file) {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("تصویر نامعتبر است."));
    im.src = dataUrl;
  });
  const maxDim = 1600;
  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const scale = Math.min(maxDim / width, maxDim / height);
    width = Math.round(width * scale); height = Math.round(height * scale);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  canvas.getContext("2d").drawImage(img, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.82);
}
function stripDataUrl(dataUrl) {
  const i = dataUrl.indexOf(",");
  return i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
}
async function prepareAttachments(fileList, max = 3) {
  const files = Array.from(fileList || []).slice(0, max);
  const out = [];
  for (const f of files) {
    const mime = String(f.type || "").toLowerCase();
    const isImage = /^image\/(jpeg|png|webp)$/.test(mime) || /\.(jpe?g|png|webp)$/i.test(f.name);
    const isPdf = mime === "application/pdf" || /\.pdf$/i.test(f.name);
    if (!isImage && !isPdf) throw new Error(`فقط فایل تصویری (JPG/PNG/WEBP) یا PDF مجاز است: ${f.name}`);
    if (isPdf) {
      if (f.size > 2 * 1024 * 1024) throw new Error(`حجم PDF «${f.name}» بیش از ۲ مگابایت است.`);
      const d = await readFileAsDataUrl(f);
      out.push({ name: f.name, mime: "application/pdf", data: stripDataUrl(d) });
      continue;
    }
    let dataUrl = f.size > 1.6 * 1024 * 1024 ? await compressImageFile(f) : await readFileAsDataUrl(f);
    if (dataUrl.length * 0.75 > 2 * 1024 * 1024) {
      dataUrl = await compressImageFile(f);
      if (dataUrl.length * 0.75 > 2 * 1024 * 1024) throw new Error(`حجم تصویر «${f.name}» بیش از ۲ مگابایت است.`);
    }
    const fm = dataUrl.startsWith("data:image/png") ? "image/png" : dataUrl.startsWith("data:image/webp") ? "image/webp" : "image/jpeg";
    out.push({ name: f.name, mime: fm, data: stripDataUrl(dataUrl) });
  }
  return out;
}
function attachmentsPanelHtml(title, hint) {
  return `<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
    <div class="panel-head"><h4>${esc(title)}</h4><span>${esc(hint)}</span></div>
    <label class="field">پیوست فایل (حداکثر ۳ فایل، هرکدام تا ۲ مگابایت — تصویر یا PDF)
      <input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>
  </div>`;
}

function orderTabAllowed(tab) {
  if (!state.user) return false;
  if (tab === "finance") return canAny(["orders.finance", "orders.admin"]);
  if (tab === "sitefinance" || tab === "customers") return canAny(["orders.finance", "orders.admin"]);
  if (tab === "all" || tab === "settings") return can("orders.admin");
  return canAny(["orders.view", "orders.manage", "orders.finance", "orders.admin"]);
}
function orderStatusPill(status) { return pill(ORDER_STATUS[status] || status, ORDER_STATUS_CLASS[status] || ""); }
function orderPaymentPill(status) { return pill(ORDER_PAYMENT[status] || status, ORDER_PAYMENT_CLASS[status] || ""); }
function orderFollowupPill(status) { return pill(ORDER_FOLLOWUP[status] || status, ORDER_FOLLOWUP_CLASS[status] || ""); }
function orderTypeCell(r) {
  return r.order_type_title ? esc(r.order_type_title) : pill("بدون نوع", "warn");
}
function orderSlaCell(r) {
  if (!r.sla_due_at) return "—";
  return `${faDateTime(r.sla_due_at)}${r.sla_overdue ? ` ${pill("خارج از مهلت", "bad")}` : ""}`;
}
function orderCustomerCell(r) {
  const main = r.customer_label || r.customer_name || "—";
  const sub = [];
  if (r.customer_label && r.customer_name && r.customer_label !== r.customer_name) sub.push(esc(r.customer_name));
  if (r.customer_phone) sub.push(`<span dir="ltr">${esc(r.customer_phone)}</span>`);
  if (r.province) sub.push(esc(r.province));
  return `<b>${esc(main)}</b>${sub.length ? `<br><small class="muted">${sub.join(" • ")}</small>` : ""}`;
}
function orderProvinceCell(r) {
  return r.province ? esc(r.province) : "—";
}

/* ------------------------------ page ------------------------------ */

PAGES.orders = async () => {
  clearTimeout(ordersAutoTimer);
  await loadMapTiles();
  const allowed = ORDER_TABS_META.filter(([k]) => orderTabAllowed(k));
  let tab = state.ordersTab || "queue";
  if (!orderTabAllowed(tab)) tab = allowed.length ? allowed[0][0] : "queue";
  state.ordersTab = tab;

  let summary = null;
  try { summary = await GET("/api/orders/summary"); } catch (_) { summary = null; }

  const heading = `<div class="page-heading">
    <div><h3>سفارش‌های سایت</h3><p>همه خریدهای موفق سایت در صف کارشناسان؛ برداشتن، انجام، پیگیری پرداخت‌نشده‌ها، استرداد وجه و پورسانت ماهانه</p></div>
    <div class="head-actions"><button type="button" class="btn ghost" data-action="orders-refresh">به‌روزرسانی</button></div>
  </div>`;

  let html = heading + orderTabsHtml(tab, summary);

  if (tab === "dashboard") {
    html += await ordersDashboardHtml();
    return html;
  }
  if (tab === "map") {
    html += ordersMapHtml(summary);
    return html;
  }
  if (tab === "settings") {
    html += await ordersSettingsHtml();
    return html;
  }
  if (tab === "customers") {
    html += await ordersSiteCustomersHtml();
    return html;
  }
  if (tab === "sitefinance") {
    html += await ordersSiteFinanceHtml();
    return html;
  }
  html += ordersListHtml(tab, summary);
  return html;
};

function orderTabsHtml(tab, summary) {
  const counts = {
    queue: summary ? numberOrNull(summary.queue) : null,
    mine: summary ? numberOrNull(summary.mine) : null,
    unpaid: summary ? numberOrNull(summary.unpaidOpen) : null,
    problems: summary ? numberOrNull(summary.problems) : null,
    finance: summary ? numberOrNull(summary.financePending) : null
  };
  const items = ORDER_TABS_META.filter(([k]) => orderTabAllowed(k)).map(([key, label]) => {
    let count = counts[key];
    if (key === "finance" && !count) count = null;
    return { label, count, active: tab === key, attrs: `data-action="orders-tab" data-tab="${key}"` };
  });
  return tabsHtml(items);
}
function numberOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function listParams(scope) {
  const f = state.orderFilters;
  const params = new URLSearchParams({ scope });
  if (f.typeId) params.set("typeId", f.typeId);
  if (f.status) params.set("status", f.status);
  if (f.q) params.set("q", f.q);
  if (f.from) params.set("from", f.from);
  if (f.to) params.set("to", f.to);
  params.set("page", String(f.page || 1));
  params.set("perPage", String(f.perPage || 20));
  return params;
}

function ordersListHtml(tab, summary) {
  const f = state.orderFilters;
  const unmappedMode = tab === "all" && Boolean(f.unmapped);
  const scope = unmappedMode ? "unmapped" : tab;
  const params = listParams(scope);
  const types = (summary && Array.isArray(summary.types)) ? summary.types : [];

  const toolbar = `<form class="toolbar" id="orderFilterForm" style="flex-wrap:wrap;align-items:flex-end;gap:10px">
    <input type="text" name="q" placeholder="جستجو: نام، موبایل، کد پیگیری، تراکنش، شماره سفارش" value="${esc(f.q || "")}" style="flex:1;min-width:220px">
    <select name="typeId">${optionsFrom(types, "id", "title", f.typeId, "همه انواع")}</select>
    <select name="status">${opt("", "همه وضعیت‌ها", f.status)}${Object.entries(ORDER_STATUS).map(([k, v]) => opt(k, v, f.status)).join("")}</select>
    <label class="field">از تاریخ (اختیاری)${mapDateInput("orderFrom", f.from)}</label>
    <label class="field">تا تاریخ (اختیاری)${mapDateInput("orderTo", f.to)}</label>
    <button type="submit" class="btn primary">فیلتر</button>
    <button type="button" class="btn ghost" data-action="orders-clear-filters">پاک کردن فیلترها</button>
  </form>`;

  const notes = [];
  if (summary && summary.unmapped > 0 && can("orders.admin") && ["all", "queue"].includes(tab)) {
    notes.push(`<div class="alert warn">${faDigits(summary.unmapped)} سفارش بدون نوع سفارش ثبت شده است. برای دیده‌شدن در صف کارشناسان، نوع فرم مربوطه را در تب «تنظیمات و اتصال سایت» تعیین کنید.
      <button type="button" class="btn sm ghost" data-action="orders-show-unmapped">نمایش سفارش‌های بدون نوع</button></div>`);
  }
  if (tab === "queue" && !can("orders.admin") && types.length === 0) {
    notes.push(`<div class="alert info">هنوز نوع سفارشی برای شما تعیین نشده است؛ برای دیدن صف سفارش‌ها با مدیر سفارش‌ها هماهنگ کنید.</div>`);
  }
  if (tab === "queue" && canAny(["orders.manage", "orders.admin"]) && types.length > 0) {
    notes.push(`<div class="alert info">سفارش‌های پرداخت‌شدهٔ قابل برداشتن برای حوزهٔ شما. پس از بررسی، دکمهٔ «من برمیدارم» را بزنید تا سفارش به «سفارش‌های من» منتقل شود.</div>`);
  }

  setTimeout(() => {
    const form = $("#orderFilterForm");
    if (form) form.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      state.orderFilters.q = String(fd.get("q") || "").trim();
      state.orderFilters.typeId = String(fd.get("typeId") || "");
      state.orderFilters.status = String(fd.get("status") || "");
      state.orderFilters.from = parseJalaliInput($("#orderFrom") ? $("#orderFrom").value : "") || "";
      state.orderFilters.to = parseJalaliInput($("#orderTo") ? $("#orderTo").value : "") || "";
      state.orderFilters.page = 1;
      renderPage();
    });
  }, 0);

  scheduleOrdersAutoRefresh(tab);
  return `${notes.join("")}${toolbar}<div id="ordersListWrap"><div class="panel"><div class="muted">در حال دریافت سفارش‌ها...</div></div></div>${ordersListLoader(scope, params, tab, unmappedMode, summary)}`;
}

function ordersListLoader(scope, params, tab, unmappedMode, summary) {
  // Fetch list asynchronously after the page shell is rendered so the tabs appear immediately.
  setTimeout(async () => {
    const wrap = $("#ordersListWrap");
    if (!wrap) return;
    try {
      const data = await GET(`/api/orders?${params.toString()}`);
      if (!$("#ordersListWrap")) return;
      wrap.innerHTML = ordersTableHtml(tab, data, summary);
    } catch (e) {
      wrap.innerHTML = `<div class="panel"><div class="alert bad">${esc(e.message || "خطا در دریافت سفارش‌ها")}</div></div>`;
    }
  }, 0);
  return "";
}

function scheduleOrdersAutoRefresh(tab) {
  clearTimeout(ordersAutoTimer);
  if (!["queue", "unpaid", "problems"].includes(tab)) return;
  ordersAutoTimer = setTimeout(() => {
    if (state.page !== "orders" || state.ordersTab !== tab) return;
    const dialog = $("#modal");
    if (dialog && dialog.open) { scheduleOrdersAutoRefresh(tab); return; }
    const active = document.activeElement;
    if (active && ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName)) { scheduleOrdersAutoRefresh(tab); return; }
    renderPage().catch(() => {});
  }, 60000);
}

function ordersPagerHtml(data) {  const page = Number(data.page || 1);
  const pageCount = Number(data.pageCount || 1);
  const total = Number(data.total || 0);
  const perPage = Number(data.perPage || 20);
  const perPageSel = `<select data-change="orders-perpage">${[20, 50, 100].map((n) => opt(n, `${faDigits(n)} در صفحه`, perPage)).join("")}</select>`;
  const btn = (target, label, disabled) => `<button type="button" class="btn sm ghost" data-action="orders-page" data-page="${target}" ${disabled ? "disabled" : ""}>${label}</button>`;
  const nums = [];
  const start = Math.max(1, page - 2);
  const end = Math.min(pageCount, start + 4);
  for (let i = start; i <= end; i += 1) nums.push(i === page ? `<span class="pill info">${faDigits(i)}</span>` : btn(i, faDigits(i), false));
  return `<div class="toolbar" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px">
    <span class="muted">مجموع ${faDigits(total)} مورد — صفحه ${faDigits(page)} از ${faDigits(pageCount)}</span>
    <span style="display:flex;gap:6px;align-items:center">
      ${btn(1, "« اول", page <= 1)}${btn(page - 1, "‹ قبلی", page <= 1)}
      ${nums.join("")}
      ${btn(page + 1, "بعدی ›", page >= pageCount)}${btn(pageCount, "آخر »", page >= pageCount)}
    </span>
    <span class="muted">${perPageSel}</span>
  </div>`;
}

function ordersTableHtml(tab, payload, summary) {
  const rows = Array.isArray(payload) ? payload : (payload.rows || []);
  const pager = Array.isArray(payload) ? "" : ordersPagerHtml(payload);
  const canClaim = canAny(["orders.manage", "orders.admin"]);
  let head = "";
  let cellFn = null;
  let emptyText = "موردی در این بخش وجود ندارد.";
  const textCell = (r) => `<td>${esc(r)}</td>`;
  const idCell = (r) => `<td><b>#${faDigits(r.id)}</b></td>`;
  const typeTd = (r) => `<td>${orderTypeCell(r)}</td>`;
  const custTd = (r) => `<td class="wrap">${orderCustomerCell(r)}</td>`;
  const provTd = (r) => `<td>${orderProvinceCell(r)}</td>`;
  const amountTd = (r) => `<td>${money(r.amount)}</td>`;
  const viewBtn = (r, label = "مشاهده") => `<button type="button" class="btn sm ghost" data-action="open-order" data-id="${r.id}">${esc(label)}</button>`;
  const claimBtn = (r) => (canClaim && r.order_type_id && r.payment_status === "paid" && r.status === "new"
    ? `<button type="button" class="btn sm primary" data-action="order-claim" data-id="${r.id}">من برمیدارم</button> ` : "");

  if (tab === "queue") {
    head = `<tr><th>کد</th><th>نوع سفارش</th><th>مشتری</th><th>استان</th><th>مبلغ</th><th>زمان ثبت</th><th>مهلت انجام</th><th>عملیات</th></tr>`;
    emptyText = "سفارش جدیدی در صف شما نیست.";
    cellFn = (r) => `${idCell(r)}${typeTd(r)}${custTd(r)}${provTd(r)}${amountTd(r)}<td>${faDateTime(r.source_created_at || r.created_at)}</td><td>${orderSlaCell(r)}</td><td>${claimBtn(r)}${viewBtn(r)}</td>`;
  } else if (tab === "mine") {
    head = `<tr><th>کد</th><th>نوع سفارش</th><th>مشتری</th><th>استان</th><th>مبلغ</th><th>وضعیت</th><th>زمان ثبت</th><th>عملیات</th></tr>`;
    emptyText = "هنوز سفارشی برنداشته‌اید. از تب «صف کارشناسان» سفارش بردارید.";
    cellFn = (r) => `${idCell(r)}${typeTd(r)}${custTd(r)}${provTd(r)}${amountTd(r)}<td>${orderStatusPill(r.status)}</td><td>${faDateTime(r.source_created_at || r.created_at)}</td><td>${viewBtn(r, "جزئیات و اقدام")}</td>`;
  } else if (tab === "unpaid") {
    head = `<tr><th>کد</th><th>نوع سفارش</th><th>مشتری</th><th>مبلغ</th><th>زمان ثبت</th><th>وضعیت پیگیری</th><th>تعداد پیگیری</th><th>یادآوری خودکار</th><th>عملیات</th></tr>`;
    emptyText = "سفارش پرداخت‌نشدهٔ بازی برای پیگیری وجود ندارد.";
    cellFn = (r) => `${idCell(r)}${typeTd(r)}${custTd(r)}${amountTd(r)}<td>${faDateTime(r.source_created_at || r.created_at)}</td><td>${orderFollowupPill(r.followup_status)}</td><td>${faDigits(r.followup_count || 0)}</td><td>${r.auto_sms_at ? faDateTime(r.auto_sms_at) : "—"}</td><td>${viewBtn(r, "پیگیری")}</td>`;
  } else if (tab === "problems") {
    head = `<tr><th>کد</th><th>نوع سفارش</th><th>مشتری</th><th>مبلغ</th><th>وضعیت</th><th>دلیل مشکل</th><th>کارشناس</th><th>عملیات</th></tr>`;
    emptyText = "سفارش مشکل‌داری وجود ندارد.";
    cellFn = (r) => `${idCell(r)}${typeTd(r)}${custTd(r)}${amountTd(r)}<td>${orderStatusPill(r.status)}</td><td class="wrap">${esc(r.problem_reason || "—")}</td><td>${esc(r.claimed_by_name || "—")}</td><td>${viewBtn(r, "بررسی")}</td>`;
  } else if (tab === "finance") {
    head = `<tr><th>کد</th><th>نوع سفارش</th><th>مشتری</th><th>مبلغ سفارش</th><th>مبلغ استرداد</th><th>وضعیت</th><th>درخواست‌کننده</th><th>تاریخ درخواست</th><th>عملیات</th></tr>`;
    emptyText = "درخواست استرداد یا سفارش مشکل‌داری وجود ندارد.";
    cellFn = (r) => `${idCell(r)}${typeTd(r)}${custTd(r)}${amountTd(r)}<td>${r.refund_amount !== null && r.refund_amount !== undefined ? money(r.refund_amount) : "—"}</td><td>${orderStatusPill(r.status)}</td><td>${esc(r.refund_requested_by_name || r.claimed_by_name || "—")}</td><td>${r.refund_requested_at ? faDateTime(r.refund_requested_at) : "—"}</td><td>${viewBtn(r, "بررسی استرداد")}</td>`;
  } else {
    head = `<tr><th>کد</th><th>نوع سفارش</th><th>مشتری</th><th>استان</th><th>مبلغ</th><th>پرداخت</th><th>وضعیت</th><th>کارشناس</th><th>زمان ثبت</th><th>عملیات</th></tr>`;
    emptyText = "سفارشی یافت نشد.";
    cellFn = (r) => `${idCell(r)}${typeTd(r)}${custTd(r)}${provTd(r)}${amountTd(r)}<td>${orderPaymentPill(r.payment_status)}</td><td>${orderStatusPill(r.status)}</td><td>${esc(r.claimed_by_name || "—")}</td><td>${faDateTime(r.source_created_at || r.created_at)}</td><td>${viewBtn(r)}</td>`;
  }

  let body = "";
  if (!rows.length) body = emptyRow(9, emptyText);
  else for (const r of rows) body += `<tr class="clickable" data-action="open-order" data-id="${r.id}">${cellFn(r)}</tr>`;
  return `<div class="table-panel"><div class="table-wrap"><table class="data-table"><thead>${head}</thead><tbody>${body}</tbody></table></div></div>${pager}`;
}

/* ------------------------------ tab actions ------------------------------ */

ACTIONS["orders-tab"] = (el) => {
  const tab = el.dataset.tab;
  if (!orderTabAllowed(tab)) return;
  if (state.ordersTab !== tab) {
    state.orderFilters.status = "";
    state.orderFilters.page = 1;
    if (tab !== "all") state.orderFilters.unmapped = false;
  }
  state.ordersTab = tab;
  renderPage();
};
ACTIONS["orders-refresh"] = () => renderPage();
ACTIONS["orders-clear-filters"] = () => {
  state.orderFilters.q = "";
  state.orderFilters.typeId = "";
  state.orderFilters.status = "";
  state.orderFilters.from = "";
  state.orderFilters.to = "";
  state.orderFilters.page = 1;
  state.orderFilters.unmapped = false;
  renderPage();
};
ACTIONS["orders-page"] = (el) => {
  const p = Number(el.dataset.page);
  if (!Number.isFinite(p) || p < 1) return;
  state.orderFilters.page = p;
  renderPage();
};
ACTIONS["orders-perpage"] = (el) => {
  state.orderFilters.perPage = [20, 50, 100].includes(Number(el.value)) ? Number(el.value) : 20;
  state.orderFilters.page = 1;
  renderPage();
};
ACTIONS["orders-show-unmapped"] = () => {
  state.ordersTab = "all";
  state.orderFilters.unmapped = true;
  state.orderFilters.status = "";
  renderPage();
};
ACTIONS["orders-toggle-unmapped"] = () => {
  state.orderFilters.unmapped = !state.orderFilters.unmapped;
  renderPage();
};
ACTIONS["orders-month"] = (el) => {
  state.orderFilters.month = el.value;
  renderPage();
};
ACTIONS["order-claim"] = async (el) => {
  el.disabled = true;
  try {
    await POST(`/api/orders/${el.dataset.id}/claim`);
    toast("سفارش برداشته شد و در «سفارش‌های من» قرار گرفت.");
    await renderPage();
    await openOrderDetail(Number(el.dataset.id));
  } catch (e) {
    toast(e.message || "برداشتن سفارش ناموفق بود.", "error");
    await renderPage();
  }
};
ACTIONS["open-order"] = (el) => openOrderDetail(Number(el.dataset.id));

/* ------------------------------ dashboard tab ------------------------------ */

async function ordersDashboardHtml() {
  const month = state.orderFilters.month || "";
  const data = await GET(`/api/orders/dashboard${month ? `?month=${encodeURIComponent(month)}` : ""}`);
  const t = data.totals;
  const monthOptions = (data.monthOptions || []).map((m) => opt(m.key, m.label, data.month)).join("");
  const cards = `<div class="stats-grid">
      ${statCard("سفارش‌های انجام‌شده", faDigits(t.done_count), `در ${data.label}`, ORDER_ICONS.check, "good")}
      ${statCard("مجموع پورسانت ماه", money(t.commission_total), `مبلغ سفارش‌های انجام‌شده: ${money(t.done_amount)}`, ORDER_ICONS.percent, "accent")}
      ${statCard("سفارش‌های در جریان", faDigits(t.open_count), `مشکل‌دار: ${faDigits(t.problem_count)}`, ORDER_ICONS.clock, t.problem_count ? "warn" : "")}
      ${statCard("پیگیری پرداخت‌نشده", faDigits(t.unpaid_open), `استردادشده در ماه: ${faDigits(t.refunded_count)}`, ORDER_ICONS.phone, "info")}
    </div>`;
  const maxCommission = Math.max(1, ...(data.rows || []).map((r) => num(r.commission_total)));
  const rows = (data.rows || []).map((r) => `<tr>
    <td><b>${esc(r.full_name || "—")}</b> ${pill(LABELS.role[r.role] || r.role || "", "")}</td>
    <td><b>${faDigits(r.done_count)}</b></td>
    <td>${money(r.done_amount)}</td>
    <td><b class="balance-positive">${money(r.commission_total)}</b><div class="bar"><i style="width:${Math.round(num(r.commission_total) / maxCommission * 100)}%"></i></div></td>
    <td>${r.done_count ? formatDuration(num(r.avg_minutes) * 60) : "—"}</td>
    <td>${faDigits(r.open_count)}</td>
    <td>${r.problem_count ? pill(faDigits(r.problem_count), "bad") : "۰"}</td>
    <td>${faDigits(r.refunded_count)}</td>
    <td>${faDigits(r.unpaid_open)}</td>
  </tr>`).join("");
  const table = `<div class="panel">
    <div class="panel-head"><h4>عملکرد کارشناسان در ${esc(data.label)}</h4>
      <div class="toolbar" style="margin:0"><label class="muted" for="ordersMonthSelect">انتخاب ماه:</label><select id="ordersMonthSelect" data-change="orders-month">${monthOptions}</select></div>
    </div>
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>کارشناس</th><th>تعداد انجام‌شده</th><th>مبلغ سفارش‌های انجام‌شده</th><th>مجموع پورسانت</th><th>میانگین زمان انجام</th><th>در جریان</th><th>مشکل‌دار</th><th>استرداد در ماه</th><th>پیگیری پرداخت‌نشده</th></tr></thead>
      <tbody>${rows || emptyRow(9, "برای این ماه داده‌ای وجود ندارد.")}</tbody>
      <tfoot><tr><th>جمع کل</th><th>${faDigits(t.done_count)}</th><th>${money(t.done_amount)}</th><th>${money(t.commission_total)}</th><th>—</th><th>${faDigits(t.open_count)}</th><th>${faDigits(t.problem_count)}</th><th>${faDigits(t.refunded_count)}</th><th>${faDigits(t.unpaid_open)}</th></tr></tfoot>
    </table></div>
    <p class="muted" style="margin-top:10px">پورسانت هر سفارش هنگام ثبت «انجام شد» بر اساس درصد پورسانت کارشناس (اختصاصی یا پیش‌فرض نوع سفارش) محاسبه و ذخیره می‌شود.${can("orders.admin") ? "" : " در این نما فقط عملکرد خود شما نمایش داده می‌شود."}</p>
  </div>`;
  return cards + table;
}

/* ------------------------------ requests map ------------------------------ */

function mapDateInput(id, iso) {
  return `<input type="text" inputmode="numeric" autocomplete="off" data-jdate id="${id}" value="${esc(jDate(iso))}" placeholder="مثلاً ${faDigits(todayJalali())}">`;
}

function ordersMapHtml(summary) {
  const f = state.orderFilters || {};
  const from = f.mapFrom || "";
  const to = f.mapTo || "";
  const types = (summary && Array.isArray(summary.types)) ? summary.types : [];
  const toolbar = `<div class="panel">
    <div class="panel-head"><h4>نقشه سراسری درخواست‌ها</h4><span>همهٔ درخواست‌های دارای موقعیت مکانی در بازهٔ دلخواه شما</span></div>
    <div class="toolbar" style="align-items:flex-end;flex-wrap:wrap;gap:10px">
      <label class="field">از تاریخ (اختیاری)${mapDateInput("mapFrom", from)}</label>
      <label class="field">تا تاریخ (اختیاری)${mapDateInput("mapTo", to)}</label>
      <label class="field">نوع سفارش<select id="mapTypeId">${optionsFrom(types, "id", "title", f.typeId || "", "همه انواع")}</select></label>
      <button type="button" class="btn primary" id="mapApplyBtn">نمایش روی نقشه</button>
      <button type="button" class="btn ghost" id="mapTodayBtn">امروز</button>
      <span id="mapCount" class="muted"></span>
    </div>
    <div id="mapLegend" class="map-legend"></div>
    <div id="ordersMap" class="map-picker map-large"></div>
    <p class="muted" style="margin-top:8px">آیکن هر نوع سفارش را می‌توانید در تب «تنظیمات و اتصال سایت» → «انواع سفارش» تعیین کنید. هر نوع سفارش روی نقشه با آیکن اختصاصی خودش نمایش داده می‌شود.</p>
  </div>`;
  setTimeout(mountOrdersMap, 0);
  return toolbar;
}

async function mountOrdersMap() {
  const box = $("#ordersMap");
  if (!box) return;
  if (typeof L === "undefined") {
    box.innerHTML = `<div class="muted" style="padding:20px">کتابخانهٔ نقشه بارگذاری نشد؛ اتصال اینترنت را بررسی کنید.</div>`;
    return;
  }
  await loadMapTiles();
  const map = createLeafletMap(box, [32.6539, 51.6660], 6);
  if (!map) return;
  map.invalidateSize();
  const layer = L.layerGroup().addTo(map);
  const countEl = $("#mapCount");
  const legendEl = $("#mapLegend");

  const load = async () => {
    const fromIso = parseJalaliInput($("#mapFrom") ? $("#mapFrom").value : "");
    const toIso = parseJalaliInput($("#mapTo") ? $("#mapTo").value : "");
    if (fromIso === null || toIso === null) { toast("تاریخ واردشده معتبر نیست. نمونه: " + todayJalali(), "error"); return; }
    state.orderFilters.mapFrom = fromIso || "";
    state.orderFilters.mapTo = toIso || "";
    const typeId = $("#mapTypeId") ? $("#mapTypeId").value : "";
    const params = new URLSearchParams();
    if (fromIso) params.set("from", fromIso);
    if (toIso) params.set("to", toIso);
    if (typeId) params.set("typeId", typeId);
    let data;
    try { data = await GET(`/api/orders/map?${params.toString()}`); }
    catch (e) { toast(e.message || "خطا در دریافت موقعیت‌ها", "error"); return; }
    layer.clearLayers();
    const bounds = [];
    const legend = {};
    for (const o of (data.orders || [])) {
      const lat = Number(o.latitude), lng = Number(o.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      bounds.push([lat, lng]);
      const emoji = o.order_type_icon || "📍";
      const key = o.order_type_id ? String(o.order_type_id) : "0";
      if (!legend[key]) legend[key] = { title: o.order_type_title || "بدون نوع", icon: emoji, count: 0 };
      legend[key].count += 1;
      const marker = L.marker([lat, lng], {
        icon: L.divIcon({ className: "map-emoji", html: `<span>${esc(emoji)}</span>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -30] })
      });
      const cust = o.customer_label || o.customer_name || "—";
      marker.bindPopup(`<div style="font-family:inherit;direction:rtl;min-width:210px;line-height:1.9">
        <b>#${faDigits(o.id)} — ${esc(o.order_type_title || "بدون نوع")}</b><br>
        مشتری: ${esc(cust)}${o.customer_phone ? ` — <span dir="ltr">${esc(o.customer_phone)}</span>` : ""}<br>
        ${o.province ? `استان: ${esc(o.province)}<br>` : ""}
        مبلغ: ${money(o.amount)}<br>
        <small>${faDateTime(o.source_created_at || o.created_at)}</small><br>
        <button type="button" class="btn sm primary" data-action="open-order" data-id="${o.id}" style="margin-top:6px">مشاهدهٔ سفارش</button></div>`);
      layer.addLayer(marker);
    }
    if (countEl) countEl.textContent = `${faDigits((data.orders || []).length)} درخواست روی نقشه`;
    if (legendEl) {
      const items = Object.values(legend).sort((a, b) => b.count - a.count);
      legendEl.innerHTML = items.length
        ? items.map((x) => `<span class="map-legend-item"><span class="map-legend-ico">${esc(x.icon)}</span> ${esc(x.title)} <b>${faDigits(x.count)}</b></span>`).join("")
        : "";
    }
    if (bounds.length === 1) map.setView(bounds[0], 13);
    else if (bounds.length > 1) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    else map.setView([32.6539, 51.6660], 6);
  };

  const applyBtn = $("#mapApplyBtn");
  if (applyBtn) applyBtn.addEventListener("click", load);
  const todayBtn = $("#mapTodayBtn");
  if (todayBtn) todayBtn.addEventListener("click", () => {
    if ($("#mapFrom")) $("#mapFrom").value = todayJalali();
    if ($("#mapTo")) $("#mapTo").value = todayJalali();
    load();
  });
  load();
}

/* Rebuild the page map after a modal closes (the shared Leaflet cleanup removes it). */
(function bindOrdersMapRestore() {
  const dialog = document.getElementById("modal");
  if (!dialog) return;
  dialog.addEventListener("close", () => {
    if (state.page === "orders" && state.ordersTab === "map" && $("#ordersMap")) {
      setTimeout(() => { if ($("#ordersMap")) mountOrdersMap(); }, 60);
    }
  });
})();

/* ------------------------------ order detail modal ------------------------------ */

async function openOrderDetail(id) {
  let data;
  try { data = await GET(`/api/orders/${id}`); } catch (e) { toast(e.message || "خطا در دریافت سفارش", "error"); return; }
  const o = data.order;
  const a = data.actions || {};
  const perms = data.perms || {};
  const statusPills = [
    orderStatusPill(o.status),
    orderPaymentPill(o.payment_status),
    o.status === "unpaid_followup" ? orderFollowupPill(o.followup_status) : "",
    o.sla_overdue ? pill("خارج از مهلت SLA", "bad") : ""
  ].join(" ");

  const kv = [];
  const addKv = (label, value) => kv.push(`<div><b>${esc(label)}</b>${value}</div>`);
  addKv("نوع سفارش", o.order_type_title ? `${o.order_type_icon ? `${esc(o.order_type_icon)} ` : ""}${esc(o.order_type_title)}` : pill("بدون نوع", "warn"));
  addKv("مبلغ سفارش", `${money(o.amount)}${o.currency && o.currency !== "IRT" ? ` (${esc(o.currency)})` : ""}`);
  const custMain = o.customer_label || o.customer_name || "—";
  addKv("مشتری", `${esc(custMain)}${o.customer_label && o.customer_name && o.customer_label !== o.customer_name ? ` <small class="muted">(${esc(o.customer_name)})</small>` : ""}${o.customer_phone ? ` — <span dir="ltr">${esc(o.customer_phone)}</span>` : ""}${o.customer_national_id ? `<br><small class="muted">کد ملی: ${esc(o.customer_national_id)}</small>` : ""}${o.province ? `<br><small class="muted">استان: ${esc(o.province)}</small>` : ""}${o.customer_address ? `<br><small class="muted">${esc(o.customer_address)}</small>` : ""}`);
  addKv("پرونده مشتری در حسابداری", o.customer_id ? `#${faDigits(o.customer_id)}${o.customer_record_name ? ` — ${esc(o.customer_record_name)}` : ""}` : "هنوز مشتری ساخته نشده (فقط سفارش‌های پرداخت‌شده مشتری خودکار می‌سازند)");
  addKv("روش پرداخت / کد تراکنش", `${esc(LABELS.method[o.payment_method] || o.payment_method || "—")}${o.transaction_id ? ` / <span dir="ltr">${esc(o.transaction_id)}</span>` : ""}`);
  addKv("منبع سفارش", `${o.source === "wordpress" ? "سایت وردپرس" : "ثبت دستی"}${o.source_site ? ` (${esc(o.source_site)})` : ""}${o.external_form_id ? ` — فرم #${faDigits(o.external_form_id)}، ورودی #${faDigits(o.external_entry_id || 0)}` : ""}${o.form_title ? `<br><small class="muted">${esc(o.form_title)}</small>` : ""}`);
  addKv("زمان ثبت در سایت", o.source_created_at ? faDateTime(o.source_created_at) : "—");
  addKv("زمان ثبت در ERP", faDateTime(o.created_at));
  addKv("کارشناس / زمان برداشتن", `${esc(o.claimed_by_name || "—")}${o.claimed_at ? ` — ${faDateTime(o.claimed_at)}` : ""}`);
  addKv("مهلت انجام (SLA)", orderSlaCell(o));
  addKv("شروع کار", o.started_at ? faDateTime(o.started_at) : "—");
  addKv("انجام‌شده توسط", `${esc(o.completed_by_name || "—")}${o.completed_at ? ` — ${faDateTime(o.completed_at)}` : ""}${o.tracking_number ? `<br><small class="muted">کد پیگیری: ${esc(o.tracking_number)}</small>` : ""}${o.completion_note ? `<br><small class="muted">${esc(o.completion_note)}</small>` : ""}`);
  if (o.commission_percent !== null && o.commission_percent !== undefined) {
    addKv("پورسانت ثبت‌شده", `${faDigits(o.commission_percent)}٪ — <b>${money(o.commission_amount)}</b>`);
  }
  if (o.status === "unpaid_followup" || o.followup_count) {
    addKv("پیگیری پرداخت‌نشده", `${orderFollowupPill(o.followup_status)} — ${faDigits(o.followup_count || 0)} پیگیری${o.last_followup_at ? `<br><small class="muted">آخرین پیگیری: ${faDateTime(o.last_followup_at)}</small>` : ""}${o.auto_sms_at ? `<br><small class="muted">یادآوری خودکار: ${faDateTime(o.auto_sms_at)}</small>` : ""}`);
  }
  if (o.problem_reason) addKv("دلیل مشکل‌دار بودن", `${esc(o.problem_reason)}${o.problem_at ? `<br><small class="muted">${esc(o.problem_by_name || "")} — ${faDateTime(o.problem_at)}</small>` : ""}`);
  if (o.refund_amount !== null && o.refund_amount !== undefined) {
    addKv("استرداد وجه", `مبلغ: <b>${money(o.refund_amount)}</b>${o.refund_note ? `<br><small class="muted">${esc(o.refund_note)}</small>` : ""}${o.refund_requested_at ? `<br><small class="muted">درخواست: ${esc(o.refund_requested_by_name || "")} — ${faDateTime(o.refund_requested_at)}</small>` : ""}${o.refund_decision_note ? `<br><small class="muted">تصمیم مالی: ${esc(o.refund_decision_note)}</small>` : ""}${o.refunded_at ? `<br><small class="muted">پرداخت استرداد: ${faDateTime(o.refunded_at)}${o.refund_payment_desc ? ` — ${esc(o.refund_payment_desc)}` : ""}</small>` : ""}`);
  }
  if (o.latitude !== null && o.latitude !== undefined && o.longitude !== null && o.longitude !== undefined) {
    addKv("موقعیت مکانی", `<span dir="ltr">${esc(String(o.latitude))}, ${esc(String(o.longitude))}</span> — <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${o.latitude},${o.longitude}`)}" target="_blank" rel="noopener">نمایش روی نقشه</a>`);
  }

  const fieldRows = (data.fieldValues || []).map((f) => `<tr><td>${esc(f.label)}</td><td class="wrap">${esc(f.value)}</td><td class="mono">${esc(f.id)}</td></tr>`).join("");
  const fieldsPanel = `<div class="panel-head"><h4>اطلاعات ثبت‌شده در فرم سایت</h4><span>${faDigits((data.fieldValues || []).length)} فیلد</span></div>
    <div class="table-wrap" style="margin-bottom:14px"><table class="data-table"><thead><tr><th>عنوان</th><th>مقدار</th><th>شناسه فیلد</th></tr></thead><tbody>${fieldRows || emptyRow(3, "فیلدی از فرم ثبت نشده است.")}</tbody></table></div>
    <p class="muted" style="margin:-6px 0 14px">عنوان فیلدها را می‌توانید در «تنظیمات و اتصال سایت» → ویرایش نگاشت همان فرم تغییر دهید تا در همهٔ سفارش‌های آن فرم اعمال شود.</p>`;

  const hasGeo = o.latitude !== null && o.latitude !== undefined && o.longitude !== null && o.longitude !== undefined;
  const locationPanel = hasGeo ? `<div class="panel-head"><h4>موقعیت مکانی روی نقشه</h4><span dir="ltr">${esc(String(o.latitude))}, ${esc(String(o.longitude))}</span></div>
    <div id="orderDetailMap" class="map-picker" style="margin-bottom:14px"></div>` : "";
  const attKindLabel = (k) => (k === "refund_receipt" ? "فیش استرداد" : k === "refund_request" ? "مدرک درخواست استرداد" : "پیوست");
  const attsList = (data.attachments || []).map((at) => `<div class="list-line"><span><a href="/api/attachments/${at.id}" target="_blank" rel="noopener">${esc(at.filename)}</a> <small class="muted">${pill(attKindLabel(at.kind), "info")} • ${faDigits(Math.ceil(Number(at.size_bytes || 0) / 1024))} کیلوبایت</small></span><small class="muted">${esc(at.created_by_name || "")} • ${faDateTime(at.created_at)}</small></div>`).join("");
  const attachmentsPanel = (data.attachments && data.attachments.length)
    ? `<div class="panel-head"><h4>پیوست‌های سفارش</h4><span>${faDigits(data.attachments.length)} فایل</span></div>
       <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:14px">${attsList}</div>` : "";

  /* --- action panels --- */
  const sections = [];

  if (o.status === "unpaid_followup" && o.payment_status === "unpaid") {
    sections.push(`<div class="alert warn">این سفارش پرداخت نشده است و در صف پیگیری قرار دارد. تماس یا پیامک پیگیری الزامی است.${data.settings && data.settings.unpaidAutoSmsEnabled ? ` یادآوری خودکار پیامکی ${faDigits(data.settings.unpaidAutoSmsDelayMinutes)} دقیقه پس از ثبت سفارش برای مشتری ارسال می‌شود.` : " ارسال خودکار پیامک یادآوری غیرفعال است."}</div>`);
  }
  if (!o.order_type_id) {
    sections.push(`<div class="alert bad">نوع این سفارش هنوز مشخص نشده است. تا زمانی که مدیر نوع سفارش یا نگاشت فرم را تعیین نکند، سفارش در صف کارشناسان نمایش داده نمی‌شود.</div>`);
  }
  if (o.payment_status === "unpaid" && a.canFollowup) {
    const methodOpts = opt("call", "تماس تلفنی", "call") + opt("sms", "ارسال پیامک", "call"); // default: call
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>ثبت پیگیری پرداخت‌نشده</h4><span>${o.followup_status === "closed" ? "پیگیری بسته شده؛ در صورت نیاز می‌توانید دوباره پیگیری کنید." : "نتیجهٔ تماس یا پیامک را ثبت کنید"}</span></div>
      <div class="form-grid">
        <label class="field">روش پیگیری<select name="followupMethod">${methodOpts}</select></label>
        <label class="field" id="fuResultWrap">نتیجهٔ تماس<select name="followupResult">${ORDER_FOLLOWUP_RESULTS.map(([k, v]) => opt(k, v, "answered")).join("")}</select></label>
        <label class="field wide" id="fuNoteWrap">توضیح تماس *<textarea name="followupNote" maxlength="1000" placeholder="مثلاً: پاسخ داد و قرار شد تا فردا پرداخت کند"></textarea></label>
        <label class="field wide hidden" id="fuMessageWrap">متن پیامک (اختیاری؛ در صورت خالی بودن قالب پیش‌فرض استفاده می‌شود)<textarea name="followupMessage" maxlength="500"></textarea></label>
      </div>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn primary" data-oact="followup">ثبت پیگیری</button></div>
    </div>`);
  }
  if (o.payment_status === "unpaid" && a.canCloseFollowup) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>بستن پیگیری این سفارش</h4></div>
      <div class="form-grid"><label class="field wide">دلیل بستن پیگیری<textarea name="closeFollowupNote" maxlength="1000" placeholder="مثلاً: مشتری منصرف شد / شماره نامعتبر بود"></textarea></label></div>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn warn" data-oact="close-followup">بستن پیگیری</button></div>
    </div>`);
  }
  if (a.canClaim) {
    sections.push(`<div class="alert info">این سفارش پرداخت‌شده در صف است. با زدن دکمهٔ «من برمیدارم» مسئولیت پردازش آن به شما سپرده می‌شود.
      <div style="margin-top:8px"><button type="button" class="btn primary" data-oact="claim">من برمیدارم</button></div></div>`);
  }
  if (a.canStart) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px"><div class="panel-head"><h4>شروع کار</h4><span>پس از تماس با مشتری و آغاز فرآیند، دکمه را بزنید</span></div>
      <button type="button" class="btn primary" data-oact="start">شروع کار</button></div>`);
  }
  if (a.canComplete) {
    const pct = data.suggestedCommissionPercent;
    const preview = pct !== null && pct !== undefined ? `<div class="alert info" style="margin-top:10px">پورسانت شما پس از ثبت «انجام شد»: ${faDigits(pct)}٪ از ${money(o.amount)} = <b>${money(Math.round(num(o.amount) * num(pct)) / 100)}</b></div>` : "";
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>ثبت «انجام شد»</h4></div>
      <div class="form-grid">
        <label class="field">شماره پیگیری / شماره قرارداد مخابرات *<input name="trackingNumber" maxlength="120"></label>
        <label class="field wide">توضیح انجام کار<textarea name="completionNote" maxlength="1000"></textarea></label>
      </div>${preview}
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn primary" data-oact="complete">انجام شد</button></div>
      <small class="muted">پس از ثبت «انجام شد»، پیامک اطلاع‌رسانی برای مشتری در صف ارسال قرار می‌گیرد.</small>
    </div>`);
  }
  if (a.canProblem) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>ثبت «مشکل‌دار»</h4><span>سفارش به صف مشکل‌دارها منتقل و پیامک اطلاع‌رسانی برای مشتری ارسال می‌شود</span></div>
      <label class="field">دلیل مشکل *<textarea name="problemReason" maxlength="1000" placeholder="مثلاً: خط توسط شخص دیگری رزرو شده / مشتری پاسخ نمی‌دهد"></textarea></label>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn warn" data-oact="problem">مشکل‌دار</button></div>
    </div>`);
  }
  if (a.canResume) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>ادامه کار پس از رفع مشکل</h4></div>
      <label class="field">توضیح (اختیاری)<input name="resumeNote" maxlength="1000"></label>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn primary" data-oact="resume">ادامه کار</button></div>
    </div>`);
  }
  if (a.canRequestRefund) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>درخواست استرداد وجه به امور مالی</h4><span>تأیید یا رد استرداد فقط توسط حسابدار / مدیر مالی انجام می‌شود</span></div>
      <div class="form-grid">
        <label class="field">مبلغ استرداد (تومان) *<input name="refundRequestAmount" type="number" min="1" max="${esc(String(Number(o.amount)))}" step="1" value="${esc(String(Number(o.amount)))}"></label>
        <label class="field wide">دلیل درخواست استرداد *<textarea name="refundRequestNote" maxlength="1000"></textarea></label>
        <label class="field wide">پیوست اختیاری (مدرک/تصویر مرتبط — حداکثر ۳ فایل تا ۲ مگابایت)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>
      </div>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn warn" data-oact="request-refund">ارسال درخواست استرداد</button></div>
    </div>`);
  }
  if (a.canRefundDecide) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>تصمیم استرداد وجه</h4><span>مبلغ درخواستی: ${money(o.refund_amount || 0)}</span></div>
      ${o.refund_note ? `<div class="alert info">دلیل کارشناس (${esc(o.refund_requested_by_name || "—")}): ${esc(o.refund_note)}</div>` : ""}
      <div class="form-grid">
        <label class="field">روش پرداخت استرداد<select name="refundMethod">${ORDER_PAYMENT_METHODS.map(([k, v]) => opt(k, v, "card_to_card")).join("")}</select></label>
        <label class="field wide">توضیح تصمیم (برای رد درخواست الزامی است)<textarea name="refundDecisionNote" maxlength="1000"></textarea></label>
        <label class="field wide">تصویر فیش کارت‌به‌کارت (پیوست اختیاری — حداکثر ۳ فایل تا ۲ مگابایت)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>
      </div>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px">
        <button type="button" class="btn primary" data-decision="approve">انجام شد (ثبت پرداخت استرداد)</button>
        <button type="button" class="btn danger" data-decision="reject">رد درخواست استرداد</button>
      </div>
      <small class="muted">با تأیید، خروجی وجه در دفتر مالی مستقل سرویس سایت ثبت می‌شود (جدا از امور مالی پروژه‌های فیبر) و پورسانت سفارش صفر می‌شود. اجرای واقعی کارت‌به‌کارت بر عهدهٔ همین اپراتور مالی است.</small>
    </div>`);
  }
  if (a.canReset) {
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>بازگشت به صفر (مدیر)</h4><span>سفارش انجام‌شده به صف «جدید» برمی‌گردد و پورسانت صفر می‌شود</span></div>
      <label class="field">دلیل بازگشت به صفر *<textarea name="resetReason" maxlength="1000" placeholder="مثلاً: سفارش اشتباهی تکمیل شده است"></textarea></label>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn danger" data-oact="reset">بازگشت به صفر</button></div>
    </div>`);
  }
  if (a.canAssignType) {
    const typeOpts = (data.orderTypes || []).filter((t) => Number(t.is_active) === 1 || Number(t.id) === Number(o.order_type_id))
      .map((t) => opt(t.id, t.title, o.order_type_id || "")).join("");
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>تعیین نوع سفارش (مدیر)</h4></div>
      <div class="toolbar" style="margin:0">
        <select name="assignTypeId">${opt("", "انتخاب نوع سفارش", "")}${typeOpts}</select>
        <button type="button" class="btn primary" data-oact="assign-type">ذخیره نوع سفارش</button>
      </div>
    </div>`);
  }
  if (a.canReassign) {
    const userOpts = (data.assignableUsers || []).map((u) => opt(u.id, u.full_name, "")).join("");
    sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:14px">
      <div class="panel-head"><h4>تخصیص مجدد به کارشناس دیگر (مدیر)</h4></div>
      <div class="toolbar" style="margin:0">
        <select name="reassignUserId">${opt("", "انتخاب کارشناس", "")}${userOpts}</select>
        <button type="button" class="btn primary" data-oact="reassign">تخصیص مجدد</button>
      </div>
    </div>`);
  }

  const followupsHtml = (data.followups || []).map((f) => `<div class="list-line"><span>${esc(f.user_name || "سیستم")} — ${esc({ call: "تماس", sms: "پیامک", auto_sms: "یادآوری خودکار", note: "یادداشت" }[f.method] || f.method)}${f.result ? ` (${esc(ORDER_FOLLOWUP_RESULTS.find((x) => x[0] === f.result)?.[1] || f.result)})` : ""}${f.note ? `<br><small class="muted">${esc(f.note)}</small>` : ""}</span><small class="muted">${faDateTime(f.created_at)}</small></div>`).join("");
  const notifsHtml = (data.notifications || []).map((n) => `<div class="list-line">
      <span>${pill(ORDER_NOTIFY_EVENT[n.event] || n.event, "info")} ${pill(ORDER_NOTIFY_STATUS[n.status] || n.status, ORDER_NOTIFY_CLASS[n.status] || "")} <span dir="ltr">${esc(n.phone)}</span><br><small class="muted">${esc(n.message)}</small>${n.last_error ? `<br><small class="balance-negative">خطا: ${esc(n.last_error)}</small>` : ""}${n.sent_at ? `<br><small class="muted">ارسال: ${faDateTime(n.sent_at)}</small>` : ""}</span>
      <span style="text-align:left">${perms.admin && ["failed", "skipped"].includes(n.status) ? `<button type="button" class="btn sm ghost" data-retry-notification="${n.id}">ارسال مجدد</button>` : ""}<br><small class="muted">${faDateTime(n.created_at)}</small></span>
    </div>`).join("");
  const historyHtml = (data.history || []).map((h) => `<div class="list-line"><span>${esc(h.user_name || "سیستم")} — <b>${esc(ORDER_EVENTS[h.event_type] || h.event_type)}</b>${h.from_status || h.to_status ? ` (${esc(ORDER_STATUS[h.from_status] || h.from_status || "—")} ← ${esc(ORDER_STATUS[h.to_status] || h.to_status || "—")})` : ""}${h.comment ? `<br><small class="muted">${esc(h.comment)}</small>` : ""}</span><small class="muted">${faDateTime(h.created_at)}</small></div>`).join("");

  const html = `
    <div class="hero"><div><h3>سفارش #${faDigits(o.id)}${o.order_type_title ? ` — ${esc(o.order_type_title)}` : ""}</h3><div>${statusPills}</div></div></div>
    ${sections.join("")}
    <div class="panel-head"><h4>مشخصات سفارش</h4><span>آخرین به‌روزرسانی: ${faDateTime(o.updated_at)}</span></div>
    <div class="kv" style="margin-bottom:14px">${kv.join("")}</div>
    ${fieldsPanel}
    ${locationPanel}
    ${attachmentsPanel}
    <div class="panel-head"><h4>پیامک‌های سفارش</h4><span>${faDigits((data.notifications || []).length)} پیامک</span></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:14px">${notifsHtml || `<div class="muted">هنوز پیامکی برای این سفارش ثبت نشده است.</div>`}</div>
    <div class="panel-head"><h4>سابقهٔ پیگیری پرداخت‌نشده</h4><span>${faDigits((data.followups || []).length)} مورد</span></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:14px">${followupsHtml || `<div class="muted">پیگیری‌ای ثبت نشده است.</div>`}</div>
    <div class="panel-head"><h4>تاریخچهٔ سفارش</h4><span>${faDigits((data.history || []).length)} رویداد</span></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:4px">${historyHtml || `<div class="muted">تاریخچه‌ای ثبت نشده است.</div>`}</div>`;

  const refresh = async () => { await renderPage(); await openOrderDetail(id); };

  openModal({
    title: `جزئیات سفارش #${faDigits(o.id)}`,
    wide: true,
    html,
    onMount(form) {
      const val = (name) => {
        const el = form.querySelector(`[name="${name}"]`);
        return el ? String(el.value || "").trim() : "";
      };
      const bind = (selector, handler) => $$(selector, form).forEach((btn) => btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await handler(btn);
        } catch (e) {
          toast(e.message || "عملیات ناموفق بود.", "error");
          btn.disabled = false;
        }
      }));
      const simplePost = (selector, url, buildBody, okMsg) => bind(selector, async () => {
        await POST(url, buildBody());
        toast(okMsg);
        await refresh();
      });

      bind("[data-oact=claim]", async () => { await POST(`/api/orders/${id}/claim`); toast("سفارش برداشته شد."); await refresh(); });
      bind("[data-oact=start]", async () => { await POST(`/api/orders/${id}/start`); toast("وضعیت به «در حال انجام» تغییر کرد."); await refresh(); });
      bind("[data-oact=complete]", async () => {
        const trackingNumber = val("trackingNumber");
        if (trackingNumber.length < 3) throw new Error("شماره پیگیری / قرارداد مخابرات را وارد کنید.");
        const res = await POST(`/api/orders/${id}/complete`, { trackingNumber, completionNote: val("completionNote") });
        toast(`سفارش با وضعیت «انجام شد» ثبت شد.${res.commissionAmount !== undefined && res.commissionAmount !== null ? ` پورسانت: ${money(res.commissionAmount)}` : ""}`);
        await refresh();
      });
      bind("[data-oact=problem]", async () => {
        const reason = val("problemReason");
        if (reason.length < 3) throw new Error("دلیل مشکل‌دار بودن سفارش را بنویسید.");
        await POST(`/api/orders/${id}/problem`, { reason });
        toast("سفارش به صف مشکل‌دارها منتقل شد.");
        await refresh();
      });
      bind("[data-oact=resume]", async () => { await POST(`/api/orders/${id}/resume`, { note: val("resumeNote") }); toast("سفارش به حالت «در حال انجام» برگشت."); await refresh(); });
      bind("[data-oact=request-refund]", async () => {
        const note = val("refundRequestNote");
        const amount = Number(val("refundRequestAmount"));
        if (!Number.isFinite(amount) || amount <= 0) throw new Error("مبلغ استرداد معتبر نیست.");
        if (note.length < 3) throw new Error("دلیل درخواست استرداد را بنویسید.");
        const fileInput = form.querySelector("[name=attachmentFiles]");
        const attachments = await prepareAttachments(fileInput ? fileInput.files : []);
        await POST(`/api/orders/${id}/request-refund`, { amount, note, attachments });
        toast("درخواست استرداد برای بررسی امور مالی ارسال شد.");
        await refresh();
      });
      bind("[data-decision]", async (btn) => {
        const decision = btn.dataset.decision;
        const note = val("refundDecisionNote");
        if (decision === "reject" && note.length < 3) throw new Error("دلیل رد درخواست استرداد را بنویسید.");
        if (decision === "approve") {
          const ok = confirm(`استرداد ${money(o.refund_amount || 0)} برای سفارش #${faDigits(id)} ثبت شود؟ خروجی وجه در دفتر مالی مستقل سایت ثبت و پورسانت صفر می‌شود.`);
          if (!ok) { btn.disabled = false; return; }
        }
        const fileInput = form.querySelector("[name=attachmentFiles]");
        const attachments = await prepareAttachments(fileInput ? fileInput.files : []);
        const body = { decision, note, method: val("refundMethod") || "card_to_card", attachments };
        await POST(`/api/orders/${id}/refund-decision`, body);
        toast(decision === "approve" ? "استرداد وجه تأیید و سند مالی ثبت شد." : "درخواست استرداد رد شد و سفارش به وضعیت مشکل‌دار برگشت.");
        await refresh();
      });
      bind("[data-oact=followup]", async () => {
        const method = val("followupMethod") === "sms" ? "sms" : "call";
        const body = { method };
        if (method === "call") {
          body.result = val("followupResult") || "answered";
          body.note = val("followupNote");
          if (body.note.length < 2) throw new Error("توضیح نتیجهٔ تماس الزامی است.");
        } else {
          body.message = val("followupMessage");
        }
        await POST(`/api/orders/${id}/followup`, body);
        toast(method === "sms" ? "پیامک پیگیری در صف ارسال قرار گرفت." : "تماس پیگیری ثبت شد.");
        await refresh();
      });
      bind("[data-oact=close-followup]", async () => {
        if (!confirm("پیگیری این سفارش پرداخت‌نشده بسته شود؟")) { const b = form.querySelector("[data-oact=close-followup]"); if (b) b.disabled = false; return; }
        await POST(`/api/orders/${id}/close-followup`, { note: val("closeFollowupNote") });
        toast("پیگیری سفارش بسته شد.");
        await refresh();
      });
      bind("[data-oact=assign-type]", async () => {
        const orderTypeId = Number(val("assignTypeId"));
        if (!orderTypeId) throw new Error("نوع سفارش را انتخاب کنید.");
        await POST(`/api/orders/${id}/assign-type`, { orderTypeId });
        toast("نوع سفارش تعیین شد.");
        await refresh();
      });
      bind("[data-oact=reassign]", async () => {
        const userId = Number(val("reassignUserId"));
        if (!userId) throw new Error("کارشناس را انتخاب کنید.");
        await POST(`/api/orders/${id}/reassign`, { userId });
        toast("سفارش به کارشناس انتخاب‌شده تخصیص یافت.");
        await refresh();
      });
      bind("[data-oact=reset]", async () => {
        const reason = val("resetReason");
        if (reason.length < 3) throw new Error("دلیل بازگشت به صفر را بنویسید.");
        if (!confirm("سفارش انجام‌شده به صف «جدید» برگردد، پورسانت صفر شود و در تاریخچه ثبت گردد؟")) { const b = form.querySelector("[data-oact=reset]"); if (b) b.disabled = false; return; }
        await POST(`/api/orders/${id}/reset`, { reason });
        toast("سفارش به صفر برگشت و پورسانت آن صفر شد.");
        await refresh();
      });
      bind("[data-retry-notification]", async (btn) => {
        await POST(`/api/orders/admin/notifications/${btn.dataset.retryNotification}/retry`);
        toast("پیامک دوباره در صف ارسال قرار گرفت.");
        await refresh();
      });

      const mapBox = form.querySelector("#orderDetailMap");
      if (mapBox && typeof L !== "undefined" && Number.isFinite(Number(o.latitude)) && Number.isFinite(Number(o.longitude))) {
        setTimeout(() => {
          if (form.querySelector("#orderDetailMap") !== document.querySelector("#orderDetailMap")) return;
          const m = createLeafletMap(mapBox, [Number(o.latitude), Number(o.longitude)], 15);
          if (!m) return;
          m.invalidateSize();
          L.marker([Number(o.latitude), Number(o.longitude)], {
            icon: L.divIcon({ className: "map-emoji", html: `<span>${esc(o.order_type_icon || "📍")}</span>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -30] })
          }).addTo(m).bindPopup(`<b style="font-family:inherit">#${faDigits(o.id)}${o.order_type_title ? ` — ${esc(o.order_type_title)}` : ""}</b>`);
        }, 90);
      }

      const methodSel = form.querySelector("[name=followupMethod]");
      if (methodSel) {
        const syncFollowupFields = () => {
          const isSms = methodSel.value === "sms";
          const callParts = [form.querySelector("#fuResultWrap"), form.querySelector("#fuNoteWrap")];
          const smsPart = form.querySelector("#fuMessageWrap");
          callParts.forEach((el) => { if (el) el.classList.toggle("hidden", isSms); });
          if (smsPart) smsPart.classList.toggle("hidden", !isSms);
        };
        methodSel.addEventListener("change", syncFollowupFields);
        syncFollowupFields();
      }
    }
  });
}

/* ------------------------------ site customers tab (isolated from the fiber customer list) ------------------------------ */

async function ordersSiteCustomersHtml() {
  const f = state.orderFilters || {};
  setTimeout(async () => {
    const wrap = $("#siteCustWrap");
    if (!wrap) return;
    try {
      const params = new URLSearchParams();
      if (f.custQ) params.set("q", f.custQ);
      const data = await GET(`/api/orders/site-customers?${params.toString()}`);
      if (!$("#siteCustWrap")) return;
      wrap.innerHTML = siteCustomersTableHtml(data);
    } catch (e) {
      wrap.innerHTML = `<div class="panel"><div class="alert bad">${esc(e.message || "خطا در دریافت مشتریان سایت")}</div></div>`;
    }
  }, 0);
  setTimeout(() => {
    const form = $("#siteCustForm");
    if (form) form.addEventListener("submit", (e) => {
      e.preventDefault();
      state.orderFilters.custQ = String((new FormData(form)).get("q") || "").trim();
      renderPage();
    });
  }, 0);
  return `<div class="alert info">این فهرست فقط مشتریانی است که به‌طور خودکار از سفارش‌های پرداخت‌شدهٔ سایت ساخته شده‌اند و کاملاً از «مشتریان پروژه‌های فیبر / امور مالی» جدا نگه داشته می‌شود.</div>
    <form class="toolbar" id="siteCustForm">
      <input type="text" name="q" placeholder="جستجو: نام، موبایل، کد ملی" value="${esc(f.custQ || "")}" style="flex:1;min-width:220px">
      <button type="submit" class="btn primary">جستجو</button>
    </form>
    <div id="siteCustWrap"><div class="panel"><div class="muted">در حال دریافت مشتریان سایت...</div></div></div>`;
}

function siteCustomersTableHtml(data) {
  const rows = data.customers || [];
  const t = data.totals || {};
  const cards = `<div class="stats-grid">
    <div class="stat-card"><div class="stat-top"><span>تعداد مشتریان سایت</span><span class="stat-icon">👤</span></div><div class="stat-value">${faDigits(t.customers || rows.length)}</div><div class="stat-foot">جدا از مشتریان پروژه‌های فیبر</div></div>
    <div class="stat-card"><div class="stat-top"><span>مجموع پرداخت موفق</span><span class="stat-icon">✓</span></div><div class="stat-value sm">${money(t.paidTotal || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>مجموع استرداد</span><span class="stat-icon">↩</span></div><div class="stat-value sm">${money(t.refundTotal || 0)}</div></div>
  </div>`;
  const body = rows.length ? rows.map((c) => `<tr class="clickable" data-action="open-site-customer" data-id="${c.id}">
    <td><b>${esc(c.full_name || "—")}</b></td>
    <td dir="ltr">${esc(c.phone || "—")}</td>
    <td>${esc(c.national_id || "—")}</td>
    <td>${faDigits(c.orders_count || 0)}</td>
    <td>${faDigits(c.paid_count || 0)}</td>
    <td>${money(c.paid_total || 0)}</td>
    <td>${Number(c.refund_total || 0) > 0 ? `<span class="balance-negative">${money(c.refund_total)}</span>` : "—"}</td>
    <td>${c.last_order_at ? faDateTime(c.last_order_at) : "—"}</td>
    <td><button type="button" class="btn sm ghost" data-action="open-site-customer" data-id="${c.id}">مشاهده</button></td>
  </tr>`).join("") : emptyRow(9, "هنوز مشتری‌ای از سفارش‌های سایت ساخته نشده است.");
  return `${cards}<div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>نام</th><th>موبایل</th><th>کد ملی</th><th>تعداد سفارش</th><th>پرداخت‌شده</th><th>مبلغ کل پرداخت</th><th>استرداد</th><th>آخرین سفارش</th><th>پرونده</th></tr></thead>
    <tbody>${body}</tbody></table></div></div>`;
}

/* پروندهٔ مشتری سایت: هویت + سابقهٔ خرید + گردش مالی مستقل سایت */
async function openSiteCustomerFile(id) {
  let data;
  try { data = await GET(`/api/orders/site-customers/${id}`); } catch (e) { toast(e.message || "خطا در دریافت پرونده مشتری", "error"); return; }
  const c = data.customer || {};
  const kv = [];
  const addKv = (label, value) => kv.push(`<div><b>${esc(label)}</b>${value}</div>`);
  addKv("نام", esc(c.full_name || "—"));
  addKv("موبایل", c.phone ? `<span dir="ltr">${esc(c.phone)}</span>` : "—");
  addKv("کد ملی", esc(c.national_id || "—"));
  addKv("کد پستی", esc(c.postal_code || "—"));
  addKv("استان / شهر", `${esc(c.province || "—")}${c.city ? ` / ${esc(c.city)}` : ""}`);
  addKv("نشانی", esc(c.address || "—"));
  addKv("شناسه مشتری سایت", `#${faDigits(c.id)}`);
  addKv("منبع", "ساخته‌شده خودکار از سفارش‌های سایت");
  addKv("تاریخ ایجاد پرونده", faDateTime(c.created_at));

  const money2 = (v) => money(v || 0);
  const fin = data.finance || [];
  const finRows = fin.map((f) => `<tr><td>${f.direction === "in" ? pill("ورودی", "info") : pill("خروجی", "warn")}</td><td>${esc(f.category || "—")}</td><td class="${f.direction === "in" ? "balance-positive" : "balance-negative"}">${money2(f.amount)}</td><td>${esc(LABELS.method[f.method] || f.method || "—")}</td><td>${esc(f.reference || "—")}</td><td>${f.finance_date ? faDateTime(f.finance_date) : "—"}</td></tr>`).join("");
  const orders = data.orders || [];
  const orderRows = orders.map((o) => `<tr class="clickable" data-action="open-order" data-id="${o.id}"><td>#${faDigits(o.id)}</td><td>${o.order_type_icon ? esc(o.order_type_icon) + " " : ""}${esc(o.order_type_title || "—")}</td><td>${money2(o.amount)}</td><td>${orderPaymentPill(o.payment_status)}</td><td>${orderStatusPill(o.status)}</td><td>${o.source_created_at ? faDateTime(o.source_created_at) : "—"}</td><td><button type="button" class="btn sm ghost" data-action="open-order" data-id="${o.id}">مشاهده</button></td></tr>`).join("");

  const html = `
    <div class="hero"><div><h3>${esc(c.full_name || "پرونده مشتری سایت")}</h3><div>${pill("مشتری سایت", "info")}</div></div></div>
    <div class="panel-head"><h4>اطلاعات هویتی</h4></div>
    <div class="kv" style="margin-bottom:14px">${kv.join("")}</div>
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-top"><span>تعداد سفارش</span><span class="stat-icon">🧾</span></div><div class="stat-value">${faDigits(orders.length)}</div></div>
      <div class="stat-card"><div class="stat-top"><span>مجموع پرداخت</span><span class="stat-icon">✓</span></div><div class="stat-value sm">${money2((data.totals || {}).paidTotal)}</div></div>
      <div class="stat-card"><div class="stat-top"><span>مجموع استرداد</span><span class="stat-icon">↩</span></div><div class="stat-value sm">${money2((data.totals || {}).refundTotal)}</div></div>
    </div>
    <div class="panel-head"><h4>سابقهٔ خرید</h4><span>${faDigits(orders.length)} سفارش</span></div>
    <div class="table-wrap" style="margin-bottom:14px"><table class="data-table"><thead><tr><th>کد</th><th>نوع</th><th>مبلغ</th><th>پرداخت</th><th>وضعیت</th><th>زمان ثبت</th><th>عملیات</th></tr></thead><tbody>${orderRows || emptyRow(7, "سفارشی ثبت نشده است.")}</tbody></table></div>
    <div class="panel-head"><h4>گردش مالی مستقل سایت</h4><span>${faDigits(fin.length)} سند</span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>جهت</th><th>دسته</th><th>مبلغ</th><th>روش</th><th>مرجع</th><th>تاریخ</th></tr></thead><tbody>${finRows || emptyRow(6, "سند مالی ثبت نشده است.")}</tbody></table></div>
    <small class="muted">این پرونده کاملاً از مشتریان پروژه‌های فیبر و امور مالی اصلی جدا نگه داشته می‌شود.</small>`;

  openModal({ title: "پروندهٔ مشتری سایت", wide: true, html });
}

ACTIONS["open-site-customer"] = (el) => { openSiteCustomerFile(el.dataset.id); };

/* ------------------------------ site finance tab (isolated ledger) ------------------------------ */

function ordersSiteFinanceHtml() {
  const f = state.orderFilters || {};
  const from = f.finFrom || todayStr();
  const to = f.finTo || todayStr();
  setTimeout(async () => {
    const wrap = $("#siteFinWrap");
    if (!wrap) return;
    const fromIso = parseJalaliInput($("#finFrom") ? $("#finFrom").value : "");
    const toIso = parseJalaliInput($("#finTo") ? $("#finTo").value : "");
    if (fromIso === null || toIso === null) {
      wrap.innerHTML = `<div class="panel"><div class="alert bad">تاریخ واردشده معتبر نیست. نمونه: ${esc(todayJalali())}</div></div>`;
      return;
    }
    state.orderFilters.finFrom = fromIso || "";
    state.orderFilters.finTo = toIso || "";
    try {
      const params = new URLSearchParams();
      if (fromIso) params.set("from", fromIso);
      if (toIso) params.set("to", toIso);
      const data = await GET(`/api/orders/site-finance?${params.toString()}`);
      if (!$("#siteFinWrap")) return;
      wrap.innerHTML = siteFinanceHtml(data);
    } catch (e) {
      wrap.innerHTML = `<div class="panel"><div class="alert bad">${esc(e.message || "خطا در دریافت اطلاعات مالی")}</div></div>`;
    }
  }, 0);
  setTimeout(() => {
    const apply = $("#finApplyBtn");
    if (apply) apply.addEventListener("click", () => renderPage());
    const todayBtn = $("#finTodayBtn");
    if (todayBtn) todayBtn.addEventListener("click", () => {
      if ($("#finFrom")) $("#finFrom").value = todayJalali();
      if ($("#finTo")) $("#finTo").value = todayJalali();
      renderPage();
    });
    const addBtn = $("#finAddBtn");
    if (addBtn) addBtn.addEventListener("click", openSiteFinanceManualModal);
  }, 0);
  return `<div class="alert info">این بخش صورت‌حساب سرویس سایت است و هیچ ارتباطی با امور مالی پروژه‌های فیبر ندارد. ورودی‌ها از پرداخت‌های موفق سایت و خروجی‌ها (استرداد/هزینه) از دفتر مالی مستقل سایت محاسبه می‌شوند.</div>
    <div class="toolbar" style="align-items:flex-end;flex-wrap:wrap;gap:10px">
      <label class="field">از تاریخ${mapDateInput("finFrom", from)}</label>
      <label class="field">تا تاریخ${mapDateInput("finTo", to)}</label>
      <button type="button" class="btn primary" id="finApplyBtn">نمایش</button>
      <button type="button" class="btn ghost" id="finTodayBtn">امروز</button>
      <button type="button" class="btn ghost" id="finAddBtn">+ ثبت تراکنش مالی سایت</button>
    </div>
    <div id="siteFinWrap"><div class="panel"><div class="muted">در حال محاسبه...</div></div></div>`;
}

function siteFinanceHtml(data) {
  const t = data.totals || {};
  const cards = `<div class="stats-grid">
    <div class="stat-card"><div class="stat-top"><span>دریافتی از سایت</span><span class="stat-icon">↑</span></div><div class="stat-value sm">${money(t.ordersIn || 0)}</div><div class="stat-foot">${faDigits(t.paidCount || 0)} سفارش پرداخت‌شده در این بازه</div></div>
    <div class="stat-card"><div class="stat-top"><span>جمع کل ورودی</span><span class="stat-icon">＋</span></div><div class="stat-value sm">${money(t.totalIn || 0)}</div><div class="stat-foot">شامل ${money(t.manualIn || 0)} دریافت متفرقه</div></div>
    <div class="stat-card"><div class="stat-top"><span>جمع کل خروجی</span><span class="stat-icon">−</span></div><div class="stat-value sm">${money(t.totalOut || 0)}</div><div class="stat-foot">استرداد ${money(t.refundOut || 0)} • سایر ${money(t.otherOut || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>مانده سرویس سایت</span><span class="stat-icon">∑</span></div><div class="stat-value sm">${money(t.net || 0)}</div><div class="stat-foot">پورسانت تعلق‌گرفته: ${money(t.commissionTotal || 0)}</div></div>
  </div>`;
  const ledger = [];
  for (const o of (data.orders || [])) {
    const cust = o.customer_label || o.customer_name || "";
    ledger.push({
      at: o.source_created_at || o.created_at, kind: "in", ref: `#${o.id}`, amount: Number(o.amount || 0), method: "online",
      category: "دریافت پرداخت سفارش سایت",
      desc: `${o.order_type_icon ? o.order_type_icon + " " : ""}${o.order_type_title || ""}${cust ? " — " + cust : ""}`.trim()
    });
  }
  for (const f of (data.finance || [])) {
    ledger.push({
      at: `${f.occurred_on} 12:00:00`, kind: f.direction === "in" ? "in" : "out",
      ref: f.order_id ? `#${f.order_id}` : "—", amount: Number(f.amount || 0), method: f.method,
      category: f.category || (f.direction === "in" ? "دریافت" : "هزینه"), desc: f.description || ""
    });
  }
  ledger.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const body = ledger.length ? ledger.map((r) => `<tr>
    <td>${faDateTime(r.at)}</td>
    <td>${r.kind === "in" ? pill("ورودی", "good") : pill("خروجی", "bad")}</td>
    <td class="wrap">${esc(r.category)}</td>
    <td class="wrap">${esc(r.desc || "—")}</td>
    <td>${esc(r.ref || "—")}</td>
    <td>${esc(ORDER_PAYMENT_METHODS.find(([k]) => k === r.method)?.[1] || r.method || "—")}</td>
    <td class="${r.kind === "in" ? "balance-positive" : "balance-negative"}">${r.kind === "in" ? "+" : "−"}${money(r.amount)}</td>
  </tr>`).join("") : emptyRow(7, "در این بازه تراکنشی ثبت نشده است.");
  return `${cards}<div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>تاریخ</th><th>نوع</th><th>دسته</th><th>شرح</th><th>مرجع</th><th>روش</th><th>مبلغ</th></tr></thead>
    <tbody>${body}</tbody></table></div></div>`;
}

function openSiteFinanceManualModal() {
  const html = `<div class="form-grid">
    <label class="field">نوع تراکنش<select name="direction">${opt("in", "ورودی (دریافت)", "out")}${opt("out", "خروجی (پرداخت/هزینه)", "out")}</select></label>
    <label class="field">مبلغ (تومان) *<input name="amount" type="number" min="1" step="1"></label>
    <label class="field">روش<select name="method">${ORDER_PAYMENT_METHODS.map(([k, v]) => opt(k, v, "cash")).join("")}</select></label>
    <label class="field">تاریخ (شمسی)${jInput("date", todayStr())}</label>
    <label class="field">دسته<input name="category" maxlength="120" placeholder="مثلاً پورسانت کارشناس / هزینه حمل"></label>
    <label class="field">شماره سفارش مرتبط (اختیاری)<input name="orderId" type="number" min="1" step="1"></label>
    <label class="field wide">شرح<textarea name="description" maxlength="500" rows="2"></textarea></label>
    <label class="field wide">پیوست سند/فیش (اختیاری — حداکثر ۳ فایل تا ۲ مگابایت، تصویر یا PDF)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>
  </div>
  <div class="alert info" style="margin-top:12px">این تراکنش فقط در دفتر مالی سرویس سایت ثبت می‌شود و به امور مالی پروژه‌های فیبر ارتباطی ندارد.</div>`;
  openModal({
    title: "ثبت تراکنش مالی سرویس سایت",
    wide: true,
    html,
    submitText: "ثبت تراکنش",
    async onSubmit(fd, form) {
      const amount = Number(fd.get("amount"));
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("مبلغ معتبر نیست.");
      const fileInput = form.querySelector("[name=attachmentFiles]");
      const attachments = await prepareAttachments(fileInput ? fileInput.files : []);
      await POST("/api/orders/site-finance/manual", {
        direction: String(fd.get("direction") || "out"),
        amount,
        method: String(fd.get("method") || "cash"),
        category: String(fd.get("category") || "").trim(),
        description: String(fd.get("description") || "").trim(),
        date: String(fd.get("date") || ""),
        orderId: fd.get("orderId") ? Number(fd.get("orderId")) : null,
        attachments
      });
      closeModal();
      toast("تراکنش مالی سایت ثبت شد.");
      await renderPage();
    }
  });
}

/* ------------------------------ admin settings tab ------------------------------ */

async function ordersSettingsHtml() {
  const data = await GET("/api/orders/admin/settings");
  ordersAdminCache = data;
  const b = data.bridge || {};
  const s = data.settings || {};
  const types = data.types || [];
  const forms = data.forms || [];
  const typeTitle = (id) => (types.find((t) => Number(t.id) === Number(id)) || {}).title || "بدون نوع";
  const typeOptions = types.filter((t) => Number(t.is_active) === 1).map((t) => opt(t.id, t.title, "")).join("");

  const bridgePanel = `<div class="panel">
    <div class="panel-head"><h4>وضعیت اتصال به سایت و پیامک</h4><span>تنظیمات محرمانه فقط در متغیرهای محیطی سرور ERP (پنل ParsPack) انجام می‌شود</span></div>
    <div class="mini-stats">
      <div class="mini-stat">اتصال وردپرس<b>${b.configured ? pill("پیکربندی‌شده", "good") : pill("پیکربندی‌نشده", "bad")}</b><small dir="ltr">${esc(b.wpBaseUrl || "—")}</small></div>
      <div class="mini-stat">سرویس پیامک<b>${b.smsConfigured ? pill("فعال", "good") : pill("غیرفعال", "bad")}</b><small dir="ltr">${esc(b.smsLine || "—")}</small></div>
      <div class="mini-stat">آخرین همگام‌سازی (Pull)<b>${b.lastPullAt ? faDateTime(b.lastPullAt) : "—"}</b><small>${faDigits(b.lastPullItems || 0)} مورد — هر ${faDigits(b.pullIntervalMinutes || 5)} دقیقه</small></div>
      <div class="mini-stat">موقعیت فعلی صف دریافت<b dir="ltr">${esc(String(b.cursor || 0))}</b><small>cursor — شناسهٔ آخرین مورد دریافت‌شده</small></div>
    </div>
    ${b.lastPullError ? `<div class="alert bad">آخرین خطای همگام‌سازی: ${esc(b.lastPullError)}</div>` : ""}
    <div class="toolbar" style="margin-bottom:8px">
      <button type="button" class="btn ghost" data-action="orders-bridge-ping">تست اتصال (Ping)</button>
      <button type="button" class="btn primary" data-action="orders-bridge-pull">همگام‌سازی فوری (Pull)</button>
    </div>
    <p class="muted">متغیرهای محیطی لازم روی سرور ERP: <span class="mono">WP_BASE_URL</span>، <span class="mono">WP_BRIDGE_SECRET</span>، <span class="mono">SMSIR_API_KEY</span>، <span class="mono">SMSIR_LINE_NUMBER</span> (اختیاری: <span class="mono">WP_PULL_INTERVAL_MINUTES</span>). افزونهٔ <span class="mono">netkade-erp-bridge</span> باید در وردپرس فعال و با همان WP_BRIDGE_SECRET و آدرس ERP تنظیم شده باشد.</p>
  </div>`;

  const templates = s.templates || {};
  const settingsPanel = `<div class="panel">
    <div class="panel-head"><h4>تنظیمات پیگیری پرداخت‌نشده‌ها و قالب پیامک‌ها</h4></div>
    <form id="orderSettingsForm">
      <div class="form-grid">
        <div class="field"><span>یادآوری خودکار پیامکی پرداخت‌نشده‌ها</span>
          <label style="display:flex;align-items:center;gap:7px;font-size:12px;color:#26364f"><input type="checkbox" name="unpaidAutoSmsEnabled" ${s.unpaidAutoSmsEnabled ? "checked" : ""}> فعال باشد</label>
          <small>سفارش‌های پرداخت‌نشدهٔ باز، یک بار به‌صورت خودکار پیامک یادآوری دریافت می‌کنند.</small>
        </div>
        <label class="field">تأخیر ارسال یادآوری خودکار (دقیقه)<input type="number" name="unpaidAutoSmsDelayMinutes" min="1" max="1440" step="1" value="${esc(String(s.unpaidAutoSmsDelayMinutes || 15))}"><small>بین ۱ تا ۱۴۴۰ دقیقه پس از ثبت سفارش در سایت</small></label>
        <label class="field">مهلت ورود سفارش پرداخت‌نشده به صف پیگیری (دقیقه)<input type="number" name="unpaidGraceMinutes" min="0" max="240" step="1" value="${esc(String(s.unpaidGraceMinutes !== undefined ? s.unpaidGraceMinutes : 10))}"><small>سفارش پرداخت‌نشده تا این مدت در صف پیگیری نمایش داده نمی‌شود (فرصت تکمیل پرداخت/انصراف). بین ۰ تا ۲۴۰ دقیقه</small></label>
        <div class="field wide"><span>ارسال پیامک به مشتری برای رویدادها (فعال/غیرفعال)</span>
          <div class="check-list" style="grid-template-columns:1fr 1fr">
            ${ORDER_SMS_EVENT_META.map(([key, label]) => `<label><input type="checkbox" name="smsEv_${key}" ${(s.smsEvents && s.smsEvents[key]) ? "checked" : ""}> ${esc(label)}</label>`).join("")}
          </div>
          <small>با غیرفعال کردن هر مورد، پیامک آن رویداد برای مشتری ارسال نمی‌شود (خود رویداد همچنان در تاریخچهٔ سفارش ثبت می‌شود).</small>
        </div>
        ${ORDER_TEMPLATE_META.map(([key, label]) => `<label class="field wide">${esc(label)}<textarea name="tpl_${key}" maxlength="600" rows="2">${esc(templates[key] || "")}</textarea></label>`).join("")}
      </div>
      <p class="muted" style="margin:10px 0">متغیرهای قابل استفاده در متن پیامک: <span class="mono">{type}</span> <span class="mono">{name}</span> <span class="mono">{amount}</span> <span class="mono">{order_code}</span> <span class="mono">{tracking}</span> <span class="mono">{sla}</span></p>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:6px"><button type="submit" class="btn primary">ذخیره تنظیمات</button></div>
    </form>
  </div>`;

  const typeRows = types.map((t) => {
    const users = (t.users || []).map((u) => pill(`${u.full_name}${u.commission_percent !== null && u.commission_percent !== undefined ? ` (${faDigits(u.commission_percent)}٪)` : ""}`, "info")).join("") || `<span class="muted">کارشناسی تعیین نشده</span>`;
    const linkedForms = forms.filter((f) => Number(f.order_type_id) === Number(t.id))
      .map((f) => `#${faDigits(f.form_id)}${f.form_title ? ` <small class="muted">(${esc(f.form_title)})</small>` : ""}`).join("، ") || `<span class="muted">—</span>`;
    return `<tr>
      <td><b>${t.icon ? esc(t.icon) + " " : ""}${esc(t.title)}</b>${t.description ? `<br><small class="muted">${esc(t.description)}</small>` : ""}</td>
      <td>${faDigits(Number(t.commission_percent || 0))}٪</td>
      <td>${t.sla_hours ? `${faDigits(t.sla_hours)} ساعت` : "—"}</td>
      <td>${Number(t.notify_paid) === 1 ? pill("ارسال می‌شود", "info") : "—"}</td>
      <td>${Number(t.is_active) === 1 ? pill("فعال", "good") : pill("غیرفعال", "")}</td>
      <td class="wrap">${linkedForms}</td>
      <td class="wrap">${users}</td>
      <td><button type="button" class="btn sm ghost" data-action="order-type-edit" data-id="${t.id}">ویرایش</button></td>
    </tr>`;
  }).join("");
  const typesPanel = `<div class="panel">
    <div class="panel-head"><h4>انواع سفارش، کارشناسان مجاز و پورسانت</h4><button type="button" class="btn primary sm" data-action="order-type-new">+ نوع سفارش جدید</button></div>
    <p class="muted" style="margin-bottom:10px">هر نوع سفارش مشخص می‌کند داده‌های کدام فرم سایت را می‌خواند (ستون «فرم سایت متصل»). یک فرم فقط می‌تواند به یک نوع سفارش متصل باشد؛ اتصال را از بخش «فرم‌های وردپرس» زیر تغییر دهید.</p>
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>نوع سفارش</th><th>پورسانت پیش‌فرض</th><th>مهلت SLA</th><th>پیامک تأیید پرداخت</th><th>وضعیت</th><th>فرم سایت متصل</th><th>کارشناسان و پورسانت اختصاصی</th><th>عملیات</th></tr></thead>
      <tbody>${typeRows || emptyRow(8, "نوع سفارشی ثبت نشده است.")}</tbody>
    </table></div>
  </div>`;

  const formRows = forms.map((f) => {
    const map = f.field_map || {};
    const mapText = Object.entries(map).map(([k, v]) => `<span class="mono">${esc(k)}=${esc(String(v))}</span>`).join("، ") || "—";
    return `<tr>
      <td><b>#${faDigits(f.form_id)}</b></td>
      <td class="wrap">${esc(f.form_title || "—")}</td>
      <td>${f.order_type_id ? esc(typeTitle(f.order_type_id)) : pill("بدون نوع", "bad")}</td>
      <td>${Number(f.is_active) === 1 ? pill("فعال", "good") : pill("غیرفعال", "")}${Number(f.auto_detected) === 1 ? ` ${pill("تشخیص خودکار", "info")}` : ""}</td>
      <td class="wrap">${mapText}</td>
      <td>${f.last_received_at ? faDateTime(f.last_received_at) : "—"}</td>
      <td><button type="button" class="btn sm ghost" data-action="order-form-edit" data-form-id="${f.form_id}">ویرایش نگاشت</button> <button type="button" class="btn sm ghost" data-action="order-form-resync" data-form-id="${f.form_id}">همگام‌سازی</button></td>
    </tr>`;
  }).join("");
  const formsPanel = `<div class="panel">
    <div class="panel-head"><h4>فرم‌های وردپرس (Gravity Forms) و نگاشت فیلدها</h4><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn sm ghost" data-action="orders-maintenance">اصلاح همهٔ سفارش‌های قدیمی</button><button type="button" class="btn primary sm" data-action="order-form-new">+ افزودن فرم</button></div></div>
    <p class="muted" style="margin-bottom:10px">هر فرم سایت به یک «نوع سفارش» متصل می‌شود و در «ویرایش نگاشت» مشخص می‌کنید کدام فیلدِ فرم، نام مشتری، شمارهٔ موبایل، کد ملی، آدرس و استان است. در پنجرهٔ ویرایش، هر فیلد همراه «نمونهٔ آخرین مقدار» نمایش داده می‌شود تا انتخاب ساده باشد. اگر فرمی هنوز ثبت نشده باشد، با اولین ارسال به‌صورت خودکار ساخته می‌شود.</p>
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>شناسه فرم</th><th>عنوان</th><th>نوع سفارش</th><th>وضعیت</th><th>نگاشت فیلدها</th><th>آخرین دریافت</th><th>عملیات</th></tr></thead>
      <tbody>${formRows || emptyRow(7, "هنوز فرمی از سایت دریافت نشده است.")}</tbody>
    </table></div>
  </div>`;

  const dataToolsPanel = `<div class="panel">
    <div class="panel-head"><h4>ابزارهای یک‌بارهٔ داده (ورود تاریخی / پشتیبان / پاک‌سازی)</h4></div>
    <div class="alert warn">این ابزارها فقط برای مدیر سفارش‌ها هستند و روی دادهٔ سرویس سایت اثر می‌گذارند. پیش از هر عملیات مخرب، یک نسخهٔ پشتیبان JSON خودکار ساخته می‌شود.</div>
    <div class="toolbar" style="flex-wrap:wrap;gap:8px">
      <button type="button" class="btn primary" data-action="orders-import">ورود دادهٔ تاریخی از تاریخ مشخص (از سایت)</button>
      <button type="button" class="btn ghost" data-action="orders-backup">پشتیبان‌گیری از دادهٔ سایت</button>
      <button type="button" class="btn danger" data-action="orders-wipe">پاک‌سازی کامل دادهٔ سفارش‌های سایت</button>
    </div>
    <p class="muted" style="margin-top:8px">ورود تاریخی با فرم‌های Zibal از بازهٔ انتخابی انجام می‌شود؛ فرم‌های بدون نوع، خودکار به نوع «سایر» متصل می‌شوند. پاک‌سازی، سفارش‌ها، تاریخچه، اطلاع‌رسانی‌ها، مشتریان سایت و اسناد مالی مستقل سایت را حذف می‌کند و شماره‌گذاری سفارش‌ها از ۱ آغاز می‌شود؛ تنظیمات، انواع سفارش، فرم‌ها و کاربران دست‌نخورده می‌مانند.</p>
  </div>`;

  const logs = data.logs || [];
  const logsPanel = `<div class="panel">
    <div class="panel-head"><h4>آخرین رویدادهای اتصال (Bridge Log)</h4><span>${faDigits(logs.length)} رویداد اخیر</span></div>
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>زمان</th><th>جهت</th><th>نتیجه</th><th>HTTP</th><th>پیام</th></tr></thead>
      <tbody>${logs.length ? logs.map((l) => `<tr>
        <td>${faDateTime(l.created_at)}</td>
        <td>${pill({ push: "Push از سایت", pull: "Pull توسط ERP", ack: "Ack", ping: "Ping", system: "سیستم" }[l.direction] || l.direction, "info")}</td>
        <td>${Number(l.ok) === 1 ? pill("موفق", "good") : pill("ناموفق", "bad")}</td>
        <td>${l.http_code ? faDigits(l.http_code) : "—"}</td>
        <td class="wrap">${esc(l.message || "—")}</td>
      </tr>`).join("") : emptyRow(5, "هنوز رویدادی ثبت نشده است.")}</tbody>
    </table></div>
  </div>`;

  setTimeout(() => {
    const form = $("#orderSettingsForm");
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button[type=submit]");
      const fd = new FormData(form);
      const delay = Number(fd.get("unpaidAutoSmsDelayMinutes"));
      if (!Number.isInteger(delay) || delay < 1 || delay > 1440) return toast("تأخیر یادآوری باید بین ۱ تا ۱۴۴۰ دقیقه باشد.", "error");
      const payload = {
        unpaidAutoSmsEnabled: Boolean(form.querySelector("[name=unpaidAutoSmsEnabled]").checked),
        unpaidAutoSmsDelayMinutes: delay,
        unpaidGraceMinutes: Number(fd.get("unpaidGraceMinutes")),
        smsEvents: {},
        templates: {}
      };
      if (!Number.isInteger(payload.unpaidGraceMinutes) || payload.unpaidGraceMinutes < 0 || payload.unpaidGraceMinutes > 240) return toast("مهلت ورود به صف پیگیری باید بین ۰ تا ۲۴۰ دقیقه باشد.", "error");
      for (const [key] of ORDER_SMS_EVENT_META) {
        const cb = form.querySelector(`[name=smsEv_${key}]`);
        payload.smsEvents[key] = Boolean(cb && cb.checked);
      }
      for (const [key] of ORDER_TEMPLATE_META) payload.templates[key] = String(fd.get(`tpl_${key}`) || "").trim();
      if (btn) btn.disabled = true;
      try {
        await PUT("/api/orders/admin/settings", payload);
        toast("تنظیمات سفارش‌ها ذخیره شد.");
        await renderPage();
      } catch (err) {
        toast(err.message || "ذخیره تنظیمات ناموفق بود.", "error");
        if (btn) btn.disabled = false;
      }
    });
  }, 0);

  return `<div class="alert info">این بخش فقط برای مدیر سفارش‌هاست. متغیرهای محیطی لازم روی سرور ERP: <span class="mono">WP_BASE_URL</span>، <span class="mono">WP_BRIDGE_SECRET</span>، <span class="mono">SMSIR_API_KEY</span>، <span class="mono">SMSIR_LINE_NUMBER</span> (مقادیر محرمانه فقط در پنل ParsPack تنظیم می‌شوند و در این صفحه نمایش داده نمی‌شوند).</div>
    ${bridgePanel}${settingsPanel}${typesPanel}${formsPanel}${dataToolsPanel}${logsPanel}`;
}

ACTIONS["orders-bridge-ping"] = async (el) => {
  el.disabled = true;
  try {
    const r = await POST("/api/orders/admin/bridge/ping");
    const d = r.data || {};
    toast(`اتصال برقرار است: ${d.site || "وردپرس"} (نسخه ${d.version || "?"}) — ${faDigits(d.ms || 0)} میلی‌ثانیه`);
    await renderPage();
  } catch (e) {
    toast(e.message || "اتصال به وردپرس برقرار نشد.", "error");
    await renderPage();
  }
};
ACTIONS["orders-bridge-pull"] = async (el) => {
  el.disabled = true;
  try {
    const r = await POST("/api/orders/admin/bridge/pull");
    toast(`همگام‌سازی انجام شد: ${faDigits(r.total || 0)} مورد دریافت شد (جدید: ${faDigits(r.created || 0)}، به‌روزرسانی: ${faDigits(r.updated || 0)})`);
    await renderPage();
  } catch (e) {
    toast(e.message || "همگام‌سازی با وردپرس ناموفق بود.", "error");
    await renderPage();
  }
};

ACTIONS["order-type-new"] = () => openOrderTypeModal(null);
ACTIONS["order-type-edit"] = (el) => {
  const t = ((ordersAdminCache && ordersAdminCache.types) || []).find((x) => Number(x.id) === Number(el.dataset.id));
  if (!t) return toast("نوع سفارش پیدا نشد.", "error");
  return openOrderTypeModal(t);
};

function openOrderTypeModal(type) {
  const data = ordersAdminCache || {};
  const users = data.users || [];
  const isEdit = Boolean(type);
  const selected = new Map(((type && type.users) || []).map((u) => [Number(u.user_id), u.commission_percent]));
  const userRows = users.map((u) => {
    const uid = Number(u.id);
    const checked = selected.has(uid);
    const pct = checked && selected.get(uid) !== null && selected.get(uid) !== undefined ? String(selected.get(uid)) : "";
    return `<label class="order-user-row">
      <input type="checkbox" name="typeUser" value="${uid}" ${checked ? "checked" : ""}>
      <span class="u-name">${esc(u.full_name)} <small class="muted">(${esc(LABELS.role[u.role] || u.role)})</small></span>
      <input type="number" name="pct_${uid}" min="0" max="100" step="0.01" placeholder="٪ پیش‌فرض" value="${esc(pct)}">
    </label>`;
  }).join("") || `<div class="muted">کاربر فعالی وجود ندارد.</div>`;
  const html = `<div class="form-grid">
    <label class="field wide">عنوان نوع سفارش *<input name="title" required maxlength="160" value="${esc(type ? type.title : "")}"></label>
    <label class="field wide">توضیح<textarea name="description" maxlength="500">${esc(type ? type.description || "" : "")}</textarea></label>
    <label class="field">درصد پورسانت پیش‌فرض (%)<input name="commissionPercent" type="number" min="0" max="100" step="0.01" value="${esc(type ? String(Number(type.commission_percent || 0)) : "0")}"></label>
    <label class="field">مهلت SLA (ساعت)<input name="slaHours" type="number" min="0" max="2000" step="1" value="${type && type.sla_hours ? esc(String(type.sla_hours)) : ""}" placeholder="مثلاً 24 (خالی = بدون مهلت)"></label>
    <label class="field">ترتیب نمایش<input name="sortOrder" type="number" step="1" value="${esc(type ? String(type.sort_order || 0) : "0")}"></label>
    <label class="field">آیکن نوع سفارش (روی نقشه و فهرست‌ها)<select name="icon">${ORDER_ICON_OPTIONS.map(([emoji, label]) => opt(emoji, `${emoji} ${label}`, (type && type.icon) || "📍")).join("")}</select></label>
    <div class="field"><span>گزینه‌ها</span>
      <label style="display:flex;align-items:center;gap:7px;font-size:12px;color:#26364f"><input type="checkbox" name="notifyPaid" ${type && Number(type.notify_paid) === 1 ? "checked" : ""}> ارسال پیامک تأیید پرداخت از ERP</label>
      <label style="display:flex;align-items:center;gap:7px;font-size:12px;color:#26364f"><input type="checkbox" name="isActive" ${!type || Number(type.is_active) === 1 ? "checked" : ""}> فعال</label>
    </div>
    <div class="field wide"><span>کارشناسان مجاز به دیدن و برداشتن این نوع سفارش (پورسانت اختصاصی اختیاری)</span>
      <div class="check-list" style="grid-template-columns:1fr">${userRows}</div>
      <small>اگر کادر پورسانت اختصاصی خالی باشد، درصد پیش‌فرض نوع سفارش اعمال می‌شود. کاربران برای برداشتن سفارش باید مجوز «پردازش سفارش‌ها» را هم داشته باشند.</small>
    </div>
  </div>`;
  openModal({
    title: isEdit ? `ویرایش نوع سفارش: ${type.title}` : "نوع سفارش جدید",
    wide: true,
    html,
    submitText: isEdit ? "ذخیره تغییرات" : "ایجاد نوع سفارش",
    onMount(form) {
      // Add a note about paid confirmation SMS default; no extra wiring needed.
      form.dataset.orderTypeId = isEdit ? String(type.id) : "";
    },
    async onSubmit(fd, form) {
      const usersPayload = $$('input[name="typeUser"]:checked', form).map((cb) => {
        const uid = Number(cb.value);
        const pctEl = form.querySelector(`[name="pct_${uid}"]`);
        const raw = pctEl ? String(pctEl.value || "").trim() : "";
        return { userId: uid, commissionPercent: raw === "" ? null : Number(raw) };
      });
      const payload = {
        title: String(fd.get("title") || "").trim(),
        description: String(fd.get("description") || "").trim(),
        commissionPercent: fd.get("commissionPercent") === "" ? 0 : Number(fd.get("commissionPercent")),
        slaHours: fd.get("slaHours") === "" ? null : Number(fd.get("slaHours")),
        sortOrder: Number(fd.get("sortOrder") || 0),
        notifyPaid: Boolean(form.querySelector("[name=notifyPaid]").checked),
        isActive: Boolean(form.querySelector("[name=isActive]").checked),
        icon: String(fd.get("icon") || ""),
        users: usersPayload
      };
      if (!payload.title) throw new Error("عنوان نوع سفارش الزامی است.");
      if (isEdit) await PUT(`/api/orders/admin/order-types/${type.id}`, payload);
      else await POST("/api/orders/admin/order-types", payload);
      closeModal();
      toast(isEdit ? "نوع سفارش ویرایش شد." : "نوع سفارش جدید ثبت شد.");
      await renderPage();
    }
  });
}

ACTIONS["order-form-new"] = () => {
  const html = `<div class="form-grid">
    <label class="field">شناسه فرم Gravity Forms *<input name="formId" type="number" min="1" step="1" placeholder="مثلاً 46"></label>
    <label class="field">عنوان فرم<input name="formTitle" maxlength="190" placeholder="مثلاً فرم مشاوره فیبر نوری"></label>
  </div>
  <div class="alert info" style="margin-top:12px">پس از افزودن، با اولین ارسال یا همگام‌سازی، شناسهٔ فیلدها به‌صورت خودکار تشخیص داده می‌شود و می‌توانید آن را ویرایش و به نوع سفارش متصل کنید.</div>`;
  openModal({
    title: "افزودن فرم وردپرس",
    html,
    submitText: "افزودن فرم",
    async onSubmit(fd) {
      const formId = Number(fd.get("formId"));
      if (!Number.isInteger(formId) || formId <= 0) throw new Error("شناسه فرم معتبر نیست.");
      await POST("/api/orders/admin/forms", { formId, formTitle: String(fd.get("formTitle") || "").trim() });
      closeModal();
      toast("فرم اضافه شد.");
      await renderPage();
    }
  });
};

ACTIONS["order-form-edit"] = (el) => {
  const formId = Number(el.dataset.formId);
  const f = ((ordersAdminCache && ordersAdminCache.forms) || []).find((x) => Number(x.form_id) === formId);
  if (!f) return toast("فرم پیدا نشد.", "error");
  const data = ordersAdminCache || {};
  const typeOpts = (data.types || []).filter((t) => Number(t.is_active) === 1 || Number(t.id) === Number(f.order_type_id))
    .map((t) => opt(t.id, t.title, f.order_type_id || "")).join("");
  const map = f.field_map || {};
  const labelOverrides = f.field_labels || {};
  const samples = f.samples || {};
  const meta = f.field_meta || [];
  const sampleOf = (id) => {
    const v = samples[String(id)];
    return v === undefined || v === null || String(v).trim() === "" ? "" : String(v);
  };
  const labelOf = (m) => {
    const id = String(m.id);
    return labelOverrides[id] !== undefined && labelOverrides[id] !== null ? labelOverrides[id] : (m.label || m.type || id);
  };
  // Dropdown of the form's real fields (id + label + a live sample value) so the admin just picks
  // the right field instead of guessing a Gravity Forms id.
  const optionsFor = (selected) => {
    const sel = selected !== undefined && selected !== null ? String(selected) : "";
    const rows = meta.map((m) => {
      const id = String(m.id);
      const sample = sampleOf(id);
      const text = `#${id} — ${labelOf(m)}${sample ? "  ▪ نمونه: " + sample.slice(0, 45) : ""}`;
      return `<option value="${esc(id)}" ${id === sel ? "selected" : ""}>${esc(text)}</option>`;
    }).join("");
    return `<option value="">— نامشخص —</option>${rows}`;
  };
  const mapSelects = ORDER_FIELD_MAP_FIELDS.map(([key, label]) =>
    `<label class="field">${esc(label)}<select name="fm_${key}">${optionsFor(map[key])}</select></label>`).join("");
  const metaRows = meta.map((m) => {
    const id = String(m.id);
    const sample = sampleOf(id);
    return `<tr><td class="mono">${esc(id)}</td><td><input name="lbl_${esc(id)}" maxlength="190" value="${esc(labelOf(m))}" placeholder="عنوان فیلد"></td><td>${esc(m.type || "")}</td><td class="wrap">${sample ? esc(sample.slice(0, 90)) : "—"}</td></tr>`;
  }).join("");
  const html = `<div class="form-grid">
    <label class="field wide">عنوان فرم<input name="formTitle" maxlength="190" value="${esc(f.form_title || "")}"></label>
    <label class="field">نوع سفارش<select name="orderTypeId">${opt("", "بدون نوع (نیازمند تعیین نوع)", f.order_type_id || "")}${typeOpts}</select></label>
    <div class="field"><span>وضعیت</span><label style="display:flex;align-items:center;gap:7px;font-size:12px;color:#26364f"><input type="checkbox" name="isActive" ${Number(f.is_active) === 1 ? "checked" : ""}> فرم فعال باشد</label></div>
  </div>
  <div class="alert info" style="margin:6px 0 12px">برای هر مورد، از فهرست بازشو فیلد درست فرم را انتخاب کنید. کنار هر گزینه «نمونهٔ» آخرین مقدار ثبت‌شدهٔ آن فیلد نوشته شده تا راحت تشخیص دهید کدام فیلد نام مشتری، شمارهٔ همراه، کد ملی یا استان است.</div>
  <div class="field wide"><span>نگاشت فیلدهای مشتری</span>
    <div class="form-grid three">${mapSelects}</div>
  </div>
  <div class="field wide"><span>عنوان فیلدهای فرم (قابل ویرایش — در همهٔ سفارش‌های این فرم اعمال می‌شود)</span>
    ${metaRows ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>شناسه</th><th>عنوان (قابل ویرایش)</th><th>نوع</th><th>نمونهٔ آخرین مقدار</th></tr></thead><tbody>${metaRows}</tbody></table></div>` : `<div class="alert info">هنوز داده‌ای از این فرم دریافت نشده است. پس از اولین دریافت یا همگام‌سازی، فیلدها اینجا نمایش داده می‌شوند.</div>`}
  </div>
  <div class="field wide"><span>اصلاح سفارش‌های قبلی</span><small>با ذخیره، سفارش‌های بدون نوعِ همین فرم به نوع انتخابی متصل می‌شوند و نام/تلفن/کد ملی/استان آن‌ها از نو از دادهٔ فرم استخراج می‌شود.</small></div>`;
  openModal({
    title: `ویرایش نگاشت فرم #${faDigits(formId)}`,
    wide: true,
    html,
    submitText: "ذخیره نگاشت فرم",
    async onSubmit(fd, form) {
      const fieldMap = {};
      for (const [key] of ORDER_FIELD_MAP_FIELDS) {
        const v = String(fd.get(`fm_${key}`) || "").trim();
        if (v) fieldMap[key] = v;
      }
      const payload = {
        orderTypeId: fd.get("orderTypeId") ? Number(fd.get("orderTypeId")) : "",
        formTitle: String(fd.get("formTitle") || "").trim(),
        isActive: Boolean(form.querySelector("[name=isActive]").checked),
        fieldMap
      };
      const labelInputs = $$('[name^="lbl_"]', form);
      if (labelInputs.length) {
        const fieldLabels = {};
        for (const inp of labelInputs) {
          const key = inp.name.slice(4);
          const v = String(inp.value || "").trim();
          if (v) fieldLabels[key] = v;
        }
        payload.fieldLabels = fieldLabels;
      }
      await PUT(`/api/orders/admin/forms/${formId}`, payload);
      closeModal();
      toast("نگاشت فرم ذخیره و سفارش‌های قبلی اصلاح شد.");
      await renderPage();
    }
  });
};

ACTIONS["order-form-resync"] = async (el) => {
  const formId = Number(el.dataset.formId);
  try {
    const r = await POST(`/api/orders/admin/forms/${formId}/resync`, {});
    toast(`سفارش‌های این فرم اصلاح شد (${faDigits((r && r.updated) || 0)} مورد).`);
    await renderPage();
  } catch (e) { toast(e.message || "خطا در همگام‌سازی", "error"); }
};

ACTIONS["orders-maintenance"] = () => {
  openModal({
    title: "اصلاح سفارش‌های قدیمی",
    html: `<div class="alert warn" style="margin:0">این عملیات ساعت ثبت سفارش‌های قدیمی را اصلاح می‌کند و نام/تلفن/کد ملی/استان همهٔ سفارش‌ها را از نو از دادهٔ فرم می‌سازد. عملیات فقط یک‌بار اثر می‌گذارد و تکرار آن بی‌خطر است.</div>`,
    submitText: "شروع اصلاح",
    async onSubmit() {
      const r = await POST("/api/orders/admin/maintenance", {});
      closeModal();
      toast(`اصلاح انجام شد — ساعت‌های اصلاح‌شده: ${faDigits((r && r.clockFixed) || 0)}`);
      await renderPage();
    }
  });
};

ACTIONS["orders-import"] = () => {
  openModal({
    title: "ورود دادهٔ تاریخی از سایت",
    wide: true,
    html: `<div class="form-grid">
      <label class="field">از تاریخ (شمسی)${mapDateInput("importAfter", "")}</label>
      <label class="field">تا تاریخ (اختیاری، شمسی)${mapDateInput("importBefore", "")}</label>
      <label class="field">تعداد ردیف در هر صفحه<input type="number" name="perPage" min="5" max="50" step="1" value="25"></label>
      <label class="field">حداکثر صفحه در هر فرم<input type="number" name="maxPages" min="1" max="200" step="1" value="60"></label>
      <label class="field wide" style="display:flex;align-items:center;gap:7px"><input type="checkbox" name="fallback" checked> فرم‌های بدون نوع به «سایر» متصل شوند</label>
    </div>
    <div class="alert info" style="margin-top:12px">داده از همهٔ فرم‌های Zibal (و فرم‌های فعال ERP) خوانده می‌شود. هر سفارش تکراری به‌روزرسانی (نه دوباره‌سازی) می‌شود. نمونهٔ تاریخ شمسی: ${esc(todayJalali())}</div>`,
    submitText: "شروع ورود داده",
    async onSubmit(fd, form) {
      const after = parseJalaliInput($("#importAfter") ? $("#importAfter").value : "") || "";
      const before = parseJalaliInput($("#importBefore") ? $("#importBefore").value : "") || "";
      const perPage = Number(fd.get("perPage")) || 25;
      const maxPages = Number(fd.get("maxPages")) || 60;
      const fallback = Boolean(form.querySelector("[name=fallback]") && form.querySelector("[name=fallback]").checked);
      toast("در حال خواندن دادهٔ تاریخی از سایت... لطفاً منتظر بمانید.");
      const r = await POST("/api/orders/admin/import", { after, before, perPage, maxPages, fallback });
      closeModal();
      toast(`ورود داده کامل شد — جدید: ${faDigits(r.created || 0)}، به‌روزرسانی: ${faDigits(r.updated || 0)}${r.fallbackTypeId ? `، نوع «سایر»: #${faDigits(r.fallbackTypeId)}` : ""}`);
      await renderPage();
    }
  });
};

ACTIONS["orders-backup"] = () => {
  openModal({
    title: "پشتیبان‌گیری از دادهٔ سایت",
    html: `<label class="field">یادداشت (اختیاری)<input name="note" maxlength="500" placeholder="مثلاً: پیش از پاک‌سازی دیماه"></label>
      <div class="alert info" style="margin-top:12px">یک نسخهٔ کامل JSON از سفارش‌ها، اسناد مالی مستقل سایت، مشتریان سایت و تاریخچه ذخیره می‌شود. این عملیات چیزی را حذف نمی‌کند.</div>`,
    submitText: "پشتیبان‌گیری",
    async onSubmit(fd) {
      const r = await POST("/api/orders/admin/backup-site-data", { note: String(fd.get("note") || "").trim() });
      closeModal();
      toast(`پشتیبان ساخته شد (#${faDigits(r.backupId || 0)}) — سفارش‌ها: ${faDigits((r.counts || {}).orders || 0)}`);
      await renderPage();
    }
  });
};

ACTIONS["orders-wipe"] = () => {
  openModal({
    title: "پاک‌سازی کامل دادهٔ سفارش‌های سایت",
    wide: true,
    html: `<div class="alert bad">هشدار: این عملیات همهٔ سفارش‌ها، تاریخچه، اطلاع‌رسانی‌ها، پیگیری‌ها، مشتریان سایت و اسناد مالی مستقل سایت را حذف می‌کند و شماره‌گذاری سفارش‌ها از ۱ شروع می‌شود. پیش از حذف، نسخهٔ پشتیبان JSON به‌طور خودکار ثبت می‌شود. تنظیمات، انواع سفارش، فرم‌ها و کاربران دست‌نخورده می‌مانند.</div>
      <label class="field">برای تأیید، عبارت دقیق «پاکسازی کامل» را وارد کنید *<input name="confirm" maxlength="60" autocomplete="off"></label>`,
    submitText: "پاک‌سازی کامل",
    async onSubmit(fd) {
      const confirm = String(fd.get("confirm") || "").trim();
      if (confirm !== "پاکسازی کامل") throw new Error("عبارت تأیید دقیقاً «پاکسازی کامل» نیست.");
      const r = await POST("/api/orders/admin/wipe-site-data", { confirm });
      closeModal();
      toast(`پاک‌سازی انجام شد (پشتیبان #${faDigits(r.backupId || 0)}) — سفارش‌های حذف‌شده: ${faDigits((r.counts || {}).orders || 0)}`);
      await renderPage();
    }
  });
};
