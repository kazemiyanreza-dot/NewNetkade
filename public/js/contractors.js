/* Contractor / supplier invoicing module: admin management + contractor portal */
"use strict";

const C_INV_STATUS = { draft: "پیش‌نویس", pending: "در انتظار بررسی", approved: "تأییدشده (بدهی ما)", rejected: "ردشده", paid: "پرداخت‌شده", cancelled: "لغوشده" };
const C_INV_STATUS_CLASS = { draft: "", pending: "warn", approved: "info", rejected: "bad", paid: "good", cancelled: "" };
const C_KIND = { services: "خدمات", goods: "کالا", mixed: "خدمات و کالا" };
const C_KIND_SUB = { service: "خدمت", good: "کالا" };
const C_EVENT = { created: "ایجاد", edited: "ویرایش", submitted: "ارسال", approved: "تأیید", rejected: "رد", paid: "پرداخت", cancelled: "لغو" };
const C_CONTRACTOR_KIND = { services: "خدمات", goods: "کالا", both: "خدمات و کالا" };
const C_PAY_METHODS = [["cash", "نقد"], ["card_to_card", "کارت به کارت"], ["bank_deposit", "واریز به حساب"], ["cheque", "چک"], ["online", "پرداخت آنلاین"]];

function cInvPill(s) { return pill(C_INV_STATUS[s] || s, C_INV_STATUS_CLASS[s] || ""); }
function cKindLabel(k) { return C_KIND[k] || k || "—"; }

/* ------------------------------ admin page ------------------------------ */

PAGES.contractors = async () => {
  const canView = canAny(["contractors.view", "contractors.manage"]);
  if (!canView) return `<div class="panel">${errorPanel(new Error("به بخش پیمانکاران دسترسی ندارید."))}</div>`;
  const tabs = [["contractors", "پیمانکاران / تأمین‌کنندگان"], ["items", "اقلام مجاز و قیمت پیش‌فرض"], ["invoices", "فاکتورها و پرداخت‌ها"]];
  if (!tabs.some(([k]) => k === state.contractorTab)) state.contractorTab = "contractors";
  const heading = `<div class="page-heading">
    <div><h3>پیمانکاران و تأمین‌کنندگان</h3><p>صدور فاکتور توسط پیمانکار، تأیید و پرداخت توسط مدیر/مالی، ثبت در انبار و دفتر مالی</p></div>
    <div class="head-actions" id="contractorActions"></div></div>`;
  let html = `${heading}${tabsHtml(tabs.map(([k, l]) => ({ label: l, active: state.contractorTab === k, attrs: `data-action="contractor-tab" data-tab="${k}"` })))}
    <div id="contractorBody"><div class="panel"><div class="muted">در حال بارگذاری...</div></div></div>`;
  setTimeout(async () => {
    const body = $("#contractorBody");
    if (!body) return;
    try {
      if (state.contractorTab === "contractors") await renderContractorsTab(body);
      else if (state.contractorTab === "items") await renderContractorItemsTab(body);
      else await renderContractorInvoicesTab(body);
    } catch (e) { body.innerHTML = errorPanel(e); }
  }, 0);
  return html;
};

ACTIONS["contractor-tab"] = (el) => { state.contractorTab = el.dataset.tab; renderPage(); };

function setContractorActions(html) { const el = $("#contractorActions"); if (el) el.innerHTML = html || ""; }

async function renderContractorsTab(body) {
  setContractorActions(can("contractors.manage") ? `<button class="btn primary" data-action="contractor-new">+ پیمانکار / تأمین‌کننده جدید</button>` : "");
  const data = await GET("/api/contractors");
  const rows = data.contractors || [];
  const t = data.totals || {};
  const cards = `<div class="stats-grid">
    <div class="stat-card"><div class="stat-top"><span>تعداد</span><span class="stat-icon">👷</span></div><div class="stat-value">${faDigits(t.contractors || rows.length)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>بدهی ما (تأییدشده)</span><span class="stat-icon">↑</span></div><div class="stat-value sm">${money(t.totalDebt || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>در انتظار بررسی</span><span class="stat-icon">⏳</span></div><div class="stat-value sm">${money(t.totalPending || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>پرداخت‌شده</span><span class="stat-icon">✓</span></div><div class="stat-value sm">${money(t.totalPaid || 0)}</div></div>
  </div>`;
  const body2 = rows.length ? rows.map((c) => `<tr>
    <td><b>${esc(c.title)}</b>${c.national_id ? `<br><small class="muted">کد ملی: ${esc(c.national_id)}</small>` : ""}</td>
    <td>${esc(C_CONTRACTOR_KIND[c.kind] || c.kind)}</td>
    <td dir="ltr">${esc(c.phone || "—")}</td>
    <td>${c.portal_username ? pill(`متصل: ${esc(c.portal_username)}`, "info") : `<span class="muted">بدون پنل</span>`}</td>
    <td>${Number(c.balance_debt || 0) > 0 ? `<b class="balance-negative">${money(c.balance_debt)}</b>` : "—"}</td>
    <td>${Number(c.pending_total || 0) > 0 ? money(c.pending_total) : "—"}</td>
    <td>${money(c.paid_total || 0)}</td>
    <td>${faDigits(c.invoices_count || 0)}</td>
    <td>${Number(c.is_active) === 1 ? pill("فعال", "good") : pill("غیرفعال", "")}</td>
    <td>${can("contractors.manage") ? `<button class="btn sm ghost" data-action="contractor-edit" data-id="${c.id}">ویرایش</button> <button class="btn sm ghost" data-action="contractor-inv-new" data-id="${c.id}">فاکتور جدید</button>` : ""}</td>
  </tr>`).join("") : emptyRow(10, "پیمانکاری ثبت نشده است.");
  body.innerHTML = `${cards}<div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>نام</th><th>نوع</th><th>تلفن</th><th>حساب پنل</th><th>بدهی ما</th><th>در انتظار</th><th>پرداخت‌شده</th><th>فاکتورها</th><th>وضعیت</th><th>عملیات</th></tr></thead>
    <tbody>${body2}</tbody></table></div></div>`;
}

ACTIONS["contractor-new"] = () => openContractorForm(null);
ACTIONS["contractor-edit"] = async (el) => {
  const data = await GET("/api/contractors");
  const c = (data.contractors || []).find((x) => Number(x.id) === Number(el.dataset.id));
  if (!c) return toast("پیمانکار پیدا نشد.", "error");
  openContractorForm(c);
};
ACTIONS["contractor-inv-new"] = (el) => openContractorInvoiceForm({ contractorId: Number(el.dataset.id) });

async function openContractorForm(c) {
  let users = [];
  try { users = await GET("/api/users"); } catch (_) { users = []; }
  const userOpts = users.filter((u) => Number(u.is_active) === 1 && !(u.role === "admin")).map((u) => opt(u.id, `${u.full_name} (${u.username})`, c ? c.user_id || "" : "")).join("");
  const html = `<div class="form-grid">
    <label class="field">نام پیمانکار / تأمین‌کننده *<input name="title" maxlength="190" required value="${esc(c ? c.title : "")}"></label>
    <label class="field">نوع<select name="kind">${Object.entries(C_CONTRACTOR_KIND).map(([k, v]) => opt(k, v, c ? c.kind : "services")).join("")}</select></label>
    <label class="field">تلفن<input name="phone" maxlength="30" dir="ltr" value="${esc(c ? c.phone || "" : "")}"></label>
    <label class="field">کد ملی<input name="nationalId" maxlength="20" dir="ltr" value="${esc(c ? c.national_id || "" : "")}"></label>
    <label class="field wide">نشانی<textarea name="address" maxlength="500" rows="2">${esc(c ? c.address || "" : "")}</textarea></label>
    <label class="field wide">حساب کاربری پنل (اختیاری؛ برای ورود خود پیمانکار)<select name="userId">${opt("", "بدون حساب پنل", c ? c.user_id || "" : "")}${userOpts}</select><small>کاربر باید از قبل در «کاربران و مجوزها» ساخته شده باشد. برای دسترسی پنل، مجوز «دسترسی پنل پیمانکار» را بدهید.</small></label>
    <label class="field wide">یادداشت<textarea name="notes" maxlength="1000" rows="2">${esc(c ? c.notes || "" : "")}</textarea></label>
    ${c ? `<label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="isActive" ${Number(c.is_active) === 1 ? "checked" : ""} style="width:auto"> فعال است</label>` : ""}
  </div>`;
  openModal({
    title: c ? `ویرایش: ${c.title}` : "پیمانکار / تأمین‌کننده جدید",
    wide: true, html, submitText: c ? "ذخیره تغییرات" : "ایجاد",
    async onSubmit(fd, form) {
      const payload = {
        title: String(fd.get("title") || "").trim(),
        kind: String(fd.get("kind") || "services"),
        phone: String(fd.get("phone") || "").trim(),
        nationalId: String(fd.get("nationalId") || "").trim(),
        address: String(fd.get("address") || "").trim(),
        notes: String(fd.get("notes") || "").trim(),
        userId: fd.get("userId") ? Number(fd.get("userId")) : null
      };
      if (!payload.title) throw new Error("نام الزامی است.");
      if (c) {
        payload.isActive = Boolean(form.querySelector("[name=isActive]") && form.querySelector("[name=isActive]").checked);
        await PUT(`/api/contractors/${c.id}`, payload);
      } else {
        await POST("/api/contractors", payload);
      }
      closeModal(); toast(c ? "پیمانکار ویرایش شد." : "پیمانکار ایجاد شد."); await renderPage();
    }
  });
}

async function renderContractorItemsTab(body) {
  setContractorActions(can("contractors.manage") ? `<button class="btn primary" data-action="contractor-item-new">+ قلم جدید</button>` : "");
  const data = await GET("/api/contractor-items");
  const rows = data.items || [];
  const body2 = rows.length ? rows.map((it) => `<tr>
    <td><b>${esc(it.title)}</b></td>
    <td>${pill(C_KIND_SUB[it.kind] || it.kind, it.kind === "good" ? "info" : "")}</td>
    <td>${esc(it.unit || "—")}</td>
    <td>${money(it.default_price)}</td>
    <td>${it.contractor_title ? esc(it.contractor_title) : `<span class="muted">همه پیمانکاران</span>`}</td>
    <td>${it.product_name ? esc(it.product_name) : "—"}</td>
    <td>${Number(it.is_active) === 1 ? pill("فعال", "good") : pill("غیرفعال", "")}</td>
    <td>${can("contractors.manage") ? `<button class="btn sm ghost" data-action="contractor-item-edit" data-id="${it.id}">ویرایش</button> <button class="btn sm danger" data-action="contractor-item-del" data-id="${it.id}">حذف</button>` : ""}</td>
  </tr>`).join("") : emptyRow(8, "قلمی ثبت نشده است.");
  body.innerHTML = `<div class="alert info">اقلام مجاز به پیمانکار نشان می‌دهد چه خدمت/کالایی و با چه قیمت پیش‌فرضی می‌تواند در فاکتور بیاورد. اگر «همه پیمانکاران» باشد، همه پیمانکاران آن را می‌بینند. اگر قلمی به کالای انبار متصل باشد، با تأیید فاکتور به انبار وارد می‌شود.</div>
    <div class="table-panel"><div class="table-wrap"><table class="data-table">
      <thead><tr><th>عنوان</th><th>نوع</th><th>واحد</th><th>قیمت پیش‌فرض</th><th>محدوده</th><th>کالای انبار</th><th>وضعیت</th><th>عملیات</th></tr></thead>
      <tbody>${body2}</tbody></table></div></div>`;
}

ACTIONS["contractor-item-new"] = () => openContractorItemForm(null);
ACTIONS["contractor-item-edit"] = async (el) => {
  const data = await GET("/api/contractor-items");
  const it = (data.items || []).find((x) => Number(x.id) === Number(el.dataset.id));
  if (!it) return toast("قلم پیدا نشد.", "error");
  openContractorItemForm(it);
};
ACTIONS["contractor-item-del"] = async (el) => {
  if (!confirm("این قلم حذف شود؟")) return;
  try { await DEL(`/api/contractor-items/${el.dataset.id}`); toast("قلم حذف شد."); await renderPage(); }
  catch (e) { toast(e.message || "حذف ناموفق بود.", "error"); }
};

async function openContractorItemForm(it) {
  let products = [], contractors = [];
  try { [products, contractors] = await Promise.all([lookup("products", true), GET("/api/contractors").then((d) => d.contractors || [])]); } catch (_) { /* ignore */ }
  const html = `<div class="form-grid">
    <label class="field">عنوان قلم *<input name="title" maxlength="190" required value="${esc(it ? it.title : "")}"></label>
    <label class="field">نوع<select name="kind">${opt("service", "خدمت", it ? it.kind : "service")}${opt("good", "کالا", it ? it.kind : "service")}</select></label>
    <label class="field">واحد<input name="unit" maxlength="30" value="${esc(it ? it.unit || "" : "")}" placeholder="مثلاً نفر‌روز / عدد"></label>
    <label class="field">قیمت پیش‌فرض (تومان)<input name="defaultPrice" type="number" min="0" step="1" value="${esc(it ? String(Number(it.default_price || 0)) : "0")}"></label>
    <label class="field">مخصوص این پیمانکار (اختیاری)<select name="contractorId">${opt("", "همه پیمانکاران", it ? it.contractor_id || "" : "")}${contractors.map((c) => opt(c.id, c.title, it ? it.contractor_id || "" : "")).join("")}</select></label>
    <label class="field">کالای انبار (اختیاری؛ برای ورود به انبار)<select name="productId">${opt("", "بدون کالای انبار", it ? it.product_id || "" : "")}${(products || []).map((p) => opt(p.id, p.name, it ? it.product_id || "" : "")).join("")}</select></label>
    <label class="field">ترتیب<input name="sortOrder" type="number" step="1" value="${esc(it ? String(it.sort_order || 0) : "0")}"></label>
    ${it ? `<label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="isActive" ${Number(it.is_active) === 1 ? "checked" : ""} style="width:auto"> فعال است</label>` : ""}
  </div>`;
  openModal({
    title: it ? `ویرایش قلم: ${it.title}` : "قلم جدید",
    wide: true, html, submitText: it ? "ذخیره تغییرات" : "ایجاد",
    async onSubmit(fd, form) {
      const payload = {
        title: String(fd.get("title") || "").trim(),
        kind: String(fd.get("kind") || "service") === "good" ? "good" : "service",
        unit: String(fd.get("unit") || "").trim(),
        defaultPrice: Number(fd.get("defaultPrice") || 0),
        contractorId: fd.get("contractorId") ? Number(fd.get("contractorId")) : null,
        productId: fd.get("productId") ? Number(fd.get("productId")) : null,
        sortOrder: Number(fd.get("sortOrder") || 0)
      };
      if (!payload.title) throw new Error("عنوان قلم الزامی است.");
      if (it) { payload.isActive = Boolean(form.querySelector("[name=isActive]") && form.querySelector("[name=isActive]").checked); await PUT(`/api/contractor-items/${it.id}`, payload); }
      else await POST("/api/contractor-items", payload);
      closeModal(); toast(it ? "قلم ویرایش شد." : "قلم ایجاد شد."); await renderPage();
    }
  });
}

async function renderContractorInvoicesTab(body) {
  setContractorActions(can("contractors.manage") ? `<button class="btn primary" data-action="contractor-inv-new">+ فاکتور جدید</button>` : "");
  const f = state.contractorFilters || (state.contractorFilters = { status: "", q: "", page: 1, perPage: 20, from: "", to: "" });
  const params = new URLSearchParams();
  if (f.status) params.set("status", f.status);
  if (f.q) params.set("q", f.q);
  if (f.from) params.set("from", f.from);
  if (f.to) params.set("to", f.to);
  params.set("page", String(f.page || 1));
  params.set("perPage", String(f.perPage || 20));
  const data = await GET(`/api/contractor-invoices?${params.toString()}`);
  const rows = data.rows || [];
  const t = data.totals || {};
  const toolbar = `<form id="cInvFilter" class="toolbar" style="flex-wrap:wrap;align-items:flex-end;gap:10px">
    <input type="text" name="q" placeholder="جستجو: شماره فاکتور، عنوان، پیمانکار" value="${esc(f.q || "")}" style="flex:1;min-width:200px">
    <select name="status">${opt("", "همه وضعیت‌ها", f.status)}${Object.entries(C_INV_STATUS).map(([k, v]) => opt(k, v, f.status)).join("")}</select>
    <label class="field">از تاریخ${jdInput("cFrom", f.from)}</label>
    <label class="field">تا تاریخ${jdInput("cTo", f.to)}</label>
    <button type="submit" class="btn primary">فیلتر</button>
    <button type="button" class="btn ghost" data-action="contractor-inv-clear">پاک کردن</button>
  </form>`;
  setTimeout(() => {
    const form = $("#cInvFilter");
    if (form) form.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      f.q = String(fd.get("q") || "").trim();
      f.status = String(fd.get("status") || "");
      f.from = parseJalaliInput($("#cFrom") ? $("#cFrom").value : "") || "";
      f.to = parseJalaliInput($("#cTo") ? $("#cTo").value : "") || "";
      f.page = 1;
      renderPage();
    });
  }, 0);
  const cards = `<div class="stats-grid">
    <div class="stat-card"><div class="stat-top"><span>در انتظار بررسی</span><span class="stat-icon">⏳</span></div><div class="stat-value sm">${money(t.pendingTotal || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>تأییدشده (بدهی ما)</span><span class="stat-icon">↑</span></div><div class="stat-value sm">${money(t.approvedTotal || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>پرداخت‌شده</span><span class="stat-icon">✓</span></div><div class="stat-value sm">${money(t.paidTotal || 0)}</div></div>
  </div>`;
  const body2 = rows.length ? rows.map((r) => `<tr class="clickable" data-action="contractor-inv-open" data-id="${r.id}">
    <td><b>${esc(r.number || "—")}</b><br><small class="muted">#${faDigits(r.id)}</small></td>
    <td>${esc(r.contractor_title || "—")}</td>
    <td>${pill(C_KIND[r.kind] || r.kind, "")}</td>
    <td class="wrap">${esc(r.title || "—")}</td>
    <td>${faDigits(r.items_count || 0)}</td>
    <td><b>${money(r.total)}</b></td>
    <td>${cInvPill(r.status)}</td>
    <td>${r.invoice_date ? faDate(r.invoice_date) : "—"}</td>
    <td><button class="btn sm ghost" data-action="contractor-inv-open" data-id="${r.id}">مشاهده</button></td>
  </tr>`).join("") : emptyRow(9, "فاکتوری یافت نشد.");
  body.innerHTML = `${cards}${toolbar}<div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>شماره</th><th>پیمانکار</th><th>نوع</th><th>عنوان</th><th>ردیف</th><th>مبلغ کل</th><th>وضعیت</th><th>تاریخ</th><th>عملیات</th></tr></thead>
    <tbody>${body2}</tbody></table></div></div>${cPager(data)}`;
}

function jdInput(id, iso) { return `<input type="text" inputmode="numeric" autocomplete="off" data-jdate id="${id}" value="${esc(jDate(iso))}" placeholder="مثلاً ${faDigits(todayJalali())}">`; }

function cPager(data) {
  const page = Number(data.page || 1), pageCount = Number(data.pageCount || 1), total = Number(data.total || 0), perPage = Number(data.perPage || 20);
  const btn = (target, label, disabled) => `<button type="button" class="btn sm ghost" data-action="contractor-inv-page" data-page="${target}" ${disabled ? "disabled" : ""}>${label}</button>`;
  return `<div class="toolbar" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px">
    <span class="muted">مجموع ${faDigits(total)} مورد — صفحه ${faDigits(page)} از ${faDigits(pageCount)}</span>
    <span style="display:flex;gap:6px">${btn(1, "« اول", page <= 1)}${btn(page - 1, "‹ قبلی", page <= 1)}${btn(page + 1, "بعدی ›", page >= pageCount)}${btn(pageCount, "آخر »", page >= pageCount)}</span>
    <select data-change="contractor-inv-perpage">${[20, 50, 100].map((n) => opt(n, `${faDigits(n)} در صفحه`, perPage)).join("")}</select>
  </div>`;
}

ACTIONS["contractor-inv-clear"] = () => { state.contractorFilters = { status: "", q: "", page: 1, perPage: 20, from: "", to: "" }; renderPage(); };
ACTIONS["contractor-inv-page"] = (el) => { state.contractorFilters.page = Number(el.dataset.page) || 1; renderPage(); };
ACTIONS["contractor-inv-perpage"] = (el) => { state.contractorFilters.perPage = [20, 50, 100].includes(Number(el.value)) ? Number(el.value) : 20; state.contractorFilters.page = 1; renderPage(); };
ACTIONS["contractor-inv-open"] = (el) => openContractorInvoiceDetail(Number(el.dataset.id));

/* dynamic invoice item rows */
function cItemRowHtml(it = {}) {
  return `<div class="ci-item-row" style="display:grid;grid-template-columns:2fr 90px 90px 1fr 40px;gap:8px;align-items:end;margin-bottom:8px">
    <label class="field" style="margin:0">شرح قلم/خدمت<input class="ci-title" type="text" maxlength="190" required value="${esc(it.title || "")}"></label>
    <label class="field" style="margin:0">تعداد<input class="ci-qty" type="number" min="0.001" step="0.001" value="${esc(it.quantity !== undefined ? String(it.quantity) : "1")}"></label>
    <label class="field" style="margin:0">قیمت واحد<input class="ci-price" type="number" min="0" step="1" value="${esc(it.unit_price !== undefined ? String(Number(it.unit_price)) : "")}"></label>
    <label class="field" style="margin:0">نوع<select class="ci-kind">${opt("service", "خدمت", it.kind || "service")}${opt("good", "کالا", it.kind || "service")}</select></label>
    <button type="button" class="btn sm danger ci-remove">حذف</button>
    <input type="hidden" class="ci-item-id" value="${esc(it.item_id || "")}">
  </div>`;
}
function readCItems(container) {
  const out = [];
  $$(".ci-item-row", container).forEach((row) => {
    const title = row.querySelector(".ci-title").value.trim();
    if (!title) return;
    const quantity = Number(row.querySelector(".ci-qty").value) || 1;
    const unitPrice = Number(row.querySelector(".ci-price").value) || 0;
    const kind = row.querySelector(".ci-kind").value === "good" ? "good" : "service";
    const itemId = row.querySelector(".ci-item-id").value ? Number(row.querySelector(".ci-item-id").value) : null;
    out.push({ itemId, title, kind, quantity, unitPrice });
  });
  return out;
}
function bindCItemRows(container) {
  container.addEventListener("click", (e) => {
    if (e.target.classList.contains("ci-remove")) { e.target.closest(".ci-item-row").remove(); }
  });
}

async function openContractorInvoiceForm({ contractorId = null, invoice = null } = {}) {
  let contractors = [], items = [], projects = [];
  try {
    let cRes, iRes;
    [cRes, iRes, projects] = await Promise.all([
      GET("/api/contractors").then((d) => d.contractors || []),
      GET("/api/contractor-items").then((d) => d.items || []),
      lookup("projects", true).catch(() => [])
    ]);
    contractors = cRes; items = iRes;
  } catch (_) { /* ignore */ }
  let invoiceItems = [];
  if (invoice) { const d = await GET(`/api/contractor-invoices/${invoice.id}`); invoiceItems = d.items || []; }
  const cId = invoice ? invoice.contractor_id : contractorId;
  const projId = invoice && invoice.project_id ? String(invoice.project_id) : "";
  const html = `<div class="form-grid">
      <label class="field">پیمانکار *<select name="contractorId" required ${invoice ? "disabled" : ""}>${opt("", "انتخاب پیمانکار", cId || "")}${contractors.map((c) => opt(c.id, c.title, cId || "")).join("")}</select></label>
      <label class="field">عنوان فاکتور (اختیاری)<input name="title" maxlength="190" value="${esc(invoice ? invoice.title || "" : "")}"></label>
      <label class="field">تاریخ فاکتور${jInput("invoiceDate", invoice ? invoice.invoice_date : todayStr())}</label>
      <label class="field">پروژه (اختیاری — با تأیید، مبلغ در هزینهٔ پروژه حساب می‌شود)<select name="projectId">${opt("", "بدون پروژه", projId)}${(projects || []).map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, projId)).join("")}</select></label>
      <label class="field wide">یادداشت<textarea name="notes" maxlength="1000" rows="2">${esc(invoice ? invoice.notes || "" : "")}</textarea></label>
      ${invoice ? "" : `<label class="field wide">پیوست فاکتور (اختیاری — حداکثر ۳ فایل تا ۲ مگابایت)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>`}
    </div>
    <div class="alert info" style="margin:10px 0">ردیف‌های فاکتور را وارد کنید. اگر قلمی را از «اقلام مجاز» صدور کنید، قیمت پیش‌فرض به‌طور خودکار پر می‌شود. کالاهایی که به کالای انبار متصل‌اند، با تأیید فاکتور به انبار وارد می‌شوند.</div>
    <div id="ciItems">${(invoiceItems.length ? invoiceItems : [{}]).map((it) => cItemRowHtml(it)).join("")}</div>
    <div class="toolbar" style="margin-top:4px">
      <button type="button" class="btn sm ghost" id="ciAddRow">+ افزودن ردیف</button>
      <label class="field" style="max-width:320px;margin:0">افزودن از اقلام مجاز<select id="ciPickItem">${opt("", "انتخاب قلم مجاز", "")}${items.map((it) => opt(it.id, `${it.title} (${C_KIND_SUB[it.kind] || it.kind})`, "")).join("")}</select></label>
    </div>`;
  openModal({
    title: invoice ? `ویرایش فاکتور ${invoice.number || ""}` : "فاکتور پیمانکار جدید",
    wide: true, html, submitText: invoice ? "ذخیره تغییرات" : "ایجاد پیش‌نویس",
    onMount(form) {
      const wrap = $("#ciItems", form);
      bindCItemRows(wrap);
      const addRow = $("#ciAddRow", form);
      if (addRow) addRow.addEventListener("click", () => { wrap.insertAdjacentHTML("beforeend", cItemRowHtml({})); });
      const pick = $("#ciPickItem", form);
      if (pick) pick.addEventListener("change", () => {
        const it = items.find((x) => Number(x.id) === Number(pick.value));
        if (!it) return;
        wrap.insertAdjacentHTML("beforeend", cItemRowHtml({ title: it.title, kind: it.kind, unit_price: Number(it.default_price || 0), quantity: 1, item_id: it.id }));
        pick.value = "";
      });
    },
    async onSubmit(fd, form) {
      const list = readCItems($("#ciItems"));
      if (!list.length) throw new Error("حداقل یک ردیف معتبر وارد کنید.");
      const payload = {
        contractorId: invoice ? invoice.contractor_id : Number(fd.get("contractorId")),
        title: String(fd.get("title") || "").trim(),
        notes: String(fd.get("notes") || "").trim(),
        invoiceDate: String(fd.get("invoiceDate") || ""),
        items: list
      };
      if (!payload.contractorId) throw new Error("پیمانکار را انتخاب کنید.");
      payload.projectId = fd.get("projectId") ? Number(fd.get("projectId")) : null;
      const fileInput = form.querySelector("[name=attachmentFiles]");
      payload.attachments = await prepareAttachments(fileInput ? fileInput.files : []);
      if (invoice) await PUT(`/api/contractor-invoices/${invoice.id}`, payload);
      else await POST("/api/contractor-invoices", payload);
      closeModal(); toast("فاکتور ذخیره شد."); await renderPage();
    }
  });
}
ACTIONS["contractor-inv-new"] = () => openContractorInvoiceForm({});

async function openContractorInvoiceDetail(id) {
  let data;
  try { data = await GET(`/api/contractor-invoices/${id}`); } catch (e) { toast(e.message || "خطا در دریافت فاکتور", "error"); return; }
  const inv = data.invoice; const a = data.actions || {};
  const items = data.items || []; const history = data.history || []; const atts = data.attachments || [];
  const perms = { manage: a.canApprove || a.canPay || a.canSend };
  let projects = [];
  if (a.canApprove) projects = await lookup("projects", true).catch(() => []);

  const kv = [];
  const addKv = (l, v) => kv.push(`<div><b>${esc(l)}</b>${v}</div>`);
  addKv("شماره فاکتور", esc(inv.number || "—"));
  addKv("پیمانکار", esc(inv.contractor_title || "—"));
  addKv("نوع", esc(C_KIND[inv.kind] || inv.kind));
  addKv("وضعیت", cInvPill(inv.status));
  if (inv.project_id) addKv("پروژه", esc(inv.project_title ? `${inv.project_title}` : `#${inv.project_id}`));
  addKv("عنوان", esc(inv.title || "—"));
  addKv("تاریخ فاکتور", inv.invoice_date ? faDate(inv.invoice_date) : "—");
  addKv("مبلغ کل", `<b>${money(inv.total)}</b>`);
  addKv("ثبت‌کننده", `${esc(inv.created_by_name || "—")}${inv.created_at ? ` — ${faDateTime(inv.created_at)}` : ""}`);
  if (inv.submitted_at) addKv("زمان ارسال", faDateTime(inv.submitted_at));
  if (inv.decided_at) addKv("زمان تصمیم", `${faDateTime(inv.decided_at)} — ${esc(inv.decided_by_name || "")}${inv.decision_note ? `<br><small class="muted">${esc(inv.decision_note)}</small>` : ""}`);
  if (inv.paid_at) addKv("زمان پرداخت", `${faDateTime(inv.paid_at)} — ${esc(inv.paid_by_name || "")}${inv.payment_note ? `<br><small class="muted">${esc(inv.payment_note)}</small>` : ""}`);
  if (Number(inv.warehouse_posted) === 1) addKv("ثبت در انبار", pill("انجام شد", "good"));

  const itemRows = items.map((it) => `<tr><td>${esc(it.title)}</td><td>${pill(C_KIND_SUB[it.kind] || it.kind, it.kind === "good" ? "info" : "")}</td><td>${faDigits(it.quantity)} ${esc(it.unit || "")}</td><td>${money(it.unit_price)}</td><td><b>${money(it.line_total)}</b></td></tr>`).join("");
  const histRows = history.map((h) => `<div class="list-line"><span>${esc(h.user_name || "سیستم")} — <b>${esc(C_EVENT[h.event_type] || h.event_type)}</b>${h.from_status || h.to_status ? ` (${esc(C_INV_STATUS[h.from_status] || h.from_status || "—")} ← ${esc(C_INV_STATUS[h.to_status] || h.to_status || "—")})` : ""}${h.comment ? `<br><small class="muted">${esc(h.comment)}</small>` : ""}</span><small class="muted">${faDateTime(h.created_at)}</small></div>`).join("");
  const attsList = atts.map((at) => `<div class="list-line"><span><a href="/api/attachments/${at.id}" target="_blank" rel="noopener">${esc(at.filename)}</a> <small class="muted">${pill(at.kind === "payment" ? "مدرک پرداخت" : "پیوست", "info")} • ${faDigits(Math.ceil(Number(at.size_bytes || 0) / 1024))} کیلوبایت</small></span><small class="muted">${esc(at.created_by_name || "")} • ${faDateTime(at.created_at)}</small></div>`).join("");

  const sections = [];
  if (a.canEdit || a.canSend) sections.push(`<div class="toolbar" style="margin-bottom:10px">${a.canEdit ? `<button type="button" class="btn ghost" data-cact="edit">ویرایش پیش‌نویس</button>` : ""}${a.canSend ? `<button type="button" class="btn primary" data-cact="send">ارسال برای بررسی</button>` : ""}</div>`);
  if (a.canApprove || a.canReject) sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:12px">
      <div class="panel-head"><h4>بررسی و تصمیم مدیریت</h4><span>با تأیید، کل فاکتور به بدهی ما به پیمانکار تبدیل می‌شود و ردیف‌های کالا به انبار می‌روند</span></div>
      <label class="field">پروژه (با تأیید، مبلغ در هزینهٔ پروژه حساب می‌شود)<select name="approveProjectId">${opt("", "بدون پروژه", inv.project_id ? String(inv.project_id) : "")}${(projects || []).map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, inv.project_id ? String(inv.project_id) : "")).join("")}</select></label>
      <label class="field">توضیح تصمیم (برای رد الزامی)<textarea name="decisionNote" maxlength="1000"></textarea></label>
      <div class="dialog-actions" style="justify-content:flex-start;margin-top:10px">
        ${a.canApprove ? `<button type="button" class="btn primary" data-cact="approve">تأیید فاکتور</button>` : ""}
        ${a.canReject ? `<button type="button" class="btn danger" data-cact="reject">رد فاکتور</button>` : ""}
      </div></div>`);
  if (a.canPay) sections.push(`<div class="panel" style="padding:14px;box-shadow:none;margin-bottom:12px">
      <div class="panel-head"><h4>ثبت پرداخت</h4><span>مبلغ پیش‌فرض: ${money(inv.total)}</span></div>
      <div class="toolbar" style="margin:0"><button type="button" class="btn primary" data-cact="pay">ثبت پرداخت (مدیر/مالی)</button></div></div>`);

  const html = `<div class="hero"><div><h3>فاکتور ${esc(inv.number || `#${inv.id}`)} — ${esc(inv.contractor_title || "")}</h3><div>${cInvPill(inv.status)} ${pill(C_KIND[inv.kind] || inv.kind, "")}</div></div></div>
    ${sections.join("")}
    <div class="panel-head"><h4>مشخصات فاکتور</h4></div>
    <div class="kv" style="margin-bottom:14px">${kv.join("")}</div>
    <div class="panel-head"><h4>ردیف‌های فاکتور</h4><span>${faDigits(items.length)} ردیف</span></div>
    <div class="table-wrap" style="margin-bottom:14px"><table class="data-table"><thead><tr><th>شرح</th><th>نوع</th><th>تعداد</th><th>قیمت واحد</th><th>مبلغ ردیف</th></tr></thead><tbody>${itemRows || emptyRow(5, "ردیفی ثبت نشده است.")}</tbody></table></div>
    <div class="panel-head"><h4>پیوست‌ها</h4><span>${faDigits(atts.length)} فایل</span></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:14px">${attsList || `<div class="muted">پیوستی ثبت نشده است.</div>`}</div>
    <div class="panel-head"><h4>تاریخچهٔ فاکتور</h4><span>${faDigits(history.length)} رویداد</span></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none">${histRows || `<div class="muted">تاریخچه‌ای ثبت نشده است.</div>`}</div>`;

  const refresh = async () => { await renderPage(); await openContractorInvoiceDetail(id); };
  openModal({
    title: `فاکتور ${esc(inv.number || `#${inv.id}`)}`, wide: true, html,
    onMount(form) {
      const val = (n) => { const el = form.querySelector(`[name="${n}"]`); return el ? String(el.value || "").trim() : ""; };
      const bind = (sel, handler) => $$(sel, form).forEach((btn) => btn.addEventListener("click", async () => {
        btn.disabled = true;
        try { await handler(btn); } catch (e) { toast(e.message || "عملیات ناموفق بود.", "error"); btn.disabled = false; }
      }));
      bind("[data-cact=edit]", async () => { const d = await GET(`/api/contractor-invoices/${id}`); openContractorInvoiceForm({ invoice: d.invoice }); });
      bind("[data-cact=send]", async () => { await POST(`/api/contractor-invoices/${id}/send`); toast("فاکتور برای بررسی ارسال شد."); await refresh(); });
      bind("[data-cact=approve]", async () => { const pid = val("approveProjectId"); const r = await POST(`/api/contractor-invoices/${id}/approve`, { note: val("decisionNote"), projectId: pid ? Number(pid) : null }); toast(`فاکتور تأیید شد${r.warehousePosted ? ` و ${faDigits(r.warehousePosted)} ردیف کالا به انبار رفت` : ""}.`); await refresh(); });
      bind("[data-cact=reject]", async () => { const note = val("decisionNote"); if (note.length < 3) throw new Error("دلیل رد فاکتور را بنویسید."); await POST(`/api/contractor-invoices/${id}/reject`, { reason: note }); toast("فاکتور رد شد."); await refresh(); });
      bind("[data-cact=pay]", async () => { openContractorPayModal(id, Number(inv.total || 0)); });
    }
  });
}

function openContractorPayModal(id, amount) {
  const html = `<div class="form-grid">
    <label class="field">مبلغ پرداخت (تومان) *<input name="amount" type="number" min="1" step="1" value="${esc(String(amount))}"></label>
    <label class="field">روش<select name="method">${C_PAY_METHODS.map(([k, v]) => opt(k, v, "cash")).join("")}</select></label>
    <label class="field">تاریخ${jInput("date", todayStr())}</label>
    <label class="field wide">توضیح<input name="note" maxlength="500"></label>
    <label class="field wide">پیوست سند/فیش (اختیاری — حداکثر ۳ فایل تا ۲ مگابایت)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>
  </div>
  <div class="alert info" style="margin-top:10px">این پرداخت در دفتر مالی اصلی (بخش امور مالی) نیز ثبت می‌شود.</div>`;
  openModal({
    title: "ثبت پرداخت فاکتور پیمانکار", wide: true, html, submitText: "ثبت پرداخت",
    async onSubmit(fd, form) {
      const amt = Number(fd.get("amount"));
      if (!Number.isFinite(amt) || amt <= 0) throw new Error("مبلغ پرداخت معتبر نیست.");
      const fileInput = form.querySelector("[name=attachmentFiles]");
      const attachments = await prepareAttachments(fileInput ? fileInput.files : []);
      await POST(`/api/contractor-invoices/${id}/pay`, {
        amount: amt, method: String(fd.get("method") || "cash"), date: String(fd.get("date") || ""), note: String(fd.get("note") || "").trim(), attachments
      });
      closeModal(); toast("پرداخت ثبت شد."); await renderPage();
    }
  });
}

/* ------------------------------ contractor portal ------------------------------ */

PAGES["contractor-portal"] = async () => {
  if (!can("contractor.portal") && !state.user?.isAdmin) return `<div class="panel">${errorPanel(new Error("برای پنل پیمانکار دسترسی ندارید."))}</div>`;
  const html = `<div class="page-heading"><div><h3>پنل پیمانکار / تأمین‌کننده</h3><p>صدور فاکتور، مشاهدهٔ وضعیت، گردش پرداخت‌ها و مانده حساب شما</p></div><div class="head-actions"><button class="btn primary" data-action="portal-inv-new">+ فاکتور جدید</button></div></div>
    <div id="portalBody"><div class="panel"><div class="muted">در حال بارگذاری...</div></div></div>`;
  setTimeout(async () => {
    const body = $("#portalBody");
    if (!body) return;
    try {
      const data = await GET("/api/contractor/portal");
      body.innerHTML = portalHtml(data);
    } catch (e) { body.innerHTML = errorPanel(e); }
  }, 0);
  return html;
};

function portalHtml(data) {
  const c = data.contractor || {};
  const b = data.balance || {};
  const items = data.items || [];
  const invoices = data.invoices || [];
  const payments = data.payments || [];
  const cards = `<div class="stats-grid">
    <div class="stat-card"><div class="stat-top"><span>بدهی شرکت به شما (تأییدشده)</span><span class="stat-icon">↑</span></div><div class="stat-value sm">${money(b.debt || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>در انتظار بررسی</span><span class="stat-icon">⏳</span></div><div class="stat-value sm">${money(b.pending || 0)}</div></div>
    <div class="stat-card"><div class="stat-top"><span>پرداخت‌شده تاکنون</span><span class="stat-icon">✓</span></div><div class="stat-value sm">${money(b.paid || 0)}</div></div>
  </div>`;
  const invRows = invoices.length ? invoices.map((r) => `<tr class="clickable" data-action="portal-inv-open" data-id="${r.id}">
    <td><b>${esc(r.number || "—")}</b></td><td>${pill(C_KIND[r.kind] || r.kind, "")}</td><td class="wrap">${esc(r.title || "—")}</td><td><b>${money(r.total)}</b></td>
    <td>${cInvPill(r.status)}</td><td>${r.decision_note ? `<small class="muted">${esc(r.decision_note)}</small>` : "—"}</td><td>${r.invoice_date ? faDate(r.invoice_date) : "—"}</td>
    <td><button class="btn sm ghost" data-action="portal-inv-open" data-id="${r.id}">مشاهده</button></td></tr>`).join("") : emptyRow(8, "فاکتوری ثبت نشده است.");
  const payRows = payments.length ? payments.map((p) => `<tr><td>${esc(p.invoice_number || "—")}</td><td class="balance-positive">${money(p.amount)}</td><td>${esc(LABELS.method[p.method] || p.method || "—")}</td><td>${p.payment_date ? faDate(p.payment_date) : "—"}</td><td class="wrap">${esc(p.description || "—")}</td></tr>`).join("") : emptyRow(5, "پرداختی ثبت نشده است.");
  const itemList = items.length ? items.map((it) => pill(`${it.title}${Number(it.default_price) ? ` (${money(it.default_price)})` : ""}`, it.kind === "good" ? "info" : "")).join(" ") : `<span class="muted">قلم مجازی تعیین نشده است.</span>`;
  return `<div class="alert info">شما با حساب «${esc(c.title || "")}» وارد شده‌اید. امکان صدور فاکتور برای خدمات/کالاهای مجاز و مشاهدهٔ وضعیت و پرداخت‌ها فراهم است.</div>
    ${cards}
    <div class="panel"><div class="panel-head"><h4>اقلام مجاز شما</h4></div><div style="display:flex;flex-wrap:wrap;gap:6px">${itemList}</div></div>
    <div class="panel-head"><h4>فاکتورهای من</h4><span>${faDigits(invoices.length)} فاکتور</span></div>
    <div class="table-wrap" style="margin-bottom:14px"><table class="data-table"><thead><tr><th>شماره</th><th>نوع</th><th>عنوان</th><th>مبلغ</th><th>وضعیت</th><th>توضیح مدیر</th><th>تاریخ</th><th>عملیات</th></tr></thead><tbody>${invRows}</tbody></table></div>
    <div class="panel-head"><h4>پرداخت‌های دریافتی</h4><span>${faDigits(payments.length)} مورد</span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>فاکتور</th><th>مبلغ</th><th>روش</th><th>تاریخ</th><th>شرح</th></tr></thead><tbody>${payRows}</tbody></table></div>`;
}

ACTIONS["portal-inv-new"] = () => openPortalInvoiceForm(null);
ACTIONS["portal-inv-open"] = (el) => openPortalInvoiceDetail(Number(el.dataset.id));

async function openPortalInvoiceForm(existing) {
  let items = [];
  try { const d = await GET("/api/contractor/portal"); items = d.items || []; } catch (_) { /* ignore */ }
  let invoiceItems = [];
  if (existing) { const d = await GET(`/api/contractor/portal/invoices/${existing.id}`); invoiceItems = d.items || []; }
  const html = `<div class="form-grid">
      <label class="field">عنوان فاکتور (اختیاری)<input name="title" maxlength="190" value="${esc(existing ? existing.title || "" : "")}"></label>
      <label class="field">تاریخ فاکتور${jInput("invoiceDate", existing ? existing.invoice_date : todayStr())}</label>
      <label class="field wide">یادداشت<textarea name="notes" maxlength="1000" rows="2">${esc(existing ? existing.notes || "" : "")}</textarea></label>
      ${existing ? "" : `<label class="field wide">پیوست فاکتور (اختیاری — حداکثر ۳ فایل تا ۲ مگابایت)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>`}
    </div>
    <div id="ciItems">${(invoiceItems.length ? invoiceItems : [{}]).map((it) => cItemRowHtml(it)).join("")}</div>
    <div class="toolbar" style="margin-top:4px">
      <button type="button" class="btn sm ghost" id="ciAddRow">+ افزودن ردیف</button>
      <label class="field" style="max-width:320px;margin:0">افزودن از اقلام مجاز<select id="ciPickItem">${opt("", "انتخاب قلم مجاز", "")}${items.map((it) => opt(it.id, `${it.title} (${C_KIND_SUB[it.kind] || it.kind})`, "")).join("")}</select></label>
    </div>`;
  openModal({
    title: existing ? `ویرایش فاکتور ${existing.number || ""}` : "فاکتور جدید",
    wide: true, html, submitText: "ذخیره",
    onMount(form) {
      const wrap = $("#ciItems", form);
      bindCItemRows(wrap);
      const addRow = $("#ciAddRow", form);
      if (addRow) addRow.addEventListener("click", () => wrap.insertAdjacentHTML("beforeend", cItemRowHtml({})));
      const pick = $("#ciPickItem", form);
      if (pick) pick.addEventListener("change", () => {
        const it = items.find((x) => Number(x.id) === Number(pick.value));
        if (!it) return;
        wrap.insertAdjacentHTML("beforeend", cItemRowHtml({ title: it.title, kind: it.kind, unit_price: Number(it.default_price || 0), quantity: 1, item_id: it.id }));
        pick.value = "";
      });
    },
    async onSubmit(fd, form) {
      const list = readCItems($("#ciItems"));
      if (!list.length) throw new Error("حداقل یک ردیف معتبر وارد کنید.");
      const payload = { title: String(fd.get("title") || "").trim(), notes: String(fd.get("notes") || "").trim(), invoiceDate: String(fd.get("invoiceDate") || ""), items: list };
      const fileInput = form.querySelector("[name=attachmentFiles]");
      payload.attachments = await prepareAttachments(fileInput ? fileInput.files : []);
      if (existing) await PUT(`/api/contractor/portal/invoices/${existing.id}`, payload);
      else await POST("/api/contractor/portal/invoices", payload);
      closeModal(); toast("فاکتور ذخیره شد."); await renderPage();
    }
  });
}

async function openPortalInvoiceDetail(id) {
  let data;
  try { data = await GET(`/api/contractor/portal/invoices/${id}`); } catch (e) { toast(e.message || "خطا", "error"); return; }
  const inv = data.invoice, items = data.items || [], history = data.history || [], atts = data.attachments || [];
  const kv = [];
  const addKv = (l, v) => kv.push(`<div><b>${esc(l)}</b>${v}</div>`);
  addKv("شماره", esc(inv.number || "—"));
  addKv("وضعیت", cInvPill(inv.status));
  addKv("مبلغ", `<b>${money(inv.total)}</b>`);
  addKv("تاریخ", inv.invoice_date ? faDate(inv.invoice_date) : "—");
  if (inv.decision_note) addKv("توضیح مدیر", esc(inv.decision_note));
  const itemRows = items.map((it) => `<tr><td>${esc(it.title)}</td><td>${faDigits(it.quantity)}</td><td>${money(it.unit_price)}</td><td>${money(it.line_total)}</td></tr>`).join("");
  const histRows = history.map((h) => `<div class="list-line"><span><b>${esc(C_EVENT[h.event_type] || h.event_type)}</b>${h.comment ? ` — ${esc(h.comment)}` : ""}</span><small class="muted">${faDateTime(h.created_at)}</small></div>`).join("");
  const attsList = atts.map((at) => `<div class="list-line"><span><a href="/api/attachments/${at.id}" target="_blank" rel="noopener">${esc(at.filename)}</a></span><small class="muted">${faDateTime(at.created_at)}</small></div>`).join("");
  const sections = [];
  if (inv.status === "draft") sections.push(`<div class="toolbar" style="margin-bottom:10px"><button type="button" class="btn ghost" data-pact="edit">ویرایش</button><button type="button" class="btn primary" data-pact="send">ارسال برای بررسی</button></div>`);
  const html = `${sections.join("")}
    <div class="kv" style="margin-bottom:14px">${kv.join("")}</div>
    <div class="panel-head"><h4>ردیف‌ها</h4></div>
    <div class="table-wrap" style="margin-bottom:14px"><table class="data-table"><thead><tr><th>شرح</th><th>تعداد</th><th>قیمت واحد</th><th>مبلغ</th></tr></thead><tbody>${itemRows || emptyRow(4, "ردیفی نیست.")}</tbody></table></div>
    <div class="panel-head"><h4>پیوست‌ها</h4></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:14px">${attsList || `<div class="muted">پیوستی نیست.</div>`}</div>
    <div class="panel-head"><h4>تاریخچه</h4></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none">${histRows || `<div class="muted">تاریخچه‌ای نیست.</div>`}</div>`;
  const refresh = async () => { await renderPage(); await openPortalInvoiceDetail(id); };
  openModal({
    title: `فاکتور ${esc(inv.number || `#${inv.id}`)}`, wide: true, html,
    onMount(form) {
      $$("[data-pact]", form).forEach((btn) => btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          if (btn.dataset.pact === "edit") openPortalInvoiceForm(inv);
          else if (btn.dataset.pact === "send") { await POST(`/api/contractor/portal/invoices/${id}/send`); toast("فاکتور برای بررسی ارسال شد."); await refresh(); }
        } catch (e) { toast(e.message || "عملیات ناموفق بود.", "error"); btn.disabled = false; }
      }));
    }
  });
}
